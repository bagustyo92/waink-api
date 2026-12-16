import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type {
  ApiConfig,
  AppDependencies,
  CarMarketEnricher,
  CarVisionIdentifier,
  ConsumeQuotaParams,
  ConsumeQuotaResult,
  EnrichedCarDetails,
  GoogleTokenVerifier,
  Logger,
  RedisStore,
  SpecFetcher,
  VerifiedTokenClaims,
  VisionIdentification,
} from "../src/ports.js";
import {
  ScanFoundResponseSchema,
  type CarProfileData,
} from "../src/scan/schema.js";

const DEFAULT_CONFIG: ApiConfig = {
  corsOrigins: ["http://localhost:5173", "https://waink-web.vercel.app"],
  googleClientId: "test-client-id.apps.googleusercontent.com",
  allowedEmails: [],
  dailyLimitUser: 15,
  dailyLimitGlobal: 200,
};

const TINY_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);

function makeScanFormData(options?: {
  bytes?: Uint8Array;
  mimeType?: string;
  forceRefresh?: boolean;
}): FormData {
  const form = new FormData();
  const bytes = options?.bytes ?? TINY_JPEG_BYTES;
  const blob = new Blob([bytes], { type: options?.mimeType ?? "image/jpeg" });
  form.append("image", blob, "car.jpg");
  if (options?.forceRefresh) {
    form.append("forceRefresh", "true");
  }
  return form;
}

class InMemoryRedisStore implements RedisStore {
  public readonly quotaEntries = new Map<
    string,
    { count: number; ttlSeconds: number }
  >();
  public readonly carCache = new Map<
    string,
    { profile: CarProfileData; ttlSeconds: number }
  >();
  public readonly cooldowns = new Map<string, number>(); // key -> expiresAtMs

  constructor(private readonly getNowMs: () => number) {}

  async ping(): Promise<boolean> {
    return true;
  }

  async getCounters(userKey: string, globalKey: string) {
    return {
      userCount: this.quotaEntries.get(userKey)?.count ?? 0,
      globalCount: this.quotaEntries.get(globalKey)?.count ?? 0,
    };
  }

  async consumeQuota(params: ConsumeQuotaParams): Promise<ConsumeQuotaResult> {
    const userCount = this.quotaEntries.get(params.userKey)?.count ?? 0;
    const globalCount = this.quotaEntries.get(params.globalKey)?.count ?? 0;

    if (userCount >= params.userLimit) {
      return { allowed: false, exceededBy: "user", userCount, globalCount };
    }
    if (globalCount >= params.globalLimit) {
      return { allowed: false, exceededBy: "global", userCount, globalCount };
    }

    const nextUser = userCount + 1;
    const nextGlobal = globalCount + 1;
    this.quotaEntries.set(params.userKey, {
      count: nextUser,
      ttlSeconds: params.ttlSeconds,
    });
    this.quotaEntries.set(params.globalKey, {
      count: nextGlobal,
      ttlSeconds: params.ttlSeconds,
    });
    return { allowed: true, userCount: nextUser, globalCount: nextGlobal };
  }

  async getCarProfile(slug: string): Promise<CarProfileData | null> {
    return this.carCache.get(`car:${slug}`)?.profile ?? null;
  }

  async setCarProfile(
    slug: string,
    profile: CarProfileData,
    ttlSeconds: number,
  ): Promise<void> {
    this.carCache.set(`car:${slug}`, { profile, ttlSeconds });
  }

  async acquireRefreshCooldown(
    slug: string,
    ttlSeconds: number,
  ): Promise<{ acquired: boolean; ttlRemainingSeconds: number }> {
    const key = `rl:ref:${slug}`;
    const nowMs = this.getNowMs();
    const existingExp = this.cooldowns.get(key);
    if (existingExp && existingExp > nowMs) {
      return {
        acquired: false,
        ttlRemainingSeconds: Math.max(1, Math.ceil((existingExp - nowMs) / 1000)),
      };
    }
    this.cooldowns.set(key, nowMs + ttlSeconds * 1000);
    return { acquired: true, ttlRemainingSeconds: ttlSeconds };
  }

  async releaseRefreshCooldown(slug: string): Promise<void> {
    this.cooldowns.delete(`rl:ref:${slug}`);
  }
}

