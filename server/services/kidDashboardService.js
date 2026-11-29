/* Live-session kid dashboard mirror for the trainer desk.
 *
 * The trainer never receives a student token and never calls /api/student/*.
 * This service reuses the student-safe serializer, then removes the child's
 * commercial and identifying fields before anything crosses the role boundary.
 * Values can be masked in the browser for screen sharing, but the sensitive
 * fields are removed here so masking is presentation, not the security gate.
 */

const db = require('../db');
const serializers = require('../serializers');
const identityProfile = require('./identityProfileService');

const SECTIONS = [
  { key: 'home', label: 'Home', route: '/student/home', id: 'overview' },
  { key: 'recordings', label: 'Recordings', route: '/student/recordings', id: 'recordings' },
  { key: 'mastery', label: 'Mastery', route: '/student/mastery', id: 'mastery-practice' },
  { key: 'reports', label: 'Reports', route: '/student/reports', id: 'trophies' },
  { key: 'schedule', label: 'Schedule', route: '/student/schedule', id: 'schedule' },
];

function fail(code, message, status) {
  const error = new Error(message);
  error.code = code;
  error.status = status || 422;
  throw error;
}

function sectionByKey(key) {
  return (
    SECTIONS.find(function (section) {
      return section.key === key;
    }) || null
  );
}

/* Identity is limited to the same safe participant shape used by the camera
   deck. No id, grade, batch, pack balance, contact detail or personal note. */
function safeStudentView(student) {
  const view = identityProfile.participantView(student);
  return {
    username: view ? view.username : 'Student',
    initials: view ? view.initials : 'S',
    avatarId: view ? view.avatarId : 'ink',
    avatarColor: view ? view.avatarColor : '#2B2926',
    hasProfilePicture: Boolean(view && view.hasProfilePicture),
  };
}

function safeDashboard(dashboard, student) {
  const source = dashboard || {};
  const next = source.nextSession || null;
  return {
    student: safeStudentView(student),
    streak: source.streak === undefined ? null : source.streak,
    mastery: source.mastery === undefined ? null : source.mastery,
    questionTotals: source.questionTotals || null,
    nextSession: next
      ? {
          title: next.title,
          status: next.status,
          subject: next.subject,
          trainer: next.trainer || null,
        }
      : null,
    recordings: Array.isArray(source.recordings)
      ? source.recordings.map(function (recording) {
          return {
            title: recording.title,
            available: Boolean(recording.available),
            durationSeconds: recording.durationSeconds,
            readyAt: recording.readyAt,
            chapters: Array.isArray(recording.chapters)
              ? recording.chapters.map(function (chapter) {
                  return { label: chapter.label, seconds: chapter.seconds };
                })
              : [],
          };
        })
      : [],
    badges: source.badges || null,
    trophyPoints: source.trophyPoints === undefined ? null : source.trophyPoints,
    masteryPractice: Array.isArray(source.masteryPractice) ? source.masteryPractice : [],
  };
}

async function load(session) {
  if (!session) fail('KID_SESSION_NOT_FOUND', 'This session no longer exists.', 404);
  if (session.status !== 'live') {
    fail('KID_SESSION_NOT_LIVE', 'Kid guidance is only available while the session is live.', 409);
  }

  const student = await db.findUserById(session.studentId);
  if (!student) fail('KID_STUDENT_NOT_FOUND', 'The student could not be loaded.', 404);

  const sessions = await db.listSessionsForUser(student);
  const batches =
    typeof db.listPracticeBatches === 'function' ? await db.listPracticeBatches() : [];
  const dashboard = serializers.toStudentDashboard(student, sessions, batches);

  return {
    sessionId: session.id,
    status: session.status,
    screenShareSafe: true,
    sections: SECTIONS.map(function (section) {
      return { key: section.key, label: section.label, route: section.route, id: section.id };
    }),
    actions: ['navigate', 'open-recording'],
    dashboard: safeDashboard(dashboard, student),
  };
}

/* Only navigation-style guidance crosses this boundary. Answer submission,
   purchases, messages and profile edits stay with the verified child or with
   the trainer's existing session controls. Every accepted action is published
   to the durable session timeline by the route. */
function planAction(input) {
  const body = input || {};
  const action = String(body.action || '');
  const at = new Date().toISOString();

  if (action === 'navigate') {
    const section = sectionByKey(String(body.section || ''));
    if (!section) fail('KID_SECTION_NOT_ALLOWED', 'That kid section is not available.');
    return {
      event: 'kid.guided',
      payload: {
        action: 'navigate',
        section: section.key,
        route: section.route,
        label: section.label,
        at: at,
      },
    };
  }

  if (action === 'open-recording') {
    return {
      event: 'kid.guided',
      payload: {
        action: 'open-recording',
        section: 'recordings',
        route: '/student/recordings',
        label: 'Recordings',
        at: at,
      },
    };
  }

  fail('KID_ACTION_NOT_ALLOWED', 'That guidance action is not available.');
}

module.exports = {
  SECTIONS,
  safeDashboard,
  safeStudentView,
  sectionByKey,
  load,
  planAction,
};
