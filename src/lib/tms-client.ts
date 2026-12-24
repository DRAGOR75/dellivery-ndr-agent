import crypto from "crypto";
import { logger } from "./logger";
import type {
  DeliverySlot,
  TmsNdrEvent,
  TmsNdrListResponse,
  TmsPincodeResponse,
  TmsShipment,
} from "./types";

export interface TmsClientOptions {
  baseUrl?: string;
  apiKey: string;
  maxRequestsPerMinute?: number;
  maxRetries?: number;
  requestTimeoutMs?: number;
  baseBackoffMs?: number;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => number;
}

export interface WriteResult<T = unknown> {
  status: "applied" | "already_applied";
  idempotencyKey: string;
  data?: T;
  attempts: number;
}

export class TmsApiError extends Error {
  status?: number;
  retryable: boolean;

  constructor(message: string, status?: number, retryable = false) {
    super(message);
    this.name = "TmsApiError";
    this.status = status;
    this.retryable = retryable;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Deterministic idempotency key per shipment + action + canonical payload.
 */
export function buildIdempotencyKey(awb: string, action: string, payload: Record<string, unknown>): string {
  const sortedKeys = Object.keys(payload).sort();
  const canonical: Record<string, unknown> = {};
  for (const k of sortedKeys) canonical[k] = payload[k];
  const hash = crypto
    .createHash("sha256")
    .update(`${awb}:${action}:${JSON.stringify(canonical)}`)
    .digest("hex")
    .slice(0, 16);
  return `${awb}:${action}:${hash}`;
}

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

/**
 * Sliding-window rate limiter enforcing <30 requests/minute per API key.
 */
export class SlidingWindowRateLimiter {
  private timestamps: number[] = [];
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly nowFn: () => number;

  constructor(
    maxRequests = 28,
    windowMs = 60_000,
    sleepFn: (ms: number) => Promise<void> = defaultSleep,
    nowFn: () => number = () => Date.now()
  ) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.sleepFn = sleepFn;
    this.nowFn = nowFn;
  }

  async acquire(): Promise<void> {
    while (true) {
      const now = this.nowFn();
      this.timestamps = this.timestamps.filter((t) => now - t < this.windowMs);
      if (this.timestamps.length < this.maxRequests) {
        this.timestamps.push(now);
        return;
      }
      const oldest = this.timestamps[0];
      const waitMs = Math.max(50, this.windowMs - (now - oldest) + 25);
      await this.sleepFn(waitMs);
    }
  }
}

export class TmsClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly maxRetries: number;
  private readonly requestTimeoutMs: number;
  private readonly baseBackoffMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly rateLimiter: SlidingWindowRateLimiter;

  constructor(options: TmsClientOptions) {
    this.baseUrl = (options.baseUrl ?? process.env.TMS_BASE_URL ?? "https://d2fx6o52qv8n2b.cloudfront.net").replace(
      /\/+$/,
      ""
    );
    this.apiKey = options.apiKey;
    this.maxRetries = options.maxRetries ?? 4;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 8_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 250;
    this.fetchFn = options.fetchImpl ?? fetch;
    this.sleepFn = options.sleepImpl ?? defaultSleep;
    this.rateLimiter = new SlidingWindowRateLimiter(
      options.maxRequestsPerMinute ?? 28,
      60_000,
      this.sleepFn,
      options.nowImpl ?? (() => Date.now())
    );
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    options: { allowRetry?: boolean; idempotencyKey?: string } = {}
  ): Promise<{ data: T; attempts: number }> {
    const allowRetry = options.allowRetry ?? true;
    const url = `${this.baseUrl}${path}`;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= (allowRetry ? this.maxRetries + 1 : 1); attempt++) {
      await this.rateLimiter.acquire();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          ...((init.headers as Record<string, string> | undefined) ?? {}),
        };
        if (options.idempotencyKey) {
          headers["Idempotency-Key"] = options.idempotencyKey;
        }

