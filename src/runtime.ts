import { createGeminiCarScanner } from "./adapters/geminiScanner.js";
import { createGoogleTokenVerifier } from "./adapters/googleVerifier.js";
import { createLightSpecFetcher } from "./adapters/specFetcher.js";
import { createUpstashRedisStore } from "./adapters/upstashRedis.js";
import { createApp } from "./app.js";
import { loadRuntimeConfig, type RuntimeConfig } from "./config.js";

export function createRuntimeApp(
  env: Record<string, string | undefined> = process.env,
): { app: ReturnType<typeof createApp>; config: RuntimeConfig } {
  const config = loadRuntimeConfig(env);

  const tokenVerifier = createGoogleTokenVerifier(config.googleClientId);
  const redis = createUpstashRedisStore({
    url: config.upstashRedisRestUrl,
    token: config.upstashRedisRestToken,
  });
  const { vision, enricher } = createGeminiCarScanner({
    apiKey: config.geminiApiKey,
    model: config.geminiModel,
    visionModel: config.geminiVisionModel,
    enrichModel: config.geminiEnrichModel,
    enableGrounding: config.geminiEnableGrounding,
  });
  const specFetcher = createLightSpecFetcher();

  const app = createApp({
    config,
    tokenVerifier,
    redis,
    vision,
    enricher,
    specFetcher,
  });

  return { app, config };
}
