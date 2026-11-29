/* 个人网站服务：内容 API、游戏与背单词兼容路由，单进程。
 * 身份由 nginx + auth 提供，运行数据独立存放。
 * 站点自己的内容放 data/ 下。启动: node server.js
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeJSON } = require('../../shared/server/atomic-json');
const { wrap, invoke, readBody } = require('../../shared/server/request');
const { createBoardGamesHandler } = require('../../board-games/server');

const ROOT = __dirname;
function readJSON(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return {}; } }

const ENVCFG = {};
const _port = process.env.SITE_PORT || process.env.PORT;
if (_port) ENVCFG.httpPort = +_port;
if (process.env.SITE_BIND) ENVCFG.bind = process.env.SITE_BIND;
if (process.env.SITE_DATA_DIR) ENVCFG.dataDir = path.resolve(process.env.SITE_DATA_DIR);
if (process.env.SITE_PUBLIC_DIR) ENVCFG.publicDir = path.resolve(process.env.SITE_PUBLIC_DIR);
if (process.env.SITE_UPSTREAM) ENVCFG.upstream = process.env.SITE_UPSTREAM;

const CFG = Object.assign({
  httpPort: 8766,
  bind: '127.0.0.1',
  dataDir: path.join(ROOT, 'data'),
  publicDir: path.join(ROOT, 'public'),
  // 背单词服务：登录/注册/同步等 API 与背单词页面都转发到这里
  upstream: 'http://127.0.0.1:8765',
  trustProxy: true
}, readJSON(path.join(ROOT, 'config.json')), ENVCFG);

fs.mkdirSync(CFG.dataDir, { recursive: true });
const SITE_FILE = path.join(CFG.dataDir, 'site.json');
const POSTS_FILE = path.join(CFG.dataDir, 'posts.json');
const PLANE_FILE = path.join(CFG.dataDir, 'plane.json');
const DRAFTS_FILE = path.join(CFG.dataDir, 'drafts.json');
const FEEDBACK_FILE = path.join(CFG.dataDir, 'feedback.json');
const GUESTBOOK_FILE = path.join(CFG.dataDir, 'guestbook.json');
const UPLOAD_DIR = path.join(CFG.dataDir, 'uploads');
const boardGamesHandler = createBoardGamesHandler({
  dataDir: path.join(CFG.dataDir, 'board-games'),
  getUser: currentUser
});

// 反馈转发到站长邮箱：发信复用登录服务那套（同一份 /etc/website/mail.env），没配就只存不发
const mail = require('../../shared/server/mail');
const MAIL = mail ? mail.config() : null;
const FEEDBACK_TO = process.env.FEEDBACK_TO || '';

/* ---------- 数据层 ---------- */
function loadJSONFile(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { console.error('[fatal] 无法读取 ' + file + ': ' + e.message); process.exit(1); }
  if (!raw.trim()) return fallback;
  try { return JSON.parse(raw); }
  catch (e) {
    // 与背单词服务同样的原则：解析失败绝不静默当空数据启动，否则会覆盖真实内容
    const bak = file + '.corrupt-' + Date.now();
    try { fs.copyFileSync(file, bak); } catch (_) {}
    console.error('[fatal] ' + file + ' 解析失败(' + e.message + ')，已备份到 ' + bak + '，拒绝启动');
    process.exit(1);
  }
}

const DEFAULT_SITE = {
  name: '枫叶',
  handle: 'fengye',
  tagline: '记录与折腾',
  intro: '这里是我的自留地 —— 写点代码、记些折腾、放几个自己做的小东西。',
  avatar: '',
  nav: [
    { key: 'home', label: '首页' },
    { key: 'posts', label: '文章' },
    { key: 'works', label: '作品' },
    { key: 'game', label: '游戏' },
    { key: 'about', label: '关于' }
  ],
  works: [],
  social: [],
  friends: [],
  footer: '',
  icp: '',
  // 给大家提想法、报问题的邮箱，页脚、关于页、反馈页都会显示
  contact: process.env.SITE_CONTACT || '',
  // 旧字段，权限已经交给登录服务，留着只为兼容老的 site.json
  admins: [],
  updatedAt: 0
};

let SITE = Object.assign({}, DEFAULT_SITE, loadJSONFile(SITE_FILE, {}));
let POSTS = loadJSONFile(POSTS_FILE, []);
if (!Array.isArray(POSTS)) POSTS = [];

/* 小游戏记录：按用户名存最近若干次成绩 */
const PLANE_RUNS_MAX = 50;
const PLANE_BOARD_MAX = 20;
let PLANE = loadJSONFile(PLANE_FILE, {});
if (!PLANE || typeof PLANE !== 'object' || Array.isArray(PLANE)) PLANE = {};

/* 文章草稿：后台和本地面板「边写边存」，防止关掉页面把没发布的半篇写丢。
 * 和别的数据不同，草稿是写完立刻落盘的 —— 刚从崩溃里丢过东西的人，不该再赌 20 秒的定时器。 */
const DRAFTS_MAX = 50;
const UPLOAD_MAX = 8 * 1024 * 1024;
const DRAFT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
let DRAFTS = loadJSONFile(DRAFTS_FILE, {});
if (!DRAFTS || typeof DRAFTS !== 'object' || Array.isArray(DRAFTS)) DRAFTS = {};
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* 用户反馈：新的在前，最多留 500 条；和草稿一样写完立刻落盘 */
const FEEDBACK_MAX = 500;
const FEEDBACK_KINDS = { idea: '想法', feature: '功能建议', bug: '问题反馈', other: '其他' };
let FEEDBACK = loadJSONFile(FEEDBACK_FILE, []);
if (!Array.isArray(FEEDBACK)) FEEDBACK = [];
function persistFeedback(next = FEEDBACK) {
  writeJSON(FEEDBACK_FILE, next);
  FEEDBACK = next;
}

/* 留言板：新的在前，写成功才替换内存，最多保留 2000 条 */
const GUESTBOOK_MAX = 2000;
const GUESTBOOK_MOODS = new Set(['star', 'moon', 'cloud', 'flower', 'note']);
let GUESTBOOK = loadJSONFile(GUESTBOOK_FILE, []);
if (!Array.isArray(GUESTBOOK)) GUESTBOOK = [];
function persistGuestbook(next) {
  writeJSON(GUESTBOOK_FILE, next);
  GUESTBOOK = next;
}

