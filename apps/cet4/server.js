/* 四级背单词 · 多用户同步服务（零依赖，Node 18+）
 * 托管 public/ 下的页面 + 同步 API + 学习进度存储（data/progress.json）
 * 账号和登录归登录服务管：nginx 验完身份把 X-Auth-* 头转过来，这里只认这些头
 * 启动: node server.js   （可用 config.json 覆盖端口/目录）
 */
'use strict';
const http = require('http'), https = require('https');
const fs = require('fs'), path = require('path');
const { writeJSON } = require('../../shared/server/atomic-json');
const { wrap, readBody } = require('../../shared/server/request');
const sync = require('./src/sync');

const ROOT = __dirname;
function readJSON(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return {}; } }

// 配置优先级：环境变量 > config.json > 内置默认值
const ENVCFG = {};
const _port = process.env.CET4_HTTP_PORT || process.env.PORT;
if (_port) ENVCFG.httpPort = +_port;
if (process.env.CET4_HTTPS_PORT) ENVCFG.httpsPort = +process.env.CET4_HTTPS_PORT;
if (process.env.CET4_DATA_DIR) ENVCFG.dataDir = path.resolve(process.env.CET4_DATA_DIR);
if (process.env.CET4_PUBLIC_DIR) ENVCFG.publicDir = path.resolve(process.env.CET4_PUBLIC_DIR);
if (process.env.CET4_TRUST_PROXY) ENVCFG.trustProxy = process.env.CET4_TRUST_PROXY === '1';
if (process.env.CET4_BIND) ENVCFG.bind = process.env.CET4_BIND;
const CFG = Object.assign(
  { httpPort: 8765, httpsPort: 0, dataDir: path.join(ROOT, 'data'), publicDir: path.join(ROOT, 'public'), trustProxy: false, bind: '127.0.0.1' },
  readJSON(path.join(ROOT, 'config.json')),
  ENVCFG
);

fs.mkdirSync(CFG.dataDir, { recursive: true });
const DATA_FILE = path.join(CFG.dataDir, 'progress.json');
const LEGACY_FILE = path.join(CFG.dataDir, 'users.json');   // 账号还归背单词管时的老文件

/* 进度文件是唯一数据存储：解析失败时绝不静默按空库启动，
 * 否则下一次 persist 就会把真实用户数据整体覆盖掉。 */
function readStore(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (e) { console.error('[fatal] 无法读取 ' + file + ': ' + e.message); process.exit(1); }
  if (!raw.trim()) return {};
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('顶层不是对象');
    return o;
  } catch (e) {
    const bak = file + '.corrupt-' + Date.now();
    try { fs.copyFileSync(file, bak); } catch (_) {}
    console.error('[fatal] ' + file + ' 解析失败(' + e.message + ')，已备份到 ' + bak + '，拒绝启动以免覆盖用户数据');
    process.exit(1);
  }
}
function loadStore() {
  if (fs.existsSync(DATA_FILE)) return readStore(DATA_FILE);
  if (!fs.existsSync(LEGACY_FILE)) return {};
  // 第一次启动：从老 users.json 里只拿学习进度，令牌不要了（登录服务那边自己导入账号）
  const old = readStore(LEGACY_FILE), out = {};
  for (const k in old) out[k] = { display: old[k].display || k, created: old[k].created || Date.now(), db: old[k].db };
  writeJSON(DATA_FILE, out);
  console.log('已从 ' + LEGACY_FILE + ' 迁出 ' + Object.keys(out).length + ' 个账号的学习进度（原文件保留）');
  return out;
}
let STORE = loadStore();
function persist(next) {
  writeJSON(DATA_FILE, next);
  STORE = next;
}

