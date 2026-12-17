import type { RawPriceSample, PriceVariant } from "./scan/priceFilter.js";
import type {
  CarFeatures,
  CarProfileData,
  CarRating,
  CarSpecs,
  OwnershipCost,
  VehicleType,
} from "./scan/schema.js";
import type { NormalizedCarIdentity } from "./scan/slug.js";

export interface ApiConfig {
  corsOrigins: string[];
  googleClientId: string;
  allowedEmails: string[];
  dailyLimitUser: number;
  dailyLimitGlobal: number;
}

export interface SessionRecord {
  emailHash: string;
  createdAt: string;
}

export interface RateBucketResult {
  allowed: boolean;
  count: number;
}

export interface VerifiedTokenClaims {
  email: string;
  emailVerified: boolean;
  aud: string;
  exp: number;
  sub: string;
}

export interface GoogleTokenVerifier {
  verifyIdToken(idToken: string): Promise<VerifiedTokenClaims>;
}

export interface ConsumeQuotaParams {
  userKey: string;
  globalKey: string;
  userLimit: number;
  globalLimit: number;
  ttlSeconds: number;
}

export interface ConsumeQuotaResult {
  allowed: boolean;
  exceededBy?: "user" | "global";
  userCount: number;
  globalCount: number;
}

export interface RefreshCooldownResult {
  acquired: boolean;
  ttlRemainingSeconds: number;
}

export interface RedisStore {
  ping(): Promise<boolean>;
  getCounters(userKey: string, globalKey: string): Promise<{
    userCount: number;
    globalCount: number;
  }>;
  consumeQuota(params: ConsumeQuotaParams): Promise<ConsumeQuotaResult>;
  getCarProfile(slug: string): Promise<CarProfileData | null>;
  setCarProfile(
    slug: string,
    profile: CarProfileData,
    ttlSeconds: number,
  ): Promise<void>;
  acquireRefreshCooldown(
    slug: string,
    ttlSeconds: number,
  ): Promise<RefreshCooldownResult>;
  releaseRefreshCooldown(slug: string): Promise<void>;
  createSession?(
    tokenHash: string,
    record: SessionRecord,
    ttlSeconds: number,
  ): Promise<void>;
  getAndTouchSession?(
    tokenHash: string,
    ttlSeconds: number,
  ): Promise<SessionRecord | null>;
  deleteSession?(tokenHash: string): Promise<void>;
  consumeRateBucket?(
    key: string,
    limit: number,
    ttlSeconds: number,
  ): Promise<RateBucketResult>;
}

export interface ScanImagePayload {
  bytes: Uint8Array;
  mimeType: string;
}

export interface VisionIdentification {
  isCar: boolean;
  make: string;
  model: string;
  generation: string;
  yearStart: number;
  yearEnd: number;
  bodyType: string;
  vehicleType?: VehicleType;
  confidence: number;
}

export interface CarVisionIdentifier {
  identify(image: ScanImagePayload): Promise<VisionIdentification>;
}

export interface EnrichedCarDetails {
  pricing: {
    fallbackMin: number;
    fallbackMax: number;
    samples: RawPriceSample[];
    variants: PriceVariant[];
    launchNewRange: string;
    stillSoldNew: boolean;
    currentNewOtr: string | null;
  };
  specs: CarSpecs;
  features: CarFeatures;
  ratingEstimate?: number | null;
  ownershipCost?: OwnershipCost;
  pros: string[];
  cons: string[];
}

export interface CarMarketEnricher {
  enrich(
    identity: NormalizedCarIdentity,
    supplementalFeatures: CarFeatures | null,
  ): Promise<EnrichedCarDetails>;
}

export interface CarMetadataFetchResult {
  features: CarFeatures | null;
  rating: CarRating | null;
  verifiedOtoUrl: string | null;
}

export interface SpecFetcher {
  fetchFeatures(identity: NormalizedCarIdentity): Promise<CarFeatures | null>;
  fetchMetadata?(
    identity: NormalizedCarIdentity,
  ): Promise<CarMetadataFetchResult>;
}

export interface Logger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export type Clock = () => Date;

export interface AppDependencies {
  config: ApiConfig;
  tokenVerifier: GoogleTokenVerifier;
  redis: RedisStore;
  vision: CarVisionIdentifier;
  enricher: CarMarketEnricher;
  specFetcher?: SpecFetcher;
  clock?: Clock;
  logger?: Logger;
}
