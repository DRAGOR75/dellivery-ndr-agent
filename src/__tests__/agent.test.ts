import { describe, expect, it } from "vitest";
import { buildOpeningMessage, isExplicitConfirmation, isExplicitRejection } from "@/lib/agent";
import { normalizeReasonCode } from "@/lib/types";

describe("agent helpers", () => {
  it("normalizes both uppercase /v1/ndr and lowercase /v1/sandbox/ndr reason codes", () => {
    expect(normalizeReasonCode("CUSTOMER_NOT_REACHABLE")).toBe("unreachable");
    expect(normalizeReasonCode("unreachable")).toBe("unreachable");
    expect(normalizeReasonCode("ADDRESS_ISSUE")).toBe("wrong_address");
    expect(normalizeReasonCode("wrong_address")).toBe("wrong_address");
    expect(normalizeReasonCode("CUSTOMER_REFUSED")).toBe("refused");
    expect(normalizeReasonCode("not_ordered")).toBe("not_ordered");
    expect(normalizeReasonCode("COD_NOT_READY")).toBe("cod_not_ready");
  });

  it("creates reason-specific opening messages in all 4 scripts", () => {
    const en = buildOpeningMessage({ reason: "wrong_address", language: "en", awb: "DLV1", brand: "Wakefit", codAmount: 499 });
    expect(en).toContain("address");
    expect(en).toContain("STOP");

    const hi = buildOpeningMessage({ reason: "unreachable", language: "hi", awb: "DLV2", codAmount: 599 });
    expect(hi).toMatch(/[\u0900-\u097F]/);

    const ta = buildOpeningMessage({ reason: "not_ordered", language: "ta", awb: "DLV3", codAmount: 699 });
    expect(ta).toMatch(/[\u0B80-\u0BFF]/);

    const hinglish = buildOpeningMessage({ reason: "refused", language: "hinglish", awb: "DLV4", codAmount: 799 });
    expect(hinglish.toLowerCase()).toContain("namaste");
  });

  it("recognizes multilingual confirmations and rejections", () => {
    expect(isExplicitConfirmation("Yes confirm")).toBe(true);
    expect(isExplicitConfirmation("haan kar do")).toBe(true);
    expect(isExplicitConfirmation("हाँ ठीक है")).toBe(true);
    expect(isExplicitConfirmation("ஆம்")).toBe(true);

    expect(isExplicitRejection("No, cancel it")).toBe(true);
    expect(isExplicitRejection("nahi chahiye")).toBe(true);
    expect(isExplicitRejection("नहीं चाहिए")).toBe(true);
    expect(isExplicitRejection("வேண்டாம்")).toBe(true);
  });
});
