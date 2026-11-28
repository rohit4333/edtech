/* Phase 1 mock store. Shape mirrors db/schema.sql so the swap to Supabase is mechanical. */
const password = require('../auth/password');

const demoPassword = process.env.DEMO_PASSWORD || 'mathify-demo';
const demoCredential = password.hashPassword(demoPassword);

function user(id, name, email, role, extra) {
  return Object.assign(
    {
      id,
      name,
      email,
      role,
      passwordSalt: demoCredential.salt,
      passwordHash: demoCredential.hash,
      status: 'active',
      createdAt: '2026-01-12T08:00:00.000Z',
    },
    extra || {}
  );
}

const users = [
  user('usr_founder_001', 'Rohit Vishwakarma', 'founder@mathify.app', 'founder', {
    title: 'Founder, Mathify',
  }),
  /* Separate planner desk credential. Same LMS planner powers as the founder,
     no people/payment/policy powers, and never an overwrite of founder work. */
  user('usr_planner_001', 'Planner Agent', 'planner@mathify.app', 'planner_agent', {
    title: 'LMS Planner Agent',
  }),
  user('usr_rm_001', 'Meera Nair', 'rm@mathify.app', 'relationship_manager', {
    title: 'Relationship manager',
    monthlySalary: 35000,
    /* Seeded demo account: founder validation and access grant are complete. */
    accessGrantedAt: '2026-01-14T09:00:00.000Z',
    accessGrantedBy: 'usr_founder_001',
    accessGrantedByRole: 'founder',
  }),
  user('usr_trainer_001', 'Ananya Rao', 'trainer@mathify.app', 'trainer', {
    title: 'Math trainer',
    payPerSession: 350,
    maxHoursPerDay: 6,
    maxSessionsPerDay: 6,
    /* Seeded demo account: KYC and founder approval are already complete. */
    accessGrantedAt: '2026-01-13T09:00:00.000Z',
    accessGrantedBy: 'usr_founder_001',
    accessGrantedByRole: 'founder',
    /* Founder-set and locked: a manager has nothing left to configure here. */
    rateLockedAt: '2026-01-13T09:00:00.000Z',
    rateSetBy: 'usr_founder_001',
    rateSetByRole: 'founder',
  }),
  user('usr_student_001', 'Ishaan Verma', 'student@mathify.app', 'student', {
    loginAliases: ['parent@mathify.app'],
    grade: '7',
    mastery: 72,
    streak: 12,
    batch: 'Ratios · Chapter 4',
    sessionsRemaining: 8,
    badges: [
      {
        id: 'badge_seed_focus',
        badgeId: 'focus_star',
        label: 'Focus Star',
        points: 10,
        icon: 'star',
        sessionId: 'ses_math_000',
        awardedAt: '2026-11-22T17:20:00.000Z',
      },
      {
        id: 'badge_seed_progress',
        badgeId: 'steady_progress',
        label: 'Steady Progress',
        points: 15,
        icon: 'step',
        sessionId: 'ses_math_000',
        awardedAt: '2026-11-22T17:21:00.000Z',
      },
    ],
    trophyPoints: 25,
  }),
  /* Demo parent for the 1-on-1 parent↔trainer thread. Only a child link is
     stored: no phone, social or other contact field exists on this account. */
  user('usr_parent_001', 'Priya Verma', 'parent@mathify.app', 'parent', {
    loginAliases: ['student@mathify.app'],
    childId: 'usr_student_001',
  }),
];

