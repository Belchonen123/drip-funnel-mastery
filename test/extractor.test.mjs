import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { regexExtract, mergeIntoLead, extract, aiEnabled } = require("../src/extractor");

describe("regexExtract", () => {
  it("pulls a single email address", () => {
    const r = regexExtract("Reach me at Ada.Lovelace+work@Example.com please.");
    expect(r.fields.email).toBe("Ada.Lovelace+work@Example.com");
  });

  it("pulls a US phone number in various formats", () => {
    expect(regexExtract("call me 555-123-4567").fields.phone).toMatch(/555/);
    expect(regexExtract("call me (555) 123-4567 today").fields.phone).toMatch(/555/);
    expect(regexExtract("call +1 555.123.4567 ok?").fields.phone).toMatch(/555/);
  });

  it("captures a URL", () => {
    const r = regexExtract("Here's our deck https://acme.com/deck.pdf thanks");
    expect(r.lists.mentionedUrls).toEqual(["https://acme.com/deck.pdf"]);
  });

  it("captures company from 'I'm with X' / 'I work at X'", () => {
    expect(regexExtract("I'm with Acme Corp and we need help").fields.company).toBe("Acme Corp and we need help");
    // The greedy match isn't perfect for free text - this is a deliberate
    // limit of regex extraction. AI layer is meant to clean it up. Still,
    // test the simple case:
    expect(regexExtract("I'm at Acme.").fields.company).toBe("Acme");
  });

  it("captures title from 'I'm the X' phrases", () => {
    expect(regexExtract("I'm the head of marketing at Acme").fields.title.toLowerCase()).toContain("head");
  });

  it("returns empty when nothing matches", () => {
    const r = regexExtract("hi how are you?");
    expect(r.fields).toEqual({});
    expect(r.lists).toEqual({});
  });
});

describe("mergeIntoLead", () => {
  it("fills empty scalar fields without overwriting existing data", () => {
    const lead = { id: "L", email: "old@x.com", company: "" };
    const r = mergeIntoLead(lead, { fields: { email: "new@x.com", company: "Acme", title: "VP" }, lists: {}, summary: "" });
    expect(lead.email).toBe("old@x.com");      // not overwritten
    expect(lead.company).toBe("Acme");          // filled
    expect(lead.title).toBe("VP");              // filled
    expect(r.changedFields.sort()).toEqual(["company", "title"]);
  });

  it("appends to lists with case-insensitive de-dupe", () => {
    const lead = { id: "L", objections: ["too expensive"] };
    const r = mergeIntoLead(lead, { fields: {}, lists: { objections: ["TOO EXPENSIVE", "wrong size"] }, summary: "" });
    expect(lead.objections).toEqual(["too expensive", "wrong size"]);
    expect(r.appendedLists.objections).toBe(1);
  });

  it("appends summary to lead.notes once", () => {
    const lead = { id: "L" };
    mergeIntoLead(lead, { fields: {}, lists: {}, summary: "asked about pricing" });
    expect(lead.notes).toMatch(/asked about pricing/);
    // Repeating the same extraction shouldn't double-append.
    mergeIntoLead(lead, { fields: {}, lists: {}, summary: "asked about pricing" });
    const occurrences = (lead.notes.match(/asked about pricing/g) || []).length;
    expect(occurrences).toBe(1);
  });

  it("stamps lastEnrichmentAt only when something changed", () => {
    const lead = { id: "L", email: "a@x.com" };
    const r = mergeIntoLead(lead, { fields: { email: "b@x.com" }, lists: {}, summary: "" });
    expect(r.changedFields).toEqual([]);
    expect(lead.lastEnrichmentAt).toBeUndefined();

    const lead2 = { id: "L" };
    mergeIntoLead(lead2, { fields: { title: "VP" }, lists: {}, summary: "" });
    expect(lead2.lastEnrichmentAt).toBeTruthy();
  });

  it("returns empty result for null lead", () => {
    const r = mergeIntoLead(null, { fields: { email: "x@y.com" }, lists: {}, summary: "" });
    expect(r.changedFields).toEqual([]);
  });
});

describe("extract (regex layer only when AI disabled)", () => {
  let prevFlag;
  beforeEach(() => { prevFlag = process.env.EXTRACT_FACTS_AI; delete process.env.EXTRACT_FACTS_AI; });
  afterEach(() => { if (prevFlag !== undefined) process.env.EXTRACT_FACTS_AI = prevFlag; });

  it("aiEnabled is false without flag", () => {
    expect(aiEnabled()).toBe(false);
  });

  it("returns regex-only result when AI off", async () => {
    const r = await extract("My email is bob@x.com");
    expect(r.fields.email).toBe("bob@x.com");
    expect(r.summary).toMatch(/regex:/);
  });
});
