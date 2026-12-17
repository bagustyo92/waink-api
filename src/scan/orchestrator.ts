import type {
  CarMarketEnricher,
  CarMetadataFetchResult,
  CarVisionIdentifier,
  Clock,
  Logger,
  RedisStore,
  ScanImagePayload,
  SpecFetcher,
} from "../ports.js";
import type { QuotaSnapshot } from "../quotaWindow.js";
import { filterCashPricing } from "./priceFilter.js";
import {
  buildMarketplaceQuickLinks,
  isSafeOtoQuickLink,
} from "./quickLinks.js";
import {
  CarProfileDataSchema,
  type CarFeatures,
  type CarIdentity,
  type CarProfileData,
  type CarRating,
  type FeatureItem,
  type VehicleType,
} from "./schema.js";
import {
  normalizeCarIdentity,
  type NormalizedCarIdentity,
} from "./slug.js";

export const CAR_CACHE_TTL_SECONDS = 2_592_000; // 30 days
export const REFRESH_COOLDOWN_SECONDS = 3_600; // 1 hour
export const UNKNOWN_CONFIDENCE_THRESHOLD = 0.55;

function extractSafeHttpStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 100 &&
      status <= 599
    ) {
      return status;
    }
  }
  return undefined;
}

export class UpstreamServiceError extends Error {
  public readonly stage: "vision" | "enrichment";
  public readonly publicMessage: string;
  public readonly upstreamStatus?: number;

  constructor(
    stage: "vision" | "enrichment",
    publicMessage = "Layanan AI WAiNK sedang sibuk atau tidak merespons. Silakan coba lagi.",
    cause?: unknown,
  ) {
    super(`Upstream ${stage} error`, { cause });
    this.name = "UpstreamServiceError";
    this.stage = stage;
    this.publicMessage = publicMessage;
    this.upstreamStatus = extractSafeHttpStatus(cause);
  }
}

export class QuotaExceededError extends Error {
  public readonly scope: "user" | "global";
  public readonly quota: QuotaSnapshot;
  public readonly secondsUntilReset: number;
  public readonly publicMessage: string;

  constructor(params: {
    scope: "user" | "global";
    quota: QuotaSnapshot;
    secondsUntilReset: number;
    publicMessage: string;
  }) {
    super(params.publicMessage);
    this.name = "QuotaExceededError";
    this.scope = params.scope;
    this.quota = params.quota;
    this.secondsUntilReset = params.secondsUntilReset;
    this.publicMessage = params.publicMessage;
  }
}

export interface ScanQuotaGate {
  beforeVision?: () => Promise<void>;
  beforeEnrichment?: () => Promise<QuotaSnapshot>;
  getCurrentQuota?: () => Promise<QuotaSnapshot>;
}

export interface ScanOrchestratorDeps {
  vision: CarVisionIdentifier;
  enricher: CarMarketEnricher;
  specFetcher?: SpecFetcher;
  redis: RedisStore;
  clock: Clock;
  logger: Logger;
}

export type ScanInput =
  | {
      kind: "image";
      /** Transfers ownership of the ephemeral image bytes so Step 1 drops them immediately on completion. */
      consumeImage(): ScanImagePayload | null;
      forceRefresh: boolean;
    }
  | {
      kind: "slug_refresh";
      slug: string;
      identity?: CarIdentity;
      forceRefresh: true;
    }
  | {
      kind: "manual_lookup";
      make: string;
      model: string;
      generation: string;
      yearStart: number;
      yearEnd: number;
      bodyType: string;
      vehicleType?: VehicleType;
      forceRefresh: boolean;
    };

export interface IdentifyImageInput {
  consumeImage(): ScanImagePayload | null;
  forceRefresh?: boolean;
}

export interface EnrichIdentityInput {
  slug: string;
  identity: CarIdentity;
  forceRefresh?: boolean;
}

export type ScanOutcome =
  | {
      status: "FOUND";
      source: "cache" | "fresh";
      profile: CarProfileData;
      refreshCooldownSeconds?: number;
      quota?: QuotaSnapshot;
    }
  | {
      status: "UNKNOWN";
      reason: "not_a_car" | "low_confidence";
      confidence: number;
      quota?: QuotaSnapshot;
    };

