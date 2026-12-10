/**
 * KickOff Manager – account & access Worker (Cloudflare Workers free plan).
 *
 * Does the few things the app must not be allowed to do by itself:
 * create login accounts, reset passwords, disable accounts, and change who belongs to /
 * administers a league. Everything else (teams, fixtures, results) the app writes directly
 * to Firestore, protected by firestore.rules.
 *
 * Settings (Worker › Settings › Variables and Secrets) – see SETUP.md:
 *   FIREBASE_PROJECT_ID   text    your Firebase project id
 *   SERVICE_ACCOUNT       secret  the service-account JSON key (whole file contents)
 *   SETUP_KEY             secret  one-time key used to create the super admin (delete afterwards)
 *   ALLOWED_ORIGINS       text    optional, defaults to https://appassets.androidplatform.net
 */

const MAX_BODY = 64 * 1024;
const USERNAME_RE = /^[a-z0-9][a-z0-9._]{2,19}$/;
const ID_RE = /^[A-Za-z0-9]{1,40}$/;
const UID_RE = /^[A-Za-z0-9]{1,128}$/;
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

class ApiError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new ApiError(status, code, message); };

/* ================================================================== entry point */

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const url = new URL(request.url);
      if (url.pathname === '/health' && request.method === 'GET') return json({ ok: true }, 200, cors);
      const m = url.pathname.match(/^\/v1\/([a-zA-Z.]+)$/);
      if (!m || request.method !== 'POST') fail(404, 'not_found');
      checkConfig(env);
      const body = await readJson(request);
      const action = ACTIONS[m[1]];
      if (!action) fail(404, 'unknown_action');
      if (m[1] === 'setup') return json(await action(env, null, body), 200, cors);
      const caller = await authenticate(request, env);
      return json(await action(env, caller, body), 200, cors);
    } catch (e) {
      if (e instanceof ApiError) return json({ error: e.code, message: e.message }, e.status, cors);
      return json({ error: 'server_error' }, 500, cors);
    }
  },
};

function json(obj, status, extra) {
  const h = new Headers({
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  });
  for (const k in (extra || {})) h.set(k, extra[k]);
  return new Response(JSON.stringify(obj), { status, headers: h });
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = String(env.ALLOWED_ORIGINS || 'https://appassets.androidplatform.net').split(',').map(s => s.trim());
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin, 'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
  };
}

function checkConfig(env) {
  if (!env.FIREBASE_PROJECT_ID || !/^[a-z0-9-]{4,40}$/.test(env.FIREBASE_PROJECT_ID) || !env.SERVICE_ACCOUNT) fail(503, 'not_configured');
}

async function readJson(request) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_BODY) fail(413, 'too_large');
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY) fail(413, 'too_large');
  if (!buf.byteLength) return {};
  let data;
  try { data = JSON.parse(new TextDecoder().decode(buf)); } catch (e) { fail(400, 'bad_json'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'bad_json');
  return data;
}

/* ================================================================== small helpers */

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, max);
}
function normUsername(v) {
  const u = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!USERNAME_RE.test(u)) fail(400, 'invalid_username', 'Usernames are 3–20 characters: letters, numbers, dot or underscore, starting with a letter or number');
  return u;
}
function needId(v, code) { if (typeof v !== 'string' || !ID_RE.test(v)) fail(400, code || 'invalid_id'); return v; }
function needUid(v) { if (typeof v !== 'string' || !UID_RE.test(v)) fail(400, 'invalid_user'); return v; }
function emailFor(env, username) { return username + '@' + env.FIREBASE_PROJECT_ID + '.firebaseapp.com'; }
function randomId(n) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const b = crypto.getRandomValues(new Uint8Array(n)); let s = '';
  for (let i = 0; i < n; i++) s += abc[b[i] % 62];
  return s;
}
function tempPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const b = crypto.getRandomValues(new Uint8Array(12)); let s = '';
  for (let i = 0; i < 12; i++) { s += abc[b[i] % 31]; if (i === 3 || i === 7) s += '-'; }
  return s; // e.g. k7m2-p9tq-4xra (temporary; must be changed at first login)
}
function b64url(bytes) {
  let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}
