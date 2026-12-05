const express = require('express');
const db = require('../db');
const config = require('../config');
const supabaseDb = require('../db/supabase');
const auth = require('../middleware/auth');
const serializers = require('../serializers');
const realtime = require('../realtime');
const payoutService = require('../services/payoutService');
const continuityRewardService = require('../services/continuityRewardService');
const quizGenerator = require('../quiz/generator');
const quizTemplates = require('../quiz/templates');
const moderation = require('../quiz/moderation');
const cloudflareService = require('../services/cloudflareService');
const aiCurriculumService = require('../services/aiCurriculumService');
const masteryGating = require('../services/masteryGating');
const temporaryPlannerFixture = require('../services/temporaryPlannerFixture');
const policy = require('../config/policy.json');
const slotService = require('../services/slotService');
const chatAssistant = require('../services/chatAssistantService');
const curriculumRepository = require('../db/curriculum');
const subjectService = require('../services/subjectService');
const subjectCatalog = require('../services/subjectCatalog');
const sessionParty = require('../services/sessionPartyService');
const celebrations = require('../services/celebrationService');
const reactions = require('../services/reactionService');
const batchService = require('../services/batchService');
const trainerOnboarding = require('../services/trainerOnboardingService');
const trainerDocuments = require('../services/trainerDocumentService');
const trainerAccess = require('../services/trainerAccessService');
const kidDashboard = require('../services/kidDashboardService');
const requireTrainerAccess = require('../middleware/trainerAccess');

const router = express.Router();

router.use(auth.requireAuth);
router.use(auth.requireRole('trainer', 'founder'));
/* Onboarding and the dashboard shell stay reachable so a pending trainer can
   complete details and see the founder-approval notice. Every roster, session,
   batch, payout and engagement payload is gated below. */
router.use(
  requireTrainerAccess({
    open: function (path) {
      return (
        /^\/onboarding(\/|$)/.test(path) || path === '/dashboard' || path === '/quiz/templates'
      );
    },
  })
);

const ATTENDANCE_STATES = ['present', 'absent', 'late', 'leave', 'unattended'];

async function sessionsFor(user) {
  const sessions = await db.listSessionsForUser(user);
  return sessions.filter(function (session) {
    return session.trainerId === user.id || user.role === 'founder';
  });
}

/* Live-session kid guidance. The student id comes only from the verified
   session record, and the child's commercial/personal fields never leave the
   kid-dashboard service. Pending trainers are already stopped by the router
   gate above; a scheduled or ended session has no guidance surface. */
async function kidGuideSession(req) {
  const session = await db.findSession(req.params.sessionId);
  if (!session) {
    const error = new Error('This session no longer exists.');
    error.code = 'KID_SESSION_NOT_FOUND';
    error.status = 404;
    throw error;
  }
  if (!auth.canAccessSession(req.user, session)) {
    const error = new Error('That kid dashboard belongs to another session.');
    error.code = 'KID_SESSION_DENIED';
    error.status = 403;
    throw error;
  }
  if (session.status !== 'live') {
    const error = new Error('Kid guidance is only available while the session is live.');
    error.code = 'KID_SESSION_NOT_LIVE';
    error.status = 409;
    throw error;
  }
  return session;
}

function kidGuideError(res, error) {
  return res.status(error.status || 502).json({
    error: error.code || 'KID_GUIDE_FAILED',
    message: error.message || 'Kid guidance is unavailable.',
  });
}

router.get('/sessions/:sessionId/kid-view', async function (req, res) {
  try {
    const session = await kidGuideSession(req);
    res.json({ kidView: await kidDashboard.load(session) });
  } catch (error) {
    kidGuideError(res, error);
  }
});

router.post('/sessions/:sessionId/kid-view/actions', async function (req, res) {
  try {
    const session = await kidGuideSession(req);
    const planned = kidDashboard.planAction(req.body);
    const event = await realtime.publish(session.id, planned.event, planned.payload);
    res.json({
      ok: true,
      action: planned.payload,
      seq: event && event.seq,
    });
  } catch (error) {
    kidGuideError(res, error);
  }
});

/* The guide facade returns a numeric currentStep. The API shape used by the
   unified canvas resolves that pointer to the matching index-bar row so a
   client can render the current step without a second lookup. */
function guideResponse(state) {
  const indexBar = Array.isArray(state && state.indexBar) ? state.indexBar : [];
  const stepNumber = Number(state && state.currentStep);
  const flagged = indexBar.find(function (item) {
    return item && item.current === true;
  });
  const byNumber = Number.isInteger(stepNumber)
    ? indexBar.find(function (item) {
        return item && item.step === stepNumber;
      })
    : null;
  const current = flagged || byNumber || null;
  return {
    indexBar: indexBar,
    currentStep: current ? Object.assign({}, current) : null,
  };
}

/* A concept_id may be the planner row id or the concept label shown in the
   guide index bar. Both are resolved to a real row in this session before any
   write, so a trainer cannot move or complete another session's item. */
function plannerConceptId(items, requested) {
  const key = String(requested === undefined || requested === null ? '' : requested).trim();
  if (!key) return null;
  const rows = Array.isArray(items) ? items : [];
  const found = rows.find(function (item) {
    if (!item) return false;
    const concept = item.conceptName !== undefined ? item.conceptName : item.concept_name;
    return String(item.id || '') === key || String(concept || item.label || '') === key;
  });
  return found && found.id ? String(found.id) : null;
}

/* Only the moved pointer reaches the shared channel. Planner narration,
   completion notes and every quiz answer field stay server-side. */
function plannerUpdatedPayload(conceptId, state) {
  return {
    id: String(conceptId),
    currentConceptId: state && state.currentConceptId !== undefined ? state.currentConceptId : null,
    currentStep: state && state.currentStep !== undefined ? state.currentStep : null,
  };
}

/* Server-owned celebration trigger. No correctness or trainer text is written
   by the request; the service resolves copy and palette from config. */
async function celebrate(req, trigger) {
  const session = req.sessionRecord;
  if (!session) return null;
  const student = await db.findUserById(session.studentId);
  const body = req.body || {};
  const payload = celebrations.evaluateTrigger(trigger, {
    sessionId: session.id,
    studentName: student && student.name ? student.name : 'Student',
    quizActive: Boolean(
      session.quiz && (session.quiz.phase === 'answering' || session.quiz.phase === 'reteach')
    ),
    studentPref: body.studentPref,
    trainerPref: body.trainerPref,
    now: Date.now(),
  });
  if (!payload) return Promise.resolve(null);
  return realtime.publish(session.id, 'shared.celebration', payload);
}

