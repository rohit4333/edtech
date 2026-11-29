/* ==========================================================================
   MATHIFY — trainer payout, fine and MVT engine

   Confirmed rules:
   - Base pay is 300-400 INR per completed session, from the trainer profile.
   - 2+ days notice by either side is mutual leave: no payout, no fine, no pack or attendance penalty.
    - A trainer cancellation with less than 2 days notice costs exactly one session's pay; the student session is marked "unattended". A no-show earns no payout and marks the student session used.
   - 100% attendance in a month pays 2,000 INR, rising by 500 INR for every
     consecutive perfect month.
   - MVT ranks trainers by completed sessions in the period and pays
     3,000 / 2,000 / 1,000 INR to the top three.
   - Daily work is capped at 6 hours (and 6 sessions); days under 3 hours are
     flagged for payroll review instead of being silently paid as full days.

   The daily trend uses payable completed-session records only. No key values are
   inferred from unconfirmed founder notes.
   ========================================================================== */

const INR = 'INR';
/* Fixed continuity reward: separate from rate, gratitude, MVT and slot pay. */
const CONTINUITY_REWARD_AMOUNT = 500;
const CONTINUITY_INTERVAL = 8;
const HOUR_MS = 60 * 60 * 1000;
const BILLABLE_STATUSES = ['ended', 'completed'];
const NO_SHOW_STATUSES = ['no_show', 'noshow', 'no-show'];
const attendancePolicy = require('./attendancePolicy');
const sessionTiming = require('./sessionTimingService');
const db = require('../db');

function pad(value) {
  return String(value).padStart(2, '0');
}

function toYmd(date) {
  return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate());
}

function periodParts(period) {
  const parts = String(period).split('-').map(Number);
  return { year: parts[0], month: parts[1] };
}

function validPeriod(period) {
  const parts = periodParts(period);
  return (
    Number.isInteger(parts.year) &&
    Number.isInteger(parts.month) &&
    parts.month >= 1 &&
    parts.month <= 12
  );
}

function validCalendarMonth(period) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(period));
}

function periodDays(period, asOf) {
  if (!validPeriod(period)) return [];
  const parts = periodParts(period);
  const lastDay = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
  const today = asOf ? new Date(asOf) : new Date();
  let end = lastDay;
  if (today.getUTCFullYear() === parts.year && today.getUTCMonth() + 1 === parts.month) {
    end = Math.min(lastDay, today.getUTCDate());
  }

  const days = [];
  for (let day = 1; day <= end; day += 1) {
    days.push({ date: toYmd(new Date(Date.UTC(parts.year, parts.month - 1, day))), day: day });
  }
  return days;
}

function shortLabel(date) {
  const parts = String(date).split('-').map(Number);
  const month = new Date(Date.UTC(parts[0], parts[1] - 1, 1)).toLocaleDateString('en-IN', {
    month: 'short',
    timeZone: 'UTC',
  });
  return parts[2] + ' ' + month;
}

function sessionDate(session) {
  const value = session && (session.startedAt || session.startsAt || session.scheduledAt);
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

function inPeriod(session, period) {
  const date = sessionDate(session);
  return Boolean(date && date.toISOString().slice(0, 7) === period);
}

function isNoShow(session) {
  if (!session) return false;
  if (session.noShow === true || session.no_show === true) return true;
  const status = String(session.status || '').toLowerCase();
  return NO_SHOW_STATUSES.indexOf(status) !== -1;
}

function isBillable(session) {
  if (isNoShow(session)) return false;
  /* Automated presence gate: a trainer present under 15 minutes earns no pay,
     even if the session record was closed as "ended". */
  if (
    session &&
    session.presence &&
    session.presence.payoutEligible === false &&
    !sessionTiming.topicChecksFrom(session).complete
  )
    return false;
  return BILLABLE_STATUSES.indexOf(String((session && session.status) || '').toLowerCase()) !== -1;
}

function studentJoinedIn(session) {
  const presence = (session && session.presence) || {};
  return Boolean(presence.studentJoinedAt || (session && session.studentJoinedAt));
}

function childCountedSecondsIn(session) {
  const presence = (session && session.presence) || {};
  const student = presence.participants && presence.participants.student;
  const sources = [
    student && student.countedSeconds,
    presence.studentCountedSeconds,
    presence.studentActiveSecondsInWindow,
  ];
  for (let index = 0; index < sources.length; index += 1) {
    const seconds = Number(sources[index]);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  }
  return 0;
}

function childGateMinutes(policy) {
  const configured = policy && policy.presence && Number(policy.presence.studentMinPayGateMinutes);
  return Number.isFinite(configured) && configured > 0 ? configured : 35;
}

function plannerMinRate(policy) {
  const configured = policy && policy.payout && Number(policy.payout.minPlannerCompletionRate);
  return Number.isFinite(configured) && configured >= 0 && configured <= 1 ? configured : 0.4;
}

const FOUNDER_GRATITUDE_NOTE =
  'Founder’s Gratitude Gift: ₹2,000 is credited to every trainer’s balance sheet on the first day of each month as a standing, non-revocable acknowledgement of faithful service, steady reliability, and the hard work they bring to every child’s learning. This credit is protected from deductions, cancellations and reversals, and may be adjusted only by the founder.';

/* Statement-level monthly acknowledgement. It is never prorated, never tied to
   a session and never revoked by a fine; an unconfigured or invalid period fails
   closed with no credit. */
function founderGratitudeAmount(period, config) {
  if (!validCalendarMonth(period)) return 0;
  const configured = config && config.founderGratitude;
  const amount = configured && Number(configured.amount);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * 100) / 100;
}

