const crypto = require('crypto');
const config = require('../config');
const password = require('../auth/password');
const identity = require('./identity');

/*
 * Supabase live data adapter.
 *
 * Identity, sessions, quizzes and privacy boundaries keep using the normalized
 * relations from server/db/schema.sql. The remaining app state (attendance,
 * recordings, payments, presence, leave requests and the session event outbox)
 * is stored in the service-only tables added by 0003_live_persistence.sql.
 *
 * Only the server-side secret key is used here. No key value is ever returned
 * to a browser, logged, or included in an API response.
 */

function available() {
  return Boolean(
    config.supabase.url && config.supabase.publishableKey && config.supabase.secretKey
  );
}

function assertConfigured() {
  if (!config.supabase.url || !config.supabase.publishableKey || !config.supabase.secretKey) {
    const error = new Error(
      'Supabase is not configured. Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY in server/.env.'
    );
    error.status = 503;
    error.code = 'SUPABASE_NOT_CONFIGURED';
    throw error;
  }
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || '')
  );
}

function copy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function request(path, options) {
  assertConfigured();
  const settings = options || {};
  const headers = {
    /* Service-role requests use the secret key for both headers. The publishable
       key is only for browser-side Realtime and is never elevated here. */
    apikey: config.supabase.secretKey,
    Authorization: 'Bearer ' + config.supabase.secretKey,
    'Content-Type': 'application/json',
    Prefer: settings.prefer || 'return=representation',
  };
  const method = settings.method || 'GET';
  let response = null;
  /* Read-only calls get one retry for transient network blips. Writes are never
     replayed, so a half-applied mutation cannot be duplicated. */
  for (let attempt = 0; ; attempt += 1) {
    try {
      response = await fetch(config.supabase.url.replace(/\/$/, '') + path, {
        method: method,
        headers: headers,
        body: settings.body ? JSON.stringify(settings.body) : undefined,
      });
      break;
    } catch (error) {
      if (method !== 'GET' || attempt >= 1) throw error;
      await new Promise(function (resolve) {
        setTimeout(resolve, 150);
      });
    }
  }

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch (parseError) {
      payload = { message: text };
    }
  }

  if (!response.ok) {
    const error = new Error(
      (payload && (payload.message || payload.hint || payload.details)) ||
        'Supabase request failed with status ' + response.status
    );
    error.status = 502;
    error.code = 'SUPABASE_REQUEST_FAILED';
    error.details = payload;
    throw error;
  }

  return payload;
}

/* ------------------------------------------------------------------ records */

function encode(value) {
  return encodeURIComponent(String(value || ''));
}

async function getRecord(collection, key) {
  const rows = await request(
    '/rest/v1/mathify_records?collection=eq.' +
      encode(collection) +
      '&key=eq.' +
      encode(key) +
      '&select=data&limit=1'
  );
  return rows && rows[0] && rows[0].data ? copy(rows[0].data) : null;
}

/* Normalized relations use public.users UUIDs. An older live project may have
   UUIDs that were not derived from the readable app ids, so hydrate the mapping
   from the service-only user record before writing any FK-backed row. */
async function resolveNormalizedUserId(appId) {
  const cached = identity.mappedUuid(appId);
  if (cached) return cached;
  const stored = await getRecord('users', String(appId || ''));
  const resolved = (stored && stored.normalizedUserId) || identity.stableUuid(appId);
  identity.setMapping(appId, resolved);
  return resolved;
}

async function putRecord(collection, key, value) {
  const data = copy(value);
  await request('/rest/v1/mathify_records', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: [{ collection: String(collection), key: String(key), data: data }],
  });
  return data;
}

async function listRecords(collection) {
  const rows = await request(
    '/rest/v1/mathify_records?collection=eq.' + encode(collection) + '&select=data&order=key'
  );
  return Array.isArray(rows)
    ? rows.map(function (row) {
        return copy(row.data);
      })
    : [];
}

function isDuplicateRecordError(error) {
  if (!error) return false;
  if (error.status === 409) return true;
  const details = error.details || {};
  return (
    details.code === '23505' || /duplicate key|unique violation/i.test(String(error.message || ''))
  );
}

/* Strict insert: the mathify_records primary key (collection, key) rejects a
   second claim for the same payment ID. PostgREST returns 409/23505, which is
   a duplicate webhook rather than an operational failure. */
async function insertRecordOnce(collection, key, value) {
  const data = copy(value);
  try {
    await request('/rest/v1/mathify_records', {
      method: 'POST',
      prefer: 'return=minimal',
      body: [{ collection: String(collection), key: String(key), data: data }],
    });
    return { claimed: true, data: data };
  } catch (error) {
    if (!isDuplicateRecordError(error)) throw error;
    return { claimed: false, data: await getRecord(collection, key) };
  }
}

async function deleteRecord(collection, key) {
  await request(
    '/rest/v1/mathify_records?collection=eq.' + encode(collection) + '&key=eq.' + encode(key),
    { method: 'DELETE', prefer: 'return=minimal' }
  );
  return true;
}

/* Reminder cron claims live in the service-only records table so a fresh CI
   runner never resends a 24h/1h reminder or daily attention digest. Releasing a
   claim lets a later run retry after a transient delivery failure. */
function claimReminder(key, payload) {
  const safeKey = String(key || '');
  return insertRecordOnce(
    'reminder_claim',
    safeKey,
    Object.assign(
      {
        key: safeKey,
        claimedAt: new Date().toISOString(),
      },
      payload || {}
    )
  );
}

function releaseReminderClaim(key) {
  return deleteRecord('reminder_claim', String(key || ''));
}

/* Enrollment batches and locked trainer onboarding are service-only records.
   The Data API never receives their identity or document fields. */
function listBatches() {
  return listRecords('batch');
}
function findBatch(batchId) {
  return getRecord('batch', batchId);
}
function findBatchByCode(code) {
  return listRecords('batch').then(function (rows) {
    const normalized = String(code || '')
      .trim()
      .toUpperCase();
    return (
      rows.find(function (row) {
        return String(row.code || '').toUpperCase() === normalized;
      }) || null
    );
  });
}
function findBatchForStudent(studentId) {
  return listRecords('batch').then(function (rows) {
    return (
      rows.find(function (row) {
        return row.studentId === studentId;
      }) || null
    );
  });
}
function saveBatch(record) {
  return putRecord('batch', record.id, record);
}
function listTrainerOnboarding() {
  return listRecords('trainer_onboarding');
}
function findTrainerOnboarding(trainerId) {
  return getRecord('trainer_onboarding', trainerId);
}
function saveTrainerOnboarding(record) {
  return putRecord('trainer_onboarding', record.trainerId, record);
}
function saveTrainerOnboardingCorrection(record) {
  return putRecord('trainer_onboarding_correction', record.id, record);
}
function listTrainerOnboardingCorrections(trainerId) {
  return listRecords('trainer_onboarding_correction').then(function (rows) {
    return trainerId
      ? rows.filter(function (row) {
          return row.trainerId === trainerId;
        })
      : rows;
  });
}
function listTrainerDocuments() {
  return listRecords('trainer_kyc_document');
}
function findTrainerDocument(documentId) {
  return getRecord('trainer_kyc_document', documentId);
}
function saveTrainerDocument(record) {
  return putRecord('trainer_kyc_document', record.id, record);
}
function listAnnouncements() {
  return listRecords('announcement');
}
function saveAnnouncement(record) {
  return putRecord('announcement', record.id, record);
}
function findAnnouncementRead(announcementId, userId) {
  return getRecord('announcement_read', announcementId + '|' + userId);
}
function saveAnnouncementRead(record) {
  return putRecord('announcement_read', record.announcementId + '|' + record.userId, record);
}

