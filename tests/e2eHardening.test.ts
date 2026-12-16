import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config.js";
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
} from "../src/ports.js";
import type { CarProfileData } from "../src/scan/schema.js";

const PROD_ORIGIN = "https://waink-web.vercel.app";
const UNTRUSTED_ORIGIN = "https://evil-scanner.example.com";
const TEST_EMAIL = "owner.personal@gmail.com";
const TEST_JWT = "header.payload.signature-secret-jwt";

const SAMPLE_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const SAMPLE_JPEG_BASE64 = Buffer.from(SAMPLE_JPEG_BYTES).toString("base64");

function makeImageForm(bytes: Uint8Array = SAMPLE_JPEG_BYTES): FormData {
  const form = new FormData();
  form.append(
    "image",
    new Blob([bytes], { type: "image/jpeg" }),
    "capture.jpg",
  );
  return form;
}

class SpyRedisStore implements RedisStore {
  public readonly counters = new Map<string, number>();
  public readonly profiles = new Map<string, CarProfileData>();
  public readonly touchedKeys: string[] = [];

  async ping(): Promise<boolean> {
    return true;
  }

  async getCounters(
    userKey: string,
    globalKey: string,
  ): Promise<{ userCount: number; globalCount: number }> {
    this.touchedKeys.push(userKey, globalKey);
    return {
      userCount: this.counters.get(userKey) ?? 0,
      globalCount: this.counters.get(globalKey) ?? 0,
    };
  }

  async consumeQuota(params: ConsumeQuotaParams): Promise<ConsumeQuotaResult> {
    this.touchedKeys.push(params.userKey, params.globalKey);
    const userCount = this.counters.get(params.userKey) ?? 0;
    const globalCount = this.counters.get(params.globalKey) ?? 0;

    if (userCount >= params.userLimit) {
      return { allowed: false, exceededBy: "user", userCount, globalCount };
    }
    if (globalCount >= params.globalLimit) {
      return { allowed: false, exceededBy: "global", userCount, globalCount };
    }

    const nextUser = userCount + 1;
    const nextGlobal = globalCount + 1;
    this.counters.set(params.userKey, nextUser);
    this.counters.set(params.globalKey, nextGlobal);
    return { allowed: true, userCount: nextUser, globalCount: nextGlobal };
  }

  async getCarProfile(slug: string): Promise<CarProfileData | null> {
    this.touchedKeys.push(`car:${slug}`);
    return this.profiles.get(`car:${slug}`) ?? null;
  }

  async setCarProfile(slug: string, profile: CarProfileData): Promise<void> {
    this.touchedKeys.push(`car:${slug}`);
    this.profiles.set(`car:${slug}`, profile);
  }

  async acquireRefreshCooldown(
    slug: string,
    ttlSeconds: number,
  ): Promise<RefreshCooldownResult> {
    this.touchedKeys.push(`rl:ref:${slug}`);
    return { acquired: true, ttlRemainingSeconds: ttlSeconds };
  }

  async releaseRefreshCooldown(slug: string): Promise<void> {
    this.touchedKeys.push(`rl:ref:${slug}`);
  }
}

