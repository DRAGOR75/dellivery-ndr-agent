import { logger } from "./logger";
import type { DeliverySlot, Language } from "./types";

export interface LlmIntentRequest {
  language: Language;
  failureReason: string;
  validDates: string[];
  hasPendingAction: boolean;
  pendingActionSummary?: string;
  toneGuidelines?: string | null;
  allowPrepaidSwitch?: boolean;
  maskedHistory: Array<{ role: "customer" | "agent"; text: string }>;
  maskedCustomerMessage: string;
}

export interface LlmIntentResult {
  intent:
    | "reattempt"
    | "address_update"
    | "prepaid"
    | "refuse"
    | "not_ordered"
    | "confirm"
    | "reject_pending"
    | "off_topic"
    | "unclear";
  date?: string | null;
  slot?: DeliverySlot | null;
  pincode?: string | null;
  line1?: string | null;
  landmark?: string | null;
  reply?: string | null;
}

type Provider = "gemini" | "openai" | "anthropic" | "mock";

function resolveProvider(): Provider {
  const configured = (process.env.LLM_PROVIDER ?? "auto").toLowerCase();
  if (configured === "mock") return "mock";
  if (configured === "gemini" && process.env.GEMINI_API_KEY) return "gemini";
  if (configured === "openai" && process.env.OPENAI_API_KEY) return "openai";
  if (configured === "anthropic" && process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (configured === "auto") {
    if (process.env.GEMINI_API_KEY) return "gemini";
    if (process.env.OPENAI_API_KEY) return "openai";
    if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  }
  return "mock";
}

function buildSystemPrompt(req: LlmIntentRequest): string {
  const langLabel: Record<Language, string> = {
    en: "English",
    hinglish: "Hinglish (Hindi written in Roman/Latin letters)",
    hi: "Hindi in Devanagari script (हिंदी)",
    ta: "Tamil in Tamil script (தமிழ்)",
  };
  return [
    "You are the Dellivery NDR Recovery WhatsApp assistant.",
    `Respond strictly in ${langLabel[req.language]}. Mirror the customer's exact language and script.`,
    req.toneGuidelines ? `Brand tone guideline: ${req.toneGuidelines}` : null,
    req.allowPrepaidSwitch === false
      ? "Prepaid switching is DISABLED for this brand. Offer re-attempt, address correction, or RTO instead."
      : "Allowed actions: reattempt, address_update (needs 6-digit pincode), prepaid switch, or RTO.",
    "NEVER promise refunds, discounts, cashback, vouchers, or free delivery.",
    "Valid re-attempt dates (IST, no Sundays): " + req.validDates.join(", "),
    "Valid slots: morning, afternoon, evening.",
    "PII tokens like [NAME], [PHONE], [ADDRESS] are masked; never ask the user to repeat them verbatim if already given.",
    "Return strict JSON only matching:",
    `{"intent":"reattempt|address_update|prepaid|refuse|not_ordered|confirm|reject_pending|off_topic|unclear","date":"YYYY-MM-DD|null","slot":"morning|afternoon|evening|null","pincode":"6digits|null","line1":"street|null","landmark":"landmark|null","reply":"concise WhatsApp reply in target language/script"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function extractJsonObject(raw: string): LlmIntentResult | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as LlmIntentResult;
    if (!parsed || typeof parsed.intent !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function callGemini(system: string, user: string): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
}

async function callOpenAI(system: string, user: string): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.OPENAI_MODEL || "gpt-4o-mini";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? null;
}

async function callAnthropic(system: string, user: string): Promise<string | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const model = process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 350,
      temperature: 0.2,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    content?: Array<{ text?: string }>;
  };
  return data.content?.[0]?.text ?? null;
}

/**
 * Provider-agnostic LLM call using PII-masked inputs only.
 * Returns null when LLM_PROVIDER=mock or no API key is configured, letting the deterministic
 * multilingual orchestrator handle the turn cleanly.
 */
export async function analyzeWithLlm(req: LlmIntentRequest): Promise<LlmIntentResult | null> {
  const provider = resolveProvider();
  if (provider === "mock") return null;

  const system = buildSystemPrompt(req);
  const userPayload = JSON.stringify({
    failure_reason: req.failureReason,
    has_pending_action: req.hasPendingAction,
    pending_action: req.pendingActionSummary ?? null,
    history: req.maskedHistory.slice(-6),
    customer_message: req.maskedCustomerMessage,
  });

  try {
    let raw: string | null = null;
    if (provider === "gemini") raw = await callGemini(system, userPayload);
    else if (provider === "openai") raw = await callOpenAI(system, userPayload);
    else if (provider === "anthropic") raw = await callAnthropic(system, userPayload);

    if (!raw) return null;
    return extractJsonObject(raw);
  } catch (err) {
    logger.warn("llm_call_failed_fallback", {
      provider,
      error: err instanceof Error ? err.message : "unknown",
    });
    return null;
  }
}

export function getActiveLlmProvider(): Provider {
  return resolveProvider();
}
