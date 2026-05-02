// Send-time optimization.
//
// Track when each lead replies (hour-of-day in their timezone) so future
// touches can be shifted into windows where they're statistically most
// likely to engage.
//
// Storage: lead.replyHourHistogram = { "0": 0, ..., "23": 0 }
//          lead.replyTimezoneInferred = "America/New_York"  (best guess)
//
// Optimization is opt-in via SEND_TIME_OPTIMIZATION=1; without it,
// recordReply() still updates the histogram (cheap, useful data) but
// optimize() is a no-op so behavior stays the same.

const MIN_SAMPLES_TO_OPTIMIZE = 3;

function isOptimizing() {
  return process.env.SEND_TIME_OPTIMIZATION === "1";
}

function emptyHistogram() {
  const h = {};
  for (let i = 0; i < 24; i += 1) h[String(i)] = 0;
  return h;
}

function leadTimezone(lead) {
  return (lead && lead.timezone) || (lead && lead.replyTimezoneInferred) || "America/New_York";
}

function hourInTz(instant, timezone) {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, hour12: false, hour: "2-digit"
    });
    return Number(formatter.format(instant)) % 24;
  } catch {
    return new Date(instant).getUTCHours();
  }
}

/**
 * Update the lead's reply-hour histogram. Cheap, called whenever a reply
 * comes in. Mutates lead.
 */
function recordReply(lead, atIso = null) {
  if (!lead) return;
  const at = atIso ? new Date(atIso) : new Date();
  if (Number.isNaN(at.getTime())) return;
  if (!lead.replyHourHistogram) lead.replyHourHistogram = emptyHistogram();
  const tz = leadTimezone(lead);
  const hour = hourInTz(at, tz);
  lead.replyHourHistogram[String(hour)] = (lead.replyHourHistogram[String(hour)] || 0) + 1;
  lead.replyTimezoneInferred = tz;
}

/**
 * Returns the lead's preferred hour (0..23) in their timezone, or null if
 * we don't have enough data yet.
 */
function preferredHour(lead) {
  if (!lead || !lead.replyHourHistogram) return null;
  const total = Object.values(lead.replyHourHistogram).reduce((s, n) => s + Number(n || 0), 0);
  if (total < MIN_SAMPLES_TO_OPTIMIZE) return null;
  let bestHour = null;
  let bestCount = 0;
  for (const [h, c] of Object.entries(lead.replyHourHistogram)) {
    const n = Number(c || 0);
    if (n > bestCount) { bestCount = n; bestHour = Number(h); }
  }
  return bestHour;
}

/**
 * Shift `targetIso` to land in the lead's preferred hour, on the same
 * calendar day in their timezone (or the next day if the preferred hour
 * has already passed). No-op when:
 *   - SEND_TIME_OPTIMIZATION is off
 *   - lead has fewer than MIN_SAMPLES_TO_OPTIMIZE replies
 *   - already in (preferredHour-1, preferredHour+1) - no point shifting
 */
function optimize(targetIso, lead) {
  if (!isOptimizing()) return targetIso;
  const pref = preferredHour(lead);
  if (pref === null) return targetIso;
  const target = new Date(targetIso);
  if (Number.isNaN(target.getTime())) return targetIso;
  const tz = leadTimezone(lead);
  const targetHour = hourInTz(target, tz);
  if (Math.abs(targetHour - pref) <= 1) return targetIso;

  // Shift forward until the local hour matches preferred. Step in 15-min
  // increments capped at 48h (a touch can slip a couple of days at most).
  let cursor = new Date(target.getTime());
  for (let i = 0; i < 192; i += 1) {
    if (hourInTz(cursor, tz) === pref) return cursor.toISOString();
    cursor = new Date(cursor.getTime() + 15 * 60 * 1000);
  }
  return targetIso;
}

module.exports = {
  recordReply,
  preferredHour,
  optimize,
  isOptimizing,
  hourInTz,
  leadTimezone,
  MIN_SAMPLES_TO_OPTIMIZE
};
