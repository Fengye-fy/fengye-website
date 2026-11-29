/* 登录与权限服务：账号、密码、邮箱验证码、两步验证、会话、角色，全站一个登录
 * nginx 用 auth_request 调 /verify 问「是谁、能不能进」，后面的服务只认 nginx 转来的 X-Auth-* 头
 * 启动：node server.js（配置都走环境变量，见 CFG；发信的在 /etc/website/mail.env，见 lib/mail.js）
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { open, DAY } = require('./lib/store');
const C = require('./lib/crypto');
const mail = require('./lib/mail');
const { permsOf, parseRoles, sessionScope } = require('./lib/perms');

const env = process.env;
const DOMAIN = env.AUTH_DOMAIN || 'localhost';
const CFG = {
  port: +env.AUTH_PORT || 8760,
  bind: env.AUTH_BIND || '127.0.0.1',
  dataDir: path.resolve(env.AUTH_DATA_DIR || path.join(__dirname, 'data')),
  // Cookie 挂在主域上，各子域都带得到；测试里设成空串表示只认当前主机
  cookieDomain: env.AUTH_COOKIE_DOMAIN ?? (DOMAIN === 'localhost' ? '' : DOMAIN),
  secureCookie: env.AUTH_INSECURE_COOKIE !== '1',
  legacyUsers: env.AUTH_LEGACY_USERS || '',
  admins: (env.AUTH_ADMINS || '').split(',').filter(Boolean),
  // 过渡期：没设密码的老账号只填用户名也能进（只给普通权限），过了这天就不行了
  legacyUntil: Date.parse(env.AUTH_LEGACY_UNTIL || '2026-11-22T00:00:00+08:00')
};

const MAIL = mail.config();
// 邮箱验证码：10 分钟有效，错 5 次作废，同一邮箱 60 秒发一次、一天最多 10 次
const CODE_TTL = 10 * 60e3, CODE_GAP = 60e3, CODE_TRIES = 5, CODE_DAILY = 10;

const COOKIE = 'fy_session', DEVICE = 'fy_device';
// 勾了「记住这台设备」：登录 30 天、这台设备 30 天内免验证码；没勾：关浏览器就掉
const COOKIE_TTL = 30 * DAY, TEMP_TTL = DAY, TRUST_TTL = 30 * DAY, API_TTL = 180 * DAY;
const NAME_RE = /^[一-龥A-Za-z0-9_\-.]{1,16}$/;
const PAGES = new Set(['/login', '/account', '/reset']);
const PUBLIC = path.join(__dirname, 'public');

fs.mkdirSync(CFG.dataDir, { recursive: true });
const store = open(path.join(CFG.dataDir, 'auth.db'));

/* ---------- 工具 ---------- */
function json(res, code, obj, headers) {
  const b = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(b),
    'Cache-Control': 'no-store'
  }, headers || {}));
  res.end(b);
}

