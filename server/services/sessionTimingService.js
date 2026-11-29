/* Scheduled-time rules for trainer pay and the classroom clock.
 *
 * Confirmed by the founder on 2026-11-26:
 *  - the room opens 10 minutes early, but opening the room does not start the
 *    class clock;
 *  - the clock starts only when the trainer is present in the session. An
 *    early trainer starts it at one minute before the allotted time (-01:00);
 *    a later trainer starts it at their verified join time;
 *  - 5-9 minutes late = half session pay;
 *  - 10+ minutes late = no session pay;
 *  - 15+ minutes late = no session pay and no extra fine (pay forfeited);
 *  - the trainer must deliver 50 teaching minutes inside the 60-minute pay
 *    window that runs from one minute before the scheduled start (-01:00) to
 *    59 minutes after it (+59:00). Reconnects are summed, not reset.
 *
 * Dashboard login and RTC token requests are not presence. Only verified
 * LiveKit webhooks and active heartbeats can supply `trainerJoinedAt` here.
 * Legacy sessions without timing evidence keep a neutral factor of 1 so old
 * payout statements are not rewritten silently.
 *
 * Founder update: when every trainer-owned planner topic check is signed off,
 * the lesson is considered delivered. Time bands and pay gates are waived so
 * the trainer may end early and still get full pay with no fine.
 *
 * Pro-rated pay: once the eligibility gate is met, base pay is the session rate
 * divided by the standard 50 minutes and multiplied by the trainer's counted
 * teaching minutes, capped at the 55-minute server close. There is no separate
 * extension reward and no early-exit fine. */
const appPolicy = require('../config/policy.json');

const MINUTE_MS = 60 * 1000;
const DEFAULTS = {
  clockStartOffsetMinutes: -1,
  requiredTeachingMinutes: 50,
  completionWindowMinutes: 60,
  completionWindowStartOffsetMinutes: -1,
};
/* Session lifetime is the same for demos and regular classes: a 50-minute
   teaching requirement, a five-minute warning at 50 and a server-owned close
   at 55. The close is enforced by the server, never by a browser timer. */
const DEFAULT_REGULAR_LIFETIME = {
  durationMinutes: 50,
  warningAtMinutes: 50,
  closeAtMinutes: 55,
  requiredTeachingMinutes: 50,
  completionWindowMinutes: 60,
  completionWindowStartOffsetMinutes: -1,
};
const DEFAULT_LIFETIME = {
  regular: DEFAULT_REGULAR_LIFETIME,
  demo: Object.assign({}, DEFAULT_REGULAR_LIFETIME),
};
const DEFAULT_BANDS = [
  {
    fromMinutes: 0,
    toMinutes: 5,
    payFactor: 1,
    code: 'on_time',
    label: 'Full pay',
    fineSessions: 0,
  },
  {
    fromMinutes: 5,
    toMinutes: 10,
    payFactor: 0.5,
    code: 'half_pay',
    label: 'Half pay',
    fineSessions: 0,
  },
  {
    fromMinutes: 10,
    toMinutes: 15,
    payFactor: 0,
    code: 'no_pay',
    label: 'No pay',
    fineSessions: 0,
  },
  {
    fromMinutes: 15,
    toMinutes: null,
    payFactor: 0,
    code: 'no_pay_fine_forfeited',
    label: 'No pay',
    fineSessions: 0,
  },
];

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function lifetimeValues(values, defaults) {
  const configured = values && typeof values === 'object' ? values : {};
  return {
    durationMinutes: positiveNumber(configured.durationMinutes, defaults.durationMinutes),
    warningAtMinutes: positiveNumber(configured.warningAtMinutes, defaults.warningAtMinutes),
    closeAtMinutes: positiveNumber(configured.closeAtMinutes, defaults.closeAtMinutes),
    requiredTeachingMinutes: positiveNumber(
      configured.requiredTeachingMinutes,
      defaults.requiredTeachingMinutes
    ),
    completionWindowMinutes: positiveNumber(
      configured.completionWindowMinutes,
      defaults.completionWindowMinutes
    ),
    completionWindowStartOffsetMinutes: Number.isFinite(
      Number(configured.completionWindowStartOffsetMinutes)
    )
      ? Number(configured.completionWindowStartOffsetMinutes)
      : defaults.completionWindowStartOffsetMinutes,
  };
}