/* 按键计数的限流：窗口内超过 n 次就拒（单进程，内存里记着就够） */
const buckets = new Map();
function tooMany(key, n, ms) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + ms }; buckets.set(key, b); }
  return ++b.n > n;
}
// 阅读数：同一个 IP 6 小时内反复打开同一篇只算一次，刷新刷不上去
const VIEW_GAP = 6 * 3600e3;
const viewed = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k);
  for (const [k, t] of viewed) if (now - t > VIEW_GAP) viewed.delete(k);
}, 10 * 60e3).unref();

let dirtySite = false, dirtyPosts = false, dirtyPlane = false;
function persistSite(next = SITE) {
  if (!dirtySite && next === SITE) return;
  writeJSON(SITE_FILE, next);
  SITE = next;
  dirtySite = false;
}
function persistPosts(next = POSTS) {
  if (!dirtyPosts && next === POSTS) return;
  writeJSON(POSTS_FILE, next);
  POSTS = next;
  dirtyPosts = false;
}
function persistPlane(next = PLANE) {
  if (!dirtyPlane && next === PLANE) return;
  writeJSON(PLANE_FILE, next);
  PLANE = next;
  dirtyPlane = false;
}
function persistDrafts(next = DRAFTS) {
  writeJSON(DRAFTS_FILE, next);
  DRAFTS = next;
}
function persistAll() {
  let ok = true;
  for (const save of [persistSite, persistPosts, persistPlane]) {
    try { save(); } catch (error) { ok = false; console.error('[persist]', error); }
  }
  return ok;
}
setInterval(persistAll, 20e3).unref();
function shutdown() { process.exit(persistAll() ? 0 : 1); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

/* ---------- 工具 ---------- */
function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b) });
  res.end(b);
}
/* 图片上传是二进制体，不能走 readBody（那个按 JSON 解析） */
function readRaw(req, cb, limit) {
  const max = limit || UPLOAD_MAX;
  let chunks = [], n = 0, done = false;
  const fin = (err, buf) => { if (done) return; done = true; invoke(req, () => cb(err, buf)); };
  req.on('data', c => {
    n += c.length;
    if (n > max) { fin(new Error('体积超过上限')); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => fin(null, Buffer.concat(chunks)));
  req.on('error', e => fin(e));
  req.on('aborted', () => fin(new Error('连接中断')));
}
const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function slugify(s) {
  const t = String(s || '').trim().toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5\- ]/g, '').replace(/\s+/g, '-').slice(0, 60);
  return t || ('post-' + crypto.randomBytes(4).toString('hex'));
}

function clientIP(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || (req.socket.remoteAddress || '').replace(/^::ffff:/, '') || '?';
}

/* ---------- 静态文件 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml'
};
function serveStatic(urlPath, res, method, publicDir = CFG.publicDir) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const fp = path.normalize(path.join(publicDir, rel));
  // startsWith() 会误把 `public-old` 当成 `public` 的子目录，必须用
  // path.relative() 做目录边界判断，避免静态路径穿越到旁边的目录。
  const relative = path.relative(publicDir, fp);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(fp, (e, buf) => {
    if (e) {
      // SPA 回退：非静态资源的路径一律返回首页，交给前端路由
      if (publicDir === CFG.publicDir && !path.extname(rel)) {
        fs.readFile(path.join(CFG.publicDir, 'index.html'), (e2, b2) => {
          if (e2) { res.writeHead(404); res.end('Not Found'); return; }
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
          res.end(method === 'HEAD' ? undefined : b2);
        });
        return;
      }
      res.writeHead(404); res.end('Not Found'); return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': path.extname(fp) === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(method === 'HEAD' ? undefined : buf);
  });
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

/* ---------- 身份 ---------- */
let UPSTREAM = new URL(CFG.upstream);

/* 登录服务验完身份后，nginx 把结果写进 X-Auth-* 头再转过来（客户端自己带的同名头会被覆盖）；
   本服务只监听 127.0.0.1，外面绕不过 nginx */
async function currentUser(req) {
  const raw = req.headers['x-auth-user'];
  if (!raw) return null;
  try {
    return {
      key: decodeURIComponent(raw),
      name: decodeURIComponent(req.headers['x-auth-display'] || raw),
      perms: String(req.headers['x-auth-perms'] || '').split(',').filter(Boolean)
    };
  } catch (e) { return null; }
}
const can = (au, perm) => !!au && au.perms.indexOf(perm) >= 0;

/* ---------- 内容 API ---------- */
function publicSite() {
  const s = Object.assign({}, SITE);
  delete s.updatedAt;
  delete s.admins;   // 不对外暴露管理员名单（内部字段）
  return s;
}
function planeStats(key) {
  const r = PLANE[key];
  if (!r) return { best: 0, total: 0, runs: [] };
  return { best: r.best || 0, total: r.total || 0, runs: (r.runs || []).slice(0, PLANE_RUNS_MAX) };
}
/* 排行榜：按最好成绩排，同分按名字稳定排序；只统计有成绩的人 */
function planeBoard(key) {
  const all = Object.keys(PLANE).map(function(k) {
    const r = PLANE[k] || {};
    return { key: k, name: String(r.name || k), best: Number(r.best) || 0, total: Number(r.total) || 0 };
  }).filter(function(x) { return x.best > 0; })
    .sort(function(a, b) { return b.best - a.best || a.name.localeCompare(b.name); });
  const at = all.findIndex(function(x) { return x.key === key; });
  return {
    board: all.slice(0, PLANE_BOARD_MAX).map(function(x, i) {
      return { rank: i + 1, name: x.name, best: x.best, total: x.total, me: x.key === key };
    }),
    total: all.length,
    meRank: at < 0 ? 0 : at + 1,
    meBest: at < 0 ? 0 : all[at].best
  };
}

