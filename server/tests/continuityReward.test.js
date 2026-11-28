/* Continuity reward contract: fixed INR 500 at the start of every 9th/17th/25th
   session of one trainer/child pair, once-only claims, month-independent
   ordinals, read-only statement rows, and a purely additive payout line. */

const assert = require('assert');
const db = require('../db');
const service = require('../services/continuityRewardService');
const payout = require('../services/payoutService');
const policy = require('../config/policy.json');

let checks = 0;
function equal(actual, expected, label) {
  assert.strictEqual(actual, expected, label);
  checks += 1;
}
function ok(value, label) {
  assert.strictEqual(Boolean(value), true, label);
  checks += 1;
}
function deep(actual, expected, label) {
  assert.deepStrictEqual(actual, expected, label);
  checks += 1;
}
function sortedKeys(value) {
  return Object.keys(value).sort();
}

const seed = Date.now() + '_' + Math.random().toString(36).slice(2, 8);
const trainerA = 'usr_cr_trainer_a_' + seed;
const trainerB = 'usr_cr_trainer_b_' + seed;
const studentA = 'usr_cr_student_a_' + seed;
const studentB = 'usr_cr_student_b_' + seed;
const sessionIds = {};

function sessionFor(trainerId, studentId, tag, index) {
  const id = 'ses_cr_' + tag + '_' + seed + '_' + index;
  sessionIds[tag + ':' + index] = id;
  return { id: id, trainerId: trainerId, studentId: studentId };
}

/* October 20 onwards: the 9th claim is still in October, the 17th and 25th
   are in November, so a month boundary cannot reset the pair. */
function atFor(index) {
  return new Date(Date.UTC(2026, 9, 19 + index, 10, 0, 0)).toISOString();
}
function decAt(index) {
  return new Date(Date.UTC(2026, 11, index, 10, 0, 0)).toISOString();
}

const REWARD_KEYS = [
  'amount',
  'block',
  'createdAt',
  'creditedAt',
  'currency',
  'date',
  'id',
  'ordinal',
  'sessionId',
  'studentId',
  'trainerId',
];
const ENTRY_KEYS = [
  'amount',
  'block',
  'creditedAt',
  'date',
  'id',
  'ordinal',
  'sessionId',
  'studentId',
  'studentName',
  'currency',
];

