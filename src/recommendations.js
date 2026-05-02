// Per-campaign performance recommendations.
//
// Two layers:
//   1. Statistical (always-on): identifies under-performing touches, dead
//      channels, and opt-out spikes via simple thresholds. Never calls Claude.
//   2. AI narrative (optional): when ANTHROPIC_API_KEY is set, asks Claude
//      to summarise the stat findings into prioritised, actionable advice.
//
// Output shape:
//   {
//     summary: string,                       // one-liner overview
//     stats: { delivered, replied, optedOut, replyRate, optOutRate },
//     touches: [
//       { stepIndex, channel, sent, replied, replyRate, severity, message }
//     ],
//     warnings: [{ severity, message }],
//     aiAdvice: string | null
//   }

const { httpJson } = require("./providerClients");

const RATES = {
  goodReplyRate: 0.20,    // 20%+ -> healthy
  warnReplyRate: 0.05,    // <5%  -> warn
  alarmOptOutRate: 0.05,  // 5%+  -> alarm
  warnOptOutRate: 0.02    // 2-5% -> warn
};

function bucket(activities, status) {
  return activities.filter((a) => a.status === status).length;
}

function aiEnabled() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

function statsForCampaign(db, campaignId) {
  const campaign = (db.campaigns || []).find((c) => c.id === campaignId);
  if (!campaign) return null;
  const acts = (db.activities || []).filter((a) => a.campaignId === campaignId);
  const delivered = ["sent", "started", "ended", "registered"].reduce((s, k) => s + bucket(acts, k), 0);
  const replied = bucket(acts, "received");
  const optedOut = (db.leads || []).filter((l) => l.optedOut && acts.some((a) => a.leadId === l.id)).length;
  const totalLeads = new Set(acts.map((a) => a.leadId).filter(Boolean)).size;
  const replyRate = delivered ? replied / delivered : 0;
  const optOutRate = totalLeads ? optedOut / totalLeads : 0;
  return { campaign, acts, delivered, replied, optedOut, totalLeads, replyRate, optOutRate };
}

function perTouchStats({ campaign, acts }) {
  const steps = Array.isArray(campaign.steps) ? campaign.steps : [];
  // Build a quick "outbound activity id -> step index" lookup so we can
  // count attributed replies precisely (PR #26).
  const outboundIdToStep = {};
  const outbounds = acts.filter((a) => (
    ["sent", "started", "ended", "registered"].includes(a.status) && a.id
  ));
  for (const out of outbounds) {
    const idx = steps.findIndex((s) => s.channel === out.channel && String(s.when || "") === String(out.scheduledFor || ""));
    if (idx >= 0) outboundIdToStep[out.id] = idx;
  }
  // Count replies attributed to each step via activity.replyToActivityId.
  const repliedByStep = new Array(steps.length).fill(0);
  for (const a of acts) {
    if (a.status !== "received") continue;
    if (!a.replyToActivityId) continue;
    const idx = outboundIdToStep[a.replyToActivityId];
    if (idx !== undefined) repliedByStep[idx] += 1;
  }
  return steps.map((step, i) => {
    const sent = acts.filter((a) =>
      a.channel === step.channel &&
      ["sent", "started", "ended", "registered"].includes(a.status) &&
      String(a.scheduledFor || "") === String(step.when || "")
    ).length;
    const replied = repliedByStep[i] || 0;
    return {
      stepIndex: i,
      channel: step.channel,
      title: step.title || `${step.channel} touch`,
      sent,
      replied,
      conversionRate: sent ? replied / sent : 0
    };
  });
}

function deriveWarnings(stats) {
  const warnings = [];
  if (stats.totalLeads === 0) {
    warnings.push({ severity: "info", message: "No leads have entered this campaign yet." });
    return warnings;
  }
  if (stats.delivered === 0) {
    warnings.push({ severity: "warn", message: "Nothing has been delivered yet — provider issue or all leads paused." });
  }
  if (stats.optOutRate >= RATES.alarmOptOutRate) {
    warnings.push({ severity: "alarm", message: `Opt-out rate is ${Math.round(stats.optOutRate * 100)}% (target <2%). Tone or frequency may be off — review the first-wave SMS.` });
  } else if (stats.optOutRate >= RATES.warnOptOutRate) {
    warnings.push({ severity: "warn", message: `Opt-out rate ${Math.round(stats.optOutRate * 100)}% is creeping up — keep an eye on it.` });
  }
  if (stats.delivered > 20 && stats.replyRate < RATES.warnReplyRate) {
    warnings.push({ severity: "warn", message: `Reply rate ${Math.round(stats.replyRate * 100)}% on ${stats.delivered} touches is low. Try regenerating the early SMS/email opener.` });
  }
  if (stats.delivered > 20 && stats.replyRate >= RATES.goodReplyRate) {
    warnings.push({ severity: "info", message: `Healthy reply rate ${Math.round(stats.replyRate * 100)}%. Keep this campaign running.` });
  }
  return warnings;
}

async function aiNarrative({ campaign, stats, touches, warnings }) {
  if (!aiEnabled()) return null;
  const prompt = [
    "You are a B2B campaign analyst. Read these stats and return ONE short paragraph (3 sentences max)",
    "of prioritised, actionable advice. No preamble, no bullet points, no markdown.",
    "Be specific about which touch or channel to change.",
    "",
    `Campaign: ${campaign.name || ""} (goal: ${campaign.goal || ""})`,
    `Audience: ${campaign.audience || ""} | Offer: ${campaign.offer || ""}`,
    "",
    `Stats: ${stats.delivered} delivered, ${stats.replied} replies (${Math.round(stats.replyRate * 100)}%), ${stats.optedOut} opt-outs (${Math.round(stats.optOutRate * 100)}%) across ${stats.totalLeads} leads.`,
    "",
    "Touches:",
    touches.map((t) => `  #${t.stepIndex + 1} ${t.channel} "${t.title}" — sent ${t.sent}`).join("\n"),
    "",
    "Existing warnings:",
    warnings.map((w) => `  [${w.severity}] ${w.message}`).join("\n") || "  (none)"
  ].join("\n");

  const result = await httpJson("https://api.anthropic.com/v1/messages", {
    headers: {
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: {
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
      max_tokens: 280,
      temperature: 0.3,
      messages: [{ role: "user", content: prompt }]
    },
    timeoutMs: 10000
  });
  if (!result.ok) return null;
  const text = (result.json.content || []).map((p) => p.text || "").join("").trim();
  return text.slice(0, 800) || null;
}

async function recommend(db, campaignId) {
  const stats = statsForCampaign(db, campaignId);
  if (!stats) return { error: "campaign not found" };
  const touches = perTouchStats(stats);
  const warnings = deriveWarnings(stats);
  const aiAdvice = await aiNarrative({ campaign: stats.campaign, stats, touches, warnings });
  return {
    campaignId,
    campaignName: stats.campaign.name,
    summary: `${stats.delivered} sent · ${stats.replied} replies (${Math.round(stats.replyRate * 100)}%) · ${stats.optedOut} opt-outs`,
    stats: {
      delivered: stats.delivered,
      replied: stats.replied,
      optedOut: stats.optedOut,
      totalLeads: stats.totalLeads,
      replyRate: stats.replyRate,
      optOutRate: stats.optOutRate
    },
    touches,
    warnings,
    aiAdvice
  };
}

module.exports = { recommend, statsForCampaign, perTouchStats, deriveWarnings, RATES };
