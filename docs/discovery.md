# Discovery Note — Dellivery NDR Recovery AI Agent

> **Evidence Note:** This note is grounded in the live Dellivery sandbox TMS dataset inspected on 2026-12-23 (2,000 NDR events across 10 D2C brands) and the project brief. Specific quotes/SLAs from the Pilot Pack client brief and kick-off call transcript should be reconciled here once those files are committed under `./data/`.

## 1. Problem & Business Impact
Every failed Cash-on-Delivery (COD) shipment that turns into a Return-to-Origin (RTO) costs **₹150–₹200** in reverse logistics, packaging, and lost margin. Across a single sandbox tenant's **2,000 open NDR events**, preventable RTO losses represent **₹3.0L–₹4.0L** per batch.

## 2. Users & Stakeholders
| Role | Primary Need |
| :--- | :--- |
| **COD Shoppers** (EN / Hinglish / हिंदी / தமிழ்) | Frictionless, native-script WhatsApp reply to reschedule, fix address, or pay prepaid — without repeated phone calls. |
| **Dellivery Ops Agents** | Single console to monitor recovery rates, inspect per-shipment audit timelines, and take over escalated/edge-case threads. |
| **D2C Brand Partners** (`Wakefit`, `Plum`, `boAt`, `Mamaearth`, `Snitch`, `Bewakoof`, `Sugar Cosmetics`, `The Souled Store`, `Lenskart Lite`, `Bombay Shaving Co`) | Higher re-attempt conversion, lower RTO %, strict brand safety (no unauthorized discounts/refunds). |

## 3. Today's Manual Calling Process (Baseline)
1. Delivery partner marks a shipment as NDR (`CUSTOMER_NOT_REACHABLE`, `ADDRESS_ISSUE`, `COD_NOT_READY`, `CUSTOMER_REFUSED`, `FUTURE_DELIVERY_REQUESTED`).
2. Ops teams manually export/call customers during business hours — high unanswered-call rate, language mismatch, and inconsistent notes back to the TMS.
3. Unresolved shipments age past the re-attempt window and automatically trigger RTO.

## 4. Success Metrics
- **RTO Rate Reduction:** Lower % of NDR shipments ending in `rto_confirmed` (each rescued order saves ₹150–₹200).
- **Re-attempt Success / Rescued %:** `(rescheduled + address_updated + converted_prepaid) / contacted`.
- **Avg Time to Resolve:** Elapsed minutes from first outreach (`firstContactedAt`) to TMS outcome (`resolvedAt`).
- **Safety & Compliance:** 0 unauthorized refund/discount promises; 0 PII leaks to LLM prompts/logs; 100% immediate `"STOP"` opt-out compliance.
- **Reliability:** 0 double-reschedules or duplicate writes under TMS 5xx / dropped-response chaos.

## 5. Scope vs. Non-Scope (5-Day FDE Prototype)
**In Scope**
- Robust TMS client (pagination, `<30 req/min` rate limit + `429 Retry-After`, backoff on `5xx`, idempotent write-backs with post-failure state verification).
- Multilingual WhatsApp-style recovery agent mirroring English, Hinglish, Hindi (Devanagari), and Tamil script.
- Tailored openings by failure reason, explicit confirmation gate before TMS writes, 6-digit pincode serviceability check, prepaid switch, 1-reminder cap, polite refusal/abuse closure.
- Ops Console (`/ops`) with live KPIs, filters, timeline side panel, and working Human Takeover toggle.
- Exact automated eval hooks (`/api/eval/conversations`, `/api/eval/conversations/[id]/messages`) behind `ENABLE_EVAL_HOOKS=true`.

**Out of Scope**
- Live WhatsApp Business API / Meta BSP webhook billing integration (simulated via WhatsApp-style web UI).
- Automated payment gateway checkout links (switches TMS payment mode to `prepaid` after confirmation).
- Refund/discount authorization workflows (explicitly blocked by safety guardrails).
- Multi-tenant RBAC/SSO login for Ops Console.

## 6. Key Risks & Mitigations
| Risk | Mitigation |
| :--- | :--- |
| **TMS Chaos (30 req/min, 5xx, dropped write responses)** | Sliding-window limiter (`28 req/min`), `Retry-After` honoring, deterministic `Idempotency-Key`, and mandatory `GET /v1/shipments/{awb}` state check before retrying uncertain writes. |
| **Invalid re-attempt dates** | Strict IST calendar enforcement: today through +3 days, excluding Sundays; agent explains and offers valid alternatives. |
| **Unserviceable corrected pincodes** | Live `GET /v1/pincodes/{pincode}` check logged to timeline before confirmation; prompts for alternate pincode or RTO if unserviceable. |
| **PII leakage to LLM or logs** | `maskPII()` runs on every message and structured log payload before LLM invocation or persistence in `TimelineEvent`. |
| **Schema mismatch (`reason_code` casing)** | Normalized parser handles both `/v1/ndr` uppercase enums (`CUSTOMER_NOT_REACHABLE`) and `/v1/sandbox/ndr` lowercase values (`unreachable`). |
| **Abusive users / opt-out compliance** | Immediate `"STOP"` opt-out triggers TMS `/opt-out` and halts replies; abusive messages close politely on turn 1. |
| **Prompt-injected refund/discount promises** | Deterministic post-generation `enforceNoPromisePolicy()` filter replaces any violating output before sending. |