const enc = new TextEncoder();

/* ================================================================== caller authentication */

let jwksCache = { at: 0, keys: [] };
async function getJwks() {
  if (Date.now() - jwksCache.at < 3600_000 && jwksCache.keys.length) return jwksCache.keys;
  const r = await fetch(JWKS_URL);
  if (!r.ok) fail(503, 'auth_keys_unavailable');
  const data = await r.json();
  jwksCache = { at: Date.now(), keys: Array.isArray(data.keys) ? data.keys : [] };
  return jwksCache.keys;
}

/** Verifies a Firebase ID token (RS256, issuer/audience = this project, not expired). */
async function verifyIdToken(env, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) fail(401, 'unauthenticated');
  let header, payload;
  try { header = JSON.parse(new TextDecoder().decode(unb64url(parts[0]))); payload = JSON.parse(new TextDecoder().decode(unb64url(parts[1]))); }
  catch (e) { fail(401, 'unauthenticated'); }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') fail(401, 'unauthenticated');
  const jwk = (await getJwks()).find(k => k.kid === header.kid);
  if (!jwk) { jwksCache.at = 0; fail(401, 'unauthenticated'); }
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64url(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) fail(401, 'unauthenticated');
  const now = Math.floor(Date.now() / 1000), pid = env.FIREBASE_PROJECT_ID;
  if (payload.aud !== pid || payload.iss !== 'https://securetoken.google.com/' + pid) fail(401, 'unauthenticated');
  if (typeof payload.exp !== 'number' || payload.exp < now - 30) fail(401, 'token_expired');
  if (typeof payload.iat !== 'number' || payload.iat > now + 300) fail(401, 'unauthenticated');
  if (typeof payload.sub !== 'string' || !UID_RE.test(payload.sub)) fail(401, 'unauthenticated');
  return payload;
}

async function authenticate(request, env) {
  const h = request.headers.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) fail(401, 'unauthenticated');
  const claims = await verifyIdToken(env, h.slice(7));
  const profile = await getDoc(env, 'users/' + claims.sub);
  if (!profile) fail(403, 'no_profile');
  if (profile.disabled) fail(403, 'account_disabled');
  return { uid: claims.sub, profile, isSuper: profile.role === 'superadmin' };
}

/* ================================================================== Google APIs (service account) */

