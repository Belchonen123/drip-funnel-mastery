import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { validate, schemas } = require("../src/schemas");
const { telnyxDeliveryResult } = require("../src/providerClients");

describe("validate / schemas.callStart", () => {
  it("requires phone", () => {
    expect(() => validate(schemas.callStart, { name: "Ada" })).toThrow(/phone/);
  });

  it("trims and accepts a valid payload", () => {
    const out = validate(schemas.callStart, { leadId: "lead_123", phone: "  +15551234567 ", name: "Ada" });
    expect(out.leadId).toBe("lead_123");
    expect(out.phone).toBe("+15551234567");
    expect(out.name).toBe("Ada");
  });
});

describe("telnyxDeliveryResult", () => {
  it("turns Telnyx carrier delivery failure into a failed activity detail", () => {
    const result = telnyxDeliveryResult({
      data: {
        to: [{ status: "delivery_failed" }],
        errors: [{ title: "Not 10DLC registered", detail: "The sending number is not 10DLC-registered but is required to be by the carrier." }]
      }
    });

    expect(result.status).toBe("failed");
    expect(result.detail).toMatch(/10DLC/);
  });
});

describe("validate / schemas.campaignCreate", () => {
  it("rejects empty leads array", () => {
    expect(() => validate(schemas.campaignCreate, { leads: [] })).toThrow(/lead/i);
  });

  it("accepts a minimal valid payload", () => {
    const out = validate(schemas.campaignCreate, { leads: [{ name: "Ada", phone: "+15551234567" }] });
    expect(out.leads).toHaveLength(1);
  });

  it("rejects steps with too few entries when campaign is provided", () => {
    expect(() => validate(schemas.campaignCreate, {
      leads: [{ name: "x" }],
      campaign: { steps: [{ channel: "call", delayMinutes: 0, body: "hi" }] }
    })).toThrow(/3/);
  });

  it("rejects unknown channel in steps", () => {
    expect(() => validate(schemas.campaignCreate, {
      leads: [{ name: "x" }],
      campaign: {
        steps: [
          { channel: "fax", delayMinutes: 0, body: "hi" },
          { channel: "sms", delayMinutes: 0, body: "hi" },
          { channel: "email", delayMinutes: 0, body: "hi" }
        ]
      }
    })).toThrow();
  });
});

describe("validate / schemas.leadUpdate", () => {
  it("clamps score to 0..100", () => {
    expect(() => validate(schemas.leadUpdate, { score: 150 })).toThrow();
    expect(() => validate(schemas.leadUpdate, { score: -1 })).toThrow();
    expect(validate(schemas.leadUpdate, { score: 75 }).score).toBe(75);
  });
});
