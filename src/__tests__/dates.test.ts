import { describe, expect, it } from "vitest";
import {
  extractRequestedDate,
  extractRequestedSlot,
  getValidReattemptDates,
  isIstSunday,
  toIstDateString,
} from "@/lib/dates";

describe("IST dates & slot parsing", () => {
  it("converts UTC to IST date properly around midnight boundary", () => {
    // 2026-12-23T20:00:00Z is 2026-12-24 01:30 IST
    const d = new Date("2026-12-23T20:00:00Z");
    expect(toIstDateString(d)).toBe("2026-12-24");
  });

  it("returns today..+3 days excluding Sundays", () => {
    // 2026-12-26 is Saturday (IST) -> next 3 days: Sat 26, (skip Sun 27), Mon 28, Tue 29
    const sat = new Date("2026-12-26T06:00:00Z");
    const valid = getValidReattemptDates(sat);
    expect(valid).toEqual(["2026-12-26", "2026-12-28", "2026-12-29"]);
    expect(valid.some(isIstSunday)).toBe(false);
  });

  it("rejects Sunday requests and out-of-range dates", () => {
    const sat = new Date("2026-12-26T06:00:00Z");
    expect(extractRequestedDate("Deliver tomorrow", sat)).toEqual({
      date: null,
      invalidReason: "sunday",
    });
    expect(extractRequestedDate("2027-01-11", sat)).toEqual({
      date: null,
      invalidReason: "out_of_range",
    });
  });

  it("parses multilingual date and slot expressions", () => {
    const wed = new Date("2026-12-23T06:00:00Z");
    expect(extractRequestedDate("Kal bhejo", wed).date).toBe("2026-12-24");
    expect(extractRequestedDate("कल भेज दीजिए", wed).date).toBe("2026-12-24");
    expect(extractRequestedDate("நாளை அனுப்பவும்", wed).date).toBe("2026-12-24");

    expect(extractRequestedSlot("morning please")).toBe("morning");
    expect(extractRequestedSlot("dopahar ko")).toBe("afternoon");
    expect(extractRequestedSlot("शाम को")).toBe("evening");
    expect(extractRequestedSlot("காலை")).toBe("morning");
  });
});