let tokenCache = { token: '', exp: 0 };
function pemToPkcs8(pem) {
  const b64 = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const s = atob(b64); const a = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
}
async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache.token && tokenCache.exp > now + 120) return tokenCache.token;
  let sa;
  try { sa = JSON.parse(env.SERVICE_ACCOUNT); } catch (e) { fail(503, 'not_configured'); }
  if (!sa.client_email || !sa.private_key) fail(503, 'not_configured');
  const header = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: sa.private_key_id })));
  const claims = b64url(enc.encode(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })));
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(header + '.' + claims)));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + header + '.' + claims + '.' + b64url(sig),
  });
  if (!r.ok) fail(503, 'google_auth_failed');
  const d = await r.json();
  tokenCache = { token: d.access_token, exp: now + (d.expires_in || 3600) };
  return tokenCache.token;
}
async function google(env, url, body, method) {
  const r = await fetch(url, {
    method: method || 'POST',
    headers: { Authorization: 'Bearer ' + await accessToken(env), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { ok: r.ok, status: r.status, data };
}

/* ---------- Identity Toolkit (Firebase Authentication admin) ---------- */
const idt = env => 'https://identitytoolkit.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT_ID + '/accounts';
async function createAuthUser(env, username, password, displayName) {
  const r = await google(env, idt(env), { email: emailFor(env, username), password, displayName });
  if (!r.ok) {
    const msg = r.data && r.data.error && r.data.error.message || '';
    if (msg.startsWith('EMAIL_EXISTS')) fail(409, 'username_taken', 'That username is already taken');
    if (msg.startsWith('WEAK_PASSWORD')) fail(400, 'weak_password', 'Password is too weak');
    fail(502, 'auth_error');
  }
  return r.data.localId;
}
async function updateAuthUser(env, fields) {
  const r = await google(env, idt(env) + ':update', fields);
  if (!r.ok) fail(502, 'auth_error');
}
async function deleteAuthUser(env, uid) { await google(env, idt(env) + ':delete', { localId: uid }); }

/* ---------- Firestore REST ---------- */
const fsBase = env => 'https://firestore.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents';
const docName = (env, path) => 'projects/' + env.FIREBASE_PROJECT_ID + '/databases/(default)/documents/' + path;
const fp = key => '`' + String(key).replace(/[`\\]/g, '\\$&') + '`';

function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: toFields(v) } };
}
function toFields(o) { const f = {}; for (const k in o) f[k] = toValue(o[k]); return f; }
function fromValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields || {});
  return null;
}
function fromFields(f) { const o = {}; for (const k in f) o[k] = fromValue(f[k]); return o; }

async function getDoc(env, path) {
  const r = await google(env, fsBase(env) + '/' + path, undefined, 'GET');
  if (r.status === 404) return null;
  if (!r.ok) fail(502, 'db_error');
  return fromFields(r.data.fields || {});
}
async function commit(env, writes) {
  const r = await google(env, fsBase(env) + ':commit', { writes });
  if (!r.ok) {
    const st = r.data && r.data.error && r.data.error.status;
    if (st === 'ALREADY_EXISTS' || st === 'FAILED_PRECONDITION' || st === 'NOT_FOUND') fail(409, 'conflict');
    fail(502, 'db_error');
  }
}
async function query(env, structuredQuery) {
  const r = await google(env, fsBase(env) + ':runQuery', { structuredQuery });
  if (!r.ok) fail(502, 'db_error');
  return (r.data || []).filter(x => x.document).map(x => ({ id: x.document.name.split('/').pop(), ...fromFields(x.document.fields || {}) }));
}
const W = {
  create: (env, path, data) => ({ update: { name: docName(env, path), fields: toFields(data) }, currentDocument: { exists: false } }),
  patch: (env, path, data, paths, mustExist) => ({
    update: { name: docName(env, path), fields: toFields(data) }, updateMask: { fieldPaths: paths },
    ...(mustExist === false ? {} : { currentDocument: { exists: true } }),
  }),
  del: (env, path) => ({ delete: docName(env, path) }),
  arrays: (env, path, add, remove) => ({
    transform: {
      document: docName(env, path),
      fieldTransforms: [
        ...Object.keys(add || {}).map(k => ({ fieldPath: k, appendMissingElements: { values: add[k].map(toValue) } })),
        ...Object.keys(remove || {}).map(k => ({ fieldPath: k, removeAllFromArray: { values: remove[k].map(toValue) } })),
      ],
    },
  }),
};
const audit = (env, by, action, target) =>
  W.create(env, 'audit/' + randomId(20), { action, by, target: target || '', at: new Date() });

/* ================================================================== permission helpers */

