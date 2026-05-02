// Per-lead conversation thread.
//
// Renders the activity log as a chronological conversation: oldest first,
// each entry tagged with direction (us/lead/system) and a normalized type
// so a UI can render bubbles cleanly without re-classifying status strings.

const DIRECTION_BY_STATUS = {
  sent: "us",
  started: "us",
  ended: "us",
  registered: "us",
  received: "lead",
  failed: "us",
  failed_permanent: "us",
  blocked: "us",
  skipped: "us",
  not_connected: "us",
  queued: "us",
  waiting_email: "us",
  paused_optout: "system",
  paused_replied_interested: "system",
  paused_replied_declined: "system",
  paused_call_not_connected: "system",
  paused_campaign: "system",
  log: "system"
};

function direction(activity) {
  const explicit = DIRECTION_BY_STATUS[activity.status];
  if (explicit) return explicit;
  if (activity.provider === "ai_responder_log" || activity.provider === "extractor") return "system";
  if (activity.provider === "ai_responder") return "us"; // AI sent on our behalf
  return "us";
}

function normalizedType(activity) {
  if (activity.provider === "callback") return "callback";
  if (activity.provider === "callback_log") return "callback_scheduled";
  if (activity.provider === "extractor") return "enrichment";
  if (activity.provider === "ai_responder_log") return "ai_decision";
  if (activity.provider === "ai_responder") return "ai_response";
  if (activity.status === "received") return `inbound_${activity.channel || "unknown"}`;
  if (activity.status === "log") return "log";
  if (["sent", "started", "ended", "registered"].includes(activity.status)) {
    return `outbound_${activity.channel || "unknown"}`;
  }
  if (["failed", "failed_permanent", "blocked", "not_connected"].includes(activity.status)) {
    return `failed_${activity.channel || "unknown"}`;
  }
  if (String(activity.status || "").startsWith("paused")) return "paused";
  return activity.status || "unknown";
}

function entry(activity) {
  const e = {
    id: activity.id,
    direction: direction(activity),
    type: normalizedType(activity),
    channel: activity.channel || null,
    status: activity.status || null,
    title: activity.title || "",
    body: activity.body || "",
    subject: activity.subject || "",
    scheduledFor: activity.scheduledFor || "",
    detail: activity.detail || "",
    provider: activity.provider || null,
    providerId: activity.providerId || null,
    campaignId: activity.campaignId || null,
    replyToActivityId: activity.replyToActivityId || null,
    agentUsed: activity.agentUsed || null,
    agentSource: activity.agentSource || null,
    branch: activity.branch || null,
    variantIndex: typeof activity.variantIndex === "number" ? activity.variantIndex : null,
    dueAt: activity.dueAt || "",
    at: activity.lastAttemptAt || activity.lastSyncAt || activity.updatedAt || activity.createdAt || ""
  };
  // Call-specific artifacts (populated by syncRetellCallStatuses).
  if (activity.recordingUrl) e.recordingUrl = activity.recordingUrl;
  if (activity.callLogUrl) e.callLogUrl = activity.callLogUrl;
  if (activity.transcript) e.transcript = activity.transcript;
  if (Array.isArray(activity.transcriptTurns)) e.transcriptTurns = activity.transcriptTurns;
  if (activity.callSummary) e.callSummary = activity.callSummary;
  if (activity.userSentiment) e.userSentiment = activity.userSentiment;
  if (typeof activity.callSuccessful === "boolean") e.callSuccessful = activity.callSuccessful;
  if (typeof activity.inVoicemail === "boolean") e.inVoicemail = activity.inVoicemail;
  if (activity.callDurationMs) e.callDurationMs = activity.callDurationMs;
  if (activity.callStartedAt) e.callStartedAt = activity.callStartedAt;
  if (activity.callEndedAt) e.callEndedAt = activity.callEndedAt;
  if (activity.disconnectionReason) e.disconnectionReason = activity.disconnectionReason;
  return e;
}

/**
 * Build a chronological thread for a lead.
 * @param {{ activities?: any[], campaigns?: any[] }} db
 * @param {string} leadId
 */
function buildThread(db, leadId) {
  const acts = (db.activities || [])
    .filter((a) => a.leadId === leadId)
    .map(entry)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const campaignNames = Object.fromEntries(
    (db.campaigns || []).map((c) => [c.id, c.name || ""])
  );
  for (const e of acts) {
    if (e.campaignId) e.campaignName = campaignNames[e.campaignId] || "";
  }
  return acts;
}

module.exports = { buildThread, direction, normalizedType };