const pages = [
  {
    id: 'page_1',
    page: 1,
    title: 'Understand the bar',
    eyebrow: 'Explore · 8 min',
    prompt: 'A ribbon is split 3 : 5. The shorter part is 18 cm. Find the whole.',
    sketchLabel: 'Sketch space · 3 parts',
    trainerNotes: [
      {
        id: 'note_1_1',
        title: 'Opening prompt',
        body: 'Ask Ishaan to say what one part means before he splits the ribbon. If he writes 18 ÷ 3 = 6 straight away, pause him and point at the three coral parts.',
      },
      {
        id: 'note_1_2',
        title: 'Bar model',
        body: 'Let him shade the three known parts himself. Coral is the only accent — do not add a second colour here.',
      },
    ],
  },
  {
    id: 'page_2',
    page: 2,
    title: 'Scale both sides',
    eyebrow: 'Build · 10 min',
    prompt:
      'Every column keeps the same ratio. Fill the two gaps, then show both scales on the double number line.',
    sketchLabel: 'Sketch space · number line',
    trainerNotes: [
      {
        id: 'note_2_1',
        title: 'Scale factor',
        body: 'The two gaps are ×3 on ribbon A and ×5 on ribbon B. Say the scale factor out loud before revealing either.',
      },
      {
        id: 'note_2_2',
        title: 'Double number line',
        body: 'Point at 9 on A and 15 on B together. The dashed coral line is the same ribbon measured two ways.',
      },
    ],
  },
  {
    id: 'page_3',
    page: 3,
    title: 'Design a bead mix',
    eyebrow: 'Your turn · 12 min',
    prompt: 'Red : blue beads are 4 : 7. There are 44 beads in all. How many are blue?',
    sketchLabel: 'Bar model workspace',
    trainerNotes: [
      {
        id: 'note_3_1',
        title: 'Quiet think time',
        body: 'Give him three quiet minutes before you speak. If he asks for a hint, ask what the whole represents.',
      },
    ],
  },
];

const questions = [
  {
    id: 'q_1',
    prompt: 'Which ratio is equivalent to 3 : 5?',
    options: ['6 : 10', '5 : 3', '9 : 12', '3 : 8'],
    answerIndex: 0,
    hint: 'Multiply both parts by the same number.',
    explanation: 'Both parts were multiplied by 2.',
  },
  {
    id: 'q_2',
    prompt: 'In a 3 : 5 ribbon, the shorter piece is 12 cm. How long is the longer piece?',
    options: ['15 cm', '20 cm', '24 cm', '30 cm'],
    answerIndex: 1,
    hint: 'One part is 12 ÷ 3 = 4 cm.',
    explanation: 'One part is 4 cm, so 5 parts are 20 cm.',
  },
  {
    id: 'q_3',
    prompt: 'Red : blue beads are 4 : 7. There are 44 beads in all. How many are blue?',
    options: ['16', '24', '28', '32'],
    answerIndex: 2,
    hint: 'There are 11 parts in the whole.',
    explanation: 'One part is 4 beads, so blue is 7 × 4 = 28.',
  },
];

