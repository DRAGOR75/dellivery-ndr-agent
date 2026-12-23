# Dellivery NDR Recovery AI Agent

A 5-day Forward Deployed Engineering (FDE) prototype that prevents failed Cash-on-Delivery (COD) shipments from becoming ₹150–₹200 RTO losses.

## Features
- **M1 — Discovery Note:** [`docs/discovery.md`](docs/discovery.md)
- **M2 — Robust TMS Client (`src/lib/tms-client.ts`):** Sliding-window rate limiter (`<30 req/min`), `429 Retry-After`, pagination until `next_page: null`, exponential backoff on `5xx`/timeouts, deterministic `Idempotency-Key`, and **dropped-response verification** via `GET /v1/shipments/{awb}` before retrying writes.
- **M3 — Multilingual AI Agent (`src/lib/agent.ts`):** Tailored opening messages by failure reason, exact language/script mirroring (**English, Hinglish, Hindi Devanagari, Tamil script**), explicit confirmation gate before TMS write-backs, 6-digit **pincode serviceability check**, prepaid switch, IST date validation (today to +3 days, no Sundays), **1-reminder cap**, and polite closure on refusal/abuse.
- **M4 — Write-back & Timeline:** Idempotent writes to `/reattempt`, `/address`, `/payment-mode`, `/rto`, `/opt-out` with full per-shipment timeline (`ndr_received`, `message_sent`, `customer_replied`, `reminder_sent`, `pincode_checked`, `tms_updated`, `human_takeover`, `opted_out`).
- **M5 — Ops Console (`/ops`) & WhatsApp Chat (`/chat/[id]`):** Atlassian-inspired light-mode ops dashboard with live KPIs, filters, timeline side panel, working **Human Takeover** toggle, and manual ops composer.
- **M6 — Safety & Privacy (`src/lib/safety.ts`):** PII masking (phones, emails, names, street addresses) before LLM prompts and logs, strict no-refund/no-discount guardrail, and immediate `"STOP"` opt-out.

## Quick Start
```bash
cp .env.example .env
npm install
npx prisma generate
npx prisma db push
npm run db:seed
npm test
npm run dev
```

Open:
- Ops Console: `http://localhost:3000/ops`
- Health Check: `http://localhost:3000/api/health`

## Automated Eval API Hooks
Set `ENABLE_EVAL_HOOKS=true` in environment variables:
- `POST /api/eval/conversations` — `{ "awb": string, "tms_api_key": string }` → `{ "conversation_id": string, "messages": [{ "text": string }] }`
- `POST /api/eval/conversations/[id]/messages` — `{ "text": string }` → `{ "messages": [{ "text": string }] }`

Eval TMS keys are encrypted server-side (AES-256-GCM using `APP_SECRET`) solely for synchronous multi-turn write-backs and are never returned or logged.

## LLM Provider Configuration
Provider-agnostic via `LLM_PROVIDER`:
- `auto` (default): uses Gemini → OpenAI → Anthropic → deterministic mock fallback
- `gemini`, `openai`, `anthropic`, or `mock` (offline deterministic multilingual mode)

## Deployment (Vercel)
- Build command runs `prisma generate && next build`.
- `vercel.json` schedules `/api/cron/reminders` hourly for the single-reminder workflow (protect with `CRON_SECRET`).
