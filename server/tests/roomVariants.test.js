/* Automatic weekly room variants.
 *
 * The renderer is deliberately dumb: the server sends four enum values and the
 * client maps them to local tokens. These checks cover the weekly pair, the
 * child's alternating session slot, AI/fallback selection, persistence and the
 * role-neutral classroom state payload.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = require('../app');
const roomVariants = require('../services/roomVariantService');

let checks = 0;
function ok(value, label) {
  assert.strictEqual(Boolean(value), true, label);
  checks += 1;
}
function equal(actual, expected, label) {
  assert.strictEqual(actual, expected, label);
  checks += 1;
}

const ROOT = path.join(__dirname, '..', '..');
const SESSION = 'ses_math_001';

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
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
    return { status: response.status, body: data, text: text };
  }

  async function login(email) {
    const result = await request('POST', '/api/auth/login', {
      email: email,
      password: 'mathify-demo',
    });
    ok(result.status === 200, email + ' signs in for the room variant test');
    return result.body.token;
  }

  try {
    /* ---------------------------------------------------------- week key */
    equal(roomVariants.isoWeekKey('2026-11-30T10:00:00Z'), '2026-W49', 'Monday starts week 49');
    equal(roomVariants.isoWeekKey('2026-12-06T23:00:00Z'), '2026-W49', 'Sunday stays in week 49');
    equal(
      roomVariants.isoWeekKey('2026-12-07T00:00:00Z'),
      '2026-W50',
      'next Monday starts week 50'
    );

    /* ------------------------------------------------------ fallback pair */
    const week49 = roomVariants.fallbackPair('2026-W49');
    const week50 = roomVariants.fallbackPair('2026-W50');
    equal(week49.length, 2, 'a weekly fallback pair always has two designs');
    ok(
      week49[0].palette !== week49[1].palette && week49[0].motif !== week49[1].motif,
      'fallback designs differ in palette and motif'
    );
    ok(
      week49
        .map(function (item) {
          return item.name;
        })
        .join(',') !==
        week50
          .map(function (item) {
            return item.name;
          })
          .join(','),
      'adjacent weeks do not repeat the same fallback pair'
    );

    /* ---------------------------------------------------- session slotting */
    const sessions = [
      { id: 'room_s1', studentId: 'kid', startedAt: '2026-12-01T10:00:00Z' },
      { id: 'room_s2', studentId: 'kid', startedAt: '2026-12-03T10:00:00Z' },
      { id: 'room_s3', studentId: 'kid', startedAt: '2026-12-08T10:00:00Z' },
    ];
    equal(
      roomVariants.resolveSlot(sessions[0], sessions).slot,
      0,
      'first session that week gets A'
    );
    equal(
      roomVariants.resolveSlot(sessions[1], sessions).slot,
      1,
      'second session that week gets B'
    );
    equal(
      roomVariants.resolveSlot(sessions[2], sessions).slot,
      0,
      'a third session wraps back to A'
    );
    equal(
      roomVariants.resolveSlot(
        { id: 'first', studentId: 'kid', startedAt: '2026-12-02T10:00:00Z' },
        []
      ).slot,
      0,
      'a session with no history starts on A'
    );

    /* ---------------------------------------------------------- validation */
    ok(
      roomVariants.normalizeDesign({
        name: '<script>alert(1)</script>',
        palette: 'mist',
        layout: 'rail-left',
        motif: 'rules',
        radius: 'crisp',
      }),
      'a valid enum design normalizes'
    );
    equal(
      roomVariants.normalizeDesign({
        name: 'Bad',
        palette: 'url(https://evil.example)',
        layout: 'rail-left',
        motif: 'rules',
        radius: 'crisp',
      }),
      null,
      'a non-enum palette is rejected'
    );
    const safeName = roomVariants.normalizeDesign({
      name: '<script>alert(1)</script>',
      palette: 'mist',
      layout: 'rail-left',
      motif: 'rules',
      radius: 'crisp',
    }).name;
    ok(
      !/[<>{}()'"]/g.test(safeName) && safeName.length <= 24,
      'AI names are stripped of markup and punctuation'
    );

    /* ------------------------------------------------------ AI gate */
    const originalAiFlag = process.env.ROOM_VARIANT_AI;
    process.env.ROOM_VARIANT_AI = 'off';
    equal(roomVariants.aiMode(), 'off', 'the test runner can force the fallback path');
    process.env.ROOM_VARIANT_AI = 'never';
    equal(roomVariants.aiMode(), 'off', 'an explicit never value disables AI');
    if (originalAiFlag === undefined) delete process.env.ROOM_VARIANT_AI;
    else process.env.ROOM_VARIANT_AI = originalAiFlag;

    /* ------------------------------------------------------ AI generation */
    const aiPair = await roomVariants.generatePair('2031-W10', {
      generate: async function () {
        return JSON.stringify({
          designs: [
            { name: 'Tide', palette: 'mist', layout: 'rail-left', motif: 'arcs', radius: 'crisp' },
            { name: 'Moss', palette: 'sage', layout: 'rail-right', motif: 'dots', radius: 'soft' },
          ],
        });
      },
    });
    equal(aiPair[0].name, 'Tide', 'a valid AI answer is used');
    equal(aiPair[1].palette, 'sage', 'the second AI design is kept');

    const duplicatePair = await roomVariants.generatePair('2031-W11', {
      generate: async function () {
        return JSON.stringify({
          designs: [
            { name: 'Same', palette: 'mist', layout: 'rail-left', motif: 'arcs', radius: 'crisp' },
            { name: 'Same', palette: 'mist', layout: 'rail-left', motif: 'arcs', radius: 'crisp' },
          ],
        });
      },
    });
    equal(duplicatePair.length, 2, 'a duplicate AI pair is completed from the fallback set');
    ok(
      duplicatePair[0].palette !== duplicatePair[1].palette ||
        duplicatePair[0].motif !== duplicatePair[1].motif,
      'the completed pair is not two identical designs'
    );

    const brokenPair = await roomVariants.generatePair('2031-W12', {
      generate: async function () {
        throw new Error('provider offline');
      },
    });
    equal(brokenPair.length, 2, 'a failed AI call still returns two fallback designs');

    /* ------------------------------------------------ per-session persistence */
    const futureSessions = [
      { id: 'future_a', studentId: 'kid', startedAt: '2031-03-03T10:00:00Z' },
      { id: 'future_b', studentId: 'kid', startedAt: '2031-03-04T10:00:00Z' },
    ];
    const first = await roomVariants.forSession(futureSessions[0], {
      sessions: futureSessions,
      forceFallback: true,
    });
    const firstAgain = await roomVariants.forSession(futureSessions[0], {
      loadSessions: function () {
        return futureSessions.concat([
          { id: 'later', studentId: 'kid', startedAt: '2031-03-05T10:00:00Z' },
        ]);
      },
      forceFallback: true,
    });
    equal(first.palette, firstAgain.palette, 'a reload keeps the same session variant');
    equal(first.motif, firstAgain.motif, 'the persisted variant survives a changed session list');

    const second = await roomVariants.forSession(futureSessions[1], {
      sessions: futureSessions,
      forceFallback: true,
    });
    ok(
      first.palette !== second.palette || first.motif !== second.motif,
      "the child's two sessions in the same week get different designs"
    );

    /* ------------------------------------------------------------- route */
    const trainer = await login('trainer@mathify.app');
    const student = await login('student@mathify.app');
    const trainerState = await request(
      'GET',
      '/api/sessions/' + SESSION + '/state',
      undefined,
      trainer
    );
    const studentState = await request(
      'GET',
      '/api/sessions/' + SESSION + '/state',
      undefined,
      student
    );
    equal(trainerState.status, 200, 'trainer reads session state');
    equal(studentState.status, 200, 'student reads session state');

    const trainerVariant = trainerState.body.state.roomVariant;
    const studentVariant = studentState.body.state.roomVariant;
    ok(trainerVariant && studentVariant, 'both roles receive a room variant');
    equal(trainerVariant.id, studentVariant.id, 'both people in a session see the same design');
    ok(
      roomVariants.PALETTES.includes(studentVariant.palette) &&
        roomVariants.LAYOUTS.includes(studentVariant.layout) &&
        roomVariants.MOTIFS.includes(studentVariant.motif) &&
        roomVariants.RADII.includes(studentVariant.radius),
      'the state sends only allow-listed enum values'
    );
    ok(
      !/https?:|url\(|<script|data:/i.test(JSON.stringify(studentVariant)),
      'the room variant cannot carry a URL, markup or data payload'
    );

    const reloadState = await request(
      'GET',
      '/api/sessions/' + SESSION + '/state',
      undefined,
      student
    );
    equal(
      reloadState.body.state.roomVariant.id,
      studentVariant.id,
      'a reload keeps the same variant'
    );

    const studentPayload = JSON.stringify(studentState.body.state);
    ok(
      studentPayload.indexOf('trainerNotes') === -1 &&
        studentPayload.indexOf('"answerKey"') === -1 &&
        studentState.body.state.payoutRequirement === null &&
        studentState.body.state.payGate === undefined,
      'the room variant does not widen the student payload'
    );

    /* ------------------------------------------------------------- assets */
    const classroom = read('classroom/index.html');
    ok(classroom.indexOf('roomVariants.js') !== -1, 'the classroom loads the variant applier');
    ok(classroom.indexOf('roomVariants.css') !== -1, 'the classroom loads the variant stylesheet');

    const client = read('classroom/roomVariants.js');
    ok(
      client.indexOf("var PALETTES = ['paper', 'mist', 'sage', 'sand', 'lilac', 'wheat']") !== -1 &&
        client.indexOf("var LAYOUTS = ['rail-right', 'rail-left']") !== -1 &&
        client.indexOf("var MOTIFS = ['grid', 'dots', 'rules', 'arcs']") !== -1 &&
        client.indexOf("var RADII = ['soft', 'crisp']") !== -1,
      'the client re-validates the same enum allowlist'
    );
    ok(
      client.indexOf('data-room-palette') !== -1 && client.indexOf('mathify:room-variant') !== -1,
      'the client publishes the palette and a variant event'
    );

    const css = read('classroom/roomVariants.css');
    roomVariants.PALETTES.forEach(function (palette) {
      ok(
        css.indexOf("data-room-palette='" + palette + "'") !== -1,
        'the stylesheet defines the ' + palette + ' palette'
      );
    });
    ok(
      css.indexOf("data-room-layout='rail-left'") !== -1 &&
        css.indexOf("data-room-motif='dots'") !== -1 &&
        css.indexOf("data-room-radius='crisp'") !== -1,
      'the stylesheet contains the safe layout, motif and radius hooks'
    );
    ok(
      css.indexOf('@import') === -1 && css.indexOf('url(http') === -1,
      'the variant stylesheet makes no external requests'
    );

    console.log('roomVariants: ' + checks + ' assertions passed');
  } finally {
    if (server)
      await new Promise(function (resolve) {
        server.close(resolve);
      });
    roomVariants.resetForTests();
  }
}

main().catch(function (error) {
  console.error((error && error.stack) || error);
  process.exitCode = 1;
});
