import { createHash, randomBytes } from "node:crypto";
import type { Context } from "hono";

export const SESSION_COOKIE_NAME = "waink_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days sliding

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function parseCookieHeader(
  headerValue: string | undefined,
): Record<string, string> {
  if (!headerValue) {
    return {};
  }

  const result: Record<string, string> = {};
  for (const part of headerValue.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    if (!key) {
      continue;
    }
    try {
      result[key] = decodeURIComponent(rawValue);
    } catch {
      result[key] = rawValue;
    }
  }
  return result;
}

export function extractSessionCookie(
  headerValue: string | undefined,
): string | null {
  const cookies = parseCookieHeader(headerValue);
  const raw = cookies[SESSION_COOKIE_NAME]?.trim();
  if (!raw || raw.length < 32 || raw.length > 128) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
    return null;
  }
  return raw;
}

export function isSecureRequest(c: Context): boolean {
  const forwardedProto = c.req.header("X-Forwarded-Proto")?.toLowerCase();
  if (forwardedProto) {
    return forwardedProto.split(",")[0]?.trim() === "https";
  }
  if (c.req.url.startsWith("https://")) {
    return true;
  }
  return (
    process.env.VERCEL === "1" || process.env.NODE_ENV === "production"
  );
}

export function buildSessionSetCookieHeader(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number },
): string {
  const maxAge = options.maxAgeSeconds ?? SESSION_TTL_SECONDS;
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/api",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildSessionClearCookieHeader(options: {
  secure: boolean;
}): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/api",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (options.secure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}
