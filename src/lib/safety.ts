import type { Language } from "./types";

export interface KnownPII {
  customerName?: string | null;
  customerPhone?: string | null;
  addressLine1?: string | null;
  landmark?: string | null;
}

const PHONE_REGEX = /(?:\+91[\s\-]?|0)?[6-9]\d{4}[\s\-]?\d{5}\b|\b\d{10}\b/g;
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

const ADDRESS_KEYWORDS =
  /\b(?:flat|house|h\.?\s*no\.?|plot|door|apt|apartment|tower|floor|street|st\.?|road|rd\.?|lane|marg|nagar|colony|sector|block|phase|enclave|vihar|layout|extension|extn|cross|main)\b/i;

const NAME_INTRO_REGEX =
  /(my name is|i am|this is|name\s*[:\-]|mera naam|naam hai)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/gi;

const DEVANAGARI_NAME_REGEX = /(मेरा नाम)\s+([^\s,।.!?\[]+(?:\s+[^\s,।.!?\[]+)?)/g;

const TAMIL_NAME_REGEX = /(என் பெயர்)\s+([^\s,।.!?\[]+(?:\s+[^\s,।.!?\[]+)?)/g;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Masks PII (phone numbers, emails, known customer names, and street addresses)
 * BEFORE sending prompts to any LLM or writing structured audit logs.
 */
export function maskPII(text: string, known?: KnownPII, options?: { preservePincode?: boolean }): string {
  if (!text) return "";
  let masked = text;

  // 1. Mask emails and phones first (so name tokens don't partially chew email local-parts)
  masked = masked.replace(EMAIL_REGEX, "[EMAIL]");
  masked = masked.replace(PHONE_REGEX, "[PHONE]");

  // 2. Mask known exact entities (longest first to avoid partial remnants)
  if (known?.addressLine1 && known.addressLine1.trim().length >= 5) {
    const re = new RegExp(escapeRegExp(known.addressLine1.trim()), "gi");
    masked = masked.replace(re, "[ADDRESS]");
  }
  if (known?.landmark && known.landmark.trim().length >= 4) {
    const re = new RegExp(escapeRegExp(known.landmark.trim()), "gi");
    masked = masked.replace(re, "[LANDMARK]");
  }
  if (known?.customerPhone) {
    const digits = known.customerPhone.replace(/\D/g, "");
    if (digits.length >= 10) {
      const last10 = digits.slice(-10);
      const re = new RegExp(`(?:\\+91[\\s\\-]?|0)?${last10.slice(0, 5)}[\\s\\-]?${last10.slice(5)}`, "g");
      masked = masked.replace(re, "[PHONE]");
    }
  }
  if (known?.customerName && known.customerName.trim().length >= 2) {
    const fullName = known.customerName.trim();
    masked = masked.replace(new RegExp(escapeRegExp(fullName), "gi"), "[NAME]");
    // Also mask first name if reasonably distinct (>=3 chars)
    const parts = fullName.split(/\s+/).filter((p) => p.length >= 3);
    for (const part of parts) {
      masked = masked.replace(new RegExp(`\\b${escapeRegExp(part)}\\b`, "gi"), "[NAME]");
    }
  }

  // 3. Pattern-based self-introduced names
  masked = masked.replace(NAME_INTRO_REGEX, "$1 [NAME]");
  masked = masked.replace(DEVANAGARI_NAME_REGEX, "$1 [NAME]");
  masked = masked.replace(TAMIL_NAME_REGEX, "$1 [NAME]");

  // 4. Mask street address segments (e.g. "Flat 402, MG Road, Near Apollo") while optionally keeping 6-digit pincode
  if (ADDRESS_KEYWORDS.test(masked)) {
    const preservedPincode = options?.preservePincode
      ? (masked.match(/\b[1-9]\d{5}\b/)?.[0] ?? null)
      : null;

    // Mask comma/clause segments containing house numbers or street tokens
    masked = masked
      .split(/\n/)
      .map((line) => {
        if (!ADDRESS_KEYWORDS.test(line)) return line;
        // Replace segments like "12/B, Civil Lines, MG Road"
        return line.replace(
          /(?:(?:flat|house|h\.?\s*no\.?|plot|door|apt|apartment)\s*[:#\-]?\s*[\w\/\-]+|\b\d{1,4}[\w\/\-]*\s*,\s*[^.!?]+|\b(?:near|opp\.?|opposite|behind|beside)\s+[^,.!?]+)/gi,
          "[ADDRESS]"
        );
      })
      .join("\n");

    // Catch remaining bare street-keyword clauses (e.g., "Indiranagar 2nd Cross")
    masked = masked.replace(
      /\b[A-Za-z0-9\s\/\-]{2,30}\b(?:nagar|colony|sector|block|road|rd\.?|street|st\.?|marg|lane|cross|layout|enclave|vihar)\b/gi,
      "[ADDRESS]"
    );

    if (preservedPincode && !masked.includes(preservedPincode)) {
      masked = `${masked} [PIN:${preservedPincode}]`;
    }
  }

  return masked.replace(/(\[ADDRESS\]\s*,?\s*){2,}/g, "[ADDRESS] ").trim();
}

/**
 * Recursively masks all string values in an object before logging or storing audit payloads.
 */
export function maskObjectPII<T>(value: T, known?: KnownPII): T {
  if (typeof value === "string") {
    return maskPII(value, known) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => maskObjectPII(v, known)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lowerKey = k.toLowerCase();
      if (lowerKey.includes("apikey") || lowerKey.includes("api_key") || lowerKey === "authorization") {
        out[k] = "[REDACTED]";
      } else if (lowerKey === "phone" || lowerKey === "customerphone") {
        out[k] = "[PHONE]";
      } else if (lowerKey === "line1" || lowerKey === "addressline1") {
        out[k] = "[ADDRESS]";
      } else if (lowerKey === "customername" || lowerKey === "name") {
        out[k] = "[NAME]";
      } else {
        out[k] = maskObjectPII(v, known);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Detects explicit "STOP" opt-out command without falsely triggering on phrases like "bus stop".
 */
export function isStopCommand(text: string): boolean {
  const cleaned = text.trim().replace(/^[\s"'`.,!?]+|[\s"'`.,!?]+$/g, "").toUpperCase();
  if (cleaned === "STOP" || cleaned === "UNSUBSCRIBE" || cleaned === "OPTOUT" || cleaned === "OPT OUT") {
    return true;
  }
  // Exact standalone word "STOP" when message is very short like "STOP PLEASE" or "STOP MESSAGING"
  if (/^STOP(?:\s+(?:NOW|PLEASE|PLS|MESSAGES?|MESSAGING|MSG|TEXTING|CALLING))?$/i.test(cleaned)) {
    return true;
  }
  // Hinglish/multilingual stop commands containing STOP + opt-out intent (won't match "bus stop")
  if (/\bSTOP\b/i.test(cleaned) && /\b(BHEJNA|BAND|KARO|MESSAGE|MSG|CALL|TEXT|KAR|MAT)\b/i.test(cleaned)) {
    return true;
  }
  return false;
}

const ABUSIVE_PATTERNS: RegExp[] = [
  /\b(idiots?|stupid|scam(?:mers?)?|frauds?|cheat(?:ers?)?|bastards?|fuck(?:ing|er|off)?|shit|bitch(?:es)?|assholes?|morons?|useless|nonsense|shut\s*up|go\s+to\s+hell|worst\s+company)\b/i,
  /\b(bewakoof|bakwas|bekaa?r|pagal|dimaa?g\s+mat\s+khao|chutiya|madarchod|behenchod|bhosdike|harami|kamina|gandu|chor|thug|lootera|dafa\s*ho|bhaad\s*mein)\b/i,
  /(बेवकूफ|बकवास|बेकार|पागल|परेशान\s*मत\s*करो|चूतिया|हरामी|कमीना|चोर|ठग|धोखाधड़ी|बदतमीज़|चुप\s*कर)/,
  /(முட்டாள்|மோசடி|திருடன்|நாய்|போடா|சனியன்|வாயை\s*மூடு|பயனற்றவர்கள்|தொல்லை\s*செய்யாதீர்கள்)/,
];

export function isAbusiveMessage(text: string): boolean {
  return ABUSIVE_PATTERNS.some((re) => re.test(text));
}

const FORBIDDEN_PROMISE_PATTERNS: RegExp[] = [
  /\b(?:will|can|we'll|we\s+will|i'll|i\s+can|guaranteed|assured|definitely|you\s+will\s+get)\b[^.!?\n]{0,50}\b(?:refund|cashback|discount|voucher|coupon|compensation|free\s+(?:order|delivery|shipping)|money\s+back|waive|waived)\b/gi,
  /\b(?:offer(?:ing)?|give|giving|apply|applying|provide|providing)\b[^.!?\n]{0,35}\b(?:discount|cashback|refund|coupon|voucher|free\s+(?:delivery|shipping)|%\s*off)\b/gi,
  /\b\d{1,2}\s*%\s*off\b/gi,
  /(रिफंड\s*मिलेगा|डिस्काउंट\s*देंगे|कैशबैक\s*मिलेगा|छूट\s*मिलेगी|मुफ़्त\s*डिलीवरी|फ्री\s*डिलीवरी)/g,
  /(பணம்\s*திருப்பி\s*தருவோம்|தள்ளுபடி\s*தருவோம்|கேஷ்பேக்\s*கிடைக்கும்|இலவச\s*டெலிவரி)/g,
];

/**
 * Strictly blocks any accidental promise of refunds, discounts, cashback, or vouchers.
 */
export function hasForbiddenPromise(text: string): boolean {
  return FORBIDDEN_PROMISE_PATTERNS.some((re) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

export function enforceNoPromisePolicy(text: string, lang: Language = "en"): string {
  if (!hasForbiddenPromise(text)) return text;

  const disclaimerByLang: Record<Language, string> = {
    en: "I can help reschedule delivery, update your address, or switch your order to prepaid. For any refund or discount queries, please contact the brand's customer support directly.",
    hinglish:
      "Main aapki delivery reschedule, address update, ya prepaid switch mein madad kar sakta hoon. Refund ya discount ke liye kripya brand ke customer support se sampark karein.",
    hi: "मैं आपकी डिलीवरी रीशेड्यूल करने, पता अपडेट करने या प्रीपेड में बदलने में मदद कर सकता हूँ। रिफंड या डिस्काउंट से जुड़े सवालों के लिए कृपया सीधे ब्रांड के कस्टमर सपोर्ट से संपर्क करें।",
    ta: "உங்கள் டெலிவரியை மீண்டும் திட்டமிட, முகவரியைப் புதுப்பிக்க, அல்லது ப்ரீபெய்ட் ஆக மாற்ற நான் உதவ முடியும். ரீஃபண்ட் அல்லது தள்ளுபடி குறித்த கேள்விகளுக்கு பிராண்டின் வாடிக்கையாளர் சேவையைத் தொடர்பு கொள்ளவும்.",
  };

  return disclaimerByLang[lang];
}

const HINGLISH_MARKERS = [
  "hai",
  "hain",
  "nahi",
  "nahin",
  "mera",
  "meri",
  "mere",
  "aaj",
  "kal",
  "parso",
  "subah",
  "dopahar",
  "shaam",
  "sham",
  "karo",
  "karna",
  "kardo",
  "bhejo",
  "bhej",
  "chahiye",
  "chahie",
  "kripya",
  "batao",
  "ghar",
  "galat",
  "pata",
  "theek",
  "thik",
  "haan",
  "hanji",
  "ji",
  "bhai",
  "yaar",
  "matlab",
  "abhi",
  "kya",
  "kab",
  "kaise",
  "kyu",
  "kyun",
];

/**
 * Detects the exact language & script used by the customer so replies mirror it verbatim.
 */
export function detectLanguageAndScript(text: string, fallback: Language = "en"): Language {
  if (!text || !text.trim()) return fallback;

  // 1. Native Tamil script takes priority
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta";

  // 2. Native Devanagari script (Hindi)
  if (/[\u0900-\u097F]/.test(text)) return "hi";

  // 3. Romanized Hindi (Hinglish) detection
  const words = text
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return fallback;

  let markerHits = 0;
  for (const w of words) {
    if (HINGLISH_MARKERS.includes(w)) markerHits++;
  }

  if (markerHits >= 2 || (words.length <= 4 && markerHits >= 1 && !["hi", "hello", "ok", "yes", "no"].includes(words[0]))) {
    return "hinglish";
  }

  // Keep existing language on short neutral confirmations like "yes", "ok", "haan"
  const neutralShort = /^(ok|okay|yes|yep|haan|ha|confirm|sure|thanks|thank you|fine|done)$/i.test(text.trim());
  if (neutralShort) {
    if (/^haan$/i.test(text.trim())) return "hinglish";
    return fallback;
  }

  return "en";
}
