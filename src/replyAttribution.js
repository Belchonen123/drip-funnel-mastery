// Email reply attribution.
//
// Goal: link an inbound email to the SPECIFIC outbound activity that
// triggered it, so per-step + per-variant analytics are accurate (today
// they estimate by `scheduledFor` matching).
//
// How:
//   1. Resend assigns each outbound an ID we already store as
//      activity.providerId. The recipient's reply will reference
//      `<id@resend.dev>` (or similar) in the In-Reply-To / References header.
//   2. SendGrid Inbound Parse forwards the original email's headers (text or
//      object form depending on parsing mode).
//   3. parseInReplyToIds() pulls all `<id@host>` IDs from those headers.
//   4. matchOutboundActivity() checks each ID against existing email
//      activity providerIds (and against the constructed `<providerId@*>`
//      pattern most providers use).

const ID_RE = /<([^<>\s]+)>/g;

function parseHeadersBlob(headers) {
  // Accept the various shapes SendGrid may send.
  if (!headers) return [];
  if (typeof headers === "string") {
    // Raw header block: "In-Reply-To: <id@x>\nReferences: <a@x> <b@x>\n..."
    return headers.split(/\r?\n/);
  }
  if (Array.isArray(headers)) return headers.map(String);
  if (typeof headers === "object") {
    return Object.entries(headers).map(([k, v]) => `${k}: ${v}`);
  }
  return [];
}

/** Extract every <id@host> reference from In-Reply-To and References headers. */
function parseInReplyToIds(headers) {
  const lines = parseHeadersBlob(headers);
  const ids = new Set();
  for (const line of lines) {
    const m = String(line).match(/^(in-reply-to|references)\s*:\s*(.+)$/i);
    if (!m) continue;
    let match;
    while ((match = ID_RE.exec(m[2])) !== null) {
      const id = match[1].trim();
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

/**
 * Find the outbound email activity that this inbound is replying to.
 * Returns the matching activity id or null.
 *
 * Match strategies (first hit wins):
 *  1. Exact providerId match (e.g. Resend ID)
 *  2. Local-part match (some providers wrap "<id@host>" — the id may be
 *     prefixed/suffixed)
 */
function matchOutboundActivity(db, leadId, inReplyToIds) {
  if (!Array.isArray(inReplyToIds) || !inReplyToIds.length) return null;
  const candidates = (db.activities || []).filter((a) => (
    a.leadId === leadId &&
    a.channel === "email" &&
    a.providerId &&
    ["sent", "started", "ended", "registered"].includes(a.status)
  ));
  if (!candidates.length) return null;

  for (const ref of inReplyToIds) {
    const refLocal = ref.split("@")[0];
    for (const c of candidates) {
      if (c.providerId === ref) return c.id;
      if (c.providerId === refLocal) return c.id;
      if (refLocal.includes(c.providerId)) return c.id;
      if (c.providerId.includes(refLocal)) return c.id;
    }
  }
  return null;
}

/**
 * Convenience: pull header IDs and run the match in one call.
 * Returns { matchedActivityId, ids[] }.
 */
function attribute(db, leadId, headers) {
  const ids = parseInReplyToIds(headers);
  return { matchedActivityId: matchOutboundActivity(db, leadId, ids), ids };
}

module.exports = { parseInReplyToIds, matchOutboundActivity, attribute };
