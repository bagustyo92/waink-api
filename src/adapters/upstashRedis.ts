import { Redis } from "@upstash/redis";
import type {
  ConsumeQuotaParams,
  ConsumeQuotaResult,
  RateBucketResult,
  RedisStore,
  RefreshCooldownResult,
  SessionRecord,
} from "../ports.js";
import { CarProfileDataSchema, type CarProfileData } from "../scan/schema.js";

const CAR_CACHE_KEY_PREFIX = "car:v2:";
const SESSION_KEY_PREFIX = "sess:";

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

const ATOMIC_REFRESH_COOLDOWN_LUA = `
local cooldownKey = KEYS[1]
local ttl = tonumber(ARGV[1])

local setOk = redis.call('SET', cooldownKey, '1', 'NX', 'EX', ttl)
if setOk then
  return {1, ttl}
end

local remaining = tonumber(redis.call('TTL', cooldownKey))
if not remaining or remaining < 1 then
  remaining = 1
end
return {0, remaining}
`;

const ATOMIC_RATE_BUCKET_LUA = `
local bucketKey = KEYS[1]
local limit = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])

local current = tonumber(redis.call('GET', bucketKey) or '0')
if current >= limit then
  return {0, current}
end

local nextCount = redis.call('INCR', bucketKey)
if nextCount == 1 or redis.call('TTL', bucketKey) < 0 then
  redis.call('EXPIRE', bucketKey, ttl)
end

return {1, nextCount}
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

function parseSessionRecord(raw: unknown): SessionRecord | null {
  if (!raw) {
    return null;
  }
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof candidate !== "object" || candidate === null) {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  if (
    typeof record.emailHash === "string" &&
    record.emailHash.length > 0 &&
    typeof record.createdAt === "string" &&
    record.createdAt.length > 0
  ) {
    return {
      emailHash: record.emailHash,
      createdAt: record.createdAt,
    };
  }
  return null;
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

    async getCarProfile(slug: string): Promise<CarProfileData | null> {
      const raw = await redis.get<unknown>(`${CAR_CACHE_KEY_PREFIX}${slug}`);
      if (!raw) {
        return null;
      }

      let candidate: unknown = raw;
      if (typeof raw === "string") {
        try {
          candidate = JSON.parse(raw);
        } catch {
          return null;
        }
      }

      const parsed = CarProfileDataSchema.safeParse(candidate);
      return parsed.success ? parsed.data : null;
    },

    async setCarProfile(
      slug: string,
      profile: CarProfileData,
      ttlSeconds: number,
    ): Promise<void> {
      await redis.set(
        `${CAR_CACHE_KEY_PREFIX}${slug}`,
        JSON.stringify(profile),
        {
          ex: ttlSeconds,
        },
      );
    },

    async acquireRefreshCooldown(
      slug: string,
      ttlSeconds: number,
    ): Promise<RefreshCooldownResult> {
      const result = await redis.eval<[number], [number, number]>(
        ATOMIC_REFRESH_COOLDOWN_LUA,
        [`rl:ref:${slug}`],
        [ttlSeconds],
      );

      return {
        acquired: Number(result[0]) === 1,
        ttlRemainingSeconds: Math.max(1, toNonNegativeInt(result[1])),
      };
    },

    async releaseRefreshCooldown(slug: string): Promise<void> {
      await redis.del(`rl:ref:${slug}`);
    },

    async createSession(
      tokenHash: string,
      record: SessionRecord,
      ttlSeconds: number,
    ): Promise<void> {
      await redis.set(
        `${SESSION_KEY_PREFIX}${tokenHash}`,
        JSON.stringify(record),
        {
          ex: ttlSeconds,
        },
      );
    },

    async getAndTouchSession(
      tokenHash: string,
      ttlSeconds: number,
    ): Promise<SessionRecord | null> {
      const key = `${SESSION_KEY_PREFIX}${tokenHash}`;
      const raw = await redis.get<unknown>(key);
      const parsed = parseSessionRecord(raw);
      if (!parsed) {
        return null;
      }
      await redis.expire(key, ttlSeconds);
      return parsed;
    },

    async deleteSession(tokenHash: string): Promise<void> {
      await redis.del(`${SESSION_KEY_PREFIX}${tokenHash}`);
    },

    async consumeRateBucket(
      key: string,
      limit: number,
      ttlSeconds: number,
    ): Promise<RateBucketResult> {
      const result = await redis.eval<[number, number], [number, number]>(
        ATOMIC_RATE_BUCKET_LUA,
        [key],
        [limit, ttlSeconds],
      );
      return {
        allowed: Number(result[0]) === 1,
        count: toNonNegativeInt(result[1]),
      };
    },
  };
}
