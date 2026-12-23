import { describe, expect, it, vi } from "vitest";
import { buildIdempotencyKey, parseRetryAfterMs, SlidingWindowRateLimiter, TmsApiError, TmsClient } from "@/lib/tms-client";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("TmsClient", () => {
  it("paginates through all NDR pages until next_page is null", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      const page = new URL(u).searchParams.get("page");
      if (page === "1") {
        return jsonResponse({ data: [{ ndr_id: "1", awb: "A1", reason_code: "unreachable" }], page: 1, per_page: 1, total: 2, next_page: 2 });
      }
      if (page === "2") {
        return jsonResponse({ data: [{ ndr_id: "2", awb: "A2", reason_code: "ADDRESS_ISSUE" }], page: 2, per_page: 1, total: 2, next_page: null });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });

    const client = new TmsClient({ apiKey: "k", fetchImpl: fetchMock as unknown as typeof fetch, sleepImpl: async () => {} });
    const items = await client.listAllNdrs({ status: "open", perPage: 1 });
    expect(items).toHaveLength(2);
    expect(items.map((x) => x.awb)).toEqual(["A1", "A2"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries 5xx errors with exponential backoff and succeeds", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls < 3) return jsonResponse({ error: "boom" }, 500);
      return jsonResponse({ pincode: "400013", valid: true, serviceable: true }, 200);
    });

    const client = new TmsClient({
      apiKey: "k",
      baseBackoffMs: 100,
      maxRetries: 4,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    });

    const pc = await client.checkPincode("400013");
    expect(pc.serviceable).toBe(true);
    expect(calls).toBe(3);
    expect(sleeps).toHaveLength(2);
    expect(sleeps[1]).toBeGreaterThan(sleeps[0]);
  });

  it("does not retry non-retryable 404 errors", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: "not found" }, 404));
    const client = new TmsClient({ apiKey: "k", fetchImpl: fetchMock as unknown as typeof fetch, sleepImpl: async () => {} });

    await expect(client.getShipment("MISSING")).rejects.toBeInstanceOf(TmsApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("honors 429 Retry-After header", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls === 1) return jsonResponse({ error: "rate limit" }, 429, { "Retry-After": "2" });
      return jsonResponse({ pincode: "560034", valid: true, serviceable: true });
    });

    const client = new TmsClient({
      apiKey: "k",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
    });

    await client.checkPincode("560034");
    expect(calls).toBe(2);
    expect(sleeps[0]).toBe(2000);
  });

  it("enforces sliding-window rate limit (<30 req/min)", async () => {
    let fakeNow = 100_000;
    const sleeps: number[] = [];
    const limiter = new SlidingWindowRateLimiter(
      2,
      60_000,
      async (ms) => {
        sleeps.push(ms);
        fakeNow += ms;
      },
      () => fakeNow
    );

    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(60_000);
  });

  it("prevents double-reschedule on dropped write response by verifying TMS state", async () => {
    let writeCalls = 0;
    let verifyCalls = 0;
    const seenKeys: string[] = [];

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/reattempt")) {
        writeCalls++;
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        seenKeys.push(hdrs["Idempotency-Key"] ?? "");
        // Simulate server accepting the write, then dropping the HTTP connection!
        throw new TypeError("socket hang up");
      }
      if (u.includes("/v1/shipments/DLV123") && (!init?.method || init.method === "GET")) {
        verifyCalls++;
        return jsonResponse({
          awb: "DLV123",
          status: "RESCHEDULED",
          next_attempt: { date: "2026-12-24", slot: "evening" },
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });

    const client = new TmsClient({
      apiKey: "k",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async () => {},
    });

    const res = await client.scheduleReattempt("DLV123", { date: "2026-12-24", slot: "evening" });
    expect(res.status).toBe("already_applied");
    expect(writeCalls).toBe(1); // MUST NOT double-write!
    expect(verifyCalls).toBe(1);
    expect(seenKeys[0]).toBe(buildIdempotencyKey("DLV123", "reattempt", { date: "2026-12-24", slot: "evening" }));
  });

  it("retries write only when verification confirms state was NOT applied", async () => {
    let writeCalls = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/reattempt")) {
        writeCalls++;
        if (writeCalls === 1) return jsonResponse({ error: "502" }, 502);
        return jsonResponse({ ok: true }, 200);
      }
      if (u.includes("/v1/shipments/DLV456")) {
        return jsonResponse({ awb: "DLV456", status: "NDR", next_attempt: null });
      }
      return jsonResponse({}, 404);
    });

    const client = new TmsClient({
      apiKey: "k",
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async () => {},
    });

    const res = await client.scheduleReattempt("DLV456", { date: "2026-12-24", slot: "morning" });
    expect(res.status).toBe("applied");
    expect(writeCalls).toBe(2);
  });

  it("parses Retry-After seconds header", () => {
    expect(parseRetryAfterMs("5")).toBe(5000);
    expect(parseRetryAfterMs(null)).toBeNull();
  });
});