/* ---------- 文章草稿 ---------- */
function draftSummary(d) {
  return { id: d.id, title: d.title || '', updatedAt: d.updatedAt || 0, size: String(d.content || '').length };
}
function listDrafts() {
  return Object.keys(DRAFTS).map(k => DRAFTS[k]).filter(Boolean)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map(draftSummary);
}
function normDraft(body, id) {
  const s = x => String(x == null ? '' : x);
  const content = s(body.content);
  if (content.length > MAX_BODY) return { error: '草稿正文超过上限（' + MAX_BODY + ' 字符）' };
  return { draft: {
    id: id, postId: s(body.postId).slice(0, 40), title: s(body.title).slice(0, 200),
    slug: s(body.slug).slice(0, 80), date: s(body.date).slice(0, 20),
    tags: Array.isArray(body.tags) ? body.tags.map(x => s(x).slice(0, 40)).slice(0, 20) : [],
    summary: s(body.summary).slice(0, 500), content: content, pinned: !!body.pinned,
    updatedAt: Date.now()
  }};
}
function pruneDrafts(drafts = DRAFTS) {
  const keys = Object.keys(drafts);
  if (keys.length <= DRAFTS_MAX) return;
  keys.map(k => drafts[k]).filter(Boolean)
    .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
    .slice(0, keys.length - DRAFTS_MAX)
    .forEach(d => { delete drafts[d.id]; });
}

/* ---------- 图片上传 ---------- */
/* 只认文件头的魔数，不认客户端给的 Content-Type 和扩展名。
 * 故意不收 SVG：SVG 里能塞脚本，等于给自己开一个存储型 XSS 的口子。 */
