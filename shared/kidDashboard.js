/* Trainer-side kid dashboard mirror renderer.
   It renders only the safe DTO from /api/trainer/sessions/:id/kid-view. Values
   are masked by default for screen sharing; commercial and identifying fields
   are already absent from the server payload. */
(function () {
  'use strict';

  var MASKED = 'Hidden while sharing';
  var NOT_SHARED = 'Not shared with trainers';
  var state = {
    root: null,
    nav: null,
    body: null,
    mask: null,
    status: null,
    view: null,
    section: 'home',
    masked: true,
    onGuide: null,
    onClose: null,
  };

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function valueRow(label, actual, alwaysHidden) {
    var row = node('div', 'kid-mirror-row');
    row.appendChild(node('span', null, label));
    var hidden = alwaysHidden || state.masked;
    row.appendChild(
      node('strong', hidden ? 'kid-mirror-hidden' : null, hidden ? MASKED : actual || '—')
    );
    return row;
  }

  function card(title) {
    var article = node('section', 'kid-mirror-card');
    if (title) article.appendChild(node('h3', null, title));
    return article;
  }

  function identityCard() {
    var view = state.view || {};
    var student = view.student || {};
    var cardEl = card('Student desk');
    var identity = node('div', 'kid-mirror-identity');
    var avatar = node('span', 'kid-mirror-avatar', state.masked ? 'S' : student.initials || 'S');
    avatar.style.background = student.avatarColor || '#2B2926';
    avatar.setAttribute('aria-hidden', 'true');
    identity.appendChild(avatar);
    var name = node('strong', null, state.masked ? 'Student' : student.username || 'Student');
    identity.appendChild(name);
    cardEl.appendChild(identity);
    var dashboard = view.dashboard || {};
    cardEl.appendChild(valueRow('Balance & pack', null, true));
    cardEl.appendChild(valueRow('Streak', dashboard.streak));
    cardEl.appendChild(valueRow('Mastery', dashboard.mastery));
    return cardEl;
  }

  function homeSection() {
    var dashboard = (state.view && state.view.dashboard) || {};
    var wrapper = node('div');
    wrapper.appendChild(identityCard());

    var next = card('Next session');
    var session = dashboard.nextSession || null;
    next.appendChild(valueRow('Title', session && session.title));
    next.appendChild(valueRow('Status', session && session.status));
    next.appendChild(valueRow('Subject', session && session.subject && session.subject.label));
    wrapper.appendChild(next);

    var totals = card('Questions');
    var counts = dashboard.questionTotals || {};
    Object.keys(counts).forEach(function (key) {
      totals.appendChild(valueRow(key.replace(/_/g, ' '), counts[key]));
    });
    wrapper.appendChild(totals);
    return wrapper;
  }

  function recordingsSection() {
    var recordings = ((state.view && state.view.dashboard) || {}).recordings || [];
    var wrapper = node('div');
    var cardEl = card('Recordings');
    var list = node('ul', 'kid-mirror-list');
    if (!recordings.length) {
      cardEl.appendChild(node('p', 'kid-mirror-hidden', 'No recordings yet'));
    }
    recordings.forEach(function (recording) {
      var item = node('li');
      item.appendChild(node('strong', null, state.masked ? MASKED : recording.title));
      item.appendChild(
        node(
          'small',
          null,
          (recording.available ? 'Ready' : 'Processing') +
            ' · ' +
            (Array.isArray(recording.chapters) ? recording.chapters.length : 0) +
            ' chapters'
        )
      );
      list.appendChild(item);
    });
    cardEl.appendChild(list);
    wrapper.appendChild(cardEl);
    return wrapper;
  }

  function masterySection() {
    var rows = ((state.view && state.view.dashboard) || {}).masteryPractice || [];
    var cardEl = card('Self practice');
    rows.forEach(function (row) {
      cardEl.appendChild(valueRow(row.title || 'Practice', row.progress));
    });
    cardEl.appendChild(
      node('small', 'kid-mirror-hidden', '10 at a time · 80 per topic · +15% each round')
    );
    var wrapper = node('div');
    wrapper.appendChild(cardEl);
    return wrapper;
  }

  function reportsSection() {
    var dashboard = (state.view && state.view.dashboard) || {};
    var cardEl = card('Rewards');
    cardEl.appendChild(valueRow('Trophy points', dashboard.trophyPoints));
    var badges = dashboard.badges || [];
    if (Array.isArray(badges)) {
      badges.forEach(function (badge) {
        cardEl.appendChild(valueRow(badge.label || badge.name || 'Badge', badge.points));
      });
    }
    var wrapper = node('div');
    wrapper.appendChild(cardEl);
    return wrapper;
  }

  function scheduleSection() {
    var session = ((state.view && state.view.dashboard) || {}).nextSession || null;
    var cardEl = card('Schedule');
    cardEl.appendChild(valueRow('Class', session && session.title));
    cardEl.appendChild(valueRow('Live status', session && session.status));
    cardEl.appendChild(valueRow('Teacher', session && session.trainer && session.trainer.username));
    var wrapper = node('div');
    wrapper.appendChild(cardEl);
    return wrapper;
  }

  var RENDERERS = {
    home: homeSection,
    recordings: recordingsSection,
    mastery: masterySection,
    reports: reportsSection,
    schedule: scheduleSection,
  };

  function renderNav() {
    if (!state.nav) return;
    state.nav.textContent = '';
    var sections = (state.view && state.view.sections) || [];
    sections.forEach(function (section) {
      var button = node('button', null, section.label);
      button.type = 'button';
      button.setAttribute('data-kid-section', section.key);
      if (section.key === state.section) button.setAttribute('aria-current', 'page');
      button.addEventListener('click', function () {
        state.section = section.key;
        render();
        if (typeof state.onGuide === 'function') {
          state.onGuide({ action: 'navigate', section: section.key });
        }
      });
      state.nav.appendChild(button);
    });
  }

  function render() {
    if (!state.body) return;
    state.body.textContent = '';
    var renderer = RENDERERS[state.section] || homeSection;
    state.body.appendChild(renderer());
    renderNav();
  }

  function setView(view) {
    state.view = view || null;
    if (state.status) {
      state.status.textContent = view ? 'Live session · values masked' : 'No live session';
    }
    render();
  }

  function mount(options) {
    var config = options || {};
    state.root = document.querySelector(config.root || '#kidMirror');
    if (!state.root) return null;
    state.nav = state.root.querySelector(config.nav || '#kidMirrorNav');
    state.body = state.root.querySelector(config.body || '#kidMirrorBody');
    state.mask = state.root.querySelector(config.mask || '#kidMirrorMask');
    state.status = state.root.querySelector(config.status || '#kidMirrorStatus');
    state.onGuide = config.onGuide || null;
    state.onClose = config.onClose || null;
    state.masked = state.mask ? state.mask.checked !== false : true;
    if (state.mask) {
      state.mask.addEventListener('change', function () {
        state.masked = state.mask.checked !== false;
        if (state.status) {
          state.status.textContent = state.masked
            ? 'Live session · values masked'
            : 'Live session · safe values shown';
        }
        render();
      });
    }
    var close = state.root.querySelector(config.close || '#kidMirrorClose');
    if (close) {
      close.addEventListener('click', function () {
        state.root.hidden = true;
        if (typeof state.onClose === 'function') state.onClose();
      });
    }
    render();
    return api;
  }

  var api = {
    mount: mount,
    setView: setView,
    setSection: function (section) {
      state.section = section || 'home';
      render();
    },
    setMasked: function (masked) {
      state.masked = Boolean(masked);
      if (state.mask) state.mask.checked = state.masked;
      render();
    },
    open: function () {
      if (state.root) state.root.hidden = false;
    },
    close: function () {
      if (state.root) state.root.hidden = true;
    },
    isOpen: function () {
      return Boolean(state.root && !state.root.hidden);
    },
  };

  window.MathifyKidDashboard = api;
})();