const sessions = [
  {
    id: 'ses_math_001',
    code: 'MATH-1501',
    trainerId: 'usr_trainer_001',
    studentId: 'usr_student_001',
    title: 'Ratios · Lesson 15',
    status: 'live',
    startedAt: '2026-11-25T16:30:00+05:30',
    endsAt: null,
    elapsedSeconds: 2538,
    currentPage: 1,
    pages: pages.map(function (page) {
      return Object.assign({}, page, { trainerNotes: page.trainerNotes.slice() });
    }),
    planner: [
      { id: 'plan_1', label: 'Warm-up · what is one part?', done: true },
      { id: 'plan_2', label: 'Bar model · 3 : 5', done: true },
      { id: 'plan_3', label: 'Double number line', done: false },
      { id: 'plan_4', label: 'Quiz · 3 checks', done: false },
    ],
    quiz: {
      status: 'ready',
      phase: 'draft',
      currentQuestionId: 'q_1',
      startedAt: null,
      questions: questions.map(function (question) {
        return Object.assign({}, question, {
          source: 'template',
          templateId: 'ratio_core',
          status: 'active',
        });
      }),
      attempts: [],
      reveals: [],
      drafts: [
        Object.assign({}, questions[0], {
          id: 'draft_001',
          source: 'ai_draft',
          templateId: 'ratio_equivalent_check',
          status: 'draft',
          note: 'AI draft awaiting trainer approval.',
        }),
      ],
    },
    board: {
      version: 14,
      strokes: [],
    },
    pack: {
      id: 'pack_001',
      label: 'Ratios booster',
      remaining: 8,
      expiresAt: '2026-12-31T23:59:59.000Z',
    },
    mastery: 72,
    recording: null,
    rtc: {
      provider: 'livekit',
      roomName: 'mathify-ses_math_001',
      status: 'waiting-for-token',
    },
  },
  {
    id: 'ses_math_000',
    code: 'MATH-1409',
    trainerId: 'usr_trainer_001',
    studentId: 'usr_student_001',
    title: 'Fractions · Lesson 14',
    status: 'ended',
    startedAt: '2026-11-22T16:30:00+05:30',
    endsAt: '2026-11-22T17:18:00.000Z',
    elapsedSeconds: 2880,
    currentPage: 3,
    pages: pages.map(function (page) {
      return Object.assign({}, page);
    }),
    planner: [],
    quiz: {
      status: 'ended',
      phase: 'complete',
      currentQuestionId: 'q_3',
      startedAt: null,
      questions: questions.map(function (question) {
        return Object.assign({}, question, {
          source: 'template',
          templateId: 'ratio_core',
          status: 'active',
        });
      }),
      reveals: [
        {
          id: 'reveal_0_1',
          questionId: 'q_1',
          revealedBy: 'usr_trainer_001',
          at: '2026-11-22T17:05:10.000Z',
        },
        {
          id: 'reveal_0_2',
          questionId: 'q_2',
          revealedBy: 'usr_trainer_001',
          at: '2026-11-22T17:06:10.000Z',
        },
        {
          id: 'reveal_0_3',
          questionId: 'q_3',
          revealedBy: 'usr_trainer_001',
          at: '2026-11-22T17:07:10.000Z',
        },
      ],
      drafts: [],
      attempts: [
        {
          id: 'attempt_0_1',
          questionId: 'q_1',
          optionIndex: 0,
          correct: true,
          at: '2026-11-22T17:05:00.000Z',
        },
        {
          id: 'attempt_0_2',
          questionId: 'q_2',
          optionIndex: 0,
          correct: false,
          at: '2026-11-22T17:06:00.000Z',
        },
        {
          id: 'attempt_0_3',
          questionId: 'q_3',
          optionIndex: 2,
          correct: true,
          at: '2026-11-22T17:07:00.000Z',
        },
      ],
    },
    board: { version: 48, strokes: [] },
    pack: {
      id: 'pack_001',
      label: 'Ratios booster',
      remaining: 9,
      expiresAt: '2026-12-31T23:59:59.000Z',
    },
    mastery: 68,
    recording: {
      url: 'https://recordings.mathify.local/ses_math_000',
      durationSeconds: 2880,
      readyAt: '2026-11-22T17:22:00.000Z',
      chapters: [
        { label: 'Warm-up', seconds: 0 },
        { label: 'Bar model walkthrough', seconds: 420 },
        { label: 'Quiz review', seconds: 930 },
      ],
    },
    rtc: {
      provider: 'livekit',
      roomName: 'mathify-ses_math_000',
      status: 'ended',
    },
  },
  {
    id: 'ses_math_002',
    code: 'MATH-1602',
    trainerId: 'usr_trainer_001',
    studentId: 'usr_student_001',
    title: 'Ratios · Lesson 16',
    status: 'scheduled',
    startsAt: '2026-11-30T12:30:00.000Z',
    scheduledAt: '2026-11-30T12:30:00.000Z',
    pages: [],
    planner: [],
    quiz: { status: 'ready', phase: 'draft', questions: [], drafts: [], attempts: [], reveals: [] },
    board: { version: 1, strokes: [] },
    pack: {
      id: 'pack_001',
      label: 'Ratios booster',
      remaining: 8,
      expiresAt: '2026-12-31T23:59:59.000Z',
    },
    mastery: 72,
    rtc: { provider: 'livekit', roomName: 'mathify-ses_math_002', status: 'waiting-for-token' },
  },
  {
    id: 'ses_math_003',
    code: 'MATH-1603',
    trainerId: 'usr_trainer_001',
    studentId: 'usr_student_001',
    title: 'Ratios · Lesson 17',
    status: 'scheduled',
    startsAt: '2026-12-03T12:30:00.000Z',
    scheduledAt: '2026-12-03T12:30:00.000Z',
    pages: [],
    planner: [],
    quiz: { status: 'ready', phase: 'draft', questions: [], drafts: [], attempts: [], reveals: [] },
    board: { version: 1, strokes: [] },
    pack: {
      id: 'pack_001',
      label: 'Ratios booster',
      remaining: 8,
      expiresAt: '2026-12-31T23:59:59.000Z',
    },
    mastery: 72,
    rtc: { provider: 'livekit', roomName: 'mathify-ses_math_003', status: 'waiting-for-token' },
  },
];

const attendance = [
  {
    id: 'att_001',
    sessionId: 'ses_math_000',
    trainerId: 'usr_trainer_001',
    studentId: 'usr_student_001',
    status: 'present',
  },
];

