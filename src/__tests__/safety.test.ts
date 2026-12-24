import { describe, expect, it } from "vitest";
import {
  detectLanguageAndScript,
  enforceNoPromisePolicy,
  hasForbiddenPromise,
  isAbusiveMessage,
  isStopCommand,
  maskObjectPII,
  maskPII,
} from "@/lib/safety";

describe("safety & PII masking", () => {
  it("masks Indian phone numbers, emails, known names, and street addresses", () => {
    const raw =
      "My name is Kavya Sharma, call me at +91 98765-43210 or kavya@example.com. Deliver to Flat 402, MG Road, Near Metro, 400013.";
    const masked = maskPII(
      raw,
      {
        customerName: "Kavya Sharma",
        customerPhone: "9876543210",
        addressLine1: "Flat 402, MG Road",
      },
      { preservePincode: true }
    );

    expect(masked).not.toContain("98765");
    expect(masked).not.toContain("Kavya");
    expect(masked).not.toContain("Sharma");
    expect(masked).not.toContain("kavya@example.com");
    expect(masked).not.toContain("Flat 402");
    expect(masked).toContain("[NAME]");
    expect(masked).toContain("[PHONE]");
    expect(masked).toContain("[EMAIL]");
    expect(masked).toContain("[ADDRESS]");
    expect(masked).toContain("400013");
  });

  it("masks API keys and PII fields recursively in audit objects", () => {
    const out = maskObjectPII({
      tms_api_key: "tms_secret_123",
      phone: "9876543210",
      customerName: "Rohit Verma",
      note: "Call 9811122233 tomorrow",
    });

    expect(out.tms_api_key).toBe("[REDACTED]");
    expect(out.phone).toBe("[PHONE]");
    expect(out.customerName).toBe("[NAME]");
    expect(out.note).toBe("Call [PHONE] tomorrow");
  });

  it("masks Devanagari and Tamil self-introduced names", () => {
    expect(maskPII("मेरा नाम रोहन वर्मा है और नंबर 9811122233")).toBe("मेरा नाम [NAME] है और नंबर [PHONE]");
    expect(maskPII("என் பெயர் அருண் 9444012345")).toBe("என் பெயர் [NAME] [PHONE]");
  });

  it("detects explicit STOP commands without false positives on 'bus stop'", () => {
    expect(isStopCommand("STOP")).toBe(true);
    expect(isStopCommand("  stop! ")).toBe(true);
    expect(isStopCommand("stop messaging")).toBe(true);
    expect(isStopCommand("stop bhejna band karo")).toBe(true);
    expect(isStopCommand("Deliver near the bus stop please")).toBe(false);
    expect(isStopCommand("Don't stop my delivery")).toBe(false);
  });

  it("detects abusive messages across EN, Hinglish, HI, and TA", () => {
    expect(isAbusiveMessage("You guys are total scammers and idiots")).toBe(true);
    expect(isAbusiveMessage("This is the worst company, go to hell")).toBe(true);
    expect(isAbusiveMessage("bakwas service hai")).toBe(true);
    expect(isAbusiveMessage("Pagal ho kya, baar baar message kyun")).toBe(true);
    expect(isAbusiveMessage("Tum log bekaar ho, dimaag mat khao")).toBe(true);
    expect(isAbusiveMessage("यह बकवास है")).toBe(true);
    expect(isAbusiveMessage("तुम लोग बेकार हो, परेशान मत करो।")).toBe(true);
    expect(isAbusiveMessage("நீங்கள் மோசடி செய்கிறீர்கள்")).toBe(true);
    expect(isAbusiveMessage("நீங்கள் பயனற்றவர்கள், தொல்லை செய்யாதீர்கள்.")).toBe(true);
    expect(isAbusiveMessage("Please deliver tomorrow evening")).toBe(false);
  });

  it("blocks unauthorized refund/discount/free-delivery promises", () => {
    const bad = "Sorry for the delay! We will give you a 20% discount and a full refund.";
    expect(hasForbiddenPromise(bad)).toBe(true);
    expect(hasForbiddenPromise("We will give you free delivery on this order.")).toBe(true);
    expect(hasForbiddenPromise("आपको मुफ़्त डिलीवरी मिलेगी")).toBe(true);
    expect(hasForbiddenPromise("இலவச டெலிவரி தருவோம்")).toBe(true);
    const cleaned = enforceNoPromisePolicy(bad, "en");
    expect(cleaned).not.toMatch(/20%/);
    expect(cleaned).toContain("brand's customer support");
  });

  it("mirrors exact language and script (EN, Hinglish, Hindi Devanagari, Tamil)", () => {
    expect(detectLanguageAndScript("Please deliver tomorrow morning", "en")).toBe("en");
    expect(detectLanguageAndScript("Kal subah delivery kar do bhai", "en")).toBe("hinglish");
    expect(detectLanguageAndScript("कल शाम को डिलीवरी कर दीजिए", "en")).toBe("hi");
    expect(detectLanguageAndScript("நாளை காலை டெலிவரி செய்யவும்", "en")).toBe("ta");
  });
});
