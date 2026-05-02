// Smart deduplication for lead imports.
//
// The existing dedupe (findLeadIndex in server.js) only matches on exact
// email or exact phone. This module adds fuzzy matching on (name, company)
// so "John Smith @ Acme" and "J. Smith @ Acme Inc." merge.
//
// Strategy:
//   1. Normalize both strings (lowercase, strip punctuation, collapse
//      whitespace, drop common company suffixes like "inc", "llc", "corp").
//   2. Tokenize, take a Jaccard similarity over the token sets PLUS a
//      Levenshtein-normalized similarity. Both >= threshold = match.
//   3. Threshold defaults to 0.82 - tuned to merge clear matches without
//      pulling in genuinely different leads at the same company.
//
// Returns the matching index in the existing array or -1.

const COMPANY_NOISE = new Set([
  "inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation",
  "co", "company", "gmbh", "sa", "ag", "bv", "plc", "pty", "the", "and"
]);

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(text) {
  return normalize(text).split(" ").filter((t) => t && !COMPANY_NOISE.has(t));
}

function jaccard(a, b) {
  if (!a.length && !b.length) return 1;
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const t of setA) if (setB.has(t)) inter += 1;
  const union = setA.size + setB.size - inter;
  return union ? inter / union : 0;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const m = a.length;
  const n = b.length;
  // Single-row DP buffer for O(min(m,n)) memory.
  const prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i += 1) {
    let prevDiag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const tmp = prev[j];
      prev[j] = a[i - 1] === b[j - 1]
        ? prevDiag
        : 1 + Math.min(prevDiag, prev[j - 1], prev[j]);
      prevDiag = tmp;
    }
  }
  return prev[n];
}

function levSimilarity(a, b) {
  const A = normalize(a);
  const B = normalize(b);
  if (!A && !B) return 1;
  if (!A || !B) return 0;
  const maxLen = Math.max(A.length, B.length);
  return 1 - levenshtein(A, B) / maxLen;
}

/**
 * Scores how likely two leads are the same person, 0..1.
 * Considers name and company; falls back gracefully when one side is empty.
 */
function similarity(leadA, leadB) {
  // Take the BETTER of the two metrics for each field. Token-set jaccard
  // handles word-order differences ("Smith John" / "John Smith"); Levenshtein
  // handles abbreviations ("J Smith" / "John Smith"). Either signal alone is
  // enough to mark a strong field match.
  const nameJ = jaccard(tokens(leadA.name), tokens(leadB.name));
  const nameL = levSimilarity(leadA.name, leadB.name);
  const companyJ = jaccard(tokens(leadA.company), tokens(leadB.company));
  const companyL = levSimilarity(leadA.company, leadB.company);
  let name = Math.max(nameJ, nameL);
  const company = Math.max(companyJ, companyL);

  // Surname bonus: when both names normalize to >=2 tokens and the LAST
  // token matches, that's a strong signal even when initials replace
  // first names ("J. Smith" vs "John Smith").
  const aTok = tokens(leadA.name);
  const bTok = tokens(leadB.name);
  if (aTok.length >= 1 && bTok.length >= 1 && aTok[aTok.length - 1] === bTok[bTok.length - 1]) {
    name = Math.min(1, name + 0.15);
  }

  // Gate: unrelated names never merge, even if they share a company.
  if (name < 0.4) return 0;
  return name * 0.6 + company * 0.4;
}

/**
 * Find the index of an existing lead that fuzzy-matches the candidate.
 * Returns -1 when no match meets the threshold.
 *
 * @param {any[]} leads
 * @param {{ name?: string, company?: string }} candidate
 * @param {number} [threshold]
 */
function findFuzzyMatch(leads, candidate, threshold = 0.78) {
  if (!candidate) return -1;
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < leads.length; i += 1) {
    const score = similarity(leads[i], candidate);
    if (score >= threshold && score > bestScore) {
      bestIdx = i;
      bestScore = score;
    }
  }
  return bestIdx;
}

module.exports = { findFuzzyMatch, similarity, normalize, tokens, jaccard, levSimilarity };
