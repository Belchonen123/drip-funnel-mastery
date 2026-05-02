import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { isWithinQuietHours, nextSendableInstant, adjustForSchedule, localParts } = require("../src/schedule");

const NY = "America/New_York";

describe("isWithinQuietHours - overnight window (8pm-9am)", () => {
  const schedule = { timezone: NY, quietHoursStart: 20, quietHoursEnd: 9, daysOfWeek: [0, 1, 2, 3, 4, 5, 6] };

  it("3am is quiet", () => {
    expect(isWithinQuietHours({ dayOfWeek: 2, hour: 3, minute: 0 }, schedule)).toBe(true);
  });
  it("10am is sendable", () => {
    expect(isWithinQuietHours({ dayOfWeek: 2, hour: 10, minute: 0 }, schedule)).toBe(false);
  });
  it("8pm sharp is quiet", () => {
    expect(isWithinQuietHours({ dayOfWeek: 2, hour: 20, minute: 0 }, schedule)).toBe(true);
  });
  it("8:59am is still quiet", () => {
    expect(isWithinQuietHours({ dayOfWeek: 2, hour: 8, minute: 59 }, schedule)).toBe(true);
  });
});

describe("isWithinQuietHours - off-day", () => {
  it("Sunday is quiet when only weekdays selected", () => {
    const schedule = { timezone: NY, quietHoursStart: 20, quietHoursEnd: 9, daysOfWeek: [1, 2, 3, 4, 5] };
    expect(isWithinQuietHours({ dayOfWeek: 0, hour: 12, minute: 0 }, schedule)).toBe(true);
  });
});

describe("nextSendableInstant", () => {
  it("3am UTC -> after 9am ET", () => {
    const at = new Date("2026-03-04T08:00:00Z"); // 3am ET
    const out = nextSendableInstant(at, { timezone: NY, quietHoursStart: 20, quietHoursEnd: 9, daysOfWeek: [0, 1, 2, 3, 4, 5, 6] });
    const hour = localParts(out, NY).hour;
    expect(hour).toBeGreaterThanOrEqual(9);
    expect(hour).toBeLessThan(20);
  });

  it("10am ET stays 10am ET", () => {
    const at = new Date("2026-03-04T15:00:00Z"); // 10am ET
    const out = nextSendableInstant(at, { timezone: NY, quietHoursStart: 20, quietHoursEnd: 9, daysOfWeek: [0, 1, 2, 3, 4, 5, 6] });
    expect(out.getTime()).toBe(at.getTime());
  });
});

describe("adjustForSchedule - integration", () => {
  it("returns ISO string", () => {
    const out = adjustForSchedule(new Date("2026-03-04T08:00:00Z"), { schedule: { timezone: NY } });
    expect(typeof out).toBe("string");
    expect(out).toMatch(/T.*Z$/);
  });
});
