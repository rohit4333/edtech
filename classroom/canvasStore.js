/* ==========================================================================
   MATHIFY — infinite canvas persistence store

   Whiteboard pages and replayable ink live only behind mathifyClassroomApi.
   This module never fetches, never imports and never reads tokens, storage,
   clocks or permissions. The server verifies the session and role; the browser
   sends only a plain quiz id and allowlisted ink deltas. No question text,
   options, answer keys, explanations or notes cross this boundary.
   ========================================================================== */
(function () {
  'use strict';

  var MAX_STROKES = 2000;
  var MAX_TARGET_IDS = 2000;
  var MAX_IMAGE_DATA = 2000000;
  var PLAIN_ID = /^[A-Za-z0-9_-]{1,120}$/;
  var IMAGE_DATA = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;
  var OPS = { draw: true, erase: true, undo: true };
  var INK_KEYS = ['tool', 'color', 'weight', 'kind'];
  var IMAGE_KEYS = ['id', 'data', 'x', 'y', 'w', 'h'];

  var sessionId = null;
  var ordered = [];
  var byId = Object.create(null);
  var currentPageId = null;
  var listeners = [];

  function failure(message, code) {
    var problem = new Error(message);
    problem.code = code || 'CANVAS_STORE_ERROR';
    return problem;
  }

  function reject(message, code) {
    return Promise.reject(failure(message, code));
  }

  function finite(value) {
    return typeof value === 'number' && isFinite(value);
  }

  function plainId(value) {
    return typeof value === 'string' && PLAIN_ID.test(value) ? value : null;
  }

  function asText(value, limit) {
    if (typeof value === 'string') return value.slice(0, limit || 200);
    if (finite(value)) return String(value).slice(0, limit || 200);
    return '';
  }

  /* Only the seven public methods are exposed. These private helpers are the
     single place where server pages become local pages. */
  function reindex() {
    byId = Object.create(null);
    ordered.forEach(function (page) {
      byId[page.id] = page;
      byId[page.page_id] = page;
    });
  }

  function findInternal(pageId) {
    return typeof pageId === 'string' ? byId[pageId] || null : null;
  }

  function upsert(page) {
    var index = -1;
    ordered.forEach(function (item, position) {
      if (
        index < 0 &&
        (item.id === page.id ||
          item.page_id === page.page_id ||
          item.id === page.page_id ||
          item.page_id === page.id)
      )
        index = position;
    });
    if (index < 0) ordered.push(page);
    else ordered[index] = page;
    reindex();
  }

  function normalizePoint(raw) {
    if (Array.isArray(raw) && raw.length >= 2 && finite(raw[0]) && finite(raw[1])) {
      return [raw[0], raw[1]];
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && finite(raw.x) && finite(raw.y)) {
      return [raw.x, raw.y];
    }
    return null;
  }

  function readPoints(value, required) {
    if (value === undefined || value === null) return required ? null : [];
    if (!Array.isArray(value) || value.length > MAX_STROKES) return null;
    var points = [];
    for (var index = 0; index < value.length; index += 1) {
      var point = normalizePoint(value[index]);
      if (!point) return null;
      points.push(point);
    }
    return points;
  }

  /* Erase and undo name the ink they affect; draw carries only its own points.
     An absent, empty, over-long or non-plain target list is never coerced. */
  function readTargetIds(value) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_TARGET_IDS) return null;
    var ids = [];
    for (var index = 0; index < value.length; index += 1) {
      var id = plainId(value[index]);
      if (!id) return null;
      ids.push(id);
    }
    return ids;
  }

  /* A quiz-question card is a bounded data URL plus six numeric/plane fields.
     Any extra key makes the record malformed; it is rejected, never forwarded. */
  function clampUnit(value) {
    if (!finite(value)) return null;
    return Math.min(1, Math.max(0, value));
  }

  function readImage(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    var keys = Object.keys(value);
    if (keys.length !== IMAGE_KEYS.length) return null;
    for (var keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
      if (IMAGE_KEYS.indexOf(keys[keyIndex]) < 0) return null;
    }
    var id = plainId(value.id);
    var data = value.data;
    if (!id || typeof data !== 'string' || data.length > MAX_IMAGE_DATA || !IMAGE_DATA.test(data)) {
      return null;
    }
    var image = { id: id, data: data };
    for (var index = 0; index < IMAGE_KEYS.length; index += 1) {
      var key = IMAGE_KEYS[index];
      if (key === 'id' || key === 'data') continue;
      var number = clampUnit(value[key]);
      if (number === null) return null;
      image[key] = number;
    }
    return image;
  }

  /* strict = true for caller-supplied deltas; stored pages may predate op tags
     and are replayed as draws. Unknown keys are dropped, never forwarded. */
  function normalizeDelta(raw, strict) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var op = OPS[raw.op] ? raw.op : null;
    if (!op) {
      if (strict || !Array.isArray(raw.points)) return null;
      op = 'draw';
    }
    var id = plainId(raw.id !== undefined ? raw.id : raw.itemId);
    if (!id) return null;
    var imageDraw = op === 'draw' && raw.tool === 'image';
    var points = readPoints(raw.points, op === 'draw' && !imageDraw);
    if (!points) return null;
    if (op === 'draw' && !imageDraw && !points.length) return null;
    var targets = null;
    if (op === 'erase' || op === 'undo') {
      targets = readTargetIds(raw.targetIds);
      if (!targets) return null;
    }
    /* Image cards are draw-only. Every other delta drops an injected image. */
    var image = null;
    if (imageDraw) {
      image = readImage(raw.image);
      if (!image) return null;
    }
    var delta = { op: op, id: id };
    if (raw.points !== undefined) delta.points = points;
    if (targets) delta.targetIds = targets;
    if (image) delta.image = image;
    INK_KEYS.forEach(function (key) {
      if (typeof raw[key] === 'string' && raw[key].length <= 64) delta[key] = raw[key];
      else if (key === 'weight' && finite(raw[key])) delta[key] = raw[key];
    });
    return delta;
  }

  function normalizePage(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var id = plainId(asText(raw.id !== undefined ? raw.id : raw.page_id, 120));
    var alias = raw.page_id !== undefined ? raw.page_id : raw.pageId;
    var pageId = plainId(asText(alias !== undefined ? alias : raw.id, 120));
    if (!id && !pageId) return null;
    id = id || pageId;
    pageId = pageId || id;
    var quizRaw = raw.active_quiz_id !== undefined ? raw.active_quiz_id : raw.activeQuizId;
    var createdRaw = raw.created_at !== undefined ? raw.created_at : raw.createdAt;
    var created = null;
    if (typeof createdRaw === 'string') created = createdRaw.slice(0, 64);
    else if (finite(createdRaw)) created = new Date(createdRaw).toISOString();
    var strokes = Array.isArray(raw.strokes)
      ? raw.strokes
          .map(function (item) {
            return normalizeDelta(item, false);
          })
          .filter(Boolean)
      : [];
    return {
      id: id,
      page_id: pageId,
      active_quiz_id: typeof quizRaw === 'string' ? plainId(quizRaw) : null,
      created_at: created,
      strokes: strokes,
    };
  }

  function cloneDelta(delta) {
    var copy = { op: delta.op, id: delta.id };
    if (delta.points)
      copy.points = delta.points.map(function (point) {
        return point.slice(0);
      });
    if (delta.targetIds) copy.targetIds = delta.targetIds.slice(0);
    if (delta.image) {
      var image = {};
      IMAGE_KEYS.forEach(function (key) {
        image[key] = delta.image[key];
      });
      copy.image = image;
    }
    INK_KEYS.forEach(function (key) {
      if (delta[key] !== undefined) copy[key] = delta[key];
    });
    return copy;
  }

  function clonePage(page) {
    if (!page) return null;
    return {
      id: page.id,
      page_id: page.page_id,
      active_quiz_id: page.active_quiz_id,
      created_at: page.created_at,
      strokes: page.strokes.map(cloneDelta),
    };
  }

  function snapshotPages() {
    return ordered.map(clonePage);
  }

  function notify(event) {
    listeners.slice().forEach(function (listener) {
      try {
        listener(event);
      } catch (problem) {
        /* a view must not break persistence */
      }
    });
  }

  function apiFor(method) {
    var api = window.mathifyClassroomApi;
    if (!api || typeof api[method] !== 'function') {
      throw failure(
        'MathifyCanvasStore: mathifyClassroomApi.' +
          method +
          ' is unavailable; no local-only persistence is claimed.',
        'CANVAS_API_MISSING'
      );
    }
    return api;
  }

  /* Private remote appliers are reachable only as notifications. Agent 6 maps
     these two events onto its own fullBoard methods; no public setter is added. */
  function applyRemotePage(raw) {
    var page = normalizePage(raw && raw.page !== undefined ? raw.page : raw);
    if (!page) return null;
    upsert(page);
    notify({
      type: 'remote-page',
      source: 'remote',
      pageId: page.id,
      page: clonePage(page),
      pages: snapshotPages(),
      currentPageId: currentPageId,
    });
    return clonePage(page);
  }

  function applyRemoteStrokes(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var id = plainId(raw.pageId !== undefined ? raw.pageId : raw.page_id);
    var rawStrokes = raw.strokes !== undefined ? raw.strokes : raw.page && raw.page.strokes;
    if (!id || !Array.isArray(rawStrokes)) return null;
    var target = findInternal(id);
    if (!target) {
      target = normalizePage({ id: id, page_id: id, strokes: [] });
      upsert(target);
    }
    var added = rawStrokes
      .map(function (item) {
        return normalizeDelta(item, false);
      })
      .filter(Boolean);
    added.forEach(function (delta) {
      target.strokes.push(cloneDelta(delta));
    });
    var page = clonePage(target);
    notify({
      type: 'remote-strokes',
      source: 'remote',
      pageId: target.id,
      page: page,
      strokes: added.map(cloneDelta),
      pages: snapshotPages(),
      currentPageId: currentPageId,
    });
    return page;
  }

  function init(nextSessionId) {
    if (typeof nextSessionId !== 'string' || !nextSessionId || nextSessionId.length > 200) {
      return reject('init: a non-empty session id is required.', 'INVALID_SESSION_ID');
    }
    var api;
    try {
      api = apiFor('getWhiteboardPages');
    } catch (problem) {
      return Promise.reject(problem);
    }
    return api.getWhiteboardPages(nextSessionId).then(function (data) {
      var rawPages = Array.isArray(data)
        ? data
        : data && Array.isArray(data.pages)
          ? data.pages
          : null;
      if (!rawPages) {
        throw failure('getWhiteboardPages did not return a page list.', 'CANVAS_BAD_RESPONSE');
      }
      sessionId = nextSessionId;
      ordered = rawPages.map(normalizePage).filter(Boolean);
      reindex();
      /* The server's latest focus wins so a reload lands on the page the room
         is showing. A malformed or stale id falls back to the last page. */
      var preferred = data && typeof data.currentPageId === 'string' ? data.currentPageId : null;
      if (preferred && findInternal(preferred)) currentPageId = preferred;
      if (!findInternal(currentPageId) && ordered.length)
        currentPageId = ordered[ordered.length - 1].id;
      if (!findInternal(currentPageId)) currentPageId = null;
      notify({
        type: 'init',
        source: 'server',
        pages: snapshotPages(),
        page: current(),
        pageId: currentPageId,
        currentPageId: currentPageId,
      });
      return snapshotPages();
    });
  }

  function pages() {
    return snapshotPages();
  }

  function current() {
    return clonePage(findInternal(currentPageId));
  }

  function setCurrent(pageId) {
    var target = findInternal(pageId);
    var nextId = target ? target.id : null;
    if (nextId === currentPageId) return;
    currentPageId = nextId;
    notify({
      type: 'current',
      source: 'local',
      pageId: nextId,
      page: current(),
      currentPageId: nextId,
      pages: snapshotPages(),
    });
  }

  function findPage(pageId) {
    return clonePage(findInternal(pageId));
  }

  function addPage(quizIdToEmbed) {
    var quiz = quizIdToEmbed === null ? null : plainId(quizIdToEmbed);
    if (quizIdToEmbed !== null && !quiz) {
      return reject(
        'addPage: quizIdToEmbed must be null or a plain id string ' +
          '(1-120 characters of A-Z, a-z, 0-9, _ or -).',
        'INVALID_QUIZ_ID'
      );
    }
    if (!sessionId)
      return reject('addPage: a successful init(sessionId) is required.', 'CANVAS_NOT_INITIALIZED');
    var api;
    try {
      api = apiFor('addWhiteboardPage');
    } catch (problem) {
      return Promise.reject(problem);
    }
    return api.addWhiteboardPage(sessionId, quiz).then(function (data) {
      var page = normalizePage(data && data.page);
      if (!page) {
        throw failure(
          'addWhiteboardPage did not return the saved page; persistence is not claimed.',
          'CANVAS_BAD_RESPONSE'
        );
      }
      upsert(page);
      currentPageId = page.id;
      notify({
        type: 'add',
        source: 'local',
        page: clonePage(page),
        pages: snapshotPages(),
        pageId: page.id,
        currentPageId: page.id,
        totalPages: data && finite(data.totalPages) ? data.totalPages : ordered.length,
      });
      /* Extra pages reported by the server belong to another writer. They are
         applied only here, and only as notifications. */
      if (data && Array.isArray(data.pages)) {
        data.pages.forEach(function (raw) {
          var known = normalizePage(raw);
          if (known && !findInternal(known.id)) applyRemotePage(raw);
        });
      }
      return clonePage(page);
    });
  }

  function appendStrokes(pageId, deltas) {
    var id = plainId(pageId);
    if (!id) return reject('appendStrokes: pageId must be a plain id string.', 'INVALID_PAGE_ID');
    if (!Array.isArray(deltas))
      return reject('appendStrokes: strokes must be an array.', 'INVALID_STROKES');
    if (deltas.length > MAX_STROKES) {
      return reject(
        'appendStrokes: at most 2000 strokes may be sent per call.',
        'TOO_MANY_STROKES'
      );
    }
    var clean = [];
    for (var index = 0; index < deltas.length; index += 1) {
      var delta = normalizeDelta(deltas[index], true);
      if (!delta) {
        return reject(
          'appendStrokes: strokes[' +
            index +
            '] is not a replayable ' +
            "delta: op must be 'draw', 'erase' or 'undo', id must be plain, draw needs " +
            'finite points or a bounded image card, and erase/undo need up to 2000 plain targetIds.',
          'INVALID_STROKE'
        );
      }
      clean.push(delta);
    }
    var target = findInternal(id);
    if (!target)
      return reject('appendStrokes: unknown page id; call init() first.', 'PAGE_NOT_FOUND');
    if (!sessionId)
      return reject(
        'appendStrokes: a successful init(sessionId) is required.',
        'CANVAS_NOT_INITIALIZED'
      );
    var api;
    try {
      api = apiFor('appendWhiteboardStrokes');
    } catch (problem) {
      return Promise.reject(problem);
    }
    return api.appendWhiteboardStrokes(sessionId, target.id, clean).then(function (data) {
      var saved = normalizePage(data && data.page);
      if (!saved) {
        throw failure(
          'appendWhiteboardStrokes did not return the saved page; persistence is not claimed.',
          'CANVAS_BAD_RESPONSE'
        );
      }
      var local = findInternal(id) || saved;
      var beforeCount = local.strokes.length;
      clean.forEach(function (item) {
        local.strokes.push(cloneDelta(item));
      });
      local.page_id = saved.page_id || local.page_id;
      local.active_quiz_id = saved.active_quiz_id;
      local.created_at = saved.created_at || local.created_at;
      /* Any additional strokes in the server's answer came from another writer;
         surface them as a remote notification, never as a local success. */
      var serverStrokes = data.page && Array.isArray(data.page.strokes) ? data.page.strokes : [];
      if (serverStrokes.length > beforeCount + clean.length) {
        applyRemoteStrokes({
          pageId: local.id,
          strokes: serverStrokes.slice(beforeCount + clean.length),
        });
      }
      var result = clonePage(local);
      notify({
        type: 'append',
        source: 'local',
        page: result,
        pages: snapshotPages(),
        pageId: local.id,
        strokes: clean.map(cloneDelta),
        totalPages: data && finite(data.totalPages) ? data.totalPages : ordered.length,
      });
      return result;
    });
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return function () {};
    listeners.push(listener);
    return function () {
      var index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    };
  }

  window.MathifyCanvasStore = {
    init: init,
    pages: pages,
    current: current,
    setCurrent: setCurrent,
    findPage: findPage,
    addPage: addPage,
    appendStrokes: appendStrokes,
    subscribe: subscribe,
  };
})();
