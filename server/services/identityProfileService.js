/* Server-owned class identity for every signed-in profile.
 *
 * A display name (free text, duplicates allowed), one built-in colour avatar
 * and an optional private uploaded picture travel with the account. Live mode
 * keeps picture bytes in the private Supabase Storage bucket `profile-images`;
 * only metadata lives on the service-only user record. Mock mode keeps bytes in
 * the same record so deterministic tests never contact a provider. No contact
 * detail, pay field or permanent public image URL is ever returned. */
const crypto = require('crypto');
const config = require('../config');
const db = require('../db');

const BUCKET = 'profile-images';
const MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_BYTES = 1024 * 1024;
const MAX_USERNAME = 32;

/* Built-ins are ids, not browser-authored HTML. The browser only reads these
   colours; it never supplies an arbitrary avatar URL or inline style. */
const AVATARS = [
  { id: 'coral', label: 'Coral', color: '#F47564' },
  { id: 'teal', label: 'Teal', color: '#2F8F83' },
  { id: 'ink', label: 'Ink', color: '#2B2926' },
  { id: 'blue', label: 'Blue', color: '#4666A6' },
  { id: 'violet', label: 'Violet', color: '#7B5EA7' },
  { id: 'gold', label: 'Gold', color: '#B8862A' },
  { id: 'sage', label: 'Sage', color: '#6F8F6A' },
  { id: 'paper', label: 'Paper', color: '#E7E1D4' },
];

const DEFAULT_USERNAME = {
  founder: 'Founder',
  relationship_manager: 'RM',
  trainer: 'Leader',
  student: 'smarty',
  parent: 'Parent',
  planner_agent: 'Planner',
};

const DEFAULT_AVATAR = {
  founder: 'ink',
  relationship_manager: 'violet',
  trainer: 'coral',
  student: 'teal',
  parent: 'blue',
  planner_agent: 'sage',
};

