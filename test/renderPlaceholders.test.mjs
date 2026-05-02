import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { render } = require("../src/providerClients");

const ctx = (overrides = {}) => ({
  lead: { name: "Ada", company: "Acme", ...(overrides.lead || {}) },
  campaign: { name: "Outreach", ...(overrides.campaign || {}) }
});

describe("render placeholders - single pass", () => {
  it("substitutes lead/campaign placeholders", () => {
    const out = render("Hi {{lead.name}} from {{lead.company}} re {{campaign.name}}", ctx());
    expect(out).toBe("Hi Ada from Acme re Outreach");
  });

  it("does NOT re-expand placeholders that appear in lead values (injection guard)", () => {
    // Old chained replaceAll was injectable: lead.name = "{{booking.url}}"
    // would expand on the next pass. Single regex pass closes it.
    const out = render("Hi {{lead.name}}", ctx({ lead: { name: "{{booking.url}}" } }));
    expect(out).toBe("Hi {{booking.url}}");
  });

  it("leaves unknown placeholders untouched", () => {
    const out = render("Hi {{lead.name}} - {{unknown.var}}", ctx());
    expect(out).toBe("Hi Ada - {{unknown.var}}");
  });

  it("tolerates whitespace inside placeholders", () => {
    expect(render("{{ lead.name }}", ctx())).toBe("Ada");
  });

  it("returns empty string for null/undefined template", () => {
    expect(render(null, ctx())).toBe("");
    expect(render(undefined, ctx())).toBe("");
  });
});
