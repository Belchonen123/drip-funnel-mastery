// Multi-turn AI auto-responder.
//
// When a lead replies with intent=unknown (or asks a question), this asks
// Claude to draft a short reply and indicate whether to (a) auto-send and
// keep the conversation going, or (b) hand off to a human.
//
// Hard guardrails:
// - opt-out / interested / declined intents NEVER trigger an AI response.
//   Those go to the existing branching/suppression logic.
// - Per-lead turn cap (AI_MAX_TURNS_PER_LEAD, default 4) prevents loops.
// - Disabled unless AI_AUTORESPONDER=1 AND ANTHROPIC_API_KEY is set.

const { httpJson } = require("./providerClients");

const DEFAULT_MAX_TURNS = 4;

function maxTurns() {
  const n = Number(process.env.AI_MAX_TURNS_PER_LEAD || DEFAULT_MAX_TURNS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_TURNS;
}

function isEnabled() {
  return process.env.AI_AUTORESPONDER === "1" && Boolean(process.env.ANTHROPIC_API_KEY);
}

/**
 * Count how many AI auto-responses have already gone out for this lead in
 * this campaign. We tag those with provider="ai_responder" so the count is
 * cheap.
 */
function countAiTurns(db, leadId) {
  return (db.activities || []).reduce((n, a) => (
    a.leadId === leadId && a.provider === "ai_responder" ? n + 1 : n
  ), 0);
}

function recentConversation(db, leadId, max = 10) {
  return (db.activities || [])
    .filter((a) => a.leadId === leadId)
    .filter((a) => ["sent", "received", "started"].includes(a.status) || a.provider === "ai_responder")
    .slice(0, max)
    .reverse() // oldest -> newest within this slice
    .map((a) => {
      const direction = a.status === "received" ? "lead" : "us";
      const text = String(a.body || a.detail || "").slice(0, 400);
      return `[${direction}/${a.channel}] ${text}`;
    })
    .join("\n");
}

/**
 * Ask Claude what to do. Returns:
 *   { action: "send" | "handoff" | "stay_silent", message?: string, reason: string }
 */
async function askClaude({ lead, campaign, replyText, history }) {
  const prompt = [
    "You are a sales assistant deciding how to respond to an inbound message from a lead.",
    "Return ONLY a JSON object with keys: action, message, reason.",
    "action must be one of:",
    "  - \"send\"        - safe to auto-reply with `message` (use SHORT, helpful, plain text; under 320 chars for SMS)",
    "  - \"handoff\"     - escalate to human, do NOT send anything",
    "  - \"stay_silent\" - acknowledge but don't reply right now",
    "Use \"send\" only when the reply is genuinely answerable without commitments (questions about timing, basic offer, scheduling).",
    "Use \"handoff\" when the lead asks for pricing, custom terms, contracts, integrations, or anything sensitive.",
    "Use \"stay_silent\" for emoji-only / ambiguous one-word noise.",
    "NEVER make promises about price, delivery, or contracts.",
    "NEVER ask for sensitive data.",
    "NEVER mention that this is a drip, campaign, funnel, CRM workflow, automation, sequence, bot, AI system, or generated reply.",
    "Write as a helpful human follow-up about the offer, not as software explaining itself.",
    "",
    `Outreach goal: ${(campaign && campaign.goal) || ""}`,
    `Offer: ${(campaign && campaign.offer) || ""}`,
    `Lead: ${(lead && lead.name) || ""}${lead && lead.company ? ` at ${lead.company}` : ""}`,
    "",
    "Recent conversation (oldest first):",
    history || "(no prior conversation)",
    "",
    `New inbound message: ${String(replyText || "").slice(0, 500)}`
  ].join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
      max_tokens: 400,
      temperature: 0.4,
      messages: [{ role: "user", content: prompt }]
    },
    timeoutMs: 15000
  });

  if (!result.ok) return { action: "handoff", reason: `claude error: ${result.statusCode}` };
  const text = (result.json.content || []).map((p) => p.text || "").join("").trim();
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return { action: "handoff", reason: "no JSON" };
  let parsed;
  try { parsed = JSON.parse(match[0]); } catch { return { action: "handoff", reason: "bad JSON" }; }
  const action = ["send", "handoff", "stay_silent"].includes(parsed.action) ? parsed.action : "handoff";
  const message = String(parsed.message || "").trim().slice(0, 600);
  const reason = String(parsed.reason || "").slice(0, 240);
  if (action === "send" && !message) return { action: "handoff", reason: "send chosen but no message" };
  return { action, message, reason };
}