function buildProdHarness(overrides?: {
  config?: Partial<ApiConfig>;
  vision?: CarVisionIdentifier;
  enricher?: CarMarketEnricher;
}) {
  const redis = new SpyRedisStore();
  const logs: Array<{
    level: "info" | "warn" | "error";
    message: string;
    meta?: Record<string, unknown>;
  }> = [];
  const logger: Logger = {
    info: (message, meta) => logs.push({ level: "info", message, meta }),
    warn: (message, meta) => logs.push({ level: "warn", message, meta }),
    error: (message, meta) => logs.push({ level: "error", message, meta }),
  };

  const now = new Date("2026-12-16T02:00:00Z"); // 09:00 WIB

  const tokenVerifier: GoogleTokenVerifier = {
    verifyIdToken: async (token) => {
      if (token !== TEST_JWT) {
        throw new Error("Invalid Google ID token");
      }
      return {
        email: TEST_EMAIL,
        emailVerified: true,
        aud: "prod-client.apps.googleusercontent.com",
        exp: Math.floor(now.getTime() / 1000) + 3600,
        sub: "google-sub-prod",
      };
    },
  };

  let enrichCalls = 0;
  const vision: CarVisionIdentifier = overrides?.vision ?? {
    identify: async () => ({
      isCar: true,
      make: "Honda",
      model: "Brio RS",
      generation: "Gen 2",
      yearStart: 2018,
      yearEnd: 2023,
      bodyType: "City Car",
      confidence: 0.94,
    }),
  };

  const enricher: CarMarketEnricher = overrides?.enricher ?? {
    enrich: async () => {
      enrichCalls += 1;
      return {
        pricing: {
          fallbackMin: 145_000_000,
          fallbackMax: 185_000_000,
          samples: [{ priceIdr: 165_000_000, note: "Cash 2021 CVT" }],
          variants: [{ label: "RS CVT", min: 160_000_000, max: 185_000_000 }],
          launchNewRange: "175jt - 190jt",
          stillSoldNew: true,
          currentNewOtr: "~243jt",
        },
        specs: {
          engine: "1.2L i-VTEC",
          transmission: "MT/CVT",
          seats: 5,
          fuelEconomy: "16-20 km/L",
        },
        features: {
          safety: [{ name: "Dual Front Airbags + ABS/EBD", status: "standard" }],
          comfort: [{ name: "Smart Entry + Push Start", status: "trim_only" }],
          infotainment: [{ name: "Touchscreen Audio", status: "standard" }],
        },
        pros: ["Irit BBM", "Handling lincah di kota"],
        cons: ["Bagasi kompak"],
      };
    },
  };

  const deps: AppDependencies = {
    config: {
      corsOrigins: [PROD_ORIGIN],
      googleClientId: "prod-client.apps.googleusercontent.com",
      allowedEmails: [TEST_EMAIL],
      dailyLimitUser: 2,
      dailyLimitGlobal: 200,
      ...overrides?.config,
    },
    tokenVerifier,
    redis,
    vision,
    enricher,
    clock: () => now,
    logger,
  };

  return {
    app: createApp(deps),
    redis,
    logs,
    getEnrichCalls: () => enrichCalls,
  };
}

