# waink-api

Serverless API Backend for **WAiNK Car Scanner (Indonesia)** — strict CORS guard, stateless Google JWT verification, Upstash Redis dual rate limiter + 30-day car profile cache, and 2-step Gemini Vision + Google Search Grounding pipeline.

## Docs
- Full TRD: [docs/TRD.md](./docs/TRD.md) (HTML interactive: https://mekari-canvas.vercel.app/s/3YnJBZFI)
- Architecture, Sequence, Data Flow & CORS SVGs: [docs/diagrams/](./docs/diagrams/)
- Domain Context: [CONTEXT.md](./CONTEXT.md)

## Target Stack
- Node.js + TypeScript (Hono / Vercel Serverless Functions, `maxDuration: 60s`)
- Upstash Redis (Free Tier, `ap-southeast-1`)
- Google Gemini API (Vision + Search Grounding)
- Deployed on **personal Vercel Hobby** (`waink-api.vercel.app`)
