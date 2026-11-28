/* ==========================================================================
   MATHIFY — fixed continuity reward for trainer/child pairs

   Founder-confirmed rule: a fixed INR 500 credit at the start of the 9th,
   17th, 25th, ... server-confirmed session of the SAME trainer/child pair.
   Only a different trainer or a different child resets the streak; calendar
   months never do. This is additive and independent of the session rate,
   founder gratitude, MVT, slot pay and fine rules.

   All four facts live in existing service-only generic records: the once-only
   session-start claim, the per-pair ordinal, the reward ledger row, and the
   user lookup for display names. Strict inserts make replays harmless.
   ========================================================================== */

const db = require('../db');

const AMOUNT = 500;
const CURRENCY = 'INR';
const INTERVAL = 8;

const COLLECTIONS = {
  sessionStarts: 'continuity_session_starts',
  pairState: 'continuity_pair_state',
  rewards: 'continuity_rewards',
};

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}/;

function pairKey(trainerId, studentId) {
  return String(trainerId) + '|' + String(studentId);
}

function present(value) {
  if (value === undefined || value === null) return false;
  return String(value).trim().length > 0;
}

function stampAt(at) {
  if (at instanceof Date && !Number.isNaN(at.getTime())) return at.toISOString();
  if (typeof at === 'number' && Number.isFinite(at)) return new Date(at).toISOString();
  const value = String(at || '');
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  return new Date().toISOString();
}

function countOf(state) {
  const value = Number(state && state.count);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function normalizeReward(row, studentName) {
  return {
    id: row && row.id ? String(row.id) : null,
    date: row && row.date ? String(row.date).slice(0, 10) : null,
    sessionId: row && row.sessionId ? String(row.sessionId) : null,
    studentId: row && row.studentId ? String(row.studentId) : null,
    studentName: studentName || null,
    ordinal: row && Number.isFinite(Number(row.ordinal)) ? Number(row.ordinal) : null,
    block: row && Number.isFinite(Number(row.block)) ? Number(row.block) : null,
    amount: row && Number.isFinite(Number(row.amount)) ? Number(row.amount) : 0,
    currency: (row && row.currency) || CURRENCY,
    creditedAt: row && row.creditedAt ? String(row.creditedAt) : null,
  };
}

/* Claim the start first. A replayed event id is already stopped upstream by
   the webhook claim; this second once-only claim also stops a second event id
   that names the same session. */
async function creditForSessionStart(session, at) {
  if (
    !session ||
    !present(session.id) ||
    !present(session.trainerId) ||
    !present(session.studentId)
  ) {
    return { credited: false, skipped: 'invalid_session' };
  }

  const sessionId = String(session.id);
  const trainerId = String(session.trainerId);
  const studentId = String(session.studentId);
  const stamp = stampAt(at);
  const key = pairKey(trainerId, studentId);
  const previousState = await db.getRecord(COLLECTIONS.pairState, key);

  const claim = await db.insertRecordOnce(COLLECTIONS.sessionStarts, sessionId, {
    id: sessionId,
    trainerId: trainerId,
    studentId: studentId,
    at: stamp,
    claimedAt: stamp,
  });

  if (!claim || claim.claimed !== true) {
    const claimed = (claim && claim.data) || null;
    const claimedKey = pairKey(
      claimed && present(claimed.trainerId) ? claimed.trainerId : trainerId,
      claimed && present(claimed.studentId) ? claimed.studentId : studentId
    );
    const state = await db.getRecord(COLLECTIONS.pairState, claimedKey);
    return {
      credited: false,
      duplicate: true,
      ordinal: state ? countOf(state) : null,
    };
  }

  /* The claim is only final once the ordinal and any reward are written. If a
     live write fails midway, release every partial fact so LiveKit's retry can
     replay the same signed room_start without permanently losing the block. */
  let released = false;
  async function releaseClaim() {
    if (released) return;
    released = true;
    try {
      if (previousState) await db.putRecord(COLLECTIONS.pairState, key, previousState);
      else await db.deleteRecord(COLLECTIONS.pairState, key);
    } catch (error) {
      /* Keep the original failure as the reported error. */
    }
    try {
      await db.deleteRecord(COLLECTIONS.sessionStarts, sessionId);
    } catch (error) {
      /* The webhook replay claim is released separately by the route. */
    }
  }

  const count = countOf(previousState) + 1;
  let block = null;
  let reward = null;
  try {
    await db.putRecord(COLLECTIONS.pairState, key, {
      key: key,
      trainerId: trainerId,
      studentId: studentId,
      count: count,
      updatedAt: stamp,
    });

    if (count > 1 && (count - 1) % INTERVAL === 0) {
      block = (count - 1) / INTERVAL;
      const rewardId = key + '|' + block;
      const row = {
        id: rewardId,
        trainerId: trainerId,
        studentId: studentId,
        sessionId: sessionId,
        ordinal: count,
        block: block,
        amount: AMOUNT,
        currency: CURRENCY,
        creditedAt: stamp,
        date: stamp.slice(0, 10),
        createdAt: stamp,
      };
      /* The strict insert is the last guard: even a retried ordinal cannot
         produce two ledger rows for one block. */
      const inserted = await db.insertRecordOnce(COLLECTIONS.rewards, rewardId, row);
      if (!inserted || inserted.claimed !== true) {
        await releaseClaim();
        return { credited: false, duplicate: true, ordinal: countOf(previousState) };
      }
      reward = (inserted && inserted.data) || row;
    }
  } catch (error) {
    await releaseClaim();
    throw error;
  }

  return {
    credited: Boolean(reward),
    duplicate: false,
    ordinal: count,
    block: block,
    reward: reward,
  };
}

/* Read-only statement view. Missing child accounts simply leave the display
   name null; the ledger itself is untouched. */
async function listRewardsForUser(user, period) {
  if (!user || !present(user.id) || !PERIOD_PATTERN.test(String(period))) return [];
  let rows = [];
  try {
    rows = await db.listRecords(COLLECTIONS.rewards);
  } catch (error) {
    return [];
  }
  if (!Array.isArray(rows)) return [];

  const trainerId = String(user.id);
  const entries = [];
  for (const row of rows) {
    if (!row || String(row.trainerId) !== trainerId) continue;
    const day = String(row.date || row.creditedAt || '');
    if (day.slice(0, 7) !== period || !ISO_DAY_PATTERN.test(day)) continue;
    let studentName = null;
    if (present(row.studentId)) {
      try {
        const student = await Promise.resolve(db.findUserById(row.studentId));
        studentName = student && present(student.name) ? String(student.name) : null;
      } catch (error) {
        studentName = null;
      }
    }
    entries.push(normalizeReward(row, studentName));
  }

  entries.sort(function (left, right) {
    const byTime = String(left.creditedAt || left.date || '').localeCompare(
      String(right.creditedAt || right.date || '')
    );
    return byTime || Number(left.ordinal || 0) - Number(right.ordinal || 0);
  });
  return entries;
}

module.exports = {
  AMOUNT: AMOUNT,
  CURRENCY: CURRENCY,
  INTERVAL: INTERVAL,
  COLLECTIONS: COLLECTIONS,
  pairKey: pairKey,
  creditForSessionStart: creditForSessionStart,
  listRewardsForUser: listRewardsForUser,
};
