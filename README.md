# WAiNK API (`waink-api`)

> Serverless API backend for **WAiNK Car Scanner (Indonesia)** — stateless Google JWT authentication, strict origin-locked CORS, Upstash Redis dual rate limiting + 30-day car profile cache, and a 2-step Gemini Vision + Google Search Grounding hybrid enrichment pipeline.

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.0.0-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-4.x-E36002?logo=hono&logoColor=white)
![Upstash Redis](https://img.shields.io/badge/Upstash-Redis-00E9A3?logo=redis&logoColor=black)
![Vercel](https://img.shields.io/badge/Deploy-Vercel%20Hobby-000000?logo=vercel&logoColor=white)

Companion frontend repository: **[`waink-web`](https://github.com/bagustyo92/waink-web)**

---

## Table of Contents

- [Overview & Architecture](#overview--architecture)
- [Key Features](#key-features)
- [Tech Stack](#tech-stack)
- [Prerequisites](#prerequisites)
- [External Services Setup (Free Tier)](#external-services-setup-free-tier)
- [Installation & Local Setup](#installation--local-setup)
- [Environment Variables](#environment-variables)
- [Running Locally](#running-locally)
- [API Reference](#api-reference)
- [Testing & Verification](#testing--verification)
- [Deploying to Vercel](#deploying-to-vercel)
- [Privacy & Security (UU PDP)](#privacy--security-uu-pdp)
- [Project Structure](#project-structure)
- [Architecture & Diagrams](#architecture--diagrams)
- [Documentation](#documentation)

---

## Overview & Architecture

`waink-api` powers real-time Indonesian car identification and market intelligence for the `waink-web` mobile PWA:

1. **Auth & Guardrails:** Verifies the user's Google ID Token (`Authorization: Bearer <id_token>`) statelessly via Google JWKS, enforces exact-origin CORS (`Vary: Origin`), and applies atomic daily rate limits in Upstash Redis (resetting at `00:00 WIB / Asia/Jakarta`).
2. **Step 1 — Vision Identification:** Sends the cropped car frame to Gemini Vision to extract canonical make, model, generation, and year range (`make-model-gen-yearStart-yearEnd`). Immediately zeroes and releases the ephemeral image buffer from RAM.
3. **30-Day Redis Cache (`car:<slug>`):** Returns cached car profiles in milliseconds on cache HIT without calling Step 2.
4. **Step 2 — Hybrid Enrichment (Cache MISS / Force Refresh):** Combines Gemini (Google Search Grounding is opt-in via `GEMINI_ENABLE_GROUNDING`, with Indonesian cash-only price filtering to exclude DP/credit-only ads) and optional lightweight HTML/JSON-LD spec fetching (`fetch` + `cheerio`) to populate used price ranges by trim, launch price, new-sale status, 3-category general features (`safety`, `comfort`, `infotainment`), and pros/cons.

![WAiNK High-Level Architecture](./docs/diagrams/01-high-level-architecture.svg)

---

## Key Features

- **Strict Cross-Origin Security:** Exact `CORS_ORIGINS` allowlist (no `*` wildcard), `OPTIONS 204` preflight, and guaranteed CORS headers on all responses including `401`, `413`, `429`, `500`, and `502`.
- **Stateless Google JWT Auth:** Validates signature, audience (`GOOGLE_CLIENT_ID`), and expiry using `google-auth-library` with optional `ALLOWED_EMAILS` private-mode allowlist.
- **Dual Daily Rate Limiting:** Atomic per-user (`DAILY_LIMIT_USER`, default `15/day`) and global (`DAILY_LIMIT_GLOBAL`, default `200/day`) quotas using SHA-256 hashed email keys, resetting at `00:00 WIB`.
- **2-Step Scan & Hybrid Enrichment:** Gemini Vision + 30-day Upstash Redis cache + Gemini enrichment (opt-in Search Grounding) + lightweight `cheerio` spec enrichment.
- **Force Refresh with 1-Hour Cooldown:** Supports both multipart image refresh and JSON slug-only refresh (`POST /api/scan`) with a per-car 1-hour cooldown to protect free-tier quotas.
- **Zero-Photo Persistence (UU PDP):** Uploaded frames live only in RAM during Step 1, are zeroed immediately after Vision completes, and are never logged or saved to object storage.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js `>= 20.0.0`, TypeScript 5.7 (ESM) |
| HTTP Framework | [Hono](https://hono.dev/) (`@hono/node-server` locally, Vercel Serverless Function in prod) |
| AI / Vision / Grounding | `@google/genai` (Google Gemini API) |
| Auth Verification | `google-auth-library` (Google ID Token / JWKS) |
| Cache & Rate Limit | `@upstash/redis` (Upstash Redis REST, `ap-southeast-1`) |
| Schema Validation | `zod` |
| Lightweight Spec Parser | `cheerio` (optional fallback-safe HTML/JSON-LD parser) |
| Testing | `vitest` |

---

## Prerequisites

- **Node.js** `>= 20.0.0` and `npm`
- **Google Cloud** account (OAuth 2.0 Web Client ID)
- **Upstash** account (Free Tier Redis database, recommended region: Singapore `ap-southeast-1`)
- **Google AI Studio** account (`GEMINI_API_KEY`)
- **Vercel** account (Hobby / Free Tier) for deployment

---

## External Services Setup (Free Tier)

### 1. Google Cloud OAuth 2.0 Client ID
1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials).
2. Create an **OAuth 2.0 Client ID** of type **Web application**.
3. Under **Authorized JavaScript origins**, add:
   - `http://localhost:5173` (local `waink-web`)
   - `https://<your-waink-web-domain>.vercel.app` (production `waink-web`)
4. Copy the generated **Client ID** (`*.apps.googleusercontent.com`) — use the exact same value for `GOOGLE_CLIENT_ID` here and `VITE_GOOGLE_CLIENT_ID` in `waink-web`.

### 2. Upstash Redis
1. Create a free Redis database at [console.upstash.com](https://console.upstash.com/) (select **Singapore `ap-southeast-1`** for lowest latency in Indonesia).
2. Copy the **REST URL** (`UPSTASH_REDIS_REST_URL`) and **REST Token** (`UPSTASH_REDIS_REST_TOKEN`).
   > **Note:** If you connect Upstash via the Vercel Marketplace integration, `KV_REST_API_URL` and `KV_REST_API_TOKEN` are also supported automatically as fallbacks.

### 3. Google AI Studio (Gemini API)
1. Generate an API key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. Set it as `GEMINI_API_KEY`.

---

## Installation & Local Setup

```bash
# 1. Clone the repository
git clone https://github.com/bagustyo92/waink-api.git
cd waink-api

# 2. Install dependencies
npm install

# 3. Copy the environment template
cp .env.example .env
```

Edit `.env` with your real local/personal credentials (`.env` is gitignored and never committed).

---

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | No | `3001` | Local development server port. |
| `GOOGLE_CLIENT_ID` | **Yes** | — | Google OAuth 2.0 Web Client ID (must match `VITE_GOOGLE_CLIENT_ID` in `waink-web`). |
| `CORS_ORIGINS` | **Yes** | — | Comma-separated exact allowed origins, e.g. `http://localhost:5173,https://waink-web.vercel.app`. Wildcard `*` is rejected. |
| `ALLOWED_EMAILS` | No | `""` | Optional comma-separated email whitelist for private mode. Leave empty to allow any verified Google account. |
| `UPSTASH_REDIS_REST_URL` | **Yes** | — | Upstash Redis REST endpoint (also falls back to `KV_REST_API_URL`). |
| `UPSTASH_REDIS_REST_TOKEN` | **Yes** | — | Upstash Redis REST token (also falls back to `KV_REST_API_TOKEN`). |
| `GEMINI_API_KEY` | **Yes** | — | Google AI Studio Gemini API key for Vision & enrichment. |
| `GEMINI_VISION_MODEL` | No | `gemini-3.5-flash-lite` | Step 1 model. Times out after 9s, then falls back to the next lite model. |
| `GEMINI_ENRICH_MODEL` | No | `gemini-3.1-flash-lite` | Step 2 model. Times out after 10s, then falls back to the next lite model. |
| `GEMINI_MODEL` | No | — | Sets both models at once; the two variables above take precedence. |
| `GEMINI_ENABLE_GROUNDING` | No | `false` | Opt-in Google Search Grounding. Leave off on the Free Tier, where it only adds a `429` roundtrip. |
| `DAILY_LIMIT_USER` | No | `15` | Maximum scans per user per day (resets at `00:00 WIB`). |
| `DAILY_LIMIT_GLOBAL` | No | `200` | Maximum scans globally across all users per day (resets at `00:00 WIB`). |

---

## Running Locally

```bash
# Start the local Hono dev server with hot reload (default: http://localhost:3001)
npm run dev
```

Verify the server and Redis connection:

```bash
curl -i http://localhost:3001/api/health
```

Expected response (`200 OK`):

```json
{
  "status": "ok",
  "redis": "connected",
  "timestamp": "2026-12-16T01:00:00.000Z"
}
```

> Pair with `waink-web` running on `http://localhost:5173` with `VITE_API_BASE_URL=http://localhost:3001`.

---

## API Reference

All protected endpoints require:
```http
Authorization: Bearer <google_id_token>
Origin: <allowed_origin>
```

### `GET /api/health`
Public health check that verifies Upstash Redis connectivity.
- `200 OK`: `{ "status": "ok", "redis": "connected", "timestamp": "..." }`
- `503 Service Unavailable`: `{ "status": "degraded", "redis": "disconnected", "timestamp": "..." }`

### `GET /api/session`
Validates the Google ID Token and returns the user's current daily quota snapshot without consuming quota.
- `200 OK`: `{ "authenticated": true, "remainingUser": 15, "limitUser": 15, "remainingGlobal": 200, "limitGlobal": 200, "resetAt": "..." }`
- `401 Unauthorized`: Missing, invalid, audience-mismatched, or expired token.
- `403 Forbidden`: Authenticated email is not in `ALLOWED_EMAILS` (when private mode is enabled).

### `POST /api/scan`
Identifies a car from an image upload **or** refreshes an existing cached car by slug.

**Mode A — Image Scan (`multipart/form-data`):**
- `image`: JPEG/WebP/PNG file (`<= 1.5 MB`)
- `forceRefresh` *(optional)*: `"true"` to bypass 30-day cache (subject to 1-hour cooldown)

**Mode B — Slug Price Refresh (`application/json`):**
```json
{
  "slug": "toyota-avanza-g-2022-2025",
  "forceRefresh": true
}
```

**Responses:**
- `200 OK` (`status: "FOUND"`): Full car profile (identity, used/launch prices, trim variants, 3-category general features, pros/cons, marketplace quick-links, `source: "cache" | "live"`, and updated quota snapshot).
- `200 OK` (`status: "UNKNOWN"`): Returned when confidence `< 0.55` or no car is detected (does not call Step 2 or pollute Redis).
- `400 Bad Request`: Missing/invalid payload (does not consume daily quota).
- `401 Unauthorized`: Expired or invalid Google ID token.
- `413 Payload Too Large`: Image exceeds `1.5 MB` (does not consume daily quota).
- `429 Too Many Requests`: Daily user or global quota exceeded (includes `resetAt` in WIB).
- `502 Bad Gateway`: Transient upstream error from Gemini or Redis.

---

## Testing & Verification

```bash
# Type-check with TypeScript
npm run typecheck

# Run full unit & E2E hardening test suite (41 tests)
npm test

# Watch mode during development
npm run test:watch
```

Test coverage includes:
- `tests/api.test.ts` — CORS preflight & error headers, Google JWT auth, `ALLOWED_EMAILS`, atomic Redis rate limiting, and `00:00 WIB` reset logic.
- `tests/scanDomain.test.ts` — Canonical slug normalization, cash-only price filtering, and marketplace link generation.
- `tests/scanPipeline.test.ts` — 2-step Vision + Enrichment pipeline, 30-day cache HIT/MISS, `UNKNOWN` handling, `1.5 MB` guard, buffer zeroing, and JSON slug refresh + 1-hour cooldown.
- `tests/e2eHardening.test.ts` — Cross-origin preflight, `Vary: Origin`, `401`/`413`/`429`/`502` CORS headers, KV env fallback, and UU PDP privacy assertions.

---

## Deploying to Vercel

`vercel.json` is preconfigured to route `/api/*` to `api/index.ts` with `maxDuration: 60` seconds.

1. Import `waink-api` into a **personal Vercel Hobby** project.
2. Add all required [Environment Variables](#environment-variables) in **Project Settings → Environment Variables**.
   - Set `CORS_ORIGINS` to your production frontend origin (e.g. `https://waink-web.vercel.app`).
3. Deploy the project.
4. Smoke-test the live health endpoint:
   ```bash
   curl -i https://<your-waink-api>.vercel.app/api/health
   ```
5. Verify CORS preflight from your production frontend origin:
   ```bash
   curl -i -X OPTIONS https://<your-waink-api>.vercel.app/api/scan \
     -H "Origin: https://<your-waink-web>.vercel.app" \
     -H "Access-Control-Request-Method: POST" \
     -H "Access-Control-Request-Headers: authorization,content-type"
   ```

---

## Privacy & Security (UU PDP)

- **No Photo Storage:** Cropped car images exist only in memory during Step 1 Vision (~1.5s) and are explicitly zeroed (`buffer.fill(0)`) before Step 2 runs.
- **No Sensitive Logging:** Structured JSON logs never record image payloads, base64 strings, bearer tokens, or raw user emails.
- **Hashed Identifiers:** Redis rate-limit keys store `SHA-256(email)` rather than plaintext email addresses.
- **No License Plate OCR:** Identification relies strictly on vehicle body/exterior design.

---

## Project Structure

```text
waink-api/
├── api/
│   └── index.ts                 # Vercel Serverless Function entry point
├── docs/
│   ├── TRD.md                   # Technical Requirements Document (v2.1)
│   └── diagrams/                # Architecture, sequence, privacy & auth SVGs
├── src/
│   ├── adapters/
│   │   ├── geminiScanner.ts     # Step 1 Vision & Step 2 Search Grounding
│   │   ├── googleVerifier.ts    # Google ID Token verifier (JWKS)
│   │   ├── specFetcher.ts       # Optional lightweight HTML/JSON-LD spec fetcher
│   │   └── upstashRedis.ts      # Upstash Redis cache & atomic counters
│   ├── middleware/
│   │   ├── auth.ts              # Bearer JWT verification & email allowlist
│   │   ├── cors.ts              # Exact-origin CORS & Vary: Origin guard
│   │   ├── rateLimit.ts         # Dual daily quota guard (user + global)
│   │   └── scanPayload.ts       # Multipart / JSON parser & 1.5 MB size guard
│   ├── scan/
│   │   ├── orchestrator.ts      # 2-step scan coordinator, cache & cooldown
│   │   ├── priceFilter.ts       # Indonesian cash-only price sanitizer
│   │   ├── quickLinks.ts        # Marketplace search deep-link builder
│   │   ├── schema.ts            # Zod request/response schemas
│   │   └── slug.ts              # Canonical car slug normalizer
│   ├── app.ts                   # Hono app assembly & routes
│   ├── config.ts                # Environment variable loader & validation
│   ├── ports.ts                 # Dependency injection interfaces
│   ├── quotaWindow.ts           # Asia/Jakarta (WIB) daily reset calculator
│   ├── runtime.ts               # Production dependency wiring
│   └── server.ts                # Local Node.js dev server
├── tests/                       # Vitest unit & E2E hardening suites
├── .env.example                 # Environment variable template
├── vercel.json                  # Vercel rewrites & 60s function timeout
└── CONTEXT.md                   # Shared domain language & project context
```

---

## Architecture & Diagrams

Visual overview of the end-to-end scan flow, privacy boundaries, security layers, and mobile AR HUD (see [Overview & Architecture](#overview--architecture) above for `01-high-level-architecture.svg`):

### End-to-End Scan Sequence
![WAiNK Scan Sequence](./docs/diagrams/02-scan-sequence.svg)

### Data Flow, Hybrid Enrichment & UU PDP Privacy
![WAiNK Data Flow & Privacy](./docs/diagrams/03-data-flow-privacy.svg)

### Cross-Repo Auth, CORS & 3-Layer Rate Limiting
![WAiNK Auth, CORS & Rate Limit](./docs/diagrams/04-auth-cors-ratelimit.svg)

### Mobile AR HUD & Full Detail Wireframe (`waink-web`)
![WAiNK Mobile AR HUD Wireframe](./docs/diagrams/05-waink-card-wireframe.svg)

---

## Documentation

- [Technical Requirements Document (TRD v2.1)](./docs/TRD.md)
- [Shared Domain Context](./CONTEXT.md)
- [Architecture & Security Diagrams](./docs/diagrams/)