function settings() {
  const configured =
    appPolicy.sessionTiming && typeof appPolicy.sessionTiming === 'object'
      ? appPolicy.sessionTiming
      : {};
  const offset = Number(configured.clockStartOffsetMinutes);
  const required = Number(configured.requiredTeachingMinutes);
  const window = Number(configured.completionWindowMinutes);
  const windowStartOffset = Number(configured.completionWindowStartOffsetMinutes);
  const configuredBands =
    appPolicy.payout && Array.isArray(appPolicy.payout.lateJoinBands)
      ? appPolicy.payout.lateJoinBands
      : DEFAULT_BANDS;
  const bands = configuredBands.length ? configuredBands : DEFAULT_BANDS;
  return {
    clockStartOffsetMinutes: Number.isFinite(offset) ? offset : DEFAULTS.clockStartOffsetMinutes,
    requiredTeachingMinutes:
      Number.isFinite(required) && required > 0 ? required : DEFAULTS.requiredTeachingMinutes,
    completionWindowMinutes:
      Number.isFinite(window) && window > 0 ? window : DEFAULTS.completionWindowMinutes,
    completionWindowStartOffsetMinutes: Number.isFinite(windowStartOffset)
      ? windowStartOffset
      : DEFAULTS.completionWindowStartOffsetMinutes,
    lifetime: {
      regular: lifetimeValues(
        configured.lifetime && configured.lifetime.regular,
        DEFAULT_LIFETIME.regular
      ),
      demo: lifetimeValues(configured.lifetime && configured.lifetime.demo, DEFAULT_LIFETIME.demo),
    },
    bands: bands,
  };
}

function isDemoSession(session) {
  if (!session) return false;
  if (session.classType === 'demo' || session.isDemo === true) return true;
  return Boolean(session.demoId);
}

/* Presence snapshots and finalized session.presence rows carry the same
   participant counts. These readers work with either shape so the pay gate,
   the cue and the serializer never disagree about the source of truth. */
function presenceFrom(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return {};
  return snapshot.presence && typeof snapshot.presence === 'object' ? snapshot.presence : snapshot;
}

/* Topic checks are the trainer-owned planner sign-offs. A correct child answer
   marks the current check complete, and the trainer can also sign a check off
   explicitly; only the persisted planner rows count here. A session with no
   checks is legacy and keeps the time-based rules. */
function topicChecksFromItems(items, source) {
  const rows = (Array.isArray(items) ? items : []).filter(Boolean);
  let completed = 0;
  rows.forEach(function (item) {
    if (item.isCompleted === true || item.is_completed === true || item.done === true) {
      completed += 1;
    }
  });
  return {
    total: rows.length,
    completed: completed,
    complete: rows.length > 0 && completed === rows.length,
    source: source || 'planner_items',
  };
}

function topicChecksFrom(session) {
  const presence = presenceFrom(session);
  const stored = presence.topicChecks || (session && session.topicChecks);
  if (!stored || typeof stored !== 'object') {
    return { total: 0, completed: 0, complete: false, source: 'none' };
  }
  const total = Number(stored.total);
  const completed = Number(stored.completed);
  if (!Number.isFinite(total) || !Number.isFinite(completed)) {
    return { total: 0, completed: 0, complete: false, source: 'none' };
  }
  return {
    total: total,
    completed: completed,
    complete: total > 0 && (stored.complete === true || completed >= total),
    source: stored.source || 'planner_items',
  };
}

/* Planner completion is measured against the checks persisted for this session.
   A session with no checks stays legacy: the 40% payroll-review flag cannot be
   inferred from an empty plan. Completion never changes pay by itself. */
function plannerCompletionFrom(session) {
  const checks = topicChecksFrom(session);
  const configured = appPolicy.payout && Number(appPolicy.payout.minPlannerCompletionRate);
  const minRate =
    Number.isFinite(configured) && configured >= 0 && configured <= 1 ? configured : 0.4;
  const rate = checks.total > 0 ? checks.completed / checks.total : 0;
  return {
    total: checks.total,
    completed: checks.completed,
    rate: Math.round(rate * 100) / 100,
    minRate: minRate,
    complete: checks.complete,
    belowMinimum: checks.total > 0 && !checks.complete && rate < minRate,
    source: checks.source,
  };
}