const DEFAULT_VISION_FOUND: VisionIdentification = {
  isCar: true,
  make: "Mitsubishi",
  model: "Xpander Cross",
  generation: "Gen 1",
  yearStart: 2019,
  yearEnd: 2022,
  bodyType: "Low SUV",
  confidence: 0.92,
};

const DEFAULT_ENRICHED: EnrichedCarDetails = {
  pricing: {
    fallbackMin: 195_000_000,
    fallbackMax: 245_000_000,
    samples: [
      { priceIdr: 30_000_000, note: "TDP 30jt angsuran 4.5jt/bln" },
      { priceIdr: 195_000_000, note: "Cash 2019 MT" },
      { priceIdr: 220_000_000, note: "Cash 2020 AT" },
      { priceIdr: 245_000_000, note: "Cash 2022 AT Premium" },
    ],
    variants: [
      { label: "MT (2019-2021)", min: 195_000_000, max: 218_000_000 },
      { label: "AT Premium", min: 215_000_000, max: 245_000_000 },
    ],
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
    safety: [
      { name: "Dual Airbags + ASC/HSA", status: "standard" },
      { name: "ADAS / 360 Cam", status: "unavailable" },
    ],
    comfort: [
      { name: "Keyless + Push Start", status: "standard" },
      { name: "Cruise Control", status: "standard" },
      { name: "Power Backdoor", status: "unavailable" },
    ],
    infotainment: [
      { name: "CarPlay / Android Auto", status: "standard" },
      { name: "Full LED Headlamp", status: "standard" },
    ],
  },
  pros: ["Suspensi empuk", "Ground clearance 225mm"],
  cons: ["Tarikan atas santai", "Rem belakang tromol"],
};

function createPipelineHarness(overrides?: {
  nowMs?: number;
  visionResult?: VisionIdentification;
  enrichedResult?: EnrichedCarDetails;
  specFetcher?: SpecFetcher;
}) {
  let currentNowMs = overrides?.nowMs ?? Date.parse("2026-12-15T05:00:00Z");
  const redis = new InMemoryRedisStore(() => currentNowMs);
  const logs: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];
  const logger: Logger = {
    info: (message, meta) => logs.push({ level: "info", message, meta }),
    warn: (message, meta) => logs.push({ level: "warn", message, meta }),
    error: (message, meta) => logs.push({ level: "error", message, meta }),
  };

  const claims: VerifiedTokenClaims = {
    email: "driver@example.com",
    emailVerified: true,
    aud: DEFAULT_CONFIG.googleClientId,
    exp: Math.floor(currentNowMs / 1000) + 7200,
    sub: "google-sub-123",
  };

  const tokenVerifier: GoogleTokenVerifier = {
    verifyIdToken: async (token) => {
      if (token === "valid-token") {
        return claims;
      }
      throw new Error("Invalid token");
    },
  };

  const visionIdentify = vi.fn<CarVisionIdentifier["identify"]>(
    async () => overrides?.visionResult ?? DEFAULT_VISION_FOUND,
  );
  const vision: CarVisionIdentifier = { identify: visionIdentify };

  const enrichMarket = vi.fn<CarMarketEnricher["enrich"]>(
    async () => overrides?.enrichedResult ?? DEFAULT_ENRICHED,
  );
  const enricher: CarMarketEnricher = { enrich: enrichMarket };

  const specFetcher: SpecFetcher = overrides?.specFetcher ?? {
    fetchFeatures: vi.fn(async () => null),
  };

  const deps: AppDependencies = {
    config: DEFAULT_CONFIG,
    tokenVerifier,
    redis,
    vision,
    enricher,
    specFetcher,
    clock: () => new Date(currentNowMs),
    logger,
  };

  return {
    app: createApp(deps),
    redis,
    logs,
    visionIdentify,
    enrichMarket,
    specFetcher,
    advanceTimeMs: (deltaMs: number) => {
      currentNowMs += deltaMs;
    },
  };
}

