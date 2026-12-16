import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type {
  ApiConfig,
  AppDependencies,
  CarMarketEnricher,
  CarVisionIdentifier,
  ConsumeQuotaParams,
  ConsumeQuotaResult,
  GoogleTokenVerifier,
  Logger,
  RedisStore,
  RefreshCooldownResult,
  VerifiedTokenClaims,
} from "../src/ports.js";
import type { CarProfileData } from "../src/scan/schema.js";

const DEFAULT_CONFIG: ApiConfig = {
  corsOrigins: ["http://localhost:5173", "https://waink-web.vercel.app"],
  googleClientId: "test-client-id.apps.googleusercontent.com",
  allowedEmails: [],
  dailyLimitUser: 15,
  dailyLimitGlobal: 200,
};

const FIXED_NOW = new Date("2026-12-15T05:00:00Z"); // 2026-12-15 12:00:00 WIB

const TINY_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);

function makeTestImageForm(): FormData {
  const form = new FormData();
  form.append(
    "image",
    new Blob([TINY_JPEG_BYTES], { type: "image/jpeg" }),
    "car.jpg",
  );
  return form;
}

const DEFAULT_VISION: CarVisionIdentifier = {
  identify: async () => ({
    isCar: true,
    make: "Mitsubishi",
    model: "Xpander Cross",
    generation: "Gen 1",
    yearStart: 2019,
    yearEnd: 2022,
    bodyType: "Low SUV",
    confidence: 0.92,
  }),
};

const DEFAULT_ENRICHER: CarMarketEnricher = {
  enrich: async () => ({
    pricing: {
      fallbackMin: 195_000_000,
      fallbackMax: 245_000_000,
      samples: [{ priceIdr: 220_000_000, note: "Cash" }],
      variants: [{ label: "AT Premium", min: 215_000_000, max: 245_000_000 }],
      launchNewRange: "267jt - 286jt",
      stillSoldNew: true,
      currentNewOtr: "~325jt",
    },
    specs: {
      engine: "1.5L Bensin",
      transmission: "MT/AT",
      seats: 7,
      fuelEconomy: "12-15 km/L",
    },
    features: {
      safety: [{ name: "Dual Airbags", status: "standard" }],
      comfort: [{ name: "Keyless + Push Start", status: "standard" }],
      infotainment: [{ name: "CarPlay / Android Auto", status: "standard" }],
    },
    pros: ["Suspensi empuk"],
    cons: ["Tarikan atas santai"],
  }),
};

interface FakeRedisRecord {
  count: number;
  ttlSeconds: number;
}

class InMemoryRedisStore implements RedisStore {
  public readonly entries = new Map<string, FakeRedisRecord>();
  public readonly carCache = new Map<string, CarProfileData>();
  public healthy = true;
  public throwOnPing = false;

  async ping(): Promise<boolean> {
    if (this.throwOnPing) {
      throw new Error("Redis connection refused");
    }
    return this.healthy;
  }

  async getCounters(
    userKey: string,
    globalKey: string,
  ): Promise<{ userCount: number; globalCount: number }> {
    return {
      userCount: this.entries.get(userKey)?.count ?? 0,
      globalCount: this.entries.get(globalKey)?.count ?? 0,
    };
  }

  async consumeQuota(params: ConsumeQuotaParams): Promise<ConsumeQuotaResult> {
    const userCount = this.entries.get(params.userKey)?.count ?? 0;
    const globalCount = this.entries.get(params.globalKey)?.count ?? 0;

    if (userCount >= params.userLimit) {
      return { allowed: false, exceededBy: "user", userCount, globalCount };
    }
    if (globalCount >= params.globalLimit) {
      return { allowed: false, exceededBy: "global", userCount, globalCount };
    }

    const nextUser = userCount + 1;
    const nextGlobal = globalCount + 1;
    this.entries.set(params.userKey, { count: nextUser, ttlSeconds: params.ttlSeconds });
    this.entries.set(params.globalKey, { count: nextGlobal, ttlSeconds: params.ttlSeconds });

    return { allowed: true, userCount: nextUser, globalCount: nextGlobal };
  }

  async getCarProfile(slug: string): Promise<CarProfileData | null> {
    return this.carCache.get(`car:${slug}`) ?? null;
  }

  async setCarProfile(slug: string, profile: CarProfileData): Promise<void> {
    this.carCache.set(`car:${slug}`, profile);
  }

  async acquireRefreshCooldown(
    _slug: string,
    ttlSeconds: number,
  ): Promise<RefreshCooldownResult> {
    return { acquired: true, ttlRemainingSeconds: ttlSeconds };
  }

  async releaseRefreshCooldown(_slug: string): Promise<void> {}
}

interface LogEntry {
  level: "info" | "warn" | "error";
  message: string;
  meta?: Record<string, unknown>;
}