function hasTrainerTiming(joinedAt, activeSeconds) {
  return Boolean(joinedAt) || nonNegativeSeconds(activeSeconds) !== null;
}

function proRatedPaySettings() {
  const configured = (appPolicy.payout && appPolicy.payout.proRatedPay) || {};
  const standard = positiveNumber(configured.standardSessionMinutes, 50);
  const max = positiveNumber(configured.maxSessionMinutes, 55);
  return {
    standardMinutes: standard,
    maxMinutes: Math.max(standard, max),
    maxFactor: Math.max(standard, max) / standard,
  };
}

/* Base pay follows taught time, not a binary 50-minute cliff. Whole counted
   teaching minutes are divided by the standard 50 minutes and capped at the
   55-minute close, so a valid 55-minute class pays at most 110% of the rate. */
function evaluatePayProration(session, activeSeconds) {
  const config = proRatedPaySettings();
  const seconds = nonNegativeSeconds(activeSeconds);
  const result = {
    taughtSeconds: null,
    taughtMinutes: null,
    billableMinutes: null,
    standardMinutes: config.standardMinutes,
    maxMinutes: config.maxMinutes,
    maxFactor: config.maxFactor,
    factor: 1,
    code: 'NO_TEACHING_TIME',
  };
  if (seconds === null) return result;
  const taughtMinutes = Math.floor(seconds / 60);
  const billableMinutes = Math.min(taughtMinutes, config.maxMinutes);
  result.taughtSeconds = Math.floor(seconds);
  result.taughtMinutes = taughtMinutes;
  result.billableMinutes = billableMinutes;
  result.factor = Math.round((billableMinutes / config.standardMinutes) * 10000) / 10000;
  result.code =
    billableMinutes >= config.standardMinutes
      ? 'FULL_OR_CAPPED_TEACHING_TIME'
      : 'PRORATED_TEACHING_TIME';
  return result;
}

function nonNegativeSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function policyMinute(key, fallback) {
  const configured = appPolicy.presence && Number(appPolicy.presence[key]);
  return Number.isFinite(configured) && configured > 0 ? configured : fallback;
}

function participantFor(presence, role) {
  return presence.participants && presence.participants[role] ? presence.participants[role] : null;
}

function studentJoinedInPresence(presence) {
  if (presence.payoutRequirement && typeof presence.payoutRequirement.studentJoined === 'boolean') {
    return presence.payoutRequirement.studentJoined;
  }
  const student = participantFor(presence, 'student');
  return Boolean(presence.studentJoinedAt || (student && student.joinedAt));
}

function studentStillPresentIn(presence) {
  if (typeof presence.studentStillPresent === 'boolean') return presence.studentStillPresent;
  const student = participantFor(presence, 'student');
  if (!student || student.leftAt) return false;
  const state = presence.studentState || student.state;
  return state === 'active' || state === 'joined' || state === 'idle';
}

function countedSecondsFor(presence, role, keys) {
  const participant = participantFor(presence, role);
  const sources = [participant && participant.countedSeconds];
  keys.forEach(function (key) {
    sources.push(presence[key]);
  });
  for (let index = 0; index < sources.length; index += 1) {
    const seconds = nonNegativeSeconds(sources[index]);
    if (seconds !== null) return seconds;
  }
  return 0;
}

function studentCountedSecondsFrom(presence) {
  return countedSecondsFor(presence, 'student', [
    'studentCountedSeconds',
    'studentActiveSecondsInWindow',
  ]);
}

function trainerCountedSecondsFrom(presence) {
  return countedSecondsFor(presence, 'trainer', [
    'trainerCountedSeconds',
    'trainerActiveSecondsInWindow',
  ]);
}

function studentPayGateMetFor(presence) {
  if (typeof presence.studentPayGateMet === 'boolean') return presence.studentPayGateMet;
  if (
    presence.payoutRequirement &&
    typeof presence.payoutRequirement.studentPayGateMet === 'boolean'
  ) {
    return presence.payoutRequirement.studentPayGateMet;
  }
  if (!studentJoinedInPresence(presence)) return true;
  /* No explicit flag: derive it from counted evidence and fail closed when
     neither count field is available. A finalized payoutEligible:true is the
     legacy snapshot's positive gate evidence. */
  const counted = nonNegativeSeconds(presence.studentCountedSeconds);
  const candidate =
    counted === null ? nonNegativeSeconds(presence.studentActiveSecondsInWindow) : counted;
  if (candidate !== null) {
    return candidate >= policyMinute('studentMinPayGateMinutes', 35) * 60;
  }
  return presence.payoutEligible === true;
}

