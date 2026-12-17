import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  extractBearerToken,
  googleAuthMiddleware,
  validateCsrfForCookieMutation,
  verifyGoogleTokenForRequest,
  type AuthVariables,
} from "./middleware/auth.js";
import {
  applyCorsHeaders,
  buildAllowedOriginSet,
  corsMiddleware,
} from "./middleware/cors.js";
import {
  scanPayloadMiddleware,
  type ScanPayloadVariables,
} from "./middleware/scanPayload.js";
import {
  buildSessionClearCookieHeader,
  buildSessionSetCookieHeader,
  extractSessionCookie,
  generateSessionToken,
  hashSessionToken,
  isSecureRequest,
  SESSION_TTL_SECONDS,
} from "./middleware/sessionCookie.js";
import type { AppDependencies } from "./ports.js";
import {
  buildQuotaKeys,
  buildVisionGuardKeys,
  computeQuotaSnapshot,
  RATE_LIMIT_TTL_SECONDS,
  type QuotaSnapshot,
} from "./quotaWindow.js";
import {
  createScanOrchestrator,
  QuotaExceededError,
  UpstreamServiceError,
  type ScanQuotaGate,
} from "./scan/orchestrator.js";
import {
  ScanFoundResponseSchema,
  ScanIdentifiedResponseSchema,
  ScanUnknownResponseSchema,
  VehicleTypeSchema,
} from "./scan/schema.js";

const VISION_GUARD_MULTIPLIER = 3;
const SEARCH_BURST_LIMIT_PER_MIN = 30;
const SEARCH_BURST_TTL_SECONDS = 60;
const MAX_JSON_BODY_BYTES = 16_384;

const SAFE_CAR_TEXT_REGEX = /^[A-Za-z0-9 .\-/&+]+$/;

const ManualSearchBodySchema = z.object({
  make: z.string().trim().min(1).max(40).regex(SAFE_CAR_TEXT_REGEX),
  model: z.string().trim().min(1).max(60).regex(SAFE_CAR_TEXT_REGEX),
  generation: z
    .string()
    .trim()
    .min(1)
    .max(30)
    .regex(SAFE_CAR_TEXT_REGEX)
    .optional()
    .default("Gen 1"),
  yearStart: z.number().int().min(1980).max(2030),
  yearEnd: z.number().int().min(1980).max(2030),
  bodyType: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(SAFE_CAR_TEXT_REGEX)
    .optional()
    .default("Mobil"),
  vehicleType: VehicleTypeSchema.optional().default("car"),
  forceRefresh: z.boolean().optional().default(false),
});

const EnrichBodySchema = z.object({
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  identity: z.object({
    make: z.string().trim().min(1).max(40).regex(SAFE_CAR_TEXT_REGEX),
    model: z.string().trim().min(1).max(60).regex(SAFE_CAR_TEXT_REGEX),
    generation: z
      .string()
      .trim()
      .min(1)
      .max(30)
      .regex(SAFE_CAR_TEXT_REGEX),
    yearRange: z.string().trim().min(4).max(20).regex(/^[0-9\- ]+$/),
    bodyType: z.string().trim().min(1).max(40).regex(SAFE_CAR_TEXT_REGEX),
    vehicleType: VehicleTypeSchema.optional().default("car"),
    confidence: z.number().min(0).max(1),
  }),
  forceRefresh: z.boolean().optional().default(false),
});

const LoginBodySchema = z.object({
  credential: z.string().trim().min(20).max(4096),
});

const defaultLogger = {
  info: (message: string, meta?: Record<string, unknown>) => {
    console.info(JSON.stringify({ level: "info", message, ...meta }));
  },
  warn: (message: string, meta?: Record<string, unknown>) => {
    console.warn(JSON.stringify({ level: "warn", message, ...meta }));
  },
  error: (message: string, meta?: Record<string, unknown>) => {
    console.error(JSON.stringify({ level: "error", message, ...meta }));
  },
};

type AppVariables = AuthVariables & ScanPayloadVariables;

