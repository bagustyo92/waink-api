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
import type { AppDependencies } from "./ports.js";
import { buildQuotaKeys, computeQuotaSnapshot } from "./quotaWindow.js";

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

export function createApp(deps: AppDependencies) {
  const clock = deps.clock ?? (() => new Date());
  const logger = deps.logger ?? defaultLogger;
  const allowedOrigins = buildAllowedOriginSet(deps.config.corsOrigins);

  const app = new Hono<{ Variables: RateLimitVariables }>();

  app.use("*", corsMiddleware(allowedOrigins));

  app.onError((err, c) => {
    applyCorsHeaders(c, allowedOrigins);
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

  app.post("/api/scan", requireAuth, requireQuota, (c) => {
    const quota = c.get("quota");
    return c.json({ status: "STUB", ...quota }, 200);
  });

  return app;
}
