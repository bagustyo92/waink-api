# TRD v2.0 — WAiNK Car Scanner (Indonesia)

> **Status:** Final v2 (Ready for Spec & Build) · **HTML Interaktif:** https://mekari-canvas.vercel.app/s/3YnJBZFI · **Est. Cost:** Rp 0 / bulan

PWA kamera mobile bergaya **automotive rangefinder HUD** (`DESIGN.md` / anti-slop): **login Google 1x di awal** → arahkan kamera ke mobil (Live AR Hover, multi-car safe) → tampilkan summary ringkas di AR → tap untuk mengganti kamera dengan kartu detail lengkap (harga bekas + varian, harga rilis, status jual baru, **fitur general**, pros/cons, & 1-tap deep-link ke Facebook Marketplace, OLX, Mobil123, Oto.com).

---

## 1. Locked Decisions (Revisi v2)

| Area | Keputusan Final | Alasan / Dampak |
|---|---|---|
| **Login Flow** | **Auth Gate saat Buka App (1x)** | Token Google siap + silent refresh sebelum kamera nyala; nol hambatan login di jalan |
| **Live AR UX** | **Hover Auto-Lock (0.9s) + AR Summary Only** | On-device WebGL deteksi kotak mobil lokal (0 API call). Live AR hanya tampilkan summary ringkas |
| **Detail View** | **Tap Summary → Replace & Pause Camera** | Mengetuk AR summary mengganti kamera dengan Full Detail Card & pause WebGL/kamera (hemat baterai) |
| **Multi-Car** | **Center-Reticle Focus + Tap-to-Select (`concurrency=1`)** | Deteksi maks 4 mobil sekaligus di frame, tapi hanya **1 target aktif** menembak API (request lama di-abort saat pindah target) |
| **Fitur Mobil** | **General Features (3 Grup) + Hybrid Enrichment** | Safety & ADAS, Comfort & Convenience, Infotainment & Lighting — Gemini Search + optional `fetch+cheerio` Oto.com/Carmudi |
| **Visual System** | **Anti-Slop (`DESIGN.md`)** | Asphalt `#0B0D0F` + Signal Lime `#D9F950`, nol gradient ungu-biru, nol shadow spam, touch target ≥44px |
| **Infra & Repos** | **2 Repo** (`waink-web`, `waink-api`) · **Vercel + Upstash** | Full Node.js, 300s timeout, Redis 250 MB / 500k cmd gratis untuk cache 30d + atomic rate limit |
| **Privasi (UU PDP)** | **Visual bodi saja · Stateless RAM** | Foto dibuang ~1.5s, nol OCR pelat nomor, email di-hash SHA-256 di Redis, history teks di LocalStorage |

---

## 2. High-Level System Architecture

![WAiNK High-Level Architecture v2](https://mekari-canvas.vercel.app/s/ltYOQA__)

---

## 3. Sequence Flow (Auth Gate → Multi-Car AR Lock → Cache HIT/MISS)

![WAiNK Scan Sequence Diagram v2](https://mekari-canvas.vercel.app/s/LNtcpRnN)

---

## 4. Data Flow, Hybrid General Feature Enrichment & UU PDP

![WAiNK Data Flow and Privacy v2](https://mekari-canvas.vercel.app/s/1hGm2x2p)

### Kategori Fitur General (Step 2 Hybrid Enrichment)
- **Safety & ADAS:** Airbags, ABS/EBD/VSC/HSA, 360° Camera, BSM, ADAS (TSS / Honda Sensing / Diamond Sense).
- **Comfort & Convenience:** Keyless + Push Start, Power Backdoor / Kick Sensor, Sunroof/Panoramic, Cruise Control / ACC, EPB + Auto Hold, Auto AC, Wireless Charger.
- **Infotainment & Lighting:** Apple CarPlay / Android Auto, Head Unit, Full LED Headlamp / DRL.
- **Sumber:** Gemini Search Grounding + optional lightweight HTML/JSON-LD parse (`fetch` + `cheerio`, tanpa Playwright) dari halaman spek Oto.com / Carmudi dengan fallback otomatis ke Search Grounding.

---

## 5. Cross-Repo Security — Auth Gate, CORS & Rate Limiting

![WAiNK Auth Gate, CORS and Rate Limit v2](https://mekari-canvas.vercel.app/s/n-fkVNXO)

---

## 6. Mobile AR HUD → Full Detail View & API Contract

![WAiNK Mobile AR HUD Wireframe v2](https://mekari-canvas.vercel.app/s/iXtKNYmb)

---

## 7. Akun Pribadi & Environment Variables

- **Akun Pribadi (Rp 0 Free Tier):** GitHub (2 repo), Vercel Hobby (2 project), Upstash Redis SG (`ap-southeast-1`), Google Cloud OAuth Web Client ID, Google AI Studio (`GEMINI_API_KEY`).
- **Env `waink-web`:** `VITE_API_BASE_URL`, `VITE_GOOGLE_CLIENT_ID`.
- **Env `waink-api`:** `GEMINI_API_KEY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `GOOGLE_CLIENT_ID`, `CORS_ORIGINS`, `ALLOWED_EMAILS`, `DAILY_LIMIT_USER=15`, `DAILY_LIMIT_GLOBAL=200`.

---

## 8. Updated Plan & Tracer-Bullet Tickets (`/ask-matt` + `anti-slop`)

1. Install anti-slop skill (`npx skills add miqdadbadjuber/anti-slop`) + `/setup-matt-pocock-skills` + `/wizard` (provisioning 5 akun & `.env`).
2. **2 Quick `/prototype` Spikes** *(direkomendasikan sebelum full build)*:
   - `prototype/ar-car-lock`: uji MediaPipe/TF.js WebGL multi-car detection + 0.9s stability lock di Safari iOS & Chrome Android.
   - `prototype/gemini-and-specs`: uji Gemini Vision slug consistency + Search Grounding / Oto.com light-fetch fitur general & DP filter pada 5–10 foto mobil lokal.
3. **`/to-spec` → `/to-tickets`** (1 context window utuh membaca `CONTEXT.md`, `DESIGN.md`, `TRD.md`):
   - `T1` (`waink-api`): Scaffold Node/Hono + `/api/health` + global CORS middleware (`OPTIONS 204`, `Vary: Origin`).
   - `T2` (`waink-api`): Stateless Google JWT verifier + Upstash Redis dual rate limiter (`15/user`, `200/global`).
   - `T3` (`waink-api`): Gemini Step 1 Vision + Redis 30d Cache + Step 2 Hybrid Enrichment (Search + DP filter + general features).
   - `T4` (`waink-web`): Scaffold Vite PWA + `DESIGN.md` tokens + **Auth Gate (Google Login di awal)** + silent refresh.
   - `T5` (`waink-web`): **Live AR Viewfinder** (WebGL multi-car, 1-target reticle lock 0.9s + dedup + `AbortController`, Floating AR Summary, Manual Shutter).
   - `T6` (`waink-web`): **Full Detail View** (replace & pause camera, variant prices, 3-group general features, pros/cons, LocalStorage history, 1-tap FB/OLX/Mobil123/Oto links).
   - `T7` (Both): Cross-repo E2E test (Safari/Chrome, CORS, 401/429) + deploy Vercel pribadi.
4. Loop **`/implement` → `/clear`** per ticket.