function gateFineSessions() {
  const configured =
    appPolicy.payout &&
    appPolicy.payout.studentPayGateFine &&
    Number(appPolicy.payout.studentPayGateFine.fineSessions);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1;
}

/* The five-minute cue is quota-gated, not wall-clock-gated. With a child both
   the 35-minute child gate and the 50-minute trainer gate must be counted;
   without a child the 15-minute trainer presence rule is enough. */
function minimumQuota(snapshot) {
  const presence = presenceFrom(snapshot);
  const childJoined = studentJoinedInPresence(presence);
  const trainerCountedSeconds = trainerCountedSecondsFrom(presence);
  const quota = {
    childJoined: false,
    childStillPresent: false,
    childRequiredSeconds: 0,
    childCountedSeconds: 0,
    trainerRequiredSeconds: 0,
    trainerCountedSeconds: trainerCountedSeconds,
    reached: false,
    cueSeconds: 300,
  };

  if (childJoined) {
    const childRequiredSeconds = policyMinute('studentMinPayGateMinutes', 35) * 60;
    const trainerRequiredSeconds = policyMinute('trainerMinPresentWithStudentMinutes', 50) * 60;
    const childCountedSeconds = studentCountedSecondsFrom(presence);
    quota.childJoined = true;
    quota.childStillPresent = studentStillPresentIn(presence);
    quota.childRequiredSeconds = childRequiredSeconds;
    quota.childCountedSeconds = childCountedSeconds;
    quota.trainerRequiredSeconds = trainerRequiredSeconds;
    quota.reached =
      childCountedSeconds >= childRequiredSeconds &&
      trainerCountedSeconds >= trainerRequiredSeconds;
  } else {
    quota.trainerRequiredSeconds = policyMinute('trainerMinPresentMinutes', 15) * 60;
    quota.reached = trainerCountedSeconds >= quota.trainerRequiredSeconds;
  }
  return quota;
}

function lifetimeFor(session) {
  const config = settings();
  return isDemoSession(session) ? config.lifetime.demo : config.lifetime.regular;
}

