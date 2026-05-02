// Bulk lead actions: tag, untag, set-score, opt-out, manual-stage, delete.
//
// Returns { ok, applied: number, skipped: number, errors: [{leadId, reason}] }
// so a UI can surface partial successes (some leads opted out, some were
// already on the DNC list, etc).

const SUPPORTED = new Set(["tag", "untag", "score", "stage", "optout", "delete", "owner", "addNote"]);

function dedupeAppend(existing, value) {
  const list = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(list.map((v) => String(v).toLowerCase().trim()));
  const key = String(value).toLowerCase().trim();
  if (key && !seen.has(key)) list.push(value);
  return list;
}

/**
 * @param {object} db
 * @param {string[]} leadIds
 * @param {string} action  one of SUPPORTED above
 * @param {string|number} [value]  action-specific value
 */
function applyBulk(db, leadIds, action, value) {
  if (!SUPPORTED.has(action)) {
    const err = new Error(`Unsupported action: ${action}. Allowed: ${[...SUPPORTED].join(", ")}`);
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  if (!Array.isArray(leadIds) || !leadIds.length) {
    const err = new Error("leadIds[] is required and must be non-empty");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  const ids = new Set(leadIds.map(String));
  const errors = [];
  let applied = 0;
  let skipped = 0;

  if (action === "delete") {
    const before = (db.leads || []).length;
    db.leads = (db.leads || []).filter((l) => !ids.has(l.id));
    applied = before - db.leads.length;
    skipped = ids.size - applied;
    return { ok: true, applied, skipped, errors };
  }

  for (const lead of db.leads || []) {
    if (!ids.has(lead.id)) continue;
    try {
      switch (action) {
        case "tag":
          lead.tags = dedupeAppend(lead.tags, String(value || "").trim());
          break;
        case "untag": {
          const v = String(value || "").toLowerCase().trim();
          lead.tags = (lead.tags || []).filter((t) => String(t).toLowerCase().trim() !== v);
          break;
        }
        case "score":
          lead.score = Math.max(0, Math.min(100, Number(value || 0)));
          break;
        case "stage":
          lead.stage = String(value || "").trim();
          break;
        case "optout":
          lead.optedOut = true;
          lead.optedOutAt = new Date().toISOString();
          lead.stage = "Opted out";
          lead.nextAction = "Suppressed - do not contact";
          break;
        case "owner":
          lead.owner = String(value || "").trim();
          break;
        case "addNote": {
          const note = String(value || "").trim();
          if (note) {
            const stamp = new Date().toISOString().slice(0, 10);
            const line = `[${stamp}] ${note}`;
            lead.notes = lead.notes ? `${lead.notes}\n${line}` : line;
          }
          break;
        }
      }
      lead.updatedAt = new Date().toISOString();
      applied += 1;
    } catch (error) {
      errors.push({ leadId: lead.id, reason: error.message });
    }
  }
  skipped = ids.size - applied - errors.length;
  return { ok: true, applied, skipped, errors };
}

module.exports = { applyBulk, SUPPORTED_ACTIONS: SUPPORTED };
