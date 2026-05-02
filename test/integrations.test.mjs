import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const slack = require("../src/integrations/slack");
const calendar = require("../src/integrations/calendar");
const hubspot = require("../src/integrations/hubspot");

describe("slack integration", () => {
  let prev;
  beforeEach(() => { prev = process.env.SLACK_WEBHOOK_URL; });
  afterEach(() => {
    if (prev === undefined) delete process.env.SLACK_WEBHOOK_URL;
    else process.env.SLACK_WEBHOOK_URL = prev;
  });

  it("isEnabled flips with the env var", () => {
    delete process.env.SLACK_WEBHOOK_URL;
    expect(slack.isEnabled()).toBe(false);
    process.env.SLACK_WEBHOOK_URL = "https://hooks.slack.com/services/T/B/X";
    expect(slack.isEnabled()).toBe(true);
  });

  it("notifyReply is a no-op when disabled", async () => {
    delete process.env.SLACK_WEBHOOK_URL;
    const r = await slack.notifyReply({ intent: "interested", channel: "sms", lead: { name: "Ada" }, message: "yes" });
    expect(r.delivered).toBe(false);
    expect(r.reason).toMatch(/SLACK_WEBHOOK_URL/);
  });
});

describe("calendar integration", () => {
  let prev;
  beforeEach(() => { prev = process.env.CALENDAR_BOOKING_URL; });
  afterEach(() => {
    if (prev === undefined) delete process.env.CALENDAR_BOOKING_URL;
    else process.env.CALENDAR_BOOKING_URL = prev;
  });

  it("falls back to env when no campaign override", () => {
    process.env.CALENDAR_BOOKING_URL = "https://cal.com/me";
    expect(calendar.bookingUrlFor({})).toBe("https://cal.com/me");
    expect(calendar.bookingUrlFor(null)).toBe("https://cal.com/me");
  });

  it("prefers campaign.bookingUrl when set", () => {
    process.env.CALENDAR_BOOKING_URL = "https://cal.com/env";
    expect(calendar.bookingUrlFor({ bookingUrl: "https://cal.com/override" })).toBe("https://cal.com/override");
  });

  it("returns empty string when nothing configured", () => {
    delete process.env.CALENDAR_BOOKING_URL;
    expect(calendar.bookingUrlFor({})).toBe("");
  });

  it("injectBookingPlaceholder substitutes {{booking.url}}", () => {
    expect(calendar.injectBookingPlaceholder("Book at {{booking.url}} to chat", "https://cal.com/me"))
      .toBe("Book at https://cal.com/me to chat");
  });

  it("injectBookingPlaceholder leaves text alone with no url", () => {
    expect(calendar.injectBookingPlaceholder("Book at {{booking.url}} to chat", ""))
      .toBe("Book at {{booking.url}} to chat");
  });
});

describe("hubspot integration", () => {
  let prev;
  beforeEach(() => { prev = process.env.HUBSPOT_PRIVATE_APP_TOKEN; });
  afterEach(() => {
    if (prev === undefined) delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    else process.env.HUBSPOT_PRIVATE_APP_TOKEN = prev;
  });

  it("isEnabled flips with the env var", () => {
    delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    expect(hubspot.isEnabled()).toBe(false);
    process.env.HUBSPOT_PRIVATE_APP_TOKEN = "pat_xxx";
    expect(hubspot.isEnabled()).toBe(true);
  });

  it("upsertContact short-circuits when disabled or missing email", async () => {
    delete process.env.HUBSPOT_PRIVATE_APP_TOKEN;
    expect((await hubspot.upsertContact({ email: "a@x.com" })).action).toBe("skipped");
    process.env.HUBSPOT_PRIVATE_APP_TOKEN = "pat_xxx";
    expect((await hubspot.upsertContact({ name: "Ada" })).action).toBe("skipped");
  });
});
