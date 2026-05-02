// Conditional branching: when a lead replies with intent X, queue the
// campaign-defined branch steps for that lead.
//
// Campaign shape (additive, all optional):
//   campaign.branches = {
//     interested: [Step, ...],   // queued when lead replies positively
//     declined:   [Step, ...],   // queued when lead replies "no" (not opt-out)
//   }
// `opt_out` is intentionally unsupported - opt-outs always suppress, never branch.
// `unknown` is unsupported - those still pause for human triage.

const { adjustForSchedule } = require("./schedule");
const { applyVariant } = require("./variants");

const SUPPORTED_INTENTS = new Set(["interested", "declined"]);

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function findCampaignForLead(db, lead) {
  if (!lead) return null;
  // Most-recent outbound activity for this lead points to its current campaign.
  const recent = (db.activities || [])
    .filter((a) => a.leadId === lead.id && a.campaignId && ["sent", "started", "queued", "ended", "registered", "received"].includes(a.status))
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  if (!recent) return null;
  return (db.campaigns || []).find((c) => c.id === recent.campaignId) || null;
}

/**
 * Insert a branch sequence into the activity queue for a lead.
 * Returns { enqueued: number, branchName: string | null }.
 */
function enqueueBranch(db, lead, intent) {
  if (!lead || !SUPPORTED_INTENTS.has(intent)) return { enqueued: 0, branchName: null };
  const campaign = findCampaignForLead(db, lead);
  if (!campaign || !campaign.branches) return { enqueued: 0, branchName: null };
  const steps = Array.isArray(campaign.branches[intent]) ? campaign.branches[intent] : [];
  if (!steps.length) return { enqueued: 0, branchName: null };

  const now = new Date();
  const startedAt = now.toISOString();
  const branchKey = `${campaign.id}:branch:${intent}`;
  const created = [];

  for (let i = 0; i < steps.length; i += 1) {
    const baseStep = steps[i];
    const { step, variantIndex } = applyVariant(baseStep, lead.id, `${branchKey}:${i}`);
    const delayMs = Math.max(0, Number(step.delayMinutes || 0)) * 60 * 1000;
    const targetIso = new Date(now.getTime() + delayMs).toISOString();
    const dueAt = adjustForSchedule(targetIso, campaign);
    created.push({
      id: genId("act"),
      campaignId: campaign.id,
      leadId: lead.id,
      channel: step.channel,
      title: step.title || `Branch (${intent}) - ${step.channel}`,
      body: step.body || "",
      subject: step.subject || "",
      html: step.html || "",
      variantIndex,
      scheduledFor: step.when || `Branch ${intent} +${step.delayMinutes || 0}m`,
      dueAt,
      status: "queued",
      provider: "crm",
      providerId: null,
      detail: `Branch '${intent}' queued by inbound reply.${variantIndex !== null ? ` Variant ${variantIndex + 1}.` : ""}`,
      attempts: 0,
      branch: intent,
      createdAt: startedAt
    });
  }

  // Insert branch activities at the front of the timeline so they show first.
  db.activities.unshift(...created);
  return { enqueued: created.length, branchName: intent };
}

module.exports = { enqueueBranch, findCampaignForLead, SUPPORTED_INTENTS };