/* Founder-recorded trainer penalties are one-off decisions, not automated
   attendance or presence rules. Each decision keeps its date, amount and
   REQUIRED reason so the trainer can read why it was applied in their own
   payout note. Revoked decisions stay in the audit trail but are not payable.
   The manager's own one-off penalties are never charged to a trainer. */
function founderPenaltyViews(rows, period) {
  return (Array.isArray(rows) ? rows : [])
    .filter(function (row) {
      if (!row || row.status === 'revoked') return false;
      if ((row.targetRole || 'trainer') !== 'trainer') return false;
      const at = row.createdAt ? new Date(row.createdAt) : null;
      return Boolean(at && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 7) === period);
    })
    .map(function (row) {
      const at = new Date(row.createdAt);
      return {
        id: row.id || null,
        date: at.toISOString().slice(0, 10),
        amount: Math.round((Number(row.amount) || 0) * 100) / 100,
        currency: INR,
        reason: String(row.reason || ''),
        status: 'applied',
        decidedByRole: 'founder',
        source: 'founder_decision',
      };
    });
}

function founderPenaltiesFor(user, period, options) {
  if (Array.isArray(options && options.founderPenalties)) {
    return founderPenaltyViews(options.founderPenalties, period);
  }
  const id = user && user.id;
  if (!id) return [];
  let rows = [];
  try {
    rows = db.listFounderPenalties(String(id));
  } catch (error) {
    rows = [];
  }
  /* Mock mode returns the recorded decisions synchronously. A live adapter
     returns a promise and cannot be joined inside this synchronous statement
     builder; callers that need live data pass `options.founderPenalties`. */
  if (!Array.isArray(rows)) return [];
  return founderPenaltyViews(rows, period);
}

/* Await the server-owned decisions once at the route boundary and hand the
   array to buildPayout. Live Supabase reads are async; without this helper the
   synchronous statement builder silently hid every penalty and its reason. */
async function loadFounderPenalties(user, adapter) {
  const id = user && user.id;
  if (!id) return [];
  const source = adapter || db;
  try {
    const rows = await Promise.resolve(source.listFounderPenalties(String(id)));
    return Array.isArray(rows) ? rows : [];
  } catch (error) {
    return [];
  }
}

/* Eligibility gates decide whether a session pays. Once eligible, the factor
   is counted teaching minutes ÷ 50, capped at 55 minutes, then scaled by the
   late-join band. There is no separate extension reward. Sessions with no
   presence timing keep the legacy full-pay factor. */
function sessionPayout(session, rate) {
  const timing = sessionTiming.evaluatePayoutTiming(session);
  const maxFactor = Number.isFinite(Number(timing.payCapFactor)) ? Number(timing.payCapFactor) : 1;
  const factor = Math.max(0, Math.min(maxFactor, Number(timing.factor)));
  const fineSessions = Math.max(0, Number(timing.fineSessions || timing.fine || 0));
  const baseAmount = Math.round(rate * factor * 100) / 100;
  const fine = Math.round(rate * fineSessions * 100) / 100;
  return {
    sessionId: session.id,
    factor: factor,
    baseAmount: baseAmount,
    /* Kept at zero for statement compatibility; the extension line is retired. */
    stretchPay: 0,
    fine: fine,
    fineSessions: fineSessions,
    fineBasis: timing.fineBasis || null,
    amount: baseAmount,
    timing: timing,
    lifetime: sessionTiming.lifetimeFor(session),
  };
}

