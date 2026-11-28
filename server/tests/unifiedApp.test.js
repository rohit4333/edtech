/* One credential-shaped app for kids, parents and managers, plus a separate
 * server-gated founder admin application. This suite checks the static bundle
 * boundaries and the real HTTP static gate; API authorization stays in the
 * existing route middleware and is covered by its own suites. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = require('../app');

const root = path.resolve(__dirname, '..', '..');
function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

const shell = read('unified/shell.js');
const unifiedHtml = read('unified/index.html');
const serverApp = read('server/app.js');
const authRoutes = read('server/routes/auth.js');
const loginClient = read('login/login.js');
const sectionRouter = read('shared/sectionRouter.js');
const founderAdminHtml = read('founder-admin/index.html');
const appsHub = read('apps.html');
const parentHtml = read('parent/index.html');
const parentApp = read('parent/app.js');
const notificationInbox = read('shared/notificationInbox.js');
const packPolicy = require('../config/policy.json');
const packService = read('server/services/packCheckoutService.js');
const packPricing = require('../services/packCheckoutService').publicPricing();
const parentRoutes = read('server/routes/parentReminders.js');

let checks = 0;
function ok(value, label) {
  assert.strictEqual(Boolean(value), true, label);
  checks += 1;
}
function absent(text, needle, label) {
  ok(text.indexOf(needle) === -1, label);
}
function present(text, needle, label) {
  ok(text.indexOf(needle) !== -1, label);
}
/* New surface assertions ignore indentation, quote style and line breaks so a
   formatter can reflow the bundle without breaking the contract. */
function has(text, pattern, label) {
  ok(new RegExp(pattern).test(text), label);
}
function lacks(text, pattern, label) {
  ok(!new RegExp(pattern).test(text), label);
}