async function main() {
  equal(service.AMOUNT, 500, 'the fixed reward is INR 500');
  equal(service.CURRENCY, 'INR', 'the reward currency is INR');
  equal(service.INTERVAL, 8, 'the reward interval is eight sessions');
  equal(service.pairKey('t1', 's1'), 't1|s1', 'the pair key is trainer then child');
  equal(service.pairKey(7, 8), '7|8', 'ids are stringified in the pair key');

  db.insertUser({
    id: trainerA,
    name: 'Continuity Trainer A',
    role: 'trainer',
    payPerSession: 350,
  });
  db.insertUser({
    id: trainerB,
    name: 'Continuity Trainer B',
    role: 'trainer',
    payPerSession: 350,
  });
  db.insertUser({ id: studentA, name: 'Continuity Student A', role: 'student' });
  db.insertUser({ id: studentB, name: 'Continuity Student B', role: 'student' });

  for (let index = 1; index <= 25; index += 1) {
    const at = atFor(index);
    const result = await service.creditForSessionStart(
      sessionFor(trainerA, studentA, 'a', index),
      at
    );
    const earns = index === 9 || index === 17 || index === 25;
    equal(result.credited, earns, 'start ' + index + ' credits only at 9/17/25');
    equal(result.duplicate, false, 'start ' + index + ' is a fresh claim');
    equal(result.ordinal, index, 'start ' + index + ' is counted in order');
    if (!earns) {
      equal(result.block, null, 'start ' + index + ' has no reward block');
      equal(result.reward, null, 'start ' + index + ' has no reward row');
    } else {
      const block = (index - 1) / 8;
      equal(result.block, block, 'start ' + index + ' closes block ' + block);
      deep(
        sortedKeys(result.reward).sort(),
        REWARD_KEYS.slice().sort(),
        'reward ' + index + ' stores exactly the ledger keys'
      );
      equal(result.reward.amount, 500, 'reward ' + index + ' is exactly 500');
      equal(result.reward.currency, 'INR', 'reward ' + index + ' is INR');
      equal(result.reward.ordinal, index, 'reward ' + index + ' records its ordinal');
      equal(result.reward.block, block, 'reward ' + index + ' records its block');
      equal(result.reward.creditedAt, at, 'reward ' + index + ' records its credit time');
      equal(result.reward.date, at.slice(0, 10), 'reward ' + index + ' records its day');
      equal(result.reward.createdAt, at, 'reward ' + index + ' records its creation time');
      equal(
        result.reward.sessionId,
        sessionIds['a:' + index],
        'reward ' + index + ' names its session'
      );
    }
    if (index === 13) {
      equal(result.credited, false, 'the first session after the month boundary does not reset');
    }
  }

  const replay = await service.creditForSessionStart(
    sessionFor(trainerA, studentA, 'a', 9),
    atFor(9)
  );
  deep(
    replay,
    { credited: false, duplicate: true, ordinal: 25 },
    'a replayed session start never credits again and reports the current ordinal'
  );
  const rewardRows = (await db.listRecords(service.COLLECTIONS.rewards)).filter(function (row) {
    return row.trainerId === trainerA && row.studentId === studentA;
  });
  equal(rewardRows.length, 3, '25 starts produce exactly three rewards for the pair');

  /* A different child and a different trainer each open their own streak. */
  for (let index = 1; index <= 9; index += 1) {
    const childResult = await service.creditForSessionStart(
      sessionFor(trainerA, studentB, 'child', index),
      decAt(index)
    );
    const trainerResult = await service.creditForSessionStart(
      sessionFor(trainerB, studentA, 'trainer', index),
      decAt(index)
    );
    equal(childResult.credited, index === 9, 'a new child starts a fresh streak');
    equal(trainerResult.credited, index === 9, 'a new trainer starts a fresh streak');
  }

  for (const bad of [
    null,
    {},
    { id: 'ses_incomplete', trainerId: trainerA },
    { id: 'ses_incomplete', studentId: studentA },
    { trainerId: trainerA, studentId: studentA },
  ]) {
    deep(
      await service.creditForSessionStart(bad, decAt(1)),
      { credited: false, skipped: 'invalid_session' },
      'an incomplete session is skipped'
    );
  }

  const november = await service.listRewardsForUser({ id: trainerA }, '2026-11');
  equal(november.length, 2, 'the November statement carries only November rewards');
  november.forEach(function (entry) {
    deep(sortedKeys(entry), ENTRY_KEYS.slice().sort(), 'statement rows use exact public keys');
    equal(entry.studentName, 'Continuity Student A', 'the child display name is resolved');
    equal(entry.amount, 500, 'the statement row keeps the fixed amount');
  });
  const october = await service.listRewardsForUser({ id: trainerA }, '2026-10');
  equal(october.length, 1, 'the October statement carries only the October reward');
  const decemberA = await service.listRewardsForUser({ id: trainerA }, '2026-12');
  equal(decemberA.length, 1, 'a different child reward belongs to the same trainer');
  const decemberB = await service.listRewardsForUser({ id: trainerB }, '2026-12');
  equal(decemberB.length, 1, 'the other trainer has their own December reward');
  deep(await service.listRewardsForUser(null, '2026-11'), [], 'an invalid user has no rewards');
  deep(
    await service.listRewardsForUser({ id: trainerA }, 'not-a-period'),
    [],
    'an invalid period has no rewards'
  );

  const user = {
    id: trainerA,
    name: 'Continuity Trainer A',
    role: 'trainer',
    payPerSession: 350,
    attendanceBonusStreak: 0,
  };
  const context = { trainers: [], allSessions: [], attendance: [], provenance: 'test' };
  const baseline = payout.buildPayout(user, [], '2026-11', policy, context);
  const withRewards = payout.buildPayout(
    user,
    [],
    '2026-11',
    policy,
    Object.assign({}, context, { continuityRewards: november })
  );
  equal(
    withRewards.amount.breakdown.continuityRewards,
    1000,
    'two November rewards add INR 1,000 to the breakdown'
  );
  equal(
    withRewards.amount.value,
    baseline.amount.value + 1000,
    'the payout total increases by exactly the reward total'
  );
  equal(
    withRewards.ratePerSession,
    baseline.ratePerSession,
    'the session rate is unchanged by continuity rewards'
  );
  deep(
    sortedKeys(withRewards.continuityRewards),
    ['amountPerReward', 'count', 'currency', 'entries', 'intervalSessions', 'source', 'value'],
    'the top-level continuity object has exactly the agreed keys'
  );
  equal(
    withRewards.continuityRewards.source,
    'session_start_ledger',
    'the ledger source is explicit'
  );
  equal(withRewards.continuityRewards.currency, 'INR', 'the reward view is INR');
  equal(
    withRewards.continuityRewards.intervalSessions,
    8,
    'the view exposes the eight-session interval'
  );
  equal(withRewards.continuityRewards.amountPerReward, 500, 'the view exposes the fixed amount');
  equal(withRewards.continuityRewards.count, 2, 'the view counts only this trainer and period');
  equal(withRewards.continuityRewards.value, 1000, 'the view value matches the breakdown');
  equal(withRewards.continuityRewards.entries.length, 2, 'the view carries normalized entries');
  ok(/9th\/17th\/\u2026/.test(withRewards.amount.note), 'the statement note explains the cadence');
  const point = withRewards.dailySeries.points.find(function (row) {
    return row.date === november[0].date;
  });
  ok(Boolean(point && point.reward === 500), 'the daily series exposes reward by date');
  equal(point.up, point.daily + 500, 'the chart up value includes the reward');
  equal(point.index, point.net, 'the chart index starts from the first net entry');

  /* A transient write failure after the session claim must not strand the
     block: the service releases every partial fact so the signed retry works. */
  const failTrainer = 'usr_cr_trainer_fail_' + seed;
  const failStudent = 'usr_cr_student_fail_' + seed;
  const failPair = service.pairKey(failTrainer, failStudent);
  for (let index = 1; index <= 8; index += 1) {
    await service.creditForSessionStart(
      sessionFor(failTrainer, failStudent, 'fail', index),
      atFor(index)
    );
  }
  const failedSession = sessionFor(failTrainer, failStudent, 'fail', 9);
  const originalPutRecord = db.putRecord;
  let failNextPairWrite = true;
  db.putRecord = function (collection, recordKey, value) {
    if (failNextPairWrite && collection === service.COLLECTIONS.pairState) {
      failNextPairWrite = false;
      throw new Error('transient pair write failure');
    }
    return originalPutRecord(collection, recordKey, value);
  };
  let thrown = null;
  try {
    await service.creditForSessionStart(failedSession, atFor(9));
  } catch (error) {
    thrown = error;
  }
  db.putRecord = originalPutRecord;
  ok(
    Boolean(thrown && /transient pair write/.test(thrown.message)),
    'the transient failure is surfaced'
  );
  equal(
    db.getRecord(service.COLLECTIONS.pairState, failPair).count,
    8,
    'the pair ordinal is restored after a failed write'
  );
  ok(
    !db.getRecord(service.COLLECTIONS.sessionStarts, failedSession.id),
    'the session-start claim is released after a failed write'
  );
  const recovered = await service.creditForSessionStart(failedSession, atFor(9));
  equal(recovered.credited, true, 'the replayed ninth start credits after recovery');
  equal(recovered.ordinal, 9, 'the replay keeps the true ninth ordinal');
  equal(recovered.reward.amount, 500, 'the replay credits exactly the fixed reward');

  console.log('continuityReward: ' + checks + ' assertions passed');
}

main().catch(function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
