import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { applyRetryBackoff, dueDateForStep } = require("../server");

describe("applyRetryBackoff", () => {
  it("schedules first retry ~5min out", () => {
    const activity = { attempts: 1, status: "failed", detail: "boom" };
    const before = Date.now();
    expect(applyRetryBackoff(activity, null)).toBe(true);
    expect(activity.status).toBe("queued");
    const dueMs = new Date(activity.dueAt).getTime();
    expect(dueMs - before).toBeGreaterThan(4 * 60 * 1000);
    expect(dueMs - before).toBeLessThan(7 * 60 * 1000);
  });

  it("gives up after the configured retries", () => {
    const activity = { attempts: 4, status: "failed", detail: "boom" };
    expect(applyRetryBackoff(activity, null)).toBe(false);
    expect(activity.status).toBe("failed_permanent");
  });
});

describe("dueDateForStep with quiet hours", () => {
  it("keeps operator-triggered first-wave steps immediate", () => {
    const startedAt = "2026-03-04T07:00:00Z"; // 2am ET
    const campaign = { schedule: { timezone: "America/New_York", quietHoursStart: 20, quietHoursEnd: 9 } };
    const out = dueDateForStep(startedAt, { delayMinutes: 0 }, campaign);
    expect(new Date(out).getTime()).toBe(new Date(startedAt).getTime());
  });

  it("pushes delayed 3am-ET due time forward to morning", () => {
    const startedAt = "2026-03-04T06:55:00Z"; // 1:55am ET
    const campaign = { schedule: { timezone: "America/New_York", quietHoursStart: 20, quietHoursEnd: 9 } };
    const out = dueDateForStep(startedAt, { delayMinutes: 5 }, campaign);
    const hour = new Date(out).getUTCHours();
    // 9am ET in March (EDT/EST boundary handled by Intl): 13 or 14 UTC.
    expect([13, 14]).toContain(hour);
  });
});