export function createApp(deps: AppDependencies) {
  const clock = deps.clock ?? (() => new Date());
  const logger = deps.logger ?? defaultLogger;
  const allowedOrigins = buildAllowedOriginSet(deps.config.corsOrigins);

  const orchestrator = createScanOrchestrator({
    vision: deps.vision,
    enricher: deps.enricher,
    specFetcher: deps.specFetcher,
    redis: deps.redis,
    clock,
    logger,
  });

  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", corsMiddleware(allowedOrigins));
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("Cache-Control", "no-store");
  });

  app.onError((err, c) => {
    applyCorsHeaders(c, allowedOrigins);
    if (err instanceof QuotaExceededError) {
      c.header("Retry-After", String(err.secondsUntilReset));
      return c.json(
        {
          error: "RATE_LIMIT_EXCEEDED",
          scope: err.scope,
          message: err.publicMessage,
          quotaRemaining: err.quota.quotaRemaining,
          dailyLimit: err.quota.dailyLimit,
          resetAt: err.quota.resetAt,
        },
        429,
      );
    }
    if (err instanceof UpstreamServiceError) {
      logger.error("upstream_service_error", {
        errorName: err.name,
        stage: err.stage,
        ...(err.upstreamStatus !== undefined
          ? { upstreamStatus: err.upstreamStatus }
          : {}),
      });
      return c.json(
        {
          error: "UPSTREAM_ERROR",
          message: err.publicMessage,
        },
        502,
      );
    }
    logger.error("unhandled_api_error", {
      errorName: err instanceof Error ? err.name : "UnknownError",
    });
    return c.json(
      {
        error: "INTERNAL_SERVER_ERROR",
        message: "An unexpected error occurred.",
      },
      500,
    );
  });

  async function readCurrentQuota(emailHash: string): Promise<QuotaSnapshot> {
    const { userKey, globalKey, window } = buildQuotaKeys(emailHash, clock());
    const { userCount, globalCount } = await deps.redis.getCounters(
      userKey,
      globalKey,
    );
    return computeQuotaSnapshot({
      userCount,
      globalCount,
      dailyLimitUser: deps.config.dailyLimitUser,
      dailyLimitGlobal: deps.config.dailyLimitGlobal,
      resetAt: window.resetAt,
    });
  }

  function createQuotaGate(emailHash: string): ScanQuotaGate {
    return {
      async getCurrentQuota(): Promise<QuotaSnapshot> {
        return readCurrentQuota(emailHash);
      },

      async beforeVision(): Promise<void> {
        const { userKey, globalKey, window } = buildVisionGuardKeys(
          emailHash,
          clock(),
        );
        const visionUserLimit =
          deps.config.dailyLimitUser * VISION_GUARD_MULTIPLIER;
        const visionGlobalLimit =
          deps.config.dailyLimitGlobal * VISION_GUARD_MULTIPLIER;

        const result = await deps.redis.consumeQuota({
          userKey,
          globalKey,
          userLimit: visionUserLimit,
          globalLimit: visionGlobalLimit,
          ttlSeconds: RATE_LIMIT_TTL_SECONDS,
        });

        if (!result.allowed) {
          const scope = result.exceededBy ?? "user";
          logger.warn("vision_guard_exceeded", {
            scope,
            userHashPrefix: emailHash.slice(0, 8),
            dateKey: window.dateKey,
          });
          throw new QuotaExceededError({
            scope,
            secondsUntilReset: window.secondsUntilReset,
            quota: {
              quotaRemaining: 0,
              dailyLimit: deps.config.dailyLimitUser,
              resetAt: window.resetAt,
            },
            publicMessage:
              "Batas pemindaian kamera harian tercapai. Gunakan pencarian manual atau coba lagi pukul 00:00 WIB.",
          });
        }
      },

      async beforeEnrichment(): Promise<QuotaSnapshot> {
        const { userKey, globalKey, window } = buildQuotaKeys(
          emailHash,
          clock(),
        );
        const result = await deps.redis.consumeQuota({
          userKey,
          globalKey,
          userLimit: deps.config.dailyLimitUser,
          globalLimit: deps.config.dailyLimitGlobal,
          ttlSeconds: RATE_LIMIT_TTL_SECONDS,
        });

        if (!result.allowed) {
          const scope = result.exceededBy ?? "user";
          logger.warn("rate_limit_exceeded", {
            scope,
            userHashPrefix: emailHash.slice(0, 8),
            dateKey: window.dateKey,
          });
          throw new QuotaExceededError({
            scope,
            secondsUntilReset: window.secondsUntilReset,
            quota: {
              quotaRemaining: 0,
              dailyLimit: deps.config.dailyLimitUser,
              resetAt: window.resetAt,
            },
            publicMessage:
              scope === "global"
                ? "Kuota harian global WAiNK telah tercapai. Coba lagi pukul 00:00 WIB."
                : `Kuota harian kamu (${deps.config.dailyLimitUser} scan/hari) sudah habis. Reset pukul 00:00 WIB.`,
          });
        }

        return computeQuotaSnapshot({
          userCount: result.userCount,
          globalCount: result.globalCount,
          dailyLimitUser: deps.config.dailyLimitUser,
          dailyLimitGlobal: deps.config.dailyLimitGlobal,
          resetAt: window.resetAt,
        });
      },
    };
  }

  async function readBoundedJson(c: Context): Promise<
    | { ok: true; data: unknown }
    | { ok: false; status: 400 | 413; error: string; message: string }
  > {
    const declaredLen = Number.parseInt(c.req.header("Content-Length") ?? "", 10);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "PAYLOAD_TOO_LARGE",
        message: "Payload JSON terlalu besar.",
      };
    }

    let rawText: string;
    try {
      rawText = await c.req.text();
    } catch {
      return {
        ok: false,
        status: 400,
        error: "INVALID_REQUEST",
        message: "Body JSON tidak dapat dibaca.",
      };
    }

    if (Buffer.byteLength(rawText, "utf8") > MAX_JSON_BODY_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "PAYLOAD_TOO_LARGE",
        message: "Payload JSON terlalu besar.",
      };
    }

    try {
      return { ok: true, data: JSON.parse(rawText) };
    } catch {
      return {
        ok: false,
        status: 400,
        error: "INVALID_REQUEST",
        message: "Body JSON tidak valid.",
      };
    }
  }

  app.get("/api/health", async (c) => {
    const timestamp = clock().toISOString();
    let redisConnected = false;

    try {
      redisConnected = await deps.redis.ping();
    } catch {
      logger.warn("health_redis_ping_failed");
      redisConnected = false;
    }

    if (!redisConnected) {
      return c.json(
        { status: "degraded", redis: "disconnected", timestamp },
        503,
      );
    }

    return c.json({ status: "ok", redis: "connected", timestamp }, 200);
  });

  const requireAuth = googleAuthMiddleware({
    googleClientId: deps.config.googleClientId,
    allowedEmails: deps.config.allowedEmails,
    tokenVerifier: deps.tokenVerifier,
    redis: deps.redis,
    allowedOrigins,
    clock,
    logger,
  });

  const parseScanPayload = scanPayloadMiddleware(logger);

  app.post("/api/auth/login", async (c) => {
    let token = extractBearerToken(c.req.header("Authorization"));
    if (!token) {
      const jsonResult = await readBoundedJson(c);
      if (!jsonResult.ok) {
        return c.json(
          { error: jsonResult.error, message: jsonResult.message },
          jsonResult.status,
        );
      }
      const parsed = LoginBodySchema.safeParse(jsonResult.data);
      if (!parsed.success) {
        return c.json(
          {
            error: "UNAUTHORIZED",
            message: "Token Google tidak ditemukan atau tidak valid.",
          },
          401,
        );
      }
      token = parsed.data.credential;
    }

    const verified = await verifyGoogleTokenForRequest(c, token, {
      googleClientId: deps.config.googleClientId,
      allowedEmails: deps.config.allowedEmails,
      tokenVerifier: deps.tokenVerifier,
      clock,
      logger,
    });
    if (!verified.ok) {
      return verified.response;
    }

    // Revoke any previous cookie session to prevent session fixation
    const prevCookie = extractSessionCookie(c.req.header("Cookie"));
    if (prevCookie && deps.redis.deleteSession) {
      await deps.redis.deleteSession(hashSessionToken(prevCookie));
    }

    if (deps.redis.createSession) {
      const newToken = generateSessionToken();
      await deps.redis.createSession(
        hashSessionToken(newToken),
        {
          emailHash: verified.emailHash,
          createdAt: clock().toISOString(),
        },
        SESSION_TTL_SECONDS,
      );
      c.header(
        "Set-Cookie",
        buildSessionSetCookieHeader(newToken, {
          secure: isSecureRequest(c),
        }),
      );
    }

    const quota = await readCurrentQuota(verified.emailHash);
    logger.info("auth_session_created", {
      userHashPrefix: verified.emailHash.slice(0, 8),
    });

    return c.json({ authenticated: true, ...quota }, 200);
  });

  app.post("/api/auth/logout", async (c) => {
    const csrfReject = validateCsrfForCookieMutation(
      c,
      allowedOrigins,
      logger,
    );
    if (csrfReject) {
      return csrfReject;
    }

    const existingCookie = extractSessionCookie(c.req.header("Cookie"));
    if (existingCookie && deps.redis.deleteSession) {
      await deps.redis.deleteSession(hashSessionToken(existingCookie));
    }

    c.header(
      "Set-Cookie",
      buildSessionClearCookieHeader({ secure: isSecureRequest(c) }),
    );
    return c.json({ ok: true }, 200);
  });

  app.get("/api/session", requireAuth, async (c) => {
    const user = c.get("user");
    const quota = await readCurrentQuota(user.emailHash);
    return c.json({ authenticated: true, ...quota }, 200);
  });

  app.post("/api/scan/identify", requireAuth, parseScanPayload, async (c) => {
    const user = c.get("user");
    const parsedScan = c.get("parsedScan");
    if (parsedScan.kind !== "image") {
      return c.json(
        {
          error: "INVALID_REQUEST",
          message: "Endpoint /api/scan/identify membutuhkan upload gambar multipart.",
        },
        400,
      );
    }

    const quotaGate = createQuotaGate(user.emailHash);
    const outcome = await orchestrator.identify(
      {
        consumeImage: parsedScan.consumeImage,
        forceRefresh: parsedScan.forceRefresh,
      },
      quotaGate,
    );
    const quota = outcome.quota ?? (await readCurrentQuota(user.emailHash));

    if (outcome.status === "UNKNOWN") {
      const body = ScanUnknownResponseSchema.parse({
        status: "UNKNOWN",
        reason: outcome.reason,
        confidence: outcome.confidence,
        ...quota,
      });
      return c.json(body, 200);
    }

    if (outcome.status === "IDENTIFIED") {
      const body = ScanIdentifiedResponseSchema.parse({
        status: "IDENTIFIED",
        slug: outcome.slug,
        identity: outcome.identity,
        ...quota,
      });
      return c.json(body, 200);
    }

    const body = ScanFoundResponseSchema.parse({
      status: "FOUND",
      source: outcome.source,
      ...(outcome.refreshCooldownSeconds !== undefined
        ? { refreshCooldownSeconds: outcome.refreshCooldownSeconds }
        : {}),
      ...outcome.profile,
      ...quota,
    });
    return c.json(body, 200);
  });

  app.post("/api/scan/enrich", requireAuth, async (c) => {
    const user = c.get("user");
    const jsonResult = await readBoundedJson(c);
    if (!jsonResult.ok) {
      return c.json(
        { error: jsonResult.error, message: jsonResult.message },
        jsonResult.status,
      );
    }

    const validated = EnrichBodySchema.safeParse(jsonResult.data);
    if (!validated.success) {
      return c.json(
        {
          error: "INVALID_REQUEST",
          message: "Parameter enrich kendaraan tidak valid.",
        },
        400,
      );
    }

    const quotaGate = createQuotaGate(user.emailHash);
    const outcome = await orchestrator.enrich(validated.data, quotaGate);
    const quota = outcome.quota ?? (await readCurrentQuota(user.emailHash));

    if (outcome.status !== "FOUND") {
      return c.json(
        {
          error: "INVALID_REQUEST",
          message: "Kendaraan tidak dapat diproses.",
        },
        400,
      );
    }

    const body = ScanFoundResponseSchema.parse({
      status: "FOUND",
      source: outcome.source,
      ...(outcome.refreshCooldownSeconds !== undefined
        ? { refreshCooldownSeconds: outcome.refreshCooldownSeconds }
        : {}),
      ...outcome.profile,
      ...quota,
    });
    return c.json(body, 200);
  });

  app.post("/api/scan", requireAuth, parseScanPayload, async (c) => {
    const user = c.get("user");
    const parsedScan = c.get("parsedScan");
    const quotaGate = createQuotaGate(user.emailHash);
    const outcome = await orchestrator.scan(parsedScan, quotaGate);
    const quota = outcome.quota ?? (await readCurrentQuota(user.emailHash));

    if (outcome.status === "UNKNOWN") {
      const body = ScanUnknownResponseSchema.parse({
        status: "UNKNOWN",
        reason: outcome.reason,
        confidence: outcome.confidence,
        ...quota,
      });
      return c.json(body, 200);
    }

    const body = ScanFoundResponseSchema.parse({
      status: "FOUND",
      source: outcome.source,
      ...(outcome.refreshCooldownSeconds !== undefined
        ? { refreshCooldownSeconds: outcome.refreshCooldownSeconds }
        : {}),
      ...outcome.profile,
      ...quota,
    });

    return c.json(body, 200);
  });

  app.post("/api/search", requireAuth, async (c) => {
    const user = c.get("user");

    // Per-minute burst limit to protect Redis & enrichment from scraping loops
    if (deps.redis.consumeRateBucket) {
      const bucket = await deps.redis.consumeRateBucket(
        `rl:srch:${user.emailHash}`,
        SEARCH_BURST_LIMIT_PER_MIN,
        SEARCH_BURST_TTL_SECONDS,
      );
      if (!bucket.allowed) {
        c.header("Retry-After", String(SEARCH_BURST_TTL_SECONDS));
        const quota = await readCurrentQuota(user.emailHash);
        return c.json(
          {
            error: "RATE_LIMIT_EXCEEDED",
            scope: "user",
            message: "Terlalu banyak pencarian dalam 1 menit. Tunggu sebentar lalu coba lagi.",
            ...quota,
          },
          429,
        );
      }
    }

    const jsonResult = await readBoundedJson(c);
    if (!jsonResult.ok) {
      return c.json(
        { error: jsonResult.error, message: jsonResult.message },
        jsonResult.status,
      );
    }

    const validated = ManualSearchBodySchema.safeParse(jsonResult.data);
    if (!validated.success) {
      return c.json(
        {
          error: "INVALID_REQUEST",
          message: "Parameter pencarian mobil tidak valid.",
        },
        400,
      );
    }

    const quotaGate = createQuotaGate(user.emailHash);
    const outcome = await orchestrator.scan(
      {
        kind: "manual_lookup",
        ...validated.data,
      },
      quotaGate,
    );

    if (outcome.status !== "FOUND") {
      return c.json(
        {
          error: "INVALID_REQUEST",
          message: "Mobil tidak dapat diproses.",
        },
        400,
      );
    }

    const quota = outcome.quota ?? (await readCurrentQuota(user.emailHash));
    const body = ScanFoundResponseSchema.parse({
      status: "FOUND",
      source: outcome.source,
      ...(outcome.refreshCooldownSeconds !== undefined
        ? { refreshCooldownSeconds: outcome.refreshCooldownSeconds }
        : {}),
      ...outcome.profile,
      ...quota,
    });

    return c.json(body, 200);
  });

  return app;
}
