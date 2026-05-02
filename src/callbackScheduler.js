// Callback scheduling.
//
// When a lead asks to be called at a specific time ("Tuesday at 3pm ET",
// "tomorrow afternoon", "next Monday morning"), the AI extractor pulls a
// `requestedCallback` field that includes a parsed ISO datetime. This
// module turns that into a queued call activity.
//
// Quiet hours: explicit lead requests OVERRIDE the campaign's quiet-hours
// schedule. If the lead asked for 7am, we honor it - we're not going to
// decline a call they asked for. Only auto-generated touches obey quiet
// hours.

const { findCampaignForLead } = require("./branching");

const MAX_FUTURE_DAYS = 60;
const MIN_FUTURE_MINUTES = 1;

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseIsoSafe(s) {
  if (!s || typeof s !== "string") return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * Decide whether the requested callback time is sensible to act on.
 *  - rejects past times older than 5 min ago (lead's clock skew tolerance)
 *  - rejects times further than 60 days out (likely a hallucination)
 */
function isUsable(when) {
  const ms = when.getTime();
  const now = Date.now();
  if (ms < now - 5 * 60 * 1000) return false;
  if (ms > now + MAX_FUTURE_DAYS * 24 * 60 * 60 * 1000) return false;
  return true;
}

/**
 * Queue a callback if the extraction includes a usable requestedCallback.
 *
 * @param {object} db
 * @param {object} lead
 * @param {any} extraction  (Extractor.extract() result; we only read .requestedCallback)
 * @returns {{ queued: boolean, reason?: string, activityId?: string, dueAt?: string }}
 */
function scheduleCallbackFromExtraction(db, lead, extraction) {
  if (!lead) return { queued: false, reason: "no lead" };
  if (lead.optedOut) return { queued: false, reason: "lead opted out" };
  if (!lead.phone) return { queued: false, reason: "no phone on lead" };

  const req = extraction && extraction.requestedCallback;
  if (!req || !req.whenIso) return { queued: false, reason: "no requestedCallback" };
  const when = parseIsoSafe(req.whenIso);
  if (!when) return { queued: false, reason: "invalid ISO datetime" };
  if (!isUsable(when)) return { queued: false, reason: `time ${req.whenIso} outside acceptable window` };

  // Adjust if extraction returned an instant in the past by less than 5 min.
  const dueMs = Math.max(when.getTime(), Date.now() + MIN_FUTURE_MINUTES * 60 * 1000);
  const dueAt = new Date(dueMs).toISOString();

  // De-dupe: if we already queued a callback for the same lead within 30
  // minutes of this time, don't queue a second one.
  const window = 30 * 60 * 1000;
  const dupe = (db.activities || []).find((a) => (
    a.leadId === lead.id &&
    a.channel === "call" &&
    a.status === "queued" &&
    a.provider === "callback" &&
    a.dueAt && Math.abs(new Date(a.dueAt).getTime() - dueMs) < window
  ));
  if (dupe) return { queued: false, reason: "duplicate callback already queued", activityId: dupe.id };

  const campaign = findCampaignForLead(db, lead);
  const source = String(req.source || "lead requested callback").slice(0, 200);
  const callScript = `You are returning a call ${lead.name ? `to ${lead.name}` : ""}${lead.company ? ` from ${lead.company}` : ""}. They previously asked to be called at this time: "${source}". Open by acknowledging the callback, confirm context, and proceed naturally.`;

  const activity = {
    id: genId("act"),
    campaignId: campaign ? campaign.id : null,
    leadId: lead.id,
    channel: "call",
    title: "Requested callback",
    body: callScript,
    scheduledFor: source,
    dueAt,
    status: "queued",
    provider: "callback",
    providerId: null,
    detail: `Auto-queued from inbound: "${source}"`,
    attempts: 0,
    createdAt: new Date().toISOString()
  };

  db.activities.unshift(activity);
  lead.nextAction = `Callback queued for ${dueAt}`;
  return { queued: true, activityId: activity.id, dueAt };
}

module.exports = { scheduleCallbackFromExtraction, isUsable, MAX_FUTURE_DAYS };
