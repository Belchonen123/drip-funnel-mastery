import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  parseCsv,
  csvRowsToLeads,
  validateCampaignSteps,
  extractEmail,
  normalizeLead,
  dueDateForStep,
  findLeadIndex
} = require("../server");

describe("parseCsv", () => {
  it("parses simple comma-separated rows", () => {
    expect(parseCsv("a,b,c\n1,2,3")).toEqual([["a", "b", "c"], ["1", "2", "3"]]);
  });

  it("handles quoted cells with commas and escaped quotes", () => {
    expect(parseCsv('name,note\n"Smith, J.","She said ""hi"""')).toEqual([
      ["name", "note"],
      ["Smith, J.", 'She said "hi"']
    ]);
  });

  it("skips fully-empty rows and supports CRLF", () => {
    expect(parseCsv("a,b\r\n\r\n1,2\r\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
});

describe("csvRowsToLeads", () => {
  it("maps headers case-insensitively", () => {
    const rows = parseCsv("Full Name,Email,Phone,Company\nAda,a@x.com,555,Acme");
    const leads = csvRowsToLeads(rows);
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ name: "Ada", email: "a@x.com", phone: "555", company: "Acme" });
  });

  it("returns [] when there is only a header row", () => {
    expect(csvRowsToLeads([["name", "email"]])).toEqual([]);
  });
});

describe("validateCampaignSteps", () => {
  const baseStep = (channel, delay) => ({ channel, delayMinutes: delay, body: "hi" });

  it("rejects fewer than 3 steps", () => {
    expect(validateCampaignSteps([baseStep("call", 0)]).ok).toBe(false);
  });

  it("rejects unknown channels", () => {
    expect(validateCampaignSteps([baseStep("fax", 0), baseStep("sms", 0), baseStep("email", 0)]).ok).toBe(false);
  });

  it("rejects when first wave is missing a channel", () => {
    const result = validateCampaignSteps([
      baseStep("call", 0),
      baseStep("sms", 0),
      baseStep("email", 60)
    ]);
    expect(result.ok).toBe(false);
  });

  it("accepts a valid first wave and sorts by delay", () => {
    const result = validateCampaignSteps([
      baseStep("email", 60),
      baseStep("sms", 0),
      baseStep("call", 0),
      baseStep("email", 0)
    ]);
    expect(result.ok).toBe(true);
    expect(result.steps[0].delayMinutes).toBe(0);
    expect(result.steps.at(-1).delayMinutes).toBe(60);
  });

  it("rejects negative or absurd delays", () => {
    expect(validateCampaignSteps([
      { channel: "call", delayMinutes: -1, body: "x" },
      baseStep("sms", 0),
      baseStep("email", 0)
    ]).ok).toBe(false);
  });
});

describe("extractEmail", () => {
  it("pulls a single address out of free text", () => {
    expect(extractEmail("Sure, reach me at Foo.Bar+test@Example.COM ok?")).toBe("Foo.Bar+test@Example.COM");
  });

  it("returns empty string when no email present", () => {
    expect(extractEmail("no address here")).toBe("");
    expect(extractEmail(null)).toBe("");
  });
});

describe("normalizeLead", () => {
  it("supplies defaults for missing fields", () => {
    const lead = normalizeLead({}, 4);
    expect(lead.name).toBe("Lead 5");
    expect(lead.company).toBe("Unknown company");
    expect(lead.id).toMatch(/^lead_/);
    expect(lead.score).toBe(50);
  });

  it("splits string tags into an array", () => {
    expect(normalizeLead({ tags: "a, b ,c" }, 0).tags).toEqual(["a", "b", "c"]);
  });
});

describe("dueDateForStep", () => {
  it("adds delayMinutes to startedAt", () => {
    const start = "2026-01-01T00:00:00.000Z";
    expect(dueDateForStep(start, { delayMinutes: 30 })).toBe("2026-01-01T00:30:00.000Z");
  });
});

describe("findLeadIndex", () => {
  it("matches by case-insensitive email then phone", () => {
    const leads = [
      { id: "1", email: "Foo@Bar.com", phone: "" },
      { id: "2", email: "", phone: "555-1212" }
    ];
    expect(findLeadIndex(leads, { email: "foo@bar.com" })).toBe(0);
    expect(findLeadIndex(leads, { phone: "555-1212" })).toBe(1);
    expect(findLeadIndex(leads, { email: "nope@x.com" })).toBe(-1);
  });
});
