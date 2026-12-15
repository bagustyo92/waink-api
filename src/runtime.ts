import { createGoogleTokenVerifier } from "./adapters/googleVerifier.js";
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

  const app = createApp({
    config,
    tokenVerifier,
    redis,
  });

  return { app, config };
}
