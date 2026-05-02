// Saved lead segments.
//
// A segment is a named query (the same shape src/leadSearch consumes). They
// live on the CRM dump as db.segments[] and survive across restarts.
// The matchLead function decides what's in the segment at query time -
// segments are virtual, never store leadIds.

const { matchLead } = require("./leadSearch");

function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function ensureSegments(db) {
  if (!Array.isArray(db.segments)) db.segments = [];
  return db.segments;
}

function listSegments(db) {
  return ensureSegments(db).map((s) => {
    const memberCount = (db.leads || []).filter((l) => matchLead(l, s.query)).length;
    return { ...s, memberCount };
  });
}

function createSegment(db, { name, query, description }) {
  ensureSegments(db);
  const cleaned = String(name || "").trim();
  if (!cleaned) {
    const err = new Error("name is required");
    // @ts-ignore
    err.statusCode = 400;
    throw err;
  }
  const seg = {
    id: genId("seg"),
    name: cleaned,
    description: String(description || "").trim(),
    query: query || {},
    createdAt: new Date().toISOString()
  };
  db.segments.push(seg);
  return seg;
}

function updateSegment(db, id, patch) {
  const seg = ensureSegments(db).find((s) => s.id === id);
  if (!seg) return null;
  if (typeof patch.name === "string") seg.name = patch.name.trim();
  if (typeof patch.description === "string") seg.description = patch.description.trim();
  if (patch.query && typeof patch.query === "object") seg.query = patch.query;
  seg.updatedAt = new Date().toISOString();
  return seg;
}

function deleteSegment(db, id) {
  const segs = ensureSegments(db);
  const before = segs.length;
  db.segments = segs.filter((s) => s.id !== id);
  return db.segments.length < before;
}

function segmentLeads(db, id) {
  const seg = ensureSegments(db).find((s) => s.id === id);
  if (!seg) return null;
  return (db.leads || []).filter((l) => matchLead(l, seg.query));
}

module.exports = { listSegments, createSegment, updateSegment, deleteSegment, segmentLeads, ensureSegments };