async function loadLeague(env, leagueId) {
  const lg = await getDoc(env, 'leagues/' + needId(leagueId, 'invalid_league'));
  if (!lg) fail(404, 'league_not_found');
  lg.members = lg.members || {};
  return lg;
}
const isLeagueAdmin = (lg, uid) => !!(lg.members[uid] && lg.members[uid].role === 'admin');
function requireSuper(caller) { if (!caller.isSuper) fail(403, 'forbidden', 'Only the super admin can do this'); }
async function loadUser(env, uid) {
  const u = await getDoc(env, 'users/' + needUid(uid));
  if (!u) fail(404, 'user_not_found');
  return u;
}
/** Can the caller manage (reset/remove) this target user? Admins may only manage plain members of their leagues. */
function canManageMember(caller, target, lg) {
  if (caller.isSuper) return target.role !== 'superadmin' || target.uid === caller.uid;
  if (target.role === 'superadmin' || (target.adminOf || []).length) return false; // never other admins
  return !!(lg && isLeagueAdmin(lg, caller.uid) && lg.members[target.uid] && lg.members[target.uid].role === 'member');
}

/* ================================================================== actions */

const ACTIONS = {
  /** One-time: creates the super admin. Refused once a super admin exists. */
  async setup(env, _caller, b) {
    if (typeof env.SETUP_KEY !== 'string' || env.SETUP_KEY.length < 24) fail(403, 'setup_disabled', 'Setup is disabled');
    if (!(await sameSecret(String(b.setupKey || ''), env.SETUP_KEY))) fail(403, 'bad_setup_key', 'Wrong setup key');
    const existing = await query(env, {
      from: [{ collectionId: 'users' }],
      where: { fieldFilter: { field: { fieldPath: 'role' }, op: 'EQUAL', value: { stringValue: 'superadmin' } } }, limit: 1,
    });
    if (existing.length) fail(409, 'already_setup', 'A super admin already exists');
    const username = normUsername(b.username);
    const displayName = cleanText(b.displayName, 50) || username;
    if (typeof b.password !== 'string' || b.password.length < 10 || b.password.length > 128) fail(400, 'weak_password', 'Use at least 10 characters');
    const uid = await createAuthUser(env, username, b.password, displayName);
    try {
      await commit(env, [
        W.create(env, 'usernames/' + username, { uid }),
        W.create(env, 'users/' + uid, { username, displayName, role: 'superadmin', mustChangePassword: false, disabled: false, leagues: [], adminOf: [], createdAt: new Date(), createdBy: uid }),
        audit(env, uid, 'setup', uid),
      ]);
    } catch (e) { await deleteAuthUser(env, uid); throw e; }
    return { ok: true, uid, username };
  },

  /** Create a login. Admins: only as a member of a league they administer. */
  async 'users.create'(env, caller, b) {
    if (!caller.isSuper && !(caller.profile.adminOf || []).length) fail(403, 'forbidden', 'Only admins can create logins');
    const username = normUsername(b.username);
    const displayName = cleanText(b.displayName, 50);
    if (!displayName) fail(400, 'invalid_name', 'Enter the person’s name');
    let lg = null, leagueId = null, role = 'member', playerId = null;
    if (b.leagueId) {
      leagueId = needId(b.leagueId, 'invalid_league');
      lg = await loadLeague(env, leagueId);
      role = b.leagueRole === 'admin' ? 'admin' : 'member';
      if (b.playerId) playerId = needId(b.playerId, 'invalid_player');
    }
    if (!caller.isSuper) {
      if (!lg || !isLeagueAdmin(lg, caller.uid)) fail(403, 'forbidden', 'You can only add people to leagues you manage');
      if (role === 'admin') fail(403, 'forbidden', 'Only the super admin can make someone an admin');
    }
    if (await getDoc(env, 'usernames/' + username)) fail(409, 'username_taken', 'That username is already taken');
    const password = tempPassword();
    const uid = await createAuthUser(env, username, password, displayName);
    const writes = [
      W.create(env, 'usernames/' + username, { uid }),
      W.create(env, 'users/' + uid, {
        username, displayName, role: 'user', mustChangePassword: true, disabled: false,
        leagues: leagueId ? [leagueId] : [], adminOf: leagueId && role === 'admin' ? [leagueId] : [],
        createdAt: new Date(), createdBy: caller.uid,
      }),
      audit(env, caller.uid, 'users.create', uid),
    ];
    if (leagueId) writes.push(W.patch(env, 'leagues/' + leagueId,
      { members: { [uid]: { role, username, displayName, playerId } } }, ['members.' + fp(uid)]));
    try { await commit(env, writes); } catch (e) { await deleteAuthUser(env, uid); throw e; }
    return { ok: true, uid, username, tempPassword: password };
  },

  /** Lists accounts so admins can add existing people to their league. */
  async 'users.list'(env, caller) {
    if (!caller.isSuper && !(caller.profile.adminOf || []).length) fail(403, 'forbidden');
    const rows = await query(env, { from: [{ collectionId: 'users' }], orderBy: [{ field: { fieldPath: 'username' } }], limit: 2000 });
    return {
      users: rows.map(u => ({
        uid: u.id, username: u.username, displayName: u.displayName, role: u.role, disabled: !!u.disabled,
        isAdmin: (u.adminOf || []).length > 0, leagues: caller.isSuper ? (u.leagues || []) : undefined,
        mustChangePassword: caller.isSuper ? !!u.mustChangePassword : undefined,
      })),
    };
  },

  /** New temporary password; signs the person out everywhere; must be changed at next login. */
  async 'users.resetPassword'(env, caller, b) {
    const target = { uid: needUid(b.uid), ...(await loadUser(env, b.uid)) };
    if (target.uid === caller.uid) fail(400, 'use_change_password', 'Use “Change password” for your own account');
    let lg = null;
    if (!caller.isSuper) lg = b.leagueId ? await loadLeague(env, b.leagueId) : null;
    if (!canManageMember(caller, target, lg)) fail(403, 'forbidden', 'You can only reset passwords of members in leagues you manage');
    const password = tempPassword();
    await updateAuthUser(env, { localId: target.uid, password, validSince: String(Math.floor(Date.now() / 1000)) });
    await commit(env, [W.patch(env, 'users/' + target.uid, { mustChangePassword: true }, ['mustChangePassword']), audit(env, caller.uid, 'users.resetPassword', target.uid)]);
    return { ok: true, username: target.username, tempPassword: password };
  },

  /** Super admin: block or unblock a login. */
  async 'users.setDisabled'(env, caller, b) {
    requireSuper(caller);
    const uid = needUid(b.uid);
    if (uid === caller.uid) fail(400, 'cannot_disable_self');
    await loadUser(env, uid);
    const disabled = b.disabled === true;
    await updateAuthUser(env, { localId: uid, disableUser: disabled, ...(disabled ? { validSince: String(Math.floor(Date.now() / 1000)) } : {}) });
    await commit(env, [W.patch(env, 'users/' + uid, { disabled }, ['disabled']), audit(env, caller.uid, disabled ? 'users.disable' : 'users.enable', uid)]);
    return { ok: true };
  },

  /** Super admin: create an empty league. */
  async 'leagues.create'(env, caller, b) {
    requireSuper(caller);
    const name = cleanText(b.name, 50);
    if (!name) fail(400, 'invalid_name', 'Enter a league name');
    const id = randomId(20);
    const now = new Date();
    await commit(env, [
      W.create(env, 'leagues/' + id, {
        name, season: cleanText(b.season, 20), settings: {}, teams: {}, players: {}, fixtures: {}, byes: [], members: {},
        createdBy: caller.uid, createdAt: now, updatedAt: now, rev: 0,
      }),
      audit(env, caller.uid, 'leagues.create', id),
    ]);
    return { ok: true, leagueId: id };
  },

  /** Super admin: delete a league and remove it from everyone's list. */
  async 'leagues.delete'(env, caller, b) {
    requireSuper(caller);
    const lg = await loadLeague(env, b.leagueId);
    const id = b.leagueId;
    const writes = Object.keys(lg.members).filter(u => UID_RE.test(u))
      .map(u => W.arrays(env, 'users/' + u, null, { leagues: [id], adminOf: [id] }));
    writes.push(W.del(env, 'leagues/' + id + '/private/contacts'), W.del(env, 'leagues/' + id), audit(env, caller.uid, 'leagues.delete', id));
    await commit(env, writes);
    return { ok: true };
  },

  /** Add an existing account to a league, or change their role. Admins: members only. */
  async 'leagues.addMember'(env, caller, b) {
    const lg = await loadLeague(env, b.leagueId);
    const leagueId = b.leagueId;
    const target = { uid: needUid(b.uid), ...(await loadUser(env, b.uid)) };
    const role = b.role === 'admin' ? 'admin' : 'member';
    const playerId = b.playerId ? needId(b.playerId, 'invalid_player') : null;
    if (!caller.isSuper) {
      if (!isLeagueAdmin(lg, caller.uid)) fail(403, 'forbidden', 'You can only add people to leagues you manage');
      if (role === 'admin') fail(403, 'forbidden', 'Only the super admin can make someone an admin');
      const current = lg.members[target.uid];
      if (current && current.role === 'admin') fail(403, 'forbidden', 'Only the super admin can change an admin');
    }
    if (target.disabled) fail(400, 'account_disabled', 'That account is disabled');
    if (target.role === 'superadmin' && role !== 'admin') fail(400, 'invalid_role');
    await commit(env, [
      W.patch(env, 'leagues/' + leagueId, { members: { [target.uid]: { role, username: target.username, displayName: target.displayName, playerId } } }, ['members.' + fp(target.uid)]),
      W.arrays(env, 'users/' + target.uid, role === 'admin' ? { leagues: [leagueId], adminOf: [leagueId] } : { leagues: [leagueId] }, role === 'admin' ? null : { adminOf: [leagueId] }),
      audit(env, caller.uid, 'leagues.addMember:' + role, leagueId + '/' + target.uid),
    ]);
    return { ok: true };
  },

  /** Link a league member's account to a player in the roster (or unlink with playerId null). */
  async 'leagues.linkPlayer'(env, caller, b) {
    const lg = await loadLeague(env, b.leagueId);
    const uid = needUid(b.uid);
    if (!caller.isSuper && !isLeagueAdmin(lg, caller.uid)) fail(403, 'forbidden');
    if (!lg.members[uid]) fail(404, 'not_a_member');
    const playerId = b.playerId ? needId(b.playerId, 'invalid_player') : null;
    await commit(env, [W.patch(env, 'leagues/' + b.leagueId, { members: { [uid]: { ...lg.members[uid], playerId } } }, ['members.' + fp(uid)])]);
    return { ok: true };
  },

  /** Remove someone from a league. Admins: members only. */
  async 'leagues.removeMember'(env, caller, b) {
    const lg = await loadLeague(env, b.leagueId);
    const uid = needUid(b.uid);
    if (!lg.members[uid]) return { ok: true };
    if (!caller.isSuper) {
      if (!isLeagueAdmin(lg, caller.uid)) fail(403, 'forbidden');
      if (lg.members[uid].role !== 'member') fail(403, 'forbidden', 'Only the super admin can remove an admin');
    }
    await commit(env, [
      W.patch(env, 'leagues/' + b.leagueId, {}, ['members.' + fp(uid)]),
      W.arrays(env, 'users/' + uid, null, { leagues: [b.leagueId], adminOf: [b.leagueId] }),
      audit(env, caller.uid, 'leagues.removeMember', b.leagueId + '/' + uid),
    ]);
    return { ok: true };
  },
};

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const p = new Uint8Array(x), q = new Uint8Array(y); let d = 0;
  for (let i = 0; i < p.length; i++) d |= p[i] ^ q[i];
  return d === 0 && a.length > 0;
}

export { verifyIdToken as _verifyIdToken, toValue as _toValue, fromValue as _fromValue }; // for tests
