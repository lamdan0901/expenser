// Unit tests for the pure frontend formatting helpers. These run in the same
// Cloudflare Workers pool as the API tests, so `format.js` must stay DOM-free.
import { editableK, fmtVND, monthISOBounds, parseEditedK, parseK, prettyDate, ymLabel } from "./format.js";

describe("fmtVND", () => {
  it("groups thousands and appends the dong sign", () => {
    expect(fmtVND(500_000)).toBe("500,000 ₫");
    expect(fmtVND(15_000_000)).toBe("15,000,000 ₫");
  });
});

describe("parseK", () => {
  it("scales whole thousands to dong", () => {
    expect(parseK("500")).toBe(500_000);
  });

  it("rejects zero, fractions, text and empty input", () => {
    for (const value of ["0", "12.5", "abc", ""]) {
      expect(parseK(value)).toBeNull();
    }
  });

  it("mirrors the server's amount bounds", () => {
    expect(parseK("999999999")).toBe(999_999_999_000);
    expect(parseK("1000000000")).toBeNull();
    expect(parseK("-5")).toBeNull();
  });
});

describe("parseEditedK", () => {
  it("shows thousands and roundtrips exact stored amounts", () => {
    expect(editableK(1_500_000)).toBe("1500");
    for (const amount of [1, 50_001, 1_500_000, Number.MAX_SAFE_INTEGER]) {
      expect(parseEditedK(editableK(amount))).toBe(amount);
    }
  });

  it("scales edited thousands without losing whole dong", () => {
    expect(parseEditedK("1500")).toBe(1_500_000);
    expect(parseEditedK("50.001")).toBe(50_001);
    expect(parseEditedK("0.001")).toBe(1);
    expect(parseEditedK("999999999999999")).toBeNull();
  });

  it("rejects fractions of a dong and invalid amounts", () => {
    for (const value of ["0", "-5", "50.0001", "abc", "", "1e3"]) {
      expect(parseEditedK(value)).toBeNull();
    }
  });
});

describe("monthISOBounds", () => {
  it("brackets a 30-day month", () => {
    expect(monthISOBounds("2026-11")).toEqual({ min: "2026-11-01", max: "2026-11-30" });
  });

  it("ends February on the 29th in a leap year", () => {
    expect(monthISOBounds("2024-02")).toEqual({ min: "2024-02-01", max: "2024-02-29" });
  });
});

describe("ymLabel", () => {
  it("spells out the month and year", () => {
    expect(ymLabel("2026-11")).toBe("November 2026");
  });
});

describe("prettyDate", () => {
  it("formats an ISO day as short month and day", () => {
    expect(prettyDate("2026-11-03")).toBe("Nov 3");
    expect(prettyDate("2026-11-15")).toBe("Nov 15");
  });
});
