import type { MiddlewareHandler } from "hono";
import type { Clock, Logger, RedisStore } from "../ports.js";
import {
  buildQuotaKeys,
  computeQuotaSnapshot,
  RATE_LIMIT_TTL_SECONDS,
  type QuotaSnapshot,
} from "../quotaWindow.js";
import type { AuthVariables } from "./auth.js";

export interface RateLimitVariables extends AuthVariables {
  quota: QuotaSnapshot;
}

export interface RateLimitMiddlewareOptions {
  redis: RedisStore;
  dailyLimitUser: number;
  dailyLimitGlobal: number;
  clock: Clock;
  logger: Logger;
}

export function rateLimitMiddleware(
  options: RateLimitMiddlewareOptions,
): MiddlewareHandler<{ Variables: RateLimitVariables }> {
  return async (c, next) => {
    const user = c.get("user");
    const { userKey, globalKey, window } = buildQuotaKeys(
      user.emailHash,
      options.clock(),
    );

    const result = await options.redis.consumeQuota({
      userKey,
      globalKey,
      userLimit: options.dailyLimitUser,
      globalLimit: options.dailyLimitGlobal,
      ttlSeconds: RATE_LIMIT_TTL_SECONDS,
    });

    if (!result.allowed) {
      const scope = result.exceededBy ?? "user";
      options.logger.warn("rate_limit_exceeded", {
        scope,
        userHashPrefix: user.emailHash.slice(0, 8),
        dateKey: window.dateKey,
      });

      c.header("Retry-After", String(window.secondsUntilReset));
      return c.json(
        {
          error: "RATE_LIMIT_EXCEEDED",
          scope,
          message:
            scope === "global"
              ? "Kuota harian global WAiNK telah tercapai. Coba lagi pukul 00:00 WIB."
              : `Kuota harian kamu (${options.dailyLimitUser} scan/hari) sudah habis. Reset pukul 00:00 WIB.`,
          quotaRemaining: 0,
          dailyLimit: options.dailyLimitUser,
          resetAt: window.resetAt,
        },
        429,
      );
    }

    c.set(
      "quota",
      computeQuotaSnapshot({
        userCount: result.userCount,
        globalCount: result.globalCount,
        dailyLimitUser: options.dailyLimitUser,
        dailyLimitGlobal: options.dailyLimitGlobal,
        resetAt: window.resetAt,
      }),
    );

    await next();
  };
}