const IMG_TYPES = [
  { ext: '.png', ok: b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47 },
  { ext: '.jpg', ok: b => b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  { ext: '.gif', ok: b => b.length > 6 && (b.slice(0, 6).toString('latin1') === 'GIF87a' || b.slice(0, 6).toString('latin1') === 'GIF89a') },
  { ext: '.webp', ok: b => b.length > 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' }
];
function sniffImage(buf) {
  for (const t of IMG_TYPES) { try { if (t.ok(buf)) return t; } catch (e) {} }
  return null;
}
function safeBase(name) {
  const b = String(name || '').replace(/\.[^.]*$/, '').toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return b || 'img';
}
function serveUpload(name, res, method) {
  const fp = path.normalize(path.join(UPLOAD_DIR, decodeURIComponent(name)));
  const rel = path.relative(UPLOAD_DIR, fp);
  if (!rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) { res.writeHead(403); res.end('Forbidden'); return; }
  const mime = MIME[path.extname(fp).toLowerCase()];
  if (!mime || mime.indexOf('image/') !== 0) { res.writeHead(404); res.end('Not Found'); return; }
  fs.readFile(fp, (e, buf) => {
    if (e) { res.writeHead(404); res.end('Not Found'); return; }
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable' });
    res.end(method === 'HEAD' ? undefined : buf);
  });
}

/* ---------- 联机对战房间 ----------
 * 传输用普通 POST 轮询而不是 WebSocket：站点前面是 IIS + ARR 反代，
 * WebSocket 要额外装功能、改配置，SSE 又可能被 ARR 缓冲吞掉；纯请求响应最稳。
 * 玩家自己的飞机由自己的客户端算（手感跟着本地走），服务端只做中转 + 局数判定。 */
const DUEL_MAX = 4;
const DUEL_WINS = 5;              // 先赢这么多局算赢下整场
const DUEL_ROOM_TTL = 45000;
const DUEL_PLAYER_TTL = 12000;
const DUEL_SHOTS_MAX = 240;
const DUEL_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let DUEL = Object.create(null);

function duelNewCode() {
  for (let n = 0; n < 200; n++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += DUEL_CODE_CHARS[crypto.randomInt(DUEL_CODE_CHARS.length)];
    if (!DUEL[c]) return c;
  }
  return null;
}
function duelSweep() {
  const now = Date.now();
  for (const code of Object.keys(DUEL)) {
    const r = DUEL[code];
    for (const s of Object.keys(r.players)) {
      if (now - r.players[s].seen > DUEL_PLAYER_TTL) delete r.players[s];
    }
    if (!Object.keys(r.players).length || now - r.seen > DUEL_ROOM_TTL) delete DUEL[code];
  }
}
setInterval(duelSweep, 15000).unref();

/* 道具由服务端发牌，两端看到的才是同一份。
   以前各端自己 Math.random() 生成，位置和类型天然对不上。
   下面的场地尺寸与障碍物必须跟 duel.html 里的一致 —— 落点要避开障碍物，否则掉进去永远捡不到。 */
const DUEL_W = 960, DUEL_H = 600, DUEL_POWER_LIFE = 13;
const DUEL_POWER_INTERVAL = 5, DUEL_POWER_MAX = 10;
const DUEL_OBST = [
  { x: 170, y: 140, w: 74, h: 74 }, { x: 716, y: 140, w: 74, h: 74 },
  { x: 170, y: 386, w: 74, h: 74 }, { x: 716, y: 386, w: 74, h: 74 },
  { x: 448, y: 268, w: 64, h: 64 }
];

function duelSpawnPowerup(r) {
  for (let n = 0; n < 40; n++) {
    const x = 70 + Math.random() * (DUEL_W - 140);
    const y = 70 + Math.random() * (DUEL_H - 140);
    let ok = true;
    for (const o of DUEL_OBST) {
      if (x > o.x - 32 && x < o.x + o.w + 32 && y > o.y - 32 && y < o.y + o.h + 32) { ok = false; break; }
    }
    if (ok) {
      for (const s of Object.keys(r.players)) {
        const p = r.players[s];
        if (Math.hypot(p.x - x, p.y - y) < 150) { ok = false; break; }
      }
    }
    if (ok && r.powerups.some(u => Math.hypot(u.x - x, u.y - y) < 52)) ok = false;
    if (ok) return { id: ++r.powerSeq, x: x, y: y, type: Math.random() < 0.68 ? 'rapid' : 'heal', born: Date.now() };
  }
  return null;
}

function duelTick(body) {
  const code = String(body.code || '').toUpperCase();
  const r = DUEL[code];
  if (!r) return { code: 404, j: { error: '房间不存在' } };
  const now = Date.now();
  r.seen = now;

  let slot = Number(body.slot);
  const mine = Number.isInteger(slot) && r.players[slot] && (now - r.players[slot].seen <= DUEL_PLAYER_TTL);
  if (!mine) {
    slot = -1;
    for (let i = 0; i < DUEL_MAX; i++) if (!r.players[i]) { slot = i; break; }
    if (slot < 0) return { code: 409, j: { error: '房间满了' } };
  }

  const p = r.players[slot] || (r.players[slot] = { slot: slot, wins: 0, hp: 100, dead: false });
  p.name = String(body.name || '').slice(0, 16) || ('玩家' + (slot + 1));
  p.x = Number(body.x) || 0;
  p.y = Number(body.y) || 0;
  p.ang = Number(body.ang) || 0;
  /* hp / dead 只在客户端真的带了的时候才更新：
     只发 since 的纯轮询帧不该被当成「血量 0 死亡」，否则会把一整局判给对手 */
  if (body.hp !== undefined) p.hp = Math.max(0, Math.min(100, Number(body.hp) || 0));
  if (body.dead !== undefined) p.dead = !!body.dead;
  else if (body.hp !== undefined) p.dead = p.hp <= 0;
  /* 局数由服务端说了算，只升不降，免得客户端把它改小 */
  p.wins = Math.max(p.wins || 0, Number(body.wins) || 0);
  p.seen = now;

  const shots = Array.isArray(body.shots) ? body.shots.slice(0, 24) : [];
  for (const s of shots) {
    r.shots.push({ id: ++r.shotSeq, slot: slot, x: Number(s.x) || 0, y: Number(s.y) || 0, ang: Number(s.ang) || 0 });
  }
  if (r.shots.length > DUEL_SHOTS_MAX) r.shots.splice(0, r.shots.length - DUEL_SHOTS_MAX);

  /* 有人点了「再来一局」：清空胜场、全员复活、开新的一场 */
  if (body.restart && r.over != null) {
    r.over = null;
    for (const s of Object.keys(r.players)) { r.players[s].wins = 0; r.players[s].dead = false; }
    r.round++;
    r.powerups.length = 0;
    r.powerTimer = 0;
  }

  const slots = Object.keys(r.players);
  const alive = slots.filter(s => !r.players[s].dead);
  /* 只剩一个人活着就结算这一局。整场已经有人赢满时不再结算，等人点「再来一局」 */
  if (r.over == null && slots.length >= 2 && alive.length === 1) {
    const w = r.players[alive[0]];
    w.wins = (w.wins || 0) + 1;
    if (w.wins >= DUEL_WINS) r.over = w.slot;   // 赢满整场：宣布获胜
    else {
      for (const s of slots) r.players[s].dead = false;
      r.round++;
    }
  }

  /* 道具：服务端发牌与回收，客户端只负责画、以及上报自己吃到了哪一个 */
  const nowMs = Date.now();
  const step = Math.min(1, (nowMs - (r.lastTick || nowMs)) / 1000);
  r.lastTick = nowMs;
  r.powerTimer -= step;
  if (r.powerTimer <= 0) {
    const count = 1 + Math.floor(Math.random() * 2);
    let made = 0, tries = 0;
    while (made < count && r.powerups.length < DUEL_POWER_MAX && tries++ < count * 3) {
      const u = duelSpawnPowerup(r);
      if (u) { r.powerups.push(u); made++; }
    }
    r.powerTimer = DUEL_POWER_INTERVAL;
  }
  if (body.took != null) {
    const ti = r.powerups.findIndex(u => u.id === body.took);
    if (ti >= 0) r.powerups.splice(ti, 1);
  }
  for (let i = r.powerups.length - 1; i >= 0; i--) {
    if (nowMs - r.powerups[i].born > DUEL_POWER_LIFE * 1000) r.powerups.splice(i, 1);
  }

  const since = Math.max(0, Number(body.since) || 0);
  return { code: 200, j: {
    ok: true, slot: slot, round: r.round, shotSeq: r.shotSeq, over: r.over == null ? null : r.over,
    powerups: r.powerups.map(u => ({ id: u.id, x: u.x, y: u.y, type: u.type,
      life: Math.max(0, DUEL_POWER_LIFE - (nowMs - u.born) / 1000) })),
    players: slots.map(s => {
      const q = r.players[s];
      return { slot: q.slot, name: q.name, x: q.x, y: q.y, ang: q.ang, hp: q.hp, wins: q.wins, dead: q.dead };
    }),
    shots: r.shots.filter(s => s.id > since && s.slot !== slot)
  }};
}

function postSummary(p) {
  return {
    id: p.id, slug: p.slug, title: p.title, date: p.date, tags: p.tags || [],
    summary: p.summary || '', pinned: !!p.pinned, views: p.views || 0
  };
}
function findPost(key) {
  return POSTS.find(p => p.id === key || p.slug === key);
}

const MAX_POSTS = 500;
const MAX_BODY = 400000;   // 单篇文章正文上限 400KB

function normPost(input, existing) {
  const now = Date.now();
  const title = String((input && input.title) || '').trim().slice(0, 120);
  if (!title) return { error: '标题不能为空' };
  const content = String((input && input.content) || '').slice(0, MAX_BODY);
  const p = {
    id: (existing && existing.id) || crypto.randomBytes(8).toString('hex'),
    slug: String((input && input.slug) || (existing && existing.slug) || slugify(title)).slice(0, 80),
    title: title,
    date: String((input && input.date) || (existing && existing.date) || new Date().toISOString().slice(0, 10)).slice(0, 10),
    tags: Array.isArray(input && input.tags) ? input.tags.slice(0, 8).map(t => String(t).slice(0, 20)) : ((existing && existing.tags) || []),
    summary: String((input && input.summary) || '').slice(0, 300),
    content: content,
    pinned: !!(input && input.pinned),
    views: (existing && existing.views) || 0,
    createdAt: (existing && existing.createdAt) || now,
    updatedAt: now
  };
  return { post: p };
}

function normSite(input) {
  const s = Object.assign({}, SITE);
  const str = (k, max) => { if (typeof input[k] === 'string') s[k] = input[k].slice(0, max); };
  str('name', 40); str('handle', 40); str('tagline', 80); str('intro', 500);
  str('avatar', 500); str('footer', 300); str('icp', 120);
  if (Array.isArray(input.works)) {
    s.works = input.works.slice(0, 24).map(w => ({
      title: String((w && w.title) || '').slice(0, 40),
      desc: String((w && w.desc) || '').slice(0, 200),
      url: String((w && w.url) || '').slice(0, 500),
      icon: String((w && w.icon) || '').slice(0, 8),
      tag: String((w && w.tag) || '').slice(0, 16),
      external: !!(w && w.external)
    })).filter(w => w.title);
  }
  if (Array.isArray(input.social)) {
    s.social = input.social.slice(0, 12).map(x => ({
      label: String((x && x.label) || '').slice(0, 24),
      url: String((x && x.url) || '').slice(0, 500),
      icon: String((x && x.icon) || '').slice(0, 8)
    })).filter(x => x.label && x.url);
  }
  if (Array.isArray(input.friends)) {
    s.friends = input.friends.slice(0, 30).map(x => ({
      name: String((x && x.name) || '').slice(0, 40),
      url: String((x && x.url) || '').slice(0, 500),
      desc: String((x && x.desc) || '').slice(0, 100)
    })).filter(x => x.name && x.url);
  }
  if (Array.isArray(input.nav)) {
    s.nav = input.nav.slice(0, 8).map(x => ({
      key: String((x && x.key) || '').slice(0, 20),
      label: String((x && x.label) || '').slice(0, 20)
    })).filter(x => x.key && x.label);
  }
  if (typeof input.contact === 'string') {
    const c = input.contact.trim().slice(0, 120);
    s.contact = !c || /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/.test(c) ? c : s.contact;
  }
  s.updatedAt = Date.now();
  return s;
}

/* ---------- 用户反馈 ---------- */
function feedbackMail(f) {
  const to = FEEDBACK_TO || SITE.contact;
  if (!mail || !mail.configured(MAIL) || !to) return;
  const kind = FEEDBACK_KINDS[f.kind] || '反馈';
  const text = '类型：' + kind + '\n' +
    '来自：' + (f.user ? f.user + '（已登录）' : '游客') + '  ' + f.ip + '\n' +
    (f.contact ? '联系方式：' + f.contact + '\n' : '') +
    (f.page ? '页面：' + f.page + '\n' : '') +
    '时间：' + new Date(f.ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + '\n\n' +
    f.content + '\n\n——\n在网站后台「用户反馈」里也能看到这条' + (/@/.test(f.contact) ? '；直接回复这封信会发给对方' : '');
  const subject = '[' + (SITE.name || 'fengye') + ' 反馈] ' + kind + '：' + f.content.replace(/\s+/g, ' ').slice(0, 30);
  mail.send(MAIL, to, subject, text, { replyTo: f.contact })
    .then(() => { persistFeedback(FEEDBACK.map(item => item.id === f.id ? { ...item, mailed: true } : item)); })
    .catch(e => console.error('[feedback] 发邮件失败：' + e.message));
}

// 校验通过就存下来；honeypot 填了、打开页面不到 3 秒就交的，当机器人，假装收到
function takeFeedback(body, au, ip) {
  if (body.website || (+body.t && Date.now() - +body.t < 3000)) return { bot: true };
  const content = String(body.content || '').trim();
  if (content.length < 5) return { error: '多写几个字吧（至少 5 个字）' };
  if (content.length > 2000) return { error: '太长了，2000 字以内' };
  const f = {
    id: crypto.randomBytes(6).toString('hex'),
    ts: Date.now(),
    kind: FEEDBACK_KINDS[body.kind] ? body.kind : 'other',
    content,
    contact: String(body.contact || '').trim().slice(0, 100),
    page: String(body.page || '').slice(0, 200),
    user: au ? au.name : null,
    ip,
    done: false,
    mailed: false
  };
  persistFeedback([f, ...FEEDBACK].slice(0, FEEDBACK_MAX));
  return { f };
}

/* ---------- 留言板 ---------- */
function guestbookText(value) {
  return String(value == null ? '' : value).replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim();
}
function publicGuestbookMessage(m) {
  return {
    id: m.id, ts: m.ts, name: m.name, content: m.content, mood: m.mood,
    verified: m.verified, pinned: m.pinned,
    reply: m.reply ? { content: m.reply.content, ts: m.reply.ts } : null
  };
}
function takeGuestbook(body, au, ip) {
  if (body.website || (+body.t && Date.now() - +body.t < 3000)) return { bot: true };
  const content = guestbookText(body.content);
  if (content.length < 2) return { error: '多写几个字吧（至少 2 个字）' };
  if (content.length > 500) return { error: '太长了，500 字以内' };
  const name = au ? au.name : String(body.name == null ? '' : body.name)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (!au && (name.length < 1 || name.length > 16)) return { error: '署名请写 1–16 个字' };
  if (tooMany('gb:' + ip, 3, 10 * 60e3) || tooMany('gbday:' + ip, 20, 86400e3) ||
      tooMany('gb:all', 300, 86400e3)) return { limited: true };
  const message = {
    id: crypto.randomBytes(6).toString('hex'), ts: Date.now(), name, content,
    mood: GUESTBOOK_MOODS.has(body.mood) ? body.mood : 'star',
    user: au ? au.name : null, verified: !!au, ip,
    hidden: false, pinned: false, reply: null
  };
  persistGuestbook([message, ...GUESTBOOK].slice(0, GUESTBOOK_MAX));
  return { message };
}

/* ---------- 反向代理 ---------- */
const PROXY_PREFIXES = [
  { prefix: '/api/', passthrough: true },   // 登录/注册/同步等，除下面本地处理的外
  { prefix: '/cet4', passthrough: true }    // 背单词页面（同域访问用）
];
const LOCAL_API = ['/api/site', '/api/posts', '/api/admin', '/api/sitehealth', '/api/guestbook'];

function isLocalApi(p) {
  return LOCAL_API.some(x => p === x || p.startsWith(x + '/') || p.startsWith(x + '?'));
}

function proxyToUpstream(req, res, url) {
  // /cet4 是给背单词程序做的同域入口，但上游服务本身只认根路径，
  // 所以转发前要把 /cet4 前缀剥掉：/cet4/ -> /，/cet4/foo -> /foo
  if (url.pathname === '/cet4') { res.writeHead(302, { Location: '/cet4/' }); res.end(); return; }
  let upPath = url.pathname;
  if (upPath.startsWith('/cet4/')) upPath = upPath.slice('/cet4'.length) || '/';

  const headers = Object.assign({}, req.headers);
  headers.host = UPSTREAM.host;
  // 让上游按真实客户端 IP 限流
  const xff = (req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  const addr = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  headers['x-forwarded-for'] = xff.concat(addr).filter(Boolean).join(', ');
  headers['x-forwarded-proto'] = req.headers['x-forwarded-proto'] || 'http';

  const preq = http.request({
    hostname: UPSTREAM.hostname, port: UPSTREAM.port || 80,
    path: upPath + url.search, method: req.method, headers: headers
  }, pres => {
    res.writeHead(pres.statusCode, pres.headers);
    pres.pipe(res);
  });
  preq.on('error', e => {
    json(res, 502, { error: '上游服务不可用：' + e.message });
  });
  preq.setTimeout(120000, () => preq.destroy(new Error('上游超时')));
  req.pipe(preq);
}

/* ---------- 主处理 ---------- */
async function handler(req, res) {
  if (await boardGamesHandler(req, res)) return;
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  /* ---------- 站点健康检查 ---------- */
  if (p === '/healthz') return json(res, 200, { ok: true, site: SITE.name, posts: POSTS.length });

  /* ---------- RSS 与 sitemap（用请求的 Host 拼绝对地址，IP 访问和域名访问都对） ---------- */
  if (p === '/feed.xml' || p === '/rss.xml') {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const base = proto + '://' + host;
    const list = POSTS.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 50);
    const x = s => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<rss version="2.0"><channel>' +
      '<title>' + x(SITE.name) + '</title>' +
      '<link>' + x(base) + '/</link>' +
      '<description>' + x(SITE.intro || SITE.tagline || '') + '</description>' +
      '<language>zh-CN</language>' +
      list.map(p2 => {
        let dt = '';
        try { dt = new Date(p2.date + 'T00:00:00Z').toUTCString(); } catch (e) {}
        return '<item>' +
          '<title>' + x(p2.title) + '</title>' +
          '<link>' + x(base) + '/#/posts/' + encodeURIComponent(p2.slug) + '</link>' +
          '<guid isPermaLink="false">' + x(p2.id) + '</guid>' +
          (dt ? '<pubDate>' + dt + '</pubDate>' : '') +
          '<description>' + x(p2.summary || '') + '</description>' +
          '</item>';
      }).join('') +
      '</channel></rss>';
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' });
    return res.end(xml);
  }
  if (p === '/sitemap.xml') {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const base = proto + '://' + host;
    const x = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const today = new Date().toISOString().slice(0, 10);
    const urls = [{ loc: base + '/', lastmod: today }]
      .concat(POSTS.map(p2 => ({ loc: base + '/#/posts/' + encodeURIComponent(p2.slug), lastmod: p2.date || today })));
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.map(u => '<url><loc>' + x(u.loc) + '</loc><lastmod>' + x(u.lastmod) + '</lastmod></url>').join('') +
      '</urlset>';
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' });
    return res.end(xml);
  }

  /* ---------- 本地内容 API ---------- */
  if (p === '/api/site' && req.method === 'GET') return json(res, 200, publicSite());

  // 当前登录身份（前端据此决定是否显示「后台」入口）
  if (p === '/api/me' && req.method === 'GET') {
    const au = await currentUser(req);
    if (!au) return json(res, 200, { name: null, admin: false, perms: [] });
    return json(res, 200, { name: au.name, admin: can(au, 'site.admin'), perms: au.perms });
  }

  /* 小游戏成绩：需要登录，只读写调用者自己的记录 */
  if (p === '/api/plane') {
    const au = await currentUser(req);
    if (!au) return json(res, 401, { error: '未登录' });
    const key = au.key;

    if (req.method === 'GET') return json(res, 200, planeStats(key));

    if (req.method === 'POST') return readBody(req, body => {
      if (body === null) return json(res, 400, { error: '请求体不是有效的 JSON' });
      const score = Math.round((Number(body.score) || 0) * 10) / 10;
      if (!(score > 0) || score > 86400) return json(res, 400, { error: '成绩无效' });
      const rec = { ...(PLANE[key] || { name: au.name, best: 0, total: 0, runs: [] }) };
      rec.name = au.name;
      rec.best = Math.max(rec.best || 0, score);
      rec.total = (rec.total || 0) + 1;
      rec.runs = [{ s: score, t: Date.now() }].concat(rec.runs || []).slice(0, PLANE_RUNS_MAX);
      persistPlane({ ...PLANE, [key]: rec });
      return json(res, 200, planeStats(key));
    });

    return json(res, 405, { error: 'method not allowed' });
  }

  /* 联机对战：建房 / 查房 / 每帧同步 */
  if (p === '/api/duel/room' && req.method === 'POST') {
    if (tooMany('duel:' + clientIP(req), 10, 60e3)) return json(res, 429, { error: '建房太频繁了，等一分钟' });
    duelSweep();
    if (Object.keys(DUEL).length >= 200) return json(res, 503, { error: '房间太多了，稍后再试' });
    const code = duelNewCode();
    if (!code) return json(res, 503, { error: '房间码用完了' });
    DUEL[code] = { code: code, created: Date.now(), seen: Date.now(), round: 1, shotSeq: 0, shots: [],
      players: {}, over: null, powerups: [], powerSeq: 0, powerTimer: 0, lastTick: 0 };
    return json(res, 200, { ok: true, code: code });
  }
  if (p.indexOf('/api/duel/room/') === 0 && req.method === 'GET') {
    const code = decodeURIComponent(p.slice('/api/duel/room/'.length)).toUpperCase();
    const r = DUEL[code];
    if (!r) return json(res, 404, { error: '房间不存在' });
    const n = Object.keys(r.players).length;
    return json(res, 200, { ok: true, code: code, players: n, full: n >= DUEL_MAX });
  }
  if (p === '/api/duel/tick' && req.method === 'POST') {
    return readBody(req, body => {
      if (body === null) return json(res, 400, { error: '请求体不是有效的 JSON' });
      const r = duelTick(body);
      return json(res, r.code, r.j);
    }, 65536);
  }

  /* 反馈与建议：谁都能交；按 IP 和全站每天限量，存下来并转发到站长邮箱 */
  if (p === '/api/feedback' && req.method === 'POST') {
    const ip = clientIP(req);
    if (tooMany('fb:' + ip, 3, 10 * 60e3) || tooMany('fbday:' + ip, 10, 86400e3)) return json(res, 429, { error: '提交得太频繁了，过一会儿再来' });
    if (tooMany('fb:all', 200, 86400e3)) return json(res, 429, { error: '今天收到的反馈太多了，明天再来，或者直接发邮件' });
    const au = await currentUser(req);
    return readBody(req, body => {
      if (body === null || typeof body !== 'object') return json(res, 400, { error: '请求体不是有效的 JSON' });
      const r = takeFeedback(body, au, ip);
      if (r.error) return json(res, 400, { error: r.error });
      if (r.f) feedbackMail(r.f);
      return json(res, 200, { ok: true });
    }, 16384);
  }

  /* 留言板：公开列表只给白名单字段，管理字段只在后台读取 */
  if (p === '/api/guestbook') {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET') {
      const requestedLimit = parseInt(url.searchParams.get('limit'), 10);
      const limit = Number.isNaN(requestedLimit) ? 30 : Math.max(1, Math.min(50, requestedLimit));
      const before = url.searchParams.get('before');
      const visible = GUESTBOOK.filter(m => m.hidden !== true);
      const list = visible.filter(m => before === null || m.ts < Number(before))
        .sort((a, b) => (before === null ? Number(!!b.pinned) - Number(!!a.pinned) : 0) || b.ts - a.ts);
      return json(res, 200, {
        messages: list.slice(0, limit).map(publicGuestbookMessage), more: list.length > limit, total: visible.length
      });
    }
    if (req.method === 'POST') {
      const au = await currentUser(req);
      const ip = clientIP(req);
      return readBody(req, body => {
        if (body === null) return json(res, 400, { error: '请求体不是有效的 JSON' });
        const r = takeGuestbook(body, au, ip);
        if (r.error) return json(res, 400, { error: r.error });
        if (r.limited) return json(res, 429, { error: '写得太快了，过一会儿再来' });
        return json(res, 200, { ok: true, message: r.message ? publicGuestbookMessage(r.message) : null });
      }, 16384);
    }
    return json(res, 405, { error: 'method not allowed' });
  }

  /* 排行榜：同样要求登录。全站是「用户名即凭据」，公开名单等于把凭据发出去 */
  if (p === '/api/plane/board' && req.method === 'GET') {
    const au = await currentUser(req);
    if (!au) return json(res, 401, { error: '未登录' });
    return json(res, 200, planeBoard(String(au.name).toLowerCase()));
  }

  if (p === '/api/posts' && req.method === 'GET') {
    const list = POSTS.slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
      String(b.date).localeCompare(String(a.date)));
    return json(res, 200, { posts: list.map(postSummary), total: list.length });
  }
  if (p.startsWith('/api/posts/') && req.method === 'GET') {
    const key = decodeURIComponent(p.slice('/api/posts/'.length));
    const post = findPost(key);
    if (!post) return json(res, 404, { error: '文章不存在' });
    const vk = clientIP(req) + '|' + post.id;
    if (!(Date.now() - (viewed.get(vk) || 0) < VIEW_GAP) && viewed.size < 100000) {
      viewed.set(vk, Date.now());
      post.views = (post.views || 0) + 1;
      dirtyPosts = true;
    }
    return json(res, 200, { post: post });
  }

  /* ---------- 管理 API ---------- */
  if (p.startsWith('/api/admin/')) {
    const act = p.slice('/api/admin/'.length);

    // 认领管理员取消了：权限统一由登录服务给（服务器上 website user grant）
    if (act === 'claim') return json(res, 410, { error: '认领入口已取消，管理员在服务器上执行 website user grant <名字> admin' });

    /* 图片上传：收二进制体，不解析 JSON。写完立刻落盘 */
    if (act === 'upload' && req.method === 'POST') {
      const au = await currentUser(req);
      if (!au) return json(res, 401, { error: '未登录或登录已失效' });
      if (!can(au, 'site.admin')) return json(res, 403, { error: '当前账号没有管理权限' });
      const mb = Math.round(UPLOAD_MAX / 1048576);
      const declared = Number(req.headers['content-length'] || 0);
      if (declared && declared > UPLOAD_MAX) return json(res, 413, { error: '图片超过 ' + mb + 'MB 上限' });
      return readRaw(req, (err, buf) => {
        if (err) return json(res, 413, { error: '图片超过 ' + mb + 'MB 上限' });
        const t = sniffImage(buf);
        if (!t) return json(res, 400, { error: '只收 PNG / JPG / GIF / WebP 图片' });
        let want = url.searchParams.get('name') || req.headers['x-file-name'] || '';
        try { want = decodeURIComponent(String(want)); } catch (e) { want = ''; }
        const name = safeBase(want) + '-' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 6) + t.ext;
        try { fs.writeFileSync(path.join(UPLOAD_DIR, name), buf); }
        catch (e) { return json(res, 500, { error: '写入失败：' + e.message }); }
        console.log('[' + new Date().toLocaleString() + '] 上传图片 ' + name + ' (' + buf.length + ' 字节, ' + clientIP(req) + ')');
        return json(res, 200, { ok: true, url: '/uploads/' + name, name: name, size: buf.length });
      }, UPLOAD_MAX);
    }

    /* 留言板：隐藏、置顶、回复和删除都要 site.admin 权限 */
    if (act === 'guestbook') {
      const au = await currentUser(req);
      if (!au) return json(res, 401, { error: '未登录或登录已失效' });
      if (!can(au, 'site.admin')) return json(res, 403, { error: '当前账号没有管理权限' });
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'GET') return json(res, 200, { messages: GUESTBOOK });
      if (req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!GUESTBOOK.some(m => m.id === id)) return json(res, 404, { error: '没有这条留言' });
        persistGuestbook(GUESTBOOK.filter(m => m.id !== id));
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST') return readBody(req, body => {
        if (body === null) return json(res, 400, { error: '请求体不是有效的 JSON' });
        const message = GUESTBOOK.find(m => m.id === body.id);
        if (!message) return json(res, 404, { error: '没有这条留言' });
        const next = { ...message };
        if (Object.hasOwn(body, 'hidden')) next.hidden = !!body.hidden;
        if (Object.hasOwn(body, 'pinned')) next.pinned = !!body.pinned;
        if (Object.hasOwn(body, 'reply')) {
          if (typeof body.reply !== 'string') return json(res, 400, { error: '回复必须是字符串' });
          const content = guestbookText(body.reply).slice(0, 500);
          next.reply = content ? { content, ts: Date.now() } : null;
        }
        persistGuestbook(GUESTBOOK.map(m => m.id === next.id ? next : m));
        return json(res, 200, { ok: true });
      }, 16384);
      return json(res, 405, { error: 'method not allowed' });
    }

    /* 用户反馈：看列表、标记处理过、删掉 */
    if (act === 'feedback') {
      const au = await currentUser(req);
      if (!au) return json(res, 401, { error: '未登录或登录已失效' });
      if (!can(au, 'site.admin')) return json(res, 403, { error: '当前账号没有管理权限' });
      if (req.method === 'GET') return json(res, 200, { feedback: FEEDBACK, mail: !!(mail && mail.configured(MAIL) && (FEEDBACK_TO || SITE.contact)) });
      if (req.method === 'DELETE') {
        const i = FEEDBACK.findIndex(f => f.id === url.searchParams.get('id'));
        if (i < 0) return json(res, 404, { error: '没有这条反馈' });
        persistFeedback(FEEDBACK.filter((_, index) => index !== i));
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST') return readBody(req, body => {
        const f = body && FEEDBACK.find(x => x.id === body.id);
        if (!f) return json(res, 404, { error: '没有这条反馈' });
        persistFeedback(FEEDBACK.map(item => item.id === f.id ? { ...item, done: !!body.done } : item));
        return json(res, 200, { ok: true });
      }, 4096);
      return json(res, 405, { error: 'method not allowed' });
    }

    /* 草稿读取：GET 也要过管理员校验，所以必须插在下面的方法检查之前 */
    if (act === 'drafts' || act.indexOf('drafts/') === 0) {
      const au = await currentUser(req);
      if (!au) return json(res, 401, { error: '未登录或登录已失效' });
      if (!can(au, 'site.admin')) return json(res, 403, { error: '当前账号没有管理权限' });
      if (req.method === 'GET') {
        const id = act === 'drafts' ? '' : decodeURIComponent(act.slice('drafts/'.length));
        if (!id) return json(res, 200, { drafts: listDrafts() });
        const d = DRAFTS[id];
        return d ? json(res, 200, { draft: d }) : json(res, 404, { error: '草稿不存在' });
      }
    }

    if (req.method !== 'POST' && req.method !== 'DELETE') return json(res, 405, { error: 'method not allowed' });
    const au = await currentUser(req);
    if (!au) return json(res, 401, { error: '未登录或登录已失效' });
    if (!can(au, 'site.admin')) return json(res, 403, { error: '当前账号没有管理权限' });

    return readBody(req, body => {
      if (body === null) return json(res, 400, { error: '请求体不是有效的 JSON' });

      if (act === 'site' && req.method === 'POST') {
        persistSite(normSite(body));
        return json(res, 200, { ok: true, site: publicSite() });
      }
      if (act === 'posts' && req.method === 'POST') {
        const existing = body.id ? POSTS.find(x => x.id === body.id) : null;
        const r = normPost(body, existing);
        if (r.error) return json(res, 400, { error: r.error });
        if (existing) {
          if (POSTS.some(x => x.slug === r.post.slug && x.id !== r.post.id)) return json(res, 409, { error: '该短链已被占用' });
          // 下一份内容先落盘，成功后才替换内存。
        } else {
          if (POSTS.length >= MAX_POSTS) return json(res, 400, { error: '文章数量已达上限' });
          if (POSTS.some(x => x.slug === r.post.slug)) return json(res, 409, { error: '该短链已被占用' });

        }
        persistPosts(existing ? POSTS.map(post => post.id === existing.id ? r.post : post) : [...POSTS, r.post]);
        return json(res, 200, { ok: true, post: r.post });
      }
      if (act === 'posts' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        const i = POSTS.findIndex(x => x.id === id || x.slug === id);
        if (i < 0) return json(res, 404, { error: '文章不存在' });
        persistPosts(POSTS.filter((_, index) => index !== i));
        return json(res, 200, { ok: true });
      }
      if (act === 'drafts' && req.method === 'POST') {
        const id = String(body.id || '');
        if (!DRAFT_ID_RE.test(id)) return json(res, 400, { error: '草稿 id 不合法' });
        const r = normDraft(body, id);
        if (r.error) return json(res, 400, { error: r.error });
        const next = { ...DRAFTS, [id]: r.draft };
        pruneDrafts(next);
        persistDrafts(next);
        return json(res, 200, { ok: true, draft: draftSummary(DRAFTS[id]) });
      }
      if (act === 'drafts' && req.method === 'DELETE') {
        const id = url.searchParams.get('id') || '';
        if (!DRAFTS[id]) return json(res, 404, { error: '草稿不存在' });
        const next = { ...DRAFTS };
        delete next[id];
        persistDrafts(next);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'no route' });
    });
  }

  /* ---------- 其余 /api/* 与 /cet4* 转发给背单词服务（登录体系就在这里） ---------- */
  if (p.startsWith('/api/') || p === '/cet4' || p.startsWith('/cet4/')) {
    return proxyToUpstream(req, res, url);
  }

  /* ---------- 上传的图片（公开只读，文章里要引用） ---------- */
  if (p.indexOf('/uploads/') === 0) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    return serveUpload(p.slice('/uploads/'.length), res, req.method);
  }

  /* ---------- 静态站点 ---------- */
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
  if (p.startsWith('/shared/fonts/')) {
    return serveStatic(p.slice('/shared/fonts'.length), res, req.method, path.join(ROOT, '../../shared/fonts'));
  }
  if (p === '/shared/tokens.css') {
    return serveStatic('/tokens.css', res, req.method, path.join(ROOT, '../../shared'));
  }
  return serveStatic(p, res, req.method);
}

