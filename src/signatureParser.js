// Heuristic email-signature parser.
//
// Detects the signature block at the bottom of a (cleaned) inbound reply
// and pulls out: name, title, company, phone, email, linkedin.
//
// Signature detection priority:
//   1. Standard delimiter "-- " on its own line (RFC 3676)
//   2. "___" / "===" / multiple dashes on their own line
//   3. Common closers: "Best,", "Thanks,", "Cheers,", "Regards,", etc.
//      followed by 1-6 short lines (typical signature shape)
//
// Output shape mirrors the lead fact fields so it can flow straight into
// extractor.mergeIntoLead.

const CLOSER_RE = /^\s*(best|thanks|thank you|cheers|regards|sincerely|warmly|talk soon|all the best|kind regards|warm regards|much love)[,!.]*\s*$/i;
const DELIMITER_RE = /^\s*(--|---+|___+|===+|\*\*\*+)\s*$/;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const LINKEDIN_RE = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/(?:in|company)\/[a-z0-9-]+/i;

function findSignatureStart(lines) {
  // Walk from the bottom. We're looking for either a delimiter or a
  // closer-then-name pattern.
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (DELIMITER_RE.test(lines[i])) return i + 1;
  }
  // Fallback: closer + name pattern. Closer is on its own line; the next
  // non-empty line is treated as the start of the signature.
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!CLOSER_RE.test(lines[i])) continue;
    // Next non-empty line is the start
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j].trim()) return j;
    }
  }
  return -1;
}

function looksLikeSentence(line) {
  // Long lines or lines ending with a period are probably body, not sig.
  const trimmed = line.trim();
  return trimmed.length > 80 || /[.!?]\s*$/.test(trimmed);
}

function parseSignatureLines(lines) {
  const out = {};
  let nameCandidate = "";
  let titleCandidate = "";
  let companyCandidate = "";

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (looksLikeSentence(line)) continue;

    const email = line.match(EMAIL_RE);
    if (email && !out.email) out.email = email[0];
    const phone = line.match(PHONE_RE);
    if (phone && !out.phone) out.phone = phone[0];
    const linkedin = line.match(LINKEDIN_RE);
    if (linkedin && !out.linkedin) {
      out.linkedin = linkedin[0].startsWith("http") ? linkedin[0] : `https://${linkedin[0]}`;
    }

    // Lines that aren't email/phone/linkedin are likely name | title | company.
    const isContactLine = email || phone || linkedin;
    if (isContactLine) continue;

    // First non-contact line = name candidate
    if (!nameCandidate && /^[A-Z][A-Za-z'.-]+(\s+[A-Z][A-Za-z'.-]+){0,3}$/.test(line)) {
      nameCandidate = line;
      continue;
    }
    // Second line: split "Title, Company" or "Title at Company" or "Title | Company"
    if (nameCandidate && !titleCandidate) {
      // Accept "Title, Company", "Title at Company", "Title | Company",
      // "Title · Company", "Title – Company". Comma may have no leading
      // space ("VP Marketing, Acme") so handle that explicitly.
      const parts = line.split(/(?:\s*,\s*|\s+(?:at|@|\||·|–|—)\s+)/).filter(Boolean);
      if (parts.length >= 2) {
        titleCandidate = parts[0].trim();
        companyCandidate = parts.slice(1).join(" ").trim();
      } else {
        titleCandidate = line;
      }
      continue;
    }
    // Third line: company if not already set
    if (titleCandidate && !companyCandidate) {
      companyCandidate = line;
    }
  }

  if (nameCandidate) out.name = nameCandidate;
  if (titleCandidate) out.title = titleCandidate;
  if (companyCandidate) out.company = companyCandidate;
  return out;
}

/**
 * Parse the signature block out of cleaned email body text.
 * Returns {} when no signature can be found.
 *
 * @param {string} text  cleaned email body (after emailParse.cleanInboundEmail)
 */
function parseSignature(text) {
  if (!text || typeof text !== "string") return {};
  const lines = text.split(/\r?\n/);
  const start = findSignatureStart(lines);
  if (start < 0) return {};
  // Cap to ~10 lines after the marker — anything longer is almost certainly
  // body text we should skip rather than parse.
  const sigLines = lines.slice(start, start + 10);
  const parsed = parseSignatureLines(sigLines);
  if (!Object.keys(parsed).length) return {};
  return parsed;
}

/**
 * Convenience: convert parsed signature to the shape extractor.mergeIntoLead
 * expects ({ fields: { ... }, lists: {}, summary }).
 */
function toExtraction(sig) {
  if (!sig || !Object.keys(sig).length) return { fields: {}, lists: {}, summary: "" };
  return {
    fields: sig,
    lists: {},
    summary: `signature: ${Object.entries(sig).map(([k, v]) => `${k}=${v}`).slice(0, 3).join(", ")}`
  };
}

module.exports = { parseSignature, toExtraction, findSignatureStart, parseSignatureLines };
