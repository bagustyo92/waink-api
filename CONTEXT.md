# WAiNK Car Scanner (Indonesia) — Shared Context

Personal project workspace for **WAiNK Car Scanner**: point-and-shoot mobile PWA that identifies cars in Indonesia from exterior visuals and returns used market price ranges, launch price, new-sale status, specs, key features, pros/cons, and 1-tap marketplace deep-links.

## Documents
- **TRD (HTML Interactive):** [docs/trd-waink-car-scanner.html](./docs/trd-waink-car-scanner.html) · Online: https://mekari-canvas.vercel.app/s/3YnJBZFI
- **TRD (Markdown):** [docs/trd-waink-car-scanner.md](./docs/trd-waink-car-scanner.md)
- **SVG Diagrams:** [docs/diagrams/](./docs/diagrams/)

## Repositories
- `waink-web/` — PWA Frontend (Vite + React + TypeScript + Tailwind + `vite-plugin-pwa`, deployed on personal Vercel Hobby)
- `waink-api/` — Serverless Backend (Node.js + TypeScript on personal Vercel Hobby + Upstash Redis + Gemini API)

## Ubiquitous Domain Language
- **Canonical Slug:** Normalized ASCII car key `make-model-gen-yearStart-yearEnd` (e.g., `mitsubishi-xpander-cross-2019-2022`) produced by Step 1 Vision and used as the Redis cache key (`car:<slug>`).
- **2-Step Pipeline:** Step 1 (Gemini Vision ID, exterior body only, no plate OCR) → Redis Cache lookup (TTL 30d) → Step 2 (Gemini + Google Search Grounding, cash-only DP filter) only on cache miss or explicit `forceRefresh`.
- **CarProfile:** Cached public catalog JSON (~2 KB, zero PII) containing identity, IDR pricing + variant breakdown, specs, trim-tagged features, pros/cons, and `updatedAt`.
- **Deep-Link Query:** Client-side search URLs (`FB Marketplace`, `OLX`, `Mobil123`, `Oto.com`) generated from detected car name — zero scraping, zero account-ban risk.
- **Stateless Photo Guard (UU PDP):** Raw/compressed photos exist only in RAM during Step 1 (~1.5s), never logged or persisted to object storage; scan history lives as text-only cards in browser LocalStorage.
- **Cross-Repo Auth:** Google Identity Services ID Token (`Authorization: Bearer <id_token>`) verified statelessly via Google JWKS (no 3rd-party cookies, iOS Safari ITP safe) + exact CORS origin whitelist + Upstash Redis dual rate limit (`15/user/day`, `200/global/day`, hashed email keys).
