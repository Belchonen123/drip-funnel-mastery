import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { recordReply, preferredHour, optimize, isOptimizing, leadTimezone, MIN_SAMPLES_TO_OPTIMIZE } = require("../src/sendTimeOptimizer");

describe("recordReply", () => {
  it("creates the histogram on first call and increments the right hour bucket", () => {
    const lead = { id: "L", timezone: "America/New_York" };
    recordReply(lead, "2026-01-15T19:00:00Z"); // 2pm ET
    expect(lead.replyHourHistogram["14"]).toBe(1);
    expect(lead.replyTimezoneInferred).toBe("America/New_York");
  });

  it("is a no-op for null lead or invalid timestamps", () => {
    expect(() => recordReply(null)).not.toThrow();
    const lead = { id: "L" };
    recordReply(lead, "not a date");
    expect(lead.replyHourHistogram).toBeUndefined();
  });

  it("falls back to America/New_York when no timezone is set", () => {
    const lead = { id: "L" };
    recordReply(lead, "2026-01-15T19:00:00Z");
    expect(leadTimezone(lead)).toBe("America/New_York");
  });
});

describe("preferredHour", () => {
  it("returns null below MIN_SAMPLES", () => {
    const lead = { id: "L" };
    for (let i = 0; i < MIN_SAMPLES_TO_OPTIMIZE - 1; i += 1) recordReply(lead, "2026-01-15T19:00:00Z");
    expect(preferredHour(lead)).toBeNull();
  });

  it("returns the most-frequent hour once we have enough data", () => {
    const lead = { id: "L", timezone: "America/New_York" };
    // 5 replies at 2pm ET, 1 at 9am ET
    for (let i = 0; i < 5; i += 1) recordReply(lead, "2026-01-15T19:00:00Z");
    recordReply(lead, "2026-01-15T14:00:00Z");
    expect(preferredHour(lead)).toBe(14);
  });
});

describe("optimize", () => {
  let prev;
  beforeEach(() => { prev = process.env.SEND_TIME_OPTIMIZATION; });
  afterEach(() => {
    if (prev === undefined) delete process.env.SEND_TIME_OPTIMIZATION;
    else process.env.SEND_TIME_OPTIMIZATION = prev;
  });

  it("is a no-op when optimization is off", () => {
    delete process.env.SEND_TIME_OPTIMIZATION;
    const lead = { id: "L", replyHourHistogram: { "14": 5 } };
    const target = "2026-01-15T03:00:00Z";
    expect(optimize(target, lead)).toBe(target);
    expect(isOptimizing()).toBe(false);
  });

  it("is a no-op when the lead has insufficient history", () => {
    process.env.SEND_TIME_OPTIMIZATION = "1";
    const lead = { id: "L", timezone: "America/New_York", replyHourHistogram: { "14": 1 } };
    const target = "2026-01-15T03:00:00Z";
    expect(optimize(target, lead)).toBe(target);
  });

  it("shifts the dueAt forward into the preferred hour window", () => {
    process.env.SEND_TIME_OPTIMIZATION = "1";
    const lead = { id: "L", timezone: "America/New_York", replyHourHistogram: { "14": 5 } };
    // 3am UTC = 10pm ET previous day. Shift to next 14:00 ET.
    const out = optimize("2026-01-15T03:00:00Z", lead);
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, hour: "2-digit" });
    expect(Number(formatter.format(new Date(out)))).toBe(14);
  });

  it("does nothing when target is already within +/-1h of preferred", () => {
    process.env.SEND_TIME_OPTIMIZATION = "1";
    const lead = { id: "L", timezone: "America/New_York", replyHourHistogram: { "14": 5 } };
    // 19:00 UTC = 14:00 ET on Jan 15
    const target = "2026-01-15T19:00:00Z";
    expect(optimize(target, lead)).toBe(target);
  });
});
