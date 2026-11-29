/* Server-owned class identity: first-login defaults, free display names,
   built-in avatars, one-time setup acknowledgement and private picture bytes.
   The camera deck only receives the safe participant DTO, never a user id,
   contact detail or public image URL. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = require('../app');
const identity = require('../services/identityProfileService');
const livekit = require('../services/livekitTokenService');

const password = process.env.DEMO_PASSWORD || 'mathify-demo';
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const PNG = Buffer.from(PNG_BASE64, 'base64');
const JPEG_BASE64 = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.alloc(32, 0x11),
]).toString('base64');

const PROFILE_KEYS = [
  'avatarColor',
  'avatarId',
  'avatarLabel',
  'avatars',
  'hasProfilePicture',
  'initials',
  'photoUrl',
  'profileSetupAcknowledgedAt',
  'username',
];
const IDENTITY_KEYS = [
  'avatarColor',
  'avatarId',
  'hasProfilePicture',
  'initials',
  'name',
  'username',
];
const FORBIDDEN_KEYS = [
  'email',
  'phone',
  'parentPhone',
  'passwordHash',
  'storagePath',
  'bytes',
  'ref',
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

function hasOnlySafeKeys(payload, expected, label) {
  deepEqual(Object.keys(payload || {}).sort(), expected, label);
  FORBIDDEN_KEYS.forEach(function (key) {
    equal(payload[key], undefined, label + ' hides ' + key);
  });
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
          /* binary or empty */
        }
        return { status: response.status, body: data };
      });
    });
  }

  function readPhoto(route, token) {
    const headers = {};
    if (token) headers.authorization = 'Bearer ' + token;
    return fetch(base + route, { method: 'GET', headers: headers }).then(function (response) {
      return response.arrayBuffer().then(function (buffer) {
        return {
          status: response.status,
          contentType: response.headers.get('content-type') || '',
          cacheControl: response.headers.get('cache-control') || '',
          bytes: Buffer.from(buffer),
        };
      });
    });
  }

  try {
    const trainerLogin = await request('POST', '/api/auth/login', {
      email: 'trainer@mathify.app',
      password: password,
    });
    equal(trainerLogin.status, 200, 'trainer credential login succeeds');
    const trainerToken = trainerLogin.body.token;
    equal(trainerLogin.body.user.username, 'Leader', 'trainer gets the server default name');
    equal(trainerLogin.body.user.avatarId, 'coral', 'trainer gets the server default avatar');

    const studentLogin = await request('POST', '/api/auth/login', {
      email: 'student@mathify.app',
      password: password,
    });
    equal(studentLogin.status, 200, 'student credential login succeeds');
    const studentToken = studentLogin.body.token;
    equal(studentLogin.body.user.username, 'smarty', 'student gets the server default name');
    equal(studentLogin.body.user.avatarId, 'teal', 'student gets the server default avatar');

    const starter = await request('GET', '/api/profile/me', undefined, trainerToken);
    equal(starter.status, 200, 'signed-in profile is readable');
    hasOnlySafeKeys(starter.body.profile, PROFILE_KEYS, 'profile response is safe');
    equal(starter.body.profile.username, 'Leader', 'first session sees the stored default name');
    equal(
      starter.body.profile.profileSetupAcknowledgedAt,
      null,
      'first session has not acknowledged the one-time popup'
    );
    equal(starter.body.profile.photoUrl, null, 'no picture means no photo route is advertised');
    equal(starter.body.profile.avatars.length, 8, 'eight built-in avatars are offered');
    equal(
      starter.body.profile.avatars.filter(function (item) {
        return /^#[0-9A-F]{6}$/i.test(item.color);
      }).length,
      8,
      'every preset avatar is a fixed colour, not a browser URL'
    );

    const contact = await request(
      'PATCH',
      '/api/profile',
      {
        username: 'coach@mathify.app',
      },
      trainerToken
    );
    equal(contact.status, 422, 'contact-like display names are refused');
    equal(contact.body.error, 'DISPLAY_NAME_CONTACT', 'contact refusal has a stable code');

    const empty = await request('PATCH', '/api/profile', { username: '   ' }, trainerToken);
    equal(empty.status, 422, 'blank display names are refused');
    equal(empty.body.error, 'DISPLAY_NAME_REQUIRED', 'blank refusal has a stable code');

    const badAvatar = await request(
      'PATCH',
      '/api/profile',
      {
        avatarId: 'https://example.invalid/avatar.png',
      },
      trainerToken
    );
    equal(badAvatar.status, 422, 'browser-supplied avatar URLs are refused');
    equal(badAvatar.body.error, 'AVATAR_NOT_ALLOWED', 'avatar refusal has a stable code');

    const renamed = await request(
      'PATCH',
      '/api/profile',
      {
        username: 'Coach Riya',
        avatarId: 'violet',
      },
      trainerToken
    );
    equal(renamed.status, 200, 'server-owned display name and avatar can be changed');
    equal(renamed.body.profile.username, 'Coach Riya', 'display name is saved verbatim');
    equal(
      renamed.body.profile.avatarColor,
      '#7B5EA7',
      'preset avatar colour comes from the server'
    );
    equal(
      renamed.body.profile.initials,
      'CR',
      'initials are derived server-side from the display name'
    );

    const duplicate = await request(
      'PATCH',
      '/api/profile',
      {
        username: 'Coach Riya',
        avatarId: 'teal',
      },
      studentToken
    );
    equal(duplicate.status, 200, 'duplicate display names are allowed');
    equal(duplicate.body.profile.username, 'Coach Riya', 'the second account keeps its own name');

    const acknowledged = await request('POST', '/api/profile/setup-ack', {}, trainerToken);
    equal(acknowledged.status, 200, 'the one-time popup can be acknowledged');
    ok(
      acknowledged.body.profile.profileSetupAcknowledgedAt,
      'acknowledgement is stored on the account'
    );
    const acknowledgedAgain = await request('POST', '/api/profile/setup-ack', {}, trainerToken);
    equal(
      acknowledgedAgain.body.profile.profileSetupAcknowledgedAt,
      acknowledged.body.profile.profileSetupAcknowledgedAt,
      'a later acknowledgement does not create a new popup'
    );

    const uploaded = await request(
      'POST',
      '/api/profile/picture',
      {
        data: 'data:image/png;base64,' + PNG_BASE64,
        mimeType: 'image/png',
        fileName: 'coach.png',
      },
      trainerToken
    );
    equal(uploaded.status, 201, 'a private profile picture can be uploaded');
    equal(uploaded.body.profile.hasProfilePicture, true, 'picture priority is reported to clients');
    equal(
      uploaded.body.profile.photoUrl,
      '/api/profile/photo',
      'clients get only the authorized server route'
    );
    hasOnlySafeKeys(uploaded.body.profile, PROFILE_KEYS, 'upload response stays safe');

    const ownPhoto = await readPhoto('/api/profile/photo', trainerToken);
    equal(ownPhoto.status, 200, 'signed-in user can read their own picture');
    ok(ownPhoto.contentType.indexOf('image/png') !== -1, 'picture keeps its verified MIME type');
    equal(ownPhoto.cacheControl, 'no-store', 'private picture bytes are never cached');
    deepEqual(ownPhoto.bytes, PNG, 'authorized picture read returns the uploaded bytes');

    const anonymousPhoto = await readPhoto('/api/profile/photo');
    equal(anonymousPhoto.status, 401, 'anonymous picture reads are refused');

    const state = await request('GET', '/api/sessions/ses_math_001/state', undefined, studentToken);
    equal(state.status, 200, 'student can read the safe session state');
    const peer = state.body.state.participants.trainer;
    hasOnlySafeKeys(peer, IDENTITY_KEYS, 'cross-role participant is identity-only');
    equal(peer.username, 'Coach Riya', 'camera deck sees the server-owned username');
    equal(peer.avatarId, 'violet', 'camera deck sees the server-owned avatar');
    equal(peer.initials, 'CR', 'camera deck sees server-derived initials');
    equal(peer.hasProfilePicture, true, 'camera deck knows a private picture is available');

    const peerPhoto = await readPhoto(
      '/api/sessions/ses_math_001/participants/trainer/photo',
      studentToken
    );
    equal(peerPhoto.status, 200, 'session participant picture is delivered to the other role');
    equal(peerPhoto.cacheControl, 'no-store', 'participant picture bytes are never cached');
    deepEqual(peerPhoto.bytes, PNG, 'participant picture is served from the verified session');

    const badParticipant = await request(
      'GET',
      '/api/sessions/ses_math_001/participants/other/photo',
      undefined,
      studentToken
    );
    equal(badParticipant.status, 400, 'arbitrary participant keys are refused');
    equal(
      badParticipant.body.error,
      'INVALID_PARTICIPANT',
      'invalid participant has a stable code'
    );

    const mismatch = await request(
      'POST',
      '/api/profile/picture',
      {
        data: 'data:image/png;base64,' + JPEG_BASE64,
        mimeType: 'image/png',
      },
      trainerToken
    );
    equal(mismatch.status, 422, 'file content must match its declared image type');
    equal(mismatch.body.error, 'PROFILE_IMAGE_MISMATCH', 'MIME mismatch has a stable code');

    const cleared = await request('DELETE', '/api/profile/picture', undefined, trainerToken);
    equal(cleared.status, 200, 'a picture can be cleared');
    equal(cleared.body.profile.hasProfilePicture, false, 'cleared picture loses priority');
    const gone = await readPhoto('/api/profile/photo', trainerToken);
    equal(gone.status, 404, 'cleared picture bytes are no longer served');

    const stateAfterClear = await request(
      'GET',
      '/api/sessions/ses_math_001/state',
      undefined,
      studentToken
    );
    equal(
      stateAfterClear.body.state.participants.trainer.hasProfilePicture,
      false,
      'camera deck drops the picture as soon as it is cleared'
    );

    Object.keys(identity.DEFAULT_USERNAME).forEach(function (role) {
      const view = identity.publicView({ role: role, email: 'hidden@mathify.app' });
      equal(view.username, identity.DEFAULT_USERNAME[role], role + ' has a server default name');
      equal(view.email, undefined, role + ' default view hides email');
      ok(
        Boolean(
          identity.AVATARS.find(function (item) {
            return item.id === view.avatarId;
          })
        ),
        role + ' default avatar is a built-in preset'
      );
    });

    equal(
      livekit.displayName({ username: 'Leader', name: 'Ananya Rao' }, 'attacker'),
      'Leader',
      'LiveKit label follows the server-owned username, not a browser value'
    );
    equal(
      livekit.displayName({ name: 'Ananya Rao' }, 'attacker'),
      'Ananya Rao',
      'LiveKit label falls back to the stored account name only'
    );

    const client = fs.readFileSync(
      path.join(__dirname, '..', '..', 'shared', 'profileIdentity.js'),
      'utf8'
    );
    ok(client.indexOf("'/profile/me'") !== -1, 'client loads identity from the server');
    ok(
      client.indexOf("window.MATHIFY_API_BASE || '/api'") !== -1,
      'client uses the shared API base for private profile routes'
    );
    ok(client.indexOf('identityEditBtn') !== -1, 'My Profile gets a dedicated identity editor');
    equal(
      client.indexOf("closest('#profileBtn')"),
      -1,
      'client does not hijack the existing password popover'
    );
    ok(
      client.indexOf("'/profile/picture'") !== -1,
      'client uploads pictures through the private API'
    );
    ok(client.indexOf("'/profile/photo") !== -1, 'client reads pictures through the private API');
  } finally {
    await new Promise(function (resolve) {
      server.close(resolve);
    });
  }

  console.log('profileIdentity: ' + checks + ' assertions passed');
}

run().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
