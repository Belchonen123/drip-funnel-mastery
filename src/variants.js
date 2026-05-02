// A/B variant selection.
//
// A step can carry `variants: [{subject?, body, html?}]`. When activities are
// created, each lead is deterministically bucketed to a variant based on a
// hash of (leadId + stepIndex). Deterministic = the same lead always sees the
// same variant if the step is rerun, but two different leads on the same step
// see different variants when there are multiple.

const crypto = require("node:crypto");

function pickVariantIndex(leadId, stepKey, count) {
  if (!Number.isFinite(count) || count <= 1) return 0;
  const h = crypto.createHash("sha1").update(`${leadId || ""}:${stepKey || ""}`).digest();
  return h.readUInt32BE(0) % count;
}

function applyVariant(step, leadId, stepKey) {
  const variants = Array.isArray(step.variants) ? step.variants.filter(Boolean) : [];
  if (!variants.length) return { step, variantIndex: null };
  const idx = pickVariantIndex(leadId, stepKey, variants.length);
  const v = variants[idx] || {};
  return {
    step: {
      ...step,
      subject: v.subject || step.subject || "",
      body: v.body || step.body || "",
      html: v.html || step.html || ""
    },
    variantIndex: idx
  };
}

module.exports = { pickVariantIndex, applyVariant };
