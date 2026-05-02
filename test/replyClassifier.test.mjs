import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { classifyReply, isOptOut } = require("../src/replyClassifier");

describe("classifyReply - opt-out (TCPA-required)", () => {
  for (const text of ["STOP", "stop", "Stop please", "Please STOP texting me", "unsubscribe", "QUIT", "End", "STOPALL", "cancel", "REVOKE"]) {
    it(`opts out on "${text}"`, () => {
      expect(classifyReply(text).intent).toBe("opt_out");
      expect(isOptOut(text)).toBe(true);
    });
  }
});

describe("classifyReply - interested", () => {
  for (const text of ["YES", "yes", "Yes please", "Y", "sure", "OK", "interested", "yeah", "sounds good", "tell me more", "Let's chat", "Yes, I'm interested!"]) {
    it(`marks "${text}" as interested`, () => {
      expect(classifyReply(text).intent).toBe("interested");
    });
  }
});

describe("classifyReply - declined", () => {
  for (const text of ["No", "no thanks", "Not interested", "nope", "wrong number", "skip", "not now"]) {
    it(`marks "${text}" as declined`, () => {
      expect(classifyReply(text).intent).toBe("declined");
    });
  }
});

describe("classifyReply - unknown", () => {
  for (const text of ["", "what is this", "call me at 5pm", "who?"]) {
    it(`returns unknown for "${text}"`, () => {
      expect(classifyReply(text).intent).toBe("unknown");
    });
  }
});

describe("classifyReply - precedence", () => {
  it("opt-out beats positive sentiment in same message", () => {
    expect(classifyReply("Yes but actually stop").intent).toBe("opt_out");
  });

  it("'no thanks' is declined, not positive 'thanks'", () => {
    expect(classifyReply("no thanks").intent).toBe("declined");
  });
});