function readJSON(req) {
  return new Promise(resolve => {
    const chunks = [];
    let n = 0;
    req.on('data', c => { n += c.length; if (n > 16384) { req.destroy(); resolve(null); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

function cookieOf(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === (name || COOKIE)) return part.slice(i + 1).trim();
  }
  return '';
}

function tokenOf(req) {
  const c = cookieOf(req);
  if (c) return c;
  const a = String(req.headers.authorization || '');
  return /^Bearer /i.test(a) ? a.slice(7).trim() : '';
}

const ipOf = req => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const uaOf = req => String(req.headers['user-agent'] || '').slice(0, 160);

// maxAge 为 null 是会话 Cookie（关浏览器就没了）；设备 Cookie 只发给 /auth，别的请求带不上
function cookieHeader(token, maxAge, name, cookiePath) {
  return (name || COOKIE) + '=' + token + '; Path=' + (cookiePath || '/') +
    (maxAge === null ? '' : '; Max-Age=' + Math.floor(maxAge / 1000)) + '; HttpOnly; SameSite=Lax' +
    (CFG.cookieDomain ? '; Domain=' + CFG.cookieDomain : '') + (CFG.secureCookie ? '; Secure' : '');
}

// 这台设备是不是这个人记住过的
function deviceOf(req, u) {
  const d = store.device(cookieOf(req, DEVICE));
  return d && d.user_id === u.id ? d : null;
}

function trustDevice(req, u) {
  const token = C.newToken();
  store.addDevice(token, u.id, { ttl: TRUST_TTL, ip: ipOf(req), ua: uaOf(req) });
  store.audit(u.name, 'device.trust', null, ipOf(req));
  return cookieHeader(token, TRUST_TTL, DEVICE, '/auth');
}

/* ---------- 限流 ---------- */
const hits = new Map(), fails = new Map();
function limited(ip) {
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now > h.reset) { h = { n: 0, reset: now + 10 * 60e3 }; hits.set(ip, h); }
  return ++h.n > 30;
}
const locked = name => (fails.get(name) || {}).until > Date.now();
function failed(name) {
  const f = fails.get(name) || { n: 0, until: 0 };
  if (++f.n >= 8) { f.n = 0; f.until = Date.now() + 15 * 60e3; }
  fails.set(name, f);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  for (const [k, v] of fails) if (now > v.until && v.n === 0) fails.delete(k);
  store.sweep();
}, 10 * 60e3).unref();

/* ---------- 身份 ---------- */
function identify(req) {
  const token = tokenOf(req);
  if (!token) return null;
  const s = store.session(token);
  if (!s) return null;
  const u = store.userById(s.user_id);
  if (!u || u.disabled) return null;
  const now = Date.now();
  if (now - s.seen > 10 * 60e3) store.touch(s.id, s.kind === 'cookie' ? now + COOKIE_TTL : s.kind === 'temp' ? now + TEMP_TTL : 0);
  s.scope = sessionScope(u, s.scope, s.auth_method);
  return { user: u, session: s, perms: permsOf(u.roles, s.scope) };
}

const isAdmin = u => parseRoles(u.roles).includes('admin');

function scopeFor(u, method = 'password') {
  return sessionScope(u, u.pw || method === 'email' ? 'full' : 'member', method);
}

function meOf(u, scope) {
  if (!u) return { name: null };
  const roles = parseRoles(u.roles);
  return {
    name: u.display, key: u.name, roles, perms: permsOf(u.roles, scope), scope,
    hasPassword: !!u.pw, hasTotp: !!u.totp, email: u.email || null,
    // 有邮箱就不缺登录方式了；管理员得有邮箱或两步验证其中一样
    needPassword: !u.pw && !u.email, needTotp: roles.includes('admin') && !u.totp && !u.email
  };
}
const meOfId = id => (id ? meOf(store.userById(id.user.id), id.session.scope) : { name: null });

function startSession(req, res, u, scope, opt) {
  opt = opt || {};
  const authMethod = opt.authMethod || 'legacy';
  scope = sessionScope(u, scope, authMethod);
  const token = C.newToken(), ip = ipOf(req);
  if (opt.api) {
    store.addSession(token, u.id, { kind: 'api', scope, authMethod, label: String(opt.label || '').slice(0, 40) || null, ttl: API_TTL, ip, ua: uaOf(req) });
    store.audit(u.name, 'token.issue', scope, ip);
    return json(res, 200, Object.assign(meOf(u, scope), { token }));
  }
  const remember = opt.remember !== false;
  store.addSession(token, u.id, { kind: remember ? 'cookie' : 'temp', scope, authMethod, ttl: remember ? COOKIE_TTL : TEMP_TTL, ip, ua: uaOf(req) });
  store.markLogin(u.id);
  store.audit(u.name, 'login', scope + (opt.viaDevice ? ' device' : '') + (opt.via ? ' ' + opt.via : ''), ip);
  const cookies = [cookieHeader(token, remember ? COOKIE_TTL : null)];
  if (opt.trust) cookies.push(trustDevice(req, u));
  return json(res, 200, Object.assign({ ok: true }, meOf(u, scope)), { 'Set-Cookie': cookies });
}

const checkPassword = pw => (typeof pw === 'string' && pw.length >= 8 && pw.length <= 128 ? '' : '密码要 8 到 128 位');

// 只绑了邮箱的管理员：密码不够，网页上引去用邮箱验证码；面板要令牌就去服务器上领
const emailOnly = (res, u, api) => (api
  ? json(res, 403, { error: '管理员的面板令牌：服务器上执行 website user token ' + u.name + ' 面板' })
  : json(res, 200, { need: 'email' }));

/* ---------- 接口 ---------- */
async function login(req, res, body) {
  const ip = ipOf(req);
  if (limited(ip)) return json(res, 429, { error: '试得太频繁，过几分钟再来' });
  const name = String(body.name || '').trim();
  if (!NAME_RE.test(name)) return json(res, 400, { error: '用户名是 1-16 位中文、英文、数字或 _ - .' });
  const u = store.user(name);
  if (!u || u.disabled) return json(res, 404, { error: '这个名字还没注册', need: 'register' });
  if (locked(u.name)) return json(res, 429, { error: '失败次数太多，15 分钟后再试' });
  const api = body.mode === 'token';

  const remember = body.remember !== false;
  if (!u.pw) {
    if (isAdmin(u) && u.email) return emailOnly(res, u, api);
    if (isAdmin(u)) return json(res, 403, { error: '管理员要先设密码：服务器上执行 website user reset ' + u.name });
    if (api || Date.now() > CFG.legacyUntil) return json(res, 403, { error: '这个账号还没设密码，找管理员要一个设置链接', need: 'reset' });
    return startSession(req, res, u, 'member', { remember });
  }
  if (!body.password) return json(res, 200, { need: 'password' });
  if (!(await C.verifyPassword(body.password, u.pw))) {
    failed(u.name); store.audit(u.name, 'login.fail', 'password', ip);
    return json(res, 401, { error: '密码不对' });
  }
  if (isAdmin(u) && !u.totp && u.email) return emailOnly(res, u, api);
  // 记住过的设备只要密码；别的设备照常要验证码，过了还可以顺手记住这台
  const dev = u.totp && !api ? deviceOf(req, u) : null;
  if (u.totp && !dev) {
    if (!body.totp) return json(res, 200, { need: 'totp' });
    const c = C.checkTotp(u.totp, body.totp);
    if (c < 0 || c <= u.totp_last) {
      failed(u.name); store.audit(u.name, 'login.fail', 'totp', ip);
      return json(res, 401, { error: '验证码不对或已经用过' });
    }
    store.setTotpLast(u.id, c);
  }
  if (dev) store.touchDevice(dev.id);
  fails.delete(u.name);
  const authMethod = dev ? 'device' : u.totp ? 'totp' : 'password';
  return startSession(req, res, u, scopeFor(u, authMethod), { authMethod, api, label: body.label, remember, viaDevice: !!dev, trust: !!u.totp && !dev && !api && remember });
}

async function register(req, res, body) {
  if (limited(ipOf(req))) return json(res, 429, { error: '试得太频繁，过几分钟再来' });
  const name = String(body.name || '').trim();
  if (!NAME_RE.test(name)) return json(res, 400, { error: '用户名是 1-16 位中文、英文、数字或 _ - .' });
  if (store.user(name)) return json(res, 409, { error: '这个名字已经有人用了' });
  const bad = checkPassword(body.password);
  if (bad) return json(res, 400, { error: bad });
  const u = store.addUser(name, name, await C.hashPassword(body.password), 'member');
  store.audit(u.name, 'register', null, ipOf(req));
  return startSession(req, res, u, 'full', { authMethod: 'password', remember: body.remember !== false });
}

async function setPassword(req, res, body, id) {
  if (!id) return json(res, 401, { error: '没登录' });
  const u = id.user;
  if (u.pw && !(await C.verifyPassword(body.old || '', u.pw))) return json(res, 401, { error: '原密码不对' });
  const bad = checkPassword(body.password);
  if (bad) return json(res, 400, { error: bad });
  store.setPassword(u.id, await C.hashPassword(body.password));
  // 改了密码，别的浏览器一律下线、别的设备不再免验证码（API 令牌除外）
  store.dropOtherCookies(u.id, id.session.id);
  const dev = deviceOf(req, u);
  store.dropOtherDevices(u.id, dev && dev.id);
  const fresh = store.userById(u.id);
  const method = id.session.auth_method === 'legacy' ? 'password' : id.session.auth_method;
  const scope = scopeFor(fresh, method);
  store.setAuthentication(id.session.id, scope, method);
  store.audit(u.name, 'password', null, ipOf(req));
  return json(res, 200, Object.assign({ ok: true }, meOf(fresh, scope)));
}

const pendingTotp = new Map();
function qrSvg(text) {
  return new Promise(resolve => {
    execFile('qrencode', ['-t', 'SVG', '-m', '2', '-o', '-', text], { timeout: 3000 }, (err, out) => resolve(err ? null : out));
  });
}

// 管理员已经有邮箱或两步验证了，要换就得先完整登录；不然拿到密码的人能顺手绑一个自己的
const strongLocked = id => isAdmin(id.user) && id.session.scope !== 'full' && !!(id.user.totp || id.user.email);

async function totpBegin(req, res, id) {
  if (!id) return json(res, 401, { error: '没登录' });
  if (!id.user.pw) return json(res, 400, { error: '先设密码' });
  if (strongLocked(id)) return json(res, 403, { error: '先用邮箱验证码或两步验证登录' });
  const secret = C.newTotpSecret(), uri = C.totpUri(secret, id.user.name, DOMAIN);
  pendingTotp.set(id.session.id, { secret, exp: Date.now() + 10 * 60e3 });
  return json(res, 200, { secret, uri, svg: await qrSvg(uri) });
}

function totpConfirm(req, res, body, id) {
  if (!id) return json(res, 401, { error: '没登录' });
  const p = pendingTotp.get(id.session.id);
  if (!p || p.exp < Date.now()) return json(res, 400, { error: '二维码过期了，重新开始' });
  const c = C.checkTotp(p.secret, body.code);
  if (c < 0) return json(res, 401, { error: '验证码不对，看一下手机时间准不准' });
  pendingTotp.delete(id.session.id);
  store.setTotp(id.user.id, p.secret);
  store.setTotpLast(id.user.id, c);
  const fresh = store.userById(id.user.id);
  const scope = scopeFor(fresh, 'totp');
  store.setAuthentication(id.session.id, scope, 'totp');
  store.audit(fresh.name, 'totp.bind', null, ipOf(req));
  // 刚在这台设备上过了验证码，勾着「记住」就顺手记住它
  const h = body.remember !== false ? { 'Set-Cookie': trustDevice(req, fresh) } : null;
  return json(res, 200, Object.assign({ ok: true }, meOf(fresh, scope)), h);
}

/* ---------- 邮箱验证码 ---------- */
const codeHash = (email, code) => C.sha256(email + ':' + String(code).trim());

// purpose: login 登录（邮箱没绑账号也照样回「发了」，不让人试出谁绑了哪个邮箱）/ bind 给当前账号绑邮箱
async function sendCode(req, res, body, id) {
  const ip = ipOf(req);
  if (limited(ip)) return json(res, 429, { error: '试得太频繁，过几分钟再来' });
  const email = mail.normEmail(body.email);
  if (!mail.validEmail(email)) return json(res, 400, { error: '邮箱格式不对' });
  if (!mail.configured(MAIL)) return json(res, 503, { error: '还没配发信邮箱：服务器上执行 website mail setup' });
  const purpose = body.purpose === 'bind' ? 'bind' : 'login';
  let u;
  if (purpose === 'bind') {
    if (!id) return json(res, 401, { error: '没登录' });
    // 管理员第一次绑邮箱走服务器命令行（website user email），网页上只能在完整登录后换
    if (isAdmin(id.user) && id.session.scope !== 'full') return json(res, 403, { error: '管理员绑邮箱：服务器上执行 website user email ' + id.user.name + ' <邮箱>' });
    const other = store.userByEmail(email);
    if (other && other.id !== id.user.id) return json(res, 409, { error: '这个邮箱已经绑在别的账号上了' });
    u = id.user;
  } else {
    u = store.userByEmail(email);
    if (u && u.disabled) u = null;
  }
  const st = store.codeStats(email);
  const wait = Math.ceil(((st.last || 0) + CODE_GAP - Date.now()) / 1000);
  if (wait > 0) return json(res, 429, { error: '发得太快了，' + wait + ' 秒后再发', wait });
  if (st.n >= CODE_DAILY) return json(res, 429, { error: '这个邮箱今天发得太多了，明天再来' });

  const code = C.newCode();
  const rowId = store.addCode(email, purpose, u && u.id, codeHash(email, code), CODE_TTL, ip);
  if (u) {
    const what = purpose === 'bind' ? '绑定邮箱' : '登录';
    const when = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    const text = DOMAIN + ' ' + what + '验证码：' + code + '\n\n10 分钟内有效，只能用一次。\n' +
      '不是你本人在操作就别理它，也别把验证码告诉任何人。\n\n' + when + '  来自 ' + ip;
    try {
      // 验证码放进标题：手机通知栏里直接能看到
      await mail.send(MAIL, email, DOMAIN + ' ' + what + '验证码 ' + code, text);
    } catch (e) {
      store.dropCode(rowId);
      console.error('[mail] 发给 ' + email + ' 失败：' + e.message);
      return json(res, 502, { error: '邮件没发出去，过会儿再试' });
    }
    store.audit(u.name, 'email.code', purpose, ip);
  }
  return json(res, 200, { ok: true, wait: CODE_GAP / 1000 });
}

// 对一下最新发的码：对了就作废它；错 5 次也作废
function takeCode(email, purpose, code, userId) {
  const row = store.code(email, purpose);
  if (!row || row.tries >= CODE_TRIES) return { status: 400, error: '验证码过期了，重新发一个' };
  const ok = /^\d{6}$/.test(String(code || '').trim()) && C.sameHex(codeHash(email, code), row.hash) &&
    (userId === undefined || row.user_id === userId);
  if (!ok) {
    store.bumpCode(row.id);
    if (row.tries + 1 >= CODE_TRIES) { store.useCode(row.id); return { status: 401, error: '错太多次了，重新发一个' }; }
    return { status: 401, error: '验证码不对' };
  }
  store.useCode(row.id);
  return { row };
}

function emailLogin(req, res, body) {
  const ip = ipOf(req);
  if (limited(ip)) return json(res, 429, { error: '试得太频繁，过几分钟再来' });
  const email = mail.normEmail(body.email);
  const c = takeCode(email, 'login', body.code);
  if (c.error) return json(res, c.status, { error: c.error });
  const u = c.row.user_id && store.userById(c.row.user_id);
  // 码发出去以后邮箱被换绑、账号被停用，都不认
  if (!u || u.disabled || u.email !== email) return json(res, 401, { error: '验证码不对' });
  fails.delete(u.name);
  return startSession(req, res, u, 'full', { authMethod: 'email', api: body.mode === 'token', label: body.label, remember: body.remember !== false, via: 'email' });
}

function emailBind(req, res, body, id) {
  if (!id) return json(res, 401, { error: '没登录' });
  if (isAdmin(id.user) && id.session.scope !== 'full') return json(res, 403, { error: '管理员绑邮箱：服务器上执行 website user email ' + id.user.name + ' <邮箱>' });
  const email = mail.normEmail(body.email);
  const c = takeCode(email, 'bind', body.code, id.user.id);
  if (c.error) return json(res, c.status, { error: c.error });
  const other = store.userByEmail(email);
  if (other && other.id !== id.user.id) return json(res, 409, { error: '这个邮箱已经绑在别的账号上了' });
  store.setEmail(id.user.id, email);
  store.audit(id.user.name, 'email.bind', email, ipOf(req));
  // 刚证明了邮箱是自己的，和用邮箱验证码登录一样算完整登录
  store.setAuthentication(id.session.id, 'full', 'email');
  return json(res, 200, Object.assign({ ok: true }, meOf(store.userById(id.user.id), 'full')));
}

async function reset(req, res, body) {
  if (limited(ipOf(req))) return json(res, 429, { error: '试得太频繁，过几分钟再来' });
  const bad = checkPassword(body.password);
  if (bad) return json(res, 400, { error: bad });
  const r = store.takeReset(String(body.t || ''));
  if (!r) return json(res, 400, { error: '链接无效或过期了，重新生成一个' });
  const u = store.userById(r.user_id);
  store.setPassword(u.id, await C.hashPassword(body.password));
  store.dropUserSessions(u.id);
  store.dropUserDevices(u.id);
  store.audit(u.name, 'password.reset', null, ipOf(req));
  const fresh = store.userById(u.id);
  return startSession(req, res, fresh, scopeFor(fresh), { authMethod: 'password', remember: body.remember !== false });
}

// 旧背单词令牌（localStorage 里的）换成 Cookie 会话，换完旧令牌作废
function upgrade(req, res) {
  const a = String(req.headers.authorization || '');
  const token = /^Bearer /i.test(a) ? a.slice(7).trim() : '';
  const s = token && store.session(token);
  if (!s || s.kind !== 'legacy') return json(res, 401, { error: '旧令牌无效' });
  const u = store.userById(s.user_id);
  if (!u || u.disabled) return json(res, 401, { error: '旧令牌无效' });
  store.dropSession(s.id);
  return startSession(req, res, u, 'member');
}

function sessions(req, res, id) {
  if (!id) return json(res, 401, { error: '没登录' });
  const here = deviceOf(req, id.user);
  return json(res, 200, {
    sessions: store.sessions(id.user.id).map(s => ({
      id: s.id.slice(0, 12), kind: s.kind, label: s.label, created: s.created, seen: s.seen,
      ip: s.ip, ua: s.ua, current: s.id === id.session.id
    })),
    devices: store.devices(id.user.id).map(d => ({
      id: d.id.slice(0, 12), created: d.created, seen: d.seen, expires: d.expires, ip: d.ip, ua: d.ua, current: !!here && d.id === here.id
    }))
  });
}

// id: 'others' 退出其他所有登录（顺带忘掉其他设备），或者某条会话的前缀；device: 忘掉某台记住的设备
function revoke(req, res, body, id) {
  if (!id) return json(res, 401, { error: '没登录' });
  const want = String(body.id || ''), dev = String(body.device || '');
  let n = 0;
  if (dev.length >= 8) {
    for (const d of store.devices(id.user.id)) if (d.id.startsWith(dev)) { store.dropDevice(d.id); n++; }
    store.audit(id.user.name, 'device.forget', String(n), ipOf(req));
    return json(res, 200, { ok: true, revoked: n });
  }
  for (const s of store.sessions(id.user.id)) {
    if (s.id === id.session.id) continue;
    if (want === 'others' ? s.kind !== 'api' : s.id.startsWith(want) && want.length >= 8) { store.dropSession(s.id); n++; }
  }
  if (want === 'others') { const here = deviceOf(req, id.user); store.dropOtherDevices(id.user.id, here && here.id); }
  store.audit(id.user.name, 'sessions.revoke', String(n), ipOf(req));
  return json(res, 200, { ok: true, revoked: n });
}

function verify(req, res, url) {
  const id = identify(req);
  const need = url.searchParams.get('need') || '';
  const h = {};
  if (id) {
    h['X-Auth-User'] = encodeURIComponent(id.user.name);
    h['X-Auth-Display'] = encodeURIComponent(id.user.display);
    h['X-Auth-Perms'] = id.perms.join(',');
  }
  const code = !need ? 200 : !id ? 401 : id.perms.includes(need) ? 200 : 403;
  res.writeHead(code, Object.assign({ 'Content-Length': 0, 'Cache-Control': 'no-store' }, h));
  res.end();
}

/* ---------- 页面 ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
function file(res, name) {
  const fp = path.join(PUBLIC, name);
  if (path.relative(PUBLIC, fp).startsWith('..')) return json(res, 404, { error: 'not found' });
  fs.readFile(fp, (err, buf) => {
    if (err) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(fp)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY'
    });
    res.end(buf);
  });
}

/* ---------- 路由 ---------- */
async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (p === '/verify') return verify(req, res, url);
  if (p === '/healthz') return json(res, 200, { ok: true, users: store.count() });
  if (req.method === 'GET' && PAGES.has(p)) return file(res, 'auth.html');
  if (req.method === 'GET' && p.startsWith('/auth/assets/')) return file(res, p.slice('/auth/assets/'.length));
  if (!p.startsWith('/auth/')) return json(res, 404, { error: 'not found' });

  const id = identify(req);
  if (req.method === 'GET') {
    if (p === '/auth/me') return json(res, 200, meOfId(id));
    if (p === '/auth/sessions') return sessions(req, res, id);
    if (p === '/auth/reset/info') {
      const r = store.peekReset(url.searchParams.get('t') || '');
      const u = r && store.userById(r.user_id);
      return u ? json(res, 200, { name: u.display, admin: parseRoles(u.roles).includes('admin') }) : json(res, 404, { error: '链接无效或过期了' });
    }
    return json(res, 404, { error: 'not found' });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  // 只收 JSON：别的站点的表单发不出这种请求，配合 SameSite=Lax 挡住跨站提交
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: '只收 JSON' });
  const body = await readJSON(req);
  if (body === null || typeof body !== 'object') return json(res, 400, { error: '请求体不是有效的 JSON' });

  switch (p) {
    case '/auth/login': return login(req, res, body);
    case '/auth/register': return register(req, res, body);
    case '/auth/logout':
      if (id) { store.dropSession(id.session.id); store.audit(id.user.name, 'logout', null, ipOf(req)); }
      return json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0) });   // 设备 Cookie 留着，下次登录还是免验证码
    case '/auth/password': return setPassword(req, res, body, id);
    case '/auth/totp/begin': return totpBegin(req, res, id);
    case '/auth/totp/confirm': return totpConfirm(req, res, body, id);
    case '/auth/email/send': return sendCode(req, res, body, id);
    case '/auth/email/login': return emailLogin(req, res, body);
    case '/auth/email/bind': return emailBind(req, res, body, id);
    case '/auth/sessions/revoke': return revoke(req, res, body, id);
    case '/auth/reset': return reset(req, res, body);
    case '/auth/upgrade': return upgrade(req, res);
  }
  return json(res, 404, { error: 'not found' });
}

const imported = store.importLegacy(CFG.legacyUsers, CFG.admins);
if (imported) console.log('从 ' + CFG.legacyUsers + ' 导入 ' + imported + ' 个旧账号');

http.createServer((req, res) => {
  handler(req, res).catch(e => { console.error(e); if (!res.headersSent) json(res, 500, { error: '服务器出错了' }); });
}).listen(CFG.port, CFG.bind, () => {
  console.log('登录服务 ' + CFG.bind + ':' + CFG.port + '  数据 ' + CFG.dataDir + '  账号 ' + store.count() +
    '  发信 ' + (mail.configured(MAIL) ? MAIL.from + ' via ' + MAIL.host : '没配（website mail setup）'));
});
