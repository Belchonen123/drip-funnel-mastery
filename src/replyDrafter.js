// Reply drafter for the human inbox.
//
// Given a lead + channel + conversation context, asks Claude for THREE
// alternative reply drafts in different angles so the operator can pick
// one and edit. Reuses the rich-context blocks from src/aiResponder.

const { askClaudeJson } = require("./claudeJson");
const aiResponder = require("./aiResponder");

const ANGLES = [
  { id: "direct", label: "Direct", instruction: "Short and direct. State the next step clearly. Under 2 sentences." },
  { id: "warm", label: "Warm", instruction: "Friendly, conversational. Acknowledge what they said. Use their first name." },
  { id: "discovery", label: "Discovery", instruction: "Lead with a thoughtful question that uncovers timing, pain, or budget. Don't pitch." }
];

function isEnabled() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/**
 * Generate three reply drafts.
 *
 * @param {{
 *   db: object,
 *   lead: object,
 *   campaign?: object,
 *   channel: "sms" | "email",
 *   replyToText?: string,
 *   inboundSubject?: string
 * }} args
 * @returns {Promise<{
 *   ok: boolean,
 *   reason?: string,
 *   drafts?: Array<{ angle: string, label: string, subject?: string, body: string }>
 * }>}
 */
async function draftReplies({ db, lead, campaign, channel, replyToText = "", inboundSubject = "" }) {
  if (!isEnabled()) return { ok: false, reason: "ANTHROPIC_API_KEY not set" };
  if (!lead) return { ok: false, reason: "no lead" };
  if (channel !== "sms" && channel !== "email") return { ok: false, reason: "channel must be sms or email" };

  const facts = aiResponder.leadFactsBlock(lead);
  const cmp = aiResponder.campaignBlock(campaign);
  const history = aiResponder.recentConversation(db, lead.id);
  const callSummaries = aiResponder.recentCallSummaries(db, lead.id);

  const channelHint = channel === "sms"
    ? "Each SMS draft must be plain text under 320 chars. No markdown, no links unless absolutely needed."
    : "Each email draft is body text + optional subject. Keep paragraphs short. No markdown formatting tokens.";

  const angles = ANGLES.map((a) => `  - ${a.id} (${a.label}): ${a.instruction}`).join("\n");

  const prompt = [
    "You are drafting THREE reply alternatives for a sales rep to choose from.",
    "Return ONLY a JSON object with key 'drafts': an array of three objects.",
    "Each draft: { angle: \"direct\"|\"warm\"|\"discovery\", body: string" + (channel === "email" ? ", subject?: string" : "") + " }",
    "",
    "ANGLES (use exactly these three, one each):",
    angles,
    "",
    channelHint,
    "Match the campaign tone. Reference specific facts the system has learned about this lead when natural.",
    "Be human. Don't write \"I hope this email finds you well.\" Don't repeat the lead's words back to them.",
    "Never promise specific prices, contracts, or dates the system can't verify.",
    "",
    "=== CAMPAIGN CONTEXT ===",
    cmp,
    "",
    "=== WHAT WE KNOW ABOUT THIS LEAD ===",
    facts || "(no facts learned yet)",
    "",
    callSummaries ? `=== PAST CALL SUMMARIES ===\n${callSummaries}\n` : "",
    "=== RECENT CONVERSATION ===",
    history || "(no prior conversation)",
    "",
    replyToText ? `=== INBOUND MESSAGE TO REPLY TO ===\n${String(replyToText).slice(0, 1500)}` : "=== NO SPECIFIC INBOUND — DRAFT A FRESH OUTREACH ===",
    inboundSubject ? `\nInbound subject (for thread): ${inboundSubject}` : ""
  ].filter(Boolean).join("\n");

  const parsed = await askClaudeJson(prompt, { maxTokens: 1200, temperature: 0.7, timeoutMs: 18000 });
  if (!parsed || !Array.isArray(parsed.drafts)) return { ok: false, reason: "claude returned no drafts" };

  // Normalize + label.
  const drafts = parsed.drafts
    .filter((d) => d && typeof d === "object" && d.body)
    .map((d) => {
      const angle = ANGLES.find((a) => a.id === d.angle) || ANGLES[0];
      return {
        angle: angle.id,
        label: angle.label,
        subject: channel === "email" ? String(d.subject || "").slice(0, 200) : undefined,
        body: String(d.body).slice(0, channel === "sms" ? 320 : 4000)
      };
    });

  if (!drafts.length) return { ok: false, reason: "no usable drafts" };
  return { ok: true, drafts };
}

module.exports = { draftReplies, isEnabled, ANGLES };