function json(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b) });
  res.end(b);
}
/* nginx 验完身份写进来的头；本服务只监听 127.0.0.1，客户端自己带的同名头会被 nginx 覆盖 */
function userOf(req) {
  const raw = req.headers['x-auth-user'];
  if (!raw) return null;
  try {
    return {
      key: decodeURIComponent(raw).toLowerCase(),
      display: decodeURIComponent(req.headers['x-auth-display'] || raw),
      perms: String(req.headers['x-auth-perms'] || '').split(',')
    };
  } catch (e) { return null; }
}
const rlMap = new Map();
function overLimit(ip) {
  const now = Date.now(); let r = rlMap.get(ip);
  if (!r || now > r.reset) { r = { n: 0, reset: now + 60e3 }; rlMap.set(ip, r); }
  return ++r.n > 600;
}
// 定期清理过期的限流桶，避免长时间运行后内存无限增长
setInterval(() => { const now = Date.now(); for (const [k, v] of rlMap) if (now > v.reset) rlMap.delete(k); }, 5 * 60e3).unref();

function clientIP(req) {
  let ip = (req.socket.remoteAddress || '?').replace(/^::ffff:/, '');
  // 经 IIS/Nginx 反向代理时 remoteAddress 恒为 127.0.0.1，需按 X-Forwarded-For 还原真实来源
  if (CFG.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) ip = xff.replace(/^::ffff:/, '');
  }
  return ip;
}

/* ---------- 导入词库（lexicons） ----------
 * 用户可导入任意单词集，不再局限于内置的 CET4 词表。
 * 词库随账号同步，因此必须严格限界：服务端不能无条件信任客户端上传的体积。 */
const LEX_MAX_NAMES = 20;                 // 最多 20 个自建词库
const LEX_MAX_WORDS = 50000;              // 单个词库最多 5 万词
const LEX_MAX_TRANS = 8;                  // 单个词最多 8 条释义
const LEX_MAX_BYTES = 4 * 1024 * 1024;    // 所有词库序列化后总上限 4MB

function normLexEntry(x) {
  if (!x || typeof x !== 'object' || typeof x.w !== 'string') return null;
  const w = x.w.trim().slice(0, 64);
  if (!w) return null;
  const t = (Array.isArray(x.t) ? x.t : []).slice(0, LEX_MAX_TRANS).map(y => ({
    p: String((y && y.p) || '').slice(0, 16),
    c: String((y && y.c) || '').slice(0, 300)
  })).filter(y => y.c);
  if (!t.length) return null;
  const s = (x.s && (x.s.e || x.s.c))
    ? { e: String(x.s.e || '').slice(0, 400), c: String(x.s.c || '').slice(0, 400) }
    : null;
  return { w, uk: String(x.uk || '').slice(0, 64), us: String(x.us || '').slice(0, 64), t, s };
}

/* 词库总体积预算。
 * 反复从「最大的那个词库」尾部按比例裁词，直到符合预算。
 *  - 不能整个丢弃词库（用户会莫名其妙少一整个词库）
 *  - 必须对「合并后的结果」也执行：早期只在 normDB 里做过，
 *    于是多推几个词库累加起来就能突破预算（实测 7.11MB vs 预算 4MB）。
 *  - 用 Buffer.byteLength 而不是 .length —— 后者数的是 UTF-16 字符数，
 *    中文在 UTF-8 里占 3 字节，会让实际体积达到预算的两倍。
 */
function enforceLexBudget(out) {
  for (let guard = 0; guard < 500; guard++) {
    let size;
    try { size = Buffer.byteLength(JSON.stringify(out), 'utf8'); } catch (e) { size = Infinity; }
    if (size <= LEX_MAX_BYTES) break;
    let biggest = null, biggestLen = 0;
    for (const k in out) if (out[k] && out[k].w && out[k].w.length > biggestLen) { biggestLen = out[k].w.length; biggest = k; }
    if (!biggest || biggestLen <= 1) break;
    const cut = Math.max(1, Math.ceil(biggestLen * 0.1));
    out[biggest].w = out[biggest].w.slice(0, biggestLen - cut);
    out[biggest].truncated = true;
    out[biggest].origWords = out[biggest].origWords || biggestLen;
  }
  return out;
}

