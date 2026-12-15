# WAiNK Car Scanner (Indonesia) — Shared Context (v2.1)

Personal project workspace for **WAiNK Car Scanner**: live AR hover mobile PWA modeled after **GTA 6 WAiNK** (`#24262E` matte header + brand watermark + frosted key-value rows + `● ○` quick-peek pages + 6-petal `WAiNK` icon, filtered by `anti-slop`). Identifies cars in Indonesia from exterior visuals and displays a compact AR summary, expanding (replacing & pausing the camera) into a full detail view.

## Documents
- **TRD v2.1 (HTML Interactive):** [docs/trd-waink-car-scanner.html](./docs/trd-waink-car-scanner.html) · Online: https://mekari-canvas.vercel.app/s/3YnJBZFI
- **TRD v2.1 (Markdown):** [docs/trd-waink-car-scanner.md](./docs/trd-waink-car-scanner.md)
- **Visual System (GTA 6 WAiNK + `anti-slop`):** [DESIGN.md](./DESIGN.md)
- **GTA 6 WAiNK Reference Screenshots:** [docs/references/](./docs/references/)
- **WAiNK App Icon SVG:** [docs/assets/waink-logo.svg](./docs/assets/waink-logo.svg)
- **SVG Diagrams:** [docs/diagrams/](./docs/diagrams/)

## Repositories
- `waink-web/` — PWA Frontend (Vite + React + TS + Tailwind + `vite-plugin-pwa` + WebGL on-device car detector, deployed on personal Vercel Hobby)
- `waink-api/` — Serverless Backend (Node.js + TS on personal Vercel Hobby + Upstash Redis + Gemini API + optional lightweight spec fetcher)

## Ubiquitous Domain Language
- **Auth Gate (Launch):** Google Sign-In happens once at app open (with silent refresh) before entering the Live AR Viewfinder.
- **Multi-Car Focus Lock (Concurrency = 1):** On-device WebGL detector tracks up to 4 cars locally (0 API calls); only **1 active target** (closest to center reticle or tapped by user) triggers a background scan after 0.9s stability + dedup hash. Switching targets aborts any in-flight request (`AbortController`).
- **AR Summary → Full Detail Swap:** Live AR shows only a compact floating summary card; tapping it pauses the camera/WebGL loop (battery savings) and replaces the screen with the Full Detail View.
- **Canonical Slug:** Normalized ASCII car key `make-model-gen-yearStart-yearEnd` used as the Redis cache key (`car:<slug>`, TTL 30d).
- **Hybrid Enrichment (Step 2 on Cache Miss):** Gemini + Google Search Grounding (cash-only DP filter + market prices) combined with optional lightweight HTML/JSON-LD fetch (`fetch` + `cheerio`, no Playwright) from Oto.com/Carmudi for **General Features** grouped into `safety`, `comfort`, and `infotainment` (`standard` / `trim_only` / `unavailable`).
- **Deep-Link Query:** Client-side search URLs (`FB Marketplace`, `OLX`, `Mobil123`, `Oto.com`) generated from detected car name — zero marketplace scraping, zero account-ban risk.
- **Stateless Photo Guard (UU PDP):** Cropped car frames exist only in RAM during Step 1 (~1.5s), never logged or stored in object storage; scan history is text-only in LocalStorage; rate-limit keys use `SHA-256(email)`.
