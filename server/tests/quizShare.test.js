/* Shared quiz concurrency contract. A student can only enter after the trainer
   launches, and leaving the quiz is a server-owned end for both tabs. The tests
   use the mock store and real HTTP, so no live rows or answer keys are touched. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = require('../app');

const SESSION = 'ses_math_001';
let checks = 0;

function ok(value, label) {
  assert.strictEqual(Boolean(value), true, label);
  checks += 1;
}

async function main() {
  const server = await new Promise(function (resolve) {
    const instance = app.listen(0, '127.0.0.1', function () {
      resolve(instance);
    });
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  async function request(method, route, body, token) {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = 'Bearer ' + token;
    const response = await fetch(base + route, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = text;
    }
    return { status: response.status, body: data };
  }

  async function login(email) {
    const result = await request('POST', '/api/auth/login', {
      email: email,
      password: 'mathify-demo',
    });
    ok(result.status === 200, email + ' signs in for the shared quiz test');
    return result.body.token;
  }

  try {
    const trainer = await login('trainer@mathify.app');
    const student = await login('student@mathify.app');
    const eventsBefore = await request(
      'GET',
      '/api/sessions/' + SESSION + '/events?since=0',
      undefined,
      student
    );
    ok(eventsBefore.status === 200, 'the student can read the safe session event stream');
    const since = (eventsBefore.body.events || []).reduce(function (max, event) {
      return Math.max(max, Number(event.seq) || 0);
    }, 0);

    const studentLaunch = await request(
      'POST',
      '/api/trainer/sessions/' + SESSION + '/quiz/launch',
      {},
      student
    );
    ok(studentLaunch.status === 403, 'the student cannot start the shared quiz');

    const launch = await request(
      'POST',
      '/api/trainer/sessions/' + SESSION + '/quiz/launch',
      {},
      trainer
    );
    ok(
      launch.status === 200 && launch.body.session.quiz.status === 'live',
      'the trainer launch makes the quiz live on the server'
    );

    const studentLive = await request(
      'GET',
      '/api/student/sessions/' + SESSION,
      undefined,
      student
    );
    ok(
      studentLive.status === 200 &&
        studentLive.body.session.quiz.status === 'live' &&
        studentLive.body.session.quiz.currentQuestionId,
      'the student sees the same live quiz and current question'
    );

    const selection = await request(
      'POST',
      '/api/student/sessions/' + SESSION + '/quiz/selection',
      {
        questionId: launch.body.session.quiz.currentQuestionId,
        optionIndex: 0,
      },
      student
    );
    ok(selection.status === 200, 'the child can mirror a choice while answering');

    const mirror = await request('GET', '/api/sessions/' + SESSION + '/state', undefined, trainer);
    ok(
      mirror.status === 200 &&
        mirror.body.state.liveQuizSelection &&
        mirror.body.state.liveQuizSelection.optionIndex === 0,
      'the trainer sees the child choice before reveal'
    );

    const relaunch = await request(
      'POST',
      '/api/trainer/sessions/' + SESSION + '/quiz/launch',
      {},
      trainer
    );
    ok(
      relaunch.status === 200 &&
        relaunch.body.session.quiz.status === 'live' &&
        relaunch.body.session.quiz.attempts.length === 0 &&
        relaunch.body.session.quiz.phase === 'answering',
      'a trainer relaunch starts a fresh round on the server'
    );
    const relaunchState = await request(
      'GET',
      '/api/sessions/' + SESSION + '/state',
      undefined,
      trainer
    );
    ok(
      relaunchState.status === 200 && relaunchState.body.state.liveQuizSelection === null,
      'a relaunch clears the previous round’s stale mirrored choice'
    );

    const studentEnd = await request(
      'POST',
      '/api/trainer/sessions/' + SESSION + '/quiz/end',
      {},
      student
    );
    ok(studentEnd.status === 403, 'the student cannot end the shared quiz');

    const ended = await request(
      'POST',
      '/api/trainer/sessions/' + SESSION + '/quiz/end',
      {},
      trainer
    );
    ok(
      ended.status === 200 &&
        ended.body.session.quiz.status === 'ended' &&
        ended.body.session.quiz.phase === 'complete',
      'the trainer exit ends the quiz for the session'
    );

    const studentEnded = await request(
      'GET',
      '/api/student/sessions/' + SESSION,
      undefined,
      student
    );
    ok(
      studentEnded.status === 200 && studentEnded.body.session.quiz.status !== 'live',
      'the student stops seeing a live quiz after the trainer exits'
    );

    const events = await request(
      'GET',
      '/api/sessions/' + SESSION + '/events?since=' + since,
      undefined,
      student
    );
    const names = (events.body.events || []).map(function (event) {
      return event.event;
    });
    ok(
      events.status === 200 && names.indexOf('quiz.launched') !== -1,
      'the student receives the trainer launch event'
    );
    ok(names.indexOf('quiz.ended') !== -1, 'the student receives the trainer exit event');
    ok(
      (events.body.events || []).every(function (event) {
        return !/answer|correct|hint|explanation/i.test(JSON.stringify(event.payload || {}));
      }),
      'the shared quiz events never carry an answer key or hint text'
    );

    const root = path.resolve(__dirname, '..', '..');
    const sessionJs = fs.readFileSync(path.join(root, 'classroom', 'session.js'), 'utf8');
    const classroom = fs.readFileSync(path.join(root, 'classroom', 'index.html'), 'utf8');
    ok(
      classroom.indexOf('id="quizLaunch"') !== -1 &&
        sessionJs.indexOf('function syncQuizLaunchControl()') !== -1 &&
        sessionJs.indexOf('quizLaunch.disabled = !quizState.serverLive') !== -1 &&
        sessionJs.indexOf("quizLaunch.textContent = quizState.serverLive ? 'Join quiz'") !== -1,
      'the student entry is visibly gated on the server-owned quiz state'
    );
    ok(
      /if \(studentView && !quizState\.serverLive && !\(options && options\.remote === true\)\)/.test(
        sessionJs
      ) && sessionJs.indexOf("!params.get('quiz')") === -1,
      'a student cannot bootstrap the quiz from a query string or local click'
    );
    ok(
      sessionJs.indexOf('launchQuiz({ remote: true })') !== -1 &&
        sessionJs.indexOf("event.event === 'quiz.launched'") !== -1,
      'the launch event still opens the quiz for the student'
    );
    ok(
      sessionJs.indexOf('if (granted && !quizState.revealed) setFeedback') !== -1 &&
        sessionJs.indexOf('if (granted && !quizState.answered) setFeedback') === -1,
      'a granted hint reaches a student even after they submit'
    );
    ok(
      sessionJs.indexOf('function endQuizForSession()') !== -1 &&
        sessionJs.indexOf(
          "apiRequest('/trainer/sessions/' + encodeURIComponent(sessionId) + '/quiz/end'"
        ) !== -1 &&
        sessionJs.indexOf("publishQuizEvent('quiz.ended', {})") !== -1,
      'the trainer exit writes the shared end state and local fallback event'
    );
    ok(
      sessionJs.indexOf('function closeRealtimeLink()') !== -1 &&
        sessionJs.indexOf('realtimeLink.close();') === -1 &&
        /function exitQuiz\(\)[\s\S]{0,700}closeRealtimeLink\(\);[\s\S]{0,180}endQuizForSession\(\);/.test(
          sessionJs
        ),
      'exit closes a promise-shaped realtime link before ending the shared quiz'
    );
    ok(
      sessionJs.indexOf('function resetStudentQuizForRelaunch()') !== -1 &&
        /quiz\.launched[\s\S]{0,420}resetStudentQuizForRelaunch\(\);[\s\S]{0,180}syncStudentQuestion\(\);/.test(
          sessionJs
        ),
      'a trainer relaunch clears the student tab’s previous revealed attempt'
    );
    ok(
      sessionJs.indexOf('function resumeTrainerQuiz()') !== -1 &&
        sessionJs.indexOf("quiz.status !== 'live'") !== -1 &&
        sessionJs.indexOf('launchQuiz({ resume: true })') !== -1 &&
        /return resumeTrainerQuiz\(\);[\s\S]{0,180}return restoreQuizMirrorState\(\);/.test(
          sessionJs
        ),
      'a trainer reload re-enters a live quiz from the server-owned state'
    );
    ok(
      sessionJs.indexOf('var sessionEventSeq = 0;') !== -1 &&
        sessionJs.indexOf('since: sessionEventSeq') !== -1 &&
        sessionJs.indexOf('sessionEventPrimed = true') !== -1 &&
        /getSessionEvents\(sessionId, 0\)[\s\S]{0,500}sessionEventPrimed = true/.test(sessionJs),
      'a reload primes the event cursor instead of replaying old quiz events'
    );
    ok(
      sessionJs.indexOf('function resumeStudentQuiz()') !== -1 &&
        /return resumeTrainerQuiz\(\);[\s\S]{0,140}return resumeStudentQuiz\(\);[\s\S]{0,140}return restoreQuizMirrorState\(\)/.test(
          sessionJs
        ),
      'a reloaded student rejoins only a server-live quiz'
    );
    ok(
      sessionJs.indexOf('launchQuiz({ resume: true })') !== -1 &&
        /var resume = Boolean\(options && options\.resume === true\)/.test(sessionJs) &&
        /if \(!resume\) \{[\s\S]{0,320}quizState\.index = 0;/.test(sessionJs) &&
        /if \(!resume\) \{[\s\S]{0,220}syncLaunchWithServer\(\);/.test(sessionJs),
      'resuming the trainer quiz does not reset attempts or relaunch it on the server'
    );
    ok(
      sessionJs.indexOf('function paintReveal(options)') !== -1 &&
        sessionJs.indexOf('paintReveal({ silent: true })') !== -1 &&
        sessionJs.indexOf("' · revealed.'") !== -1,
      'a trainer reload restores the reveal feedback without replaying the reveal'
    );
  } finally {
    await new Promise(function (resolve) {
      server.close(resolve);
    });
  }

  console.log('quizShare: ' + checks + ' assertions passed');
}

main().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
