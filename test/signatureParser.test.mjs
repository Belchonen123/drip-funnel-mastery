import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseSignature, toExtraction, findSignatureStart } = require("../src/signatureParser");

describe("findSignatureStart", () => {
  it("finds the line after a -- delimiter", () => {
    const lines = ["Body line", "More body", "-- ", "Ada Lovelace", "VP Marketing"];
    expect(findSignatureStart(lines)).toBe(3);
  });

  it("finds the line after a closer like 'Best,'", () => {
    const lines = ["Yes that works.", "", "Best,", "Ada", "VP at Acme"];
    expect(findSignatureStart(lines)).toBe(3);
  });

  it("returns -1 when no signature markers", () => {
    expect(findSignatureStart(["Just body text", "More body."])).toBe(-1);
  });
});

describe("parseSignature - real-world signatures", () => {
  it("parses a Gmail-style signature with delimiter", () => {
    const text = [
      "Yes, Tuesday at 3pm works great.",
      "",
      "Best,",
      "Ada Lovelace",
      "VP Marketing, Acme Inc",
      "ada@acme.com | (555) 123-4567",
      "https://www.linkedin.com/in/adalovelace"
    ].join("\n");
    const sig = parseSignature(text);
    expect(sig.name).toBe("Ada Lovelace");
    expect(sig.title).toBe("VP Marketing");
    expect(sig.company).toBe("Acme Inc");
    expect(sig.email).toBe("ada@acme.com");
    expect(sig.phone).toMatch(/555/);
    expect(sig.linkedin).toMatch(/linkedin\.com\/in\/adalovelace/);
  });

  it("parses with the standard '-- ' delimiter", () => {
    const text = [
      "Yes please.",
      "",
      "-- ",
      "Bob Smith",
      "Founder at Beta Co",
      "bob@beta.co"
    ].join("\n");
    const sig = parseSignature(text);
    expect(sig.name).toBe("Bob Smith");
    expect(sig.title).toBe("Founder");
    expect(sig.company).toBe("Beta Co");
    expect(sig.email).toBe("bob@beta.co");
  });

  it("handles 'Title | Company' separator", () => {
    const text = "Thanks!\n\nThanks,\nAda Lovelace\nDirector | Acme\nada@acme.com";
    const sig = parseSignature(text);
    expect(sig.title).toBe("Director");
    expect(sig.company).toBe("Acme");
  });

  it("returns {} when no signature is detectable", () => {
    expect(parseSignature("Just one short line.")).toEqual({});
    expect(parseSignature("")).toEqual({});
  });

  it("ignores prose-like long lines after a closer", () => {
    const text = "Got it.\n\nThanks,\nThis is just a long sentence not a name actually we should chat next week about this.";
    const sig = parseSignature(text);
    expect(sig.name).toBeUndefined();
  });
});

describe("toExtraction", () => {
  it("wraps in extractor-compatible shape", () => {
    const out = toExtraction({ name: "Ada", company: "Acme" });
    expect(out.fields.name).toBe("Ada");
    expect(out.fields.company).toBe("Acme");
    expect(out.lists).toEqual({});
    expect(out.summary).toMatch(/signature:/);
  });

  it("returns empty shape on empty input", () => {
    const out = toExtraction({});
    expect(out.fields).toEqual({});
    expect(out.summary).toBe("");
  });
});