describe("POST /api/scan pipeline HTTP seam", () => {
  it("runs Step 1 Vision + Step 2 Enrichment on cache MISS, caches 30d in Redis, and skips Step 2 on cache HIT", async () => {
    const { app, redis, logs, visionIdentify, enrichMarket } =
      createPipelineHarness();

    // First scan -> Cache MISS -> source: "fresh"
    const firstRes = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });

    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://localhost:5173",
    );

    const firstBody = ScanFoundResponseSchema.parse(await firstRes.json());
    expect(firstBody).toMatchObject({
      status: "FOUND",
      source: "fresh",
      slug: "mitsubishi-xpander-cross-gen1-2019-2022",
      identity: {
        make: "Mitsubishi",
        model: "Xpander Cross",
        generation: "Gen 1",
        yearRange: "2019-2022",
        bodyType: "Low SUV",
        confidence: 0.92,
      },
      pricingIdr: {
        usedMin: 195_000_000,
        usedMax: 245_000_000,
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
      pros: ["Suspensi empuk", "Ground clearance 225mm"],
      cons: ["Tarikan atas santai", "Rem belakang tromol"],
      updatedAt: "2026-12-15T05:00:00.000Z",
      quotaRemaining: 14,
      dailyLimit: 15,
    });
    expect(firstBody.features.safety.length).toBeGreaterThan(0);
    expect(firstBody.features.comfort.length).toBeGreaterThan(0);
    expect(firstBody.features.infotainment.length).toBeGreaterThan(0);
    expect(firstBody.quickLinks.fbMarketplace).toContain("facebook.com/marketplace");
    expect(firstBody.quickLinks.olx).toContain("olx.co.id");
    expect(firstBody.quickLinks.mobil123).toContain("mobil123.com");
    expect(firstBody.quickLinks.oto).toContain("oto.com");

    // Stored in Redis with 30-day TTL (2592000s)
    const cached = redis.carCache.get(
      "car:mitsubishi-xpander-cross-gen1-2019-2022",
    );
    expect(cached?.ttlSeconds).toBe(2_592_000);
    expect(enrichMarket).toHaveBeenCalledTimes(1);

    // Second scan of same car -> Cache HIT -> skips Step 2 Enrichment & keeps quota intact!
    const secondRes = await app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });

    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json();
    expect(secondBody).toMatchObject({
      status: "FOUND",
      source: "cache",
      slug: "mitsubishi-xpander-cross-gen1-2019-2022",
      quotaRemaining: 14,
    });
    expect(visionIdentify).toHaveBeenCalledTimes(2);
    expect(enrichMarket).toHaveBeenCalledTimes(1); // Skipped on HIT!

    // UU PDP check: never log image bytes/base64 or raw email
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain("driver@example.com");
    expect(serializedLogs).not.toContain("JFIF");
    expect(serializedLogs).not.toContain("valid-token");
  });

  it("returns UNKNOWN without calling Step 2 or polluting Redis cache when confidence < 0.55 or not a car", async () => {
    const lowConf = createPipelineHarness({
      visionResult: {
        ...DEFAULT_VISION_FOUND,
        confidence: 0.54,
      },
    });

    const lowConfRes = await lowConf.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });

    expect(lowConfRes.status).toBe(200);
    const lowConfBody = await lowConfRes.json();
    expect(lowConfBody).toEqual({
      status: "UNKNOWN",
      reason: "low_confidence",
      confidence: 0.54,
      quotaRemaining: 15,
      dailyLimit: 15,
      resetAt: "2026-12-16T00:00:00+07:00",
    });
    expect(lowConf.enrichMarket).not.toHaveBeenCalled();
    expect(lowConf.redis.carCache.size).toBe(0);

    const notCar = createPipelineHarness({
      visionResult: {
        isCar: false,
        make: "",
        model: "",
        generation: "",
        yearStart: 0,
        yearEnd: 0,
        bodyType: "",
        confidence: 0.9,
      },
    });

    const notCarRes = await notCar.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });

    expect(notCarRes.status).toBe(200);
    expect(await notCarRes.json()).toMatchObject({
      status: "UNKNOWN",
      reason: "not_a_car",
    });
    expect(notCar.enrichMarket).not.toHaveBeenCalled();
    expect(notCar.redis.carCache.size).toBe(0);

    // 0.546 raw confidence (< 0.55) must NOT round up to 0.55 and pass as FOUND
    const boundaryConf = createPipelineHarness({
      visionResult: {
        ...DEFAULT_VISION_FOUND,
        confidence: 0.546,
      },
    });
    const boundaryRes = await boundaryConf.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    expect(boundaryRes.status).toBe(200);
    expect(await boundaryRes.json()).toMatchObject({
      status: "UNKNOWN",
      reason: "low_confidence",
    });
    expect(boundaryConf.enrichMarket).not.toHaveBeenCalled();

    // Empty make/model with isCar=true degrades to UNKNOWN cleanly instead of 500
    const emptyModel = createPipelineHarness({
      visionResult: {
        ...DEFAULT_VISION_FOUND,
        make: "   ",
        model: "",
      },
    });
    const emptyModelRes = await emptyModel.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    expect(emptyModelRes.status).toBe(200);
    expect(await emptyModelRes.json()).toMatchObject({
      status: "UNKNOWN",
      reason: "low_confidence",
    });
  });

  it("bypasses cache on forceRefresh once per hour, updates updatedAt, and respects 1h cooldown on repeated refreshes", async () => {
    const harness = createPipelineHarness({
      nowMs: Date.parse("2026-12-15T05:00:00Z"),
    });

    // Initial scan populates cache at 05:00:00Z
    const initialRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    expect(initialRes.status).toBe(200);
    expect(ScanFoundResponseSchema.parse(await initialRes.json()).updatedAt).toBe(
      "2026-12-15T05:00:00.000Z",
    );
    expect(harness.enrichMarket).toHaveBeenCalledTimes(1);

    // 10 minutes later -> first forceRefresh succeeds & updates updatedAt
    harness.advanceTimeMs(10 * 60 * 1000);
    const firstRefreshRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData({ forceRefresh: true }),
    });
    expect(firstRefreshRes.status).toBe(200);
    const firstRefreshBody = ScanFoundResponseSchema.parse(
      await firstRefreshRes.json(),
    );
    expect(firstRefreshBody).toMatchObject({
      status: "FOUND",
      source: "fresh",
      updatedAt: "2026-12-15T05:10:00.000Z",
    });
    expect(firstRefreshBody.refreshCooldownSeconds).toBeUndefined();
    expect(harness.enrichMarket).toHaveBeenCalledTimes(2);

    // 20 minutes later (within 1h cooldown) -> repeated forceRefresh respects cooldown
    harness.advanceTimeMs(20 * 60 * 1000);
    const secondRefreshRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData({ forceRefresh: true }),
    });
    expect(secondRefreshRes.status).toBe(200);
    const secondRefreshBody = await secondRefreshRes.json();
    expect(secondRefreshBody).toMatchObject({
      status: "FOUND",
      source: "cache",
      updatedAt: "2026-12-15T05:10:00.000Z", // Unchanged!
      refreshCooldownSeconds: 2400, // 40 min left
    });
    expect(harness.enrichMarket).toHaveBeenCalledTimes(2); // Step 2 NOT invoked!

    // 41 minutes later (past 1h cooldown) -> forceRefresh allowed again
    harness.advanceTimeMs(41 * 60 * 1000);
    const thirdRefreshRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData({ forceRefresh: true }),
    });
    expect(thirdRefreshRes.status).toBe(200);
    expect(await thirdRefreshRes.json()).toMatchObject({
      status: "FOUND",
      source: "fresh",
      updatedAt: "2026-12-15T06:11:00.000Z",
    });
    expect(harness.enrichMarket).toHaveBeenCalledTimes(3);
  });

  it("rejects images larger than 1.5 MB with 413 and CORS headers without burning daily quota", async () => {
    const harness = createPipelineHarness();
    const oversizedBytes = new Uint8Array(1_600_000); // > 1.5 MiB (1,572,864)

    const res = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "https://waink-web.vercel.app",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData({ bytes: oversizedBytes }),
    });

    expect(res.status).toBe(413);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://waink-web.vercel.app",
    );
    expect(res.headers.get("Vary")).toContain("Origin");
    expect(await res.json()).toMatchObject({
      error: "PAYLOAD_TOO_LARGE",
    });

    // Must not burn quota or call Vision
    expect(harness.redis.quotaEntries.size).toBe(0);
    expect(harness.visionIdentify).not.toHaveBeenCalled();
  });

  it("rejects missing or non-image uploads with 400 without burning daily quota", async () => {
    const harness = createPipelineHarness();
    const form = new FormData();
    form.append("image", new Blob(["hello"], { type: "text/plain" }), "note.txt");

    const res = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: form,
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "INVALID_REQUEST" });
    expect(harness.redis.quotaEntries.size).toBe(0);
    expect(harness.visionIdentify).not.toHaveBeenCalled();
  });

  it("merges lightweight cheerio spec features when available and falls back cleanly when SpecFetcher throws", async () => {
    // 1. SpecFetcher succeeds -> merges fetched features into response
    const withSpecs = createPipelineHarness({
      specFetcher: {
        fetchFeatures: vi.fn(async () => ({
          safety: [{ name: "Airbags", status: "standard" as const }],
          comfort: [{ name: "Wireless Charger", status: "trim_only" as const }],
          infotainment: [],
        })),
      },
    });

    const okRes = await withSpecs.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    expect(okRes.status).toBe(200);
    const okBody = ScanFoundResponseSchema.parse(await okRes.json());
    expect(okBody.features.comfort).toEqual(
      expect.arrayContaining([
        { name: "Wireless Charger", status: "trim_only" },
        { name: "Keyless + Push Start", status: "standard" },
      ]),
    );

    // 2. SpecFetcher throws -> falls back seamlessly to Gemini Search Grounding
    const failingSpecs = createPipelineHarness({
      specFetcher: {
        fetchFeatures: vi.fn(async () => {
          throw new Error("Oto.com timeout");
        }),
      },
    });

    const fallbackRes = await failingSpecs.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    expect(fallbackRes.status).toBe(200);
    const fallbackBody = ScanFoundResponseSchema.parse(
      await fallbackRes.json(),
    );
    expect(fallbackBody).toMatchObject({
      status: "FOUND",
      source: "fresh",
    });
    expect(fallbackBody.features.safety.length).toBeGreaterThan(0);
    // Non-overlapping merge: "Airbags" from SpecFetcher does not duplicate "Dual Airbags + ASC/HSA"
    expect(okBody.features.safety.filter((f) => /airbag/i.test(f.name))).toHaveLength(1);
  });

  it("zeroes and releases the ephemeral image buffer immediately after Step 1 Vision before Step 2 runs", async () => {
    let capturedBytes: Uint8Array | null = null;
    let bytesWereZeroedBeforeStep2 = false;

    const harness = createPipelineHarness();
    harness.visionIdentify.mockImplementation(async (image) => {
      capturedBytes = image.bytes;
      expect(image.bytes.some((byte) => byte !== 0)).toBe(true);
      return DEFAULT_VISION_FOUND;
    });
    harness.enrichMarket.mockImplementation(async () => {
      bytesWereZeroedBeforeStep2 =
        capturedBytes !== null && capturedBytes.every((byte) => byte === 0);
      return DEFAULT_ENRICHED;
    });

    const res = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });

    expect(res.status).toBe(200);
    expect(bytesWereZeroedBeforeStep2).toBe(true);
  });

  it("releases the 1h refresh cooldown when Step 2 enrichment fails transiently during forceRefresh", async () => {
    const harness = createPipelineHarness({
      nowMs: Date.parse("2026-12-15T05:00:00Z"),
    });

    // Seed cache first
    await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });

    // Next forceRefresh fails transiently in Step 2 -> must NOT lock 1h cooldown
    harness.enrichMarket.mockRejectedValueOnce(new Error("Gemini 503"));
    const failedRefresh = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData({ forceRefresh: true }),
    });
    expect(failedRefresh.status).toBe(502);
    expect(failedRefresh.headers.get("Access-Control-Allow-Origin")).toBe(
      "http://localhost:5173",
    );

    // Immediate retry succeeds cleanly because cooldown was released
    harness.advanceTimeMs(5_000);
    const retryRefresh = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData({ forceRefresh: true }),
    });
    expect(retryRefresh.status).toBe(200);
    expect(ScanFoundResponseSchema.parse(await retryRefresh.json())).toMatchObject({
      status: "FOUND",
      source: "fresh",
      updatedAt: "2026-12-15T05:00:05.000Z",
    });
  });

  it("supports JSON slug refresh without an image, skipping Step 1 Vision while enforcing 1h cooldown", async () => {
    const harness = createPipelineHarness({
      nowMs: Date.parse("2026-12-15T05:00:00Z"),
    });

    // Seed cache via normal image scan first
    const initialRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    expect(initialRes.status).toBe(200);
    const initialBody = ScanFoundResponseSchema.parse(await initialRes.json());
    expect(harness.visionIdentify).toHaveBeenCalledTimes(1);
    expect(harness.enrichMarket).toHaveBeenCalledTimes(1);

    // 10 minutes later -> JSON slug refresh bypasses cache & skips Step 1 Vision
    harness.advanceTimeMs(10 * 60 * 1000);
    const refreshRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: initialBody.slug,
        identity: initialBody.identity,
        forceRefresh: true,
      }),
    });

    expect(refreshRes.status).toBe(200);
    const refreshBody = ScanFoundResponseSchema.parse(await refreshRes.json());
    expect(refreshBody).toMatchObject({
      status: "FOUND",
      source: "fresh",
      slug: "mitsubishi-xpander-cross-gen1-2019-2022",
      updatedAt: "2026-12-15T05:10:00.000Z",
      quotaRemaining: 13,
    });
    expect(refreshBody.refreshCooldownSeconds).toBeUndefined();
    expect(harness.visionIdentify).toHaveBeenCalledTimes(1); // Skipped!
    expect(harness.enrichMarket).toHaveBeenCalledTimes(2);

    // 15 minutes later (within 1h cooldown) -> returns cached profile with cooldown seconds
    harness.advanceTimeMs(15 * 60 * 1000);
    const cooldownRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: initialBody.slug,
        identity: initialBody.identity,
        forceRefresh: true,
      }),
    });

    expect(cooldownRes.status).toBe(200);
    const cooldownBody = ScanFoundResponseSchema.parse(await cooldownRes.json());
    expect(cooldownBody).toMatchObject({
      status: "FOUND",
      source: "cache",
      updatedAt: "2026-12-15T05:10:00.000Z",
      refreshCooldownSeconds: 2700,
    });
    expect(harness.visionIdentify).toHaveBeenCalledTimes(1);
    expect(harness.enrichMarket).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed JSON slug refresh requests with 400 without burning daily quota", async () => {
    const harness = createPipelineHarness();

    const invalidSlugRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "../bad:key",
        forceRefresh: true,
      }),
    });

    expect(invalidSlugRes.status).toBe(400);
    expect(await invalidSlugRes.json()).toMatchObject({
      error: "INVALID_REQUEST",
    });
    expect(harness.redis.quotaEntries.size).toBe(0);
    expect(harness.visionIdentify).not.toHaveBeenCalled();

    const oversizedRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "https://waink-web.vercel.app",
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "mitsubishi-xpander-cross-gen1-2019-2022",
        padding: "x".repeat(20_000),
      }),
    });

    expect(oversizedRes.status).toBe(413);
    expect(oversizedRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://waink-web.vercel.app",
    );
    expect(await oversizedRes.json()).toMatchObject({
      error: "PAYLOAD_TOO_LARGE",
    });
    expect(harness.redis.quotaEntries.size).toBe(0);
  });

  it("supports slug-only JSON refresh by resolving cached identity from Redis", async () => {
    const harness = createPipelineHarness({
      nowMs: Date.parse("2026-12-15T05:00:00Z"),
    });

    const initialRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
      },
      body: makeScanFormData(),
    });
    const initialBody = ScanFoundResponseSchema.parse(await initialRes.json());

    harness.advanceTimeMs(15 * 60 * 1000);
    const slugOnlyRes = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: initialBody.slug,
        forceRefresh: true,
      }),
    });

    expect(slugOnlyRes.status).toBe(200);
    expect(ScanFoundResponseSchema.parse(await slugOnlyRes.json())).toMatchObject({
      status: "FOUND",
      source: "fresh",
      slug: initialBody.slug,
      updatedAt: "2026-12-15T05:15:00.000Z",
    });
    expect(harness.visionIdentify).toHaveBeenCalledTimes(1);
    expect(harness.enrichMarket).toHaveBeenCalledTimes(2);
  });

  it("preserves non-aliased slug year bounds on JSON refresh when yearRange uses open-ended text like 2022-present", async () => {
    const harness = createPipelineHarness({
      nowMs: Date.parse("2026-12-15T05:00:00Z"),
    });

    const res = await harness.app.request("/api/scan", {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        slug: "chery-omoda-5-gen1-2022-2026",
        identity: {
          make: "Chery",
          model: "Omoda 5",
          generation: "Gen 1",
          yearRange: "2022-present",
          bodyType: "Compact SUV",
          confidence: 0.91,
        },
        forceRefresh: true,
      }),
    });

    expect(res.status).toBe(200);
    expect(ScanFoundResponseSchema.parse(await res.json())).toMatchObject({
      status: "FOUND",
      source: "fresh",
      slug: "chery-omoda-5-gen1-2022-2026",
      identity: { yearRange: "2022-2026" },
    });
  });
});
