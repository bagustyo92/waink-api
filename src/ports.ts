export interface ApiConfig {
  corsOrigins: string[];
  googleClientId: string;
  allowedEmails: string[];
  dailyLimitUser: number;
  dailyLimitGlobal: number;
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

export interface RedisStore {
  ping(): Promise<boolean>;
  getCounters(userKey: string, globalKey: string): Promise<{
    userCount: number;
    globalCount: number;
  }>;
  consumeQuota(params: ConsumeQuotaParams): Promise<ConsumeQuotaResult>;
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
  clock?: Clock;
  logger?: Logger;
}
