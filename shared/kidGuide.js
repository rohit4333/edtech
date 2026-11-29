/* Child-side follower for live trainer guidance.
   It listens only to the scrubbed session event stream with the child's own
   token. The trainer never gets a student token, and no action can change the
   child's answers, money or profile from this channel. */
(function () {
  'use strict';

  var api = window.mathifyStudentApi;
  if (!api || typeof api.getSessionEvents !== 'function') return;

  var sessionId = null;
  var since = 0;
  var primed = false;
  var busy = false;
  var seen = {};

  function liveSessionFrom(dashboard) {
    var next = dashboard && dashboard.nextSession;
    return next && next.status === 'live' ? next.id : null;
  }

  function discover() {
    return api
      .getDashboard()
      .then(function (dashboard) {
        var found = liveSessionFrom(dashboard);
        if (found !== sessionId) {
          sessionId = found;
          since = 0;
          primed = false;
          seen = {};
        }
      })
      .catch(function () {
        /* The child's own dashboard may be offline; retry on the next tick. */
      });
  }

  function applyGuidance(payload) {
    if (!payload) return;
    var route = String(payload.route || '');
    var router = window.MATHIFY_SECTION_ROUTER;
    if (!/^\/student\//.test(route) || !router || !router.routes) return;
    var section = router.routes[route];
    if (!section) return;
    if (window.history && typeof window.history.pushState === 'function') {
      window.history.pushState({ kidGuided: true }, '', route);
    }
    if (typeof router.apply === 'function') router.apply();
    var target = section.id ? document.getElementById(section.id) : null;
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function consume(events) {
    var max = since;
    events.forEach(function (event) {
      var seq = Number(event.seq) || 0;
      if (seq > max) max = seq;
      if (!primed || seq <= since || seen[seq]) return;
      seen[seq] = true;
      if (event.event === 'kid.guided' && event.payload) applyGuidance(event.payload);
      if (event.event === 'session.ended' || event.event === 'session.auto_closed') {
        sessionId = null;
        primed = false;
      }
    });
    since = max;
    primed = true;
  }

  function poll() {
    if (busy) return;
    busy = true;
    var work = sessionId
      ? api.getSessionEvents(sessionId, since)
      : discover().then(function () {
          return sessionId ? api.getSessionEvents(sessionId, since) : [];
        });
    work
      .then(consume)
      .catch(function () {
        /* Transient polling failure; the next tick retries. */
      })
      .then(function () {
        busy = false;
      });
  }

  function start() {
    poll();
    window.setInterval(poll, 2500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