/**
 * Top-level: decide + (maybe) send. Returns a result object the caller can
 * log. Always returns; never throws.
 */
function lastOutboundEmailSubject(db, leadId) {
  const acts = (db.activities || []).filter((a) => (
    a.leadId === leadId && a.channel === "email" && a.subject &&
    ["sent", "started"].includes(a.status)
  ));
  return acts.length ? acts[0].subject : "";
}

function buildReplySubject({ inboundSubject, lastSubject, campaignName }) {
  const base = String(inboundSubject || lastSubject || campaignName || "Following up").trim();
  const cleaned = base.replace(/^\s*(re|fwd?):\s*/i, "").trim();
  return `Re: ${cleaned || "your message"}`.slice(0, 200);
}

async function maybeRespond({ db, lead, campaign, channel, replyText, sendSms, sendEmail, inboundSubject = "" }) {
  if (!isEnabled()) return { action: "skipped", reason: "AI_AUTORESPONDER not enabled (set AI_AUTORESPONDER=1 + ANTHROPIC_API_KEY)" };
  if (!lead) return { action: "skipped", reason: "no lead match (inbound from unknown number/email)" };
  if (channel !== "sms" && channel !== "email") return { action: "skipped", reason: `channel ${channel} not supported` };

  // Synthesize a stub campaign if the lead has none - AI can still reply
  // sensibly with just the lead context. Better than silently skipping.
  const effectiveCampaign = campaign || {
    name: "Direct conversation",
    goal: "have a helpful conversation and book a next step if appropriate",
    offer: "",
    tone: "warm and professional"
  };

  const turns = countAiTurns(db, lead.id);
  if (turns >= maxTurns()) return { action: "handoff", reason: `turn cap reached (${turns}/${maxTurns()})` };

  const history = recentConversation(db, lead.id);
  let decision;
  try {
    decision = await askClaude({ lead, campaign: effectiveCampaign, replyText, history });
  } catch (error) {
    return { action: "handoff", reason: `claude exception: ${error.message}` };
  }

  if (decision.action !== "send") return decision;

  // Build the outgoing step. For email, compute a "Re: ..." subject so the
  // reply lands in the right thread and doesn't look like a generic auto-msg.
  const step = { channel, body: decision.message, title: "AI auto-response" };
  if (channel === "email") {
    step.subject = buildReplySubject({
      inboundSubject,
      lastSubject: lastOutboundEmailSubject(db, lead.id),
      campaignName: effectiveCampaign.name
    });
  }

  let result;
  try {
    result = channel === "sms"
      ? await sendSms({ campaign: effectiveCampaign, lead, step })
      : await sendEmail({ campaign: effectiveCampaign, lead, step });
  } catch (error) {
    return { action: "handoff", reason: `send threw: ${error.message}` };
  }
  return {
    action: "send",
    message: decision.message,
    reason: decision.reason,
    subject: step.subject,
    sendStatus: result && result.status,
    sendDetail: result && result.detail,
    providerId: result && result.id
  };
}

function status() {
  const flag = String(process.env.AI_AUTORESPONDER || "").trim();
  const hasKey = Boolean(String(process.env.ANTHROPIC_API_KEY || "").trim());
  const enabled = isEnabled();
  return {
    enabled,
    flagSet: flag === "1",
    flagValue: flag || "(unset)",
    anthropicKeySet: hasKey,
    maxTurnsPerLead: maxTurns(),
    note: enabled
      ? "Active. Fires only on intent=unknown SMS/email replies; opt_out/interested/declined go to branching."
      : !flag ? "Disabled - set AI_AUTORESPONDER=1"
      : flag !== "1" ? `Disabled - AI_AUTORESPONDER is "${flag}", must be exactly "1"`
      : !hasKey ? "Disabled - ANTHROPIC_API_KEY not set"
      : "Disabled (unknown reason)"
  };
}

module.exports = { maybeRespond, isEnabled, countAiTurns, recentConversation, status, buildReplySubject, lastOutboundEmailSubject };
