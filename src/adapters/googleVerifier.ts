import { OAuth2Client } from "google-auth-library";
import type { GoogleTokenVerifier, VerifiedTokenClaims } from "../ports.js";

export function createGoogleTokenVerifier(
  googleClientId: string,
): GoogleTokenVerifier {
  const client = new OAuth2Client(googleClientId);

  return {
    async verifyIdToken(idToken: string): Promise<VerifiedTokenClaims> {
      const ticket = await client.verifyIdToken({
        idToken,
        audience: googleClientId,
      });

      const payload = ticket.getPayload();
      if (!payload || !payload.email || !payload.sub || !payload.exp) {
        throw new Error("Google ID token payload is incomplete");
      }

      const aud = Array.isArray(payload.aud)
        ? (payload.aud.find((item) => item === googleClientId) ?? "")
        : (payload.aud ?? "");

      return {
        email: payload.email,
        emailVerified: payload.email_verified === true,
        aud,
        exp: payload.exp,
        sub: payload.sub,
      };
    },
  };
}
