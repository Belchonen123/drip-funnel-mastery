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

const { askClaudeJson } = require("./claudeJson");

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

// Pull every Retell call summary the system has captured for this lead.
// These often contain the most actionable context ("they asked about X").
function recentCallSummaries(db, leadId, max = 3) {
  return (db.activities || [])
    .filter((a) => a.leadId === leadId && a.channel === "call" && a.callSummary)
    .slice(0, max)
    .map((a) => `- ${String(a.callSummary).slice(0, 400)}`)
    .join("\n");
}

function leadFactsBlock(lead) {
  if (!lead) return "";
  const lines = [];
  if (lead.name) lines.push(`Name: ${lead.name}${lead.title ? `, ${lead.title}` : ""}${lead.company ? ` at ${lead.company}` : ""}`);
  if (lead.industry || lead.companySize) lines.push(`Industry: ${[lead.industry, lead.companySize ? `${lead.companySize} ppl` : ""].filter(Boolean).join(" / ")}`);
  if (lead.location || lead.timezone) lines.push(`Location: ${[lead.location, lead.timezone].filter(Boolean).join(" / ")}`);
  if (lead.bestTime) lines.push(`Best time to reach: ${lead.bestTime}`);
  if (lead.decisionTimeline) lines.push(`Decision timeline they mentioned: ${lead.decisionTimeline}`);
  if (lead.budget) lines.push(`Budget hint: ${lead.budget}`);
  if (Array.isArray(lead.objections) && lead.objections.length) lines.push(`Past objections: ${lead.objections.join("; ")}`);
  if (Array.isArray(lead.competitors) && lead.competitors.length) lines.push(`Competitors mentioned: ${lead.competitors.join(", ")}`);
  if (Array.isArray(lead.mentionedTopics) && lead.mentionedTopics.length) lines.push(`Topics they raised: ${lead.mentionedTopics.join(", ")}`);
  if (lead.aiStage) lines.push(`AI stage: ${lead.aiStage}${lead.aiIntent ? ` / intent: ${lead.aiIntent}` : ""}${lead.aiReason ? ` (${lead.aiReason})` : ""}`);
  if (lead.replySentiment) lines.push(`Last reply sentiment: ${lead.replySentiment}`);
  return lines.join("\n");
}

function campaignBlock(campaign) {
  if (!campaign) return "Campaign context: (none — direct conversation)";
  const lines = [`Campaign: ${campaign.name || ""}`];
  if (campaign.goal) lines.push(`Goal: ${campaign.goal}`);
  if (campaign.tone) lines.push(`Tone to use: ${campaign.tone}`);
  if (campaign.audience) lines.push(`Audience: ${campaign.audience}`);
  if (campaign.offer) lines.push(`Offer: ${campaign.offer}`);
  if (campaign.summary) lines.push(`Summary: ${String(campaign.summary).slice(0, 400)}`);
  if (campaign.description) lines.push(`Original brief: ${String(campaign.description).slice(0, 400)}`);
  if (campaign.bookingUrl || process.env.CALENDAR_BOOKING_URL) {
    lines.push(`Booking link (offer this when they want to schedule): ${campaign.bookingUrl || process.env.CALENDAR_BOOKING_URL}`);
  }
  return lines.join("\n");
}

/**
 * Ask Claude what to do. Returns:
 *   { action: "send" | "handoff" | "stay_silent", message?: string, reason: string }
 */
/**
 * Mode selector. Default "balanced" hands off when the question would need
 * commitments. "aggressive" tries harder to keep the conversation moving
 * (still safe — never promises specific pricing/contracts). "conservative"
 * is the original cautious behavior.
 */
function responderMode() {
  const m = String(process.env.AI_AUTORESPONDER_MODE || "balanced").toLowerCase();
  if (m === "aggressive" || m === "conservative" || m === "balanced") return m;
  return "balanced";
}

