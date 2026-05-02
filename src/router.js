// Tiny route table for the JSON HTTP API.
//
// Replaces the ~50-branch if/else chain in handleApi. Routes register
// themselves once at module load via register(method, path, handler) where
// `path` is either a literal string ("/api/health") or a RegExp matched
// against url.pathname. First match wins.
//
// Handlers receive (req, res, url, params?) where params is the regex
// match groups (or empty object for literal paths). They should return
// either a Response (we just await) or whatever value (ignored - the
// handler is expected to call json(res, ...) itself, matching the
// existing pattern).

const literalRoutes = new Map(); // "GET /api/health" -> handler
const patternRoutes = []; // [{ method, pattern, handler }]

/**
 * @param {string} method
 * @param {string|RegExp} path
 * @param {(req: any, res: any, url: any, match?: RegExpMatchArray) => any} handler
 */
function register(method, path, handler) {
  const m = String(method).toUpperCase();
  if (typeof path === "string") {
    literalRoutes.set(`${m} ${path}`, handler);
    return;
  }
  if (path instanceof RegExp) {
    patternRoutes.push({ method: m, pattern: path, handler });
    return;
  }
  throw new Error(`router.register: path must be string or RegExp, got ${typeof path}`);
}

/**
 * Try to dispatch the request. Returns true when a handler ran (even if
 * it threw - the caller's outer try/catch is still in charge). Returns
 * false when no route matched (caller should 404).
 */
async function dispatch(req, res, url) {
  const m = String(req.method).toUpperCase();
  const literal = literalRoutes.get(`${m} ${url.pathname}`);
  if (literal) {
    await literal(req, res, url);
    return true;
  }
  for (const route of patternRoutes) {
    if (route.method !== m) continue;
    const match = url.pathname.match(route.pattern);
    if (!match) continue;
    await route.handler(req, res, url, match);
    return true;
  }
  return false;
}

/** For diagnostics. */
function listRoutes() {
  const literal = [...literalRoutes.keys()];
  const patterns = patternRoutes.map((r) => `${r.method} ${r.pattern}`);
  return { literal, patterns, total: literal.length + patterns.length };
}

module.exports = { register, dispatch, listRoutes };
