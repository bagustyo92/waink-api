import type { Context, MiddlewareHandler } from "hono";

const ALLOWED_METHODS = "GET, POST, OPTIONS";
const ALLOWED_HEADERS = "Authorization, Content-Type, X-WAiNK-Client";
const MAX_AGE_SECONDS = "86400";

export function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

export function buildAllowedOriginSet(origins: string[]): Set<string> {
  const normalized = origins
    .map(normalizeOrigin)
    .filter((origin) => origin.length > 0 && origin !== "*");
  return new Set(normalized);
}

export function applyCorsHeaders(
  c: Context,
  allowedOrigins: ReadonlySet<string>,
): void {
  c.header("Vary", "Origin");

  const requestOrigin = c.req.header("Origin");
  if (!requestOrigin) {
    return;
  }

  const normalized = normalizeOrigin(requestOrigin);
  if (!allowedOrigins.has(normalized)) {
    return;
  }

  c.header("Access-Control-Allow-Origin", normalized);
  c.header("Access-Control-Allow-Credentials", "true");
  c.header("Access-Control-Allow-Methods", ALLOWED_METHODS);
  c.header("Access-Control-Allow-Headers", ALLOWED_HEADERS);
  c.header("Access-Control-Max-Age", MAX_AGE_SECONDS);
}

export function corsMiddleware(
  allowedOrigins: ReadonlySet<string>,
): MiddlewareHandler {
  return async (c, next) => {
    applyCorsHeaders(c, allowedOrigins);

    if (c.req.method === "OPTIONS") {
      return c.body(null, 204);
    }

    await next();
  };
}
