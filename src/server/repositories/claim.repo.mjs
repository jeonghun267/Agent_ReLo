const toClaimRow = row => row ? {
  id: row.id,
  ownerId: row.owner_id,
  payload: JSON.parse(row.payload),
  state: row.state,
  version: row.version,
  dataRev: row.data_rev,
  deletedAt: row.deleted_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
} : null;

export function createClaimRepository(db) {
  return {
    findRow(ownerId, id, {includeDeleted = false} = {}) {
      const sql = 'SELECT * FROM claims WHERE id = ? AND owner_id = ?' + (includeDeleted ? '' : ' AND deleted_at IS NULL');
      return toClaimRow(db.prepare(sql).get(id, ownerId));
    },

    listRows(ownerId, {deleted = false} = {}) {
      const sql = `SELECT * FROM claims WHERE owner_id = ? AND deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'} ORDER BY updated_at DESC`;
      return db.prepare(sql).all(ownerId).map(toClaimRow);
    },

    listAllRows(ownerId) {
      return db.prepare('SELECT * FROM claims WHERE owner_id = ? ORDER BY created_at').all(ownerId).map(toClaimRow);
    },

    // Date bounds cover all supported timezones. The service checks each deadline in its own zone.
    listTimedReviewCandidates(earliestDate, latestDate, replyCutoff) {
      return db.prepare(`SELECT c.id, c.owner_id AS ownerId FROM claims c JOIN users u ON u.id = c.owner_id
        WHERE c.deleted_at IS NULL AND c.state NOT IN ('recovered', 'completed', 'waived')
          AND u.agent_auto_at IS NOT NULL AND u.ai_consent_at IS NOT NULL
          AND (json_extract(c.payload, '$.deadline') BETWEEN ? AND ? OR (
            c.state = 'awaiting' AND EXISTS (
              SELECT 1 FROM drafts d JOIN draft_submissions s ON s.draft_id = d.id AND s.owner_id = d.owner_id
              WHERE d.owner_id = c.owner_id AND d.claim_id = c.id AND s.submitted_at <= ?
            )
          ))
        ORDER BY json_extract(c.payload, '$.deadline') IS NULL, json_extract(c.payload, '$.deadline'), c.id`)
        .all(earliestDate, latestDate, replyCutoff);
    },

    insert({id, ownerId, payload, state, createdAt}) {
      db.prepare('INSERT INTO claims(id, owner_id, payload, state, version, data_rev, deleted_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, NULL, ?, ?)')
        .run(id, ownerId, JSON.stringify(payload), state, createdAt, createdAt);
    },

    // Every change bumps version (optimistic locking). factsChanged also bumps
    // data_rev, which invalidates inquiry drafts written from older facts.
    update(ownerId, id, {payload, state, deletedAt, factsChanged = false, updatedAt}) {
      const sets = ['version = version + 1', 'updated_at = ?'];
      const values = [updatedAt];
      if (factsChanged) sets.push('data_rev = data_rev + 1');
      if (payload !== undefined) { sets.push('payload = ?'); values.push(JSON.stringify(payload)); }
      if (state !== undefined) { sets.push('state = ?'); values.push(state); }
      if (deletedAt !== undefined) { sets.push('deleted_at = ?'); values.push(deletedAt); }
      db.prepare(`UPDATE claims SET ${sets.join(', ')} WHERE id = ? AND owner_id = ?`).run(...values, id, ownerId);
    },
  };
}