function createTestHarness(overrides?: {
  config?: Partial<ApiConfig>;
  tokenVerifier?: GoogleTokenVerifier;
  redis?: InMemoryRedisStore;
  now?: Date;
}) {
  const redis = overrides?.redis ?? new InMemoryRedisStore();
  const logs: LogEntry[] = [];
  const logger: Logger = {
    info: (message, meta) => logs.push({ level: "info", message, meta }),
    warn: (message, meta) => logs.push({ level: "warn", message, meta }),
    error: (message, meta) => logs.push({ level: "error", message, meta }),
  };

  const defaultClaims: VerifiedTokenClaims = {
    email: "driver@example.com",
    emailVerified: true,
    aud: DEFAULT_CONFIG.googleClientId,
    exp: Math.floor(FIXED_NOW.getTime() / 1000) + 3600,
    sub: "google-sub-123",
  };

  const tokenVerifier: GoogleTokenVerifier = overrides?.tokenVerifier ?? {
    verifyIdToken: async (token) => {
      if (token === "valid-token") return defaultClaims;
      throw new Error("Invalid Google ID token");
    },
  };

  const deps: AppDependencies = {
    config: { ...DEFAULT_CONFIG, ...overrides?.config },
    tokenVerifier,
    redis,
    vision: DEFAULT_VISION,
    enricher: DEFAULT_ENRICHER,
    clock: () => overrides?.now ?? FIXED_NOW,
    logger,
  };

  return { app: createApp(deps), redis, logs };
}

