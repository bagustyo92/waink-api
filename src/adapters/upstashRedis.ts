import { Redis } from "@upstash/redis";
import type {
  ConsumeQuotaParams,
  ConsumeQuotaResult,
  RedisStore,
} from "../ports.js";

const ATOMIC_DUAL_RATE_LIMIT_LUA = `
local userKey = KEYS[1]
local globalKey = KEYS[2]
local userLimit = tonumber(ARGV[1])
local globalLimit = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])

local userCount = tonumber(redis.call('GET', userKey) or '0')
local globalCount = tonumber(redis.call('GET', globalKey) or '0')

if userCount >= userLimit then
  return {0, 'user', userCount, globalCount}
end
if globalCount >= globalLimit then
  return {0, 'global', userCount, globalCount}
end

local newUser = redis.call('INCR', userKey)
if newUser == 1 or redis.call('TTL', userKey) < 0 then
  redis.call('EXPIRE', userKey, ttl)
end

local newGlobal = redis.call('INCR', globalKey)
if newGlobal == 1 or redis.call('TTL', globalKey) < 0 then
  redis.call('EXPIRE', globalKey, ttl)
end

return {1, 'ok', newUser, newGlobal}
`;

function toNonNegativeInt(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return Math.max(0, Math.floor(raw));
  }
  if (typeof raw === "string") {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
  }
  return 0;
}

export function createUpstashRedisStore(params: {
  url: string;
  token: string;
}): RedisStore {
  const redis = new Redis({
    url: params.url,
    token: params.token,
  });

  return {
    async ping(): Promise<boolean> {
      const pong = await redis.ping();
      return pong === "PONG";
    },

    async getCounters(
      userKey: string,
      globalKey: string,
    ): Promise<{ userCount: number; globalCount: number }> {
      const [rawUser, rawGlobal] = await redis.mget<
        [number | string | null, number | string | null]
      >(userKey, globalKey);

      return {
        userCount: toNonNegativeInt(rawUser),
        globalCount: toNonNegativeInt(rawGlobal),
      };
    },

    async consumeQuota(
      quotaParams: ConsumeQuotaParams,
    ): Promise<ConsumeQuotaResult> {
      const result = await redis.eval<
        [number, number, number],
        [number, string, number, number]
      >(
        ATOMIC_DUAL_RATE_LIMIT_LUA,
        [quotaParams.userKey, quotaParams.globalKey],
        [
          quotaParams.userLimit,
          quotaParams.globalLimit,
          quotaParams.ttlSeconds,
        ],
      );

      const allowed = Number(result[0]) === 1;
      const reason = String(result[1]);
      const userCount = toNonNegativeInt(result[2]);
      const globalCount = toNonNegativeInt(result[3]);

      if (!allowed) {
        return {
          allowed: false,
          exceededBy: reason === "global" ? "global" : "user",
          userCount,
          globalCount,
        };
      }

      return {
        allowed: true,
        userCount,
        globalCount,
      };
    },
  };
}