/* Payment + recording state. Same shape as the tables in db/schema.sql. */
const recordings = [];
const razorpayOrders = [];
const payments = [];
const packs = [];
const whatsappMessages = [];
const supportEscalations = [];
const leaveRequests = [];
const contactRequests = [];
/* Demo lifecycle notices are service-only parent inbox rows. They carry safe
   display copy only: no password, no contact detail, no other child's data. */
const parentNotifications = [];
/* Cron delivery claims stay in-memory in mock mode; live mode uses the
   service-only reminder_claim records from db/supabase.js. */
const reminderClaims = new Map();
/* Service-only records for subject workspaces, coding challenges and shared
   IDE state. Live mode stores the same JSON in mathify_records. */
const genericRecords = new Map();
const presenceEvents = [];
const presenceSnapshots = [];
/* Engagement gestures stay separate from celebrations. Only code, role,
   session and minute are stored — never a note or personal detail. */
const reactions = [];
/* Strictly service-only parent chat. Messages are safe delivery text only;
   blocked content lives exclusively in founder-visible flags, never here. */
const parentChatMessages = [];
const parentChatFlags = [];
const parentChatReads = [];
/* Immutable early-years planner generations and their version pointers. The
   pointer is the only mutable record; generated JSON is never overwritten. */
const weeklyPlannerCache = [];
const weeklyPlannerArchive = [];
const weeklyPlannerPointers = [];
/* Academic-only curriculum profile. Mirrors public.student_curriculum from
   migrations/0002_student_curriculum.sql; no contact or identity fields. */
const studentCurriculum = [
  {
    studentId: 'usr_student_001',
    curriculum: 'CBSE',
    grade: '7',
    language: 'English',
    schoolChapter: 'Ratios',
    updatedBy: 'usr_trainer_001',
    updatedAt: '2026-11-01T00:00:00.000Z',
  },
];
/* Enrollment batches and locked trainer onboarding records mirror the
   service-only record collections in migration 0006. No private document
   bytes are stored here — only object references and audit metadata. */
const batches = [];
const trainerOnboarding = [
  {
    trainerId: 'usr_trainer_001',
    status: 'submitted',
    fullName: 'Ananya Rao',
    dateOfBirth: '1994-06-12',
    personal: {
      contactNumber: '9876543210',
      alternateContactNumber: '9876543211',
      emailId: 'trainer@mathify.app',
      address: 'Bengaluru',
      fatherName: 'Rao Father',
      motherName: 'Rao Mother',
      spouseName: '',
    },
    bank: {
      accountHolderName: 'Ananya Rao',
      accountNumber: '1234567890',
      ifscCode: 'HDFC0001234',
      bankName: 'HDFC',
      branch: 'Indiranagar',
    },
    aadhaar: {
      number: '123456789012',
      front: {
        id: 'demo_aadhaar_front',
        ref: 'onboarding/demo/aadhaar-front.png',
        fileName: 'aadhaar-front.png',
        mimeType: 'image/png',
      },
      rear: {
        id: 'demo_aadhaar_rear',
        ref: 'onboarding/demo/aadhaar-rear.png',
        fileName: 'aadhaar-rear.png',
        mimeType: 'image/png',
      },
    },
    pan: {
      number: 'ABCDE1234F',
      front: {
        id: 'demo_pan_front',
        ref: 'onboarding/demo/pan-front.png',
        fileName: 'pan-front.png',
        mimeType: 'image/png',
      },
      rear: {
        id: 'demo_pan_rear',
        ref: 'onboarding/demo/pan-rear.png',
        fileName: 'pan-rear.png',
        mimeType: 'image/png',
      },
    },
    signature: {
      image: { id: 'demo_signature', ref: 'onboarding/demo/signature.png', mimeType: 'image/png' },
    },
    bankProof: {
      image: {
        id: 'demo_bank_proof',
        ref: 'onboarding/demo/bank-proof.png',
        mimeType: 'image/png',
      },
    },
    additionalDocuments: [],
    createdAt: '2026-01-12T09:00:00.000Z',
    updatedAt: '2026-01-12T09:00:00.000Z',
  },
  {
    /* Seeded manager KYC mirrors the trainer record. The demo account is already
     founder-granted, so its desk opens without a second onboarding run. */
    trainerId: 'usr_rm_001',
    status: 'submitted',
    fullName: 'Meera Nair',
    dateOfBirth: '1992-08-21',
    personal: {
      contactNumber: '9876543211',
      alternateContactNumber: '',
      emailId: 'rm@mathify.app',
      address: 'Bengaluru',
      fatherName: 'Nair Father',
      motherName: 'Nair Mother',
      spouseName: '',
    },
    bank: {
      accountHolderName: 'Meera Nair',
      accountNumber: '9876543210',
      ifscCode: 'HDFC0004321',
      bankName: 'HDFC',
      branch: 'Koramangala',
    },
    aadhaar: {
      number: '210987654321',
      front: {
        id: 'demo_rm_aadhaar_front',
        ref: 'onboarding/demo/rm-aadhaar-front.png',
        fileName: 'rm-aadhaar-front.png',
        mimeType: 'image/png',
      },
      rear: {
        id: 'demo_rm_aadhaar_rear',
        ref: 'onboarding/demo/rm-aadhaar-rear.png',
        fileName: 'rm-aadhaar-rear.png',
        mimeType: 'image/png',
      },
    },
    pan: {
      number: 'FGHIJ6789K',
      front: {
        id: 'demo_rm_pan_front',
        ref: 'onboarding/demo/rm-pan-front.png',
        fileName: 'rm-pan-front.png',
        mimeType: 'image/png',
      },
      rear: {
        id: 'demo_rm_pan_rear',
        ref: 'onboarding/demo/rm-pan-rear.png',
        fileName: 'rm-pan-rear.png',
        mimeType: 'image/png',
      },
    },
    signature: {
      image: {
        id: 'demo_rm_signature',
        ref: 'onboarding/demo/rm-signature.png',
        mimeType: 'image/png',
      },
    },
    additionalDocuments: [],
    createdAt: '2026-01-14T09:00:00.000Z',
    updatedAt: '2026-01-14T09:00:00.000Z',
  },
];
const trainerOnboardingCorrections = [];
const trainerDocuments = [];
const announcements = [];
const announcementReads = [];
const trainerSlots = [
  {
    id: 'slot_001',
    trainerId: 'usr_trainer_001',
    dayOfWeek: 1,
    startMinuteUtc: 720,
    endMinuteUtc: 960,
    label: 'Monday commitment',
    createdAt: '2026-11-01T00:00:00.000Z',
  },
  {
    id: 'slot_002',
    trainerId: 'usr_trainer_001',
    dayOfWeek: 4,
    startMinuteUtc: 720,
    endMinuteUtc: 960,
    label: 'Thursday commitment',
    createdAt: '2026-11-01T00:00:00.000Z',
  },
];

