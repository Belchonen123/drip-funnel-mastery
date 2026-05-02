// Inbound-email text cleaner.
//
// SendGrid Inbound Parse posts both the plain-text and HTML versions. The
// classifier wants a clean reply: tags removed, quoted history stripped, no
// signature noise. The cleaning here is best-effort (email clients vary
// wildly) but covers the common cases without an HTML parser dependency.

// Strip tags + decode common entities. Not a full HTML parser - intentionally
// conservative. Removes <script>/<style> blocks first so their contents
// don't leak through.
function htmlToText(html) {
  if (!html) return "";
  let s = String(html);
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/&nbsp;/gi, " ");
  s = s.replace(/&amp;/gi, "&");
  s = s.replace(/&lt;/gi, "<");
  s = s.replace(/&gt;/gi, ">");
  s = s.replace(/&quot;/gi, '"');
  s = s.replace(/&#39;|&apos;/gi, "'");
  s = s.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
  s = s.replace(/[ \t]+\n/g, "\n");
  s = s.replace(/[ \t]{2,}/g, " "); // collapse runs of spaces left by stripped inline tags
  s = s.replace(/\n{3,}/g, "\n\n");
  return s.trim();
}

// Quoted-reply detectors. Order matters - earlier patterns are stronger
// markers, so once we hit one, everything after is dropped.
const QUOTE_HEADERS = [
  /^\s*On\s.{1,200}?\s+wrote:\s*$/im,                       // "On Jan 5, 2026 at 3:14 PM, Ada <a@x> wrote:"
  /^Le\s.{1,200}?\s+a\s+écrit\s*:\s*$/im,                // French Gmail
  /^Am\s.{1,200}?\s+schrieb\s.{1,200}?:\s*$/im,          // German
  /^El\s.{1,200}?\s+escribió:\s*$/im,                    // Spanish
  /^-{2,}\s*Original Message\s*-{2,}\s*$/im,             // Outlook
  /^_{5,}\s*$/im,                                         // Outlook divider
  /^From:\s.+$/im,                                        // Outlook header block
  /^Sent from my (iPhone|iPad|Android|mobile)\b/im,       // signature, drop tail
  /^-- ?\s*$/im                                           // standard signature delimiter
];

function stripQuotedHistory(text) {
  if (!text) return "";
  let earliest = -1;
  for (const re of QUOTE_HEADERS) {
    const m = text.match(re);
    if (m && m.index !== undefined && (earliest === -1 || m.index < earliest)) {
      earliest = m.index;
    }
  }
  const head = earliest >= 0 ? text.slice(0, earliest) : text;

  // Also drop a trailing run of >-quoted lines, which some clients leave
  // without a header (especially mobile replies).
  const lines = head.split(/\r?\n/);
  while (lines.length && /^\s*>/.test(lines[lines.length - 1])) lines.pop();
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();

  return lines.join("\n").trim();
}

/**
 * Combine the inbound text + html versions into one clean reply string.
 * Prefers `text` (more reliable when the sender's client emits it), falls
 * back to stripping `html`. Always strips quoted history.
 * @param {{ text?: string, html?: string }} [parts]
 */
function cleanInboundEmail({ text, html } = {}) {
  let body = String(text || "").trim();
  if (!body && html) body = htmlToText(html);
  body = stripQuotedHistory(body);
  // Cap to a reasonable size for downstream classifiers.
  return body.slice(0, 10000);
}

module.exports = { cleanInboundEmail, htmlToText, stripQuotedHistory };
