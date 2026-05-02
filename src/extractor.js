// Information extraction from lead correspondence (SMS, email, call
// transcripts). Two layers:
//   1. Regex - always on, deterministic, $0. Pulls email, phone, URLs.
//   2. AI    - opt-in via EXTRACT_FACTS_AI=1 + ANTHROPIC_API_KEY. Returns
//              structured qualitative facts (title, timezone, best time,
//              decision timeline, budget hints, objections, competitors).
//
// Merge rules (mergeIntoLead):
//   - Scalar fields (email, phone, company, title, timezone, bestTime,
//     decisionTimeline, budget, location): set only if currently empty.
//     We never overwrite operator-edited values from a guess.
//   - List fields (objections, competitors, mentionedTopics, notes):
//     append-only with case-insensitive de-dupe.
//   - lead.notes: append the new note on a new line if not already present.
//
// Returned shape from extract():
//   {
//     fields:  { email?, phone?, company?, title?, ... },     // scalars
//     lists:   { objections?: string[], competitors?: string[], ... },
//     summary: "free-text one-liner of what was learned"
//   }

const { httpJson } = require("./providerClients");

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
// US-friendly: international "+1 (555) 123-4567", "555-123-4567",
// "(555) 123 4567", "5551234567" - all match.
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const URL_RE = /\bhttps?:\/\/[^\s)>"]+/i;
const COMPANY_HINT_RE = /\b(?:i'?m\s+(?:from|at|with)|i\s+(?:work\s+(?:at|for)|run|own))\s+([A-Z][\w&.,'\- ]{1,60})/i;
const TITLE_HINT_RE = /\b(?:i'?m\s+(?:the\s+|a\s+)?|i\s+work\s+as\s+(?:the\s+|a\s+)?)((?:vp|head|chief|director|founder|ceo|cto|cfo|coo|manager|lead|engineer|owner|president|principal|partner|specialist|consultant|analyst|architect)[\w\s&,/-]{0,60})/i;

function regexExtract(text) {
  const fields = {};
  const lists = {};
  const found = [];
  const t = String(text || "");

  const email = t.match(EMAIL_RE);
  if (email) { fields.email = email[0]; found.push(`email:${email[0]}`); }

  const phone = t.match(PHONE_RE);
  if (phone) { fields.phone = phone[0]; found.push(`phone:${phone[0]}`); }

  const url = t.match(URL_RE);
  if (url) { lists.mentionedUrls = [url[0]]; found.push(`url:${url[0]}`); }

  const company = t.match(COMPANY_HINT_RE);
  if (company && company[1]) {
    const c = company[1].replace(/[.,]+$/, "").trim();
    if (c.length >= 2 && c.length <= 80) { fields.company = c; found.push(`company:${c}`); }
  }

  const title = t.match(TITLE_HINT_RE);
  if (title && title[1]) {
    const v = title[1].replace(/[.,]+$/, "").trim();
    if (v.length >= 2 && v.length <= 80) { fields.title = v; found.push(`title:${v}`); }
  }

  return { fields, lists, summary: found.length ? `regex: ${found.join(", ")}` : "" };
}

function aiEnabled() {
  return process.env.EXTRACT_FACTS_AI === "1" && Boolean(process.env.ANTHROPIC_API_KEY);
}

/**
 * @param {string} text
 * @param {{ lead?: any, history?: string }} [ctx]
 */
async function aiExtract(text, { lead, history } = {}) {
  if (!aiEnabled()) return { fields: {}, lists: {}, summary: "" };
  const prompt = [
    "Extract structured facts about a sales lead from their inbound message.",
    "Return ONLY a JSON object. Omit keys when the message gives no signal - do NOT invent values.",
    "",
    "Allowed scalar keys (string): email, phone, company, title, timezone, bestTime, decisionTimeline, budget, location.",
    "Allowed list keys (array of short strings): objections, competitors, mentionedTopics.",
    "Allowed: a `summary` string (one short sentence).",
    "Allowed: `requestedCallback` object with EXACTLY these keys when (and only when) the lead asks to be called back at a specific time:",
    "  { \"whenIso\": ISO 8601 datetime in UTC, \"source\": short quote of what they wrote }",
    `Today is ${new Date().toISOString().slice(0, 10)} (UTC). When the lead says "Tuesday at 3pm ET" you must convert that to a concrete UTC ISO datetime in the future.`,
    "Use the lead's stated timezone when given; otherwise assume the lead is in America/New_York.",
    "Do NOT include requestedCallback for vague preferences like \"afternoons work better\" - that goes in bestTime instead.",
    "Only include requestedCallback when the lead explicitly asks for a callback at a specific date/time.",
    "",
    "Definitions:",
    "  bestTime         - when the lead said is best to reach them (\"weekday afternoons\", \"Tue 3pm ET\")",
    "  decisionTimeline - when they expect to decide (\"this quarter\", \"next year\", \"already evaluating\")",
    "  budget           - any budget hint, even rough (\"under $5k\", \"enterprise budget\", \"can't afford right now\")",
    "  objections       - reasons they pushed back (\"too expensive\", \"already use HubSpot\", \"wrong size\")",
    "  competitors      - other vendors they mentioned",
    "  mentionedTopics  - features/use-cases they brought up that we should reference next",
    "",
    `Existing lead context (do NOT repeat what's already known):`,
    `  name: ${lead && lead.name || ""}, company: ${lead && lead.company || ""}, title: ${lead && lead.title || ""}, email: ${lead && lead.email || ""}, phone: ${lead && lead.phone || ""}`,
    "",
    history ? `Recent conversation:\n${history}` : "",
    "",
    `New inbound message:\n${String(text || "").slice(0, 3000)}`
  ].filter(Boolean).join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
      max_tokens: 600,
      temperature: 0,
      messages: [{ role: "user", content: prompt }]
    },
    timeoutMs: 12000
  });
  if (!result.ok) return { fields: {}, lists: {}, summary: "" };
  const raw = (result.json.content || []).map((p) => p.text || "").join("").trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { fields: {}, lists: {}, summary: "" };
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch { return { fields: {}, lists: {}, summary: "" }; }

  const fields = {};
  for (const k of ["email", "phone", "company", "title", "timezone", "bestTime", "decisionTimeline", "budget", "location"]) {
    if (typeof parsed[k] === "string" && parsed[k].trim()) fields[k] = parsed[k].trim().slice(0, 240);
  }
  const lists = {};
  for (const k of ["objections", "competitors", "mentionedTopics"]) {
    if (Array.isArray(parsed[k])) {
      const cleaned = parsed[k].filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim().slice(0, 200));
      if (cleaned.length) lists[k] = cleaned;
    }
  }
  const out = { fields, lists, summary: typeof parsed.summary === "string" ? parsed.summary.slice(0, 280) : "" };
  if (parsed.requestedCallback && typeof parsed.requestedCallback === "object") {
    const w = String(parsed.requestedCallback.whenIso || "").trim();
    const s = String(parsed.requestedCallback.source || "").trim().slice(0, 200);
    if (w && !Number.isNaN(new Date(w).getTime())) {
      out.requestedCallback = { whenIso: w, source: s };
    }
  }
  return out;
}