/* ---------- 启动 ---------- */
function main() {
  console.log('--- 枫叶个人站 站点服务 ---');
  console.log('  监听     : ' + CFG.bind + ':' + CFG.httpPort);
  console.log('  静态目录 : ' + CFG.publicDir);
  console.log('  数据目录 : ' + CFG.dataDir + '（站点配置 + 文章）');
  console.log('  上游     : ' + CFG.upstream + '（背单词同步与页面）');
  console.log('  身份     : nginx 转来的 X-Auth-* 头（登录服务签发）');
  console.log('  文章数   : ' + POSTS.length);

  if (!fs.existsSync(path.join(CFG.publicDir, 'index.html'))) {
    console.error('  [警告] ' + path.join(CFG.publicDir, 'index.html') + ' 不存在');
  }

  http.createServer(wrap((req, res) => {
    setSecurityHeaders(res);
    return handler(req, res);
  }))
    .on('error', e => {
      console.error('[fatal] 启动失败: ' + (e.code === 'EADDRINUSE' ? ('端口 ' + CFG.httpPort + ' 已被占用') : e.message));
      process.exit(1);
    })
    .listen(CFG.httpPort, CFG.bind, () => console.log('服务已启动: http://' + CFG.bind + ':' + CFG.httpPort));
}
main();
