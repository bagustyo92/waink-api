# TRD — WAiNK Car Scanner (Indonesia)

> **Status:** Draft Final (Ready for Build) · **Target Market:** Indonesia (IDR) · **Estimated Cost:** Rp 0 / bulan (Free Tier)

Aplikasi kamera mobile (PWA) terinspirasi WAiNK GTA 6: arahkan & jepret mobil di jalan → dapatkan tipe/generasi mobil, estimasi harga bekas rata-rata, harga rilis baru, status jual baru/discontinue, spek & fitur unggulan, serta 1-tap deep-link ke Facebook Marketplace, OLX, Mobil123, dan Oto.com.

---

## 1. Locked Product & Architecture Decisions

| Area | Keputusan | Alasan Singkat |
|---|---|---|
| **Scope & UX** | PWA (Point & Shoot, iOS/Android) | Nol ribet App Store / Apple signing; langsung akses kamera browser |
| **Repositori** | **2 Repo Terpisah** (`waink-web` & `waink-api`) | Boundary FE/BE rapi; siap kalau nanti bikin app iOS/Android native |
| **Hosting & Cache** | **Vercel Hobby + Upstash Redis (Akun Pribadi)** | Full Node.js, timeout 300s, Redis gratis (250 MB, 500k cmd/bln) untuk cache + rate limit |
| **Auth & Share** | **Google Login (Stateless JWT) + Bearer Header** | Rp 0, nol DB user, lolos Safari ITP (tanpa cross-site cookie), aman di-share |
| **Vision & Price AI** | **Google Gemini API** (2-Step Pipeline) | Step 1 Vision ID → Redis Cache (30d) → Step 2 Search Grounding saat miss |
| **Data Harga** | **AI Search Grounding + Client Deep-Links** | Anti-blokir Cloudflare/FB ban; tombol 1-tap ke FB Marketplace untuk verifikasi real |
| **Privasi (UU PDP)** | **Visual bodi saja · Zero Photo Storage** | Foto hanya di RAM ~1.5s lalu dibuang; nol OCR pelat nomor; history di LocalStorage |

> [!IMPORTANT]
> **Pemisahan Infra Kantor:** Seluruh akun (Vercel, Upstash, Google Cloud, Gemini) wajib menggunakan **akun pribadi**, terpisah total dari infrastruktur & organisasi kantor (ISO 27001 asset segregation).

---

## 2. High-Level System Architecture