function staticChecks() {
  present(
    unifiedHtml,
    '<span>Mathify</span><i>.</i>',
    'the unified shell keeps the Mathify wordmark'
  );
  absent(unifiedHtml, 'href="#"', 'the unified shell has no dead-end links');

  /* The shell is inert until the server verifies a token. The query string may
     choose which desk to try, but only /auth/me decides what is rendered. */
  present(
    shell,
    "request('/auth/me', { token: presented })",
    'the shell asks the server who is signed in'
  );
  present(shell, 'answer.user.role', 'the rendered role comes from the verified session');
  present(shell, 'roleFromQuery()', 'the query only selects a desk candidate');
  present(
    shell,
    "path.indexOf('/app/parent/') === 0",
    'a bare parent section names the parent desk'
  );
  present(shell, "path.indexOf('/app/rm/') === 0", 'a bare manager section names the manager desk');
  present(shell, 'verify(desk, stored)', 'a stored token is verified before any view renders');
  present(shell, 'DESKS[activeRole].nav', 'navigation is built from the verified role');

  /* The unified bundle never carries founder credentials or founder controls. */
  absent(shell, 'mathify.classroom.token.founder', 'the unified bundle has no founder token key');
  absent(shell, 'mathify_founder_gate', 'the unified bundle has no founder gate cookie');
  absent(shell, '/admin/settings', 'the unified bundle has no founder settings route');
  absent(shell, '/admin/audit', 'the unified bundle has no founder audit route');
  absent(shell, 'monthly-salary', 'the unified bundle has no salary control');
  absent(unifiedHtml, '<iframe', 'the unified app does not embed desks in iframes');

  /* Student controls: explicit classroom role, signed recording links, and a
     Study Buddy that surfaces the daily image allowance. */
  present(
    shell,
    'role=student&view=student',
    'student classroom joins state the viewer role explicitly'
  );
  present(
    shell,
    "'/recordings/' + encodeURIComponent(row.sessionId) + '/url?expiresIn=600'",
    'recordings are opened through a short-lived signed link'
  );
  present(shell, 'row.available', 'only available recordings are listed');
  absent(
    shell,
    'lms/index.html#recordings',
    'the unified app does not send kids to an unimplemented player'
  );
  present(shell, 'getStudyBuddyQuota', 'Study Buddy reads today’s photo allowance');
  present(shell, 'IMAGE_QUOTA_EXCEEDED', 'the friendly quota message reaches the kid');

  /* Parent controls are scoped by the server-returned thread, never by a
     student id typed or queried in the browser. */
  present(
    shell,
    "request('/parent-chat/thread')",
    'the parent view loads only the server-linked thread'
  );
  present(
    shell,
    "request('/parent-chat/thread/' + encodeURIComponent(thread.studentId) + '/messages'",
    'parent sends use the server-derived child link'
  );
  absent(
    shell,
    "queryParam('studentId')",
    'the parent view cannot authorize with a client student id'
  );

  /* RM controls stay inside the founder-set boundary. */
  present(shell, "'/grant'", 'the manager can grant desk access');
  present(shell, "'/password'", 'the manager can issue a generated temporary password');
  absent(shell, "'/penalties'", 'the unified app has no manager penalty action');
  absent(shell, 'Record penalty', 'the manager cannot record a penalty from the unified app');
  absent(shell, "status: 'suspended'", 'the manager cannot revoke access from the unified app');
  absent(shell, "type = 'password'", 'the manager cannot choose a credential');

  /* Every unified nav target is a real same-origin section URL. */
  [
    '/app/home',
    '/app/attendance',
    '/app/mastery',
    '/app/recordings',
    '/app/buddy',
    '/app/parent/inbox',
    '/app/parent/child',
    '/app/parent/sessions',
    '/app/parent/guidance',
    '/app/parent/policies',
    '/app/rm/dashboard',
    '/app/rm/trainers',
    '/app/rm/students',
    '/app/rm/classes',
  ].forEach(function (route) {
    present(shell, "'" + route + '?desk=', 'the shell links ' + route);
    present(
      serverApp,
      "'" + route + "': 'unified/index.html'",
      route + ' is served by the section route map'
    );
  });

  /* The founder app is a separate document behind its own static gate. */
  present(
    founderAdminHtml,
    'href="/founder-admin/overview"',
    'the founder admin app has its own navigation'
  );
  absent(
    founderAdminHtml,
    'href="/founder/overview"',
    'the founder admin app never leaves its gated path'
  );
  present(serverApp, 'requireFounderDesktop', 'founder admin delivery is server-gated');
  present(
    serverApp,
    'founder-admin/index.html',
    'the gated entry serves the separate admin document'
  );
  present(serverApp, 'mathify_founder_gate', 'the gate reads the founder session cookie');
  present(authRoutes, 'httpOnly: true', 'the founder gate cookie is HttpOnly');
  present(
    authRoutes,
    "user.role === 'founder'",
    'only a verified founder receives the gate cookie'
  );
  present(loginClient, 'founder-admin/index.html', 'founder sign-in opens the separate admin app');
  present(loginClient, 'founder-admin', 'safe redirects allow the founder admin path');
  present(loginClient, 'app|founder-admin|student', 'safe redirects allow the unified app path');
  ['overview', 'money', 'trainer-admin', 'student-admin', 'audit'].forEach(function (section) {
    present(
      sectionRouter,
      "'/founder-admin/" + section + "':",
      'the founder admin section router renders ' + section
    );
  });

  /* The launcher reflects what is actually live and keeps the planner copy. */
  present(
    appsHub,
    'login.html?role=parent&amp;next=/app/parent/inbox',
    'the launcher links the unified parent app'
  );
  present(
    appsHub,
    'login.html?role=rm&amp;next=/app/rm/dashboard',
    'the launcher links the unified manager app'
  );
  present(
    appsHub,
    '06 · Parent</span><span class="pill open">Live',
    'parent is no longer marked as planned'
  );
  present(appsHub, '06 · Practice</span><span class="pill open">Live', 'mastery practice is live');
  present(
    appsHub,
    'login.html?role=founder&amp;next=/founder-admin/overview',
    'the launcher links the gated founder app'
  );
  present(
    appsHub,
    'modules, review and the planner designer are usable',
    'the launcher keeps the reviewed planner copy'
  );
}