/* Self-practice batches keep answer keys server-side in the service-only
   records table; the Data API never receives these columns. */
function savePracticeBatch(batch) {
  return putRecord('practice_batches', batch.id, batch);
}

function findPracticeBatch(batchId) {
  return getRecord('practice_batches', batchId);
}

function listPracticeBatches() {
  return listRecords('practice_batches');
}

async function updatePracticeBatch(batchId, patch) {
  const current = await getRecord('practice_batches', batchId);
  if (!current) return null;
  return putRecord('practice_batches', batchId, Object.assign({}, current, copy(patch) || {}));
}

function id(prefix) {
  return prefix + '_' + crypto.randomUUID();
}

function sameId(left, right) {
  return String(left || '') === String(right || '');
}

/* -------------------------------------------------------------------- users */

async function findUserByEmail(email, roleHint) {
  const normalized = String(email || '')
    .trim()
    .toLowerCase();
  const users = await listRecords('users');
  const aliases = users.filter(function (user) {
    const names = Array.isArray(user.loginAliases) ? user.loginAliases : [];
    return names.some(function (alias) {
      return String(alias).toLowerCase() === normalized;
    });
  });
  const exact = users.find(function (user) {
    return String(user.email || '').toLowerCase() === normalized;
  });
  if (exact && (!roleHint || exact.role === roleHint)) return copy(exact);
  if (roleHint) {
    const preferred = aliases.find(function (user) {
      return user.role === roleHint;
    });
    if (preferred) return copy(preferred);
  }
  return exact ? copy(exact) : aliases[0] ? copy(aliases[0]) : null;
}

async function findUserById(userId) {
  const record = await getRecord('users', userId);
  if (record) return record;
  /* Founder-authored requests may carry the normalized public.users UUID
     instead of the readable app id. Both identify the same account. */
  if (!isUuid(userId)) return null;
  const rows = await request('/rest/v1/users?id=eq.' + encode(userId) + '&select=*&limit=1');
  return rows && rows[0] ? copy(rows[0]) : null;
}

function listUsers() {
  return listRecords('users');
}

function insertUser(user) {
  return putRecord('users', String(user.id || ''), user);
}

async function updateUser(userId, updater) {
  const current = await findUserById(userId);
  if (!current) return null;
  const next = updater(copy(current));
  if (!next) return null;
  return putRecord('users', userId, next);
}

/* ----------------------------------------------------------------- sessions */

function listAllSessions() {
  return listRecords('sessions');
}

/* Packs live in the service-only records table; a parent cannot read them
   through the Data API. */
function listPacksForStudent(studentId) {
  return listRecords('packs').then(function (rows) {
    return rows
      .filter(function (pack) {
        return pack && pack.studentId === studentId;
      })
      .sort(function (left, right) {
        return String(right.purchasedAt || '').localeCompare(String(left.purchasedAt || ''));
      });
  });
}

function listSessionsForUser(user) {
  return listAllSessions().then(function (sessions) {
    return sessions.filter(function (session) {
      if (!user) return false;
      if (user.role === 'founder') return true;
      if (user.role === 'trainer') return session.trainerId === user.id;
      if (user.role === 'student') return session.studentId === user.id;
      if (user.role === 'parent' && user.childId) return session.studentId === user.childId;
      return false;
    });
  });
}

function findSession(sessionId) {
  return getRecord('sessions', sessionId);
}

async function updateSession(sessionId, updater) {
  const current = await findSession(sessionId);
  if (!current) return null;
  const next = updater(copy(current));
  if (!next) return null;
  return putRecord('sessions', sessionId, next);
}

/* Keep the normalized insert used by the trainer console and mirror the full
   app-shaped record into the adapter store so db.findSession() sees it too. */
async function insertSession(input) {
  if (!isUuid(input.trainerId) || !isUuid(input.studentId)) {
    const error = new Error('trainer_id and student_id must be real UUIDs from public.users.');
    error.status = 400;
    error.code = 'INVALID_PARTICIPANT_ID';
    throw error;
  }

  const scheduledAt = input.scheduledAt || input.startsAt || null;
  const rows = await request('/rest/v1/sessions', {
    method: 'POST',
    body: [
      {
        code: input.code || crypto.randomUUID(),
        trainer_id: input.trainerId,
        student_id: input.studentId,
        title: input.title || '1-on-1 maths session',
        status: input.status || 'scheduled',
        scheduled_at: scheduledAt,
        started_at: input.startedAt || null,
      },
    ],
  });
  const row = Array.isArray(rows) ? rows[0] : rows;

  await putRecord('sessions', row.id, {
    id: row.id,
    code: row.code,
    trainerId: row.trainer_id,
    studentId: row.student_id,
    title: row.title,
    status: row.status,
    /* The academic course is fixed when the slot is created, so a later change
       to the family's dashboard subject cannot rewrite a booked class. */
    subject: mirroredSubject(input),
    /* LiveKit rooms are server-derived and unique per session so live-created
       sessions can issue tokens and attribute webhooks to exactly one pair. */
    rtc: {
      provider: 'livekit',
      roomName: (input.rtc && input.rtc.roomName) || 'mathify-' + row.id,
    },
    currentPage: 1,
    /* Mirror the booking metadata so the 7-day calendar and classroom access
       window see the same scheduled session in live and mock modes. */
    scheduledAt: scheduledAt || row.scheduled_at || null,
    startedAt: input.startedAt || row.started_at || null,
    endsAt: row.ends_at || null,
    elapsedSeconds: 0,
    durationMinutes: input.durationMinutes || 50,
    classType: input.classType || (input.demoId ? 'demo' : 'regular'),
    demoId: input.demoId || null,
    batchId: input.batchId || null,
    batchCode: input.batchCode || null,
    batchSlotKey: input.batchSlotKey || null,
    planner: [],
    pages: [],
  });

  return Object.assign({}, row, { subject: mirroredSubject(input) });
}

function mirroredSubject(input) {
  return input && (input.subject === 'coding' || input.subject === 'english')
    ? input.subject
    : 'math';
}

/* ---------------------------------------------------------------- attendance */

function listAttendance() {
  return listRecords('attendance');
}

async function listAttendanceForSession(sessionId) {
  const rows = await listAttendance();
  return rows.filter(function (row) {
    return sameId(row.sessionId, sessionId);
  });
}