        const res = await this.fetchFn(url, {
          ...init,
          headers,
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (res.ok) {
          const data = (await res.json()) as T;
          return { data, attempts: attempt };
        }

        // Respect 429 + Retry-After
        if (res.status === 429 && allowRetry && attempt <= this.maxRetries) {
          const retryAfter = parseRetryAfterMs(res.headers.get("retry-after"));
          const delay = retryAfter ?? this.computeBackoffMs(attempt);
          logger.warn("tms_rate_limited", { path, status: 429, attempt, delayMs: delay });
          await this.sleepFn(delay);
          continue;
        }

        // Retry 5xx errors with exponential backoff
        if (res.status >= 500 && res.status <= 599) {
          const err = new TmsApiError(`TMS ${res.status} on ${path}`, res.status, true);
          lastError = err;
          if (allowRetry && attempt <= this.maxRetries) {
            const delay = this.computeBackoffMs(attempt);
            logger.warn("tms_5xx_retry", { path, status: res.status, attempt, delayMs: delay });
            await this.sleepFn(delay);
            continue;
          }
          throw err;
        }

        // 4xx (except 429) — do not retry
        const bodyText = await res.text().catch(() => "");
        throw new TmsApiError(
          `TMS ${res.status} on ${path}${bodyText ? `: ${bodyText.slice(0, 160)}` : ""}`,
          res.status,
          false
        );
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof TmsApiError && !err.retryable) {
          throw err;
        }
        const isAbort = err instanceof Error && err.name === "AbortError";
        const message = isAbort ? `TMS timeout on ${path}` : err instanceof Error ? err.message : "Network error";
        lastError = new TmsApiError(message, err instanceof TmsApiError ? err.status : undefined, true);
        if (allowRetry && attempt <= this.maxRetries) {
          const delay = this.computeBackoffMs(attempt);
          logger.warn("tms_transient_retry", { path, attempt, delayMs: delay, timeout: isAbort });
          await this.sleepFn(delay);
          continue;
        }
      }
    }

    throw lastError ?? new TmsApiError(`TMS request failed on ${path}`, undefined, true);
  }

  private computeBackoffMs(attempt: number): number {
    const exp = this.baseBackoffMs * Math.pow(2, attempt - 1);
    const jitter = Math.floor(Math.random() * Math.max(10, Math.floor(this.baseBackoffMs * 0.25)));
    return Math.min(10_000, exp + jitter);
  }

  async listNdrPage(params?: {
    status?: "open" | "closed";
    page?: number;
    perPage?: number;
    awb?: string;
  }): Promise<TmsNdrListResponse> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.awb) qs.set("awb", params.awb);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.perPage) qs.set("per_page", String(params.perPage));
    const query = qs.toString() ? `?${qs.toString()}` : "";
    const { data } = await this.requestJson<TmsNdrListResponse>(`/v1/ndr${query}`);
    return data;
  }

  async listAllNdrs(params?: { status?: "open" | "closed"; perPage?: number; maxPages?: number }): Promise<TmsNdrEvent[]> {
    const all: TmsNdrEvent[] = [];
    const perPage = params?.perPage ?? 50;
    const maxPages = params?.maxPages ?? 100;
    let page = 1;
    const seenPages = new Set<number>();

    while (page <= maxPages) {
      if (seenPages.has(page)) break;
      seenPages.add(page);
      const res = await this.listNdrPage({ status: params?.status, page, perPage });
      all.push(...(res.data ?? []));
      if (res.next_page === null || res.next_page === undefined) {
        break;
      }
      if (res.next_page === page) {
        break;
      }
      page = res.next_page;
    }

    return all;
  }

  async getNdrByAwb(awb: string): Promise<TmsNdrEvent | null> {
    const res = await this.listNdrPage({ awb });
    const match = (res.data ?? []).find((item) => item.awb === awb) ?? res.data?.[0];
    return match ?? null;
  }

  async getShipment(awb: string): Promise<TmsShipment> {
    const { data } = await this.requestJson<TmsShipment>(`/v1/shipments/${encodeURIComponent(awb)}`);
    return data;
  }

  async checkPincode(pincode: string): Promise<TmsPincodeResponse> {
    if (!/^\d{6}$/.test(pincode)) {
      return { pincode, valid: false, serviceable: false };
    }
    const { data } = await this.requestJson<TmsPincodeResponse>(`/v1/pincodes/${encodeURIComponent(pincode)}`);
    return data;
  }

  async registerWebhook(url: string): Promise<unknown> {
    const { data } = await this.requestJson("/v1/webhooks", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
    return data;
  }

  async createSandboxNdr(payload: {
    reason_code: string;
    language?: string;
    customer_name?: string;
  }): Promise<TmsNdrEvent> {
    const { data } = await this.requestJson<TmsNdrEvent>("/v1/sandbox/ndr", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return data;
  }

  /**
   * Executes an idempotent write-back:
   * 1. Sends a deterministic Idempotency-Key header.
   * 2. On transient failure / dropped response / timeout, verifies current shipment state on TMS
   *    via GET /v1/shipments/{awb} BEFORE retrying, preventing double-writes.
   */
  private async idempotentWrite<T>(
    awb: string,
    action: string,
    path: string,
    payload: Record<string, unknown>,
    isAlreadyApplied: (shipment: TmsShipment) => boolean
  ): Promise<WriteResult<T>> {
    const idempotencyKey = buildIdempotencyKey(awb, action, payload);
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt++) {
      try {
        const res = await this.requestJson<T>(
          path,
          { method: "POST", body: JSON.stringify(payload) },
          { allowRetry: false, idempotencyKey }
        );
        return {
          status: "applied",
          idempotencyKey,
          data: res.data,
          attempts: attempt,
        };
      } catch (err) {
        if (err instanceof TmsApiError && !err.retryable) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error("Write failed");
        logger.warn("tms_write_uncertain_verifying", { awb, action, attempt, idempotencyKey });

        // Crucial dropped-response check: inspect TMS state before retrying the write
        try {
          const current = await this.getShipment(awb);
          if (isAlreadyApplied(current)) {
            logger.info("tms_write_verified_already_applied", { awb, action, idempotencyKey, attempt });
            return {
              status: "already_applied",
              idempotencyKey,
              attempts: attempt,
            };
          }
        } catch (verifyErr) {
          logger.warn("tms_write_verify_failed", {
            awb,
            action,
            attempt,
            err: verifyErr instanceof Error ? verifyErr.message : "unknown",
          });
        }

        if (attempt <= this.maxRetries) {
          await this.sleepFn(this.computeBackoffMs(attempt));
        }
      }
    }

    throw lastError ?? new TmsApiError(`TMS write ${action} failed for ${awb}`, undefined, true);
  }

  async scheduleReattempt(
    awb: string,
    input: { date: string; slot: DeliverySlot; note?: string }
  ): Promise<WriteResult> {
    const payload = {
      date: input.date,
      slot: input.slot,
      ...(input.note ? { note: input.note } : {}),
    };
    return this.idempotentWrite(
      awb,
      "reattempt",
      `/v1/shipments/${encodeURIComponent(awb)}/reattempt`,
      payload,
      (shipment) =>
        shipment.next_attempt?.date === input.date &&
        (shipment.next_attempt?.slot ?? "").toLowerCase() === input.slot.toLowerCase()
    );
  }

  async updateAddress(
    awb: string,
    input: { line1: string; landmark?: string; city?: string; pincode: string }
  ): Promise<WriteResult> {
    const payload = {
      line1: input.line1,
      ...(input.landmark ? { landmark: input.landmark } : {}),
      ...(input.city ? { city: input.city } : {}),
      pincode: input.pincode,
    };
    return this.idempotentWrite(
      awb,
      "address",
      `/v1/shipments/${encodeURIComponent(awb)}/address`,
      payload,
      (shipment) =>
        (shipment.address?.pincode ?? "") === input.pincode &&
        (shipment.address?.line1 ?? "").trim().toLowerCase() === input.line1.trim().toLowerCase()
    );
  }

  async switchPaymentMode(awb: string, mode: "prepaid"): Promise<WriteResult> {
    return this.idempotentWrite(
      awb,
      "payment_mode",
      `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`,
      { mode },
      (shipment) => (shipment.payment_mode ?? "").toLowerCase().startsWith(mode)
    );
  }

  async confirmRto(awb: string, reason: string): Promise<WriteResult> {
    return this.idempotentWrite(
      awb,
      "rto",
      `/v1/shipments/${encodeURIComponent(awb)}/rto`,
      { reason },
      (shipment) => (shipment.status ?? "").toUpperCase().includes("RTO")
    );
  }

  async optOut(awb: string): Promise<WriteResult> {
    return this.idempotentWrite(
      awb,
      "opt_out",
      `/v1/shipments/${encodeURIComponent(awb)}/opt-out`,
      {},
      (shipment) => shipment.opted_out === true
    );
  }
}

export async function provisionSandboxTenant(
  name: string,
  baseUrl = process.env.TMS_BASE_URL ?? "https://d2fx6o52qv8n2b.cloudfront.net"
): Promise<{ tenant_id: string; api_key: string; ndr_events: number }> {
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/sandbox/tenants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    throw new TmsApiError(`Failed to provision sandbox tenant: ${res.status}`, res.status, false);
  }
  return (await res.json()) as { tenant_id: string; api_key: string; ndr_events: number };
}