function cloneRecord(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function recordKey(collection, key) {
  return String(collection || '') + ':' + String(key || '');
}

function getRecord(collection, key) {
  const found = genericRecords.get(recordKey(collection, key));
  return found === undefined ? null : cloneRecord(found);
}

function putRecord(collection, key, value) {
  const stored = cloneRecord(value);
  genericRecords.set(recordKey(collection, key), stored);
  return cloneRecord(stored);
}

/* Strict insert used for one-shot claims such as the Study Buddy daily image
   allowance. In mock mode this is synchronous, but it has the same semantics
   as the live adapter: a second claim for the same key never succeeds. */
function insertRecordOnce(collection, key, value) {
  const composite = recordKey(collection, key);
  if (genericRecords.has(composite)) {
    return { claimed: false, data: cloneRecord(genericRecords.get(composite)) };
  }
  const stored = cloneRecord(value);
  genericRecords.set(composite, stored);
  return { claimed: true, data: cloneRecord(stored) };
}

function deleteRecord(collection, key) {
  return genericRecords.delete(recordKey(collection, key));
}

function listRecords(collection) {
  const prefix = String(collection || '') + ':';
  const rows = [];
  genericRecords.forEach(function (value, key) {
    if (key.indexOf(prefix) === 0) rows.push(cloneRecord(value));
  });
  return rows;
}

/* ---------------------------------------------------------- unified canvas
   Planner items and quiz attempts mirror the session-shaped records above;
   whiteboard pages and guide state use the same service-only record collections
   as the live adapter, so both modes return identical row shapes. */
function canvasCopy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function canvasSession(sessionId) {
  return (
    sessions.find(function (session) {
      return session.id === sessionId;
    }) || null
  );
}

function canvasValue(camel, snake) {
  return camel !== undefined ? camel : snake !== undefined ? snake : null;
}

function plannerRow(item, sessionId, index) {
  const source = item || {};
  const completed =
    source.isCompleted !== undefined
      ? Boolean(source.isCompleted)
      : source.is_completed !== undefined
        ? Boolean(source.is_completed)
        : Boolean(source.done);
  const conceptName = canvasValue(source.conceptName, source.concept_name);
  const narration = canvasValue(source.trainerNarration, source.trainer_narration);
  const action = canvasValue(source.suggestedAction, source.suggested_action);
  return {
    id: source.id || null,
    sessionId: sessionId,
    session_id: sessionId,
    label: source.label || '',
    position: Number.isInteger(source.position) ? source.position : index,
    done: completed,
    isCompleted: completed,
    is_completed: completed,
    conceptName: conceptName,
    concept_name: conceptName,
    trainerNarration: narration,
    trainer_narration: narration,
    suggestedAction: action,
    suggested_action: action,
  };
}

function applyPlannerPatch(item, patch) {
  const next = Object.assign({}, item || {});
  const input = canvasCopy(patch) || {};
  if (input.label !== undefined) next.label = String(input.label);
  if (input.position !== undefined) {
    const parsed = Number(input.position);
    if (Number.isFinite(parsed)) next.position = parsed;
  }
  if (input.conceptName !== undefined || input.concept_name !== undefined) {
    next.conceptName = canvasValue(input.conceptName, input.concept_name);
    next.concept_name = next.conceptName;
  }
  if (input.trainerNarration !== undefined || input.trainer_narration !== undefined) {
    next.trainerNarration = canvasValue(input.trainerNarration, input.trainer_narration);
    next.trainer_narration = next.trainerNarration;
  }
  if (input.suggestedAction !== undefined || input.suggested_action !== undefined) {
    next.suggestedAction = canvasValue(input.suggestedAction, input.suggested_action);
    next.suggested_action = next.suggestedAction;
  }
  const completed =
    input.isCompleted !== undefined
      ? input.isCompleted
      : input.is_completed !== undefined
        ? input.is_completed
        : input.done;
  if (completed !== undefined) {
    next.isCompleted = Boolean(completed);
    next.is_completed = next.isCompleted;
    next.done = next.isCompleted;
  }
  return next;
}

function plannerLocation(id) {
  const key = String(id || '');
  for (let index = 0; index < sessions.length; index += 1) {
    const planner = Array.isArray(sessions[index].planner) ? sessions[index].planner : [];
    const found = planner.findIndex(function (item) {
      return String(item && item.id) === key;
    });
    if (found !== -1) {
      return { session: sessions[index], index: found, item: planner[found] };
    }
  }
  return null;
}

function listPlannerItems(sessionId) {
  const key = String(sessionId || '');
  const session = canvasSession(sessionId);
  const rows = [];
  const seen = new Set();
  if (session && Array.isArray(session.planner)) {
    session.planner.forEach(function (item, index) {
      const row = plannerRow(item, session.id, index);
      if (row.id) seen.add(String(row.id));
      rows.push(row);
    });
  }
  listRecords('planner_items').forEach(function (item) {
    const owner = String(item.sessionId || item.session_id || '');
    if (owner !== key || seen.has(String(item.id))) return;
    rows.push(plannerRow(item, owner, rows.length));
  });
  rows.sort(function (left, right) {
    return left.position - right.position || String(left.id).localeCompare(String(right.id));
  });
  return canvasCopy(rows);
}

function findPlannerItem(id) {
  const located = plannerLocation(id);
  if (located) return plannerRow(located.item, located.session.id, located.index);
  const stored = getRecord('planner_items', String(id || ''));
  return stored ? plannerRow(stored, stored.sessionId || stored.session_id, 0) : null;
}

function updatePlannerItem(id, patch) {
  const key = String(id || '');
  const located = plannerLocation(key);
  if (located) {
    const next = applyPlannerPatch(located.item, patch);
    located.session.planner[located.index] = next;
    return plannerRow(next, located.session.id, located.index);
  }
  const stored = getRecord('planner_items', key);
  if (!stored) return null;
  const next = applyPlannerPatch(stored, patch);
  putRecord('planner_items', key, next);
  return plannerRow(next, next.sessionId || next.session_id, 0);
}

function attemptRow(attempt) {
  const source = attempt || {};
  const created =
    source.createdAt !== undefined
      ? source.createdAt
      : source.created_at !== undefined
        ? source.created_at
        : source.at;
  const conceptId = canvasValue(source.conceptId, source.concept_id);
  const questionId = canvasValue(source.questionId, source.question_id);
  const studentId = canvasValue(source.studentId, source.student_id);
  const optionIndex = canvasValue(source.optionIndex, source.option_index);
  return {
    id: source.id || null,
    questionId: questionId,
    question_id: questionId,
    studentId: studentId,
    student_id: studentId,
    optionIndex: optionIndex,
    option_index: optionIndex,
    correct: Boolean(source.correct),
    conceptId: conceptId,
    concept_id: conceptId,
    createdAt: created || null,
    created_at: created || null,
    at: created || null,
  };
}

function applyAttemptPatch(attempt, patch) {
  const next = Object.assign({}, attempt || {});
  const input = canvasCopy(patch) || {};
  if (input.conceptId !== undefined || input.concept_id !== undefined) {
    next.conceptId = canvasValue(input.conceptId, input.concept_id);
    next.concept_id = next.conceptId;
  }
  if (input.optionIndex !== undefined || input.option_index !== undefined) {
    next.optionIndex = canvasValue(input.optionIndex, input.option_index);
    next.option_index = next.optionIndex;
  }
  if (input.studentId !== undefined || input.student_id !== undefined) {
    next.studentId = canvasValue(input.studentId, input.student_id);
    next.student_id = next.studentId;
  }
  if (input.correct !== undefined) next.correct = Boolean(input.correct);
  const at =
    input.createdAt !== undefined
      ? input.createdAt
      : input.created_at !== undefined
        ? input.created_at
        : input.at;
  if (at !== undefined) {
    next.createdAt = at;
    next.created_at = at;
    next.at = at;
  }
  return next;
}

function attemptLocation(id) {
  const key = String(id || '');
  for (let index = 0; index < sessions.length; index += 1) {
    const quiz = sessions[index].quiz || {};
    const attempts = Array.isArray(quiz.attempts) ? quiz.attempts : [];
    const found = attempts.findIndex(function (item) {
      return String(item && item.id) === key;
    });
    if (found !== -1) return { session: sessions[index], index: found, attempt: attempts[found] };
  }
  return null;
}

function findQuizAttempt(id) {
  const located = attemptLocation(id);
  if (located) return attemptRow(located.attempt);
  const stored = getRecord('quiz_attempts', String(id || ''));
  return stored ? attemptRow(stored) : null;
}

function updateQuizAttempt(id, patch) {
  const key = String(id || '');
  const located = attemptLocation(key);
  if (located) {
    const next = applyAttemptPatch(located.attempt, patch);
    located.session.quiz.attempts[located.index] = next;
    return attemptRow(next);
  }
  const stored = getRecord('quiz_attempts', key);
  if (!stored) return null;
  const next = applyAttemptPatch(stored, patch);
  putRecord('quiz_attempts', key, next);
  return attemptRow(next);
}

function whiteboardPages(sessionId) {
  const stored = getRecord('whiteboard_pages', String(sessionId || ''));
  if (Array.isArray(stored)) return canvasCopy(stored);
  const session = canvasSession(sessionId);
  const pages = session && Array.isArray(session.whiteboardPages) ? session.whiteboardPages : [];
  return canvasCopy(pages);
}

function saveWhiteboardPages(sessionId, pages) {
  const stored = canvasCopy(pages) || [];
  putRecord('whiteboard_pages', String(sessionId || ''), stored);
  const session = canvasSession(sessionId);
  if (session) session.whiteboardPages = canvasCopy(stored);
  return canvasCopy(stored);
}

function getWhiteboardPages(sessionId) {
  return whiteboardPages(sessionId);
}

function appendWhiteboardPage(sessionId, page) {
  const pages = whiteboardPages(sessionId);
  const next = canvasCopy(page) || {};
  if (!next.id) next.id = 'wpage_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  if (!Array.isArray(next.strokes)) next.strokes = [];
  pages.push(next);
  return saveWhiteboardPages(sessionId, pages);
}

function appendWhiteboardStrokes(sessionId, pageId, strokes) {
  const key = String(pageId || '');
  const pages = whiteboardPages(sessionId);
  const found = pages.find(function (page) {
    return String(page && page.id) === key;
  });
  if (!found) return null;
  found.strokes = Array.isArray(found.strokes) ? found.strokes : [];
  const incoming = Array.isArray(strokes) ? strokes : strokes ? [strokes] : [];
  incoming.forEach(function (stroke) {
    found.strokes.push(canvasCopy(stroke));
  });
  const saved = saveWhiteboardPages(sessionId, pages);
  const updated = saved.find(function (page) {
    return String(page && page.id) === key;
  });
  return { pages: saved, page: canvasCopy(updated || found) };
}

function guideConceptId(item) {
  return (item && (item.conceptName || item.label || item.id)) || null;
}

function deriveGuideState(items, override) {
  const ordered = (items || []).slice().sort(function (left, right) {
    return left.position - right.position || String(left.id).localeCompare(String(right.id));
  });
  const indexBar = ordered.map(function (item, index) {
    return {
      id: item.id || null,
      conceptId: guideConceptId(item),
      label: item.conceptName || item.label || '',
      position: Number.isInteger(item.position) ? item.position : index + 1,
      step: index + 1,
      completed: Boolean(item.isCompleted),
      current: false,
    };
  });
  const requested =
    override && override.currentConceptId !== null && override.currentConceptId !== undefined
      ? String(override.currentConceptId)
      : null;
  let currentIndex = ordered.findIndex(function (item) {
    return !item.isCompleted;
  });
  if (currentIndex === -1 && ordered.length) currentIndex = ordered.length - 1;
  if (requested) {
    const found = indexBar.findIndex(function (entry) {
      return (
        String(entry.id) === requested ||
        String(entry.conceptId) === requested ||
        String(entry.label) === requested
      );
    });
    if (found !== -1) currentIndex = found;
  }
  const current = currentIndex >= 0 ? indexBar[currentIndex] : null;
  if (current) current.current = true;
  return {
    currentConceptId: current ? current.conceptId : requested || null,
    indexBar: indexBar,
    currentStep: current ? current.step : 0,
  };
}

function getGuideState(sessionId) {
  const stored = getRecord('guide_state', String(sessionId || '')) || {};
  const session = canvasSession(sessionId);
  const fromSession =
    session && session.guideState ? { currentConceptId: session.guideState.currentConceptId } : {};
  return deriveGuideState(listPlannerItems(sessionId), Object.assign({}, fromSession, stored));
}

function setGuideState(sessionId, conceptId) {
  const key = String(sessionId || '');
  const override = {
    currentConceptId: conceptId === undefined || conceptId === null ? null : String(conceptId),
  };
  putRecord('guide_state', key, override);
  const session = canvasSession(sessionId);
  if (session) session.guideState = canvasCopy(override);
  return deriveGuideState(listPlannerItems(sessionId), override);
}

module.exports = {
  getRecord: getRecord,
  putRecord: putRecord,
  insertRecordOnce: insertRecordOnce,
  deleteRecord: deleteRecord,
  listRecords: listRecords,
  users: users,
  sessions: sessions,
  attendance: attendance,
  recordings: recordings,
  razorpayOrders: razorpayOrders,
  payments: payments,
  packs: packs,
  whatsappMessages: whatsappMessages,
  supportEscalations: supportEscalations,
  leaveRequests: leaveRequests,
  contactRequests: contactRequests,
  parentNotifications: parentNotifications,
  reminderClaims: reminderClaims,
  presenceEvents: presenceEvents,
  presenceSnapshots: presenceSnapshots,
  reactions: reactions,
  parentChatMessages: parentChatMessages,
  parentChatFlags: parentChatFlags,
  parentChatReads: parentChatReads,
  weeklyPlannerCache: weeklyPlannerCache,
  weeklyPlannerArchive: weeklyPlannerArchive,
  weeklyPlannerPointers: weeklyPlannerPointers,
  studentCurriculum: studentCurriculum,
  trainerSlots: trainerSlots,
  batches: batches,
  trainerOnboarding: trainerOnboarding,
  trainerOnboardingCorrections: trainerOnboardingCorrections,
  trainerDocuments: trainerDocuments,
  announcements: announcements,
  announcementReads: announcementReads,
  practiceBatches: [],
  founderPenaltyDecisions: [],
  passwordResets: [],
  demoPassword: demoPassword,
  listPlannerItems: listPlannerItems,
  updatePlannerItem: updatePlannerItem,
  findQuizAttempt: findQuizAttempt,
  updateQuizAttempt: updateQuizAttempt,
  getWhiteboardPages: getWhiteboardPages,
  appendWhiteboardPage: appendWhiteboardPage,
  appendWhiteboardStrokes: appendWhiteboardStrokes,
  getGuideState: getGuideState,
  setGuideState: setGuideState,
};
