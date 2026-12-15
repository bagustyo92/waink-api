import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import type { Clock, GoogleTokenVerifier, Logger } from "../ports.js";

export interface AuthenticatedUser {
  emailHash: string;
}

export interface AuthMiddlewareOptions {
  googleClientId: string;
  allowedEmails: string[];
  tokenVerifier: GoogleTokenVerifier;
  clock: Clock;
  logger: Logger;
}

export interface AuthVariables {
  user: AuthenticatedUser;
}

function hashEmail(normalizedEmail: string): string {
  return createHash("sha256").update(normalizedEmail).digest("hex");
}

function extractBearerToken(headerValue: string | undefined): string | null {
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

export function googleAuthMiddleware(
  options: AuthMiddlewareOptions,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  const allowedEmailSet = new Set(
    options.allowedEmails
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email.length > 0),
  );

  return async (c, next) => {
    const token = extractBearerToken(c.req.header("Authorization"));
    if (!token) {
      return rejectUnauthorized(
        c,
        options.logger,
        "missing_bearer_token",
        "Missing or malformed Authorization Bearer token.",
      );
    }

    let claims;
    try {
      claims = await options.tokenVerifier.verifyIdToken(token);
    } catch {
      return rejectUnauthorized(
        c,
        options.logger,
        "invalid_token",
        "Invalid or expired Google ID token.",
      );
    }

    const nowSeconds = Math.floor(options.clock().getTime() / 1000);
    if (claims.aud !== options.googleClientId) {
      return rejectUnauthorized(
        c,
        options.logger,
        "audience_mismatch",
        "Google ID token audience mismatch.",
      );
    }

    if (claims.exp <= nowSeconds) {
      return rejectUnauthorized(
        c,
        options.logger,
        "token_expired",
        "Google ID token has expired.",
      );
    }

    const normalizedEmail = claims.email.trim().toLowerCase();
    if (!claims.emailVerified || normalizedEmail.length === 0) {
      return rejectUnauthorized(
        c,
        options.logger,
        "email_unverified",
        "Google account email must be verified.",
      );
    }

    const emailHash = hashEmail(normalizedEmail);

    if (allowedEmailSet.size > 0 && !allowedEmailSet.has(normalizedEmail)) {
      options.logger.warn("auth_forbidden", {
        reason: "email_not_whitelisted",
        userHashPrefix: emailHash.slice(0, 8),
      });
      return c.json(
        {
          error: "FORBIDDEN_EMAIL",
          message: "This Google account is not authorized to access WAiNK.",
        },
        403,
      );
    }

    c.set("user", { emailHash });
    await next();
  };
}
