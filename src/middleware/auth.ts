import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import type { Clock, GoogleTokenVerifier, Logger, RedisStore } from "../ports.js";
import { normalizeOrigin } from "./cors.js";
import {
  buildSessionClearCookieHeader,
  buildSessionSetCookieHeader,
  extractSessionCookie,
  hashSessionToken,
  isSecureRequest,
  SESSION_TTL_SECONDS,
} from "./sessionCookie.js";

export interface AuthenticatedUser {
  emailHash: string;
  authMethod: "cookie" | "bearer";
}

export interface AuthMiddlewareOptions {
  googleClientId: string;
  allowedEmails: string[];
  tokenVerifier: GoogleTokenVerifier;
  redis?: RedisStore;
  allowedOrigins?: ReadonlySet<string>;
  clock: Clock;
  logger: Logger;
}

export interface AuthVariables {
  user: AuthenticatedUser;
}

export function hashEmail(normalizedEmail: string): string {
  return createHash("sha256").update(normalizedEmail).digest("hex");
}

export function extractBearerToken(
  headerValue: string | undefined,
): string | null {
  if (!headerValue) {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match?.[1] ?? null;
}

function rejectUnauthorized(
  c: Context,
  logger: Logger,
  reason: string,
  message: string,
) {
  logger.warn("auth_rejected", { reason });
  return c.json({ error: "UNAUTHORIZED", message }, 401);
}

function buildAllowedEmailHashSet(allowedEmails: string[]): Set<string> {
  return new Set(
    allowedEmails
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0)
      .map(hashEmail),
  );
}

export async function verifyGoogleTokenForRequest(
  c: Context,
  token: string,
  options: Pick<
    AuthMiddlewareOptions,
    "googleClientId" | "allowedEmails" | "tokenVerifier" | "clock" | "logger"
  >,
): Promise<{ ok: true; emailHash: string } | { ok: false; response: Response }> {
  const allowedEmailSet = new Set(
    options.allowedEmails
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );

  let claims;
  try {
    claims = await options.tokenVerifier.verifyIdToken(token);
  } catch {
    return {
      ok: false,
      response: rejectUnauthorized(
        c,
        options.logger,
        "invalid_token",
        "Invalid or expired Google ID token.",
      ),
    };
  }

  const nowSeconds = Math.floor(options.clock().getTime() / 1000);
  if (claims.aud !== options.googleClientId) {
    return {
      ok: false,
      response: rejectUnauthorized(
        c,
        options.logger,
        "audience_mismatch",
        "Google ID token audience mismatch.",
      ),
    };
  }

  if (claims.exp <= nowSeconds) {
    return {
      ok: false,
      response: rejectUnauthorized(
        c,
        options.logger,
        "token_expired",
        "Google ID token has expired.",
      ),
    };
  }

  const normalizedEmail = claims.email.trim().toLowerCase();
  if (!claims.emailVerified || normalizedEmail.length === 0) {
    return {
      ok: false,
      response: rejectUnauthorized(
        c,
        options.logger,
        "email_unverified",
        "Google account email must be verified.",
      ),
    };
  }

  const emailHash = hashEmail(normalizedEmail);

  if (allowedEmailSet.size > 0 && !allowedEmailSet.has(normalizedEmail)) {
    options.logger.warn("auth_forbidden", {
      reason: "email_not_whitelisted",
      userHashPrefix: emailHash.slice(0, 8),
    });
    return {
      ok: false,
      response: c.json(
        {
          error: "FORBIDDEN_EMAIL",
          message: "This Google account is not authorized to access WAiNK.",
        },
        403,
      ),
    };
  }

  return { ok: true, emailHash };
}