function normLexicons(src) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const name of Object.keys(src).slice(0, LEX_MAX_NAMES)) {
    const L = src[name];
    if (!L || typeof L !== 'object') continue;
    const arr = Array.isArray(L.w) ? L.w : (Array.isArray(L) ? L : null);
    if (!arr) continue;
    const seen = new Set(), words = [];
    for (const raw of arr.slice(0, LEX_MAX_WORDS)) {
      const e = normLexEntry(raw);
      if (!e) continue;
      const k = e.w.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k); words.push(e);
    }
    if (!words.length) continue;
    const item = { w: words, ts: +L.ts || 0 };
    if (arr.length > LEX_MAX_WORDS) { item.truncated = true; item.origWords = arr.length; }
    out[String(name).slice(0, 40)] = item;
  }
  return enforceLexBudget(out);
}

function newDB() { return { words: {}, log: {}, checkins: {}, settings: { goal: 20, u: 0 }, lexicons: {}, activeLex: '', lexU: 0, lexDeleted: {}, resetId: '' }; }
function normDB(d) {
  const e = newDB();
  if (!d || typeof d !== 'object') return e;
  if (d.words && typeof d.words === 'object') for (const k in d.words) {
    const x = d.words[k]; if (!x || typeof x.s !== 'number') continue;
    e.words[k] = { s: Math.max(0, Math.min(6, x.s | 0)), due: +x.due || 0, u: +x.u || 0, added: String(x.added || '').slice(0, 10) };
  }
  if (d.log && typeof d.log === 'object') for (const k in d.log) {
    const x = d.log[k]; if (!x) continue;
    e.log[k.slice(0, 10)] = { learned: Math.max(0, x.learned | 0), reviewed: Math.max(0, x.reviewed | 0) };
  }
  if (d.checkins && typeof d.checkins === 'object') for (const k in d.checkins) if (d.checkins[k]) e.checkins[k.slice(0, 10)] = 1;
  if (d.settings && d.settings.goal) {
    e.settings.goal = Math.max(5, Math.min(200, d.settings.goal | 0));
    e.settings.u = Math.max(0, +d.settings.u || 0);
  }
  // 可自定义的应用标题（表头）
  if (d.settings && typeof d.settings.title === 'string' && d.settings.title.trim()) {
    e.settings.title = d.settings.title.trim().slice(0, 24);
    e.settings.tu = Math.max(0, +d.settings.tu || 0);
  }
  e.resetId = /^\d{12}:[a-z0-9-]{8,80}$/.test(d.resetId || '') ? d.resetId : '';
  if (d.lexDeleted && typeof d.lexDeleted === 'object') {
    for (const [name, time] of Object.entries(d.lexDeleted)) {
      if (name.length <= 40 && !['__proto__', 'constructor', 'prototype'].includes(name) && Number.isSafeInteger(time) && time > 0) e.lexDeleted[name] = time;
    }
  }
  e.lexicons = normLexicons(d.lexicons);
  e.activeLex = String(d.activeLex || '').slice(0, 40);
  // 当前词库也带时间戳：否则「切回内置词库」会发出空串，被合并逻辑当成"无意见"而失效
  e.lexU = Math.max(0, +d.lexU || 0);
  return e;
}
function mergeDB(base, inc) {
  const merged = sync.merge(base, inc);
  enforceLexBudget(merged.lexicons);
  return merged;
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};
function serveStatic(url, res) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const fp = path.normalize(path.join(CFG.publicDir, rel));
  const relative = path.relative(CFG.publicDir, fp);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) { res.writeHead(403); res.end('Forbidden'); return; }
  fs.readFile(fp, (e, buf) => {
    if (e) { res.writeHead(404); res.end('Not Found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream', 'Cache-Control': /\.[0-9a-f]{16}\.js$/.test(fp) ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(buf);
  });
}

function handler(req, res) {
  const ip = clientIP(req);
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(url, res);
  if (overLimit(ip)) return json(res, 429, { error: '请求过于频繁，请稍后再试' });
  const p = url.pathname.slice(5);

  if (p === 'ping') return json(res, 200, { ok: true });
  if (p === 'register' || p === 'login' || p === 'logout') return json(res, 410, { error: '登录改到 /login 了，刷新页面就好' });
  const au = userOf(req);
  if (p === 'whoami') return au ? json(res, 200, { name: au.display }) : json(res, 401, { error: 'unauthorized' });
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
  if (!au) return json(res, 401, { error: '未登录或登录已失效' });
  if (au.perms.indexOf('cet4.sync') < 0) return json(res, 403, { error: '这个账号不能同步' });

  readBody(req, body => {
    if (body === null) return json(res, 400, { error: '请求体不是有效的 JSON' });
    if (p === 'sync') {
      const previous = STORE[au.key] || { created: Date.now(), db: newDB() };
      const u = { ...previous, display: au.display, db: mergeDB(normDB(previous.db), normDB(body.db)) };
      persist({ ...STORE, [au.key]: u });
      return json(res, 200, { db: u.db });
    }
    return json(res, 404, { error: 'no route' });
  }, 15e6);
}

function main() {
  const userCount = Object.keys(STORE).length;
  console.log('--- CET4 背单词同步服务 ---');
  console.log('  数据文件 : ' + DATA_FILE + '（' + userCount + ' 个用户）');
  console.log('  静态目录 : ' + CFG.publicDir);
  console.log('  监听地址 : ' + CFG.bind + ':' + CFG.httpPort + (CFG.bind === '127.0.0.1' ? '（仅本机，适合前面有 IIS/Nginx 反代）' : ''));
  console.log('  信任代理 : ' + (CFG.trustProxy ? '是（读取 X-Forwarded-For）' : '否'));
  if (!fs.existsSync(path.join(CFG.publicDir, 'index.html')))
    console.error('  [警告] ' + path.join(CFG.publicDir, 'index.html') + ' 不存在，请先运行 node src/build.js');

  function listenFail(tag) {
    return e => {
      if (e.code === 'EADDRINUSE') console.error('[fatal] ' + tag + ' 端口 ' + (tag === 'HTTP' ? CFG.httpPort : CFG.httpsPort) + ' 已被占用，服务无法启动');
      else console.error('[fatal] ' + tag + ' 启动失败: ' + e.message);
      process.exit(1);
    };
  }

  const keyP = path.join(ROOT, 'certs', 'key.pem'), certP = path.join(ROOT, 'certs', 'cert.pem');
  if (CFG.httpsPort > 0 && fs.existsSync(keyP) && fs.existsSync(certP)) {
    try {
      https.createServer({ key: fs.readFileSync(keyP), cert: fs.readFileSync(certP) }, wrap(handler))
        .on('error', listenFail('HTTPS')).listen(CFG.httpsPort, CFG.bind);
      console.log(`HTTPS 已启动，端口 ${CFG.httpsPort}`);
      if (CFG.httpPort > 0) {
        http.createServer((q, s) => {
          const host = (q.headers.host || '').split(':')[0];
          const port = CFG.httpsPort === 443 ? '' : ':' + CFG.httpsPort;
          s.writeHead(301, { Location: 'https://' + host + port + q.url }); s.end();
        }).on('error', listenFail('HTTP')).listen(CFG.httpPort, CFG.bind);
        console.log(`HTTP ${CFG.httpPort} -> HTTPS 跳转已启动`);
      }
      return;
    } catch (e) { console.error('HTTPS 启动失败，回退 HTTP:', e.message); }
  }
  if (CFG.httpsPort > 0) console.log('未找到 certs/key.pem 与 certs/cert.pem，暂以 HTTP 运行（部署证书后自动启用 HTTPS）');
  http.createServer(wrap(handler)).on('error', listenFail('HTTP'))
    .listen(CFG.httpPort, CFG.bind, () => console.log(`服务已启动: http://${CFG.bind}:${CFG.httpPort}`));
}
main();