async function upsertAttendance(sessionId, studentId, status) {
  const session = await findSession(sessionId);
  if (!session) return null;
  const rows = await listAttendance();
  const index = rows.findIndex(function (row) {
    return sameId(row.sessionId, sessionId) && sameId(row.studentId, studentId);
  });
  const record =
    index === -1
      ? { id: id('att'), sessionId: sessionId, trainerId: session.trainerId, studentId: studentId }
      : rows[index];
  record.status = status;
  record.markedAt = new Date().toISOString();
  return putRecord('attendance', record.id, record);
}

/* --------------------------------------------------------------- recordings */

function saveRecording(recording) {
  return putRecord('recordings', recording.id, recording);
}

function findRecording(recordingId) {
  return getRecord('recordings', recordingId);
}

async function findActiveRecording(sessionId) {
  const rows = await listRecords('recordings');
  return (
    rows.find(function (row) {
      return sameId(row.sessionId, sessionId) && row.status === 'recording';
    }) || null
  );
}

function listRecordings() {
  return listRecords('recordings');
}

/* ------------------------------------------------------------ packs/payment */

function saveRazorpayOrder(order) {
  return putRecord('razorpay_orders', order.id, order);
}

function findRazorpayOrder(orderId) {
  return getRecord('razorpay_orders', orderId);
}

async function findRazorpayOrderByReceipt(receipt) {
  const needle = String(receipt || '');
  if (!needle) return null;
  const rows = await listRecords('razorpay_orders');
  return (
    rows.find(function (row) {
      return String(row.receipt || '') === needle;
    }) || null
  );
}

function findPayment(paymentId) {
  return getRecord('payments', paymentId);
}

function claimPayment(payment) {
  const record = copy(payment) || {};
  if (!record.id)
    return Promise.resolve({ claimed: false, payment: null, reason: 'INVALID_PAYMENT' });
  return insertRecordOnce('payments', record.id, record).then(function (result) {
    return { claimed: result.claimed, payment: result.data };
  });
}

function releasePayment(paymentId) {
  if (!paymentId) return Promise.resolve(false);
  return request('/rest/v1/mathify_records?collection=eq.payments&key=eq.' + encode(paymentId), {
    method: 'DELETE',
    prefer: 'return=minimal',
  }).then(function () {
    return true;
  });
}

/* Conditional PATCH is the live compare-and-set: the filter only matches a row
   still marked 'created', so two concurrent credits cannot both win. */
async function creditOrderIfCreated(orderId, paymentId, creditedAt) {
  const current = await getRecord('razorpay_orders', orderId);
  if (!current) return { claimed: false, order: null };
  if (current.status === 'credited' || current.paymentId) {
    return { claimed: false, order: current };
  }
  const next = Object.assign({}, current, {
    status: 'credited',
    paymentId: paymentId,
    creditedAt: creditedAt || new Date().toISOString(),
  });
  const rows = await request(
    '/rest/v1/mathify_records?collection=eq.razorpay_orders&key=eq.' +
      encode(orderId) +
      '&data->>status=eq.created',
    {
      method: 'PATCH',
      prefer: 'return=representation',
      body: { data: next },
    }
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return { claimed: false, order: await getRecord('razorpay_orders', orderId) };
  }
  return { claimed: true, order: next };
}

/* Compensating operation for a failed post-credit step. The PATCH filter only
   matches the order we credited with this payment, so a retry can safely turn
   it back into a claimable 'created' order. */
async function uncreditOrderIfCredited(orderId, paymentId) {
  const current = await getRecord('razorpay_orders', orderId);
  if (!current || current.status !== 'credited') return { released: false, order: current };
  if (paymentId && current.paymentId && String(current.paymentId) !== String(paymentId)) {
    return { released: false, order: current };
  }
  const next = Object.assign({}, current, { status: 'created' });
  delete next.paymentId;
  delete next.creditedAt;
  let path =
    '/rest/v1/mathify_records?collection=eq.razorpay_orders&key=eq.' +
    encode(orderId) +
    '&data->>status=eq.credited';
  if (paymentId) path += '&data->>paymentId=eq.' + encode(paymentId);
  const rows = await request(path, {
    method: 'PATCH',
    prefer: 'return=representation',
    body: { data: next },
  });
  if (!Array.isArray(rows) || rows.length === 0) {
    return { released: false, order: await getRecord('razorpay_orders', orderId) };
  }
  return { released: true, order: next };
}

function recordPayment(payment) {
  if (!payment || !payment.id) return Promise.resolve(null);
  return claimPayment(payment).then(function (result) {
    return result.claimed ? result.payment : findPayment(payment.id);
  });
}

/* A credit commits in two stages: the deterministic pack claim is inserted
   atomically first, then the balance is advanced by compare-and-set. A bounded
   retry absorbs distinct payments racing on the same student. */
const SESSION_CREDIT_RETRIES = 6;

async function compareAndSetSessions(studentId, expected, next) {
  const rows = await request(
    '/rest/v1/mathify_records?collection=eq.users&key=eq.' +
      encode(studentId) +
      '&data->>sessionsRemaining=eq.' +
      encode(expected),
    {
      method: 'PATCH',
      prefer: 'return=representation',
      body: { data: next },
    }
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  return copy(rows[0].data);
}

async function addSessions(studentId, sessions, payment) {
  if (!(await findUserById(studentId))) return null;

  /* Deterministic pack identity, mirrored from mock mode. The strict insert
     is the replay gate: a duplicate payment can never issue a second pack or
     touch the balance again. */
  const paymentId = payment && payment.id ? String(payment.id) : '';
  const packId = paymentId ? 'pack_' + paymentId : id('pack');
  const pack = {
    id: packId,
    studentId: studentId,
    label: 'Monthly pack · ' + sessions + ' sessions',
    totalSessions: sessions,
    remainingSessions: sessions,
    purchasedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 38 * 24 * 60 * 60 * 1000).toISOString(),
    refundable: false,
    paymentRef: paymentId || null,
  };

  const claim = await insertRecordOnce('packs', packId, pack);
  if (!claim.claimed) return findUserById(studentId);

  const releasePackClaim = function () {
    return request('/rest/v1/mathify_records?collection=eq.packs&key=eq.' + encode(packId), {
      method: 'DELETE',
      prefer: 'return=minimal',
    });
  };

  try {
    for (let attempt = 0; attempt < SESSION_CREDIT_RETRIES; attempt += 1) {
      const user = await findUserById(studentId);
      if (!user) break;
      const expected = Number(user.sessionsRemaining || 0);
      const next = Object.assign({}, user, { sessionsRemaining: expected + Number(sessions) });
      const updated = await compareAndSetSessions(studentId, expected, next);
      if (updated) return updated;
    }
  } catch (error) {
    /* An unexpected adapter failure must not leave a claimed pack behind: a
       retry would then see the claim and skip the balance credit entirely. */
    try {
      await releasePackClaim();
    } catch (cleanupError) {
      /* keep the original error */
    }
    throw error;
  }

  /* No compare-and-set ever won. Release the claim so the webhook's
     compensation can roll the order back and a retry can start clean. */
  await releasePackClaim();
  const error = new Error('Session balance changed concurrently; retry the payment.');
  error.code = 'SESSION_CREDIT_CONFLICT';
  throw error;
}

