// Single-process serialization for the JSON-file CRM's read-modify-write
// transactions.
//
// Webhooks (Twilio/Telnyx/SendGrid/Retell), the cron tick, and operator
// HTTP writes can all land in the same JS event loop concurrently. Without
// a lock, two handlers that read the same db, each mutate it, and each
// write it back will silently lose one set of changes.
//
// usage:
//   const result = await withDbLock("twilio webhook", async () => {
//     const db = await readDb();
//     // ... mutate ...
//     await writeDb(db);
//     return { ok: true };
//   });
//
// Single Promise chain == FIFO serialization of all wrapped sections. Any
// caller that doesn't acquire the lock can still race; the goal is to wrap
// every mutating handler.
//
// On serverless platforms with N concurrent function instances this only
// serializes WITHIN one instance - cross-instance writes still need the
// Convex-backed primary store to be transactional (which it is).

/** @type {Promise<any>} */
let chain = Promise.resolve();
let _waiting = 0;
let _peakWaiting = 0;
let _heldFor = null;

/**
 * Run `fn` with exclusive access to the DB. Returns whatever `fn` returns.
 * `label` is purely for diagnostics (see status()).
 *
 * @template T
 * @param {string} label
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
function withDbLock(label, fn) {
  _waiting += 1;
  if (_waiting > _peakWaiting) _peakWaiting = _waiting;
  const next = chain.then(async () => {
    _heldFor = label;
    _waiting -= 1;
    try {
      return await fn();
    } finally {
      _heldFor = null;
    }
  });
  // Don't poison the chain when fn throws - subsequent callers must still run.
  chain = next.catch(() => {});
  return next;
}

function status() {
  return { waiting: _waiting, peakWaiting: _peakWaiting, currentlyHeldBy: _heldFor };
}

module.exports = { withDbLock, status };
