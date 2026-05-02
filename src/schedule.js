// Quiet-hours / business-hours scheduling.
//
// Goal: never send SMS or kick off an AI call at 3am local time. Email is
// less time-sensitive but we apply the same rule for consistency. The
// campaign carries an optional schedule config; missing fields fall back to
// sensible defaults (9am-8pm, lead/campaign timezone, weekdays + weekends).

const DEFAULT_SCHEDULE = {
  timezone: "America/New_York",
  quietHoursStart: 20, // 8pm local
  quietHoursEnd: 9,    // 9am local
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6] // 0=Sun ... 6=Sat
};

function resolveSchedule(campaign) {
  const s = (campaign && campaign.schedule) || {};
  return {
    timezone: typeof s.timezone === "string" && s.timezone ? s.timezone : DEFAULT_SCHEDULE.timezone,
    quietHoursStart: Number.isFinite(Number(s.quietHoursStart)) ? Number(s.quietHoursStart) : DEFAULT_SCHEDULE.quietHoursStart,
    quietHoursEnd: Number.isFinite(Number(s.quietHoursEnd)) ? Number(s.quietHoursEnd) : DEFAULT_SCHEDULE.quietHoursEnd,
    daysOfWeek: Array.isArray(s.daysOfWeek) && s.daysOfWeek.length ? s.daysOfWeek.map(Number) : DEFAULT_SCHEDULE.daysOfWeek
  };
}

// Read hour-of-day and day-of-week of `instant` as observed in `timezone`.
// Uses Intl.DateTimeFormat parts so we don't need a tz library.
function localParts(instant, timezone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((p) => [p.type, p.value]));
  const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = Number(parts.hour) % 24; // Intl returns "24" for midnight in some envs
  return {
    dayOfWeek: dayMap[parts.weekday] ?? 0,
    hour,
    minute: Number(parts.minute || "0")
  };
}

function isWithinQuietHours(parts, schedule) {
  const { quietHoursStart, quietHoursEnd, daysOfWeek } = schedule;
  if (!daysOfWeek.includes(parts.dayOfWeek)) return true; // off-day = quiet
  if (quietHoursStart === quietHoursEnd) return false; // 24/7
  if (quietHoursStart < quietHoursEnd) {
    // Daytime quiet window (rare): quiet if hour is inside [start, end).
    return parts.hour >= quietHoursStart && parts.hour < quietHoursEnd;
  }
  // Overnight window (the common case): quiet if hour >= start OR hour < end.
  return parts.hour >= quietHoursStart || parts.hour < quietHoursEnd;
}

// Push `instant` forward to the next moment outside quiet hours, in steps of
// 15 minutes (cheap and good enough — campaigns operate in minutes).
function nextSendableInstant(instant, schedule, maxIterations = 24 * 7 * 4) {
  let cursor = instant;
  for (let i = 0; i < maxIterations; i += 1) {
    const parts = localParts(cursor, schedule.timezone);
    if (!isWithinQuietHours(parts, schedule)) return cursor;
    cursor = new Date(cursor.getTime() + 15 * 60 * 1000);
  }
  return cursor;
}

function adjustForSchedule(isoOrDate, campaign) {
  const schedule = resolveSchedule(campaign);
  const instant = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  const adjusted = nextSendableInstant(instant, schedule);
  return adjusted.toISOString();
}

module.exports = {
  DEFAULT_SCHEDULE,
  resolveSchedule,
  localParts,
  isWithinQuietHours,
  nextSendableInstant,
  adjustForSchedule
};
