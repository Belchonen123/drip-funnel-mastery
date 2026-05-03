// Sales-rep inbox: leads that need a human now.
//
// Categories (in priority order — most urgent first):
//   1. ai_handoff     - AI auto-responder explicitly asked for human handoff
//   2. callback_due   - queued callback within the next 60 minutes
//   3. interested     - lead replied positively but no human follow-up yet
//   4. hot_aging      - aiStage in {hot,ready} with no touch in N hours
//   5. unanswered     - any inbound reply with no outbound follow-up after
//                       branching/AI auto-response in M hours
//
// Each item has an `urgency` score (0..100, higher = more urgent) so the UI
// can sort. Pure - no I/O.

const URGENCY = {
  ai_handoff: 95,
  callback_due: 90,
  interested: 80,
  hot_aging: 60,
  unanswered: 50
};

const HOT_AGING_HOURS = 24;
const UNANSWERED_HOURS = 4;
const CALLBACK_LOOKAHEAD_MS = 60 * 60 * 1000;

function hoursSince(iso) {
  if (!iso) return Infinity;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return Infinity;
  return (Date.now() - t) / (1000 * 60 * 60);
}

function lastInbound(activities, leadId) {
  return (activities || [])
    .filter((a) => a.leadId === leadId && a.status === "received")
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;
}

function lastOutboundToLead(activities, leadId, since) {
  return (activities || []).find((a) => (
    a.leadId === leadId &&
    ["sent", "started", "ended"].includes(a.status) &&
    a.provider !== "ai_responder" && // human-grade outbound only
    new Date(a.createdAt || 0).getTime() > since
  ));
}

function buildInbox(db) {
  const activities = Array.isArray(db.activities) ? db.activities : [];
  const leads = Array.isArray(db.leads) ? db.leads : [];
  const items = [];

  // Quick lookup of leads by id for the per-activity scan.
  const leadById = {};
  for (const l of leads) leadById[l.id] = l;

  // 1. AI handoff log entries from PR #20.
  for (const a of activities) {
    if (a.provider !== "ai_responder_log") continue;
    if (!String(a.title || "").includes("handoff")) continue;
    if (hoursSince(a.createdAt) > 72) continue; // stale
    const lead = leadById[a.leadId];
    if (!lead || lead.optedOut) continue;
    items.push({
      kind: "ai_handoff",
      urgency: URGENCY.ai_handoff,
      leadId: lead.id,
      leadName: lead.name,
      leadCompany: lead.company,
      reason: a.body || "AI asked for human handoff",
      at: a.createdAt,
      activityId: a.id
    });
  }

  // 2. Callback due in next hour (PR #23).
  for (const a of activities) {
    if (a.provider !== "callback") continue;
    if (a.status !== "queued") continue;
    if (!a.dueAt) continue;
    const due = new Date(a.dueAt).getTime();
    if (due - Date.now() > CALLBACK_LOOKAHEAD_MS) continue;
    if (due < Date.now() - 30 * 60 * 1000) continue; // already overdue 30+ min — let queue handle
    const lead = leadById[a.leadId];
    if (!lead || lead.optedOut) continue;
    items.push({
      kind: "callback_due",
      urgency: URGENCY.callback_due,
      leadId: lead.id,
      leadName: lead.name,
      leadCompany: lead.company,
      reason: `Callback queued for ${a.dueAt}`,
      at: a.dueAt,
      activityId: a.id
    });
  }

  // 3. Interested replies + 4. Hot aging + 5. Unanswered.
  for (const lead of leads) {
    if (lead.optedOut) continue;

    // Interested: lead replied positively, no human follow-up yet.
    if (lead.replySentiment === "interested" && lead.repliedAt) {
      const since = new Date(lead.repliedAt).getTime();
      const human = lastOutboundToLead(activities, lead.id, since);
      if (!human) {
        items.push({
          kind: "interested",
          urgency: URGENCY.interested,
          leadId: lead.id,
          leadName: lead.name,
          leadCompany: lead.company,
          reason: "Lead replied YES — no human follow-up sent yet",
          at: lead.repliedAt
        });
      }
    }

    // Hot aging: AI flagged as hot/ready but no touch in 24h.
    const aiHot = lead.aiStage === "hot" || lead.aiStage === "ready";
    if (aiHot && hoursSince(lead.lastTouch) > HOT_AGING_HOURS) {
      items.push({
        kind: "hot_aging",
        urgency: URGENCY.hot_aging,
        leadId: lead.id,
        leadName: lead.name,
        leadCompany: lead.company,
        reason: `${lead.aiStage} lead, no touch in ${Math.floor(hoursSince(lead.lastTouch))}h`,
        at: lead.lastTouch
      });
    }

    // Unanswered: most recent inbound is N+ hours old, no outbound after it.
    const inbound = lastInbound(activities, lead.id);
    if (inbound && hoursSince(inbound.createdAt) > UNANSWERED_HOURS) {
      const since = new Date(inbound.createdAt).getTime();
      const human = lastOutboundToLead(activities, lead.id, since);
      if (!human) {
        items.push({
          kind: "unanswered",
          urgency: URGENCY.unanswered,
          leadId: lead.id,
          leadName: lead.name,
          leadCompany: lead.company,
          reason: `Lead replied ${Math.floor(hoursSince(inbound.createdAt))}h ago, no human reply`,
          at: inbound.createdAt
        });
      }
    }
  }

  // De-dupe by (kind, leadId) - if the same lead matches twice in a kind
  // (rare, but possible for hot_aging with multiple eligible leads), keep
  // the first.
  const seen = new Set();
  const deduped = [];
  for (const it of items) {
    const key = `${it.kind}:${it.leadId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(it);
  }

  // Sort: highest urgency first, then most recent.
  deduped.sort((a, b) => (b.urgency - a.urgency) || (String(b.at || "").localeCompare(String(a.at || ""))));
  return deduped;
}

module.exports = { buildInbox, URGENCY, HOT_AGING_HOURS, UNANSWERED_HOURS };