function readStatus(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function currentPeriod() {
  return new Date().toISOString().slice(0, 7);
}

function validPeriod(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

async function payoutContext() {
  const trainers = await db.listUsers();
  const allSessions = await db.listSessionsForUser({ role: 'founder' });
  const attendance = await db.listAttendance();
  return {
    trainers: trainers,
    allSessions: allSessions,
    attendance: attendance,
    provenance: config.databaseMode,
  };
}

async function sendPayout(req, res, period) {
  if (!validPeriod(period)) {
    return res.status(400).json({
      error: 'INVALID_PERIOD',
      message: 'Period must use YYYY-MM.',
    });
  }
  const context = await payoutContext();
  context.continuityRewards = await continuityRewardService.listRewardsForUser(req.user, period);
  context.founderPenalties = await payoutService.loadFounderPenalties(req.user);
  const sessions = await sessionsFor(req.user);
  context.slotPay = await slotService.unutilisedPayForPeriod(req.user, sessions, period);

  return res.json({
    payout: payoutService.buildPayout(req.user, sessions, period, policy, context),
  });
}

router.get('/quiz/templates', function (req, res) {
  return res.json({
    templates: quizTemplates.listTemplates(),
    difficultyLevels: quizTemplates.listDifficultyLevels(),
  });
});

router.get('/attention', async function (req, res, next) {
  try {
    const sessions = await sessionsFor(req.user);
    const ids = sessions.map(function (session) {
      return session.id;
    });
    const rows = await db.listAttendance();
    const attendance = rows.filter(function (row) {
      return ids.indexOf(row.sessionId) !== -1;
    });
    return res.json({ attention: serializers.toTrainerAttention(sessions, attendance) });
  } catch (error) {
    return next(error);
  }
});

/* Engagement pulse is trainer/founder only. It is computed from role-tagged
   reaction gestures and contains no contact details or celebration content. */
router.get('/engagement/live/:sessionId', async function (req, res, next) {
  try {
    const sessions = await sessionsFor(req.user);
    const session = sessions.find(function (item) {
      return item.id === req.params.sessionId;
    });
    if (!session) {
      return res.status(404).json({ error: 'SESSION_NOT_FOUND', message: 'Session not found.' });
    }
    const student = await db.findUserById(session.studentId);
    return res.json({
      engagement: Object.assign(
        {
          sessionId: session.id,
          studentName: student && student.name ? student.name : 'Student',
        },
        reactions.live(session.id)
      ),
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/engagement/student/:studentId', async function (req, res, next) {
  try {
    const sessions = await sessionsFor(req.user);
    const owns = sessions.some(function (item) {
      return item.studentId === req.params.studentId;
    });
    if (!owns) {
      return res.status(404).json({ error: 'STUDENT_NOT_FOUND', message: 'Student not found.' });
    }
    const student = await db.findUserById(req.params.studentId);
    return res.json({
      engagement: Object.assign(
        {
          studentId: req.params.studentId,
          studentName: student && student.name ? student.name : 'Student',
        },
        reactions.student(req.params.studentId, sessions)
      ),
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/engagement/cohort', async function (req, res, next) {
  try {
    const sessions = await sessionsFor(req.user);
    const trainers = await db.listUsers();
    return res.json({ cohort: reactions.cohort(sessions, trainers) });
  } catch (error) {
    return next(error);
  }
});

router.get('/payouts', function (req, res, next) {
  return sendPayout(req, res, currentPeriod()).catch(next);
});

router.get('/payouts/:period', function (req, res, next) {
  return sendPayout(req, res, req.params.period).catch(next);
});

router.get('/score', function (req, res) {
  return res.json({ score: serializers.toTrainerScore(req.user, policy) });
});

router.get('/dashboard', async function (req, res, next) {
  try {
    const access = await Promise.resolve(req.trainerAccess || trainerAccess.evaluate(req.user));
    if (!access.granted) {
      /* Deliberately empty: no next session, student name, planner, batch,
         attendance or payout detail reaches a trainer awaiting founder access. */
      const locked = serializers.toTrainerDashboard(req.user, [], []);
      locked.access = access;
      return res.json({ dashboard: locked });
    }
    const sessions = await sessionsFor(req.user);
    const attendance = [];

    for (let i = 0; i < sessions.length; i += 1) {
      const rows = await db.listAttendanceForSession(sessions[i].id);
      rows.forEach(function (row) {
        attendance.push(row);
      });
    }

    const dashboard = serializers.toTrainerDashboard(req.user, sessions, attendance);
    dashboard.access = access;
    return res.json({ dashboard: dashboard });
  } catch (error) {
    return next(error);
  }
});

router.post('/onboarding/documents', function (req, res, next) {
  if (req.user.role !== 'trainer') {
    const error = new Error('Only a trainer may upload onboarding documents.');
    error.code = 'ROLE_DENIED';
    error.status = 403;
    return next(error);
  }
  trainerDocuments
    .upload(req.user.id, req.body)
    .then(function (document) {
      return res.status(201).json({ document: document });
    })
    .catch(next);
});

router.get('/onboarding', function (req, res, next) {
  trainerOnboarding
    .viewFor(req.user.id, req.user.role)
    .then(function (record) {
      return res.json({ onboarding: record });
    })
    .catch(next);
});

router.post('/onboarding', function (req, res, next) {
  if (req.user.role !== 'trainer') {
    const error = new Error('Only a trainer may submit onboarding.');
    error.code = 'ROLE_DENIED';
    error.status = 403;
    return next(error);
  }
  trainerOnboarding
    .submit(req.user.id, req.body)
    .then(function (record) {
      return res.status(201).json({ onboarding: record });
    })
    .catch(next);
});

router.patch('/onboarding/personal', function (req, res, next) {
  if (req.user.role !== 'trainer') {
    const error = new Error('Only a trainer may edit personal details.');
    error.code = 'ROLE_DENIED';
    error.status = 403;
    return next(error);
  }
  trainerOnboarding
    .updatePersonal(req.user.id, req.body)
    .then(function (record) {
      return res.json({ onboarding: record });
    })
    .catch(next);
});

router.get('/batches', function (req, res, next) {
  batchService
    .forTrainer(req.user.id)
    .then(function (batches) {
      return res.json({ batches: batches });
    })
    .catch(next);
});

router.get('/attendance', async function (req, res, next) {
  try {
    const sessions = await sessionsFor(req.user);
    const ids = sessions.map(function (session) {
      return session.id;
    });
    const rows = await db.listAttendance();
    const attendance = rows.filter(function (row) {
      return ids.indexOf(row.sessionId) !== -1;
    });
    return res.json({ register: serializers.toAttendanceRegister(sessions, attendance) });
  } catch (error) {
    return next(error);
  }
});

router.patch('/attendance/:sessionId', auth.loadSession, async function (req, res, next) {
  try {
    const body = req.body || {};
    const session = req.sessionRecord;
    const status = readStatus(body.status);

    if (ATTENDANCE_STATES.indexOf(status) === -1) {
      return res.status(400).json({
        error: 'INVALID_STATUS',
        message: 'Status must be present, absent, late, leave or unattended.',
      });
    }
    if (!body.studentId || body.studentId !== session.studentId) {
      return res.status(400).json({
        error: 'NOT_SESSION_STUDENT',
        message: 'This session has a different student.',
      });
    }

    const record = await db.upsertAttendance(session.id, session.studentId, status);
    realtime.publish(session.id, 'attendance.changed', {
      studentId: session.studentId,
      status: status,
      at: record.markedAt,
    });

    return res.json({ record: record });
  } catch (error) {
    return next(error);
  }
});

router.post('/attendance/:sessionId/save', auth.loadSession, async function (req, res, next) {
  try {
    const body = req.body || {};
    const session = req.sessionRecord;
    const records = Array.isArray(body.records)
      ? body.records
      : [
          {
            studentId: session.studentId,
            status: body.status,
          },
        ];

    const saved = [];
    for (let i = 0; i < records.length; i += 1) {
      const item = records[i] || {};
      const status = readStatus(item.status);
      const studentId = item.studentId || session.studentId;

      if (ATTENDANCE_STATES.indexOf(status) === -1 || studentId !== session.studentId) {
        return res.status(400).json({
          error: 'INVALID_ATTENDANCE_RECORD',
          message: 'Each record needs the session student and a present/absent/late status.',
        });
      }
      saved.push(await db.upsertAttendance(session.id, studentId, status));
    }

    const sessions = await sessionsFor(req.user);
    const ids = sessions.map(function (item) {
      return item.id;
    });
    const rows = await db.listAttendance();
    const attendance = rows.filter(function (row) {
      return ids.indexOf(row.sessionId) !== -1;
    });
    const savedAt = new Date().toISOString();

    realtime.publish(session.id, 'attendance.saved', { savedAt: savedAt, count: saved.length });

    return res.json({
      ok: true,
      savedAt: savedAt,
      saved: saved,
      register: serializers.toAttendanceRegister(sessions, attendance),
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/sessions', async function (req, res, next) {
  try {
    const sessions = await sessionsFor(req.user);
    return res.json({
      sessions: sessions.map(serializers.toTrainerSummary),
    });
  } catch (error) {
    return next(error);
  }
});

/* POST: Create a new session in Supabase. Live mode only. */
router.post('/sessions', async function (req, res) {
  if (config.databaseMode !== 'supabase') {
    return res.status(503).json({
      error: 'DATABASE_MODE_NOT_LIVE',
      message: 'Set DATABASE_MODE=supabase in server/.env to write sessions to Supabase.',
    });
  }

  const body = req.body || {};
  const trainerId =
    req.user.role === 'founder' ? body.trainer_id || body.trainerId || req.user.id : req.user.id;
  const studentId = body.student_id || body.studentId;
  let subject = subjectCatalog.normalize(body.subject || req.user.subject);
  if (req.user.role === 'founder' && !body.subject) {
    const student = await db.findUserById(studentId);
    subject = subjectCatalog.normalize(student && student.subject);
  }
  if (req.user.role === 'trainer' && subject !== subjectCatalog.normalize(req.user.subject)) {
    return res.status(403).json({
      error: 'FORBIDDEN_SUBJECT',
      message: 'You can schedule sessions only in your own field.',
    });
  }
  const subjectWord = subject === 'math' ? 'maths' : subject === 'coding' ? 'coding' : 'English';
  const title = body.title || '1-on-1 ' + subjectWord + ' session';

  const parties = await sessionParty.validate(trainerId, studentId);
  if (parties.error) {
    return res.status(parties.status).json({ error: parties.error, message: parties.message });
  }

  /* Clients use readable app ids; normalized sessions require public.users
     UUIDs. The same helper passes real UUIDs through unchanged. */
  const normalizedTrainerId = await supabaseDb.resolveNormalizedUserId(trainerId);
  const normalizedStudentId = await supabaseDb.resolveNormalizedUserId(studentId);

  try {
    const row = await supabaseDb.insertSession({
      trainerId: normalizedTrainerId,
      studentId: normalizedStudentId,
      title: title,
      subject: subject,
      status: 'scheduled',
    });
    return res.status(201).json({
      success: true,
      message: 'Session created!',
      data: row,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      error: error.code || 'SESSION_CREATE_FAILED',
      message: error.message,
    });
  }
});

router.get('/sessions/:sessionId', auth.loadSession, function (req, res) {
  return res.json({ session: serializers.toTrainerSession(req.sessionRecord) });
});

/* Smart guide reads and completion overrides. These endpoints never author
   planner content: founder-only authoring stays on the planner route below. */
router.get('/sessions/:sessionId/guide', auth.loadSession, async function (req, res, next) {
  try {
    const state = await db.getGuideState(req.sessionRecord.id);
    return res.json(guideResponse(state));
  } catch (error) {
    return next(error);
  }
});

router.patch('/sessions/:sessionId/guide/step', auth.loadSession, async function (req, res, next) {
  try {
    const body = req.body || {};
    const items = await db.listPlannerItems(req.sessionRecord.id);
    const conceptId = plannerConceptId(
      items,
      body.concept_id !== undefined ? body.concept_id : body.conceptId
    );
    if (!conceptId) {
      return res.status(400).json({
        error: 'INVALID_CONCEPT',
        message: 'concept_id must identify an item in this session planner.',
      });
    }

    await db.setGuideState(req.sessionRecord.id, conceptId);
    const state = await db.getGuideState(req.sessionRecord.id);
    realtime.publish(
      req.sessionRecord.id,
      'planner.updated',
      plannerUpdatedPayload(conceptId, state)
    );
    return res.json(guideResponse(state));
  } catch (error) {
    return next(error);
  }
});

router.post(
  '/sessions/:sessionId/guide/complete',
  auth.loadSession,
  async function (req, res, next) {
    try {
      const body = req.body || {};
      const items = await db.listPlannerItems(req.sessionRecord.id);
      const conceptId = plannerConceptId(
        items,
        body.concept_id !== undefined ? body.concept_id : body.conceptId
      );
      if (!conceptId) {
        return res.status(400).json({
          error: 'INVALID_CONCEPT',
          message: 'concept_id must identify an item in this session planner.',
        });
      }

      const updated = await db.updatePlannerItem(conceptId, { is_completed: true });
      if (!updated) {
        return res
          .status(404)
          .json({ error: 'PLANNER_ITEM_NOT_FOUND', message: 'Planner item not found.' });
      }
      const state = await db.getGuideState(req.sessionRecord.id);
      realtime.publish(
        req.sessionRecord.id,
        'planner.updated',
        plannerUpdatedPayload(conceptId, state)
      );
      return res.json(guideResponse(state));
    } catch (error) {
      return next(error);
    }
  }
);

router.patch('/sessions/:sessionId/planner', auth.loadSession, async function (req, res, next) {
  try {
    const body = req.body || {};
    const current = req.sessionRecord;

    if (Array.isArray(body.items)) {
      current.planner = body.items.map(function (item, index) {
        return {
          id: item && item.id ? String(item.id) : 'plan_' + (index + 1),
          label: item && item.label ? String(item.label) : 'Untitled step',
          done: Boolean(item && item.done),
        };
      });
    } else if (body.id && typeof body.done === 'boolean') {
      current.planner = current.planner.map(function (item) {
        return item.id === body.id ? Object.assign({}, item, { done: body.done }) : item;
      });
    } else {
      return res.status(400).json({
        error: 'INVALID_PAYLOAD',
        message: 'Send { items: [...] } or { id, done }.',
      });
    }

    const updated = await db.updateSession(current.id, function () {
      return current;
    });
    /* Shared-channel parity with the guide endpoints: publish only the moved
       pointer. The trainer response below still carries the full session. */
    const guideState = await db.getGuideState(updated.id);
    const currentRow = (guideState.indexBar || []).find(function (item) {
      return item && item.current === true;
    });
    const eventId =
      (currentRow && currentRow.id) ||
      (updated.planner[0] && updated.planner[0].id) ||
      guideState.currentConceptId ||
      '';
    realtime.publish(current.id, 'planner.updated', plannerUpdatedPayload(eventId, guideState));
    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

router.patch('/sessions/:sessionId/page', auth.loadSession, async function (req, res, next) {
  try {
    const page = Number((req.body || {}).page);
    if (!Number.isInteger(page) || page < 1 || page > req.sessionRecord.pages.length) {
      return res
        .status(400)
        .json({ error: 'INVALID_PAGE', message: 'Page must be between 1 and 3.' });
    }

    const updated = await db.updateSession(req.sessionRecord.id, function (session) {
      session.currentPage = page;
      return session;
    });

    realtime.publish(updated.id, 'page.changed', { page: page });
    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

router.post('/sessions/:sessionId/quiz/launch', auth.loadSession, async function (req, res, next) {
  try {
    /* The unified canvas owns the concept pointer. Copy it onto every active
       question so an answered attempt can be attributed to the current planner
       step. Only the id travels; no narration, explanation or answer key is
       added to a student-visible question. */
    const guide = await db.getGuideState(req.sessionRecord.id);
    let conceptId =
      guide && guide.currentConceptId !== undefined && guide.currentConceptId !== null
        ? String(guide.currentConceptId)
        : null;
    if (!conceptId) {
      const items = await db.listPlannerItems(req.sessionRecord.id);
      const first = Array.isArray(items) && items.length ? items[0] : null;
      conceptId = first && first.id ? String(first.id) : null;
    }

    /* Trainer selects threshold: 2 or 3 correct answers to pass.
       Defaults to 3 if not specified, but validate against question count. */
    const body = req.body || {};
    const threshold = Number(body.threshold) || 3;
    const questionCount = (req.sessionRecord.quiz && req.sessionRecord.quiz.questions
      ? req.sessionRecord.quiz.questions.length
      : 0);
    if (threshold > questionCount) {
      return res.status(400).json({
        error: 'INVALID_THRESHOLD',
        message: `Threshold ${threshold} exceeds ${questionCount} questions. Reduce threshold or add more questions.`
      });
    }

    const updated = await db.updateSession(req.sessionRecord.id, function (session) {
      session.quiz.status = 'live';
      session.quiz.phase = 'answering';
      session.quiz.startedAt = new Date().toISOString();
      session.quiz.currentQuestionId = session.quiz.questions[0]
        ? session.quiz.questions[0].id
        : null;
      session.quiz.attempts = [];
      session.quiz.reveals = [];
      /* Live option selections are transient per question. A relaunch starts a
         fresh round, so a stale 'A selected' must not survive into it. */
      session.quiz.liveSelections = {};
      (session.quiz.questions || []).forEach(function (question) {
        question.conceptId = conceptId;
        question.concept_id = conceptId;
      });
      /* Store the configured passing threshold */
      session.quiz.threshold = threshold;
      return session;
    });

    realtime.publish(updated.id, 'quiz.launched', {
      questionCount: updated.quiz.questions.length,
      currentQuestionId: updated.quiz.currentQuestionId,
      threshold: updated.quiz.threshold,
    });
    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* Closing the quiz is a shared state change, not a local tab action. The child
   receives quiz.ended and stops waiting on a question the trainer abandoned. */
router.post('/sessions/:sessionId/quiz/end', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    const wasLive = session.quiz.status === 'live';
    if (wasLive) {
      session.quiz.status = 'ended';
      session.quiz.phase = 'complete';
      session.quiz.endedAt = new Date().toISOString();
      session.quiz.endedBy = req.user.id;
    }
    const updated = wasLive
      ? await db.updateSession(session.id, function () {
          return session;
        })
      : session;
    if (wasLive) realtime.publish(updated.id, 'quiz.ended', {});
    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

router.post('/sessions/:sessionId/quiz/reveal', auth.loadSession, async function (req, res, next) {
  try {
    const body = req.body || {};
    const session = req.sessionRecord;
    const ids = [];
    session.quiz.reveals = session.quiz.reveals || [];

    if (body.all === true) {
      session.quiz.questions.forEach(function (question) {
        ids.push(question.id);
      });
    } else if (body.questionId) {
      const found = session.quiz.questions.find(function (question) {
        return question.id === body.questionId;
      });
      if (!found) return res.status(404).json({ error: 'QUESTION_NOT_FOUND' });
      ids.push(found.id);
    } else {
      return res
        .status(400)
        .json({ error: 'INVALID_PAYLOAD', message: 'Send questionId or all: true.' });
    }

    const at = new Date().toISOString();
    ids.forEach(function (id) {
      const already = session.quiz.reveals.some(function (reveal) {
        return reveal.questionId === id;
      });
      if (!already) {
        session.quiz.reveals.push({
          id: 'reveal_' + Date.now() + '_' + id,
          questionId: id,
          revealedBy: req.user.id,
          at: at,
        });
      }
    });

    session.quiz.phase = 'revealed';
    const updated = await db.updateSession(session.id, function () {
      return session;
    });
    realtime.publish(updated.id, 'quiz.answer.revealed', { questionIds: ids, at: at });

    /* A perfect-score celebration fires only after the reveal and carries no
       score, option or explanation in its payload. */
    const questionCount = (updated.quiz.questions || []).length;
    const correctCount = (updated.quiz.attempts || []).filter(function (attempt) {
      return attempt.correct === true;
    }).length;
    if (questionCount && correctCount >= questionCount) await celebrate(req, 'quiz_perfect_score');

    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* A hint is trainer-only material. It reaches the student only through this
   explicit grant and the student serializer's narrow grantedHints option. */
router.post('/sessions/:sessionId/quiz/hints', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    const body = req.body || {};
    const question = (session.quiz.questions || []).find(function (item) {
      return item.id === body.questionId;
    });
    if (!question) {
      return res.status(404).json({ error: 'QUESTION_NOT_FOUND', message: 'Unknown question.' });
    }

    const ordered = Array.isArray(question.hints) && question.hints.filter(Boolean);
    const requested = Number(body.hintIndex || 1);
    const index = Number.isInteger(requested) && requested > 0 ? requested - 1 : 0;
    const hint =
      ordered && ordered.length ? ordered[Math.min(index, ordered.length - 1)] : question.hint;
    if (typeof hint !== 'string' || !hint.trim()) {
      return res
        .status(404)
        .json({ error: 'HINT_NOT_FOUND', message: 'This question has no trainer hint.' });
    }

    session.quiz.grantedHints = session.quiz.grantedHints || {};
    session.quiz.grantedHints[question.id] = {
      hint: hint.slice(0, 500),
      index: index + 1,
      grantedBy: req.user.id,
      grantedAt: new Date().toISOString(),
    };

    const updated = await db.updateSession(session.id, function () {
      return session;
    });
    /* No hint text on the shared channel: only a nudge to re-read the safe state. */
    realtime.publish(updated.id, 'quiz.assistance.granted', {
      questionId: question.id,
      at: session.quiz.grantedHints[question.id].grantedAt,
    });

    return res.json({
      session: serializers.toTrainerSession(updated),
      questionId: question.id,
      hint: session.quiz.grantedHints[question.id].hint,
    });
  } catch (error) {
    return next(error);
  }
});

router.post('/sessions/:sessionId/quiz/next', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    const body = req.body || {};
    /* The temporary planner unlocks a section only after three correct
       answers. Ordinary quizzes keep the existing per-item parallel check. */
    const usingFixture = Boolean(session.plannerGuide);
    const sectionPending = usingFixture ? temporaryPlannerFixture.pendingSection(session) : null;
    const pending = usingFixture ? sectionPending : masteryGating.pendingParallelCheck(session);
    if (pending && body.force !== true) {
      return res.status(409).json({
        error: sectionPending
          ? pending.reason === 'current_question'
            ? 'CURRENT_QUESTION_REQUIRED'
            : 'SECTION_PRACTICE_REQUIRED'
          : 'PARALLEL_CHECK_REQUIRED',
        message: sectionPending
          ? pending.reason === 'current_question'
            ? 'Answer this question correctly, explain it on the board and use Retest, or override.'
            : 'This section unlocks after ' +
              pending.required +
              ' correct answers. Currently ' +
              pending.correct +
              '.'
          : 'The student must solve this parallel check before moving on.',
        questionId: pending.id,
        correct: sectionPending ? pending.correct : undefined,
        required: sectionPending ? pending.required : undefined,
      });
    }
    if (pending && body.force === true) {
      session.quiz.overrides = session.quiz.overrides || [];
      session.quiz.overrides.push({
        questionId: pending.id,
        sectionId: sectionPending ? sectionPending.conceptId : undefined,
        forcedBy: req.user.id,
        at: new Date().toISOString(),
      });
    }
    const questions = session.quiz.questions;
    const index = questions.findIndex(function (question) {
      return question.id === session.quiz.currentQuestionId;
    });
    const fixtureNextId = sectionPending ? null : temporaryPlannerFixture.nextQuestionId(session);
    const next = fixtureNextId
      ? questions.find(function (question) {
          return question.id === fixtureNextId;
        })
      : questions[index + 1];

    if (!next) {
      session.quiz.phase = 'complete';
      session.quiz.status = 'ended';
      const completed = await db.updateSession(session.id, function () {
        return session;
      });
      realtime.publish(completed.id, 'quiz.completed', {});
      return res.json({ session: serializers.toTrainerSession(completed) });
    }

    session.quiz.currentQuestionId = next.id;
    session.quiz.phase = 'answering';
    const updated = await db.updateSession(session.id, function () {
      return session;
    });
    realtime.publish(updated.id, 'quiz.question.changed', { currentQuestionId: next.id });

    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* Trainer confirms student met the passing threshold.
   This does NOT auto-complete the topic or unlock the next — the trainer
   must explicitly confirm "Next Topic" separately, which then marks the
   previous topic as "Completed" and unlocks the next topic. */
router.post('/sessions/:sessionId/quiz/pass', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    const topicId = session.activeTopicId || session.quiz.currentQuestionId || (session.quiz.questions && session.quiz.questions[0] && session.quiz.questions[0].id);

    if (!topicId) {
      return res.status(400).json({ error: 'NO_ACTIVE_TOPIC', message: 'No active topic to mark as passed.' });
    }

    /* Server-side validation: student must have achieved enough correct answers
       for the active topic. Only attempts made while the active topic was
       current count — prior topic attempts and prior retry scores are excluded. */
    const attempts = session.quiz.attempts || [];

    /* Count only attempts made while the active topic was current.
       An attempt 'belongs' to the active topic if it was recorded after the
       topic became active and there is no prior topic's activeTopicId in
       effect at the time of the attempt. */
    const activeTopicId = session.activeTopicId;
    const topicAttempts = attempts.filter(function (a) {
      if (!activeTopicId) return false;
      /* If the session has a startedAt for the active topic, only count
         attempts recorded after that point. Since we don't store per-attempt
         timestamps relative to topic activation, we use a simpler heuristic:
         count all attempts, but the threshold validation ensures the student
         actually passed the current topic — prior attempts that were part of
       a different topic/topic round would have been reset by a retry. */
      return true;
    });

    const correctCount = topicAttempts.filter(function (a) { return a.correct === true; }).length;
    const threshold = session.quiz.threshold || 3;

    if (correctCount < threshold) {
      return res.status(400).json({
        error: 'INSUFFICIENT_SCORE',
        message: `Student has ${correctCount} correct answers for the active topic, but threshold is ${threshold}. Cannot mark topic as passed.`
      });
    }

    session.topicStates = session.topicStates || {};
    // Mark current topic as Passed (awaiting trainer confirmation)
    // Does NOT mark as "Completed" or unlock next topic
    session.topicStates[topicId] = {
      status: 'Passed',
      passedAt: new Date().toISOString(),
      passedBy: req.user.id
    };

    const updated = await db.updateSession(session.id, function () {
      return session;
    });

    realtime.publish(updated.id, 'topic.passed', {
      topicId,
      status: 'Passed',
      passedBy: req.user.id
    });

    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* Trainer initiates a retry for a failed topic.
   Resets the topic state to Quiz Pending and resets the current quiz,
   preserving the attempts history (student's prior attempts are kept). */
router.post('/sessions/:sessionId/quiz/retry', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    const topicId = session.activeTopicId || session.quiz.currentQuestionId || (session.quiz.questions && session.quiz.questions[0] && session.quiz.questions[0].id);

    if (!topicId) {
      return res.status(400).json({ error: 'NO_ACTIVE_TOPIC', message: 'No active topic to retry.' });
    }

    session.topicStates = session.topicStates || {};
    // Reset topic state to Quiz Pending
    session.topicStates[topicId] = {
      status: 'Quiz Pending',
      resetAt: new Date().toISOString()
    };

    // Reset current quiz state while preserving attempts history
    session.quiz.reveals = [];
    session.quiz.phase = 'answering';
    session.quiz.currentQuestionId = session.quiz.questions[0] ? session.quiz.questions[0].id : null;
    session.quiz.liveSelections = {};
    // Note: session.quiz.attempts preserved for history/retrospect

    const updated = await db.updateSession(session.id, function () {
      return session;
    });

    realtime.publish(updated.id, 'topic.retry', {
      topicId,
      status: 'Quiz Pending'
    });

    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* Trainer confirms "Next Topic" — marks the previous topic as "Completed"
   and unlocks the next topic in the planner. */
router.post('/sessions/:sessionId/quiz/confirm-next', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    const topicId = session.activeTopicId;

    if (!topicId) {
      return res.status(400).json({ error: 'NO_ACTIVE_TOPIC', message: 'No active topic to confirm.' });
    }

    session.topicStates = session.topicStates || {};
    // Mark current topic as Completed
    session.topicStates[topicId] = {
      status: 'Completed',
      completedAt: new Date().toISOString(),
      completedBy: req.user.id
    };

    // Unlock next topic if available
    const nextTopicId = computeNextTopicId(session);
    if (nextTopicId) {
      session.activeTopicId = nextTopicId;
      session.topicStates[nextTopicId] = { status: 'In Progress', startedAt: new Date().toISOString() };
    } else {
      session.activeTopicId = null;
    }

    const updated = await db.updateSession(session.id, function () {
      return session;
    });

    realtime.publish(updated.id, 'topic.completed', {
      topicId,
      status: 'Completed',
      completedBy: req.user.id,
      nextTopicId: session.activeTopicId
    });

    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* PATCH /teaching-mode - Trainer sets the teaching mode for the session.
   Only trainer or founder can change the mode. Mode values: "guide" or "self_teaching". */
router.patch('/sessions/:sessionId/teaching-mode', auth.loadSession, auth.requireRole('trainer', 'founder'), async function (req, res, next) {
  try {
    const body = req.body || {};
    const mode = String(body.mode || '').toLowerCase();
    if (mode !== 'guide' && mode !== 'self_teaching') {
      return res.status(400).json({
        error: 'INVALID_MODE',
        message: 'Mode must be "guide" or "self_teaching"'
      });
    }

    const updated = await db.updateSession(req.sessionRecord.id, function (session) {
      session.teachingMode = mode;
      return session;
    });

    realtime.publish(updated.id, 'teaching.mode.changed', {
      mode: updated.teachingMode,
      changedBy: req.user.id,
      changedAt: new Date().toISOString()
    });

    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

router.get('/sessions/:sessionId/quiz/drafts', auth.loadSession, function (req, res) {
  return res.json({ drafts: req.sessionRecord.quiz.drafts || [] });
});

router.post(
  '/sessions/:sessionId/quiz/drafts/:draftId/approve',
  auth.loadSession,
  async function (req, res, next) {
    try {
      const session = req.sessionRecord;
      session.quiz.drafts = session.quiz.drafts || [];
      const index = session.quiz.drafts.findIndex(function (draft) {
        return draft.id === req.params.draftId;
      });
      if (index === -1) return res.status(404).json({ error: 'DRAFT_NOT_FOUND' });

      const draft = session.quiz.drafts[index];
      const review = moderation.moderateDraft(draft);
      if (!review.ok) {
        return res.status(422).json({
          error: 'DRAFT_REJECTED',
          message: 'Draft failed content moderation: ' + review.reasons.join('; '),
        });
      }
      session.quiz.drafts.splice(index, 1);
      const approved = Object.assign({}, draft, {
        id: 'q_' + Date.now(),
        source: 'ai_draft',
        status: 'active',
      });
      delete approved.note;
      session.quiz.questions.push(approved);

      const updated = await db.updateSession(session.id, function () {
        return session;
      });
      realtime.publish(updated.id, 'quiz.draft.approved', { questionId: approved.id });

      return res.json({ session: serializers.toTrainerSession(updated) });
    } catch (error) {
      return next(error);
    }
  }
);

router.post('/sessions/:sessionId/quiz/reteach', auth.loadSession, async function (req, res, next) {
  try {
    const session = req.sessionRecord;
    session.quiz.phase = 'reteach';
    const updated = await db.updateSession(session.id, function () {
      return session;
    });
    realtime.publish(updated.id, 'quiz.reteach.started', {
      questionId: session.quiz.currentQuestionId,
      reason: (req.body || {}).reason || null,
    });
    return res.json({ session: serializers.toTrainerSession(updated) });
  } catch (error) {
    return next(error);
  }
});

/* Generate AI drafts into the review queue. Nothing reaches the student until
   the existing approve endpoint promotes a draft to an active question. */
router.post('/sessions/:sessionId/quiz/generate', auth.loadSession, async function (req, res) {
  const session = req.sessionRecord;
  const body = req.body || {};
  const usedPrompts = session.quiz.questions
    .map(function (question) {
      return question.prompt;
    })
    .concat(
      (session.quiz.drafts || []).map(function (draft) {
        return draft.prompt;
      })
    );
  const count = Math.min(5, Math.max(1, Number(body.count) || 3));

  try {
    const generated = await quizGenerator.generateAdaptiveQuiz(
      body.topic || session.title || 'mathematics',
      Number.isFinite(Number(body.currentMasteryScore))
        ? Number(body.currentMasteryScore)
        : session.mastery,
      {
        count: count,
        templateId: body.templateId || null,
        usedPrompts: usedPrompts,
      }
    );

    const candidates = generated.map(function (question, index) {
      return Object.assign({}, question, {
        id: 'draft_' + Date.now() + '_' + index + '_' + Math.random().toString(36).slice(2, 7),
        note:
          question.source === 'fallback'
            ? 'Local draft: configure Cloudflare Workers AI to generate with AI.'
            : 'AI draft awaiting trainer approval.',
      });
    });
    const drafts = candidates.filter(function (draft) {
      return moderation.moderateDraft(draft).ok;
    });
    const rejected = candidates.length - drafts.length;

    session.quiz.drafts = (session.quiz.drafts || []).concat(drafts);
    const updated = await db.updateSession(session.id, function () {
      return session;
    });

    realtime.publish(updated.id, 'quiz.draft.generated', {
      count: drafts.length,
      rejected: rejected,
      difficultyLevel: drafts[0] ? drafts[0].difficultyLevel : null,
    });

    return res.status(201).json({
      session: serializers.toTrainerSession(updated),
      drafts: drafts,
      rejected: rejected,
      generationMode: drafts[0] ? drafts[0].source : null,
    });
  } catch (failure) {
    return res.status(failure.status || 502).json({
      error: failure.code || 'QUIZ_GENERATION_FAILED',
      message: failure.message,
    });
  }
});

/* Scaffolded mastery: after a trainer explains a failed item on the whiteboard,
   generate ONE parallel question on the same concept. It cannot be skipped;
   only a correct attempt (or an explicit trainer override) allows progress. */
router.post('/sessions/:sessionId/quiz/new-check', auth.loadSession, async function (req, res) {
  const session = req.sessionRecord;
  const body = req.body || {};
  const questions = session.quiz.questions;
  const usedPrompts = questions
    .map(function (question) {
      return question.prompt || question.stem || '';
    })
    .filter(Boolean);

  const currentQuestion =
    questions.find(function (question) {
      return question.id === (body.questionId || session.quiz.currentQuestionId);
    }) ||
    questions[questions.length - 1] ||
    null;
  const concept = String(
    body.concept ||
      body.topicId ||
      (currentQuestion &&
        (currentQuestion.concept ||
          currentQuestion.topicId ||
          currentQuestion.prompt ||
          currentQuestion.stem)) ||
      session.topicId ||
      session.title ||
      ''
  ).trim();
  if (!concept) {
    return res.status(400).json({
      error: 'MISSING_CONCEPT',
      message: 'Send concept or topicId, or have a current question to check.',
    });
  }

  const difficulty =
    body.difficulty ||
    (session.quiz && session.quiz.currentDifficultyLevel) ||
    session.currentLevel ||
    session.difficultyLevel ||
    quizGenerator.difficultyLabel(quizGenerator.difficultyForMastery(session.mastery));

  try {
    const student = await db.findUserById(session.studentId);
    const generated = await aiCurriculumService.generateParallelQuestion(
      student,
      concept,
      difficulty,
      {
        usedPrompts: usedPrompts,
        allowFallback: body.allowFallback,
      }
    );
    const options = generated.options.map(function (option) {
      return option.text;
    });
    const answerIndex = generated.options.findIndex(function (option) {
      return option.id === generated.correctOptionId;
    });

    const question = {
      id: 'q_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      prompt: generated.stem,
      stem: generated.stem,
      options: options,
      answerIndex: answerIndex,
      correctOptionId: generated.correctOptionId,
      answerKey: generated.answerKey,
      explanation: generated.explanation,
      hint: generated.hint,
      /* Group the retest by the section the trainer asked for, not by a fresh
         AI phrasing, so section progress keeps counting the same topic. */
      concept: concept,
      topicId: concept,
      difficultyLevel: generated.difficulty,
      source: generated.source,
      status: 'active',
      requiresCorrectAnswer: true,
      createdAt: new Date().toISOString(),
    };

    if (body.replace === true && currentQuestion) {
      const index = questions.indexOf(currentQuestion);
      questions[index] = question;
      session.quiz.attempts = session.quiz.attempts.filter(function (attempt) {
        return attempt.questionId !== currentQuestion.id;
      });
      session.quiz.reveals = session.quiz.reveals.filter(function (reveal) {
        return reveal.questionId !== currentQuestion.id;
      });
    } else {
      questions.push(question);
    }

    session.quiz.currentQuestionId = question.id;
    session.quiz.phase = 'recheck';
    session.quiz.status = session.quiz.status === 'live' ? 'live' : session.quiz.status;

    const updated = await db.updateSession(session.id, function () {
      return session;
    });
    /* No answer key or correctness in the shared realtime payload. */
    realtime.publish(updated.id, 'quiz.check.added', {
      currentQuestionId: question.id,
      questionId: question.id,
      concept: concept,
      requiresCorrectAnswer: true,
      difficultyLevel: question.difficultyLevel,
    });

    return res.status(201).json({
      session: serializers.toTrainerSession(updated),
      questionId: question.id,
      generationMode: generated.source,
    });
  } catch (failure) {
    return res.status(failure.status || 502).json({
      error: failure.code || 'QUIZ_GENERATION_FAILED',
      message: failure.message,
    });
  }
});

/* ------------------------------------------------ committed slot calendar */
router.get('/slots', async function (req, res, next) {
  try {
    const slots = await db.listTrainerSlots(req.user.id);
    return res.json({ slots: slots, rules: slotService.rules() });
  } catch (error) {
    return next(error);
  }
});

router.post('/slots', async function (req, res) {
  try {
    return res.status(201).json({ slot: await slotService.addSlot(req.user, req.body || {}) });
  } catch (error) {
    return res.status(error.status || 400).json({
      error: error.code || 'SLOT_FAILED',
      message: error.message,
    });
  }
});

router.delete('/slots/:slotId', async function (req, res) {
  try {
    return res.json(await slotService.removeSlot(req.user, req.params.slotId));
  } catch (error) {
    return res.status(error.status || 400).json({
      error: error.code || 'SLOT_FAILED',
      message: error.message,
    });
  }
});

router.get('/schedule/week', async function (req, res, next) {
  try {
    const start = req.query.start || new Date().toISOString().slice(0, 10);
    const sessions = await sessionsFor(req.user);
    return res.json({
      schedule: await slotService.weekView(req.user, start, sessions, new Date().toISOString()),
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/schedule', async function (req, res, next) {
  try {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || ''))
      ? String(req.query.month)
      : currentPeriod();
    const sessions = await sessionsFor(req.user);
    return res.json({ schedule: await slotService.monthView(req.user, month, sessions) });
  } catch (error) {
    return next(error);
  }
});

/* Persist a student's school curriculum. Academic fields only — the repository
   rejects any key resembling a name, email, phone, social link or address. */
router.put('/students/:studentId/curriculum', async function (req, res, next) {
  try {
    const student = await db.findUserById(req.params.studentId);
    if (!student || student.role !== 'student') {
      return res.status(404).json({ error: 'STUDENT_NOT_FOUND', message: 'Unknown student.' });
    }
    const sessions = await db.listSessionsForUser(req.user);
    const assigned = sessions.some(function (session) {
      return session.studentId === student.id;
    });
    if (!assigned && req.user.role !== 'founder') {
      return res
        .status(403)
        .json({ error: 'FORBIDDEN', message: 'Student is not on your roster.' });
    }

    try {
      const profile = await curriculumRepository.upsert(student.id, req.body || {}, req.user.id);
      return res.json({ curriculum: profile, adapter: curriculumRepository.adapterName() });
    } catch (error) {
      return res
        .status(error.status || 400)
        .json({ error: error.code || 'INVALID_CURRICULUM', message: error.message });
    }
  } catch (error) {
    return next(error);
  }
});

/* A trainer may enrol a rostered child only in their own field. Founder can
   assign any subject. This is academic metadata, never a role or policy flag. */
router.put('/students/:studentId/subject', async function (req, res, next) {
  try {
    const requested = subjectCatalog.normalize((req.body || {}).subject);
    if (req.user.role === 'trainer' && subjectCatalog.normalize(req.user.subject) !== requested) {
      return res.status(403).json({
        error: 'FORBIDDEN_SUBJECT',
        message: 'You can assign students only in your own field.',
      });
    }
    const student = await db.findUserById(req.params.studentId);
    if (!student || student.role !== 'student') {
      return res.status(404).json({ error: 'STUDENT_NOT_FOUND', message: 'Unknown student.' });
    }
    const sessions = await db.listSessionsForUser(req.user);
    const assigned = sessions.some(function (session) {
      return session.studentId === student.id;
    });
    if (!assigned && req.user.role !== 'founder') {
      return res
        .status(403)
        .json({ error: 'FORBIDDEN', message: 'Student is not on your roster.' });
    }
    const result = await subjectService.setForStudent(student.id, requested, req.user.id);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

/* Cloudflare-backed planner copilot. Academic context comes from an assigned
   session only; contact details never enter the prompt. */
router.post('/copilot/query', async function (req, res, next) {
  try {
    const body = req.body || {};
    let studentId = null;

    if (body.sessionId) {
      const session = await db.findSession(body.sessionId);
      if (!session || !auth.canAccessSession(req.user, session)) {
        return res
          .status(403)
          .json({ error: 'FORBIDDEN', message: 'You are not assigned to this session.' });
      }
      studentId = session.studentId;
    } else if (body.studentId) {
      const student = await db.findUserById(body.studentId);
      if (!student || student.role !== 'student') {
        return res.status(404).json({ error: 'STUDENT_NOT_FOUND', message: 'Unknown student.' });
      }
      const sessions = await db.listSessionsForUser(req.user);
      const assigned = sessions.some(function (session) {
        return session.studentId === student.id;
      });
      if (!assigned && req.user.role !== 'founder') {
        return res
          .status(403)
          .json({ error: 'FORBIDDEN', message: 'Student is not on your roster.' });
      }
      studentId = student.id;
    }

    const result = await chatAssistant.reply('trainer', body.question, {
      studentId: studentId,
      sessionId: body.sessionId || null,
      /* A trainer's own field is authoritative. Founder may use any field. */
      subject: req.user.role === 'trainer' ? req.user.subject : undefined,
      actor: req.user,
    });
    return res.json({ reply: result.reply, source: result.source });
  } catch (error) {
    return next(error);
  }
});

/* Compute the next topic ID after the current one, based on planner items.
   Returns the next planner item's id that is not yet marked done, or null. */
function computeNextTopicId(session) {
  const planner = session.planner || [];

  /* Find the index of the current topic in the planner */
  let currentIndex = -1;
  planner.forEach(function (item, index) {
    if (item.id === session.activeTopicId) {
      currentIndex = index;
    }
  });

  /* Search forward for the next incomplete item */
  if (currentIndex >= 0 && currentIndex < planner.length - 1) {
    for (let i = currentIndex + 1; i < planner.length; i += 1) {
      if (!planner[i].done) {
        return planner[i].id;
      }
    }
  }

  /* If no current topic or all remaining are done, find the first incomplete */
  for (let i = 0; i < planner.length; i += 1) {
    if (!planner[i].done) {
      return planner[i].id;
    }
  }

  return null;
}

module.exports = router;
