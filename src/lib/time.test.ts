import { describe, expect, it } from "vitest";
import { localToUtc } from "./time.ts";
import { hm } from "./format.ts";

const TZ = "America/New_York";

describe("typing a local time", () => {
  it("converts an ordinary time", () => {
    expect(localToUtc("2026-11-04", "15:31", TZ)).toEqual({ ok: true, at: Date.parse("2026-11-04T20:31:00Z") });
    expect(localToUtc("2026-07-04", "9:05", TZ)).toEqual({ ok: true, at: Date.parse("2026-07-04T13:05:00Z") });
  });

  it("asks which one when the time happens twice (clocks fall back)", () => {
    expect(localToUtc("2026-11-01", "01:30", TZ)).toEqual({
      ok: false, error: "ambiguous", options: [Date.parse("2026-11-01T05:30:00Z"), Date.parse("2026-11-01T06:30:00Z")],
    });
  });

  it("refuses a time that never happened (clocks spring forward)", () => {
    expect(localToUtc("2026-03-08", "02:30", TZ)).toEqual({ ok: false, error: "gap" });
  });

  it("refuses nonsense", () => {
    expect(localToUtc("2026-02-30", "10:00", TZ)).toEqual({ ok: false, error: "invalid" });
    expect(localToUtc("2026-11-04", "25:00", TZ)).toEqual({ ok: false, error: "invalid" });
    expect(localToUtc("yesterday", "10:00", TZ)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("formatting", () => {
  it("shows hours and minutes", () => {
    expect(hm(2495)).toBe("41h 35m");
    expect(hm(0)).toBe("0h 00m");
    expect(hm(59.6)).toBe("1h 00m");
  });
});