/* ----------------------------------------------------------- messaging/escalations */

function findWhatsappMessage(messageId) {
  return getRecord('whatsapp_messages', messageId);
}

/* Atomic dedupe: the primary key on (collection, key) decides which webhook
   owns a MessageSid, so concurrent identical deliveries cannot both generate
   a reply or open a second escalation. */
function claimWhatsappMessage(message) {
  const record = copy(message) || {};
  if (!record.id)
    return Promise.resolve({ claimed: false, message: null, reason: 'INVALID_MESSAGE' });
  return insertRecordOnce('whatsapp_messages', record.id, record).then(function (result) {
    return { claimed: result.claimed, message: result.data };
  });
}

async function recordWhatsappMessage(message) {
  const existing = await findWhatsappMessage(message.id);
  if (existing) return existing;
  return putRecord('whatsapp_messages', message.id, message);
}

function recordSupportEscalation(escalation) {
  return putRecord('support_escalations', escalation.id, escalation);
}

async function updateSupportEscalation(escalationId, patch) {
  const current = await getRecord('support_escalations', escalationId);
  if (!current) return null;
  return putRecord(
    'support_escalations',
    escalationId,
    Object.assign({}, current, copy(patch) || {})
  );
}

async function listSupportEscalations(limit) {
  const size = Math.max(1, Math.min(200, Number(limit || 50)));
  const rows = await listRecords('support_escalations');
  return rows.slice(-size).reverse();
}

function findFounderPenalty(id) {
  return getRecord('founder_penalty_decisions', String(id || ''));
}

function saveFounderPenalty(record) {
  return putRecord('founder_penalty_decisions', String(record.id || ''), record);
}

async function listFounderPenalties(trainerId) {
  const rows = await listRecords('founder_penalty_decisions');
  const filtered = trainerId
    ? rows.filter(function (item) {
        return item.trainerId === trainerId;
      })
    : rows;
  return filtered.slice().reverse();
}

function findPasswordReset(tokenHash) {
  return getRecord('password_resets', String(tokenHash || ''));
}

function findPasswordResetByOtpHash(otpHash) {
  return listRecords('password_resets').then(function (rows) {
    const found = rows.find(function (row) {
      return row.otpHash === otpHash;
    });
    return found ? copy(found) : null;
  });
}

function savePasswordReset(record) {
  return putRecord('password_resets', String(record.tokenHash || ''), record);
}

/* -------------------------------------------------------------------- leaves */

function listLeaveRequests() {
  return listRecords('leave_requests');
}

async function listLeaveRequestsForUser(user) {
  const rows = await listLeaveRequests();
  if (!user) return [];
  return rows.filter(function (request) {
    if (user.role === 'founder') return true;
    if (user.role === 'trainer') {
      return sameId(request.trainerId, user.id) || sameId(request.requestedBy, user.id);
    }
    if (user.role === 'student') {
      return sameId(request.studentId, user.id) || sameId(request.requestedBy, user.id);
    }
    return false;
  });
}

async function findLeaveRequestForSession(sessionId) {
  const rows = await listLeaveRequests();
  return (
    rows.find(function (request) {
      return sameId(request.sessionId, sessionId) && request.status !== 'cancelled';
    }) || null
  );
}

function insertLeaveRequest(record) {
  const stored = Object.assign(
    {
      id: id('leave'),
      status: 'approved',
      createdAt: new Date().toISOString(),
    },
    copy(record) || {}
  );
  return putRecord('leave_requests', stored.id, stored);
}

/* ------------------------------------------------------------------ presence */

async function listPresenceEvents(sessionId) {
  const rows = await listRecords('presence_events');
  return sessionId
    ? rows.filter(function (event) {
        return sameId(event.sessionId, sessionId);
      })
    : rows;
}

function insertPresenceEvent(record) {
  const stored = Object.assign(
    {
      id: id('presence'),
      at: new Date().toISOString(),
    },
    copy(record) || {}
  );
  return putRecord('presence_events', stored.id, stored);
}

function findPresenceSnapshot(sessionId) {
  return getRecord('presence_snapshots', sessionId);
}

function listPresenceSnapshots() {
  return listRecords('presence_snapshots');
}

function savePresenceSnapshot(snapshot) {
  const record = copy(snapshot);
  return putRecord('presence_snapshots', record.sessionId, record);
}

/* ----------------------------------------------------------------- reactions */

async function listReactions(sessionId) {
  const rows = await listRecords('reactions');
  return sessionId
    ? rows.filter(function (row) {
        return sameId(row.sessionId, sessionId);
      })
    : rows;
}

function insertReaction(record) {
  const stored = Object.assign(
    {
      id: id('rx'),
      createdAt: new Date().toISOString(),
    },
    copy(record) || {}
  );
  return putRecord('reactions', stored.id, stored);
}

/* -------------------------------------------------------------------- slots */

async function listTrainerSlots(trainerId) {
  const rows = await listRecords('trainer_slots');
  return trainerId
    ? rows.filter(function (slot) {
        return sameId(slot.trainerId, trainerId);
      })
    : rows;
}

function insertTrainerSlot(record) {
  const stored = Object.assign(
    {
      id: id('slot'),
      createdAt: new Date().toISOString(),
    },
    copy(record) || {}
  );
  return putRecord('trainer_slots', stored.id, stored);
}

async function deleteTrainerSlot(trainerId, slotId) {
  const slot = await getRecord('trainer_slots', slotId);
  if (!slot || !sameId(slot.trainerId, trainerId)) return false;
  await request('/rest/v1/mathify_records?collection=eq.trainer_slots&key=eq.' + encode(slotId), {
    method: 'DELETE',
    prefer: 'return=minimal',
  });
  return true;
}

function recordContactRequest(requestRecord) {
  const stored = Object.assign({ id: id('contact') }, copy(requestRecord) || {});
  return putRecord('contact_requests', stored.id, stored);
}

/* Demo requests and parent inbox rows stay in the same service-only store.
   Browser Data API roles have no grant on mathify_records. */
function findContactRequest(requestId) {
  return getRecord('contact_requests', String(requestId || ''));
}

function findContactRequestForStudent(studentId) {
  return listRecords('contact_requests').then(function (rows) {
    return (
      rows.find(function (row) {
        return row.studentId === studentId;
      }) || null
    );
  });
}

function listContactRequests(limit) {
  const size = Math.max(1, Math.min(200, Number(limit || 50)));
  return listRecords('contact_requests').then(function (rows) {
    rows.sort(function (left, right) {
      return String(right.receivedAt || '').localeCompare(String(left.receivedAt || ''));
    });
    return rows.slice(0, size);
  });
}

function updateContactRequest(requestId, patch) {
  return findContactRequest(requestId).then(function (current) {
    if (!current) return null;
    return putRecord('contact_requests', requestId, Object.assign({}, current, copy(patch) || {}));
  });
}

function insertParentNotification(record) {
  const stored = Object.assign(
    {
      id: id('pn'),
      createdAt: new Date().toISOString(),
      readAt: null,
    },
    copy(record) || {}
  );
  return putRecord('parent_notifications', stored.id, stored);
}

