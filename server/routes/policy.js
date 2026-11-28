const express = require('express');
const auth = require('../middleware/auth');
const founderSettings = require('../services/founderSettingsService');

const router = express.Router();

router.get('/config', auth.requireAuth, function (req, res) {
  /* The founder desk already reads the full snapshot server-side. This public
     endpoint is deliberately role-scoped so a child or parent can read class
     and pricing rules without receiving trainer pay/reward policy. */
  const policy =
    req.user && req.user.role === 'founder'
      ? founderSettings.snapshot()
      : founderSettings.publicSnapshot();
  return res.json({ policy: policy });
});

module.exports = router;