describe("Production hardening E2E, CORS matrix & UU PDP privacy audit", () => {
  it("verifies full cross-origin preflight -> authenticated fresh scan -> cache hit -> 429 rate-limit flow", async () => {
    const { app, redis, logs, getEnrichCalls } = buildProdHarness();

    // 1. OPTIONS 204 preflight
    const preflight = await app.request("/api/scan", {
      method: "OPTIONS",
      headers: {
        Origin: PROD_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Content-Type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(
      PROD_ORIGIN,
    );
    expect(preflight.headers.get("Vary")).toContain("Origin");

    // 2. First authenticated scan -> 200 fresh
    const firstScan = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(),
    });
    expect(firstScan.status).toBe(200);
    expect(firstScan.headers.get("Access-Control-Allow-Origin")).toBe(
      PROD_ORIGIN,
    );
    expect(firstScan.headers.get("Vary")).toContain("Origin");
    const firstBody = await firstScan.json();
    expect(firstBody).toMatchObject({
      status: "FOUND",
      source: "fresh",
      quotaRemaining: 1,
      dailyLimit: 2,
    });
    expect(getEnrichCalls()).toBe(1);

    // 3. Second authenticated scan -> 200 cache hit (zero extra Gemini enrich call & quota intact!)
    const secondScan = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(),
    });
    expect(secondScan.status).toBe(200);
    expect(secondScan.headers.get("Access-Control-Allow-Origin")).toBe(
      PROD_ORIGIN,
    );
    expect(secondScan.headers.get("Vary")).toContain("Origin");
    const secondBody = await secondScan.json();
    expect(secondBody).toMatchObject({
      status: "FOUND",
      source: "cache",
      quotaRemaining: 1,
      dailyLimit: 2,
    });
    expect(getEnrichCalls()).toBe(1);

    // 4. Another fresh scan (cache miss) consumes final remaining quota (1 -> 0)
    redis.profiles.clear();
    const freshSecond = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(),
    });
    expect(freshSecond.status).toBe(200);
    expect(await freshSecond.json()).toMatchObject({
      status: "FOUND",
      source: "fresh",
      quotaRemaining: 0,
    });

    // 5. Next fresh scan -> 429 rate-limit exceeded with exact CORS headers
    redis.profiles.clear();
    const thirdScan = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(),
    });
    expect(thirdScan.status).toBe(429);
    expect(thirdScan.headers.get("Access-Control-Allow-Origin")).toBe(
      PROD_ORIGIN,
    );
    expect(thirdScan.headers.get("Vary")).toContain("Origin");
    const thirdBody = await thirdScan.json();
    expect(thirdBody).toMatchObject({
      error: "RATE_LIMIT_EXCEEDED",
      scope: "user",
      quotaRemaining: 0,
    });

    // UU PDP audit: zero raw emails, zero JWTs, zero base64 image payloads in logs or Redis keys
    const auditBlob = JSON.stringify({
      logs,
      touchedKeys: redis.touchedKeys,
    });
    expect(auditBlob).not.toContain(TEST_EMAIL);
    expect(auditBlob).not.toContain(TEST_JWT);
    expect(auditBlob).not.toContain(SAMPLE_JPEG_BASE64);
    expect(auditBlob).not.toContain("data:image/");
  });

  it("preserves exact production CORS headers and Vary: Origin across 401, 413, and 502 error responses", async () => {
    // 401 unauthorized
    const { app } = buildProdHarness();
    const res401 = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: "Bearer invalid-token",
      },
      body: makeImageForm(),
    });
    expect(res401.status).toBe(401);
    expect(res401.headers.get("Access-Control-Allow-Origin")).toBe(PROD_ORIGIN);
    expect(res401.headers.get("Vary")).toContain("Origin");

    // 413 payload too large (> 1.5 MB)
    const oversizedBytes = new Uint8Array(1_600_000);
    oversizedBytes[0] = 0xff;
    oversizedBytes[1] = 0xd8;
    oversizedBytes[2] = 0xff;
    const res413 = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(oversizedBytes),
    });
    expect(res413.status).toBe(413);
    expect(res413.headers.get("Access-Control-Allow-Origin")).toBe(PROD_ORIGIN);
    expect(res413.headers.get("Vary")).toContain("Origin");

    // 502 upstream Gemini failure (must never leak base64 or email into logs/response)
    const failingHarness = buildProdHarness({
      vision: {
        identify: async () => {
          throw new Error(
            `Gemini gateway 503 with inline payload ${SAMPLE_JPEG_BASE64}`,
          );
        },
      },
    });
    const res502 = await failingHarness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: PROD_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(),
    });
    expect(res502.status).toBe(502);
    expect(res502.headers.get("Access-Control-Allow-Origin")).toBe(PROD_ORIGIN);
    expect(res502.headers.get("Vary")).toContain("Origin");

    const body502 = await res502.json();
    expect(body502).toMatchObject({ error: "UPSTREAM_ERROR" });

    const serialized502 = JSON.stringify({
      body502,
      logs: failingHarness.logs,
    });
    expect(serialized502).not.toContain(SAMPLE_JPEG_BASE64);
    expect(serialized502).not.toContain(TEST_EMAIL);
    expect(serialized502).not.toContain(TEST_JWT);

    // Untrusted origin must NOT receive Access-Control-Allow-Origin on 502
    const untrusted502 = await failingHarness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: UNTRUSTED_ORIGIN,
        Authorization: `Bearer ${TEST_JWT}`,
      },
      body: makeImageForm(),
    });
    expect(untrusted502.status).toBe(502);
    expect(untrusted502.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(untrusted502.headers.get("Vary")).toContain("Origin");
  });

  it("loads runtime config with Vercel Marketplace KV_REST_API_* fallback aliases", () => {
    const config = loadRuntimeConfig({
      GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
      CORS_ORIGINS: PROD_ORIGIN,
      KV_REST_API_URL: "https://example.upstash.io",
      KV_REST_API_TOKEN: "kv-token",
      GEMINI_API_KEY: "AIza-test",
    });

    expect(config.upstashRedisRestUrl).toBe("https://example.upstash.io");
    expect(config.upstashRedisRestToken).toBe("kv-token");
    expect(config.corsOrigins).toEqual([PROD_ORIGIN]);
  });
});
