/* ==========================================================================
   MATHIFY — browser session bridge

   Two transports:
     1. Supabase Realtime for Wacom/whiteboard strokes (when configured).
     2. The server's browser-safe event stream for quiz/session state. This is
        the authoritative fallback and carries no correctness or answer keys.
   Only the publishable key is fetched from /api/public/config. The server
   secret key is never sent to a browser.
   ========================================================================== */
(function () {
  'use strict';

  var link = null;
  var ideSubscribers = [];
  var activeSessionId = null;

  /* Canvas/guide events are mirrored into DOM CustomEvents for the unified
     board. The mirror is key-free: answer, hint, narration, option and any
     token/permission/pay-shaped field is dropped recursively before dispatch. */
  var BLOCKED_KEY_PARTS = {
    answer: true,
    answers: true,
    answerindex: true,
    correct: true,
    hint: true,
    hints: true,
    explanation: true,
    explanations: true,
    trainernarration: true,
    note: true,
    notes: true,
    misconception: true,
    misconceptions: true,
    option: true,
    options: true,
    token: true,
    tokens: true,
    secret: true,
    password: true,
    credential: true,
    credentials: true,
    authorization: true,
    auth: true,
    jwt: true,
    apikey: true,
    permission: true,
    permissions: true,
    pay: true,
    paid: true,
    payment: true,
    payments: true,
    pricing: true,
    price: true,
    amount: true,
    money: true,
    currency: true,
    stripe: true,
    invoice: true,
    checkout: true,
    subscription: true,
    wallet: true,
    balance: true,
    coupon: true,
    discount: true,
    credit: true,
    credits: true,
    billing: true,
    refund: true,
  };

  function isBlockedKey(key) {
    var text = String(key);
    var flat = text.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (BLOCKED_KEY_PARTS[flat]) return true;
    var parts = text
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .split(/[^a-z0-9]+/);
    for (var index = 0; index < parts.length; index += 1) {
      if (BLOCKED_KEY_PARTS[parts[index]]) return true;
    }
    /* Permission flags such as studentCanSketch and canToggleMedia. */
    return parts.indexOf('can') >= 0;
  }

  function safeClone(value, depth) {
    if (value === null || typeof value !== 'object') return value;
    if (depth > 10) return null;
    if (Array.isArray(value)) {
      return value.map(function (item) {
        return safeClone(item, depth + 1);
      });
    }
    var clean = {};
    Object.keys(value).forEach(function (key) {
      if (isBlockedKey(key)) return;
      clean[key] = safeClone(value[key], depth + 1);
    });
    return clean;
  }

  function dispatchCanvasEvent(name, detail) {
    if (typeof window.CustomEvent !== 'function' || typeof window.dispatchEvent !== 'function')
      return;
    window.dispatchEvent(new window.CustomEvent(name, { detail: detail }));
  }

  /* Additive mirror of the browser-safe event stream. It never replaces or
     rewrites the existing IDE / onEvent handling in startEventPolling. */
  function normalizeCanvasEvent(event, sessionId) {
    if (!event || typeof event !== 'object') return;
    var active = typeof sessionId === 'string' && sessionId ? sessionId : activeSessionId;
    if (!active) return;
    var name = event.event;
    if (
      name !== 'planner.updated' &&
      name !== 'whiteboard.page.added' &&
      name !== 'whiteboard.page.focused' &&
      name !== 'whiteboard.strokes.appended'
    )
      return;
    var payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
    var carried = event.sessionId !== undefined ? event.sessionId : payload.sessionId;
    if (carried === undefined || String(carried) !== String(active)) return;

    if (name === 'planner.updated') {
      dispatchCanvasEvent('mathify:planner-updated', {
        sessionId: active,
        payload: safeClone(payload, 0),
      });
      return;
    }
    if (name === 'whiteboard.page.added') {
      var page =
        payload.page !== undefined ? payload.page : event.page !== undefined ? event.page : payload;
      dispatchCanvasEvent('mathify:whiteboard-page', {
        sessionId: active,
        page: safeClone(page, 0),
      });
      return;
    }
    if (name === 'whiteboard.page.focused') {
      dispatchCanvasEvent('mathify:whiteboard-page-focus', {
        sessionId: active,
        pageId: typeof payload.pageId === 'string' ? payload.pageId : null,
        payload: safeClone(payload, 0),
      });
      return;
    }
    var pageId = payload.pageId !== undefined ? payload.pageId : event.pageId;
    var strokes =
      payload.strokes !== undefined
        ? payload.strokes
        : event.strokes !== undefined
          ? event.strokes
          : [];
    dispatchCanvasEvent('mathify:whiteboard-strokes', {
      sessionId: active,
      pageId: typeof pageId === 'string' ? pageId : null,
      strokes: safeClone(strokes, 0),
    });
  }

  /* IDE ownership events are small, key-free and idempotent. Both the polling
     event stream and the Supabase broadcast feed these subscribers; version
     checks in the IDE module absorb any duplicate delivery. */
  function emitIdeState(payload) {
    if (!payload || typeof payload !== 'object') return;
    ideSubscribers.slice().forEach(function (callback) {
      callback(payload);
    });
  }

  function onIdeState(callback) {
    if (typeof callback !== 'function') return function () {};
    ideSubscribers.push(callback);
    return function () {
      var index = ideSubscribers.indexOf(callback);
      if (index >= 0) ideSubscribers.splice(index, 1);
    };
  }

  function isUuid(value) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      String(value || '')
    );
  }

  /* Polls /api/sessions/:id/events. Events are key-free and idempotent: the
     cursor advances only for events the caller has been handed. */
  function startEventPolling(sessionId, options) {
    var since = Number(options && options.since) || 0;
    var stopped = false;
    var inFlight = false;

    function tick() {
      if (stopped || inFlight || !window.mathifyClassroomApi) return;
      inFlight = true;
      window.mathifyClassroomApi
        .getSessionEvents(sessionId, since)
        .then(function (events) {
          (events || []).forEach(function (event) {
            if (!event || typeof event.seq !== 'number' || event.seq <= since) return;
            since = event.seq;
            if (event.event === 'ide.state.updated') emitIdeState(event.payload || {});
            if (options && options.onEvent) options.onEvent(event);
            normalizeCanvasEvent(event, sessionId);
          });
        })
        .catch(function () {
          /* offline: retry on the next tick */
        })
        .then(
          function () {
            inFlight = false;
          },
          function () {
            inFlight = false;
          }
        );
    }

    var timer = setInterval(tick, 1200);
    tick();
    return {
      stop: function () {
        stopped = true;
        clearInterval(timer);
      },
      since: function () {
        return since;
      },
    };
  }

  function disabled(sessionId, options) {
    var polling = sessionId ? startEventPolling(sessionId, options) : null;
    return {
      enabled: false,
      send: function () {
        return Promise.resolve(false);
      },
      close: function () {
        if (polling) polling.stop();
      },
    };
  }

  async function connect(options) {
    if (link) return link;

    var sessionId = options && options.sessionId;
    var accessToken = options && options.accessToken;
    activeSessionId = sessionId || null;
    if (!sessionId) return disabled(null, options);

    /* Mock sessions are not UUIDs. They still need the event stream. */
    if (!isUuid(sessionId) || !accessToken || !window.mathifyClassroomApi) {
      link = disabled(sessionId, options);
      return link;
    }

    try {
      var response = await fetch('/api/public/config', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!response.ok) {
        link = disabled(sessionId, options);
        return link;
      }

      var config = await response.json();
      if (!config.supabase || !config.supabase.realtimeEnabled) {
        link = disabled(sessionId, options);
        return link;
      }

      var supabaseJs = await import('https://esm.sh/@supabase/supabase-js@2');
      var createClient = supabaseJs.createClient;
      if (typeof createClient !== 'function') {
        link = disabled(sessionId, options);
        return link;
      }

      var client = createClient(config.supabase.url, config.supabase.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: 'Bearer ' + accessToken } },
        realtime: { params: { accessToken: accessToken }, eventsPerSecond: 20 },
      });

      var polling = startEventPolling(sessionId, options);
      var channel = client.channel('mathify:session:' + sessionId);
      channel.on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'quiz_canvas_strokes',
          filter: 'session_id=eq.' + sessionId,
        },
        function (payload) {
          if (options.onStroke) options.onStroke(payload.new);
        }
      );
      channel.on('broadcast', { event: 'ide.state.updated' }, function (payload) {
        emitIdeState(payload && payload.payload ? payload.payload : payload);
      });
      channel.subscribe(function (status) {
        if (status === 'SUBSCRIBED' && options.onStatus) options.onStatus('live');
      });

      var seq = 0;
      link = {
        enabled: true,
        send: function (stroke) {
          seq += 1;
          return client
            .from('quiz_canvas_strokes')
            .insert(
              Object.assign({}, stroke, {
                session_id: sessionId,
                seq: seq,
                surface: 'quiz-wacom',
              })
            )
            .then(function (result) {
              if (result.error) throw result.error;
              return true;
            });
        },
        close: function () {
          polling.stop();
          channel.unsubscribe();
          link = null;
        },
      };
      return link;
    } catch (error) {
      console.warn('[mathify-realtime] Supabase Realtime unavailable:', error.message);
      link = disabled(sessionId, options);
      return link;
    }
  }

  window.classroomRealtime = {
    connect: connect,
    isUuid: isUuid,
    onIdeState: onIdeState,
    emitIdeState: emitIdeState,
    normalizeCanvasEvent: normalizeCanvasEvent,
  };
})();
