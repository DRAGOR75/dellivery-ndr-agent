# Discovery Note — Dellivery NDR Recovery AI Agent

> **Evidence Note:** Grounded in the Dellivery Pilot Pack v1.1 under [`data/pilot-pack/`](../data/pilot-pack/):
> - [`client_brief.md`](../data/pilot-pack/client_brief.md) — Ritu Malhotra (Head of Last-Mile Operations, Dellivery)
> - [`kickoff_transcript.md`](../data/pilot-pack/kickoff_transcript.md) — Kick-off call with Ritu (Ops head), Karan (TMS engineer), and Fatima (NDR desk lead)
> - [`ndr_events.jsonl`](../data/pilot-pack/ndr_events.jsonl) — 2,000 NDR events across 10 D2C brands (`613` with `preferred_language: null`)
> - [`sample_conversations.jsonl`](../data/pilot-pack/sample_conversations.jsonl) — 300 labeled multilingual conversations with gold outcomes

## 1. Problem & Business Impact
- About **18%** of Cash-on-Delivery (COD) shipments fail on the first attempt (NDR).
- Each Return-to-Origin (RTO) costs the brand **₹150–₹200** in two-way freight, and brands are churning over RTO rates.
- Across a single 2,000-event sandbox batch, preventable RTO losses represent **₹3.0L–₹4.0L**.
- Ritu's pilot economics constraint: **cost per rescued shipment must stay ≤ ₹10** (*"If it's more than ten rupees I need a story for finance."*).

## 2. Users & Stakeholders
| Role | Primary Need |
| :--- | :--- |
| **COD Shoppers** (`en` / `hinglish` / `hi` / `ta`) | Fast, native-script chat reply to pick a slot, fix address, or pay online — without repeated calls. Half of north-India shoppers reply in Romanized **Hinglish**, Tamil Nadu mostly in **Tamil script**, and older UP/Bihar shoppers in **Devanagari Hindi**. |
| **Gurugram NDR Desk (40 agents, led by Fatima)** | Single screen to see every conversation, handle escalated/abusive/no-reply threads, and jump in anytime with Human Takeover. |
| **Last-Mile Ops Leadership (Ritu Malhotra)** | Rescue rate, RTO rate, median time to resolve, and cost per rescued shipment visible in one console. |
| **TMS Engineering (Karan)** | Safe integration that polls paginated `/v1/ndr` (50/page; webhooks can drop events), respects `30 req/min`, sends `Idempotency-Key` on writes, checks pincodes before address updates, and honors `/opt-out` on `STOP`. |
| **D2C Brand Partners** (`Wakefit`, `Plum`, `boAt`, `Mamaearth`, `Snitch`, `Bewakoof`, `Sugar Cosmetics`, `The Souled Store`, `Lenskart Lite`, `Bombay Shaving Co`) | Lower RTO % and strict brand safety — **zero unauthorized promises** of refunds, discounts, or free delivery (*"Last year someone on the desk offered 10% off to save an RTO and the brand billed us."*). |

## 3. Today's Manual Calling Process (Baseline)
1. Courier marks shipment failed (`CUSTOMER_NOT_REACHABLE`: 757, `ADDRESS_ISSUE`: 462, `FUTURE_DELIVERY_REQUESTED`: 270, `CUSTOMER_REFUSED`: 266, `COD_NOT_READY`: 245 in the 2,000-event pack).
2. A **40-person NDR desk in Gurugram** calls customers from a spreadsheet.
3. They reach only **~35%** of customers — usually **after** the courier has already marked the shipment for return.

## 4. 4-Week Pilot Success Metrics & Targets
| Metric | Baseline | 4-Week Target | Implementation |
| :--- | :--- | :--- | :--- |
| **Outreach SLA** | Manual spreadsheet calls | **< 30 minutes** from failed attempt | `startConversationFromNdr()` + `/api/tms/sync` |
| **RTO Rate (pilot brands)** | **31%** | **< 24%** | Tracked in `/api/metrics` (`rtoRatePct`) & `/ops` |
| **Re-attempt Success / Rescued %** | ~35% desk reach | **> 70%** | Tracked in `/api/metrics` (`rescuedPct`) & `/ops` |
| **Median Time to Resolve** | Hours / after RTO | **< 2 hours (120 min)** | Tracked in `/api/metrics` (`medianTimeToResolveMinutes`) |
| **Unit Economics** | Manual 40-person desk | **≤ ₹10 / rescued shipment** | Modeled estimate in `/api/metrics` (`estCostPerRescuedInr`) |
| **Safety & Legal** | Ad-hoc calls | **0** phone/address leaks to third-party AI logs; **0** refund/discount/free-delivery promises; **100%** `STOP` opt-out compliance | `maskPII()`, `enforceNoPromisePolicy()`, immediate `/opt-out` |
| **Reliability** | Double-booked couriers | **0** double-reschedules on TMS 5xx/dropped responses | Deterministic `Idempotency-Key` + `GET /v1/shipments/{awb}` check before retry |

## 5. Key Operational Rules (From Brief & Kick-off)
- **Re-attempt window:** Today to **+3 days (IST)**, **no Sundays**; slots: `morning`, `afternoon`, `evening`.
- **Address fixes:** Require house/flat details, landmark, and **6-digit serviceable pincode**; call `GET /v1/pincodes/{pincode}` before writing address (reject 5-digit typos and preserve partial address across turns).
- **COD not ready:** Switch shipment to `prepaid` (TMS sends payment link). Never offer discounts.
- **"Never ordered this":** Clarify once; if customer insists, confirm RTO — do not argue.
- **No reply:** Send **at most 1 reminder**, then hand off to ops (`humanTakeover: true`).
- **Abusive customers:** End politely with no argument and no TMS write-back.
- **STOP:** Call TMS `/opt-out` immediately and send nothing further.
- **Polling + webhooks:** Poll paginated `/v1/ndr` (50/page) because webhooks occasionally drop events.

## 6. Automated Eval Benchmark
- [`scripts/eval-sample-conversations.ts`](../scripts/eval-sample-conversations.ts) replays all **300 labeled conversations** from `data/pilot-pack/sample_conversations.jsonl` offline against `startConversationFromNdr()`, `processCustomerMessage()`, and `sendSingleReminder()`.
- Run anytime with:
  ```bash
  npx tsx scripts/eval-sample-conversations.ts
  ```

## 7. Out of Scope (5-Day Prototype)
- Live Meta WhatsApp Business API / BSP billing integration (simulated via `/chat/[conversationId]`).
- Payment gateway link generation inside chat (TMS sends the link after `/payment-mode` write-back).
- Refund, discount, or free-delivery authorization workflows (explicitly blocked by safety guardrails).
- Multi-tenant RBAC/SSO login for `/ops`.