function parseTime(value) {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function scheduledStart(session) {
  if (!session) return null;
  return parseTime(session.scheduledAt || session.startsAt || session.startedAt || session.date);
}

function signedClock(seconds) {
  const negative = seconds < 0;
  const absolute = Math.abs(Math.floor(seconds));
  const minutes = Math.floor(absolute / 60);
  const remainder = absolute % 60;
  return (
    (negative ? '-' : '') +
    String(minutes).padStart(2, '0') +
    ':' +
    String(remainder).padStart(2, '0')
  );
}

/* The clock is trainer-gated. A trainer who is present before the -01:00 mark
 * still waits at -01:00; a trainer who arrives after it starts the clock when
 * their verified session presence begins. */
function clock(session, now, trainerJoinedAt, options) {
  const config = settings();
  const lifetime = lifetimeFor(session);
  const classType = isDemoSession(session) ? 'demo' : 'regular';
  const start = scheduledStart(session);
  if (start === null) {
    return {
      scheduledStartsAt: null,
      clockStartsAt: null,
      clockStartOffsetMinutes: config.clockStartOffsetMinutes,
      classType: classType,
      lifetime: lifetime,
      durationSeconds: lifetime.durationMinutes * 60,
      warningAtSeconds: lifetime.warningAtMinutes * 60,
      closeAtSeconds: lifetime.closeAtMinutes * 60,
      lifetimeElapsedSeconds: null,
      secondsUntilWarning: null,
      secondsUntilClose: null,
      warningReached: false,
      closeReached: false,
      countdownDisplay: signedClock(lifetime.closeAtMinutes * 60),
      waitingForTrainer: true,
      offsetSeconds: null,
      elapsedSeconds: null,
      display: '-00:00',
      activeSecondsInWindow: null,
      timerSeconds: null,
      timerRunning: false,
      windowEndsAt: null,
      requiredTeachingMinutes: lifetime.requiredTeachingMinutes,
    };
  }

  const threshold = start + config.clockStartOffsetMinutes * MINUTE_MS;
  const joined = parseTime(trainerJoinedAt);
  const asOf = parseTime(now) || (Number.isFinite(Number(now)) ? Number(now) : Date.now());
  const clockStart = joined === null ? null : Math.max(threshold, joined);
  /* An early trainer sees -01:00 at the one-minute mark and 00:00 at the
     allotted start. A trainer who arrives later starts at 00:00 on join. */
  const earlyAnchor = clockStart !== null && clockStart === threshold;
  const displayAnchor = clockStart === null ? null : earlyAnchor ? start : clockStart;
  const offsetSeconds = displayAnchor === null ? null : Math.floor((asOf - displayAnchor) / 1000);
  const elapsedSeconds = clockStart === null ? null : Math.floor((asOf - clockStart) / 1000);
  /* The class clock shown to the room starts at the scheduled time for an early
     trainer and at the verified join time for a late one. Warning and close are
     measured on that same clock so the five-minute countdown is honest. */
  const lifetimeElapsed =
    displayAnchor === null ? null : Math.max(0, Math.floor((asOf - displayAnchor) / 1000));
  const warningAtSeconds = lifetime.warningAtMinutes * 60;
  const closeAtSeconds = lifetime.closeAtMinutes * 60;
  /* The visible teaching clock is the reconnect-safe active total inside the
     pay window, not a wall-clock interval. It starts at zero whether the
     trainer arrived early or late, freezes on a drop and resumes from the
     same total. `display` above keeps the separate -01:00 room countdown. */
  const opts = options || {};
  const activeSeconds = Number.isFinite(Number(opts.trainerActiveSeconds))
    ? Number(opts.trainerActiveSeconds)
    : null;
  const timerSeconds = activeSeconds === null ? null : Math.max(0, Math.floor(activeSeconds));

  return {
    scheduledStartsAt: new Date(start).toISOString(),
    /* For a recorded join, the earliest possible start is -01:00. */
    clockStartsAt: clockStart === null ? null : new Date(clockStart).toISOString(),
    earliestClockStartsAt: new Date(threshold).toISOString(),
    clockStartOffsetMinutes: config.clockStartOffsetMinutes,
    classType: classType,
    lifetime: lifetime,
    durationSeconds: lifetime.durationMinutes * 60,
    warningAtSeconds: warningAtSeconds,
    closeAtSeconds: closeAtSeconds,
    lifetimeElapsedSeconds: lifetimeElapsed,
    secondsUntilWarning: lifetimeElapsed === null ? null : warningAtSeconds - lifetimeElapsed,
    secondsUntilClose: lifetimeElapsed === null ? null : closeAtSeconds - lifetimeElapsed,
    warningReached: lifetimeElapsed !== null && lifetimeElapsed >= warningAtSeconds,
    closeReached: lifetimeElapsed !== null && lifetimeElapsed >= closeAtSeconds,
    countdownDisplay: signedClock(Math.max(0, closeAtSeconds - (lifetimeElapsed || 0))),
    waitingForTrainer: clockStart === null,
    startedByTrainerPresence: clockStart !== null,
    offsetSeconds: offsetSeconds,
    elapsedSeconds: elapsedSeconds === null ? null : Math.max(0, elapsedSeconds),
    display: offsetSeconds === null ? '-00:00' : signedClock(offsetSeconds),
    activeSecondsInWindow: activeSeconds,
    timerSeconds: timerSeconds,
    timerRunning: opts.timerRunning === true && timerSeconds !== null,
    timerDisplay: timerSeconds === null ? '-00:00' : signedClock(timerSeconds),
    windowStartsAt: completionWindowStart(session)
      ? new Date(completionWindowStart(session)).toISOString()
      : null,
    windowEndsAt: completionWindowEnd(session)
      ? new Date(completionWindowEnd(session)).toISOString()
      : null,
    requiredTeachingMinutes: lifetime.requiredTeachingMinutes,
  };
}

function lateJoin(session, joinedAt) {
  const config = settings();
  const start = scheduledStart(session);
  const joined = parseTime(joinedAt);
  if (start === null || joined === null) {
    return {
      lateMinutes: null,
      factor: 1,
      band: 'NO_JOIN_TIME',
      label: 'No join time recorded',
      fine: 0,
      code: 'NO_JOIN_TIME',
    };
  }
  const lateMinutes = Math.max(0, (joined - start) / MINUTE_MS);
  /* Demo and regular classes share the same late bands and fine policy. */
  const bands = config.bands;
  const band =
    bands.find(function (entry) {
      const from = Number(entry.fromMinutes) || 0;
      const to =
        entry.toMinutes === null || entry.toMinutes === undefined
          ? Infinity
          : Number(entry.toMinutes);
      return lateMinutes >= from && lateMinutes < to;
    }) || bands[bands.length - 1];
  const fineSessions = Number.isFinite(Number(band.fineSessions)) ? Number(band.fineSessions) : 0;
  return {
    lateMinutes: Math.floor(lateMinutes * 100) / 100,
    factor: Number.isFinite(Number(band.payFactor)) ? Number(band.payFactor) : 1,
    band: band.code,
    label: band.label,
    fine: fineSessions,
    fineSessions: fineSessions,
    code: band.code,
  };
}

/* The regular pay window is -01:00 to +59:00: sixty minutes measured from the
   scheduled start, not from the trainer's join. Join time still anchors the
   displayed clock and the late-band factor. */
function completionWindowStart(session) {
  const start = scheduledStart(session);
  if (start === null) return null;
  return start + lifetimeFor(session).completionWindowStartOffsetMinutes * MINUTE_MS;
}

function completionWindowEnd(session) {
  const start = completionWindowStart(session);
  if (start === null) return null;
  return start + lifetimeFor(session).completionWindowMinutes * MINUTE_MS;
}

function evaluateCompletion(session, activeSeconds, requiredOverride) {
  const lifetime = lifetimeFor(session);
  const requiredMinutes =
    Number.isFinite(Number(requiredOverride)) && Number(requiredOverride) > 0
      ? Number(requiredOverride)
      : lifetime.requiredTeachingMinutes;
  const seconds = Number.isFinite(Number(activeSeconds))
    ? Math.max(0, Number(activeSeconds))
    : null;
  const windowStart = completionWindowStart(session);
  const end = completionWindowEnd(session);
  if (seconds === null) {
    return {
      activeSeconds: null,
      activeMinutes: null,
      requiredMinutes: requiredMinutes,
      windowMinutes: lifetime.completionWindowMinutes,
      windowStartsAt: windowStart ? new Date(windowStart).toISOString() : null,
      windowEndsAt: end ? new Date(end).toISOString() : null,
      completed: null,
      factor: 1,
      code: 'NO_WINDOW_DATA',
    };
  }
  const completed = seconds >= requiredMinutes * 60;
  return {
    activeSeconds: Math.floor(seconds),
    activeMinutes: Math.floor(seconds / 60),
    requiredMinutes: requiredMinutes,
    windowMinutes: lifetime.completionWindowMinutes,
    windowStartsAt: windowStart ? new Date(windowStart).toISOString() : null,
    windowEndsAt: end ? new Date(end).toISOString() : null,
    completed: completed,
    factor: completed ? 1 : 0,
    code: completed ? 'COMPLETED_IN_WINDOW' : 'REQUIRED_MINUTES_NOT_MET',
  };
}

function evaluatePayoutTiming(session) {
  const presence = presenceFrom(session);
  const joinedAt = presence.trainerJoinedAt || (session && session.trainerJoinedAt) || null;
  const activeSeconds = presence.trainerActiveSecondsInWindow;
  const hasTiming = hasTrainerTiming(joinedAt, activeSeconds);
  const studentJoined = studentJoinedInPresence(presence);
  const gateMinutes = policyMinute('studentMinPayGateMinutes', 35);
  const trainerOnlyMinutes = policyMinute('trainerMinPresentMinutes', 15);
  const studentCountedSeconds = studentCountedSecondsFrom(presence);
  const trainerCountedSeconds = trainerCountedSecondsFrom(presence);
  const studentPayGateMet = studentJoined ? studentPayGateMetFor(presence) : true;
  const trainerGateMet = trainerCountedSeconds >= trainerOnlyMinutes * 60;
  const late = lateJoin(session, joinedAt);
  const topicChecks = topicChecksFrom(session);
  const plannerCompletion = plannerCompletionFrom(session);
  const payProration = evaluatePayProration(session, activeSeconds);
  const timingDetails = {
    joinedAt: joinedAt,
    studentJoined: studentJoined,
    studentPayGateMet: studentPayGateMet,
    studentRequiredMinutes: gateMinutes,
    studentCountedSeconds: studentCountedSeconds,
    trainerCountedSeconds: trainerCountedSeconds,
    trainerOnlyRequiredMinutes: trainerOnlyMinutes,
    trainerGateMet: trainerGateMet,
    lateApplied: studentJoined && !topicChecks.complete,
    late: late,
    topicChecks: topicChecks,
    plannerCompletion: plannerCompletion,
    payProration: payProration,
    payCapFactor: payProration.maxFactor,
  };
  const lifetime = lifetimeFor(session);
  const requiredMinutes =
    presence.payoutRequirement && presence.payoutRequirement.requiredTrainerMinutes
      ? Number(presence.payoutRequirement.requiredTrainerMinutes)
      : studentJoined
        ? lifetime.requiredTeachingMinutes
        : trainerOnlyMinutes;
  const completion = evaluateCompletion(session, activeSeconds, requiredMinutes);

  /* Every signed-off topic check is server-owned proof that the lesson was
     delivered. Late bands, pay gates and teaching-time proration are waived;
     the trainer may end immediately and still receives full session pay. */
  if (topicChecks.complete) {
    return Object.assign(
      {
        factor: 1,
        fine: 0,
        fineSessions: 0,
        fineBasis: null,
        code: 'TOPIC_CHECKS_COMPLETE',
        completion: Object.assign({}, completion, {
          waived: true,
          factor: 1,
          code: 'TOPIC_CHECKS_COMPLETE',
        }),
      },
      timingDetails
    );
  }

  if (!hasTiming) {
    return Object.assign(
      {
        factor: 1,
        fine: 0,
        fineSessions: 0,
        code: 'LEGACY_NO_TIMING_DATA',
        completion: evaluateCompletion(session, null),
      },
      timingDetails
    );
  }

  /* Eligibility gates still decide whether any pay is due. Once eligible, the
     rate is pro-rated by whole counted teaching minutes, capped at 55. The
     child gate and short trainer presence keep their single session-pay fine. */
  const gateBlocked = !studentPayGateMet || !trainerGateMet;
  const gateFine = gateFineSessions();
  const gateBasis = studentJoined
    ? 'student_pay_gate_one_session_pay'
    : 'trainer_short_presence_one_session_pay';
  const lateFactor = studentJoined ? late.factor : 1;
  const lateFine = studentJoined ? late.fine : 0;
  const lateFineSessions = studentJoined ? late.fineSessions : 0;
  const fine = gateBlocked ? gateFine : lateFine;
  const fineSessions = gateBlocked ? gateFine : lateFineSessions;
  const fineBasis = gateBlocked ? gateBasis : fine > 0 ? 'late_join_one_session_pay' : null;
  const factor = gateBlocked ? 0 : lateFactor * payProration.factor;
  const code = gateBlocked
    ? studentJoined
      ? 'STUDENT_PAY_GATE_NOT_MET'
      : 'TRAINER_ONLY_MINUTES_NOT_MET'
    : payProration.code === 'PRORATED_TEACHING_TIME'
      ? 'PRORATED_TEACHING_TIME'
      : studentJoined
        ? late.code
        : 'TRAINER_ONLY_MINUTES_MET';
  return Object.assign(
    {
      factor: factor,
      fine: fine,
      fineSessions: fineSessions,
      fineBasis: fineBasis,
      code: code,
      completion: Object.assign({}, completion, {
        payFactor: factor,
        billableMinutes: payProration.billableMinutes,
      }),
    },
    timingDetails
  );
}

module.exports = {
  MINUTE_MS,
  settings,
  scheduledStart,
  signedClock,
  clock,
  isDemoSession,
  lifetimeFor,
  lateJoin,
  completionWindowStart,
  completionWindowEnd,
  evaluateCompletion,
  minimumQuota,
  topicChecksFromItems,
  topicChecksFrom,
  plannerCompletionFrom,
  evaluatePayProration,
  evaluatePayoutTiming,
};