async function askClaude({ lead, campaign, replyText, history, callSummaries, mode }) {
  const facts = leadFactsBlock(lead);
  const cmp = campaignBlock(campaign);
  const channelHint = "SMS replies must stay under 320 chars and be plain text (no markdown, no links unless absolutely needed). Email replies can be a few short paragraphs.";

  const modeRules = mode === "aggressive" ? [
    "Try hard to ANSWER the lead's question and keep momentum.",
    "If they ask about scheduling, propose the booking link if available, or 1-2 specific time windows.",
    "If they ask about general approach / methodology / what we do — answer in your own words using the campaign offer + audience.",
    "Use \"handoff\" only for: explicit price quotes (specific dollar amounts), legal/contract terms, deep technical integration questions you cannot answer from context."
  ] : mode === "conservative" ? [
    "Be cautious. Use \"send\" only when the answer is genuinely safe and information-only.",
    "Use \"handoff\" for anything involving pricing, customization, integrations, scheduling specifics, or product details not literally in the offer."
  ] : [
    // balanced (default)
    "Use \"send\" when you can answer helpfully WITHOUT making commitments. Confirming general approach, sharing what's in the offer text, offering the booking link, asking a clarifying question — all fine.",
    "Use \"handoff\" when the lead asks for: specific price quotes, custom contract terms, integration/technical questions you can't confidently answer from the campaign context.",
    "Use \"stay_silent\" only for emoji-only or single-character noise."
  ];

  const prompt = [
    "You are an AI sales assistant. A lead just replied to one of your campaign touches. Decide how to respond.",
    "Return ONLY a JSON object with keys: action, message, reason.",
    "",
    "action must be one of:",
    "  \"send\"        - auto-reply with `message`",
    "  \"handoff\"     - escalate to a human, do NOT send anything",
    "  \"stay_silent\" - acknowledge internally but send nothing",
    "",
    "RULES (always):",
    "- " + modeRules.join("\n- "),
    "- " + channelHint,
    "- NEVER promise specific prices, delivery dates, or contractual terms.",
    "- NEVER ask for sensitive data (SSN, full credit card, passwords).",
    "- Match the campaign tone. Reference what the lead has already told us when natural.",
    "- Be human. No corporate jargon. No \"I hope this email finds you well.\"",
    "",
    "=== CAMPAIGN CONTEXT ===",
    cmp,
    "",
    "=== WHAT WE KNOW ABOUT THIS LEAD ===",
    facts || "(no facts learned yet)",
    "",
    "=== RECENT CONVERSATION (oldest first) ===",
    history || "(no prior conversation)",
    "",
    callSummaries ? `=== PAST AI CALL SUMMARIES ===\n${callSummaries}\n` : "",
    "=== NEW INBOUND MESSAGE ===",
    String(replyText || "").slice(0, 1000)
  ].filter(Boolean).join("\n");

  const parsed = await askClaudeJson(prompt, { maxTokens: 500, temperature: 0.5, timeoutMs: 18000 });
  if (!parsed) return { action: "handoff", reason: "claude unavailable or returned no JSON" };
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
    const callSummaries = recentCallSummaries(db, lead.id);
    decision = await askClaude({
      lead, campaign: effectiveCampaign, replyText, history,
      callSummaries, mode: responderMode()
    });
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
    mode: responderMode(),
    note: enabled
      ? `Active in '${responderMode()}' mode. Fires on intent=unknown SMS/email replies; opt_out/interested/declined go to branching.`
      : !flag ? "Disabled - set AI_AUTORESPONDER=1"
      : flag !== "1" ? `Disabled - AI_AUTORESPONDER is "${flag}", must be exactly "1"`
      : !hasKey ? "Disabled - ANTHROPIC_API_KEY not set"
      : "Disabled (unknown reason)"
  };
}

module.exports = {
  maybeRespond, isEnabled, countAiTurns, recentConversation, status,
  buildReplySubject, lastOutboundEmailSubject,
  // Exposed for testing the context builders independently:
  leadFactsBlock, campaignBlock, recentCallSummaries, responderMode
};
