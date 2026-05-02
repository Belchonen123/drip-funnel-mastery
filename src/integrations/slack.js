// Slack incoming-webhook notifications.
//
// Set SLACK_WEBHOOK_URL to a channel webhook (https://hooks.slack.com/...)
// to get pinged on hot replies, opt-outs, and declined replies. Disabled
// when the env var is unset. Failures are swallowed so a Slack outage can
// never block a CRM write.

const { httpJson } = require("../providerClients");

const COLORS = {
  hot: "#16a34a",       // green
  declined: "#94a3b8",  // gray
  opt_out: "#dc2626"    // red
};

function isEnabled() {
  return Boolean(String(process.env.SLACK_WEBHOOK_URL || "").trim());
}

function intentLabel(intent) {
  if (intent === "interested") return "🔥 Hot reply";
  if (intent === "declined") return "🥶 Declined";
  if (intent === "opt_out") return "🚫 Opted out";
  return "📨 Reply";
}

function intentColor(intent) {
  if (intent === "interested") return COLORS.hot;
  if (intent === "declined") return COLORS.declined;
  if (intent === "opt_out") return COLORS.opt_out;
  return "#2563eb";
}

/**
 * Notify Slack about a classified inbound reply. Returns
 * { delivered: bool, statusCode?: number }. Never throws.
 *
 * @param {{
 *   intent: string,
 *   channel: string,
 *   lead?: { name?: string, company?: string, email?: string, phone?: string },
 *   campaign?: { name?: string },
 *   message?: string
 * }} args
 */
async function notifyReply(args) {
  if (!isEnabled()) return { delivered: false, reason: "no SLACK_WEBHOOK_URL" };
  const url = String(process.env.SLACK_WEBHOOK_URL).trim();
  const lead = args.lead || {};
  const campaign = args.campaign || {};
  const headline = `${intentLabel(args.intent)} from *${lead.name || "(unknown lead)"}*${lead.company ? ` at ${lead.company}` : ""}`;
  const fields = [];
  if (campaign.name) fields.push({ title: "Campaign", value: campaign.name, short: true });
  fields.push({ title: "Channel", value: args.channel || "?", short: true });
  if (lead.email) fields.push({ title: "Email", value: lead.email, short: true });
  if (lead.phone) fields.push({ title: "Phone", value: lead.phone, short: true });

  const body = {
    text: headline,
    attachments: [{
      color: intentColor(args.intent),
      fallback: headline,
      title: headline,
      text: args.message ? `> ${String(args.message).slice(0, 500)}` : undefined,
      fields,
      mrkdwn_in: ["text", "title"]
    }]
  };

  try {
    const result = await httpJson(url, { method: "POST", body, timeoutMs: 5000 });
    return { delivered: result.ok, statusCode: result.statusCode };
  } catch (error) {
    console.error("slack notify failed", error.message);
    return { delivered: false, error: error.message };
  }
}

module.exports = { isEnabled, notifyReply };
