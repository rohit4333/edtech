/* Self-service class identity. The signed-in account is the only source of the
   user id; no other profile id or contact detail is accepted from the browser.
   Picture bytes are served by this router with no-store and are never part of
   a JSON identity payload. */
const express = require('express');
const db = require('../db');
const auth = require('../middleware/auth');
const identity = require('../services/identityProfileService');

const router = express.Router();

function failure(res, error, fallback) {
  return res.status(error.status || 422).json({
    error: error.code || fallback,
    message: error.message || 'Profile update failed.',
  });
}

async function loadSelf(req) {
  return await db.findUserById(req.user.id);
}

router.use(auth.requireAuth);

router.get('/me', async function (req, res) {
  try {
    const user = await identity.ensure(await loadSelf(req));
    return res.json({ profile: identity.publicView(user) });
  } catch (error) {
    return failure(res, error, 'PROFILE_READ_FAILED');
  }
});

router.patch('/', async function (req, res) {
  try {
    await identity.ensure(await loadSelf(req));
    const profile = await identity.update(req.user.id, req.body || {});
    return res.json({ profile: profile });
  } catch (error) {
    return failure(res, error, 'PROFILE_UPDATE_FAILED');
  }
});

router.post('/setup-ack', async function (req, res) {
  try {
    await identity.ensure(await loadSelf(req));
    return res.json({ profile: await identity.acknowledgeSetup(req.user.id) });
  } catch (error) {
    return failure(res, error, 'PROFILE_SETUP_ACK_FAILED');
  }
});

router.post('/picture', async function (req, res) {
  try {
    await identity.ensure(await loadSelf(req));
    const profile = await identity.uploadPicture(req.user.id, req.body || {});
    return res.status(201).json({ profile: profile });
  } catch (error) {
    return failure(res, error, 'PROFILE_PICTURE_FAILED');
  }
});

router.delete('/picture', async function (req, res) {
  try {
    return res.json({ profile: await identity.clearPicture(req.user.id) });
  } catch (error) {
    return failure(res, error, 'PROFILE_PICTURE_CLEAR_FAILED');
  }
});

router.get('/photo', async function (req, res) {
  try {
    const photo = await identity.readPicture(await loadSelf(req));
    if (!photo) {
      return res
        .status(404)
        .json({ error: 'PROFILE_PHOTO_NOT_FOUND', message: 'No picture is uploaded.' });
    }
    res.set('Cache-Control', 'no-store');
    return res.type(photo.mimeType).send(photo.buffer);
  } catch (error) {
    return failure(res, error, 'PROFILE_PHOTO_FAILED');
  }
});

module.exports = router;
