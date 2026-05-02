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

// Optional AI fallback: only invoked for "unknown" replies and only when an
// API key is available. Returns the regex result on any failure so the
// pipeline never blocks on AI.
/**
 * @param {string} text
 * @param {{ campaign?: any, lead?: any }} [ctx]
 */
async function classifyReplyWithAi(text, { campaign, lead } = {}) {
  const base = classifyReply(text);
  if (base.intent !== "unknown") return base;
  if (!process.env.ANTHROPIC_API_KEY) return base;

  const { httpJson } = require("./providerClients");
  const prompt = [
    "Classify the following inbound message from a sales lead.",
    "Return ONLY a JSON object: {\"intent\":\"opt_out|interested|declined|unknown\",\"confidence\":0..1,\"reason\":\"short\"}.",
    "opt_out = the lead wants to stop receiving messages.",
    "interested = the lead is open to continuing or learning more.",
    "declined = the lead is not interested but did not opt out.",
    "unknown = anything else (questions, scheduling notes, ambiguous).",
    "",
    `Campaign: ${(campaign && campaign.name) || ""}`,
    `Lead: ${(lead && lead.name) || ""}`,
    `Message: ${String(text || "").slice(0, 500)}`
  ].join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
      max_tokens: 200,
      temperature: 0,
      messages: [{ role: "user", content: prompt }]
    }
  });
  if (!result.ok) return base;
  const text2 = (result.json.content || []).map((p) => p.text || "").join("").trim();
  const match = text2.match(/\{[\s\S]*\}/);
  if (!match) return base;
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch { return base; }
  const intent = ["opt_out", "interested", "declined", "unknown"].includes(parsed.intent) ? parsed.intent : "unknown";
  const confidence = Number.isFinite(Number(parsed.confidence)) ? Math.max(0, Math.min(1, Number(parsed.confidence))) : 0.5;
  return { intent, confidence, reason: `ai: ${String(parsed.reason || "").slice(0, 120)}` };
}

module.exports = { classifyReply, classifyReplyWithAi, isOptOut };
