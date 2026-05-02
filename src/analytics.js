// Engagement analytics aggregator. Pure function — operates on a CRM dump.

function bucketStatus(status) {
  switch (status) {
    case "sent":
    case "started":
    case "ended":
    case "registered":
      return "delivered";
    case "received":
      return "replied";
    case "queued":
    case "waiting_email":
    case "paused_call_not_connected":
      return "queued";
    case "paused_optout":
    case "paused_replied_interested":
    case "paused_replied_declined":
    case "not_connected":
      return "paused";
    case "skipped":
      return "skipped";
    case "blocked":
    case "failed":
    case "failed_permanent":
      return "failed";
    default:
      return "other";
  }
}

function emptyChannelBuckets() {
  return {
    delivered: 0,
    replied: 0,
    queued: 0,
    paused: 0,
    skipped: 0,
    failed: 0,
    other: 0,
    total: 0
  };
}

function computeAnalytics(db) {
  const leads = Array.isArray(db.leads) ? db.leads : [];
  const campaigns = Array.isArray(db.campaigns) ? db.campaigns : [];
  const activities = Array.isArray(db.activities) ? db.activities : [];

  const totals = {
    leads: leads.length,
    campaigns: campaigns.length,
    optedOut: leads.filter((l) => l.optedOut).length,
    hotLeads: leads.filter((l) => l.stage === "Hot lead" || l.replySentiment === "interested").length,
    replied: leads.filter((l) => l.repliedAt).length
  };
  totals.replyRate = leads.length ? totals.replied / leads.length : 0;
  totals.optOutRate = leads.length ? totals.optedOut / leads.length : 0;

  const byChannel = { email: emptyChannelBuckets(), sms: emptyChannelBuckets(), call: emptyChannelBuckets() };
  const byCampaign = {};

  for (const activity of activities) {
    const channel = ["email", "sms", "call"].includes(activity.channel) ? activity.channel : null;
    const bucket = bucketStatus(activity.status);
    if (channel) {
      byChannel[channel][bucket] += 1;
      byChannel[channel].total += 1;
    }
    const cid = activity.campaignId || "_orphan";
    if (!byCampaign[cid]) byCampaign[cid] = { total: 0, delivered: 0, replied: 0, paused: 0, failed: 0 };
    byCampaign[cid].total += 1;
    if (bucket === "delivered" || bucket === "replied" || bucket === "paused" || bucket === "failed") {
      byCampaign[cid][bucket] += 1;
    }
  }

  const campaignSummary = campaigns.map((c) => {
    const stats = byCampaign[c.id] || { total: 0, delivered: 0, replied: 0, paused: 0, failed: 0 };
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      total: stats.total,
      delivered: stats.delivered,
      replied: stats.replied,
      paused: stats.paused,
      failed: stats.failed,
      conversionRate: stats.delivered ? stats.replied / stats.delivered : 0
    };
  });

  return { totals, byChannel, campaigns: campaignSummary };
}

module.exports = { computeAnalytics, bucketStatus };