export function validateCsrfForCookieMutation(
  c: Context,
  allowedOrigins: ReadonlySet<string> | undefined,
  logger: Logger,
): Response | null {
  const clientHeader = c.req.header("X-WAiNK-Client")?.trim();
  if (clientHeader !== "1") {
    logger.warn("csrf_rejected", { reason: "missing_client_header" });
    return c.json(
      {
        error: "FORBIDDEN_CSRF",
        message: "Permintaan tidak valid (missing WAiNK client header).",
      },
      403,
    );
  }

  const secFetchSite = c.req.header("Sec-Fetch-Site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "same-site" && secFetchSite !== "none") {
    logger.warn("csrf_rejected", { reason: "cross_site_fetch" });
    return c.json(
      {
        error: "FORBIDDEN_CSRF",
        message: "Permintaan lintas situs ditolak.",
      },
      403,
    );
  }

  const origin = c.req.header("Origin");
  if (origin && allowedOrigins && allowedOrigins.size > 0) {
    const normalized = normalizeOrigin(origin);
    if (!allowedOrigins.has(normalized)) {
      logger.warn("csrf_rejected", { reason: "origin_not_allowed" });
      return c.json(
        {
          error: "FORBIDDEN_CSRF",
          message: "Origin permintaan tidak diizinkan.",
        },
        403,
      );
    }
  }

  return null;
}

export function googleAuthMiddleware(
  options: AuthMiddlewareOptions,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  const allowedEmailHashSet = buildAllowedEmailHashSet(options.allowedEmails);

  return async (c, next) => {
    const sessionToken = extractSessionCookie(c.req.header("Cookie"));
    if (sessionToken && options.redis?.getAndTouchSession) {
      const tokenHash = hashSessionToken(sessionToken);
      const session = await options.redis.getAndTouchSession(
        tokenHash,
        SESSION_TTL_SECONDS,
      );

      if (session) {
        // Immediate revocation if account was removed from ALLOWED_EMAILS
        if (
          allowedEmailHashSet.size > 0 &&
          !allowedEmailHashSet.has(session.emailHash)
        ) {
          await options.redis.deleteSession?.(tokenHash);
          c.header(
            "Set-Cookie",
            buildSessionClearCookieHeader({ secure: isSecureRequest(c) }),
          );
          options.logger.warn("auth_forbidden", {
            reason: "session_email_revoked",
            userHashPrefix: session.emailHash.slice(0, 8),
          });
          return c.json(
            {
              error: "FORBIDDEN_EMAIL",
              message: "This Google account is not authorized to access WAiNK.",
            },
            403,
          );
        }

        // CSRF defense-in-depth on state-changing cookie-authenticated requests
        if (c.req.method !== "GET" && c.req.method !== "HEAD") {
          const csrfReject = validateCsrfForCookieMutation(
            c,
            options.allowedOrigins,
            options.logger,
          );
          if (csrfReject) {
            return csrfReject;
          }
        }

        // Slide browser cookie Max-Age alongside Redis TTL
        c.header(
          "Set-Cookie",
          buildSessionSetCookieHeader(sessionToken, {
            secure: isSecureRequest(c),
          }),
        );
        c.set("user", { emailHash: session.emailHash, authMethod: "cookie" });
        await next();
        return;
      }
    }

    const bearerToken = extractBearerToken(c.req.header("Authorization"));
    if (!bearerToken) {
      if (sessionToken) {
        // Clear stale/expired session cookie cleanly
        c.header(
          "Set-Cookie",
          buildSessionClearCookieHeader({ secure: isSecureRequest(c) }),
        );
      }
      return rejectUnauthorized(
        c,
        options.logger,
        sessionToken ? "invalid_session_cookie" : "missing_bearer_token",
        sessionToken
          ? "Sesi WAiNK tidak valid atau sudah berakhir."
          : "Missing or malformed Authorization Bearer token.",
      );
    }

    const verified = await verifyGoogleTokenForRequest(c, bearerToken, options);
    if (!verified.ok) {
      return verified.response;
    }

    c.set("user", { emailHash: verified.emailHash, authMethod: "bearer" });
    await next();
  };
}
