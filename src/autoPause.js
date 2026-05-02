// Auto-pause underperforming campaigns.
//
// Periodically asks the recommendations engine to evaluate every running
// campaign. If a campaign has any "alarm"-severity warning (e.g. opt-out
// rate >= 5%) AND has had at least MIN_TOUCHES_BEFORE_PAUSE delivered
// touches, it gets auto-paused.
//
// Off by default; opt in via AUTO_PAUSE_CAMPAIGNS=1.
// Once paused, an "auto" reason is recorded on the campaign so a human
// reviewing the dashboard can tell which pauses were operator-initiated
// vs system-initiated.

const { recommend } = require("./recommendations");
const { pauseCampaign } = require("./campaignControls");

const MIN_TOUCHES_BEFORE_PAUSE = 30;

function isEnabled() {
  return process.env.AUTO_PAUSE_CAMPAIGNS === "1";
}

/**
 * Walk every running campaign, evaluate, pause those that hit the bar.
 * Returns { evaluated, paused: [{ campaignId, reasons[] }] }.
 */
async function evaluateAndAutoPause(db) {
  if (!isEnabled()) return { evaluated: 0, paused: [] };
  const running = (db.campaigns || []).filter((c) => c.status !== "paused" && c.status !== "completed");
  const paused = [];
  for (const campaign of running) {
    let rec;
    try {
      rec = await recommend(db, campaign.id);
    } catch { continue; }
    if (!rec || rec.error) continue;
    if (!rec.stats || rec.stats.delivered < MIN_TOUCHES_BEFORE_PAUSE) continue;
    const alarms = (rec.warnings || []).filter((w) => w.severity === "alarm");
    if (!alarms.length) continue;

    const result = pauseCampaign(db, campaign.id);
    if (result.ok && !result.alreadyPaused) {
      campaign.pauseReason = "auto";
      campaign.pauseAlarms = alarms.map((a) => a.message);
      paused.push({ campaignId: campaign.id, reasons: alarms.map((a) => a.message) });
    }
  }
  return { evaluated: running.length, paused };
}

module.exports = { evaluateAndAutoPause, isEnabled, MIN_TOUCHES_BEFORE_PAUSE };
