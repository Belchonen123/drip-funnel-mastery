import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { validate, schemas } = require("../src/schemas");

describe("validate / schemas.callStart", () => {
  it("requires phone", () => {
    expect(() => validate(schemas.callStart, { name: "Ada" })).toThrow(/phone/);
  });

  it("trims and accepts a valid payload", () => {
    const out = validate(schemas.callStart, { phone: "  +15551234567 ", name: "Ada" });
    expect(out.phone).toBe("+15551234567");
    expect(out.name).toBe("Ada");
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

  it("rejects garbage emails", () => {
    expect(() => validate(schemas.leadUpdate, { email: "lol" })).toThrow(/email/);
    expect(() => validate(schemas.leadUpdate, { email: "no-at-sign.com" })).toThrow();
    expect(validate(schemas.leadUpdate, { email: "ada@example.com" }).email).toBe("ada@example.com");
    expect(validate(schemas.leadUpdate, {}).email).toBe(""); // empty/optional ok
  });

  it("rejects garbage phones", () => {
    expect(() => validate(schemas.leadUpdate, { phone: "n/a" })).toThrow(/phone/);
    expect(() => validate(schemas.leadUpdate, { phone: "123" })).toThrow();
    expect(validate(schemas.leadUpdate, { phone: "+1 (555) 123-4567" }).phone).toBe("+1 (555) 123-4567");
    expect(validate(schemas.leadUpdate, { phone: "5551234567" }).phone).toBe("5551234567");
  });
});

describe("validate / schemas.callStart phone", () => {
  it("requires a valid phone shape", () => {
    expect(() => validate(schemas.callStart, { phone: "" })).toThrow(/phone is required/);
    expect(() => validate(schemas.callStart, { phone: "n/a" })).toThrow(/phone number/);
    expect(validate(schemas.callStart, { phone: "+15551234567" }).phone).toBe("+15551234567");
  });
});
