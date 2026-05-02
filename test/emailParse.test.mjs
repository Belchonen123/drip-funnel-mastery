import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { cleanInboundEmail, htmlToText, stripQuotedHistory } = require("../src/emailParse");

describe("htmlToText", () => {
  it("strips simple tags and decodes entities", () => {
    const out = htmlToText("<p>Hello &amp; <b>world</b>&nbsp;!</p>");
    expect(out).toBe("Hello & world !");
  });

  it("removes <style> and <script> blocks entirely", () => {
    const out = htmlToText("<style>body{color:red}</style><p>Hi</p><script>alert(1)</script>");
    expect(out).toBe("Hi");
    expect(out).not.toContain("alert");
    expect(out).not.toContain("color");
  });

  it("turns block-level closes into newlines", () => {
    const out = htmlToText("<div>a</div><div>b</div><br>c");
    expect(out.split("\n").map((s) => s.trim()).filter(Boolean)).toEqual(["a", "b", "c"]);
  });
});

describe("stripQuotedHistory", () => {
  it("drops the Gmail-style 'On ... wrote:' tail", () => {
    const input = [
      "Yes, that works for me.",
      "",
      "On Mon, Jan 5, 2026 at 3:14 PM, Acme <sales@acme.com> wrote:",
      "> Hi Ada, can we book a call?",
      "> Sales team"
    ].join("\n");
    expect(stripQuotedHistory(input)).toBe("Yes, that works for me.");
  });

  it("drops Outlook 'Original Message' divider", () => {
    const input = "Sounds good.\n\n-----Original Message-----\nFrom: x\nSent: y";
    expect(stripQuotedHistory(input)).toBe("Sounds good.");
  });

  it("drops the From: header block", () => {
    const input = "Yes please.\n\nFrom: Sales <s@acme.com>\nTo: ada@x.com\nSubject: Re: hi";
    expect(stripQuotedHistory(input)).toBe("Yes please.");
  });

  it("drops trailing > quoted lines without a header", () => {
    const input = "STOP\n\n> previous message\n> more quoted";
    expect(stripQuotedHistory(input)).toBe("STOP");
  });

  it("drops the standard signature delimiter and everything after", () => {
    const input = "Hi!\n\n-- \nAda Lovelace\nFounder";
    expect(stripQuotedHistory(input)).toBe("Hi!");
  });

  it("returns empty string on empty input", () => {
    expect(stripQuotedHistory("")).toBe("");
  });
});

describe("cleanInboundEmail", () => {
  it("prefers text over html when both are present", () => {
    const out = cleanInboundEmail({ text: "Yes please", html: "<p>Yes <i>please</i></p>" });
    expect(out).toBe("Yes please");
  });

  it("falls back to stripped html when text is missing", () => {
    const out = cleanInboundEmail({ text: "", html: "<p>Sounds <b>good</b></p>" });
    expect(out).toContain("Sounds");
    expect(out).toContain("good");
    expect(out).not.toContain("<");
  });

  it("strips quoted history and HTML in the same pass", () => {
    const html = "<p>Yes please.</p><p>On Jan 5, 2026 at 3:14 PM, Sales wrote:</p><p>&gt; old message</p>";
    const out = cleanInboundEmail({ html });
    expect(out.toLowerCase()).toContain("yes please");
    expect(out.toLowerCase()).not.toContain("sales wrote");
    expect(out.toLowerCase()).not.toContain("old message");
  });

  it("caps output to 10000 chars", () => {
    const out = cleanInboundEmail({ text: "a".repeat(20000) });
    expect(out.length).toBe(10000);
  });
});