describe("waink-api HTTP seam", () => {
  describe("CORS preflight and exact origin whitelist", () => {
    it("returns 204 for OPTIONS preflight from a whitelisted origin without requiring auth", async () => {
      const { app } = createTestHarness({
        tokenVerifier: {
          verifyIdToken: async () => {
            throw new Error("Should not verify JWT on OPTIONS preflight");
          },
        },
      });

      const res = await app.request("/api/scan", {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
      });

      expect(res.status).toBe(204);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
      expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
      expect(res.headers.get("Access-Control-Allow-Methods")).toContain("GET");
      expect(res.headers.get("Access-Control-Allow-Methods")).toContain("OPTIONS");
      expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
      expect(res.headers.get("Access-Control-Allow-Headers")).toContain("Content-Type");
      expect(res.headers.get("Access-Control-Max-Age")).toBe("86400");
      expect(res.headers.get("Vary")).toContain("Origin");
    });

    it("omits Access-Control-Allow-Origin for non-whitelisted origins and ignores wildcard entries", async () => {
      const { app } = createTestHarness({
        config: {
          corsOrigins: ["*", "https://waink-web.vercel.app"],
        },
      });

      const res = await app.request("/api/scan", {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example.com",
          "Access-Control-Request-Method": "POST",
        },
      });

      expect(res.status).toBe(204);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
      expect(res.headers.get("Vary")).toContain("Origin");
    });
  });

  describe("GET /api/health", () => {
    it("returns 200 with Redis connected and CORS headers", async () => {
      const { app } = createTestHarness();

      const res = await app.request("/api/health", {
        method: "GET",
        headers: { Origin: "https://waink-web.vercel.app" },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://waink-web.vercel.app");
      expect(res.headers.get("Vary")).toContain("Origin");

      const body = await res.json();
      expect(body).toEqual({
        status: "ok",
        redis: "connected",
        timestamp: "2026-12-15T05:00:00.000Z",
      });
    });

    it("returns 503 degraded with CORS headers when Redis is unreachable", async () => {
      const redis = new InMemoryRedisStore();
      redis.throwOnPing = true;
      const { app } = createTestHarness({ redis });

      const res = await app.request("/api/health", {
        method: "GET",
        headers: { Origin: "http://localhost:5173" },
      });

      expect(res.status).toBe(503);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");

      const body = await res.json();
      expect(body).toEqual({
        status: "degraded",
        redis: "disconnected",
        timestamp: "2026-12-15T05:00:00.000Z",
      });
    });
  });

  describe("Google JWT auth and GET /api/session", () => {
    it("returns 401 with CORS headers when Authorization header is missing", async () => {
      const { app } = createTestHarness();

      const res = await app.request("/api/session", {
        method: "GET",
        headers: { Origin: "http://localhost:5173" },
      });

      expect(res.status).toBe(401);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");
      const body = await res.json();
      expect(body).toMatchObject({ error: "UNAUTHORIZED" });
    });

    it("returns 401 with CORS headers when token is invalid", async () => {
      const { app, logs } = createTestHarness();

      const res = await app.request("/api/session", {
        method: "GET",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer bad-secret-jwt-token",
        },
      });

      expect(res.status).toBe(401);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");
      expect(JSON.stringify(logs)).not.toContain("bad-secret-jwt-token");
    });

    it("returns 401 with CORS headers when token is expired", async () => {
      const { app } = createTestHarness({
        tokenVerifier: {
          verifyIdToken: async () => ({
            email: "driver@example.com",
            emailVerified: true,
            aud: DEFAULT_CONFIG.googleClientId,
            exp: Math.floor(FIXED_NOW.getTime() / 1000) - 10,
            sub: "google-sub-123",
          }),
        },
      });

      const res = await app.request("/api/session", {
        method: "GET",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer expired-token",
        },
      });

      expect(res.status).toBe(401);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");
    });

    it("returns 401 with CORS headers when audience does not match GOOGLE_CLIENT_ID", async () => {
      const { app } = createTestHarness({
        tokenVerifier: {
          verifyIdToken: async () => ({
            email: "driver@example.com",
            emailVerified: true,
            aud: "other-app.apps.googleusercontent.com",
            exp: Math.floor(FIXED_NOW.getTime() / 1000) + 3600,
            sub: "google-sub-123",
          }),
        },
      });

      const res = await app.request("/api/session", {
        method: "GET",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer wrong-aud-token",
        },
      });

      expect(res.status).toBe(401);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");
    });

    it("returns 401 with CORS headers when email is not verified", async () => {
      const { app } = createTestHarness({
        tokenVerifier: {
          verifyIdToken: async () => ({
            email: "driver@example.com",
            emailVerified: false,
            aud: DEFAULT_CONFIG.googleClientId,
            exp: Math.floor(FIXED_NOW.getTime() / 1000) + 3600,
            sub: "google-sub-123",
          }),
        },
      });

      const res = await app.request("/api/session", {
        method: "GET",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer unverified-token",
        },
      });

      expect(res.status).toBe(401);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");
    });

    it("blocks non-whitelisted emails with 403 and CORS headers when ALLOWED_EMAILS is configured", async () => {
      const { app, logs } = createTestHarness({
        config: { allowedEmails: ["owner@example.com"] },
      });

      const res = await app.request("/api/session", {
        method: "GET",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer valid-token",
        },
      });

      expect(res.status).toBe(403);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");
      const body = await res.json();
      expect(body).toMatchObject({ error: "FORBIDDEN_EMAIL" });
      expect(JSON.stringify(logs)).not.toContain("driver@example.com");
      expect(JSON.stringify(body)).not.toContain("driver@example.com");
    });

    it("returns 200 with remaining quota without consuming a scan and without leaking PII", async () => {
      const { app, redis, logs } = createTestHarness({
        config: { allowedEmails: ["Driver@Example.com"] },
      });

      const res = await app.request("/api/session", {
        method: "GET",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer valid-token",
        },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");

      const body = await res.json();
      expect(body).toEqual({
        authenticated: true,
        quotaRemaining: 15,
        dailyLimit: 15,
        resetAt: "2026-12-16T00:00:00+07:00",
      });

      // Reading session must not burn quota
      expect(redis.entries.size).toBe(0);

      // Zero PII in response or server logs
      const serialized = JSON.stringify({ body, logs });
      expect(serialized).not.toContain("driver@example.com");
      expect(serialized).not.toContain("valid-token");
    });
  });

  describe("POST /api/scan and Upstash Redis dual rate limiter", () => {
    it("increments hashed-email and global Redis keys with 24h TTL and writes zero PII", async () => {
      const { app, redis, logs } = createTestHarness();

      const res = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer valid-token",
        },
        body: makeTestImageForm(),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");

      const body = await res.json();
      expect(body).toMatchObject({
        status: "FOUND",
        quotaRemaining: 14,
        dailyLimit: 15,
        resetAt: "2026-12-16T00:00:00+07:00",
      });

      const expectedUserKey =
        "rl:u:fe3818d7853904b4f8a25440eb141a797019d11777eb5de7f577ee162b386c2b:2026-12-15";
      const expectedGlobalKey = "rl:global:2026-12-15";

      expect(redis.entries.get(expectedUserKey)).toEqual({
        count: 1,
        ttlSeconds: 86400,
      });
      expect(redis.entries.get(expectedGlobalKey)).toEqual({
        count: 1,
        ttlSeconds: 86400,
      });

      const keysAndLogs = JSON.stringify({
        keys: Array.from(redis.entries.keys()),
        logs,
      });
      expect(keysAndLogs).not.toContain("driver@example.com");
      expect(keysAndLogs).not.toContain("valid-token");
    });

    it("returns 429 with reset timestamp and CORS headers after 15 user scans without incrementing global cap", async () => {
      const { app, redis } = createTestHarness();

      for (let i = 1; i <= 15; i += 1) {
        redis.carCache.clear();
        const res = await app.request("/api/scan", {
          method: "POST",
          headers: {
            Origin: "https://waink-web.vercel.app",
            Authorization: "Bearer valid-token",
          },
          body: makeTestImageForm(),
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body).toMatchObject({ quotaRemaining: 15 - i });
      }

      redis.carCache.clear();
      const sixteenth = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "https://waink-web.vercel.app",
          Authorization: "Bearer valid-token",
        },
        body: makeTestImageForm(),
      });

      expect(sixteenth.status).toBe(429);
      expect(sixteenth.headers.get("Access-Control-Allow-Origin")).toBe(
        "https://waink-web.vercel.app",
      );
      expect(sixteenth.headers.get("Vary")).toContain("Origin");
      expect(Number(sixteenth.headers.get("Retry-After"))).toBeGreaterThan(0);

      const body = await sixteenth.json();
      expect(body).toMatchObject({
        error: "RATE_LIMIT_EXCEEDED",
        scope: "user",
        quotaRemaining: 0,
        dailyLimit: 15,
        resetAt: "2026-12-16T00:00:00+07:00",
      });

      // Global counter stayed at 15 and did not increment on rejected 16th call
      expect(redis.entries.get("rl:global:2026-12-15")?.count).toBe(15);
    });

    it("returns 429 with scope global and CORS headers when the global daily cap is exceeded", async () => {
      const { app, redis } = createTestHarness({
        config: { dailyLimitUser: 15, dailyLimitGlobal: 2 },
        tokenVerifier: {
          verifyIdToken: async (token) => ({
            email: `${token}@example.com`,
            emailVerified: true,
            aud: DEFAULT_CONFIG.googleClientId,
            exp: Math.floor(FIXED_NOW.getTime() / 1000) + 3600,
            sub: `sub-${token}`,
          }),
        },
      });

      const first = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer user-a",
        },
        body: makeTestImageForm(),
      });
      redis.carCache.clear();
      const second = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer user-b",
        },
        body: makeTestImageForm(),
      });
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);

      redis.carCache.clear();
      const third = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer user-c",
        },
        body: makeTestImageForm(),
      });

      expect(third.status).toBe(429);
      expect(third.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(third.headers.get("Vary")).toContain("Origin");

      const body = await third.json();
      expect(body).toMatchObject({
        error: "RATE_LIMIT_EXCEEDED",
        scope: "global",
        quotaRemaining: 0,
        resetAt: "2026-12-16T00:00:00+07:00",
      });

      // Rejected third user should not have a primary daily quota counter created
      const primaryKeys = Array.from(redis.entries.keys()).filter(
        (key) => key.startsWith("rl:u:") || key.startsWith("rl:global:"),
      );
      expect(primaryKeys.length).toBe(3); // user-a, user-b, global
    });

    it("preserves CORS headers and Vary: Origin on unexpected 500 errors", async () => {
      const failingRedis = new InMemoryRedisStore();
      failingRedis.consumeQuota = async () => {
        throw new Error("Upstash timeout");
      };

      const { app, logs } = createTestHarness({ redis: failingRedis });

      const res = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer valid-token",
        },
        body: makeTestImageForm(),
      });

      expect(res.status).toBe(500);
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
      expect(res.headers.get("Vary")).toContain("Origin");

      const body = await res.json();
      expect(body).toMatchObject({ error: "INTERNAL_SERVER_ERROR" });
      expect(JSON.stringify(logs)).not.toContain("driver@example.com");
      expect(JSON.stringify(logs)).not.toContain("valid-token");
    });

    it("rolls over daily rate-limit keys at 00:00 WIB (UTC+7)", async () => {
      // 2026-12-15T17:30:00Z == 2026-12-16 00:30:00 WIB
      const { app, redis } = createTestHarness({
        now: new Date("2026-12-15T17:30:00Z"),
        tokenVerifier: {
          verifyIdToken: async () => ({
            email: "driver@example.com",
            emailVerified: true,
            aud: DEFAULT_CONFIG.googleClientId,
            exp: Math.floor(new Date("2026-12-15T18:30:00Z").getTime() / 1000),
            sub: "google-sub-123",
          }),
        },
      });

      const res = await app.request("/api/scan", {
        method: "POST",
        headers: {
          Origin: "http://localhost:5173",
          Authorization: "Bearer valid-token",
        },
        body: makeTestImageForm(),
      });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        resetAt: "2026-12-17T00:00:00+07:00",
      });
      expect(
        redis.entries.has(
          "rl:u:fe3818d7853904b4f8a25440eb141a797019d11777eb5de7f577ee162b386c2b:2026-12-16",
        ),
      ).toBe(true);
      expect(redis.entries.has("rl:global:2026-12-16")).toBe(true);
    });
  });
});
