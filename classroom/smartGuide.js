/* Mathify Smart Guide — trainer/founder-only reading surface for the unified
 * infinite canvas. The browser never authors planner content here: it reads the
 * server facade and writes only a step pointer or a completion flag. */
(function () {
  'use strict';

  var MAX_TEXT = 4000;
  var MAX_NARRATIVE = 8000;
  var MAX_ROWS = 120;

  var currentSessionId = null;
  var listening = false;
  var refreshVersion = 0;

  function warn(message, error) {
    if (typeof console === 'undefined' || !console.warn) return;
    var detail = error && error.message ? String(error.message) : '';
    console.warn('[mathify] smart guide: ' + message + (detail ? ' · ' + detail : ''));
  }

  function byId(id) {
    if (typeof document === 'undefined' || !document || !document.getElementById) return null;
    return document.getElementById(id) || null;
  }

  function pickId(ids) {
    for (var index = 0; index < ids.length; index += 1) {
      var found = byId(ids[index]);
      if (found) return found;
    }
    return null;
  }

  function safeText(value, limit) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'number') {
      if (!isFinite(value)) return '';
      value = String(value);
    }
    if (typeof value !== 'string') return '';
    var max = typeof limit === 'number' && limit > 0 ? limit : MAX_TEXT;
    var clean = '';
    for (var index = 0; index < value.length; index += 1) {
      var code = value.charCodeAt(index);
      clean += code < 32 || code === 127 ? ' ' : value.charAt(index);
    }
    return clean.trim().slice(0, max);
  }

  function firstString() {
    for (var index = 0; index < arguments.length; index += 1) {
      var text = safeText(arguments[index]);
      if (text) return text;
    }
    return '';
  }

  function firstFinite() {
    for (var index = 0; index < arguments.length; index += 1) {
      var value = arguments[index];
      if (value === undefined || value === null || value === '' || typeof value === 'boolean') {
        continue;
      }
      var number = Number(value);
      if (isFinite(number)) return number;
    }
    return null;
  }

  function firstArray() {
    for (var index = 0; index < arguments.length; index += 1) {
      if (Array.isArray(arguments[index])) return arguments[index];
    }
    return null;
  }

  /* Remove only generated nodes. An existing element that carries an id is
     kept, so another classroom module can still find its own mount point. */
  function clearNonIdChildren(element) {
    if (!element || !element.childNodes) return;
    var nodes = Array.prototype.slice.call(element.childNodes);
    for (var index = 0; index < nodes.length; index += 1) {
      var node = nodes[index];
      if (node.nodeType === 1 && node.id) continue;
      element.removeChild(node);
    }
  }

  function setSafeText(element, value, limit) {
    if (!element || !document || !document.createTextNode) return;
    clearNonIdChildren(element);
    element.appendChild(document.createTextNode(safeText(value, limit)));
  }

  function isSafeImage(value) {
    if (typeof value !== 'string') return false;
    var image = value.trim();
    if (!image || image.length > 200000) return false;
    return /^(?:https?:\/\/[^\s"'<>]+|\/[^/\s][^\s"'<>]*|data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+)$/i.test(
      image
    );
  }

  /* A strict copy list. Nothing outside these three keys can leave this
     function, so no content or scoring field reaches the board. */
  function cleanQuestion(question) {
    var clean = {};
    if (question.id !== undefined && question.id !== null) {
      clean.id = safeText(question.id, 120);
    }
    if (typeof question.stem === 'string') {
      clean.stem = safeText(question.stem, MAX_TEXT);
    }
    if (isSafeImage(question.image)) clean.image = question.image.trim();
    return clean;
  }

  function canAct() {
    var user = window.MATHIFY_USER;
    if (user && String(user.role || '').toLowerCase() === 'student') return false;

    var api = window.mathifyClassroomApi;
    if (api && typeof api.viewerRole === 'function') {
      try {
        if (String(api.viewerRole() || '').toLowerCase() === 'student') return false;
      } catch (error) {
        /* An unavailable identity is not proof of a student viewer. */
      }
    }

    try {
      var search = window.location && window.location.search ? String(window.location.search) : '';
      if (/[?&](?:view|role)=student(?:&|$)/i.test(search)) return false;
    } catch (error) {
      /* Location may be absent in a non-browser harness. */
    }

    var guide = byId('trainerGuide');
    if (guide && guide.hidden === true) return false;
    return true;
  }

  function eventSessionId(detail) {
    if (!detail || typeof detail !== 'object') return null;
    var candidates = [
      detail.sessionId,
      detail.session_id,
      detail.session,
      detail.payload && detail.payload.sessionId,
      detail.payload && detail.payload.session_id,
      detail.payload && detail.payload.session,
      detail.data && detail.data.sessionId,
      detail.data && detail.data.session_id,
      detail.data && detail.data.session,
    ];
    for (var index = 0; index < candidates.length; index += 1) {
      var value = candidates[index];
      if (value !== undefined && value !== null && value !== '') return String(value);
    }
    return null;
  }

  function onPlannerUpdated(event) {
    var incoming = eventSessionId(event && event.detail);
    if (!incoming || currentSessionId === null || incoming !== String(currentSessionId)) return;
    refresh();
  }

  function renderIndexBar(rows) {
    var target = pickId(['guideIndexBar', 'guideConcepts']);
    if (!target || !rows) return;
    clearNonIdChildren(target);

    var shown = Math.min(rows.length, MAX_ROWS);
    for (var index = 0; index < shown; index += 1) {
      var row = rows[index];
      if (!row || typeof row !== 'object') continue;
      var step = firstString(row.step, row.position);
      var label = firstString(row.label, row.conceptName, row.concept_name);
      var current = row.current === true;
      var done = row.completed === true;

      var item = document.createElement('li');
      item.className = current ? 'sg-step is-current' : done ? 'sg-step is-completed' : 'sg-step';
      var reference = firstString(row.id, row.conceptId);
      if (reference) item.setAttribute('data-concept-id', reference);
      if (current) item.setAttribute('aria-current', 'step');

      var number = document.createElement('span');
      number.className = 'sg-step-no';
      number.textContent = step ? step + '.' : '';
      var title = document.createElement('span');
      title.className = 'sg-step-label';
      title.textContent = label;
      var state = document.createElement('span');
      state.className = 'sg-step-state';
      state.textContent = current ? 'Current' : done ? 'Completed' : '';

      item.appendChild(number);
      item.appendChild(title);
      item.appendChild(state);
      target.appendChild(item);
    }
  }

  function collectNarration(source, parts) {
    if (!source) return;
    if (typeof source === 'string' || typeof source === 'number') {
      var direct = safeText(source, MAX_NARRATIVE);
      if (direct && parts.indexOf(direct) === -1) parts.push(direct);
      return;
    }
    if (!Array.isArray(source)) return;
    for (var index = 0; index < source.length && parts.length < MAX_ROWS; index += 1) {
      var row = source[index];
      if (!row || typeof row !== 'object') continue;
      var text = firstString(row.narration, row.trainerNarration, row.trainer_narration);
      if (!text) continue;
      var name = firstString(row.conceptName, row.concept_name, row.label, 160);
      var line = name ? name + ': ' + text : text;
      if (parts.indexOf(line) === -1) parts.push(line);
    }
  }

  function renderNarrative(data, guide) {
    var target = pickId(['guideNarrative', 'guideBeatNarration', 'guideStoryThread']);
    if (!target) return;
    var parts = [];
    collectNarration(data.narration, parts);
    collectNarration(data.trainerNarration, parts);
    collectNarration(data.trainer_narration, parts);
    collectNarration(data.indexBar, parts);
    collectNarration(guide && guide.concepts, parts);
    setSafeText(target, parts.join('\n').slice(0, MAX_NARRATIVE), MAX_NARRATIVE);
  }

  function collectPractice(source, items) {
    if (!source) return;
    var list = Array.isArray(source) ? source : [source];
    for (var index = 0; index < list.length && items.length < MAX_ROWS; index += 1) {
      var entry = list[index];
      var text = '';
      if (typeof entry === 'string' || typeof entry === 'number') {
        text = safeText(entry);
      } else if (entry && typeof entry === 'object') {
        text = firstString(entry.stem, entry.label, entry.conceptName, entry.concept_name);
        var position = firstString(entry.position, entry.step);
        if (text && position) text = position + '. ' + text;
      }
      if (text && items.indexOf(text) === -1) items.push(text);
    }
  }

  function renderPractice(data, guide) {
    var target = byId('guidePractice');
    if (!target) {
      /* No fallback id is invented. Place an unlabelled list beside the
         narrative so an older layout still shows in-class practice. */
      var near = pickId(['guideNarrative', 'guideBeatNarration', 'guideStoryThread']);
      if (!near || !near.parentNode) return;
      target = document.createElement('div');
      target.className = 'sg-practice';
      near.parentNode.insertBefore(target, near.nextSibling);
    }

    var items = [];
    collectPractice(data.practice, items);
    collectPractice(data.practiceQuestions, items);
    collectPractice(guide && guide.practice, items);
    collectPractice(guide && guide.practiceQuestions, items);
    clearNonIdChildren(target);

    var tag = /^(?:OL|UL)$/.test(target.tagName || '') ? 'li' : 'p';
    for (var index = 0; index < items.length; index += 1) {
      var node = document.createElement(tag);
      node.className = 'sg-practice-item';
      node.textContent = items[index];
      target.appendChild(node);
    }
  }

  function renderProgress(data, guide) {
    var count = byId('guideSectionCount');
    var lock = byId('guideSectionLock');
    var sources = [
      data.progress,
      data.sectionProgress,
      guide && guide.progress,
      data.currentStep && data.currentStep.progress,
    ];
    var progress = null;
    for (var index = 0; index < sources.length; index += 1) {
      if (sources[index] && typeof sources[index] === 'object' && !Array.isArray(sources[index])) {
        progress = sources[index];
        break;
      }
    }

    if (!progress) {
      if (lock && lock.classList) lock.classList.remove('is-unlocked');
      return;
    }

    /* Counts come only from the server progress object. No local attempt state
       is inspected here. */
    var gained = firstFinite(progress.sectionCorrect, progress.correctCount);
    var needed = firstFinite(
      progress.sectionRequired,
      progress.minimumCorrectPerSection,
      progress.required
    );
    if (gained === null) {
      if (lock && lock.classList) lock.classList.remove('is-unlocked');
      return;
    }
    if (needed === null || needed <= 0) needed = 3;
    var complete = gained >= needed;

    setSafeText(count, gained + ' / ' + needed, 40);
    setSafeText(
      lock,
      complete
        ? 'Section complete · next section unlocked.'
        : 'Next section locked until ' +
            needed +
            ' correct responses in this section (' +
            gained +
            ' so far).',
      240
    );
    if (lock && lock.classList) {
      if (complete) lock.classList.add('is-unlocked');
      else lock.classList.remove('is-unlocked');
    }
  }

  function renderGuide(data) {
    if (!canAct() || !data || typeof data !== 'object') return;
    var guide = data.guide && typeof data.guide === 'object' ? data.guide : null;
    try {
      renderIndexBar(firstArray(data.indexBar, guide && guide.indexBar));
      renderNarrative(data, guide);
      renderPractice(data, guide);
      renderProgress(data, guide);
    } catch (error) {
      warn('guide render failed', error);
    }
  }

  function refresh() {
    if (!canAct() || currentSessionId === null) return Promise.resolve();
    var api = window.mathifyClassroomApi;
    if (!api || typeof api.getGuide !== 'function') return Promise.resolve();
    var version = ++refreshVersion;
    return Promise.resolve(api.getGuide(currentSessionId))
      .then(function (data) {
        if (version !== refreshVersion) return;
        renderGuide(data);
      })
      .catch(function (error) {
        warn('guide refresh failed', error);
      });
  }

  function selectConcept(conceptId) {
    var id = safeText(conceptId, 160);
    if (!canAct() || !id || currentSessionId === null) return Promise.resolve();
    var api = window.mathifyClassroomApi;
    if (!api || typeof api.setGuideStep !== 'function') return Promise.resolve();
    return Promise.resolve(api.setGuideStep(currentSessionId, id))
      .then(function () {
        return refresh();
      })
      .catch(function (error) {
        warn('guide step update failed', error);
      });
  }

  function completeConcept(conceptId) {
    var id = safeText(conceptId, 160);
    if (!canAct() || !id || currentSessionId === null) return Promise.resolve();
    var api = window.mathifyClassroomApi;
    if (!api || typeof api.completeGuideStep !== 'function') return Promise.resolve();
    return Promise.resolve(api.completeGuideStep(currentSessionId, id))
      .then(function () {
        return refresh();
      })
      .catch(function (error) {
        warn('guide step update failed', error);
      });
  }

  function onWrongAnswer(question) {
    if (!canAct() || !question || typeof question !== 'object') return Promise.resolve();
    var board = window.MathifyFullBoard;
    if (!board || typeof board.queueQuestionText !== 'function') return Promise.resolve();
    var clean = cleanQuestion(question);
    if (!clean.id && !clean.stem && !clean.image) return Promise.resolve();

    function queue() {
      return board.queueQuestionText(clean);
    }

    var task;
    if (typeof board.addPage === 'function' && clean.id) {
      task = Promise.resolve()
        .then(function () {
          return board.addPage(clean.id);
        })
        .then(queue, function (error) {
          warn('board page add failed', error);
          return queue();
        });
    } else {
      task = Promise.resolve().then(queue);
    }
    return task.catch(function (error) {
      warn('board question queue failed', error);
    });
  }

  function init(sessionId) {
    currentSessionId = sessionId === undefined || sessionId === null ? null : String(sessionId);
    if (!listening && window.addEventListener) {
      window.addEventListener('mathify:planner-updated', onPlannerUpdated);
      listening = true;
    }
    return refresh();
  }

  window.MathifySmartGuide = {
    init: init,
    refresh: refresh,
    selectConcept: selectConcept,
    completeConcept: completeConcept,
    onWrongAnswer: onWrongAnswer,
    renderGuide: renderGuide,
  };
})();