function balanceSurfaceChecks() {
  /* Server-owned SAR pricing lives in policy, mirrored flat for public reads. */
  const rules = packPolicy.parentPack || packPolicy;
  ok(rules.currency === 'SAR', 'pack policy is SAR-only');
  ok(rules.pricePerSessionSAR === 35, 'pack policy pins SAR 35 per session');
  ok(rules.minSessions === 8 && rules.maxSessions === 96, 'pack policy pins 8–96 sessions');
  ok(rules.sessionsPerMonth === 8 && rules.multipleOf === 8, 'pack policy pins whole months of 8');
  ok(rules.standardMax === 32 && rules.bulkMin === 40, 'pack policy pins the deck boundary');
  const expectedTiers = JSON.stringify([
    { minSessions: 8, maxSessions: 16, discountPercent: 5 },
    { minSessions: 24, maxSessions: 32, discountPercent: 8 },
    { minSessions: 40, maxSessions: 72, discountPercent: 10 },
    { minSessions: 80, maxSessions: 96, discountPercent: 15 },
  ]);
  ok(
    JSON.stringify(rules.discountTiers) === expectedTiers &&
      JSON.stringify(packPolicy.discountTiers) === expectedTiers,
    'both policy blocks carry the four exact discount tiers'
  );
  ok(
    rules.discountMinSessions === 8 && rules.discountPercent === 5,
    'pack policy keeps backward-compatible first-tier scalars'
  );
  ok(JSON.stringify(rules.presets) === '[8,16,24,32]', 'pack policy pins the four presets');
  ok(packPricing.monthLabel === '8 sessions per month', 'public pricing exposes the month label');
  ok(
    packPricing.sessionsPerMonth === 8 && packPricing.multipleOf === 8,
    'public pricing pins multiples of 8'
  );
  [
    /5%\s+off\s+every\s+session\s+when\s+you\s+book\s+8\s+or\s+16/,
    /8%\s+off\s+every\s+session\s+when\s+you\s+book\s+24\s+or\s+32/,
    /10%\s+off\s+every\s+session\s+when\s+you\s+book\s+40\s*–\s*72/,
    /15%\s+off\s+every\s+session\s+when\s+you\s+book\s+80\s*–\s*96/,
  ].forEach(function (pattern) {
    has(packPricing.discountLabel, pattern, 'the service copy includes /' + pattern.source + '/');
  });
  has(packService, /function\s+quote\s*\(/, 'the service owns quote computation');
  has(packService, /integerCount\s*\([^)]*config/, 'count validation shares the policy limits');
  has(packService, /value\s*%\s*multiple\s*!==\s*0/, 'non-multiples of 8 are rejected');
  has(packService, /Choose whole months/, 'the rejection explains whole-month packs');
  has(packService, /async\s+function\s+checkout\s*\(/, 'the service owns mock checkout');
  has(packService, /addSessions\s*\(/, 'checkout credits through addSessions');
  lacks(
    packService,
    /require\s*\(\s*['"][^'"]*(razorpay|twilio|whatsapp)|createMonthlyPackOrder\s*\(/i,
    'checkout calls no external provider'
  );
  has(packService, /CLIENT_AMOUNT_REJECTED/, 'client-supplied money is rejected');

  has(parentRoutes, /router\s*\.\s*get\s*\(\s*['"]\/wallet['"]/, 'the wallet endpoint is mounted');
  has(
    parentRoutes,
    /router\s*\.\s*post\s*\(\s*['"]\/pack\/checkout['"]/,
    'the mock checkout endpoint is mounted'
  );
  has(parentRoutes, /requireRole\s*\(\s*['"]parent['"]\s*\)/, 'pack endpoints are parent-only');

  /* Parent desk: nav item, section, copy, presets and notification bell. */
  has(parentHtml, /href\s*=\s*['"]\/parent\/balance['"]/, 'parent nav reaches Balance & pack');
  has(
    parentHtml,
    /id\s*=\s*['"]balance['"][^>]*hidden/,
    'the balance section starts hidden for the router'
  );
  has(
    parentHtml,
    /Standard\s+deck\s*·\s*8\s*–\s*32\s+sessions/,
    'the standard deck copy is visible'
  );
  has(parentHtml, /Bulk\s+deck\s*·\s*40\s*–\s*96\s+sessions/, 'the bulk deck copy is visible');
  has(parentHtml, /SAR\s+35\s+per\s+session/, 'the per-session price is visible');
  has(parentHtml, /8\s+sessions\s+per\s+month/, 'the whole-month copy is visible');
  has(
    parentHtml,
    /Choose\s+8\s*\/\s*16\s*\/\s*24\s*\/\s*32\s+sessions\s+or\s+enter\s+any\s+multiple\s+of\s+8\s*\(\s*8\s*–\s*96\s*\)\./,
    'the parent desk explains the four presets and the 8–96 range'
  );
  [
    /5%\s+off\s+every\s+session\s+when\s+you\s+book\s+8\s+or\s+16/,
    /8%\s+off\s+every\s+session\s+when\s+you\s+book\s+24\s+or\s+32/,
    /10%\s+off\s+every\s+session\s+when\s+you\s+book\s+40\s*–\s*72/,
    /15%\s+off\s+every\s+session\s+when\s+you\s+book\s+80\s*–\s*96/,
  ].forEach(function (pattern) {
    has(parentHtml, pattern, 'parent copy includes /' + pattern.source + '/');
  });
  has(
    parentHtml,
    /data-count\s*=\s*['"]8['"][\s\S]*data-count\s*=\s*['"]16['"][\s\S]*data-count\s*=\s*['"]24['"][\s\S]*data-count\s*=\s*['"]32['"]/,
    'all four whole-month presets are rendered'
  );
  has(
    parentHtml,
    /type\s*=\s*['"]number['"][\s\S]*min\s*=\s*['"]8['"][\s\S]*max\s*=\s*['"]96['"][\s\S]*step\s*=\s*['"]8['"]/,
    'the manual input is clamped to 8–96 in steps of 8'
  );
  has(parentHtml, /Confirm\s*(?:&amp;|&)\s*add\s+sessions/, 'the confirm button is present');
  has(parentHtml, /Current\s+balance/i, 'the current balance is labelled');
  has(shell, /Current\s+balance/i, 'the unified balance is labelled');
  has(parentHtml, /id\s*=\s*['"]notificationBtn['"]/, 'the parent topbar has a notification bell');
  has(parentHtml, /mode\s*:\s*['"]parent['"]/, 'the inbox runs in parent mode');
  has(
    parentHtml,
    /tokenKey\s*:\s*['"]mathify\.parent\.token['"]/,
    'the inbox uses the parent token'
  );
  has(
    parentHtml,
    /source\s*:\s*['"]\/demo\/notifications['"]/,
    'the inbox reads the demo notification source'
  );
  has(parentHtml, /\/api\/demo\/notifications/, 'the source resolves to /api/demo/notifications');
  has(parentHtml, /sectionRouter\.js/, 'the parent desk loads the section router');

  has(sectionRouter, /['"]\/parent\/balance['"]\s*:/, 'the section router knows /parent/balance');
  has(parentApp, /['"]\/parent\/wallet['"]/, 'the desk loads its child-scoped wallet');
  has(parentApp, /['"]\/parent\/pack\/checkout['"]/, 'the desk posts to mock checkout');
  has(parentApp, /body\s*:\s*\{\s*count\s*:\s*count\s*\}/, 'the desk sends only the session count');
  has(parentApp, /left\s*·\s*renewal\s+needed/, 'the alarming balance copy is rendered');
  has(parentApp, /sessions\s+credited\s*·\s*SAR\s*/, 'a receipt is shown after checkout');
  has(parentApp, /PACK_SESSIONS_PER_MONTH\s*=\s*8/, 'the desk pins eight sessions per month');
  has(parentApp, /PACK_MIN\s*=\s*8[\s\S]*PACK_MAX\s*=\s*96/, 'the desk pins the 8–96 range');
  has(parentApp, /count\s*%\s*PACK_SESSIONS_PER_MONTH\s*===\s*0/, 'the desk rejects non-multiples');
  has(parentApp, /Choose whole months/, 'the desk explains whole-month packs');

  /* Shared inbox: real unread count, child-scoped notices, safe balance link. */
  has(notificationInbox, /mode\s*===\s*['"]parent['"]/, 'the shared inbox supports parent mode');
  has(notificationInbox, /['"]\/demo\/notifications['"]/, 'the shared inbox has a parent source');
  has(notificationInbox, /unreadCount/, 'the badge uses the server unread count');
  has(notificationInbox, /['"]\/parent\/balance['"]/, 'the inbox allows the safe balance link');
  has(
    notificationInbox,
    /['"]\/app\/parent\/balance['"]/,
    'the inbox allows the unified balance link'
  );
  lacks(notificationInbox, /outerHTML|innerHTML/, 'the inbox never injects HTML');

  /* Unified shell: the bare /app/parent/balance route needs no desk hint. */
  has(shell, /['"]\/app\/parent\/balance\?desk/, 'unified nav links Balance & pack');
  has(shell, /['"]#balance['"]/, 'the served parent document can select the balance view');
  has(
    shell,
    /path\s*\.\s*indexOf\s*\(\s*['"]\/app\/parent\/['"]\s*\)\s*===\s*0/,
    'a bare parent section infers the parent desk'
  );
  has(shell, /section\s*===\s*['"]balance['"]/, 'the shell renders the balance section');
  has(shell, /renderParentBalance\s*\(/, 'the shell owns a balance renderer');
  has(shell, /['"]\/parent\/pack\/checkout['"]/, 'the shell checkout calls the parent API');
  has(shell, /body\s*:\s*\{\s*count\s*:\s*count\s*\}/, 'the shell sends only the session count');
  has(shell, /validPackCount\s*\(/, 'the shell validates whole-month counts');
  has(shell, /count\s*%\s*8\s*===\s*0/, 'the shell rejects non-multiples of 8');
  has(shell, /count\s*>=\s*8[\s\S]*count\s*<=\s*96/, 'the shell pins the 8–96 range');
  has(shell, /8\s+sessions\s+per\s+month/, 'the shell shows the whole-month copy');
  [
    /5%\s+off\s+every\s+session\s+when\s+you\s+book\s+8\s+or\s+16/,
    /8%\s+off\s+every\s+session\s+when\s+you\s+book\s+24\s+or\s+32/,
    /10%\s+off\s+every\s+session\s+when\s+you\s+book\s+40\s*–\s*72/,
    /15%\s+off\s+every\s+session\s+when\s+you\s+book\s+80\s*–\s*96/,
  ].forEach(function (pattern) {
    has(shell, pattern, 'unified shell copy includes /' + pattern.source + '/');
  });
  has(
    shell,
    /\[\s*8\s*,\s*16\s*,\s*24\s*,\s*32\s*\]/,
    'the shell renders the four whole-month presets'
  );
  has(
    shell,
    /input\.min\s*=\s*['"]8['"][\s\S]*input\.max\s*=\s*['"]96['"][\s\S]*input\.step\s*=\s*['"]8['"]/,
    'the shell manual input is clamped to 8–96 in steps of 8'
  );
}

async function httpChecks() {
  const server = await new Promise(function (resolve) {
    const instance = app.listen(0, '127.0.0.1', function () {
      resolve(instance);
    });
  });
  const base = 'http://127.0.0.1:' + server.address().port;

  async function call(requestPath, options) {
    const response = await fetch(base + requestPath, options);
    const body = await response.text();
    return {
      status: response.status,
      text: body,
      cookie: response.headers.get('set-cookie') || '',
    };
  }
  try {
    const anonymous = await call('/founder-admin/overview');
    ok(
      anonymous.status === 403 && anonymous.text.indexOf('FOUNDER_DESK_REQUIRED') !== -1,
      'an anonymous browser cannot open the founder admin document'
    );

    const unified = await call('/app/home');
    ok(
      unified.status === 200 && unified.text.indexOf('One phone-first Mathify app') !== -1,
      'the unified app shell is served on a real same-origin route'
    );

    const bareParent = await call('/app/parent/inbox');
    ok(
      bareParent.status === 200 && bareParent.text.indexOf('One phone-first Mathify app') !== -1,
      'a parent section is served without any ?desk= hint'
    );

    const bareBalance = await call('/app/parent/balance');
    ok(
      bareBalance.status === 200 && bareBalance.text.indexOf('One phone-first Mathify app') !== -1,
      'the canonical parent balance route is served without any ?desk= hint'
    );

    const founderLogin = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'founder@mathify.app',
        password: 'mathify-demo',
        role: 'founder',
      }),
    });
    ok(founderLogin.status === 200, 'the founder can sign in through credential login');
    const gateCookie = String(founderLogin.cookie).split(';')[0];
    ok(
      gateCookie.indexOf('mathify_founder_gate=') === 0,
      'founder sign-in sets the admin gate cookie'
    );
    ok(
      founderLogin.cookie.indexOf('HttpOnly') !== -1,
      'the admin gate cookie cannot be read by scripts'
    );

    const gated = await call('/founder-admin/overview', { headers: { cookie: gateCookie } });
    ok(
      gated.status === 200 && gated.text.indexOf('Founder settings') !== -1,
      'a verified founder opens the separate admin document'
    );
    ok(
      gated.text.indexOf('href="/founder-admin/audit"') !== -1,
      'the gated document keeps its own admin navigation'
    );

    const gatedAsset = await call('/founder-admin/app.js', { headers: { cookie: gateCookie } });
    ok(
      gatedAsset.status === 200 &&
        gatedAsset.text.indexOf("window.MATHIFY_API_BASE || '/api'") !== -1,
      'founder scripts are delivered only through the gated entry'
    );

    const studentLogin = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'student@mathify.app',
        password: 'mathify-demo',
        role: 'student',
      }),
    });
    ok(studentLogin.status === 200, 'a student can sign in through credential login');
    const wrongCookie = 'mathify_founder_gate=' + JSON.parse(studentLogin.text).token;
    const denied = await call('/founder-admin/overview', { headers: { cookie: wrongCookie } });
    ok(denied.status === 403, 'a student token cannot open the founder admin document');
  } finally {
    await new Promise(function (resolve) {
      server.close(resolve);
    });
  }
}

async function main() {
  staticChecks();
  balanceSurfaceChecks();
  await httpChecks();
  console.log('unifiedApp: ' + checks + ' assertions passed');
}

main().catch(function (error) {
  console.error(error);
  process.exit(1);
});