/**
 * Run regex + (optional) AI extraction and combine. Regex always wins on
 * structured fields it can handle (email/phone) since they're deterministic;
 * AI fills the rest.
 */
async function extract(text, ctx = {}) {
  const r = regexExtract(text);
  const a = await aiExtract(text, ctx);
  const fields = { ...a.fields, ...r.fields }; // regex wins for overlap
  const lists = { ...a.lists };
  for (const k of Object.keys(r.lists)) {
    lists[k] = [...(lists[k] || []), ...r.lists[k]];
  }
  const summary = [r.summary, a.summary].filter(Boolean).join(" | ");
  const result = { fields, lists, summary };
  if (a.requestedCallback) result.requestedCallback = a.requestedCallback;
  return result;
}

function dedupeAppend(existing, incoming) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(out.map((v) => String(v).toLowerCase().trim()));
  for (const v of incoming || []) {
    const key = String(v).toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out;
}

/**
 * Apply extraction result to a lead. Mutates and returns
 * { changedFields: string[], appendedLists: Record<string, number> }.
 */
function mergeIntoLead(lead, extraction) {
  if (!lead || !extraction) return { changedFields: [], appendedLists: {} };
  const changedFields = [];
  const appendedLists = {};

  for (const [k, v] of Object.entries(extraction.fields || {})) {
    const current = String(lead[k] || "").trim();
    if (!current && v) { lead[k] = v; changedFields.push(k); }
  }

  for (const [k, vs] of Object.entries(extraction.lists || {})) {
    const before = (lead[k] || []).length;
    lead[k] = dedupeAppend(lead[k], vs);
    const added = lead[k].length - before;
    if (added > 0) appendedLists[k] = added;
  }

  if (extraction.summary) {
    const stamp = new Date().toISOString().slice(0, 10);
    const line = `[${stamp}] ${extraction.summary}`;
    const existingNotes = String(lead.notes || "");
    if (!existingNotes.includes(extraction.summary)) {
      lead.notes = existingNotes ? `${existingNotes}\n${line}` : line;
      changedFields.push("notes");
    }
  }

  if (changedFields.length || Object.keys(appendedLists).length) {
    lead.lastEnrichmentAt = new Date().toISOString();
  }
  return { changedFields, appendedLists };
}

module.exports = { extract, regexExtract, aiExtract, mergeIntoLead, aiEnabled };
