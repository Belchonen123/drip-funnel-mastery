// Campaign-level controls: pause / resume / update-agent.
//
// Pause flips campaign.status to "paused" and converts every queued or
// paused-by-not-connected activity for that campaign to "paused_campaign".
// Resume reverses it. Activities that already ran (sent/started/received/
// failed_permanent/etc) are NEVER touched - we only move things that haven't
// fired yet.
//
// Update-agent swaps campaign.retellAgentId so future calls pick the new
// agent. The actual prompt-sync to the new agent's LLM is handled at call
// time by startAiCall when RETELL_AUTO_PROMPT_UPDATE=1; this module just
// stores the new id.

const RESUMABLE_FROM_PAUSE = "paused_campaign";
const PAUSEABLE_STATUSES = new Set(["queued", "waiting_email", "paused_call_not_connected"]);

function findCampaign(db, campaignId) {
  return (db.campaigns || []).find((c) => c.id === campaignId) || null;
}

function pauseCampaign(db, campaignId) {
  const campaign = findCampaign(db, campaignId);
  if (!campaign) return { ok: false, error: "Campaign not found", paused: 0 };
  if (campaign.status === "paused") return { ok: true, paused: 0, alreadyPaused: true, campaign };

  let paused = 0;
  const now = new Date().toISOString();
  for (const activity of db.activities || []) {
    if (activity.campaignId !== campaignId) continue;
    if (!PAUSEABLE_STATUSES.has(activity.status)) continue;
    activity.status = RESUMABLE_FROM_PAUSE;
    activity.detail = `Paused with campaign at ${now}.`;
    activity.updatedAt = now;
    paused += 1;
  }
  campaign.status = "paused";
  campaign.pausedAt = now;
  campaign.updatedAt = now;
  return { ok: true, paused, campaign };
}

function resumeCampaign(db, campaignId) {
  const campaign = findCampaign(db, campaignId);
  if (!campaign) return { ok: false, error: "Campaign not found", resumed: 0 };
  if (campaign.status !== "paused") return { ok: true, resumed: 0, alreadyRunning: true, campaign };

  let resumed = 0;
  const now = new Date().toISOString();
  for (const activity of db.activities || []) {
    if (activity.campaignId !== campaignId) continue;
    if (activity.status !== RESUMABLE_FROM_PAUSE) continue;
    activity.status = "queued";
    // Push dueAt to now if it had passed during the pause; otherwise honor
    // the original schedule. The queue tick still respects quiet hours.
    if (activity.dueAt && new Date(activity.dueAt).getTime() < Date.now()) {
      activity.dueAt = now;
    }
    activity.detail = `Resumed at ${now}.`;
    activity.updatedAt = now;
    resumed += 1;
  }
  campaign.status = "running";
  campaign.resumedAt = now;
  campaign.updatedAt = now;
  delete campaign.pausedAt;
  return { ok: true, resumed, campaign };
}

function updateCampaignAgent(db, campaignId, retellAgentId) {
  const campaign = findCampaign(db, campaignId);
  if (!campaign) return { ok: false, error: "Campaign not found" };
  const cleanId = String(retellAgentId || "").trim();
  campaign.retellAgentId = cleanId || "";
  campaign.updatedAt = new Date().toISOString();
  return { ok: true, campaign, retellAgentId: campaign.retellAgentId };
}

module.exports = {
  pauseCampaign,
  resumeCampaign,
  updateCampaignAgent,
  PAUSEABLE_STATUSES,
  RESUMABLE_FROM_PAUSE
};
