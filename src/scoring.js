// Engagement-based lead scoring.
//
// Score is recomputed from activities + reply state, not stored as a delta.
// That way it is always derivable from the source-of-truth activity log.

const SCORE_WEIGHTS = {
  delivered: 1,           // a touch reached the lead
  replied: 15,            // any reply
  interested: 30,         // positive reply
  declined: -5,           // negative reply (not opt-out)
  optedOut: -100,         // opt-out drives floor
  callConnected: 10,      // ai call ended/registered/ongoing
  failed: -1,             // hard provider failure
  recencyBonusMaxDays: 14 // recent engagement is worth more
};

function daysSince(iso) {
  if (!iso) return Infinity;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return Infinity;
  return (Date.now() - t) / (1000 * 60 * 60 * 24);
}

function recencyBonus(iso) {
  const d = daysSince(iso);
  if (!Number.isFinite(d)) return 0;
  if (d > SCORE_WEIGHTS.recencyBonusMaxDays) return 0;
  return Math.round((1 - d / SCORE_WEIGHTS.recencyBonusMaxDays) * 10);
}

function computeLeadScore(lead, activities) {
  if (!lead) return 0;
  if (lead.optedOut) return 0; // opt-outs always at floor

  let score = 50; // baseline
  const myActivities = (activities || []).filter((a) => a.leadId === lead.id);

  for (const a of myActivities) {
    switch (a.status) {
      case "sent":
      case "started":
      case "ended":
      case "registered":
        score += SCORE_WEIGHTS.delivered;
        if (a.channel === "call") score += SCORE_WEIGHTS.callConnected;
        break;
      case "received":
        score += SCORE_WEIGHTS.replied;
        break;
      case "failed":
      case "failed_permanent":
        score += SCORE_WEIGHTS.failed;
        break;
      default:
        break;
    }
  }

  if (lead.replySentiment === "interested") score += SCORE_WEIGHTS.interested;
  if (lead.replySentiment === "declined") score += SCORE_WEIGHTS.declined;
  score += recencyBonus(lead.lastTouch);

  return Math.max(0, Math.min(100, Math.round(score)));
}

function rescoreAll(db) {
  const activities = Array.isArray(db.activities) ? db.activities : [];
  for (const lead of db.leads || []) {
    lead.score = computeLeadScore(lead, activities);
  }
  return db;
}

module.exports = { computeLeadScore, rescoreAll, SCORE_WEIGHTS };