function rateFor(user, config) {
  const range =
    Array.isArray(config.rateRange) && config.rateRange.length === 2
      ? config.rateRange.map(Number)
      : [300, 400];
  const minimum = Number.isFinite(range[0]) ? range[0] : 300;
  const maximum = Number.isFinite(range[1]) ? range[1] : 400;
  const configured = Number(user && user.payPerSession);
  const rate = Number.isFinite(configured) && configured > 0 ? configured : 350;
  return Math.min(maximum, Math.max(minimum, rate));
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function roundHours(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function sessionHours(session, config) {
  const explicitHours = Number(session && session.durationHours);
  if (Number.isFinite(explicitHours) && explicitHours > 0) return explicitHours;

  const explicitMinutes = Number(session && session.durationMinutes);
  if (Number.isFinite(explicitMinutes) && explicitMinutes > 0) return explicitMinutes / 60;

  const elapsedSeconds = Number(session && session.elapsedSeconds);
  if (Number.isFinite(elapsedSeconds) && elapsedSeconds > 0) return elapsedSeconds / 3600;

  const started = session && session.startedAt ? new Date(session.startedAt).getTime() : NaN;
  const endedValue = session && (session.endsAt || session.completedAt);
  const ended = endedValue ? new Date(endedValue).getTime() : NaN;
  if (Number.isFinite(started) && Number.isFinite(ended) && ended > started) {
    return (ended - started) / HOUR_MS;
  }

  const maxHours = positiveNumber(config && config.maxHoursPerDay, 6);
  const maxSessions = positiveNumber(config && config.maxSessionsPerDay, 6);
  return maxHours / maxSessions;
}

function sessionDay(session) {
  const date = sessionDate(session);
  return date ? toYmd(date) : null;
}

function enforceDailyCaps(sessions, config) {
  const settings = {
    maxHoursPerDay: positiveNumber(config && config.maxHoursPerDay, 6),
    minHoursPerDay: positiveNumber(config && config.minHoursPerDay, 3),
    maxSessionsPerDay: positiveNumber(config && config.maxSessionsPerDay, 6),
  };
  const groups = {};

  (sessions || []).forEach(function (session) {
    if (!isBillable(session)) return;
    const day = sessionDay(session);
    if (!day) return;
    if (!groups[day]) groups[day] = [];
    groups[day].push({ session: session, hours: sessionHours(session, config) });
  });

  const eligibleSessions = [];
  const cappedSessions = [];
  const violations = [];
  const totalsByDay = [];

  Object.keys(groups)
    .sort()
    .forEach(function (day) {
      const entries = groups[day].slice().sort(function (a, b) {
        return new Date(sessionDate(a.session)) - new Date(sessionDate(b.session));
      });
      const totalHours = entries.reduce(function (sum, entry) {
        return sum + entry.hours;
      }, 0);
      let payableHours = 0;
      let payableSessions = 0;

      entries.forEach(function (entry) {
        const remaining = Math.max(0, settings.maxHoursPerDay - payableHours);
        const withinSessionCap = payableSessions < settings.maxSessionsPerDay;
        const payable = withinSessionCap && remaining > 0;

        if (payable) {
          eligibleSessions.push(entry.session);
          payableHours += Math.min(entry.hours, remaining);
          payableSessions += 1;
          return;
        }

        cappedSessions.push({
          sessionId: entry.session.id,
          trainerId: entry.session.trainerId,
          date: day,
          hours: roundHours(entry.hours),
          reason: withinSessionCap ? 'max_hours_per_day' : 'max_sessions_per_day',
        });
      });

      const shortfallHours = Math.max(0, settings.minHoursPerDay - totalHours);
      const overHours = Math.max(0, totalHours - settings.maxHoursPerDay);

      if (shortfallHours > 0 || overHours > 0) {
        violations.push({
          date: day,
          trainerId: entries[0].session.trainerId,
          kind: shortfallHours > 0 ? 'below_min_hours' : 'above_max_hours',
          totalHours: roundHours(totalHours),
          payableHours: roundHours(payableHours),
          shortfallHours: roundHours(shortfallHours),
          overHours: roundHours(overHours),
          sessionCount: entries.length,
          payableSessionCount: payableSessions,
        });
      }

      totalsByDay.push({
        date: day,
        trainerId: entries[0].session.trainerId,
        sessionCount: entries.length,
        totalHours: roundHours(totalHours),
        payableSessionCount: payableSessions,
        payableHours: roundHours(payableHours),
        cappedSessionCount: entries.length - payableSessions,
        shortfallHours: roundHours(shortfallHours),
        overHours: roundHours(overHours),
      });
    });

  return {
    settings: settings,
    eligibleSessions: eligibleSessions,
    cappedSessions: cappedSessions,
    violations: violations,
    totalsByDay: totalsByDay,
    source: 'session_records',
    note: 'Payable sessions are clamped to max hours/sessions per day; short days are flagged for payroll review.',
  };
}

function isTrainerCancellation(session) {
  return attendancePolicy.isTrainerCancellation(session);
}

function noticeHoursFor(session) {
  return attendancePolicy.noticeHoursFor(session);
}

function cancellationFines(sessions, rate, fineRules) {
  const threshold = Number(fineRules && fineRules.noticeHours);
  const noticeLimit = Number.isFinite(threshold) ? threshold : 48;
  return sessions
    .filter(isTrainerCancellation)
    .map(function (session) {
      const noticeHours = noticeHoursFor(session);
      const late = noticeHours !== null && noticeHours < noticeLimit;
      return {
        sessionId: session.id,
        noticeHours: noticeHours === null ? null : Math.max(0, Math.round(noticeHours * 10) / 10),
        late: late,
        amount: late ? rate : 0,
        basis: 'trainer_pay_per_session',
        noticeDays: fineRules && fineRules.noticeDays ? Number(fineRules.noticeDays) : 2,
        currency: (fineRules && fineRules.currency) || INR,
      };
    })
    .filter(function (entry) {
      return entry.late;
    });
}

function attendanceBonusFor(user, sessions, attendance, bonusRules, policy) {
  const expected = sessions.filter(function (session) {
    return (
      session.trainerId === user.id &&
      !isTrainerCancellation(session) &&
      !attendancePolicy.isMutualLeave(session, policy)
    );
  });
  const ids = expected.map(function (session) {
    return session.id;
  });
  const rows = (attendance || []).filter(function (row) {
    return row.trainerId === user.id && ids.indexOf(row.sessionId) !== -1;
  });

  const presentCount = rows.filter(function (row) {
    return String(row.status).toLowerCase() === 'present';
  }).length;
  const eligible = expected.length > 0 && presentCount === expected.length;
  const priorStreak = Math.max(
    0,
    Number(user.attendanceBonusStreak || user.perfectAttendanceStreak || 0) || 0
  );
  const initial = Number(bonusRules && bonusRules.perfectAttendanceBonus);
  const increment = Number(bonusRules && bonusRules.incrementPerConsecutiveMonth);
  const initialBonus = Number.isFinite(initial) ? initial : 2000;
  const incrementBonus = Number.isFinite(increment) ? increment : 500;

  return {
    eligible: eligible,
    bonus: eligible ? initialBonus + incrementBonus * priorStreak : 0,
    consecutiveMonth: priorStreak + 1,
    presentCount: presentCount,
    expectedCount: expected.length,
    source: 'attendance_records',
  };
}

function mvtRanking(trainers, sessions, period, awards) {
  const roster = (trainers && trainers.length ? trainers : []).slice();
  const amounts = Array.isArray(awards) && awards.length ? awards : [3000, 2000, 1000];

  return roster
    .filter(function (trainer) {
      return trainer.role === 'trainer';
    })
    .map(function (trainer) {
      return {
        trainerId: trainer.id,
        name: trainer.name,
        completedSessions: sessions.filter(function (session) {
          return (
            session.trainerId === trainer.id && inPeriod(session, period) && isBillable(session)
          );
        }).length,
      };
    })
    .filter(function (row) {
      return row.completedSessions > 0;
    })
    .sort(function (a, b) {
      if (b.completedSessions !== a.completedSessions)
        return b.completedSessions - a.completedSessions;
      return String(a.name).localeCompare(String(b.name));
    })
    .map(function (row, index) {
      return Object.assign({}, row, {
        rank: index + 1,
        award: Number(amounts[index]) || 0,
      });
    });
}

/* Deterministic preview so the trend shape is stable across reloads. */
function illustrativeDaily(index, rate) {
  if (index > 0 && index % 7 === 0) return 0;
  const wave = Math.sin(index * 1.35) * 1.5 + Math.cos(index * 0.52) * 1.15;
  const sessions = Math.max(1, Math.min(5, Math.round(3 + wave)));
  return sessions * rate;
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/* Reward rows are prepared by continuityRewardService at credit time. This
   builder only normalises the rows injected in context; it never reads a db. */
function continuityRewardViews(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(function (row) {
      return Boolean(row && typeof row === 'object');
    })
    .map(function (row) {
      return {
        id: row.id || null,
        date: row.date ? String(row.date).slice(0, 10) : null,
        sessionId: row.sessionId || null,
        studentId: row.studentId || null,
        studentName: row.studentName || null,
        ordinal: Number.isFinite(Number(row.ordinal)) ? Number(row.ordinal) : null,
        block: Number.isFinite(Number(row.block)) ? Number(row.block) : null,
        amount: roundMoney(row.amount),
        currency: row.currency || INR,
        creditedAt: row.creditedAt || null,
      };
    });
}

function recordDate(row, sessionsById) {
  const direct = row && (row.date || (row.creditedAt ? String(row.creditedAt).slice(0, 10) : null));
  if (direct && /^\d{4}-\d{2}-\d{2}/.test(String(direct))) return String(direct).slice(0, 10);
  const session = row && row.sessionId ? sessionsById[String(row.sessionId)] : null;
  const date = session && sessionDate(session);
  return date ? toYmd(date) : null;
}

function buildDailySeries(user, sessions, period, config, asOf, extras) {
  const rate = rateFor(user, config);
  const rulesConfigured = Boolean(config.bonusRules && config.fineRules);
  const byDate = {};

  sessions
    .filter(function (session) {
      return isBillable(session);
    })
    .forEach(function (session) {
      const date = sessionDate(session);
      if (!date) return;
      const key = toYmd(date);
      if (!byDate[key]) byDate[key] = { count: 0, amount: 0 };
      const pay = sessionPayout(session, rate);
      byDate[key].count += 1;
      /* Demonstration and regular classes share the same pro-rated teaching
       pay. Fines stay out of this base trend. */
      byDate[key].amount += pay.baseAmount;
    });

  /* Extras never change the legacy daily/cumulative series: they only feed the
     additive up/down/index view used by the chart. */
  const addOns = extras || {};
  const sessionsById = {};
  (Array.isArray(addOns.allSessions) ? addOns.allSessions : []).forEach(function (session) {
    if (session && session.id) sessionsById[String(session.id)] = session;
  });
  sessions.forEach(function (session) {
    if (session && session.id) sessionsById[String(session.id)] = session;
  });
  const rewardByDate = {};
  const fineByDate = {};
  (Array.isArray(addOns.rewards) ? addOns.rewards : []).forEach(function (row) {
    const date = recordDate(row, sessionsById);
    if (date) rewardByDate[date] = roundMoney((rewardByDate[date] || 0) + Number(row.amount || 0));
  });
  (Array.isArray(addOns.fines) ? addOns.fines : []).forEach(function (row) {
    const date = recordDate(row, sessionsById);
    if (date) fineByDate[date] = roundMoney((fineByDate[date] || 0) + Number(row.amount || 0));
  });

  let cumulative = 0;
  let index = 0;
  const points = periodDays(period, asOf).map(function (day, pointIndex) {
    const summary = byDate[day.date] || { count: 0, amount: 0 };
    const daily = rulesConfigured
      ? Math.round(summary.amount * 100) / 100
      : illustrativeDaily(pointIndex, rate);
    cumulative += daily;
    const reward = roundMoney(rewardByDate[day.date] || 0);
    const fine = roundMoney(fineByDate[day.date] || 0);
    const up = roundMoney(daily + reward);
    const down = fine;
    const net = roundMoney(up - down);
    index = roundMoney(index + net);
    return {
      date: day.date,
      day: day.day,
      label: shortLabel(day.date),
      daily: daily,
      cumulative: cumulative,
      sessions: rulesConfigured ? summary.count : null,
      up: up,
      down: down,
      net: net,
      index: index,
      reward: reward,
      fine: fine,
    };
  });

  return {
    period: period,
    currency: INR,
    source: rulesConfigured ? 'session_records' : 'illustrative',
    isIllustrative: !rulesConfigured,
    points: points,
    note: rulesConfigured
      ? 'Base pay from completed sessions. Bonuses, MVT awards and fines stay out of daily/cumulative; up, down and index include rewards and fines.'
      : 'Illustrative trend preview. Final amounts unlock when payout rules are confirmed; up, down and index include rewards and fines.',
  };
}

function buildPayout(user, sessions, period, policy, context) {
  const config = (policy && policy.payout) || {};
  const options = context || {};
  const rate = rateFor(user, config);
  const continuityRewardEntries = continuityRewardViews(options.continuityRewards);
  const continuityRewardTotal = roundMoney(
    continuityRewardEntries.reduce(function (sum, row) {
      return sum + row.amount;
    }, 0)
  );
  const periodSessions = (sessions || []).filter(function (session) {
    return inPeriod(session, period);
  });
  const completedSessions = periodSessions.filter(isBillable);
  const noShowSessions = periodSessions.filter(isNoShow);
  const mutualLeaveSessions = periodSessions.filter(function (session) {
    return attendancePolicy.isMutualLeave(session, policy);
  });
  const lateCancellations = periodSessions.filter(function (session) {
    return attendancePolicy.isLateTrainerCancellation(session, policy);
  });
  const noShowConfig = config.noShow || {};
  const noShowPayout = Number.isFinite(Number(noShowConfig.payout))
    ? Number(noShowConfig.payout)
    : 0;
  const capReport = enforceDailyCaps(completedSessions, config);
  const payableSessions = capReport.eligibleSessions;
  const sessionPayouts = payableSessions.map(function (session) {
    return sessionPayout(session, rate);
  });
  const basePay =
    Math.round(
      sessionPayouts.reduce(function (sum, row) {
        return sum + row.baseAmount;
      }, 0) * 100
    ) / 100;
  const stretchPay =
    Math.round(
      sessionPayouts.reduce(function (sum, row) {
        return sum + row.stretchPay;
      }, 0) * 100
    ) / 100;
  const effectiveSessionCount =
    Math.round(
      sessionPayouts.reduce(function (sum, row) {
        return sum + row.factor;
      }, 0) * 100
    ) / 100;

  const lateJoinFines = sessionPayouts
    .filter(function (row) {
      return row.fine > 0 && row.timing.fineBasis === 'late_join_one_session_pay';
    })
    .map(function (row) {
      return {
        sessionId: row.sessionId,
        lateMinutes: row.timing.late.lateMinutes,
        late: true,
        amount: row.fine,
        basis: 'late_join_one_session_pay',
        currency: INR,
      };
    });
  /* A trainer-only session is still payable after 15 counted minutes. Below
     that threshold the trainer is unpaid and owes one session's pay, for both
     demos and regular classes. Legacy sessions without presence evidence are
     not retroactively fined. */
  const shortConfig = config.shortTrainerPresence || {};
  const shortMinutes = Number.isFinite(Number(shortConfig.withoutStudentMinutes))
    ? Number(shortConfig.withoutStudentMinutes)
    : 15;
  const shortFineSessions = Number.isFinite(Number(shortConfig.fineSessions))
    ? Math.max(0, Number(shortConfig.fineSessions))
    : 1;
  const shortPresenceFines = periodSessions
    .filter(function (session) {
      const presence = session && session.presence;
      if (!presence || presence.payoutEligible !== false || studentJoinedIn(session)) return false;
      if (sessionTiming.topicChecksFrom(session).complete) return false;
      if (
        isNoShow(session) ||
        attendancePolicy.isMutualLeave(session, policy) ||
        attendancePolicy.isLateTrainerCancellation(session, policy)
      )
        return false;
      const activeSeconds = Number(presence.trainerActiveSecondsInWindow);
      return (
        Number.isFinite(activeSeconds) && activeSeconds >= 0 && activeSeconds < shortMinutes * 60
      );
    })
    .map(function (session) {
      return {
        sessionId: session.id,
        late: false,
        amount: Math.round(rate * shortFineSessions * 100) / 100,
        basis: 'trainer_short_presence_one_session_pay',
        currency: INR,
      };
    });
  /* With a child, under 35 counted minutes blocks pay and charges exactly one
     session-pay. This is derived from periodSessions because a blocked session
     is filtered out of payableSessions. evaluatePayoutTiming suppresses its
     late fine for the same row, so there is no double fine here. */
  const gateConfig = config.studentPayGateFine || {};
  const gateMinutes = childGateMinutes(policy);
  const gateFineSessions = Number.isFinite(Number(gateConfig.fineSessions))
    ? Math.max(0, Number(gateConfig.fineSessions))
    : 1;
  const lateFineSessionIds = lateJoinFines.map(function (row) {
    return row.sessionId;
  });
  const studentPayGateFines = periodSessions
    .filter(function (session) {
      const presence = session && session.presence;
      if (!presence || !studentJoinedIn(session)) return false;
      if (sessionTiming.topicChecksFrom(session).complete) return false;
      if (
        isNoShow(session) ||
        attendancePolicy.isMutualLeave(session, policy) ||
        attendancePolicy.isLateTrainerCancellation(session, policy)
      )
        return false;
      if (lateFineSessionIds.indexOf(session.id) !== -1) return false;
      if (presence.studentPayGateMet === false) return true;
      if (presence.studentPayGateMet !== undefined) return false;
      return childCountedSecondsIn(session) < gateMinutes * 60;
    })
    .map(function (session) {
      return {
        sessionId: session.id,
        late: false,
        amount: Math.round(rate * gateFineSessions * 100) / 100,
        basis: 'student_pay_gate_one_session_pay',
        currency: INR,
      };
    });
  const fines = cancellationFines(periodSessions, rate, config.fineRules).concat(
    lateJoinFines,
    shortPresenceFines,
    studentPayGateFines
  );
  const fineTotal = fines.reduce(function (sum, entry) {
    return sum + entry.amount;
  }, 0);

  /* A plan below 40% is a payroll-review signal only. Planner state never
     creates an automatic fine or changes session pay by itself. */
  const minPlannerRate = plannerMinRate(policy);
  const flaggedPlannerSessions = periodSessions
    .filter(function (session) {
      const status = String((session && session.status) || '').toLowerCase();
      if (status !== 'ended' && status !== 'completed') return false;
      if (
        isNoShow(session) ||
        attendancePolicy.isMutualLeave(session, policy) ||
        attendancePolicy.isLateTrainerCancellation(session, policy)
      )
        return false;
      const completion = sessionTiming.plannerCompletionFrom(session);
      return completion.total > 0 && !completion.complete && completion.rate < minPlannerRate;
    })
    .map(function (session) {
      const completion = sessionTiming.plannerCompletionFrom(session);
      return {
        sessionId: session.id,
        total: completion.total,
        completed: completion.completed,
        rate: completion.rate,
        minRate: minPlannerRate,
      };
    });

  const attendance = attendanceBonusFor(
    user,
    periodSessions,
    options.attendance || [],
    config.bonusRules,
    policy
  );

  const ranking = mvtRanking(
    options.trainers || [user],
    options.allSessions || sessions || [],
    period,
    config.mvtAwards
  );
  const mvt = ranking.find(function (row) {
    return row.trainerId === user.id;
  }) || {
    trainerId: user.id,
    rank: null,
    completedSessions: completedSessions.length,
    award: 0,
  };

  const slotPay = Number.isFinite(Number(options.slotPay))
    ? Math.max(0, Number(options.slotPay))
    : 0;
  const founderGratitude = founderGratitudeAmount(period, config);
  const founderGratitudeNote =
    (config.founderGratitude && config.founderGratitude.note) || FOUNDER_GRATITUDE_NOTE;
  const founderPenalties = founderPenaltiesFor(user, period, options);
  const founderPenaltyTotal =
    Math.round(
      founderPenalties.reduce(function (sum, row) {
        return sum + row.amount;
      }, 0) * 100
    ) / 100;
  const founderPenaltyNote = founderPenalties.length
    ? ' Founder-recorded penalties (each with date, amount and required reason): ' +
      founderPenalties
        .map(function (row) {
          return row.date + ' · ₹' + row.amount + ' — ' + row.reason;
        })
        .join('; ') +
      '.'
    : '';
  /* The gift is protected: even if every other earning is consumed by fines
     or founder decisions, the statement cannot fall below the monthly credit. */
  const total = Math.max(
    founderGratitude,
    basePay +
      stretchPay +
      attendance.bonus +
      mvt.award +
      slotPay +
      continuityRewardTotal +
      founderGratitude -
      fineTotal -
      founderPenaltyTotal
  );
  const parts = periodParts(period);
  const statementDate = validPeriod(period)
    ? new Date(Date.UTC(parts.year, parts.month, 1)).toISOString().slice(0, 10)
    : null;

  return {
    trainer: {
      id: user.id,
      name: user.name,
      role: user.role,
    },
    period: period,
    statementDate: statementDate,
    sessionCount: payableSessions.length,
    effectiveSessionCount: effectiveSessionCount,
    completedSessionCount: completedSessions.length,
    cappedSessionCount: capReport.cappedSessions.length,
    ratePerSession: rate,
    amount: {
      value: total,
      currency: INR,
      source: validPeriod(period) ? 'calculated' : 'unconfigured',
      breakdown: {
        basePay: basePay,
        stretchPay: stretchPay,
        attendanceBonus: attendance.bonus,
        mvtAward: mvt.award,
        slotPay: slotPay,
        continuityRewards: continuityRewardTotal,
        founderGratitude: founderGratitude,
        fines: fineTotal,
        founderPenalties: founderPenaltyTotal,
      },
      note:
        'Calculated from eligible sessions with base pay at the session rate ÷ 50 × counted teaching minutes, capped at the 55-minute close, plus attendance, MVT rank, 30% pay for unutilised committed slot hours and one session-pay per late trainer cancellation. There is no separate extension reward. Demos and regular classes share the same rate, standard and fine policy. With a child, pay unlocks after 35 counted child minutes; under 35 child minutes there is no pay and exactly one session-pay is charged, with the late fine suppressed to prevent a double fine. Without a child, the trainer needs 15 counted minutes; below that there is no pay and one session-pay is charged. Mutual leave, no-shows and late trainer cancellations are not double-fined. ' +
        founderGratitudeNote +
        founderPenaltyNote +
        ' When every trainer-owned planner topic check is signed off, timing, late-join and pay-gate rules are waived: the trainer may end early and keeps full session pay. A plan below 40% completion is flagged for payroll review without changing pay or adding a fine.' +
        ' Fixed ₹500 continuity reward at the start of every 9th/17th/… consecutive session with the same child.',
    },
    bonuses: {
      value: attendance.bonus,
      currency: INR,
      rules: config.bonusRules,
      source: 'calculated',
      detail: attendance,
    },
    fines: {
      value: fineTotal,
      currency: INR,
      rules: config.fineRules,
      source: 'calculated',
      entries: fines,
    },
    plannerCompletion: {
      minRate: minPlannerRate,
      flaggedSessions: flaggedPlannerSessions,
      source: 'server_planner_state',
      note: 'A session below 40% planner completion is flagged for payroll review only. Planner state never creates an automatic fine or changes pay by itself.',
    },
    /* One-off founder decisions are not automated fine rules. The trainer sees
       each dated amount with its REQUIRED reason, both here and in the amount
       note above. A manager penalty never appears in a trainer statement. */
    founderPenalties: {
      value: founderPenaltyTotal,
      currency: INR,
      source: 'founder_decision',
      entries: founderPenalties,
    },
    mvtAward: {
      value: mvt.award,
      currency: INR,
      rank: mvt.rank,
      basis: 'completed_sessions_in_period',
      source: 'calculated',
      ranking: ranking,
    },
    slotPay: {
      value: slotPay,
      currency: INR,
      source: 'committed_slots',
      percentOfSessionRate: 30,
      rule: 'Unutilised hours inside a declared trainer slot are paid at 30% of the session rate; classes inside the slot are paid at 100% through session pay.',
    },
    /* Read-only mirror of the server-side session-start ledger. The rate,
       gratitude, MVT and fine rules never consume or alter these rows. */
    continuityRewards: {
      value: continuityRewardTotal,
      currency: INR,
      source: 'session_start_ledger',
      intervalSessions: CONTINUITY_INTERVAL,
      amountPerReward: CONTINUITY_REWARD_AMOUNT,
      count: continuityRewardEntries.length,
      entries: continuityRewardEntries,
    },
    sessionTiming: {
      source: 'presence_events',
      clockStartOffsetMinutes: sessionTiming.settings().clockStartOffsetMinutes,
      requiredTeachingMinutes: sessionTiming.settings().requiredTeachingMinutes,
      completionWindowMinutes: sessionTiming.settings().completionWindowMinutes,
      lifetime: sessionTiming.settings().lifetime,
      proRatedPay: config.proRatedPay || null,
      sessions: sessionPayouts.map(function (row) {
        return {
          sessionId: row.sessionId,
          factor: row.factor,
          requiredTeachingMinutes: row.lifetime.requiredTeachingMinutes,
          completionWindowMinutes: row.lifetime.completionWindowMinutes,
          baseAmount: row.baseAmount,
          stretchPay: row.stretchPay,
          fine: row.fine,
          fineSessions: row.fineSessions,
          fineBasis: row.fineBasis,
          plannerCompletion: row.timing.plannerCompletion,
          payProration: row.timing.payProration,
          lateBand: row.timing.late.band,
          lateMinutes: row.timing.late.lateMinutes,
          studentJoined: row.timing.studentJoined,
          studentPayGateMet: row.timing.studentPayGateMet,
          studentRequiredMinutes: row.timing.studentRequiredMinutes,
          studentCountedSeconds: row.timing.studentCountedSeconds,
          completionCode: row.timing.completion.code,
          topicChecksComplete: row.timing.topicChecks.complete,
          topicChecks: row.timing.topicChecks,
        };
      }),
    },
    leaves: {
      count: mutualLeaveSessions.length,
      payout: 0,
      fine: 0,
      packPenalty: false,
      source: 'calculated',
      rule: 'Notice of 2+ days by either side is mutual leave: no payout, no fine and no pack or attendance penalty.',
    },
    lateTrainerCancellations: {
      count: lateCancellations.length,
      finePerSession: rate,
      currency: INR,
      studentStatus:
        (config.studentAttendance && config.studentAttendance.lateTrainerCancellationStatus) ||
        'unattended',
      source: 'calculated',
      rule: 'Under 2 days notice costs the trainer exactly one session pay; the student session is marked unattended.',
    },
    noShows: {
      count: noShowSessions.length,
      payoutPerSession: noShowPayout,
      currency: noShowConfig.currency || INR,
      marksSessionUsed: noShowConfig.marksSessionUsed !== false,
      source: 'calculated',
      rule: 'A no-show earns no payout; the student session is marked as used.',
    },
    caps: {
      maxHoursPerDay: capReport.settings.maxHoursPerDay,
      minHoursPerDay: capReport.settings.minHoursPerDay,
      maxSessionsPerDay: capReport.settings.maxSessionsPerDay,
      completedSessionCount: completedSessions.length,
      payableSessionCount: payableSessions.length,
      cappedSessions: capReport.cappedSessions,
      violations: capReport.violations,
      totalsByDay: capReport.totalsByDay,
      source: capReport.source,
      note: capReport.note,
    },
    policy: {
      rateRange: config.rateRange || null,
      maxHoursPerDay: config.maxHoursPerDay || null,
      maxSessionsPerDay: config.maxSessionsPerDay || null,
      minHoursPerDay: capReport.settings.minHoursPerDay,
      leaveNoticeHours:
        config.leaveNoticeHours ||
        (policy && policy.attendance && policy.attendance.leaveNoticeHours) ||
        48,
      leaveRules: config.leaveRules || null,
    },
    knownRules: {
      applied: true,
      source: 'founder_brief',
      attendanceBonus: {
        initial: 2000,
        incrementPerConsecutiveMonth: 500,
        currency: INR,
      },
      mvtAwards: [3000, 2000, 1000],
      fine: 'A trainer cancellation with less than 2 days notice costs that trainer exactly one session pay.',
      proRatedPay:
        'Base pay is session rate ÷ 50 × counted teaching minutes, capped at 55 minutes. The separate extension reward and early-exit fine are retired.',
      plannerCompletionReview:
        'A session below 40% planner completion is flagged for payroll review and never changes pay or adds a fine by itself.',
      mutualLeave:
        'Notice of 2+ days by either side is mutual leave with no payout, fine, pack or attendance penalty.',
      studentStatus:
        'A late trainer cancellation marks the student session unattended; no-shows mark it used.',
      noShow: 'No payout for a no-show; the session is marked as used for the student.',
      caps: 'Max 6 hours/day and min 3 hours/day, with a 6-session/day ceiling in policy.',
    },
    dailySeries: buildDailySeries(user, payableSessions, period, config, options.asOf, {
      rewards: continuityRewardEntries,
      fines: fines,
      allSessions: options.allSessions || sessions || [],
    }),
    provenance: options.provenance || 'mock',
  };
}

module.exports = {
  buildPayout: buildPayout,
  buildDailySeries: buildDailySeries,
  loadFounderPenalties: loadFounderPenalties,
  rateFor: rateFor,
  sessionHours: sessionHours,
  isNoShow: isNoShow,
  isMutualLeave: attendancePolicy.isMutualLeave,
  enforceDailyCaps: enforceDailyCaps,
  cancellationFines: cancellationFines,
  attendanceBonusFor: attendanceBonusFor,
  mvtRanking: mvtRanking,
};