function fail(code, message, status) {
  const error = new Error(message);
  error.code = code;
  error.status = status || 422;
  throw error;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function roleOf(user) {
  return String((user && user.role) || '').toLowerCase();
}

function defaultUsername(user) {
  return DEFAULT_USERNAME[roleOf(user)] || 'Mathify';
}

function defaultAvatar(user) {
  return DEFAULT_AVATAR[roleOf(user)] || 'paper';
}

function avatarById(id) {
  return (
    AVATARS.find(function (avatar) {
      return avatar.id === id;
    }) || null
  );
}

function initials(username) {
  const clean = String(username || '').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/* Free display name: duplicates are fine, login email is unchanged. Contact
   strings are refused so a profile cannot become a back-channel for phone or
   email. HTML brackets are stripped before storage and clients render text. */
function normalizeUsername(raw) {
  const clean = Array.from(String(raw == null ? '' : raw))
    .map(function (char) {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/[<>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_USERNAME);
  if (!clean) fail('DISPLAY_NAME_REQUIRED', 'Choose a class name.');
  if (/@|https?:|www\.|mailto:|tel:/i.test(clean) || /\d[\d\s-]{6,}/.test(clean)) {
    fail('DISPLAY_NAME_CONTACT', 'Do not put contact details in a class name.');
  }
  return clean;
}

function normalizeAvatar(raw, user) {
  const id = text(raw) || defaultAvatar(user);
  if (!avatarById(id)) fail('AVATAR_NOT_ALLOWED', 'Choose one of the built-in avatars.');
  return id;
}

/* Older accounts get their first-login defaults here rather than in a client
   write, so the leader/student names are server-assigned even on first class. */
async function ensure(user) {
  if (!user || !user.id) return user;
  const needs =
    !text(user.username) ||
    !avatarById(user.avatarId) ||
    user.profileSetupAcknowledgedAt === undefined;
  if (!needs) return user;
  const updated = await db.updateUser(user.id, function (current) {
    if (!text(current.username)) current.username = defaultUsername(current);
    if (!avatarById(current.avatarId)) current.avatarId = defaultAvatar(current);
    if (current.profileSetupAcknowledgedAt === undefined) {
      current.profileSetupAcknowledgedAt = null;
    }
    if (current.profilePicture === undefined) current.profilePicture = null;
    return current;
  });
  return updated || user;
}

function publicView(user) {
  if (!user) return null;
  const username = text(user.username) || defaultUsername(user);
  const avatar = avatarById(user.avatarId) || avatarById(defaultAvatar(user));
  const picture = user.profilePicture || null;
  return {
    username: username,
    avatarId: avatar.id,
    avatarColor: avatar.color,
    avatarLabel: avatar.label,
    initials: initials(username),
    hasProfilePicture: Boolean(picture && picture.id),
    photoUrl: picture && picture.id ? '/api/profile/photo' : null,
    profileSetupAcknowledgedAt: user.profileSetupAcknowledgedAt || null,
    avatars: AVATARS.map(function (item) {
      return { id: item.id, label: item.label, color: item.color };
    }),
  };
}

/* Cross-role session payload. This is deliberately tiny: no user id, email,
   phone, title, pay or storage path. The camera deck derives the role-scoped
   photo route from the verified session and the participant role. */
function participantView(user) {
  if (!user) return null;
  const view = publicView(user);
  return {
    name: text(user.name) || view.username,
    username: view.username,
    avatarId: view.avatarId,
    avatarColor: view.avatarColor,
    initials: view.initials,
    hasProfilePicture: view.hasProfilePicture,
  };
}

async function update(userId, input) {
  const body = input || {};
  const hasName = Object.prototype.hasOwnProperty.call(body, 'username');
  const hasAvatar = Object.prototype.hasOwnProperty.call(body, 'avatarId');
  if (!hasName && !hasAvatar) fail('PROFILE_FIELDS_REQUIRED', 'Choose a name or an avatar.');
  const current = await db.findUserById(userId);
  if (!current) fail('PROFILE_NOT_FOUND', 'Profile not found.', 404);
  const nextName = hasName
    ? normalizeUsername(body.username)
    : current.username || defaultUsername(current);
  const nextAvatar = hasAvatar
    ? normalizeAvatar(body.avatarId, current)
    : current.avatarId || defaultAvatar(current);
  const updated = await db.updateUser(userId, function (row) {
    row.username = nextName;
    row.avatarId = nextAvatar;
    row.profileUpdatedAt = new Date().toISOString();
    return row;
  });
  return publicView(updated || current);
}

async function acknowledgeSetup(userId) {
  const updated = await db.updateUser(userId, function (row) {
    if (!row.profileSetupAcknowledgedAt) {
      row.profileSetupAcknowledgedAt = new Date().toISOString();
    }
    return row;
  });
  return publicView(updated);
}

function decode(data, declaredMime) {
  const raw = text(data);
  const match = raw.match(/^data:([^;,]+);base64,(.+)$/);
  const mime = match ? match[1] : declaredMime;
  const encoded = match ? match[2] : raw;
  if (!mime || MIME_TYPES.indexOf(mime) === -1) {
    fail('PROFILE_IMAGE_MIME', 'Use a PNG, JPEG, WebP or GIF image.');
  }
  if (!encoded || !/^[A-Za-z0-9+/=\s]+$/.test(encoded)) {
    fail('PROFILE_IMAGE_DATA', 'That picture is not valid base64 data.');
  }
  const buffer = Buffer.from(encoded.replace(/\s/g, ''), 'base64');
  if (!buffer.length || buffer.length > MAX_BYTES) {
    fail('PROFILE_IMAGE_SIZE', 'Profile pictures must be 1 MB or smaller.');
  }
  const isPng = buffer.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const isJpeg = buffer.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const isWebp =
    buffer.length > 12 &&
    buffer.slice(0, 4).toString() === 'RIFF' &&
    buffer.slice(8, 12).toString() === 'WEBP';
  const isGif = buffer.slice(0, 3).toString().toUpperCase() === 'GIF';
  if (
    (mime === 'image/png' && !isPng) ||
    (mime === 'image/jpeg' && !isJpeg) ||
    (mime === 'image/webp' && !isWebp) ||
    (mime === 'image/gif' && !isGif)
  ) {
    fail('PROFILE_IMAGE_MISMATCH', 'The file content does not match its image type.');
  }
  return { mime: mime, buffer: buffer };
}

function safeName(value) {
  const clean = text(value)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || 'avatar';
}

function storageUrl(storagePath) {
  const encoded = String(storagePath).split('/').map(encodeURIComponent).join('/');
  return (
    String(config.supabase.url).replace(/\/$/, '') + '/storage/v1/object/' + BUCKET + '/' + encoded
  );
}

function storageHeaders(extra) {
  return Object.assign(
    {
      apikey: config.supabase.secretKey,
      Authorization: 'Bearer ' + config.supabase.secretKey,
    },
    extra || {}
  );
}

async function uploadToStorage(storagePath, decoded) {
  if (!config.supabaseConfigured) {
    fail('PROFILE_STORAGE_NOT_CONFIGURED', 'Supabase Storage is not configured.', 503);
  }
  const response = await fetch(storageUrl(storagePath), {
    method: 'POST',
    headers: storageHeaders({
      'Content-Type': decoded.mime,
      'Cache-Control': 'private, no-store',
      'x-upsert': 'false',
    }),
    body: decoded.buffer,
  });
  if (!response.ok) {
    fail(
      response.status === 404 ? 'PROFILE_STORAGE_BUCKET_MISSING' : 'PROFILE_STORAGE_UPLOAD_FAILED',
      'Private profile upload failed. Ensure the private ' + BUCKET + ' bucket exists.',
      502
    );
  }
}

async function deleteFromStorage(storagePath) {
  if (!config.supabaseConfigured) return;
  try {
    await fetch(storageUrl(storagePath), { method: 'DELETE', headers: storageHeaders() });
  } catch (error) {
    /* Clearing the account reference is still authoritative; stale private
       objects are invisible to browsers and can be reaped by an operator. */
  }
}

async function uploadPicture(userId, input) {
  const body = input || {};
  const decoded = decode(body.data || body.base64, text(body.mimeType));
  const id = 'profileimg_' + crypto.randomUUID();
  const previous = await db.findUserById(userId);
  const storagePath =
    config.databaseMode === 'supabase' && config.supabaseConfigured
      ? userId + '/' + id + '-' + safeName(body.fileName || body.name)
      : null;
  if (storagePath) await uploadToStorage(storagePath, decoded);
  const picture = {
    id: id,
    fileName: safeName(body.fileName || body.name),
    mimeType: decoded.mime,
    size: decoded.buffer.length,
    ref: storagePath || id,
    storagePath: storagePath,
    bytes: storagePath ? null : decoded.buffer.toString('base64'),
    uploadedAt: new Date().toISOString(),
  };
  const updated = await db.updateUser(userId, function (row) {
    row.profilePicture = picture;
    row.profileUpdatedAt = new Date().toISOString();
    return row;
  });
  if (
    previous &&
    previous.profilePicture &&
    previous.profilePicture.storagePath &&
    previous.profilePicture.storagePath !== storagePath
  ) {
    await deleteFromStorage(previous.profilePicture.storagePath);
  }
  return publicView(updated || previous);
}

async function clearPicture(userId) {
  const previous = await db.findUserById(userId);
  if (previous && previous.profilePicture && previous.profilePicture.storagePath) {
    await deleteFromStorage(previous.profilePicture.storagePath);
  }
  const updated = await db.updateUser(userId, function (row) {
    row.profilePicture = null;
    row.profileUpdatedAt = new Date().toISOString();
    return row;
  });
  return publicView(updated || previous);
}

async function readPicture(userOrId) {
  const user = typeof userOrId === 'string' ? await db.findUserById(userOrId) : userOrId;
  const picture = user && user.profilePicture;
  if (!picture || !picture.id) return null;
  if (picture.storagePath) {
    if (!config.supabaseConfigured) {
      fail('PROFILE_STORAGE_NOT_CONFIGURED', 'Supabase Storage is not configured.', 503);
    }
    const response = await fetch(storageUrl(picture.storagePath), { headers: storageHeaders() });
    if (!response.ok) fail('PROFILE_STORAGE_READ_FAILED', 'Private profile read failed.', 502);
    return { mimeType: picture.mimeType, buffer: Buffer.from(await response.arrayBuffer()) };
  }
  return {
    mimeType: picture.mimeType,
    buffer: Buffer.from(String(picture.bytes || ''), 'base64'),
  };
}

module.exports = {
  BUCKET: BUCKET,
  AVATARS: AVATARS,
  DEFAULT_USERNAME: DEFAULT_USERNAME,
  MAX_BYTES: MAX_BYTES,
  ensure: ensure,
  publicView: publicView,
  participantView: participantView,
  update: update,
  acknowledgeSetup: acknowledgeSetup,
  uploadPicture: uploadPicture,
  clearPicture: clearPicture,
  readPicture: readPicture,
  normalizeUsername: normalizeUsername,
  normalizeAvatar: normalizeAvatar,
  initials: initials,
};
