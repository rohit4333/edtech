/* Shared class-identity editor.
   Reads the server-owned profile from /api/profile/me and never invents a name
   locally. Self edits come from My Profile or from the signed-in person's own
   camera-deck name/avatar. Peer deck clicks open a read-only identity card. */
(function () {
  'use strict';

  var BASE = window.MATHIFY_API_BASE || '/api';
  var TOKEN_KEYS = [
    'mathify.student.token',
    'mathify.classroom.token.student',
    'mathify.trainer.token',
    'mathify.classroom.token.trainer',
    'mathify.parent.token',
    'mathify.rm.token',
    'mathify.classroom.token.relationship_manager',
    'mathify.classroom.token.founder',
    'mathify.planner.token',
    'mathify.classroom.token.planner_agent',
  ];

  function injectStyles() {
    if (document.querySelector('link[data-mathify-profile-identity]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/shared/profileIdentity.css';
    link.setAttribute('data-mathify-profile-identity', 'true');
    document.head.appendChild(link);
  }

  /* The existing avatar button opens the password popover. Add a separate
     identity entry there instead of taking over that button, so password and
     logout flows keep working on every desk. */
  function injectProfileEntry() {
    var panel = document.getElementById('profilePanel');
    if (!panel || document.getElementById('identityEditBtn')) return;
    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'identityEditBtn';
    button.className = 'profile-identity-toggle';
    button.textContent = 'Edit class identity';
    var before = panel.querySelector('#changePasswordBtn') || panel.querySelector('#logoutBtn');
    panel.insertBefore(button, before || null);
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      showEditor();
    });
  }

  function token() {
    for (var i = 0; i < TOKEN_KEYS.length; i += 1) {
      try {
        var value = window.localStorage.getItem(TOKEN_KEYS[i]);
        if (value) return value;
      } catch (error) {
        /* private mode */
      }
    }
    return null;
  }

  function request(path, options) {
    var opts = options || {};
    var value = token();
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (value) headers.Authorization = 'Bearer ' + value;
    return fetch(BASE + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (error) {
          /* binary */
        }
        if (!response.ok) {
          var problem = new Error((data && data.message) || 'That profile change was refused.');
          problem.code = data && data.error;
          throw problem;
        }
        return data;
      });
    });
  }

  function byId(id) {
    return document.getElementById(id);
  }
  function text(node, value) {
    if (node) node.textContent = String(value == null ? '' : value);
  }
  function colour(node, value) {
    if (node && node.style) node.style.backgroundColor = value;
  }

  var current = null;
  var selectedAvatar = null;
  var pendingClear = false;
  var modal = null;
  var mode = 'editor';

  function avatarFor(profile, id) {
    var choices = (profile && profile.avatars) || [];
    for (var i = 0; i < choices.length; i += 1) {
      if (choices[i].id === id) return choices[i];
    }
    return { id: 'paper', label: 'Paper', color: '#E7E1D4' };
  }

  function build() {
    if (modal) return modal;
    modal = document.createElement('div');
    modal.className = 'identity-modal';
    modal.hidden = true;
    modal.innerHTML =
      '<div class="identity-dialog" role="dialog" aria-modal="true" aria-labelledby="identityTitle">' +
      '<button type="button" class="identity-close" id="identityClose" aria-label="Close profile">×</button>' +
      '<h2 id="identityTitle">Your class profile</h2>' +
      '<p id="identityIntro"></p>' +
      '<div id="identityWelcomeActions" class="identity-actions" hidden>' +
      '<button type="button" id="identityLooksGood" class="identity-save">Looks good</button>' +
      '<button type="button" id="identityChangeNow">Change it now</button>' +
      '</div>' +
      '<div id="identityEditor">' +
      '<div class="identity-preview-row">' +
      '<div class="identity-preview" id="identityPreview"><span id="identityPreviewInitials">?</span></div>' +
      '<div class="identity-preview-copy"><strong id="identityPreviewName"></strong>' +
      '<span>Shown on your camera feed and in class.</span></div>' +
      '</div>' +
      '<label class="identity-field">Class name' +
      '<input type="text" id="identityName" maxlength="32" autocomplete="off" />' +
      '</label>' +
      '<span class="identity-field">Choose an avatar</span>' +
      '<div class="identity-avatars" id="identityAvatars"></div>' +
      '<label class="identity-field">Upload a profile picture (optional)' +
      '<input type="file" id="identityFile" accept="image/png,image/jpeg,image/webp,image/gif" />' +
      '</label>' +
      '<div class="identity-actions">' +
      '<button type="button" class="identity-save" id="identitySave">Save profile</button>' +
      '<button type="button" id="identityClear" hidden>Remove picture</button>' +
      '</div>' +
      '</div>' +
      '<div id="identityPeerCard" hidden>' +
      '<div class="identity-preview-row">' +
      '<div class="identity-preview" id="identityPeerPreview"><span id="identityPeerInitials">?</span></div>' +
      '<div class="identity-preview-copy"><strong id="identityPeerName"></strong>' +
      '<span>Class identity · no contact details shared.</span></div>' +
      '</div>' +
      '<div class="identity-actions"><button type="button" id="identityEditMine">Edit my profile</button></div>' +
      '</div>' +
      '<div class="identity-status" id="identityStatus" role="status" aria-live="polite"></div>' +
      '</div>';
    document.body.appendChild(modal);

    byId('identityClose').addEventListener('click', close);
    modal.addEventListener('click', function (event) {
      if (event.target === modal) close();
    });
    byId('identityLooksGood').addEventListener('click', function () {
      request('/profile/setup-ack', { method: 'POST', body: {} })
        .then(function (data) {
          applyProfile(data.profile);
          close();
        })
        .catch(report);
    });
    byId('identityChangeNow').addEventListener('click', function () {
      showEditor();
    });
    byId('identityEditMine').addEventListener('click', function () {
      showEditor();
    });
    byId('identitySave').addEventListener('click', save);
    byId('identityClear').addEventListener('click', function () {
      pendingClear = true;
      byId('identityFile').value = '';
      renderPreview();
      say('Picture will be removed when you save.');
    });
    byId('identityFile').addEventListener('change', function () {
      pendingClear = false;
      renderPreview();
    });
    byId('identityName').addEventListener('input', renderPreview);
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && modal && !modal.hidden) close();
    });
    return modal;
  }

  function say(message, kind) {
    var status = byId('identityStatus');
    if (!status) return;
    status.textContent = message || '';
    status.className = 'identity-status ' + (kind || '');
  }

  function report(error) {
    say((error && error.message) || 'That change could not be saved.', 'error');
  }

  function close() {
    build().hidden = true;
  }

  function open() {
    build().hidden = false;
    var first = byId('identityName');
    if (first && !byId('identityEditor').hidden) first.focus();
  }

  function showWelcome() {
    mode = 'welcome';
    text(byId('identityTitle'), 'Your class identity is ready');
    text(
      byId('identityIntro'),
      'Your name and avatar are set for the camera deck. You can change them any time from My Profile, or by clicking your name or avatar in the camera feed.'
    );
    byId('identityEditor').hidden = true;
    byId('identityPeerCard').hidden = true;
    byId('identityWelcomeActions').hidden = false;
    say('');
    open();
  }

  function showEditor() {
    mode = 'editor';
    if (!current) return showWelcome();
    byId('identityWelcomeActions').hidden = true;
    byId('identityPeerCard').hidden = true;
    byId('identityEditor').hidden = false;
    text(byId('identityTitle'), 'Your class profile');
    text(
      byId('identityIntro'),
      'A free display name and built-in avatar. Duplicates are fine; your sign-in email never changes.'
    );
    byId('identityName').value = current.username || '';
    selectedAvatar = current.avatarId;
    pendingClear = false;
    byId('identityFile').value = '';
    byId('identityClear').hidden = !current.hasProfilePicture;
    renderAvatarOptions();
    renderPreview();
    say('');
    open();
  }

  function showPeer(node) {
    mode = 'peer';
    var tile = node && node.closest ? node.closest('[data-profile-peer-tile]') : null;
    var labelNode = tile
      ? tile.querySelector('[data-profile-peer-label]')
      : node && node.parentNode && node.parentNode.querySelector
        ? node.parentNode.querySelector('[data-profile-peer-label]')
        : null;
    var initialsNode = tile ? tile.querySelector('[data-profile-peer-initials]') : null;
    var photoNode = tile ? tile.querySelector('[data-profile-peer-photo]') : null;
    var label = (labelNode && labelNode.textContent) || 'Class member';
    var initials =
      (initialsNode && initialsNode.textContent) || String(label).slice(0, 2).toUpperCase();
    var colourValue = initialsNode ? initialsNode.style.backgroundColor : '';
    byId('identityWelcomeActions').hidden = true;
    byId('identityEditor').hidden = true;
    byId('identityPeerCard').hidden = false;
    text(byId('identityTitle'), 'Class identity');
    text(
      byId('identityIntro'),
      'This is the name and avatar used in the live class. Contact details are never shared here.'
    );
    text(byId('identityPeerName'), label);
    text(byId('identityPeerInitials'), initials);
    colour(byId('identityPeerPreview'), colourValue || '#6F8F6A');
    var preview = byId('identityPeerPreview');
    var old = preview.querySelector('img');
    if (old) old.remove();
    if (photoNode && photoNode.getAttribute('src') && !photoNode.hidden) {
      var image = document.createElement('img');
      image.src = photoNode.getAttribute('src');
      image.alt = '';
      preview.appendChild(image);
    }
    say('');
    open();
  }

  function renderAvatarOptions() {
    var mount = byId('identityAvatars');
    if (!mount || !current) return;
    mount.textContent = '';
    (current.avatars || []).forEach(function (avatar) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'identity-avatar-option';
      button.setAttribute('aria-pressed', String(avatar.id === selectedAvatar));
      button.setAttribute('aria-label', avatar.label + ' avatar');
      button.setAttribute('data-avatar-id', avatar.id);
      var swatch = document.createElement('span');
      swatch.className = 'identity-avatar-swatch';
      swatch.style.backgroundColor = avatar.color;
      swatch.textContent = avatar.label.slice(0, 2).toUpperCase();
      button.appendChild(swatch);
      button.addEventListener('click', function () {
        selectedAvatar = avatar.id;
        renderAvatarOptions();
        renderPreview();
      });
      mount.appendChild(button);
    });
  }

  function renderPreview() {
    if (!current) return;
    var name = byId('identityName') ? byId('identityName').value.trim() : current.username;
    var initials = name ? String(name).trim().slice(0, 2).toUpperCase() : current.initials;
    var avatar = avatarFor(current, selectedAvatar);
    var preview = byId('identityPreview');
    colour(preview, avatar.color);
    text(byId('identityPreviewName'), name || current.username);
    var file = byId('identityFile');
    var hasFile = Boolean(file && file.files && file.files[0]);
    var old = preview.querySelector('img');
    if (old) old.remove();
    text(byId('identityPreviewInitials'), initials);
    byId('identityPreviewInitials').hidden =
      hasFile || (!pendingClear && current.hasProfilePicture);
    if (hasFile) {
      var reader = new FileReader();
      reader.onload = function () {
        var image = document.createElement('img');
        image.src = String(reader.result);
        image.alt = '';
        preview.appendChild(image);
      };
      reader.readAsDataURL(file.files[0]);
    } else if (!pendingClear && current.hasProfilePicture) {
      var picture = document.createElement('img');
      picture.src = BASE + '/profile/photo?c=' + Date.now();
      picture.alt = '';
      preview.appendChild(picture);
    }
  }

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        resolve(String(reader.result));
      };
      reader.onerror = function () {
        reject(new Error('That picture could not be read.'));
      };
      reader.readAsDataURL(file);
    });
  }

  function save() {
    if (!current) return;
    var saveButton = byId('identitySave');
    saveButton.disabled = true;
    say('Saving profile…');
    var file = byId('identityFile');
    var chosen = file && file.files && file.files[0] ? file.files[0] : null;
    var chain = Promise.resolve();
    if (chosen) {
      chain = chain
        .then(function () {
          return readFile(chosen);
        })
        .then(function (data) {
          return request('/profile/picture', {
            method: 'POST',
            body: { data: data, mimeType: chosen.type, fileName: chosen.name },
          });
        });
    } else if (pendingClear) {
      chain = chain.then(function () {
        return request('/profile/picture', { method: 'DELETE' });
      });
    }
    chain
      .then(function () {
        return request('/profile', {
          method: 'PATCH',
          body: { username: byId('identityName').value, avatarId: selectedAvatar },
        });
      })
      .then(function (data) {
        return request('/profile/setup-ack', { method: 'POST', body: {} }).then(function () {
          return data;
        });
      })
      .then(function (data) {
        applyProfile(data.profile);
        say('Profile saved.', 'saved');
        window.setTimeout(close, 500);
      })
      .catch(report)
      .then(function () {
        saveButton.disabled = false;
      });
  }

  function applyProfile(profile) {
    if (!profile) return;
    current = profile;
    window.MATHIFY_PROFILE = profile;
    var button = byId('profileBtn');
    if (button) {
      var old = button.querySelector('img');
      if (old) old.remove();
      text(button, profile.initials);
      if (profile.hasProfilePicture) {
        var image = document.createElement('img');
        image.className = 'identity-deck-img';
        image.src = BASE + '/profile/photo?c=' + Date.now();
        image.alt = '';
        button.appendChild(image);
      }
      button.setAttribute('aria-label', (profile.username || 'Profile') + ' — open profile');
    }
    text(byId('profileName'), profile.username);

    document.querySelectorAll('[data-profile-self-label]').forEach(function (node) {
      text(node, profile.username);
    });
    document.querySelectorAll('[data-profile-self-initials]').forEach(function (node) {
      text(node, profile.initials);
      colour(node, profile.avatarColor);
    });
    document.querySelectorAll('[data-profile-self-photo]').forEach(function (node) {
      node.hidden = !profile.hasProfilePicture;
      if (profile.hasProfilePicture) node.src = BASE + '/profile/photo?c=' + Date.now();
    });

    if (window.dispatchEvent && typeof window.CustomEvent === 'function') {
      window.dispatchEvent(new window.CustomEvent('mathify:profile', { detail: profile }));
    }
  }

  /* Camera surfaces call this with the safe participant DTO from /state. */
  function applyParticipant(config) {
    var options = config || {};
    var participant = options.participant;
    if (!participant) return;
    var label = participant.username || participant.name || 'Class member';
    if (options.labelNode) text(options.labelNode, label);
    if (options.initialsNode) {
      text(options.initialsNode, participant.initials || label.slice(0, 2).toUpperCase());
      colour(options.initialsNode, participant.avatarColor || '#6F8F6A');
    }
    if (options.photoNode) {
      options.photoNode.hidden = !participant.hasProfilePicture;
      if (participant.hasProfilePicture && options.sessionId && options.role) {
        options.photoNode.src =
          BASE +
          '/sessions/' +
          encodeURIComponent(options.sessionId) +
          '/participants/' +
          encodeURIComponent(options.role) +
          '/photo?c=' +
          Date.now();
      }
    }
  }

  document.addEventListener('click', function (event) {
    var trigger =
      event.target && event.target.closest ? event.target.closest('[data-profile-identity]') : null;
    if (trigger) {
      event.preventDefault();
      if (trigger.getAttribute('data-profile-identity') === 'peer') showPeer(trigger);
      else showEditor();
    }
  });

  injectStyles();
  injectProfileEntry();
  if (token()) {
    request('/profile/me')
      .then(function (data) {
        applyProfile(data && data.profile);
        if (current && !current.profileSetupAcknowledgedAt) showWelcome();
      })
      .catch(function () {
        /* cached desks keep working without profile edits */
      });
  }

  window.mathifyIdentity = {
    profile: function () {
      return current;
    },
    openEditor: showEditor,
    applyParticipant: applyParticipant,
    request: request,
  };
})();
