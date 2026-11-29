/* Live-session trainer co-pilot: the kid dashboard mirror uses a trainer-owned
   server boundary, omits commercial/personal fields, and records guidance in
   the scrubbed session timeline. No student token is ever handed to the
   trainer desk. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = require('../app');

const password = process.env.DEMO_PASSWORD || 'mathify-demo';
const STUDENT_KEYS = ['avatarColor', 'avatarId', 'hasProfilePicture', 'initials', 'username'];
const FORBIDDEN = [
  'sessionsRemaining',
  'grade',
  'batch',
  'studentId',
  'email',
  'phone',
  'parentPhone',
  'passwordHash',
  'storagePath',
  'profilePicture',
  'recordingUrl',
  'ratePerSession',
  'payout',
  'planner',
  'trainerNotes',
  'answerIndex',
  'answerKey',
  'correct',
  'hint',
  'explanation',
];

let checks = 0;
function ok(value, label) {
  assert.strictEqual(Boolean(value), true, label);
  checks += 1;
}
function equal(actual, expected, label) {
  assert.strictEqual(actual, expected, label);
  checks += 1;
}
function deepEqual(actual, expected, label) {
  assert.deepStrictEqual(actual, expected, label);
  checks += 1;
}

async function run() {
  const server = await new Promise(function (resolve) {
    const instance = app.listen(0, '127.0.0.1', function () {
      resolve(instance);
    });
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  function request(method, route, body, token) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    return fetch(base + route, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (response) {
      return response.text().then(function (text) {
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (error) {
          /* empty */
        }
        return { status: response.status, body: data };
      });
    });
  }

  try {
    const trainer = await request('POST', '/api/auth/login', {
      email: 'trainer@mathify.app',
      password: password,
    });
    equal(trainer.status, 200, 'trainer can sign in');
    const student = await request('POST', '/api/auth/login', {
      email: 'student@mathify.app',
      password: password,
    });
    equal(student.status, 200, 'student can sign in');

    const denied = await request(
      'GET',
      '/api/trainer/sessions/ses_math_001/kid-view',
      undefined,
      student.body.token
    );
    equal(denied.status, 403, 'a child token cannot open the trainer kid view');
    equal(denied.body.error, 'FORBIDDEN', 'child role denial is explicit');

    const notLive = await request(
      'GET',
      '/api/trainer/sessions/ses_math_002/kid-view',
      undefined,
      trainer.body.token
    );
    equal(notLive.status, 409, 'a scheduled session has no kid guidance surface');
    equal(notLive.body.error, 'KID_SESSION_NOT_LIVE', 'live-only denial has a stable code');

    const mirror = await request(
      'GET',
      '/api/trainer/sessions/ses_math_001/kid-view',
      undefined,
      trainer.body.token
    );
    equal(mirror.status, 200, 'trainer can open the live kid dashboard');
    const view = mirror.body.kidView;
    equal(view.sessionId, 'ses_math_001', 'mirror is bound to the verified session');
    equal(view.status, 'live', 'mirror reports the live session state');
    equal(view.screenShareSafe, true, 'mirror is marked screen-share safe');
    deepEqual(view.actions, ['navigate', 'open-recording'], 'only navigation actions are offered');
    deepEqual(
      view.sections.map(function (section) {
        return section.key;
      }),
      ['home', 'recordings', 'mastery', 'reports', 'schedule'],
      'the five kid desk sections are offered'
    );
    deepEqual(
      Object.keys(view.dashboard.student).sort(),
      STUDENT_KEYS,
      'safe student identity has no ids or contact fields'
    );
    FORBIDDEN.forEach(function (key) {
      equal(JSON.stringify(view).indexOf('"' + key + '"'), -1, 'mirror hides ' + key);
    });
    equal(
      view.dashboard.student.username,
      'smarty',
      'the child class name is available for labels'
    );
    if (view.dashboard.nextSession) {
      deepEqual(
        Object.keys(view.dashboard.nextSession).sort(),
        ['status', 'subject', 'title', 'trainer'],
        'next session has no durable session id or planner'
      );
    }
    (view.dashboard.recordings || []).forEach(function (recording) {
      equal(recording.url, undefined, 'recordings never carry a permanent URL');
      equal(recording.id, undefined, 'recordings never carry the session id');
    });

    const badAction = await request(
      'POST',
      '/api/trainer/sessions/ses_math_001/kid-view/actions',
      { action: 'submit-answer' },
      trainer.body.token
    );
    equal(badAction.status, 422, 'answer submission is not a guidance action');
    equal(badAction.body.error, 'KID_ACTION_NOT_ALLOWED', 'unknown action has a stable code');

    const badSection = await request(
      'POST',
      '/api/trainer/sessions/ses_math_001/kid-view/actions',
      { action: 'navigate', section: 'wallet' },
      trainer.body.token
    );
    equal(badSection.status, 422, 'balance navigation is refused');
    equal(badSection.body.error, 'KID_SECTION_NOT_ALLOWED', 'unknown section has a stable code');

    const guided = await request(
      'POST',
      '/api/trainer/sessions/ses_math_001/kid-view/actions',
      { action: 'navigate', section: 'recordings' },
      trainer.body.token
    );
    equal(guided.status, 200, 'a navigation click is accepted');
    equal(
      guided.body.action.route,
      '/student/recordings',
      'the child follows the safe student route'
    );
    ok(guided.body.seq > 0, 'the guidance click is written to the event timeline');

    const events = await request(
      'GET',
      '/api/sessions/ses_math_001/events',
      undefined,
      student.body.token
    );
    equal(events.status, 200, 'the child can read the scrubbed event stream');
    const guidance = events.body.events.filter(function (event) {
      return event.event === 'kid.guided';
    });
    ok(guidance.length > 0, 'guidance reaches the child event stream');
    const payload = guidance[guidance.length - 1].payload;
    deepEqual(
      Object.keys(payload).sort(),
      ['action', 'at', 'label', 'route', 'section'],
      'guidance payload carries only navigation fields'
    );
    equal(payload.section, 'recordings', 'the event targets the clicked section');

    const trainerHtml = fs.readFileSync(
      path.join(__dirname, '..', '..', 'trainer', 'index.html'),
      'utf8'
    );
    const studentHtml = fs.readFileSync(
      path.join(__dirname, '..', '..', 'student', 'index.html'),
      'utf8'
    );
    const renderer = fs.readFileSync(
      path.join(__dirname, '..', '..', 'shared', 'kidDashboard.js'),
      'utf8'
    );
    const follower = fs.readFileSync(
      path.join(__dirname, '..', '..', 'shared', 'kidGuide.js'),
      'utf8'
    );
    const trainerClient = fs.readFileSync(
      path.join(__dirname, '..', '..', 'trainer', 'api.js'),
      'utf8'
    );

    ok(trainerHtml.indexOf('id="kidGuideBtn"') !== -1, 'trainer desk has a kid guide button');
    ok(trainerHtml.indexOf('id="kidMirror"') !== -1, 'trainer desk has the side drawer');
    ok(
      trainerHtml.indexOf('id="kidMirrorMask" checked') !== -1,
      'screen-share masking is on by default'
    );
    ok(trainerHtml.indexOf('<iframe') === -1, 'trainer desk does not frame the student app');
    ok(
      renderer.indexOf('Not shared with trainers') !== -1,
      'the renderer labels balance as never shared'
    );
    ok(
      renderer.indexOf('mathify.student.token') === -1,
      'the renderer never reads student credentials'
    );
    ok(follower.indexOf('kid.guided') !== -1, 'the child follows only the guidance event');
    ok(
      follower.indexOf('mathify.student.token') === -1,
      'the follower does not duplicate student credentials'
    );
    ok(
      studentHtml.indexOf('../shared/kidGuide.js') !== -1,
      'the child desk loads the guidance follower'
    );
    ok(trainerClient.indexOf('/kid-view') !== -1, 'the trainer client uses the scoped endpoint');
    equal(
      trainerClient.indexOf('/student/dashboard'),
      -1,
      'the trainer client never calls the student dashboard API'
    );
  } finally {
    await new Promise(function (resolve) {
      server.close(resolve);
    });
  }

  console.log('kidDashboard: ' + checks + ' assertions passed');
}

run().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
