// Seats on a shortlisting committee, an interview panel or a cut-off stage's
// assessors (17 Dec 2026, services/seatHandoverService.js). A member who
// hands over their seat keeps their row - with their submitted work - but
// no longer holds the seat (replacedAt, replacedById = the substitute's row).
// The model loaders give the active rows under the usual name (members,
// panelists, assessors) and the replaced ones beside them (formerMembers,
// formerPanelists, formerAssessors), so everything that counts, emails or
// lists members works on who holds a seat now.

/** row with row[field] split into the active rows and row[formerField]. */
function splitSeats(row, field, formerField) {
  if (!row || !Array.isArray(row[field])) return row;
  const all = row[field];
  return { ...row, [field]: all.filter((m) => !m.replacedAt), [formerField]: all.filter((m) => m.replacedAt) };
}

/**
 * Map every row id (active or former) to the id of the active row holding
 * its seat now - a former member's work belongs to the seat their
 * substitute holds (followed along a chain of handovers).
 */
function seatHolders(active = [], former = []) {
  const byId = new Map([...active, ...former].map((m) => [m.id, m]));
  const holderOf = (m) => {
    let cur = m;
    const seen = new Set();
    while (cur?.replacedById && !seen.has(cur.id) && byId.has(cur.replacedById)) {
      seen.add(cur.id);
      cur = byId.get(cur.replacedById);
    }
    return cur?.id ?? m.id;
  };
  return new Map([...byId.values()].map((m) => [m.id, holderOf(m)]));
}

/**
 * The work in a seat for one candidate: the holder's own row, else what a
 * member before them in that seat submitted or stood down from (marked
 * inherited - the substitute can't change it). rows carry seatId
 * (seatHolders) and ownerKey names the row's member field.
 */
function seatWork(rows, holderId, ownerKey) {
  const own = rows.find((r) => r[ownerKey] === holderId);
  if (own) return own;
  const before = rows.find((r) => r.seatId === holderId && r[ownerKey] !== holderId);
  return before ? { ...before, inherited: true } : null;
}

module.exports = { splitSeats, seatHolders, seatWork };
