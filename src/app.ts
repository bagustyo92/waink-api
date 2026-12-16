import { Hono } from "hono";
import { googleAuthMiddleware } from "./middleware/auth.js";
import {
  applyCorsHeaders,
  buildAllowedOriginSet,
  corsMiddleware,
} from "./middleware/cors.js";
import {
  rateLimitMiddleware,
  type RateLimitVariables,
} from "./middleware/rateLimit.js";
import {
  scanPayloadMiddleware,
  type ScanPayloadVariables,
} from "./middleware/scanPayload.js";
import type { AppDependencies } from "./ports.js";
import { buildQuotaKeys, computeQuotaSnapshot } from "./quotaWindow.js";
import {
  createScanOrchestrator,
  UpstreamServiceError,
} from "./scan/orchestrator.js";
import {
  ScanFoundResponseSchema,
  ScanUnknownResponseSchema,
} from "./scan/schema.js";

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

type AppVariables = RateLimitVariables & ScanPayloadVariables;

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

  app.onError((err, c) => {
    applyCorsHeaders(c, allowedOrigins);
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
    clock,
    logger,
  });

  const parseScanPayload = scanPayloadMiddleware(logger);

  const requireQuota = rateLimitMiddleware({
    redis: deps.redis,
    dailyLimitUser: deps.config.dailyLimitUser,
    dailyLimitGlobal: deps.config.dailyLimitGlobal,
    clock,
    logger,
  });

  app.get("/api/session", requireAuth, async (c) => {
    const user = c.get("user");
    const { userKey, globalKey, window } = buildQuotaKeys(
      user.emailHash,
      clock(),
    );

    const { userCount, globalCount } = await deps.redis.getCounters(
      userKey,
      globalKey,
    );

    const quota = computeQuotaSnapshot({
      userCount,
      globalCount,
      dailyLimitUser: deps.config.dailyLimitUser,
      dailyLimitGlobal: deps.config.dailyLimitGlobal,
      resetAt: window.resetAt,
    });

    return c.json({ authenticated: true, ...quota }, 200);
  });

  app.post(
    "/api/scan",
    requireAuth,
    parseScanPayload,
    requireQuota,
    async (c) => {
      const quota = c.get("quota");
      const parsedScan = c.get("parsedScan");
      const outcome = await orchestrator.scan(parsedScan);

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
    },
  );

  return app;
}
