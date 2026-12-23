export type Language = "en" | "hi" | "hinglish" | "ta";

export type FailureReason =
  | "unreachable"
  | "wrong_address"
  | "not_ordered"
  | "refused"
  | "cod_not_ready"
  | "future_delivery"
  | "other";

export type DeliverySlot = "morning" | "afternoon" | "evening";

export interface TmsCustomer {
  name?: string | null;
  phone?: string | null;
  preferred_language?: string | null;
}

export interface TmsAddress {
  line1?: string | null;
  landmark?: string | null;
  city?: string | null;
  pincode?: string | null;
}

export interface TmsItem {
  sku?: string;
  name?: string;
  qty?: number;
}

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand?: string | null;
  reason_code: string;
  courier_remark?: string | null;
  attempt_no?: number;
  attempted_at?: string | null;
  payment_mode?: string | null;
  cod_amount?: number | null;
  customer?: TmsCustomer | null;
  address?: TmsAddress | null;
  items?: TmsItem[];
}

export interface TmsNdrListResponse {
  data: TmsNdrEvent[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

export interface TmsShipmentTimelineItem {
  at: string;
  event: string;
  detail?: string | null;
}

export interface TmsShipment {
  awb: string;
  brand?: string | null;
  status: string;
  payment_mode?: string | null;
  cod_amount?: number | null;
  address?: TmsAddress | null;
  next_attempt?: {
    date?: string | null;
    slot?: string | null;
    note?: string | null;
  } | null;
  opted_out?: boolean;
  timeline?: TmsShipmentTimelineItem[];
}

export interface TmsPincodeResponse {
  pincode: string;
  valid: boolean;
  serviceable: boolean;
}

export interface PendingAction {
  type: "reattempt" | "address_update" | "prepaid" | "rto" | "opt_out";
  date?: string;
  slot?: DeliverySlot;
  note?: string;
  line1?: string;
  landmark?: string;
  city?: string;
  pincode?: string;
  pincodeServiceable?: boolean;
  reason?: string;
}

export function normalizeReasonCode(raw?: string | null): FailureReason {
  const s = (raw ?? "").trim().toLowerCase();
  if (
    s.includes("unreachable") ||
    s.includes("not_reachable") ||
    s.includes("no_answer") ||
    s.includes("switched_off")
  ) {
    return "unreachable";
  }
  if (
    s.includes("wrong_address") ||
    s.includes("address_issue") ||
    s.includes("incomplete_address") ||
    s.includes("address")
  ) {
    return "wrong_address";
  }
  if (s.includes("not_ordered") || s.includes("fake_order") || s.includes("did_not_order")) {
    return "not_ordered";
  }
  if (s.includes("refused") || s.includes("reject") || s.includes("cancel")) {
    return "refused";
  }
  if (s.includes("cod_not_ready") || s.includes("cash_not_ready") || s.includes("no_cash")) {
    return "cod_not_ready";
  }
  if (s.includes("future") || s.includes("reschedul")) {
    return "future_delivery";
  }
  return "other";
}

export function normalizeLanguage(raw?: string | null): Language {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "hi" || s === "hindi") return "hi";
  if (s === "ta" || s === "tamil") return "ta";
  if (s === "hinglish" || s === "hi-latn") return "hinglish";
  return "en";
}