function findParentNotification(notificationId) {
  return getRecord('parent_notifications', String(notificationId || ''));
}

function listParentNotifications(childId) {
  return listRecords('parent_notifications').then(function (rows) {
    const filtered = rows.filter(function (row) {
      return row.childId === childId;
    });
    filtered.sort(function (left, right) {
      return String(right.createdAt || '').localeCompare(String(left.createdAt || ''));
    });
    return filtered;
  });
}

function updateParentNotification(notificationId, patch) {
  return findParentNotification(notificationId).then(function (current) {
    if (!current) return null;
    return putRecord(
      'parent_notifications',
      notificationId,
      Object.assign({}, current, copy(patch) || {})
    );
  });
}

/* ------------------------------------------------------------ event outbox */

function channelName(sessionId) {
  return 'mathify:session:' + sessionId;
}

function fromRow(row) {
  return {
    seq: Number(row.seq),
    at: row.created_at,
    channel: channelName(row.session_id),
    event: row.event,
    payload: row.payload || {},
  };
}

async function appendSessionEvent(sessionId, event, payload) {
  const rows = await request('/rest/v1/mathify_session_events', {
    method: 'POST',
    body: [
      {
        session_id: String(sessionId),
        event: String(event),
        payload: copy(payload) || {},
        created_at: new Date().toISOString(),
      },
    ],
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  return row ? fromRow(row) : null;
}

async function recentSessionEvents(limit) {
  const size = Math.max(1, Math.min(200, Number(limit || 20)));
  const rows = await request(
    '/rest/v1/mathify_session_events?select=seq,session_id,event,payload,created_at' +
      '&order=seq.desc&limit=' +
      size
  );
  return (Array.isArray(rows) ? rows : []).reverse().map(fromRow);
}

async function listSessionEvents(sessionId, since, limit) {
  const cursor = Number(since) || 0;
  const size = Math.max(1, Math.min(200, Number(limit) || 50));
  const rows = await request(
    '/rest/v1/mathify_session_events?select=seq,session_id,event,payload,created_at' +
      '&session_id=eq.' +
      encode(sessionId) +
      '&seq=gt.' +
      cursor +
      '&order=seq.desc&limit=' +
      size
  );
  return (Array.isArray(rows) ? rows : []).reverse().map(fromRow);
}

/* ------------------------------------------------------- parent chat records
   Uses the same service-only mathify_records JSONB store as practice batches
   and support escalations. No new table or SQL migration is required, and no
   browser role is granted read access to these collections. */
function parentChatReadKey(threadId, recipientId) {
  return String(threadId || '') + '::' + String(recipientId || '');
}

async function listParentChatMessages(studentId, limit) {
  const size = Math.max(1, Math.min(100, Number(limit) || 100));
  const threadId = String(studentId || '');
  const rows = await listRecords('parent_chat_message');
  return rows
    .filter(function (row) {
      return String(row.threadId || '') === threadId || String(row.studentId || '') === threadId;
    })
    .sort(function (left, right) {
      const byTime = String(left.createdAt || '').localeCompare(String(right.createdAt || ''));
      return byTime || String(left.id || '').localeCompare(String(right.id || ''));
    })
    .slice(-size);
}

function insertParentChatMessage(record) {
  const stored = Object.assign(
    {
      id: id('pch'),
      createdAt: new Date().toISOString(),
    },
    copy(record) || {}
  );
  return putRecord('parent_chat_message', stored.id, stored);
}

async function listParentChatFlags(limit) {
  const size = Math.max(1, Math.min(200, Number(limit) || 50));
  const rows = await listRecords('parent_chat_flag');
  return rows
    .sort(function (left, right) {
      return String(right.createdAt || '').localeCompare(String(left.createdAt || ''));
    })
    .slice(0, size);
}

function insertParentChatFlag(record) {
  const stored = Object.assign(
    {
      id: id('pchflag'),
      createdAt: new Date().toISOString(),
    },
    copy(record) || {}
  );
  return putRecord('parent_chat_flag', stored.id, stored);
}

function findParentChatRead(threadId, recipientId) {
  return getRecord('parent_chat_read', parentChatReadKey(threadId, recipientId));
}

function saveParentChatRead(record) {
  const stored = copy(record) || {};
  return putRecord(
    'parent_chat_read',
    parentChatReadKey(stored.threadId, stored.recipientId),
    stored
  );
}

/* ------------------------------------------------- early-years planner cache
   Collection keys are the full Mathify cache keys, so a second generation can
   never overwrite the first. Regeneration writes a new version and archives
   the prior immutable record under its own unique key. */
function findWeeklyPlannerCache(cacheKey) {
  return getRecord('weekly_planner_cache', String(cacheKey || ''));
}

function insertWeeklyPlannerCache(record) {
  const stored = copy(record);
  return insertRecordOnce('weekly_planner_cache', stored.cacheKey, stored).then(function (result) {
    return { claimed: result.claimed, record: result.data };
  });
}

function archiveWeeklyPlannerCache(record) {
  const stored = copy(record);
  const archiveKey =
    stored.cacheKey + ':archived:' + String(stored.archivedAt || new Date().toISOString());
  stored.archiveKey = archiveKey;
  return insertRecordOnce('weekly_planner_archive', archiveKey, stored).then(function (result) {
    return { claimed: result.claimed, record: result.data };
  });
}

function listWeeklyPlannerArchive() {
  return listRecords('weekly_planner_archive');
}

function findWeeklyPlannerPointer(pointerKey) {
  return getRecord('weekly_planner_pointer', String(pointerKey || ''));
}

function saveWeeklyPlannerPointer(record) {
  const stored = copy(record);
  return putRecord('weekly_planner_pointer', stored.pointerKey, stored);
}

/* -------------------------------------------------------- unified canvas
   Planner items and quiz attempts use the normalized relations; the JSON
   whiteboard pages and guide pointer use the service-only mathify_records
   collection, matching the rest of the app-shaped session state. All calls go
   through the service-role REST helper above, never a browser-scoped key. */
function canvasValue(camel, snake) {
  return camel !== undefined ? camel : snake !== undefined ? snake : null;
}

function fromPlannerRow(row) {
  const source = row || {};
  const completed =
    source.is_completed !== undefined ? Boolean(source.is_completed) : Boolean(source.done);
  const conceptName = canvasValue(source.concept_name, source.conceptName);
  const narration = canvasValue(source.trainer_narration, source.trainerNarration);
  const action = canvasValue(source.suggested_action, source.suggestedAction);
  return {
    id: source.id || null,
    sessionId: source.session_id || null,
    session_id: source.session_id || null,
    label: source.label || '',
    position: Number.isInteger(source.position) ? source.position : 0,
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

function plannerPatch(input) {
  const source = copy(input) || {};
  const patch = {};
  if (source.label !== undefined) patch.label = String(source.label);
  if (source.position !== undefined) {
    const parsed = Number(source.position);
    if (Number.isFinite(parsed)) patch.position = parsed;
  }
  if (source.conceptName !== undefined || source.concept_name !== undefined) {
    patch.concept_name = canvasValue(source.conceptName, source.concept_name);
  }
  if (source.trainerNarration !== undefined || source.trainer_narration !== undefined) {
    patch.trainer_narration = canvasValue(source.trainerNarration, source.trainer_narration);
  }
  if (source.suggestedAction !== undefined || source.suggested_action !== undefined) {
    patch.suggested_action = canvasValue(source.suggestedAction, source.suggested_action);
  }
  const completed =
    source.isCompleted !== undefined
      ? source.isCompleted
      : source.is_completed !== undefined
        ? source.is_completed
        : source.done;
  if (completed !== undefined) patch.is_completed = Boolean(completed);
  return patch;
}

/* App sessions use readable ids while normalized relations use UUIDs. Resolve
   once per process from the normalized row (or the mirrored service record),
   then reuse the mapping for every canvas call. */
async function resolveNormalizedSessionId(sessionId) {
  const key = String(sessionId || '');
  if (!key) return '';
  if (isUuid(key)) return key;
  const mapped = identity.mappedUuid(key);
  if (mapped) return mapped;
  const derived = identity.stableUuid(key);
  const byId = await request('/rest/v1/sessions?id=eq.' + encode(derived) + '&select=id&limit=1');
  if (Array.isArray(byId) && byId.length && byId[0].id) {
    identity.setMapping(key, byId[0].id);
    return byId[0].id;
  }
  const stored = await getRecord('sessions', key);
  if (stored && isUuid(stored.normalizedSessionId)) {
    identity.setMapping(key, stored.normalizedSessionId);
    return stored.normalizedSessionId;
  }
  if (stored && stored.code) {
    const byCode = await request(
      '/rest/v1/sessions?code=eq.' + encode(stored.code) + '&select=id&limit=1'
    );
    if (Array.isArray(byCode) && byCode.length && byCode[0].id) {
      identity.setMapping(key, byCode[0].id);
      return byCode[0].id;
    }
  }
  identity.setMapping(key, derived);
  return derived;
}

function sessionPlannerRow(session, item, index) {
  const source = item || {};
  return fromPlannerRow({
    id: source.id,
    session_id: session.normalizedSessionId || identity.stableUuid(session.id),
    label: source.label,
    position: source.position !== undefined ? source.position : index,
    done: source.done,
    is_completed: source.isCompleted !== undefined ? source.isCompleted : source.is_completed,
    concept_name: source.conceptName !== undefined ? source.conceptName : source.concept_name,
    trainer_narration:
      source.trainerNarration !== undefined ? source.trainerNarration : source.trainer_narration,
    suggested_action:
      source.suggestedAction !== undefined ? source.suggestedAction : source.suggested_action,
  });
}

async function findPlannerRowRaw(id) {
  const key = String(id || '');
  if (!key) return null;
  const candidate = isUuid(key) ? key : identity.stableUuid(key);
  const rows = await request(
    '/rest/v1/planner_items?id=eq.' + encode(candidate) + '&select=*&limit=1'
  );
  if (Array.isArray(rows) && rows.length) return rows[0];
  const sessions = await listRecords('sessions');
  for (const session of sessions) {
    const planner = Array.isArray(session.planner) ? session.planner : [];
    const item = planner.find(function (row) {
      return String(row && row.id) === key;
    });
    if (item) return sessionPlannerRow(session, item, planner.indexOf(item));
  }
  const stored = await getRecord('planner_items', key);
  return stored || null;
}

async function findPlannerItem(id) {
  const raw = await findPlannerRowRaw(id);
  return raw ? fromPlannerRow(raw) : null;
}

async function listPlannerItems(sessionId) {
  const normalizedSessionId = await resolveNormalizedSessionId(sessionId);
  const rows = await request(
    '/rest/v1/planner_items?session_id=eq.' +
      encode(normalizedSessionId) +
      '&select=*&order=position.asc,id.asc'
  );
  const list = Array.isArray(rows) ? rows : [];
  if (list.length) return list.map(fromPlannerRow);
  /* Seeded/demo sessions still keep their planner on the service record until
     it is normalized. Return the same row shape so routes need no branching. */
  const stored = await getRecord('sessions', String(sessionId || ''));
  const planner = stored && Array.isArray(stored.planner) ? stored.planner : [];
  return planner.map(function (item, index) {
    return sessionPlannerRow(stored || { id: sessionId }, item, index);
  });
}

async function updatePlannerItem(id, patch) {
  const key = String(id || '');
  const safe = plannerPatch(patch);
  if (!Object.keys(safe).length) return findPlannerItem(key);
  const candidate = isUuid(key) ? key : identity.stableUuid(key);
  const rows = await request('/rest/v1/planner_items?id=eq.' + encode(candidate) + '&select=*', {
    method: 'PATCH',
    body: safe,
  });
  if (Array.isArray(rows) && rows.length) return fromPlannerRow(rows[0]);

  const sessions = await listRecords('sessions');
  for (const session of sessions) {
    const planner = Array.isArray(session.planner) ? session.planner : [];
    const index = planner.findIndex(function (row) {
      return String(row && row.id) === key;
    });
    if (index === -1) continue;
    const current = planner[index] || {};
    const next = Object.assign({}, current, {
      label: safe.label !== undefined ? safe.label : current.label,
      position: safe.position !== undefined ? safe.position : current.position,
      conceptName: safe.concept_name !== undefined ? safe.concept_name : current.conceptName,
      trainerNarration:
        safe.trainer_narration !== undefined ? safe.trainer_narration : current.trainerNarration,
      suggestedAction:
        safe.suggested_action !== undefined ? safe.suggested_action : current.suggestedAction,
      done: safe.is_completed !== undefined ? safe.is_completed : current.done,
      isCompleted: safe.is_completed !== undefined ? safe.is_completed : current.isCompleted,
    });
    planner[index] = next;
    session.planner = planner;
    await putRecord('sessions', session.id, session);
    return sessionPlannerRow(session, next, index);
  }

  const stored = await getRecord('planner_items', key);
  if (!stored) return null;
  const updated = Object.assign({}, stored, safe);
  await putRecord('planner_items', key, updated);
  return fromPlannerRow(updated);
}

function fromAttemptRow(row) {
  const source = row || {};
  const created = canvasValue(source.created_at, source.createdAt) || source.at || null;
  const conceptId = canvasValue(source.concept_id, source.conceptId);
  const questionId = canvasValue(source.question_id, source.questionId);
  const studentId = canvasValue(source.student_id, source.studentId);
  const optionIndex = canvasValue(source.option_index, source.optionIndex);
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
    createdAt: created,
    created_at: created,
    at: created,
  };
}

function attemptPatch(input) {
  const source = copy(input) || {};
  const patch = {};
  if (source.conceptId !== undefined || source.concept_id !== undefined) {
    patch.concept_id = canvasValue(source.conceptId, source.concept_id);
  }
  if (source.optionIndex !== undefined || source.option_index !== undefined) {
    patch.option_index = canvasValue(source.optionIndex, source.option_index);
  }
  if (source.studentId !== undefined || source.student_id !== undefined) {
    patch.student_id = canvasValue(source.studentId, source.student_id);
  }
  if (source.correct !== undefined) patch.correct = Boolean(source.correct);
  const at =
    source.createdAt !== undefined
      ? source.createdAt
      : source.created_at !== undefined
        ? source.created_at
        : source.at;
  if (at !== undefined) patch.created_at = at;
  return patch;
}

async function findAttemptRowRaw(id) {
  const key = String(id || '');
  if (!key) return null;
  const candidate = isUuid(key) ? key : identity.stableUuid(key);
  const rows = await request(
    '/rest/v1/quiz_attempts?id=eq.' + encode(candidate) + '&select=*&limit=1'
  );
  if (Array.isArray(rows) && rows.length) return rows[0];
  const sessions = await listRecords('sessions');
  for (const session of sessions) {
    const attempts =
      session.quiz && Array.isArray(session.quiz.attempts) ? session.quiz.attempts : [];
    const attempt = attempts.find(function (row) {
      return String(row && row.id) === key;
    });
    if (!attempt) continue;
    const source = attempt || {};
    return {
      id: source.id,
      question_id: canvasValue(source.questionId, source.question_id),
      student_id: canvasValue(source.studentId, source.student_id),
      option_index: canvasValue(source.optionIndex, source.option_index),
      correct: source.correct,
      concept_id: canvasValue(source.conceptId, source.concept_id),
      created_at: source.createdAt || source.created_at || source.at || null,
    };
  }
  const stored = await getRecord('quiz_attempts', key);
  return stored || null;
}

async function findQuizAttempt(id) {
  const raw = await findAttemptRowRaw(id);
  return raw ? fromAttemptRow(raw) : null;
}

async function updateQuizAttempt(id, patch) {
  const key = String(id || '');
  const safe = attemptPatch(patch);
  if (!Object.keys(safe).length) return findQuizAttempt(key);
  const candidate = isUuid(key) ? key : identity.stableUuid(key);
  const rows = await request('/rest/v1/quiz_attempts?id=eq.' + encode(candidate) + '&select=*', {
    method: 'PATCH',
    body: safe,
  });
  if (Array.isArray(rows) && rows.length) return fromAttemptRow(rows[0]);

  const sessions = await listRecords('sessions');
  for (const session of sessions) {
    const attempts =
      session.quiz && Array.isArray(session.quiz.attempts) ? session.quiz.attempts : [];
    const index = attempts.findIndex(function (row) {
      return String(row && row.id) === key;
    });
    if (index === -1) continue;
    const current = attempts[index] || {};
    const next = Object.assign({}, current, {
      conceptId: safe.concept_id !== undefined ? safe.concept_id : current.conceptId,
      concept_id: safe.concept_id !== undefined ? safe.concept_id : current.concept_id,
      optionIndex: safe.option_index !== undefined ? safe.option_index : current.optionIndex,
      option_index: safe.option_index !== undefined ? safe.option_index : current.option_index,
      correct: safe.correct !== undefined ? safe.correct : current.correct,
      createdAt: safe.created_at !== undefined ? safe.created_at : current.createdAt,
      created_at: safe.created_at !== undefined ? safe.created_at : current.created_at,
      at: safe.created_at !== undefined ? safe.created_at : current.at,
    });
    attempts[index] = next;
    session.quiz.attempts = attempts;
    await putRecord('sessions', session.id, session);
    return fromAttemptRow({
      id: next.id,
      question_id: canvasValue(next.questionId, next.question_id),
      student_id: canvasValue(next.studentId, next.student_id),
      option_index: canvasValue(next.optionIndex, next.option_index),
      correct: next.correct,
      concept_id: canvasValue(next.conceptId, next.concept_id),
      created_at: next.createdAt || next.created_at || next.at || null,
    });
  }

  const stored = await getRecord('quiz_attempts', key);
  if (!stored) return null;
  const updated = Object.assign({}, stored, safe);
  await putRecord('quiz_attempts', key, updated);
  return fromAttemptRow(updated);
}

function canvasPages(value) {
  return Array.isArray(value) ? copy(value) : [];
}

async function getWhiteboardPages(sessionId) {
  const stored = await getRecord('whiteboard_pages', String(sessionId || ''));
  const pages = canvasPages(stored);
  if (pages.length) return pages;
  /* The normalized column is an optional mirror: a project that has not applied
     this migration yet must still return an empty array, not an API error. */
  try {
    const normalizedId = await resolveNormalizedSessionId(sessionId);
    const rows = await request(
      '/rest/v1/sessions?id=eq.' + encode(normalizedId) + '&select=whiteboard_pages&limit=1'
    );
    if (Array.isArray(rows) && rows.length) return canvasPages(rows[0].whiteboard_pages);
  } catch (mirrorError) {
    /* keep the authoritative service record */
  }
  return [];
}

async function saveWhiteboardPages(sessionId, pages) {
  const stored = canvasPages(pages);
  await putRecord('whiteboard_pages', String(sessionId || ''), stored);
  /* Mirror into the normalized column when a real session row exists. The
     service record is the authoritative copy, so an older project that has not
     applied this migration yet cannot break canvas writes. */
  try {
    const normalizedId = await resolveNormalizedSessionId(sessionId);
    await request('/rest/v1/sessions?id=eq.' + encode(normalizedId), {
      method: 'PATCH',
      prefer: 'return=minimal',
      body: { whiteboard_pages: stored },
    });
  } catch (mirrorError) {
    /* keep the authoritative service record */
  }
  return copy(stored);
}

async function appendWhiteboardPage(sessionId, page) {
  const pages = await getWhiteboardPages(sessionId);
  const next = copy(page) || {};
  if (!next.id) next.id = 'wpage_' + crypto.randomUUID();
  if (!Array.isArray(next.strokes)) next.strokes = [];
  pages.push(next);
  return saveWhiteboardPages(sessionId, pages);
}

async function appendWhiteboardStrokes(sessionId, pageId, strokes) {
  const key = String(pageId || '');
  const pages = await getWhiteboardPages(sessionId);
  const found = pages.find(function (page) {
    return String(page && page.id) === key;
  });
  if (!found) return null;
  found.strokes = Array.isArray(found.strokes) ? found.strokes : [];
  const incoming = Array.isArray(strokes) ? strokes : strokes ? [strokes] : [];
  incoming.forEach(function (stroke) {
    found.strokes.push(copy(stroke));
  });
  const saved = await saveWhiteboardPages(sessionId, pages);
  const updated = saved.find(function (page) {
    return String(page && page.id) === key;
  });
  return { pages: saved, page: copy(updated || found) };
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

async function getGuideState(sessionId) {
  const items = await listPlannerItems(sessionId);
  const stored = (await getRecord('guide_state', String(sessionId || ''))) || {};
  const session = await getRecord('sessions', String(sessionId || ''));
  const fromSession =
    session && session.guideState ? { currentConceptId: session.guideState.currentConceptId } : {};
  return deriveGuideState(items, Object.assign({}, fromSession, stored));
}

async function setGuideState(sessionId, conceptId) {
  const key = String(sessionId || '');
  const override = {
    currentConceptId: conceptId === undefined || conceptId === null ? null : String(conceptId),
  };
  await putRecord('guide_state', key, override);
  const items = await listPlannerItems(sessionId);
  return deriveGuideState(items, override);
}

/* --------------------------------------------------------------------- seed */

async function seedDemo() {
  assertConfigured();
  const mock = require('./mock');
  let users = 0;
  for (const user of mock.users) {
    const secured = password.hashPassword(process.env.DEMO_PASSWORD || 'mathify-demo');
    /* Reuse an existing normalized identity when this project already holds one
       for the email. Upsert-by-email never rewrites a primary key, so deriving
       a new UUID here would break FK-backed curriculum rows on live projects. */
    const existing =
      user.role === 'parent'
        ? []
        : await request('/rest/v1/users?email=eq.' + encode(user.email) + '&select=id&limit=1', {
            method: 'GET',
          });
    const normalizedId =
      existing && existing[0] && existing[0].id ? existing[0].id : identity.stableUuid(user.id);
    identity.setMapping(user.id, normalizedId);
    await putRecord(
      'users',
      user.id,
      Object.assign({}, copy(user), secured, { normalizedUserId: normalizedId })
    );
    /* Normalized relations such as student_curriculum use uuid keys. Mirror the
       seed identities there so a fresh live database keeps both stores in step.
       Parent is a desk alias of the student record, not a normalized user. */
    if (user.role !== 'parent') {
      await request('/rest/v1/users?on_conflict=email', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: [
          {
            id: normalizedId,
            name: user.name,
            email: user.email,
            role: user.role,
            password_hash: secured.salt + ':' + secured.hash,
            status: user.status || 'active',
            title: user.title || null,
            grade: user.grade || null,
            created_at: user.createdAt || new Date().toISOString(),
          },
        ],
      });
    }
    users += 1;
  }
  let sessions = 0;
  const seedNow = new Date().toISOString();
  for (const session of mock.sessions) {
    const seeded = copy(session);
    /* A seeded live session must stay live for a full demo window. Without a
       fresh start timestamp the reminder worker would auto-close it before the
       E2E suite reaches its RTC checks. */
    if (seeded.status === 'live') {
      seeded.startedAt = seedNow;
      seeded.startsAt = seedNow;
      await releaseReminderClaim(seeded.id + ':session_warning:demo');
      await releaseReminderClaim(seeded.id + ':session_warning:regular');
      await releaseReminderClaim(seeded.id + ':session_auto_close');
    }
    await putRecord('sessions', session.id, seeded);
    sessions += 1;
  }
  /* Academic profiles live in the normalized curriculum table. Seed the same
     academic-only record the mock store exposes so a fresh live database
     behaves like the reviewed demo. */
  const curriculumRepository = require('./curriculum');
  const curriculumAdapter = curriculumRepository.selectAdapter('supabase');
  let curricula = 0;
  for (const record of mock.studentCurriculum || []) {
    await curriculumAdapter.upsert(
      record.studentId,
      {
        curriculum: record.curriculum,
        grade: record.grade,
        language: record.language,
        schoolChapter: record.schoolChapter,
      },
      record.updatedBy
    );
    curricula += 1;
  }
  /* Staff desks require a submitted KYC record in addition to the founder
     grant already present on the seeded user. Without this, a fresh live
     database boots with every trainer endpoint correctly locked. */
  let onboarding = 0;
  for (const record of mock.trainerOnboarding || []) {
    await putRecord('trainer_onboarding', record.trainerId, copy(record));
    onboarding += 1;
  }
  return {
    users: users,
    sessions: sessions,
    curricula: curricula,
    onboarding: onboarding,
    mode: 'supabase',
  };
}

module.exports = {
  assertConfigured,
  available,
  getRecord,
  putRecord,
  resolveNormalizedUserId,
  insertRecordOnce,
  deleteRecord,
  listRecords,
  isUuid,
  insertSession,
  seedDemo,
  findUserByEmail,
  findUserById,
  listUsers,
  insertUser,
  listSessionsForUser,
  listAllSessions,
  listPacksForStudent,
  findSession,
  updateSession,
  updateUser,
  listAttendance,
  listAttendanceForSession,
  upsertAttendance,
  saveRecording,
  findRecording,
  findActiveRecording,
  listRecordings,
  saveRazorpayOrder,
  findRazorpayOrder,
  findRazorpayOrderByReceipt,
  findPayment,
  claimPayment,
  releasePayment,
  creditOrderIfCreated,
  uncreditOrderIfCredited,
  recordPayment,
  addSessions,
  findWhatsappMessage,
  claimWhatsappMessage,
  recordWhatsappMessage,
  recordSupportEscalation,
  updateSupportEscalation,
  listSupportEscalations,
  findFounderPenalty,
  saveFounderPenalty,
  listFounderPenalties,
  findPasswordReset,
  findPasswordResetByOtpHash,
  savePasswordReset,
  listLeaveRequests,
  listLeaveRequestsForUser,
  findLeaveRequestForSession,
  insertLeaveRequest,
  listPresenceEvents,
  insertPresenceEvent,
  findPresenceSnapshot,
  listPresenceSnapshots,
  savePresenceSnapshot,
  listReactions,
  insertReaction,
  listTrainerSlots,
  insertTrainerSlot,
  deleteTrainerSlot,
  listBatches,
  findBatch,
  findBatchByCode,
  findBatchForStudent,
  saveBatch,
  listTrainerOnboarding,
  findTrainerOnboarding,
  saveTrainerOnboarding,
  saveTrainerOnboardingCorrection,
  listTrainerOnboardingCorrections,
  listTrainerOnboardingCorrectionsForAll: listTrainerOnboardingCorrections,
  listTrainerDocuments,
  findTrainerDocument,
  saveTrainerDocument,
  listAnnouncements,
  saveAnnouncement,
  findAnnouncementRead,
  saveAnnouncementRead,
  savePracticeBatch,
  findPracticeBatch,
  listPracticeBatches,
  updatePracticeBatch,
  recordContactRequest,
  findContactRequest,
  findContactRequestForStudent,
  listContactRequests,
  updateContactRequest,
  insertParentNotification,
  findParentNotification,
  listParentNotifications,
  updateParentNotification,
  appendSessionEvent,
  recentSessionEvents,
  listSessionEvents,
  listParentChatMessages,
  insertParentChatMessage,
  listParentChatFlags,
  insertParentChatFlag,
  findParentChatRead,
  saveParentChatRead,
  claimReminder,
  releaseReminderClaim,
  findWeeklyPlannerCache,
  insertWeeklyPlannerCache,
  archiveWeeklyPlannerCache,
  listWeeklyPlannerArchive,
  findWeeklyPlannerPointer,
  saveWeeklyPlannerPointer,
  listPlannerItems,
  updatePlannerItem,
  findQuizAttempt,
  updateQuizAttempt,
  getWhiteboardPages,
  appendWhiteboardPage,
  appendWhiteboardStrokes,
  getGuideState,
  setGuideState,
};
