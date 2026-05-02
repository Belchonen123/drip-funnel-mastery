// Reply intent classification.
//
// Order matters: opt-out keywords are checked first because TCPA requires us
// to honor them no matter what else the message contains. Single-token
// classifiers run on the first word; multi-word phrases are checked before
// falling through to "unknown".

const OPT_OUT_TOKENS = new Set([
  "stop", "stopall", "unsubscribe", "end", "quit", "cancel", "revoke", "remove", "optout"
]);

const POSITIVE_TOKENS = new Set([
  "yes", "y", "yeah", "yep", "yup", "sure", "ok", "okay", "interested", "absolutely", "please", "go"
]);

const NEGATIVE_TOKENS = new Set([
  "no", "n", "nope", "nah", "skip", "later", "pass"
]);

const POSITIVE_PHRASES = [
  /\bsounds good\b/i,
  /\byes please\b/i,
  /\bi'?m interested\b/i,
  /\btell me more\b/i,
  /\blet'?s (chat|talk|do it)\b/i
];

const NEGATIVE_PHRASES = [
  /\bnot interested\b/i,
  /\bno thanks?\b/i,
  /\bnot now\b/i,
  /\bwrong number\b/i
];

function tokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function classifyReply(text) {
  const message = String(text || "").trim();
  if (!message) return { intent: "unknown", confidence: 0, reason: "empty" };

  const words = tokens(message);
  const wordSet = new Set(words);

  // 1. Opt-out — checked against ANY token (TCPA: STOP must work even mid-sentence).
  for (const token of OPT_OUT_TOKENS) {
    if (wordSet.has(token)) {
      return { intent: "opt_out", confidence: 1, reason: `opt-out keyword: ${token}` };
    }
  }

  // 2. Negative phrases first (so "no thanks" doesn't match positive "thanks").
  for (const pattern of NEGATIVE_PHRASES) {
    if (pattern.test(message)) return { intent: "declined", confidence: 0.85, reason: `negative phrase: ${pattern}` };
  }

  // 3. Positive phrases.
  for (const pattern of POSITIVE_PHRASES) {
    if (pattern.test(message)) return { intent: "interested", confidence: 0.85, reason: `positive phrase: ${pattern}` };
  }

  // 4. Single-token first-word check (handles "YES", "no.", "sure!").
  const first = words[0];
  if (first && POSITIVE_TOKENS.has(first)) {
    return { intent: "interested", confidence: 0.7, reason: `positive token: ${first}` };
  }
  if (first && NEGATIVE_TOKENS.has(first)) {
    return { intent: "declined", confidence: 0.7, reason: `negative token: ${first}` };
  }

  return { intent: "unknown", confidence: 0, reason: "no matching pattern" };
}

function isOptOut(text) {
  return classifyReply(text).intent === "opt_out";
}

module.exports = { classifyReply, isOptOut };
