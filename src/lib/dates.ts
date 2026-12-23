import type { DeliverySlot } from "./types";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Formats a Date as YYYY-MM-DD in IST (UTC+5:30).
 */
export function toIstDateString(date: Date = new Date()): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const day = String(ist.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Returns day of week in IST (0 = Sunday, 1 = Monday, ..., 6 = Saturday).
 */
export function getIstDayOfWeek(date: Date = new Date()): number {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return ist.getUTCDay();
}

export function isIstSunday(dateStr: string): boolean {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return false;
  // Build UTC midnight for the IST calendar date to get weekday deterministically
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCDay() === 0;
}

/**
 * Returns valid re-attempt dates per TMS rule: today through +3 days (IST), excluding Sundays.
 */
export function getValidReattemptDates(now: Date = new Date()): string[] {
  const valid: string[] = [];
  for (let offset = 0; offset <= 3; offset++) {
    const candidate = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const str = toIstDateString(candidate);
    if (!isIstSunday(str)) {
      valid.push(str);
    }
  }
  return valid;
}

export function isValidReattemptDate(dateStr: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  return getValidReattemptDates(now).includes(dateStr);
}

const WEEKDAY_NAMES = [
  { idx: 0, tokens: ["sunday", "sun", "ravivar", "रविवार", "ஞாயிறு"] },
  { idx: 1, tokens: ["monday", "mon", "somvar", "सोमवार", "திங்கள்"] },
  { idx: 2, tokens: ["tuesday", "tue", "mangalvar", "मंगलवार", "செவ்வாய்"] },
  { idx: 3, tokens: ["wednesday", "wed", "budhvar", "बुधवार", "புதன்"] },
  { idx: 4, tokens: ["thursday", "thu", "guruvar", "गुरुवार", "வியாழன்"] },
  { idx: 5, tokens: ["friday", "fri", "shukravar", "शुक्रवार", "வெள்ளி"] },
  { idx: 6, tokens: ["saturday", "sat", "shanivar", "शनिवार", "சனி"] },
];

export function extractRequestedDate(text: string, now: Date = new Date()): {
  date: string | null;
  invalidReason?: "sunday" | "out_of_range";
} {
  const lower = text.toLowerCase();

  // Explicit ISO date YYYY-MM-DD
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    const dateStr = isoMatch[1];
    if (isIstSunday(dateStr)) return { date: null, invalidReason: "sunday" };
    if (!isValidReattemptDate(dateStr, now)) return { date: null, invalidReason: "out_of_range" };
    return { date: dateStr };
  }

  // Day after tomorrow
  if (
    lower.includes("day after") ||
    lower.includes("parso") ||
    lower.includes("parson") ||
    text.includes("परसों") ||
    text.includes("நாளை மறுநாள்")
  ) {
    const d = toIstDateString(new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000));
    if (isIstSunday(d)) return { date: null, invalidReason: "sunday" };
    return { date: d };
  }

  // Tomorrow
  if (
    /\btomorrow\b|\btmrw\b|\btom\b|\bkal\b/.test(lower) ||
    text.includes("कल") ||
    text.includes("நாளை")
  ) {
    const d = toIstDateString(new Date(now.getTime() + 1 * 24 * 60 * 60 * 1000));
    if (isIstSunday(d)) return { date: null, invalidReason: "sunday" };
    return { date: d };
  }

  // Today
  if (
    /\btoday\b|\baaj\b/.test(lower) ||
    text.includes("आज") ||
    text.includes("இன்று")
  ) {
    const d = toIstDateString(now);
    if (isIstSunday(d)) return { date: null, invalidReason: "sunday" };
    return { date: d };
  }

  // Weekday mention
  for (const wd of WEEKDAY_NAMES) {
    if (wd.tokens.some((tok) => lower.includes(tok))) {
      if (wd.idx === 0) return { date: null, invalidReason: "sunday" };
      for (let offset = 0; offset <= 3; offset++) {
        const candidate = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
        if (getIstDayOfWeek(candidate) === wd.idx) {
          return { date: toIstDateString(candidate) };
        }
      }
      return { date: null, invalidReason: "out_of_range" };
    }
  }

  return { date: null };
}

export function extractRequestedSlot(text: string): DeliverySlot | null {
  const lower = text.toLowerCase();
  if (
    /\bmorning\b|\bsubah\b|\bam\b/.test(lower) ||
    text.includes("सुबह") ||
    text.includes("காலை")
  ) {
    return "morning";
  }
  if (
    /\bafternoon\b|\bdopahar\b|\bnoon\b/.test(lower) ||
    text.includes("दोपहर") ||
    text.includes("மதியம்")
  ) {
    return "afternoon";
  }
  if (
    /\bevening\b|\bshaam\b|\bsham\b|\bpm\b|\bnight\b/.test(lower) ||
    text.includes("शाम") ||
    text.includes("மாலை")
  ) {
    return "evening";
  }
  return null;
}

export function formatReadableDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