![WAiNK High-Level System Architecture](https://mekari-canvas.vercel.app/s/ltYOQA__)

### Repository Split

| Repo | Tech Stack | Deploy Target | Tanggung Jawab |
|---|---|---|---|
| `waink-web` | Vite + React + TypeScript + Tailwind + `vite-plugin-pwa` | Vercel (`waink-web.vercel.app`) | UI kamera, kompresi foto (<400 KB), Google Sign-In, kartu hasil, LocalStorage history |
| `waink-api` | Node.js + TypeScript (Hono / Vercel Functions) | Vercel (`waink-api.vercel.app`) | CORS guard, verifikasi Google JWT, Redis rate limiter & cache, Gemini 2-step pipeline |

---

## 3. End-to-End Sequence Flow (2-Step Cache Strategy)

![WAiNK Scan Sequence Diagram](https://mekari-canvas.vercel.app/s/LNtcpRnN)

| Skenario | Path Eksekusi | Estimasi Latency | Gemini Call |
|---|---|---|---|
| **Cache HIT** | Compress → Auth/RL → Vision → Redis GET | **1.5 – 2.5 detik** | 1x (Vision only) |
| **Cache MISS / Refresh** | Compress → Auth/RL → Vision → Search Grounding → Redis SET (30d) | **5 – 8 detik** | 2x (Vision + Search) |
| **Unknown / Buram** | Compress → Auth/RL → Vision (`confidence < 0.55`) → Return `UNKNOWN` | **~1.5 detik** | 1x (Vision only) |

---

## 4. Data Flow, Price Hygiene & UU PDP Privacy

![WAiNK Data Flow and Privacy](https://mekari-canvas.vercel.app/s/1hGm2x2p)

### Aturan Filter Harga Pasar Indonesia (Step 2 Prompt)
1. **Cash-Only Filter:** Abaikan iklan yang memuat kata `DP`, `TDP`, `angsuran`, `oper kredit`, atau angka di bawah 50% median harga wajar model tersebut.
2. **Variant Breakdown:** Pecah rentang harga bila 1 bodi memiliki selisih harga besar antar varian (mis. Bensin vs Diesel, MT vs AT, tipe G/V/Q).
3. **Feature Disclaimer:** Fitur seperti `ADAS / TSS / Honda Sensing`, `Power Backdoor`, `Sunroof`, `360° Camera` wajib ditandai `available` / `trim_only` (*tergantung varian*) / `unavailable`.

---

## 5. Cross-Repo Security — Auth, CORS & Rate Limiting

![WAiNK Auth CORS and Rate Limit](https://mekari-canvas.vercel.app/s/n-fkVNXO)

### Redis Key Schema (Upstash Redis)

| Key Pattern | Tipe | TTL | Fungsi |
|---|---|---|---|
| `car:<canonical-slug>` | String (JSON ~2 KB) | `2592000s` (30 hari) | Cache profil, harga, spek, fitur, pros/cons |
| `rl:u:<sha256(email)>:<YYYY-MM-DD>` | Integer (`INCR`) | `86400s` (24 jam) | Kuota harian per user (**15 scan/hari**) |
| `rl:global:<YYYY-MM-DD>` | Integer (`INCR`) | `86400s` (24 jam) | Circuit breaker global (**200 scan/hari**) |
| `rl:ref:<canonical-slug>` | String (`1`) | `3600s` (1 jam) | Cooldown tombol **Refresh Harga** per model |

---

## 6. Mobile Card Wireframe & API Contract

![WAiNK Mobile Card Wireframe and Contract](https://mekari-canvas.vercel.app/s/iXtKNYmb)

### API Endpoints (`waink-api`)

| Method | Path | Auth | Payload / Behavior |
|---|---|---|---|
| `OPTIONS` | `/api/*` | None | Return `204` + exact CORS headers (sebelum JWT check) |
| `POST` | `/api/scan` | `Bearer <Google ID Token>` | Body: `{ imageBase64, mimeType, forceRefresh?: boolean }` → Return `FOUND` / `UNKNOWN` |
| `GET` | `/api/health` | None | Cek status API & koneksi Upstash Redis |

### Error Status Codes

| HTTP | Kode | Aksi UI |
|---|---|---|
| `401` | `UNAUTHORIZED` | Token Google expired/kosong → trigger silent refresh / tombol Login ulang |
| `413` | `PAYLOAD_TOO_LARGE` | Gambar > 1.5 MB → kompres ulang di client |
| `429` | `RATE_LIMITED` | Tampilkan pesan kuota harian habis + jam reset (`00:00 WIB`) |
| `502` | `UPSTREAM_ERROR` | Gemini/Search timeout → tampilkan tombol *Coba Lagi* |

---

## 7. Checklist Persiapan Akun & Environment Variables

Semua layanan di bawah ini **Rp 0 (Free Tier permanen, tanpa kartu kredit)**:

| # | Akun / Layanan (Pribadi) | Yang Perlu Dibuat | Limit Free Tier |
|---|---|---|---|
| 1 | **GitHub** | 2 repo: `waink-web`, `waink-api` | Unlimited private repos |
| 2 | **Vercel (Hobby)** | 2 project linked ke masing-masing repo | 100 GB bandwidth/bln · maxDuration 300s · max body 4.5 MB |
| 3 | **Upstash Redis** *(via Vercel Marketplace)* | 1 Redis DB (region `ap-southeast-1` Singapore) | 250 MB storage · 500.000 commands/bln |
| 4 | **Google Cloud Console** | OAuth 2.0 Client ID (Web Application) + Authorized JS Origin `waink-web.vercel.app` & `localhost:5173` | Gratis unlimited |
| 5 | **Google AI Studio** | Gemini API Key | Free tier harian (siap upgrade ke Pay-as-you-go < Rp 50rb/bln) |

### Environment Variables

| Repo | Variable | Nilai / Catatan |
|---|---|---|
| `waink-web` | `VITE_API_BASE_URL` | `https://waink-api.vercel.app` |
| `waink-web` | `VITE_GOOGLE_CLIENT_ID` | Google OAuth Web Client ID |
| `waink-api` | `GEMINI_API_KEY` | Secret key dari Google AI Studio *(server only)* |
| `waink-api` | `UPSTASH_REDIS_REST_URL` | Auto-inject dari integrasi Upstash di Vercel |
| `waink-api` | `UPSTASH_REDIS_REST_TOKEN` | Auto-inject dari integrasi Upstash di Vercel |
| `waink-api` | `GOOGLE_CLIENT_ID` | Sama dengan `waink-web` (untuk validasi `aud` JWT) |
| `waink-api` | `CORS_ORIGINS` | `https://waink-web.vercel.app,http://localhost:5173` |
| `waink-api` | `ALLOWED_EMAILS` | *(Opsional)* Kosong = semua akun Google boleh; isi CSV email = mode privat |
| `waink-api` | `DAILY_LIMIT_USER` / `DAILY_LIMIT_GLOBAL` | `15` / `200` |

---

## 8. Risiko Utama & Mitigasi

| Risiko | Dampak | Mitigasi di Desain |
|---|---|---|
| **Slug drift** (AI kasih nama sedikit beda: `innova-reborn` vs `kijang-innova-reborn`) | Cache miss berulang | Pakai strict normalization rules di prompt Step 1 (`make-model-gen-yearStart-yearEnd` lowercase ASCII) + sinonim alias map untuk 20 mobil terpopuler ID |
| **CORS blocked saat error 401/429/500** | Browser tampilkan error generik | Pasang middleware CORS global di paling luar handler sehingga semua response error tetap membawa header CORS + `Vary: Origin` |
| **Token Google expired setelah 1 jam** | Scan gagal `401` | Intercept `401` di FE → panggil re-auth GIS / prompt tap 1x untuk refresh token |
| **Free Tier Gemini data training** | Data input dapat dipakai evaluasi Google | Foto tidak menyimpan pelat/wajah secara sengaja; upgrade ke Paid API key kapan saja jika butuh jaminan *zero data training* |

---

## 9. Ringkasan Link SVG Sementara (Mekari Canvas)

> Semua SVG berikut bersifat **public link** (tanpa data rahasia/kantor) dan dapat dihapus kapan saja lewat `/mekari-canvas delete <slug>`.

| Diagram | Link |
|---|---|
| 1. High-Level System Architecture | https://mekari-canvas.vercel.app/s/ltYOQA__ |
| 2. 2-Step Scan Sequence Diagram | https://mekari-canvas.vercel.app/s/LNtcpRnN |
| 3. Data Flow & UU PDP Privacy | https://mekari-canvas.vercel.app/s/1hGm2x2p |
| 4. Cross-Repo Auth, CORS & Rate Limit | https://mekari-canvas.vercel.app/s/n-fkVNXO |
| 5. Mobile Card Wireframe & JSON Contract | https://mekari-canvas.vercel.app/s/iXtKNYmb |