export type IdentifyOutcome =
  | ScanOutcome
  | {
      status: "IDENTIFIED";
      slug: string;
      identity: CarIdentity;
      quota?: QuotaSnapshot;
    };

function parseYearRangeBounds(
  yearRange: string,
  slugHint?: string,
): {
  yearStart: number;
  yearEnd: number;
} {
  const matches = yearRange.match(/\b(19\d{2}|20\d{2})\b/g);
  if (matches && matches.length >= 2) {
    const firstStr = matches[0];
    const lastStr = matches[matches.length - 1];
    if (firstStr && lastStr) {
      return {
        yearStart: Number.parseInt(firstStr, 10),
        yearEnd: Number.parseInt(lastStr, 10),
      };
    }
  }

  // Fallback to canonical -YYYY-YYYY suffix in slug (handles e.g. "2022-present" without slug drift)
  if (slugHint) {
    const slugYears = /(19\d{2}|20\d{2})-(19\d{2}|20\d{2})$/.exec(slugHint);
    if (slugYears?.[1] && slugYears[2]) {
      return {
        yearStart: Number.parseInt(slugYears[1], 10),
        yearEnd: Number.parseInt(slugYears[2], 10),
      };
    }
  }

  if (matches && matches[0]) {
    const single = Number.parseInt(matches[0], 10);
    return { yearStart: single, yearEnd: single };
  }
  return { yearStart: 2020, yearEnd: 2020 };
}

function upgradeCachedProfile(
  cached: CarProfileData,
  liveConfidence: number,
): CarProfileData {
  const vehicleType: VehicleType = cached.identity.vehicleType ?? "car";
  const { yearStart, yearEnd } = parseYearRangeBounds(
    cached.identity.yearRange,
    cached.slug,
  );
  const needsOtoUpgrade = !isSafeOtoQuickLink(cached.quickLinks.oto);
  const needsMotorcycleCleanup =
    vehicleType === "motorcycle" && cached.quickLinks.mobil123 !== undefined;

  const quickLinks =
    needsOtoUpgrade || needsMotorcycleCleanup
      ? buildMarketplaceQuickLinks(
          {
            make: cached.identity.make,
            model: cached.identity.model,
            yearStart,
            yearEnd,
            vehicleType,
          },
          isSafeOtoQuickLink(cached.quickLinks.oto)
            ? cached.quickLinks.oto
            : null,
        )
      : cached.quickLinks;

  return {
    ...cached,
    identity: {
      ...cached.identity,
      vehicleType,
      confidence: liveConfidence,
    },
    quickLinks,
  };
}

function tokenizeFeatureName(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
}

function hasOverlappingFeature(
  existingItems: readonly FeatureItem[],
  candidateName: string,
): boolean {
  const candidateTokens = tokenizeFeatureName(candidateName);
  if (candidateTokens.length === 0) {
    return false;
  }

  return existingItems.some((item) => {
    const existingLower = item.name.toLowerCase();
    const candidateLower = candidateName.toLowerCase();
    if (existingLower === candidateLower) {
      return true;
    }
    const existingTokens = new Set(tokenizeFeatureName(item.name));
    return candidateTokens.some((token) => existingTokens.has(token));
  });
}

function mergeFeatureGroup(
  grounded: readonly FeatureItem[],
  supplemental: readonly FeatureItem[],
): FeatureItem[] {
  // Keep generation-aware Gemini Search Grounding items primary; append non-overlapping spec-sheet items.
  const merged = [...grounded];
  for (const item of supplemental) {
    if (!hasOverlappingFeature(merged, item.name)) {
      merged.push(item);
    }
  }
  return merged;
}

function mergeFeatures(
  grounded: CarFeatures,
  supplemental: CarFeatures | null,
): CarFeatures {
  if (!supplemental) {
    return grounded;
  }
  return {
    safety: mergeFeatureGroup(grounded.safety, supplemental.safety),
    comfort: mergeFeatureGroup(grounded.comfort, supplemental.comfort),
    infotainment: mergeFeatureGroup(
      grounded.infotainment,
      supplemental.infotainment,
    ),
  };
}

