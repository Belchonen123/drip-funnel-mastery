// Email open + click tracking.
//
// Outbound:
//   - injectOpenPixel(html, activityId, baseUrl) appends a 1x1 transparent
//     <img> that loads from /api/track/open/:activityId. When recipient's
//     client renders the email, the load logs an "opened" event.
//   - wrapLinks(html, activityId, baseUrl) rewrites every <a href="X"> to
//     /api/track/click/:activityId?to=<encoded X>. The endpoint logs a
//     "clicked" event then 302-redirects to the original URL.
//
// Inbound (called by the public tracking endpoints):
//   - recordOpen(db, activityId): bumps openCount + sets openedAt
//   - recordClick(db, activityId, url): bumps clickCount + sets
//     clickedAt + lastClickedUrl, returns the URL to redirect to
//
// Disabled when EMAIL_TRACKING_BASE_URL is unset (we need a public URL
// the recipient's browser can reach). Pixel injection + link rewriting
// are no-ops in that case so the email still sends fine.

function isEnabled() {
  return Boolean(String(process.env.EMAIL_TRACKING_BASE_URL || "").trim());
}

function baseUrl() {
  return String(process.env.EMAIL_TRACKING_BASE_URL || "").trim().replace(/\/+$/, "");
}

function injectOpenPixel(html, activityId) {
  if (!isEnabled() || !html || !activityId) return html;
  const pixel = `<img src="${baseUrl()}/api/track/open/${encodeURIComponent(activityId)}" width="1" height="1" alt="" style="display:none;border:0;outline:none;">`;
  // Prefer just-before-</body>; fall back to append.
  if (/<\/body>/i.test(html)) return html.replace(/<\/body>/i, `${pixel}</body>`);
  return html + pixel;
}

// Conservative href-rewrite. Skips:
//   - mailto: tel: # anchors
//   - already-tracked links (idempotent)
//   - the unsubscribe link convention (rel="unsubscribe")
function wrapLinks(html, activityId) {
  if (!isEnabled() || !html || !activityId) return html;
  const tracker = `${baseUrl()}/api/track/click/${encodeURIComponent(activityId)}`;
  return html.replace(/<a\s+([^>]*?)href=(["'])([^"']+)\2([^>]*)>/gi, (full, pre, q, href, post) => {
    if (/^(mailto:|tel:|#|javascript:)/i.test(href)) return full;
    if (href.includes(tracker)) return full;
    if (/rel\s*=\s*["']?[^"'>]*unsubscribe/i.test(pre + post)) return full;
    const wrapped = `${tracker}?to=${encodeURIComponent(href)}`;
    return `<a ${pre}href=${q}${wrapped}${q}${post}>`;
  });
}

/**
 * Apply both transforms in one call. Returns the modified html.
 */
function instrument(html, activityId) {
  return injectOpenPixel(wrapLinks(html, activityId), activityId);
}

/**
 * Bump the activity's open count + stamp openedAt. Mutates db.
 */
function recordOpen(db, activityId) {
  if (!db || !activityId) return null;
  const a = (db.activities || []).find((x) => x.id === activityId);
  if (!a) return null;
  a.openCount = Number(a.openCount || 0) + 1;
  a.openedAt = a.openedAt || new Date().toISOString();
  a.lastOpenedAt = new Date().toISOString();
  return a;
}

/**
 * Bump the activity's click count + stamp clickedAt + remember the URL.
 * Returns the activity (or null) plus the (validated) target URL.
 */
function recordClick(db, activityId, rawUrl) {
  if (!db || !activityId) return { activity: null, url: null };
  const a = (db.activities || []).find((x) => x.id === activityId);
  if (!a) return { activity: null, url: null };
  let url = String(rawUrl || "").trim();
  // Reject anything that isn't an http(s) URL — protect against open-redirect.
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") url = null;
    else url = parsed.toString();
  } catch { url = null; }
  if (!url) return { activity: a, url: null };
  a.clickCount = Number(a.clickCount || 0) + 1;
  a.clickedAt = a.clickedAt || new Date().toISOString();
  a.lastClickedAt = new Date().toISOString();
  a.lastClickedUrl = url;
  return { activity: a, url };
}

// 1x1 transparent GIF, base64. Used as the open-tracking response.
const PIXEL_GIF_BASE64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

module.exports = {
  isEnabled, baseUrl,
  injectOpenPixel, wrapLinks, instrument,
  recordOpen, recordClick,
  PIXEL_GIF_BASE64
};
