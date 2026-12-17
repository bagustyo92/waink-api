import type { ApiConfig } from "./ports.js";

export interface RuntimeConfig extends ApiConfig {
  port: number;
  upstashRedisRestUrl: string;
  upstashRedisRestToken: string;
  geminiApiKey: string;
  geminiModel?: string;
  geminiVisionModel?: string;
  geminiEnrichModel?: string;
  geminiEnableGrounding: boolean;
}

function parseBooleanFlag(
  raw: string | undefined,
  fallback: boolean,
): boolean {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return fallback;
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  name: string,
): number {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${name}`);
  }
  return parsed;
}

function requireEnv(
  env: Record<string, string | undefined>,
  name: string,
  fallbackName?: string,
): string {
  const value = env[name]?.trim() || (fallbackName ? env[fallbackName]?.trim() : undefined);
  if (!value) {
    const label = fallbackName ? `${name} (or ${fallbackName})` : name;
    throw new Error(`Missing required environment variable: ${label}`);
  }
  return value;
}

export function loadRuntimeConfig(
  env: Record<string, string | undefined>,
): RuntimeConfig {
  return {
    port: parsePositiveInt(env.PORT, 3001, "PORT"),
    corsOrigins: parseCsvList(env.CORS_ORIGINS),
    googleClientId: requireEnv(env, "GOOGLE_CLIENT_ID"),
    allowedEmails: parseCsvList(env.ALLOWED_EMAILS).map((email) =>
      email.toLowerCase(),
    ),
    dailyLimitUser: parsePositiveInt(
      env.DAILY_LIMIT_USER,
      15,
      "DAILY_LIMIT_USER",
    ),
    dailyLimitGlobal: parsePositiveInt(
      env.DAILY_LIMIT_GLOBAL,
      200,
      "DAILY_LIMIT_GLOBAL",
    ),
    upstashRedisRestUrl: requireEnv(
      env,
      "UPSTASH_REDIS_REST_URL",
      "KV_REST_API_URL",
    ),
    upstashRedisRestToken: requireEnv(
      env,
      "UPSTASH_REDIS_REST_TOKEN",
      "KV_REST_API_TOKEN",
    ),
    geminiApiKey: requireEnv(env, "GEMINI_API_KEY"),
    geminiModel: env.GEMINI_MODEL?.trim() || undefined,
    geminiVisionModel: env.GEMINI_VISION_MODEL?.trim() || undefined,
    geminiEnrichModel: env.GEMINI_ENRICH_MODEL?.trim() || undefined,
    geminiEnableGrounding: parseBooleanFlag(env.GEMINI_ENABLE_GROUNDING, false),
  };
}