function resolveCarRating(
  otoRating: CarRating | null,
  aiEstimate: number | null | undefined,
): CarRating | undefined {
  if (otoRating) {
    return otoRating;
  }
  if (
    typeof aiEstimate === "number" &&
    Number.isFinite(aiEstimate) &&
    aiEstimate >= 1 &&
    aiEstimate <= 5
  ) {
    return {
      score: Number(aiEstimate.toFixed(1)),
      reviewCount: null,
      source: "ai",
      sourceLabel: "Est. AI",
    };
  }
  return undefined;
}

export function createScanOrchestrator(deps: ScanOrchestratorDeps) {
  async function runVisionStep(
    consumeImage: () => ScanImagePayload | null,
    quotaGate?: ScanQuotaGate,
  ): Promise<
    | { ok: true; identity: NormalizedCarIdentity }
    | {
        ok: false;
        outcome: {
          status: "UNKNOWN";
          reason: "not_a_car" | "low_confidence";
          confidence: number;
          quota?: QuotaSnapshot;
        };
      }
  > {
    // Step 1: Gemini Vision (exterior body only) — zero & drop image buffer immediately after Step 1
    let image: ScanImagePayload | null = consumeImage();
    if (!image) {
      throw new Error("Missing ephemeral image buffer for Step 1 Vision.");
    }

    let visionResult;
    try {
      // Soft Vision abuse guard runs before calling Gemini Vision (Redis errors bubble as 500, not 502)
      await quotaGate?.beforeVision?.();
      try {
        visionResult = await deps.vision.identify(image);
      } catch (err) {
        throw new UpstreamServiceError(
          "vision",
          "Layanan identifikasi AI sedang tidak tersedia. Silakan coba lagi.",
          err,
        );
      }
    } finally {
      image.bytes.fill(0);
      image = null;
    }

    const rawConfidence = Math.max(0, Math.min(1, visionResult.confidence));
    const displayConfidence = Number(rawConfidence.toFixed(2));
    const hasIdentityText =
      visionResult.make.trim().length > 0 &&
      visionResult.model.trim().length > 0;

    if (
      !visionResult.isCar ||
      rawConfidence < UNKNOWN_CONFIDENCE_THRESHOLD ||
      !hasIdentityText
    ) {
      const reason = visionResult.isCar ? "low_confidence" : "not_a_car";
      deps.logger.info("scan_unknown", {
        reason,
        confidence: displayConfidence,
      });
      const quota = await quotaGate?.getCurrentQuota?.();
      return {
        ok: false,
        outcome: {
          status: "UNKNOWN",
          reason,
          confidence: displayConfidence,
          ...(quota ? { quota } : {}),
        },
      };
    }

    return {
      ok: true,
      identity: normalizeCarIdentity({
        ...visionResult,
        confidence: displayConfidence,
      }),
    };
  }

  async function runEnrichmentStep(
    identity: NormalizedCarIdentity,
    options: { kind: string; forceRefresh: boolean },
    quotaGate?: ScanQuotaGate,
  ): Promise<ScanOutcome> {
    let acquiredCooldown = false;

    if (!options.forceRefresh) {
      const cached = await deps.redis.getCarProfile(identity.slug);
      if (cached) {
        deps.logger.info("scan_cache_hit", {
          slug: identity.slug,
          kind: options.kind,
        });
        const quota = await quotaGate?.getCurrentQuota?.();
        return {
          status: "FOUND",
          source: "cache",
          profile: upgradeCachedProfile(cached, identity.confidence),
          ...(quota ? { quota } : {}),
        };
      }
    } else {
      const cooldown = await deps.redis.acquireRefreshCooldown(
        identity.slug,
        REFRESH_COOLDOWN_SECONDS,
      );
      if (!cooldown.acquired) {
        const cached = await deps.redis.getCarProfile(identity.slug);
        if (cached) {
          deps.logger.info("scan_refresh_cooldown", {
            slug: identity.slug,
            ttlRemainingSeconds: cooldown.ttlRemainingSeconds,
          });
          const quota = await quotaGate?.getCurrentQuota?.();
          return {
            status: "FOUND",
            source: "cache",
            refreshCooldownSeconds: cooldown.ttlRemainingSeconds,
            profile: upgradeCachedProfile(cached, identity.confidence),
            ...(quota ? { quota } : {}),
          };
        }
        // If cached profile was evicted despite cooldown key, fall through to rebuild cleanly.
      } else {
        acquiredCooldown = true;
      }
    }

    // Step 2: Hybrid Enrichment (PARALLEL specFetcher + Gemini Enrichment!)
    // Primary daily quota is ONLY consumed on cache miss / valid refresh!
    try {
      const updatedQuota = await quotaGate?.beforeEnrichment?.();

      const metadataPromise: Promise<CarMetadataFetchResult> = deps.specFetcher
        ? (async () => {
            try {
              if (deps.specFetcher!.fetchMetadata) {
                return await deps.specFetcher!.fetchMetadata(identity);
              }
              return {
                features: await deps.specFetcher!.fetchFeatures(identity),
                rating: null,
                verifiedOtoUrl: null,
              };
            } catch {
              deps.logger.warn("spec_fetch_fallback", { slug: identity.slug });
              return {
                features: null,
                rating: null,
                verifiedOtoUrl: null,
              };
            }
          })()
        : Promise.resolve({
            features: null,
            rating: null,
            verifiedOtoUrl: null,
          });

      const enrichPromise = deps.enricher.enrich(identity, null).catch((err) => {
        throw new UpstreamServiceError(
          "enrichment",
          "Gagal mengambil data harga pasar kendaraan saat ini. Silakan coba lagi.",
          err,
        );
      });

      const [metadata, enriched] = await Promise.all([
        metadataPromise,
        enrichPromise,
      ]);

      const filteredPricing = filterCashPricing({
        fallbackMin: enriched.pricing.fallbackMin,
        fallbackMax: enriched.pricing.fallbackMax,
        samples: enriched.pricing.samples,
        variants: enriched.pricing.variants,
      });

      const mergedFeatures = mergeFeatures(
        enriched.features,
        metadata.features,
      );
      const resolvedRating = resolveCarRating(
        metadata.rating,
        enriched.ratingEstimate,
      );

      const profile = CarProfileDataSchema.parse({
        slug: identity.slug,
        identity: {
          make: identity.make,
          model: identity.model,
          generation: identity.generation,
          yearRange: identity.yearRange,
          bodyType: identity.bodyType,
          vehicleType: identity.vehicleType,
          confidence: identity.confidence,
        },
        pricingIdr: {
          usedMin: filteredPricing.usedMin,
          usedMax: filteredPricing.usedMax,
          variants: filteredPricing.variants,
          launchNewRange: enriched.pricing.launchNewRange,
          stillSoldNew: enriched.pricing.stillSoldNew,
          currentNewOtr: enriched.pricing.currentNewOtr,
        },
        specs: enriched.specs,
        features: mergedFeatures,
        ...(resolvedRating ? { rating: resolvedRating } : {}),
        ...(enriched.ownershipCost
          ? { ownershipCost: enriched.ownershipCost }
          : {}),
        pros: enriched.pros.slice(0, 4),
        cons: enriched.cons.slice(0, 4),
        quickLinks: buildMarketplaceQuickLinks(
          identity,
          metadata.verifiedOtoUrl,
        ),
        updatedAt: deps.clock().toISOString(),
      });

      await deps.redis.setCarProfile(
        identity.slug,
        profile,
        CAR_CACHE_TTL_SECONDS,
      );

      deps.logger.info("scan_fresh", {
        slug: identity.slug,
        vehicleType: identity.vehicleType,
        kind: options.kind,
        forceRefresh: options.forceRefresh,
      });

      return {
        status: "FOUND",
        source: "fresh",
        profile,
        ...(updatedQuota ? { quota: updatedQuota } : {}),
      };
    } catch (err) {
      if (acquiredCooldown) {
        try {
          await deps.redis.releaseRefreshCooldown(identity.slug);
        } catch {
          deps.logger.warn("refresh_cooldown_release_failed", {
            slug: identity.slug,
          });
        }
      }
      throw err;
    }
  }

  return {
    async identify(
      input: IdentifyImageInput,
      quotaGate?: ScanQuotaGate,
    ): Promise<IdentifyOutcome> {
      const vision = await runVisionStep(input.consumeImage, quotaGate);
      if (!vision.ok) {
        return vision.outcome;
      }

      const { identity } = vision;
      if (!input.forceRefresh) {
        const cached = await deps.redis.getCarProfile(identity.slug);
        if (cached) {
          deps.logger.info("scan_identify_cache_hit", {
            slug: identity.slug,
            vehicleType: identity.vehicleType,
          });
          const quota = await quotaGate?.getCurrentQuota?.();
          return {
            status: "FOUND",
            source: "cache",
            profile: upgradeCachedProfile(cached, identity.confidence),
            ...(quota ? { quota } : {}),
          };
        }
      }

      const quota = await quotaGate?.getCurrentQuota?.();
      deps.logger.info("scan_identified", {
        slug: identity.slug,
        vehicleType: identity.vehicleType,
      });
      return {
        status: "IDENTIFIED",
        slug: identity.slug,
        identity: {
          make: identity.make,
          model: identity.model,
          generation: identity.generation,
          yearRange: identity.yearRange,
          bodyType: identity.bodyType,
          vehicleType: identity.vehicleType,
          confidence: identity.confidence,
        },
        ...(quota ? { quota } : {}),
      };
    },

    async enrich(
      input: EnrichIdentityInput,
      quotaGate?: ScanQuotaGate,
    ): Promise<ScanOutcome> {
      const { yearStart, yearEnd } = parseYearRangeBounds(
        input.identity.yearRange,
        input.slug,
      );
      const identity = normalizeCarIdentity({
        make: input.identity.make,
        model: input.identity.model,
        generation: input.identity.generation,
        yearStart,
        yearEnd,
        bodyType: input.identity.bodyType,
        vehicleType: input.identity.vehicleType,
        confidence: input.identity.confidence,
      });
      return runEnrichmentStep(
        identity,
        {
          kind: "progressive_enrich",
          forceRefresh: Boolean(input.forceRefresh),
        },
        quotaGate,
      );
    },

    async scan(
      input: ScanInput,
      quotaGate?: ScanQuotaGate,
    ): Promise<ScanOutcome> {
      let identity: NormalizedCarIdentity;

      if (input.kind === "manual_lookup") {
        identity = normalizeCarIdentity({
          make: input.make,
          model: input.model,
          generation: input.generation,
          yearStart: input.yearStart,
          yearEnd: input.yearEnd,
          bodyType: input.bodyType,
          vehicleType: input.vehicleType,
          confidence: 1,
        });
      } else if (input.kind === "slug_refresh") {
        let sourceIdentity = input.identity;
        if (!sourceIdentity) {
          const existing = await deps.redis.getCarProfile(input.slug);
          sourceIdentity = existing?.identity;
        }
        if (!sourceIdentity) {
          deps.logger.info("scan_slug_refresh_unknown", { slug: input.slug });
          const quota = await quotaGate?.getCurrentQuota?.();
          return {
            status: "UNKNOWN",
            reason: "low_confidence",
            confidence: 0,
            ...(quota ? { quota } : {}),
          };
        }
        const { yearStart, yearEnd } = parseYearRangeBounds(
          sourceIdentity.yearRange,
          input.slug,
        );
        identity = normalizeCarIdentity({
          make: sourceIdentity.make,
          model: sourceIdentity.model,
          generation: sourceIdentity.generation,
          yearStart,
          yearEnd,
          bodyType: sourceIdentity.bodyType,
          vehicleType: sourceIdentity.vehicleType,
          confidence: sourceIdentity.confidence,
        });
      } else {
        const vision = await runVisionStep(input.consumeImage, quotaGate);
        if (!vision.ok) {
          return vision.outcome;
        }
        identity = vision.identity;
      }

      return runEnrichmentStep(
        identity,
        { kind: input.kind, forceRefresh: input.forceRefresh },
        quotaGate,
      );
    },
  };
}
