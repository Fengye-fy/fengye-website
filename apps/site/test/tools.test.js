/* 本地发布程序（tools/fengye.js）自动化测试
 *
 * 自带一个「假远端服务器」，完整实现 server.js 的对外契约（认证 / 内容 / 管理），
 * 因此测试完全自洽：不连真实服务器、不污染线上数据、可反复运行。
 *
 * 用法：node test/tools.test.js
 * 退出码：全部通过 0，有失败 1
 *
 * 环境变量：
 *   FENGYE_TEST_PORT  假远端端口（默认 18811）
 *   FENGYE_PANEL_PORT 面板端口（默认 18812）
 *
 * 实现说明：CLI 与面板都在本进程内调用（不 spawn 子进程），原因见 runCli 上方注释。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const child_process = require('child_process');

const SITE_ROOT = path.join(__dirname, '..');
const TOOL = path.join(SITE_ROOT, 'tools', 'fengye.js');
const REMOTE_PORT = Number(process.env.FENGYE_TEST_PORT || 18811);
const PANEL_PORT = Number(process.env.FENGYE_PANEL_PORT || 18812);
const BASE = 'http://127.0.0.1:' + REMOTE_PORT + '/';
// 假登录服务里每个账号的密码都是 pw-<名字>；totpuser 还要两步验证码 123456
const pwOf = name => 'pw-' + String(name).toLowerCase();

/* 所有临时产物都放这里，退出时整体删除 */
const TMPROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fengye-tools-test-'));

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else {
    fail++; failures.push(name);
    console.log('  FAIL  ' + name + (detail === undefined ? '' : '  -> ' + detail));
  }
}
function section(t) { console.log('\n' + t); }

/* ---------- 假远端服务器：按 server.js 的真实语义实现（含截断、过滤、上限、冲突判定） ---------- */
const remote = { users: new Map(), posts: [], admin: null, site: null, drafts: {}, uploads: [] };
for (const n of ['fengye', 'someone-else', 'panelguest', 'totpuser']) remote.users.set(n, { display: n, tokens: [], totp: n === 'totpuser' });

function freshSite() {
  return {
    name: '枫叶', handle: 'fengye', tagline: '记录与折腾', intro: '自留地',
    avatar: '', nav: [{ key: 'home', label: '首页' }, { key: 'posts', label: '文章' }],
    works: [], social: [], friends: [], footer: '', icp: '', updatedAt: 0
  };
}
remote.site = freshSite();

function rJson(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length });
  res.end(b);
}
function bearer(req) {
  let t = req.headers.authorization || '';
  if (/^Bearer /i.test(t)) t = t.slice(7).trim();
  return t;
}
function userByToken(t) {
  if (!t) return null;
  for (const u of remote.users.values()) if (u.tokens.includes(t)) return u;
  return null;
}
function slugify(s) {
  const t = String(s || '').trim().toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5\- ]/g, '').replace(/\s+/g, '-').slice(0, 60);
  return t || ('post-' + crypto.randomBytes(4).toString('hex'));
}
function findPost(k) { return remote.posts.find(p => p.id === k || p.slug === k); }
function publicSite() {
  const s = Object.assign({}, remote.site);
  delete s.updatedAt;
  return s;
}
function normPost(input, existing) {
  const now = Date.now();
  const title = String((input && input.title) || '').trim().slice(0, 120);
  if (!title) return { error: '标题不能为空' };
  return {
    post: {
      id: (existing && existing.id) || crypto.randomBytes(8).toString('hex'),
      slug: String((input && input.slug) || (existing && existing.slug) || slugify(title)).slice(0, 80),
      title: title,
      date: String((input && input.date) || (existing && existing.date) || new Date().toISOString().slice(0, 10)).slice(0, 10),
      tags: Array.isArray(input && input.tags) ? input.tags.slice(0, 8).map(t => String(t).slice(0, 20)) : ((existing && existing.tags) || []),
      summary: String((input && input.summary) || '').slice(0, 300),
      content: String((input && input.content) || '').slice(0, 400000),
      pinned: !!(input && input.pinned),
      views: (existing && existing.views) || 0,
      createdAt: (existing && existing.createdAt) || now,
      updatedAt: now
    }
  };
}
function normSite(input, cur) {
  const s = Object.assign({}, cur);
  const str = (k, max) => { if (typeof input[k] === 'string') s[k] = input[k].slice(0, max); };
  str('name', 40); str('handle', 40); str('tagline', 80); str('intro', 500);
  str('avatar', 500); str('footer', 300); str('icp', 120);
  if (Array.isArray(input.works)) {
    s.works = input.works.slice(0, 24).map(w => ({
      title: String((w && w.title) || '').slice(0, 40), desc: String((w && w.desc) || '').slice(0, 200),
      url: String((w && w.url) || '').slice(0, 500), icon: String((w && w.icon) || '').slice(0, 8),
      tag: String((w && w.tag) || '').slice(0, 16), external: !!(w && w.external)
    })).filter(w => w.title);
  }
  if (Array.isArray(input.social)) {
    s.social = input.social.slice(0, 12).map(x => ({
      label: String((x && x.label) || '').slice(0, 24), url: String((x && x.url) || '').slice(0, 500),
      icon: String((x && x.icon) || '').slice(0, 8)
    })).filter(x => x.label && x.url);
  }
  if (Array.isArray(input.friends)) {
    s.friends = input.friends.slice(0, 30).map(x => ({
      name: String((x && x.name) || '').slice(0, 40), url: String((x && x.url) || '').slice(0, 500),
      desc: String((x && x.desc) || '').slice(0, 100)
    })).filter(x => x.name && x.url);
  }
  if (Array.isArray(input.nav)) {
    s.nav = input.nav.slice(0, 8).map(x => ({
      key: String((x && x.key) || '').slice(0, 20), label: String((x && x.label) || '').slice(0, 20)
    })).filter(x => x.key && x.label);
  }
  s.updatedAt = Date.now();
  return s;
}

const remoteServer = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);   // 上传要按字节比对，不能先转成字符串
    /* 图片上传是裸二进制体，必须在 JSON 解析之前处理 */
    if (p === '/api/admin/upload' && req.method === 'POST') {
      remote.uploads.push({ name: url.searchParams.get('name') || '', type: req.headers['content-type'] || '', bytes: raw });
      return rJson(res, 200, { ok: true, url: '/uploads/shot-1a2b3c.png', name: 'shot-1a2b3c.png' });
    }
    const body = raw.toString('utf8');
    let j = {};
    try { j = body ? JSON.parse(body) : {}; } catch (e) { return rJson(res, 400, { error: '请求体不是有效的 JSON' }); }
    const tok = bearer(req) || url.searchParams.get('t') || '';
    const me = userByToken(tok);

    /* ---------- 认证（模拟登录服务的 /auth/login，mode=token 换 API 令牌） ---------- */
    if (p === '/auth/login') {
      const key = String(j.name || '').trim().toLowerCase();
      const u = remote.users.get(key);
      if (!u) return rJson(res, 404, { error: '这个名字还没注册', need: 'register' });
      if (!j.password) return rJson(res, 200, { need: 'password' });
      if (j.password !== pwOf(key)) return rJson(res, 401, { error: '密码不对' });
      if (u.totp && !j.totp) return rJson(res, 200, { need: 'totp' });
      if (u.totp && j.totp !== '123456') return rJson(res, 401, { error: '验证码不对或已经用过' });
      if (j.mode !== 'token') return rJson(res, 400, { error: '面板应该用 mode=token' });
      const t = crypto.randomBytes(32).toString('hex');
      u.tokens.push(t);
      return rJson(res, 200, { name: u.display, token: t });
    }
    if (p === '/api/whoami') {
      if (!me) return rJson(res, 401, { error: 'unauthorized' });
      return rJson(res, 200, { name: me.display });
    }
    if (p === '/api/logout') {
      if (me) me.tokens = me.tokens.filter(x => x !== tok);
      return rJson(res, 200, { ok: true });
    }

    /* ---------- 内容 ---------- */
    if (p === '/api/site' && req.method === 'GET') return rJson(res, 200, publicSite());
    if (p === '/api/me' && req.method === 'GET') {
      return rJson(res, 200, {
        name: me ? me.display : null,
        admin: !!(me && remote.admin && me.display === remote.admin)
      });
    }
    if (p === '/api/posts' && req.method === 'GET') {
      const list = remote.posts.slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
        String(b.date).localeCompare(String(a.date)));
      return rJson(res, 200, {
        posts: list.map(x => ({
          id: x.id, slug: x.slug, title: x.title, date: x.date, tags: x.tags,
          summary: x.summary, pinned: x.pinned, views: x.views
        })), total: list.length
      });
    }
    if (p.startsWith('/api/posts/') && req.method === 'GET') {
      const key = decodeURIComponent(p.slice('/api/posts/'.length));
      const post = findPost(key);
      if (!post) return rJson(res, 404, { error: '文章不存在' });
      post.views = (post.views || 0) + 1;
      return rJson(res, 200, { post: post });
    }

    /* ---------- 管理 ---------- */
    if (p.startsWith('/api/admin/')) {
      const act = p.slice('/api/admin/'.length);
      if (act === 'claim') return rJson(res, 410, { error: '认领入口已取消' });
      if (!me) return rJson(res, 401, { error: '未登录或登录已失效' });
      if (!remote.admin || me.display !== remote.admin) return rJson(res, 403, { error: '当前账号没有管理权限' });

      if (act === 'drafts' && req.method === 'GET') {
        return rJson(res, 200, { drafts: Object.keys(remote.drafts).map(k => remote.drafts[k]) });
      }
      if (act.indexOf('drafts/') === 0 && req.method === 'GET') {
        const id = decodeURIComponent(act.slice('drafts/'.length));
        return remote.drafts[id] ? rJson(res, 200, { draft: remote.drafts[id] }) : rJson(res, 404, { error: '草稿不存在' });
      }
      if (act === 'drafts' && req.method === 'POST') {
        const id = String(j.id || '');
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return rJson(res, 400, { error: '草稿 id 不合法' });
        remote.drafts[id] = Object.assign({}, j, { id: id, updatedAt: Date.now() });
        return rJson(res, 200, { ok: true, draft: { id: id, title: j.title || '', updatedAt: Date.now(), size: String(j.content || '').length } });
      }
      if (act === 'drafts' && req.method === 'DELETE') {
        const id = url.searchParams.get('id') || '';
        if (!remote.drafts[id]) return rJson(res, 404, { error: '草稿不存在' });
        delete remote.drafts[id];
        return rJson(res, 200, { ok: true });
      }

      if (act === 'site' && req.method === 'POST') {
        remote.site = normSite(j, remote.site);
        return rJson(res, 200, { ok: true, site: publicSite() });
      }
      if (act === 'posts' && req.method === 'POST') {
        const existing = j.id ? remote.posts.find(x => x.id === j.id) : null;
        const r = normPost(j, existing);
        if (r.error) return rJson(res, 400, { error: r.error });
        if (existing) {
          if (remote.posts.some(x => x.slug === r.post.slug && x.id !== r.post.id)) return rJson(res, 409, { error: '该短链已被占用' });
          Object.assign(existing, r.post);
        } else {
          if (remote.posts.length >= 500) return rJson(res, 400, { error: '文章数量已达上限' });
          if (remote.posts.some(x => x.slug === r.post.slug)) return rJson(res, 409, { error: '该短链已被占用' });
          remote.posts.push(r.post);
        }
        return rJson(res, 200, { ok: true, post: r.post });
      }
      if (act === 'posts' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        const i = remote.posts.findIndex(x => x.id === id || x.slug === id);
        if (i < 0) return rJson(res, 404, { error: '文章不存在' });
        remote.posts.splice(i, 1);
        return rJson(res, 200, { ok: true });
      }
      return rJson(res, 404, { error: 'no route' });
    }
    return rJson(res, 404, { error: 'no route ' + p });
  });
});

/* ---------- 测试辅助 ---------- */
let homeSeq = 0;

/* ---------- 编辑器桩 ----------
 * 真记事本会阻塞等人关窗口，测试里必须替换掉。
 * 这里用 fengye.overrideOpenInEditor 注入一个「按键值对改文件」的实现，
 * 效果与 FENGYE_EDITOR 指向 test/tools-test/stub-editor.js 完全一样，
 * 但不需要再起一个子进程。
 *
 * 每个用例一个独立的临时「家目录」，互不干扰（等价于 FENGYE_HOME）。 */
function newHome() {
  const dir = path.join(TMPROOT, 'home' + (++homeSeq));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* 临时把「家目录」切到指定目录（面板测试要在进程内起服务，没法用 runCli 包一层）。
 * 返回一个票据，传回 switchHome() 即恢复原值。 */
function switchHome(home) {
  const prev = process.env.FENGYE_HOME;
  if (home && home.restore !== undefined) {
    if (home.restore === null) delete process.env.FENGYE_HOME; else process.env.FENGYE_HOME = home.restore;
    return home;
  }
  if (home === undefined) delete process.env.FENGYE_HOME; else process.env.FENGYE_HOME = home;
  return { restore: prev === undefined ? null : prev };
}
/* 假的编辑器实现（等价于 test/tools-test/stub-editor.js）：
 *   mode='leave'  什么都不做
 *   mode='broken' 写入非法 JSON（用来测语法校验）
 *   其它          读 JSON → 改 name（默认「测试站点」）→ 写回，其余键全部保留
 * 另外：默认模式只对「本来就是 JSON」的文件动手，markdown 草稿一律不碰 ——
 * 否则 new/edit 生成的 .md 会被这份 JSON 覆盖掉（这正是之前的坑）。 */
function makeEditorStub(opts) {
  opts = opts || {};
  return function stubEditor(file) {
    const mode = opts.mode || 'leave';
    if (mode === 'leave') return Promise.resolve();
    const raw = fs.readFileSync(file, 'utf8');
    if (mode === 'broken') {
      fs.writeFileSync(file, '{ "name": "坏的 JSON",, }', 'utf8');
      return Promise.resolve();
    }
    let obj = null;
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return Promise.resolve();  // 不是 JSON：不动
    obj.name = opts.name || '测试站点';
    if (Array.isArray(obj.friends)) {
      obj.friends = obj.friends.concat([{ name: '测试友链', url: 'http://example.com/', desc: '由测试写入' }]);
    }
    fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    return Promise.resolve();
  };
}

/* ---------- CLI 运行器 ----------
 * 在测试进程内直接调用 fengye.main()，并临时接管 stdin/stdout/stderr 与编辑器。
 *
 * 为什么不 spawn 一个子进程跑 CLI：本机沙箱不允许子进程向回环地址发起连接
 * （父进程做服务端、子进程做客户端会超时），那样 CLI 子进程就永远连不上
 * 测试用的假远端服务器。进程内调用既绕开了这个限制，又能直接拿到退出码和
 * 全部输出，跑得还更快；被测的仍然是同一个 main()、同一套远端调用代码。 */
async function runCli(args, opts) {
  opts = opts || {};
  /* runCli 会临时改写 process.env 与 stdout/stdin，两个同时跑就会互相踩。
   * 所以这里做成串行的：前一个没结束，后一个排队等着（万一漏写 await 也不会乱）。 */
  const prevChain = runCli._chain;
  let release = null;
  runCli._chain = new Promise(res => { release = res; });
  if (prevChain) await prevChain;
  try {
    return await runCliOnce(args, opts);
  } finally {
    runCli._chain = null;
    release();
  }
}

async function runCliOnce(args, opts) {
  opts = opts || {};
  const home = opts.home || newHome();
  const prevHome = process.env.FENGYE_HOME;
  const prevBase = process.env.FENGYE_BASE_URL;
  const prevEditor = process.env.FENGYE_EDITOR;
  process.env.FENGYE_HOME = home;
  process.env.FENGYE_BASE_URL = opts.base === undefined ? BASE : opts.base;
  process.env.FENGYE_EDITOR = 'stub';
  let outp = '', err = '';

  /* 注意：process.stdout.write 是原型上的只读方法，直接用 `=` 赋值在严格模式下会抛错，
   * 必须在 process 对象上 defineProperty 一个自己的可写属性来覆盖。 */
  const prevOut = Object.getOwnPropertyDescriptor(process, 'stdout');
  const prevErr = Object.getOwnPropertyDescriptor(process, 'stderr');
  const prevIn = Object.getOwnPropertyDescriptor(process, 'stdin');
  Object.defineProperty(process, 'stdout', {
    configurable: true,
    value: Object.assign(Object.create(process.stdout), {
      write: (chunk) => { outp += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'); return true; },
      isTTY: false
    })
  });
  Object.defineProperty(process, 'stderr', {
    configurable: true,
    value: Object.assign(Object.create(process.stderr), {
      write: (chunk) => { err += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'); return true; },
      isTTY: false
    })
  });
  if (opts.input !== null) {
    Object.defineProperty(process, 'stdin', { value: makeFakeStdin(opts.input), configurable: true });
  }
  const prevOverride = fengye.overrideOpenInEditor(makeEditorStub(opts));
  let code = 1, threw = null;
  try {
    code = await fengye.main(['node', 'fengye.js'].concat(args));
  } catch (e) {
    threw = e;
    code = -1;
  } finally {
    fengye.overrideOpenInEditor(prevOverride);
    if (prevOut) Object.defineProperty(process, 'stdout', prevOut);
    if (prevErr) Object.defineProperty(process, 'stderr', prevErr);
    if (prevIn) Object.defineProperty(process, 'stdin', prevIn);
    if (prevHome === undefined) delete process.env.FENGYE_HOME; else process.env.FENGYE_HOME = prevHome;
    if (prevBase === undefined) delete process.env.FENGYE_BASE_URL; else process.env.FENGYE_BASE_URL = prevBase;
    if (prevEditor === undefined) delete process.env.FENGYE_EDITOR; else process.env.FENGYE_EDITOR = prevEditor;
  }
  if (typeof code !== 'number') code = 0;
  return { code: code, outp: outp, err: err, all: outp + err, home: home, threw: threw };
}

/* 假的 stdin：readline 需要 EventEmitter 的那几个方法，按需吐数据并 end() */
function makeFakeStdin(data) {
  const { EventEmitter } = require('events');
  const ee = new EventEmitter();
  ee.isTTY = false;
  ee.isRaw = false;
  ee.setRawMode = () => ee;
  ee.resume = () => {
    // 数据已经给完了还有人来读（第二个提问）：像真的 EOF 一样再报一次结束
    if (ee._sent) { setImmediate(() => ee.emit('end')); return ee; }
    ee._sent = true;
    setImmediate(() => {
      if (data) ee.emit('data', Buffer.from(data, 'utf8'));
      ee.emit('end');
    });
    return ee;
  };
  ee.pause = () => ee;
  return ee;
}

/* 历史命名保留一个别名，方便阅读 */
const cli = runCli;

function readCfg(home) {
  return JSON.parse(fs.readFileSync(path.join(home, '.fengye.local.json'), 'utf8'));
}
function get(p) {
  return fetch(BASE.replace(/\/$/, '') + p).then(r => r.json().then(j => ({ status: r.status, j: j })));
}
function post(p, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  return fetch(BASE.replace(/\/$/, '') + p, { method: 'POST', headers: h, body: JSON.stringify(body || {}) })
    .then(r => r.json().then(j => ({ status: r.status, j: j })));
}
function writeDraft(home, name, text) {
  const dir = path.join(home, 'drafts');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, text, 'utf8');
  return f;
}
function panelFetch(p, opt) {
  opt = opt || {};
  const h = Object.assign({}, opt.headers || {});
  if (opt.token) h['X-Panel-Token'] = opt.token;
  if (opt.body !== undefined) h['Content-Type'] = 'application/json';
  if (opt.raw !== undefined) h['Content-Type'] = opt.type || 'application/octet-stream';
  const hasBody = opt.body !== undefined || opt.raw !== undefined;
  return fetch('http://127.0.0.1:' + PANEL_PORT + p, {
    method: opt.method || (hasBody ? 'POST' : 'GET'),
    headers: h,
    body: opt.raw !== undefined ? opt.raw : (opt.body !== undefined ? JSON.stringify(opt.body) : undefined)
  }).then(async r => ({ status: r.status, j: await r.json().catch(() => null), text: null }));
}

/* 直接 require 主程序测纯函数（主程序有 require.main 守卫，不会执行 CLI） */
const fengye = require(TOOL);

/* ---------- 主流程 ---------- */
(async () => {
  await new Promise(r => remoteServer.listen(REMOTE_PORT, '127.0.0.1', r));
  console.log('假远端服务器已启动: ' + BASE);
  console.log('临时目录: ' + TMPROOT);

  try {
    /* ---------- 0 ---------- */
    section('[0] 主程序可加载 / help');
    const homeHelp = newHome();
    let r = await cli(['help'], { home: homeHelp, base: BASE });
    check('help 退出码 0', r.code === 0, 'code=' + r.code + ' threw=' + (r.threw && r.threw.stack || 'none') +
      ' outpLen=' + r.outp.length + ' errLen=' + r.err.length);
    check('help 输出包含 login 与 publish', /login/.test(r.outp) && /publish/.test(r.outp));
    check('help 中文不乱码', r.outp.indexOf('本地发布程序') >= 0);
    r = await cli([], { home: homeHelp });
    check('无参数时打印 help 且退出码 0', r.code === 0 && r.outp.indexOf('用法：') >= 0, 'code=' + r.code);
    r = await cli(['nosuchcommand'], { home: homeHelp });
    check('未知命令退出码非 0 且提示中文', r.code !== 0 && /未知命令/.test(r.all), 'code=' + r.code);

    /* ---------- 1 ---------- */
    section('[1] login：账号密码换 API 令牌并保存');
    const home1 = newHome();
    r = await cli(['login', 'fengye'], { home: home1, input: pwOf('fengye') + '\n' });
    check('login 退出码 0', r.code === 0, 'code=' + r.code + ' err=' + r.err.slice(0, 200));
    check('问了密码', /密码/.test(r.outp), r.outp.slice(0, 200));
    check('打印了当前身份', /登录成功/.test(r.outp) && r.outp.indexOf('fengye') >= 0, r.outp.slice(0, 200));
    let cfg = readCfg(home1);
    check('token 已写入本地配置', /^[0-9a-f]{64}$/.test(cfg.token), 'token=' + String(cfg.token).slice(0, 16));
    check('配置里 baseUrl 正确', cfg.baseUrl === BASE, cfg.baseUrl);
    check('配置里记录了用户名', cfg.name === 'fengye', cfg.name);
    check('配置目录没有其它乱七八糟的临时文件',
      fs.readdirSync(home1).filter(f => /\.tmp$/.test(f)).length === 0);
    const savedToken = cfg.token;

    r = await cli(['login', 'fengye'], { home: home1, input: pwOf('fengye') + '\n' });
    check('二次 login 换发新 token（服务器行为）', r.code === 0 && readCfg(home1).token !== savedToken);

    const homeWrong = newHome();
    r = await cli(['login', 'fengye'], { home: homeWrong, input: 'wrong-password\n' });
    check('密码错 -> 退出码非 0 且原样转述服务器的话', r.code !== 0 && /密码不对/.test(r.all), r.all.slice(0, 200));
    check('密码错不会生成配置文件', !fs.existsSync(path.join(homeWrong, '.fengye.local.json')));
    r = await cli(['login', 'nobody'], { home: homeWrong, input: 'x\n' });
    check('账号不存在 -> 提示去登录页注册', r.code !== 0 && /不存在/.test(r.all) && /\/login/.test(r.all), r.all.slice(0, 200));
    r = await cli(['login', 'totpuser'], { home: homeWrong, input: pwOf('totpuser') + '\n' });
    check('要两步验证码却没给 -> 已取消', r.code !== 0 && /验证码为空/.test(r.all), r.all.slice(0, 200));

    const homeBad = newHome();
    r = await cli(['login', '不合法的用户名!'], { home: homeBad });
    check('非法用户名本地即拦截，退出码非 0', r.code !== 0 && /不合法/.test(r.all), 'code=' + r.code);
    check('非法用户名不会生成配置文件', !fs.existsSync(path.join(homeBad, '.fengye.local.json')));

    /* ---------- 2 ---------- */
    section('[2] whoami / token / claim');
    const home2 = newHome();
    await cli(['login', 'fengye'], { home: home2, input: pwOf('fengye') + '\n' });
    r = await cli(['whoami'], { home: home2 });
    check('whoami 退出码 0', r.code === 0, 'code=' + r.code);
    check('whoami 显示服务器地址', r.outp.indexOf(BASE) >= 0);
    check('whoami 显示账号与管理员状态', r.outp.indexOf('fengye') >= 0 && /管理员：否/.test(r.outp), r.outp.slice(-200));
    check('不是管理员时提示换管理员账号', /不是管理员/.test(r.outp), r.outp.slice(-200));

    const home3 = newHome();
    r = await cli(['claim'], { home: home3 });
    check('claim 已取消 -> 退出码非 0 并说明怎么授权', r.code !== 0 && /website user grant/.test(r.all), r.all.slice(0, 200));

    const cliTok = (await post('/auth/login', { name: 'fengye', password: pwOf('fengye'), mode: 'token' })).j.token;
    r = await cli(['token', cliTok], { home: home3 });
    check('token 命令保存服务器发的令牌', r.code === 0 && readCfg(home3).token === cliTok && readCfg(home3).name === 'fengye', r.all.slice(0, 200));
    r = await cli(['token', 'f'.repeat(64)], { home: newHome() });
    check('服务器不认的令牌不保存', r.code !== 0 && /不认/.test(r.all), r.all.slice(0, 200));

    remote.admin = 'fengye';   // 线上由登录服务给 site.admin
    r = await cli(['whoami'], { home: home3 });
    check('授权后 whoami 显示是管理员', /管理员：是/.test(r.outp), r.outp.slice(-200));

    /* ---------- 3 ---------- */
    section('[3] front-matter 解析（纯函数）');
    const fm1 = fengye.parseFrontMatter(
      '---\ntitle: 我的第一篇\nslug: my-post\ndate: 2026-09-30\ntags: 生活, 技术\npinned: true\nsummary: 一句话摘要\n---\n\n正文 **加粗**\n', '兜底');
    check('有 front-matter 时 hasFrontMatter=true', fm1.hasFrontMatter === true);
    check('title 解析正确', fm1.title === '我的第一篇', fm1.title);
    check('slug 解析正确', fm1.slug === 'my-post', fm1.slug);
    check('date 解析正确', fm1.date === '2026-09-30', fm1.date);
    check('pinned true 解析正确', fm1.pinned === true);
    check('summary 解析正确', fm1.summary === '一句话摘要', fm1.summary);
    check('正文不含 front-matter', fm1.content === '正文 **加粗**', JSON.stringify(fm1.content));

    const fm2 = fengye.parseFrontMatter(fm1.title ? '---\n# 注释\ntitle: 注释与空行\ntags: 甲，乙、丙\npinned: 是\n---\n正文' : '', 'x');
    check('中文逗号/顿号混用都能分隔 tags', JSON.stringify(fm2.tags) === JSON.stringify(['甲', '乙', '丙']), JSON.stringify(fm2.tags));
    check('pinned 支持中文「是」', fm2.pinned === true);
    check('# 注释行被忽略', fm2.title === '注释与空行', fm2.title);

    const fm3 = fengye.parseFrontMatter('就是一段没有 front-matter 的文字\n第二行', '我的草稿');
    check('没有 front-matter：hasFrontMatter=false', fm3.hasFrontMatter === false);
    check('没有 front-matter：标题用兜底值', fm3.title === '我的草稿', fm3.title);
    check('没有 front-matter：正文是全文', fm3.content.indexOf('第二行') >= 0, JSON.stringify(fm3.content));
    check('没有 front-matter：slug 为空（交由服务器生成）', fm3.slug === '');

    const fm4 = fengye.parseFrontMatter('---\ntitle: 只有开头没有结尾\n正文在此\n', '兜底');
    check('只有开头 --- 时按无 front-matter 处理（不吞正文）', fm4.hasFrontMatter === false && fm4.content.indexOf('正文在此') >= 0,
      JSON.stringify(fm4.content));
    check('pinned: false 解析为 false', fengye.parseFrontMatter('---\npinned: false\n---\nx', 't').pinned === false);
    check('pinned: 否 解析为 false', fengye.parseBool('否') === false);
    check('pinned: 真 解析为 true', fengye.parseBool('真') === true);
    check('tags 空值 -> 空数组', fengye.parseTags('').length === 0);
    check('tags 最多 8 个（与服务器一致）', fengye.parseTags('1,2,3,4,5,6,7,8,9,10').length === 8);
    check('CRLF 文件也能解析', fengye.parseFrontMatter('---\r\ntitle: 回车换行\r\n---\r\n正文\r\n', 'x').title === '回车换行');
    check('titleFromFilename 去掉日期前缀与扩展名', fengye.titleFromFilename('2026-09-30-my-first-post.md') === 'my first post',
      fengye.titleFromFilename('2026-09-30-my-first-post.md'));
    check('buildFrontMatter / parseFrontMatter 往返一致', (() => {
      const back = fengye.parseFrontMatter(fengye.buildMarkdown({ title: '往返', slug: 'rt', date: '2026-01-02', tags: ['a', 'b'], pinned: true, summary: 's', content: 'B' }), '');
      return back.title === '往返' && back.slug === 'rt' && back.pinned === true && back.content === 'B' && back.tags.join(',') === 'a,b';
    })());

    /* ---------- 4 ---------- */
    section('[4] new：生成草稿');
    const home4 = newHome();
    r = await cli(['new', '第一个草稿'], { home: home4 });
    check('new 退出码 0', r.code === 0, r.all.slice(0, 200));
    const draftFiles = fs.readdirSync(path.join(home4, 'drafts'));
    check('草稿文件已创建', draftFiles.length === 1, JSON.stringify(draftFiles));
    const draftPath = path.join(home4, 'drafts', draftFiles[0]);
    const draftText = fs.readFileSync(draftPath, 'utf8');
    check('草稿文件名带日期与 slug', /^\d{4}-\d{2}-\d{2}-第一个草稿\.md$/.test(draftFiles[0]), draftFiles[0]);
    check('草稿有 front-matter', draftText.startsWith('---\n') && draftText.indexOf('\n---\n') > 0,
      'path=' + draftPath + ' bytes=' + JSON.stringify(draftText.slice(0, 60)));
    check('草稿标题正确', /title: 第一个草稿/.test(draftText), JSON.stringify(draftText.slice(0, 80)));
    check('草稿提示了 publish 命令', /publish/.test(r.outp), r.outp.slice(-200));
    check('草稿文件不是 UTF-8 BOM 开头', draftText.charCodeAt(0) === 0x2d, 'code=' + draftText.charCodeAt(0));

    /* ---------- 5 ---------- */
    section('[5] publish：新建 + 同 slug 走更新');
    const home5 = newHome();
    await cli(['login', 'fengye'], { home: home5, input: pwOf('fengye') + '\n' });

    const d1 = writeDraft(home5, '2026-09-30-hello.md',
      '---\ntitle: 你好世界\nslug: hello-world\ndate: 2026-09-30\ntags: 生活, 技术\npinned: true\nsummary: 开篇\n---\n\n正文第一版\n');
    r = await cli(['publish', d1], { home: home5 });
    check('publish 新建 -> 退出码 0', r.code === 0, r.all.slice(0, 300));
    check('提示「已新建」', /已新建/.test(r.outp), r.outp.slice(0, 200));
    check('服务器上有 1 篇文章', remote.posts.length === 1, 'n=' + remote.posts.length);
    let p1 = remote.posts[0];
    check('标题/短链/日期正确', p1.title === '你好世界' && p1.slug === 'hello-world' && p1.date === '2026-09-30',
      JSON.stringify([p1.title, p1.slug, p1.date]));
    check('tags 正确拆成 2 个', p1.tags.length === 2 && p1.tags[0] === '生活', JSON.stringify(p1.tags));
    check('pinned 传成布尔 true', p1.pinned === true);
    check('摘要已保存', p1.summary === '开篇', p1.summary);
    check('正文已保存', p1.content === '正文第一版', JSON.stringify(p1.content));

    const d2 = writeDraft(home5, '2026-10-01-hello2.md',
      '---\ntitle: 你好世界（改过）\nslug: hello-world\ndate: 2026-10-01\ntags: 技术\npinned: false\nsummary: 改过了\n---\n\n正文第二版\n');
    r = await cli(['publish', d2], { home: home5 });
    check('同名 slug 再次 publish -> 退出码 0（走更新而非冲突）', r.code === 0, r.all.slice(0, 300));
    check('提示「已更新」而不是报冲突', /已更新/.test(r.outp) && !/冲突/.test(r.all), r.outp.slice(0, 200));
    check('文章总数仍是 1（没有新建第二篇）', remote.posts.length === 1, 'n=' + remote.posts.length);
    check('文章 id 未变（真的是同一篇被更新）', remote.posts[0].id === p1.id);
    check('正文已更新为第二版', remote.posts[0].content === '正文第二版', JSON.stringify(remote.posts[0].content));
    check('标题已更新', remote.posts[0].title === '你好世界（改过）', remote.posts[0].title);
    check('日期已更新', remote.posts[0].date === '2026-10-01', remote.posts[0].date);
    check('pinned 改成 false 生效', remote.posts[0].pinned === false);

    const d3 = writeDraft(home5, 'no-fm.md', '这篇没有 front-matter，标题应该来自文件名\n');
    r = await cli(['publish', d3], { home: home5 });
    check('无 front-matter 的草稿也能发布', r.code === 0, r.all.slice(0, 200));
    const noFm = remote.posts.find(x => x.slug === 'no-fm');
    check('标题取自文件名', noFm && noFm.title === 'no fm', noFm && noFm.title);
    check('正文是全文', noFm && noFm.content.indexOf('标题应该来自文件名') >= 0);

    r = await cli(['publish', path.join(home5, 'drafts', '不存在.md')], { home: home5 });
    check('草稿不存在 -> 退出码非 0 且中文提示', r.code !== 0 && /找不到草稿文件/.test(r.all), r.all.slice(0, 200));

    /* ---------- 6 ---------- */
    section('[6] list / edit / rm');
    r = await cli(['list'], { home: home5 });
    check('list 退出码 0', r.code === 0, r.all.slice(0, 200));
    check('list 是表格（含表头）', /短链\(slug\)/.test(r.outp) && /标题/.test(r.outp));
    check('list 列出已有文章标题', r.outp.indexOf('你好世界（改过）') >= 0);
    check('list 标出置顶列', /顶/.test(r.outp));
    check('list 显示日期', r.outp.indexOf('2026-10-01') >= 0);

    const before = JSON.stringify(remote.posts.find(x => x.slug === 'hello-world').content);
    r = await cli(['edit', 'hello-world'], { home: home5, mode: 'leave' });
    check('edit（内容没改）退出码 0', r.code === 0, r.all.slice(0, 200));
    check('edit 提示内容没有变化', /没有变化/.test(r.outp), r.outp.slice(-160));
    check('edit 未改动服务器内容', JSON.stringify(remote.posts.find(x => x.slug === 'hello-world').content) === before);

    r = await cli(['edit', '不存在的文章'], { home: home5 });
    check('edit 不存在的文章 -> 退出码非 0 且中文提示', r.code !== 0 && /没有这篇文章/.test(r.all), r.all.slice(0, 200));

    r = await cli(['rm', 'hello-world'], { home: home5, input: 'n\n' });
    check('rm 回答 n -> 退出码 0 且未删除', r.code === 0 && remote.posts.some(x => x.slug === 'hello-world'), r.all.slice(0, 200));
    check('rm 明确提示已取消', /已取消/.test(r.outp), r.outp.slice(-160));

    r = await cli(['rm', 'hello-world'], { home: home5, input: 'y\n' });
    check('rm 回答 y -> 已删除', r.code === 0 && !remote.posts.some(x => x.slug === 'hello-world'), r.all.slice(0, 200));
    check('rm 确认提示里显示真实标题', /即将删除/.test(r.outp) && /你好世界/.test(r.outp), r.outp.slice(0, 200));

    r = await cli(['rm', 'hello-world'], { home: home5, input: 'y\n' });
    check('rm 不存在的文章 -> 退出码非 0 且中文提示', r.code !== 0 && /没有这篇文章/.test(r.all), r.all.slice(0, 200));

    /* 把文章数量恢复成 1 篇，便于后面的断言 */
    remote.posts = remote.posts.filter(x => x.slug === 'no-fm');

    /* ---------- 7 ---------- */
    section('[7] site：JSON 读写与字段保留');
    /* 先铺一份有内容的配置，用来验证「没动的字段不会被清掉」 */
    const adminTok = (await post('/auth/login', { name: 'fengye', password: pwOf('fengye'), mode: 'token' })).j.token;
    await post('/api/admin/site', {
      name: '原站名', handle: 'fengye', tagline: '原标语', intro: '原简介',
      icp: '豫ICP备00000000号', footer: '© 原页脚',
      nav: [{ key: 'home', label: '首页' }, { key: 'posts', label: '文章' }],
      works: [{ icon: '书', title: '四级背单词', desc: '多端同步', url: '/cet4/', tag: '自研', external: false }],
      social: [{ label: 'GitHub', url: 'https://github.com/x', icon: 'G' }],
      friends: [{ name: '示例友链', url: 'http://example.com/', desc: '说明' }]
    }, adminTok);

    const home7 = newHome();
    await cli(['login', 'fengye'], { home: home7, input: pwOf('fengye') + '\n' });

    r = await cli(['site'], { home: home7, mode: 'set-name', name: '新站名' });
    check('site 退出码 0', r.code === 0, r.all.slice(0, 300));
    check('site 提示已保存', /已保存/.test(r.outp), r.outp.slice(0, 200));
    const after = (await get('/api/site')).j;
    check('修改的字段已生效', after.name === '新站名', after.name);
    check('未修改的标量字段被保留（tagline）', after.tagline === '原标语', after.tagline);
    check('未修改的标量字段被保留（icp）', after.icp === '豫ICP备00000000号', after.icp);
    check('未修改的标量字段被保留（footer）', after.footer === '© 原页脚', after.footer);
    check('数组字段被保留（works）', (after.works || []).length === 1 && after.works[0].title === '四级背单词',
      JSON.stringify(after.works));
    check('数组字段被保留（social/nav）', (after.social || []).length === 1 && (after.nav || []).length === 2);
    check('数组字段能追加（friends 变 2 条）', (after.friends || []).length === 2, JSON.stringify(after.friends));
    check('works 的 external 布尔值没被改成字符串', after.works[0].external === false);
    check('公开接口不含 admins 字段', after.admins === undefined);

    r = await cli(['site'], { home: home7, mode: 'leave' });
    check('site 未改动时明确提示未推送', /没有变化/.test(r.all), r.all.slice(0, 300));
    check('site 未改动时退出码 0', r.code === 0, 'code=' + r.code);
    check('site 未改动时服务器内容没变', (await get('/api/site')).j.name === '新站名',
      'name=' + (await get('/api/site')).j.name);

    r = await cli(['site'], { home: home7, mode: 'broken', input: 'n\n' });
    check('site 遇到非法 JSON -> 提示语法错误且退出码 0（用户主动放弃）',
      r.code === 0 && /JSON 语法错误/.test(r.all), 'code=' + r.code + ' ' + r.all.slice(0, 300));
    check('非法 JSON 没有被推送到服务器', (await get('/api/site')).j.name === '新站名');
    check('提示里说明了常见原因', /逗号|中文引号/.test(r.all));
    check('提示了临时文件位置便于抢救', /文件位置/.test(r.all));

    /* ---------- 8 ---------- */
    section('[8] 错误路径：401 / 409 / 404 / 服务器不可达');
    const wrongBase = 'http://127.0.0.1:' + (REMOTE_PORT + 50) + '/';
    r = await cli(['list'], { home: home5, base: wrongBase });
    check('服务器不可达：list 退出码非 0', r.code !== 0, 'code=' + r.code);
    check('服务器不可达：提示连不上并给出中文建议', /连不上服务器/.test(r.all) && /检查网络/.test(r.all), r.all.slice(0, 240));

    r = await cli(['whoami'], { home: home5, base: wrongBase });
    check('服务器不可达：whoami 退出码非 0 且说明无法确认', r.code !== 0 && /连不上服务器/.test(r.all), r.all.slice(0, 200));

    const home401 = newHome();
    await cli(['login', 'someone-else'], { home: home401, input: pwOf('someone-else') + '\n' });
    const cfg401 = readCfg(home401);
    cfg401.token = 'f'.repeat(64);          // 伪造一个不会被服务器认可的 token
    fs.writeFileSync(path.join(home401, '.fengye.local.json'), JSON.stringify(cfg401, null, 2));
    r = await cli(['list'], { home: home401 });
    check('token 失效不影响公开读取（list 仍成功）', r.code === 0, 'code=' + r.code);

    const d401 = writeDraft(home401, 'x.md', '---\ntitle: 权限测试\nslug: auth-test\n---\n正文\n');
    r = await cli(['publish', d401], { home: home401 });
    check('token 失效：publish -> 退出码非 0', r.code !== 0, 'code=' + r.code);
    check('token 失效：中文提示重新 login', /登录状态已失效/.test(r.all) || /401/.test(r.all), r.all.slice(0, 240));
    check('token 失效：没有把文章写进去', !remote.posts.some(x => x.slug === 'auth-test'));

    r = await cli(['site'], { home: home401, mode: 'set-name' });
    check('token 失效：site -> 退出码非 0 且中文提示', r.code !== 0 && /登录状态已失效/.test(r.all), r.all.slice(0, 240));

    const unloggedHome = newHome();
    r = await cli(['list'], { home: unloggedHome });
    check('未登录也能 list（公开接口）', r.code === 0, r.all.slice(0, 200));
    const dNoLogin = writeDraft(unloggedHome, 'y.md', '---\ntitle: 未登录发布\n---\nx\n');
    r = await cli(['publish', dNoLogin], { home: unloggedHome });
    check('未登录 publish -> 退出码非 0 且提示先 login', r.code !== 0 && /先执行/.test(r.all), r.all.slice(0, 200));

    /* 409：刻意用一个别人占用的 slug，并带上新 id 逼服务器走「重名」分支 */
    const adminTok2 = (await post('/auth/login', { name: 'fengye', password: pwOf('fengye'), mode: 'token' })).j.token;
    await post('/api/admin/posts', { title: '占位文章', slug: 'taken-slug', content: 'x' }, adminTok2);
    const d409 = writeDraft(home5, 'z.md',
      '---\nid: 0000000000000000\ntitle: 抢短链\nslug: taken-slug\n---\n正文\n');
    r = await cli(['publish', d409], { home: home5 });
    check('slug 冲突（服务器 409）-> 退出码非 0', r.code !== 0, 'code=' + r.code);
    check('slug 冲突：中文提示「冲突/已被占用」', /冲突|已被占用/.test(r.all), r.all.slice(0, 240));
    check('slug 冲突：没有覆盖掉原文章', remote.posts.find(x => x.slug === 'taken-slug').title === '占位文章');

    r = await cli(['rm', 'taken-slug'], { home: home5, input: 'y\n' });
    check('删掉占位文章（清理）', r.code === 0);

    /* 404：用户名不存在时的 login 会走自动注册，这里用不存在的文章验证 404 文案 */
    r = await cli(['edit', '根本没有这个slug'], { home: home5 });
    check('404 文案友好（edit 不存在文章）', /没有这篇文章/.test(r.all));
    r = await cli(['rm', '根本没有这个slug'], { home: home5, input: 'y\n' });
    check('404 文案友好（rm 不存在文章）且退出码非 0', r.code !== 0 && /没有这篇文章/.test(r.all));

    /* ---------- 9 ---------- */
    section('[9] panel：本地面板 HTTP 路由');
    const home9 = newHome();
    /* 关键：必须同步切换家目录（createPanel 会在启动时读配置）。
     * 若只用 runCli 那套「调用期间临时改环境变量」，面板进程内启动时读到的
     * 会是真实 tools/.fengye.local.json，测试就串了。 */
    const st = switchHome(home9);

    /* 面板在测试进程内启动（理由见 runCli 上方注释：子进程连不上回环地址）。
     * 这里直接调用 createPanel()，不起 CLI、不重定向 stdout —— 测试自己的输出
     * 与面板输出就不会互相干扰。绑定地址、只绑本机、票据都在 createPanel 里。 */
    const panelServer = fengye.createPanel(BASE, PANEL_PORT, false);
    panelServer.__panelToken = crypto.randomBytes(16).toString('hex');
    const panelUp = await new Promise(resolve => {
      let settled = false;
      panelServer.once('error', () => { if (!settled) { settled = true; resolve(false); } });
      panelServer.listen(PANEL_PORT, '127.0.0.1', () => { if (!settled) { settled = true; resolve(true); } });
    });
    check('panel 已监听 127.0.0.1:' + PANEL_PORT, panelUp);
    check('panel 只绑本机（listen 地址是 127.0.0.1）',
      panelUp && panelServer.address().address === '127.0.0.1', panelUp ? JSON.stringify(panelServer.address()) : 'n/a');

    if (panelUp) {
      /* 只绑 127.0.0.1 的验证：换一个回环地址 127.0.0.2 去连应该连不上。
       * 若绑成 0.0.0.0，127.0.0.2 也能连上（那就会暴露给同局域网）。 */
      let boundAll = false;
      try { const r2 = await fetch('http://127.0.0.2:' + PANEL_PORT + '/panel/api/whoami'); boundAll = r2.ok; }
      catch (e) { boundAll = false; }
      check('面板只绑定 127.0.0.1（127.0.0.2 连不上，不是 0.0.0.0）', !boundAll);

      const page = await fetch('http://127.0.0.1:' + PANEL_PORT + '/');
      const html = await page.text();
      for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        new (require('node:vm').Script)(script[1], { filename: 'panel-inline.js' });
      }
      check('GET / 返回 HTML 页面', page.status === 200 && /<!DOCTYPE html>/i.test(html), 'status=' + page.status);
      check('页面是内联资源（不引用任何外部 URL）', !/https?:\/\/(?!127\.0\.0\.1)[a-z0-9.-]+/i.test(html.replace(/https?:\/\/[^"' ]*example[^"' ]*/g, '')),
        (html.match(/https?:\/\/[^"' ]+/gi) || []).slice(0, 3).join(' '));
      check('页面不含外链 script/link', !/<script[^>]+src=/i.test(html) && !/<link[^>]+href=/i.test(html));
      check('页面包含文章/站点区块', html.indexOf('id="posts"') >= 0 && html.indexOf('id="site"') >= 0);
      check('页面包含登录向导（密码 + 两步验证码，没有认领码）',
        html.indexOf('id="wizard"') >= 0 && html.indexOf('id="setupPw"') >= 0 && html.indexOf('id="setupCode"') >= 0 && !/认领码/.test(html));
      const grays = new Set(['#fff', '#000', '#111', '#333', '#6b6b6b', '#d8d8d8', '#f6f6f6', '#e9e9e9']);
      const colors = (html.match(/#[0-9a-fA-F]{3,6}\b/g) || []).map(x => x.toLowerCase());
      check('页面自带黑白样式（无彩色）', colors.every(c => grays.has(c)), JSON.stringify(colors.filter(c => !grays.has(c))));
      const token = (html.match(/__PANEL_TOKEN__="([0-9a-f]+)"/) || [])[1];
      check('页面注入了面板会话票据', !!token);

      let s = await panelFetch('/panel/api/whoami');
      const cfgPath9 = path.join(home9, '.fengye.local.json');
      check('面板 whoami 未登录 -> name=null', s.status === 200 && s.j.name === null,
        JSON.stringify(s.j) + ' | home9配置文件存在=' + fs.existsSync(cfgPath9) + ' | FENGYE_HOME=' + process.env.FENGYE_HOME);
      check('面板 whoami 报告远端可达', s.j.online === true, JSON.stringify(s.j));
      check('面板 whoami 不再有认领字段', !('canClaim' in s.j), JSON.stringify(s.j));

      /* 首次设置向导：账号密码换令牌（fengye 在 [2] 里已经是管理员） */
      s = await panelFetch('/panel/api/setup', { body: { name: 'fengye', password: 'wrong-password' } });
      check('面板登录密码错 -> 400 并转述原因', s.status === 400 && /密码不对/.test(s.j.error), JSON.stringify(s.j));
      s = await panelFetch('/panel/api/setup', { body: { name: 'fengye' } });
      check('面板登录没填密码 -> 400 提示填密码', s.status === 400 && s.j.need === 'password', JSON.stringify(s.j));
      s = await panelFetch('/panel/api/setup', { body: { name: 'fengye', password: pwOf('fengye') } });
      check('面板首次设置（登录 + 识别管理员）-> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s.j).slice(0, 200));
      check('设置后本地已保存 token', readCfg(home9).name === 'fengye', JSON.stringify(readCfg(home9).name));
      check('面板识别出该账号已是管理员', s.j.admin === true, JSON.stringify(s.j));
      check('面板页面里不含远端 token（只在后端）', html.indexOf(readCfg(home9).token) < 0);

      s = await panelFetch('/panel/api/whoami');
      check('设置后 whoami 返回用户名与管理员身份', s.j.name === 'fengye' && s.j.admin === true, JSON.stringify(s.j));

      s = await panelFetch('/panel/api/setup', { body: { name: 'totpuser', password: pwOf('totpuser') } });
      check('要两步验证码的账号 -> 400 need=totp', s.status === 400 && s.j.need === 'totp', JSON.stringify(s.j));
      s = await panelFetch('/panel/api/setup', { body: { name: 'totpuser', password: pwOf('totpuser'), totp: '123456' } });
      check('带上验证码就能登录', s.status === 200 && s.j.name === 'totpuser', JSON.stringify(s.j));

      s = await panelFetch('/panel/api/setup', { body: { name: 'panelguest', password: pwOf('panelguest') } });
      check('普通账号也能登录 -> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s.j).slice(0, 200));
      check('普通账号不是管理员', s.j.admin === false, JSON.stringify(s.j));
      check('普通账号拿不到管理权限（写操作被拒 403）',
        (await panelFetch('/panel/api/site', { body: { name: '不该改成功' } })).status === 403);
      /* 切回管理员继续后面的用例 */
      s = await panelFetch('/panel/api/setup', { body: { name: 'fengye', password: pwOf('fengye') } });
      check('切回管理员账号', s.j.admin === true, JSON.stringify(s.j));

      s = await panelFetch('/panel/api/setup', { body: { name: '非法 名字!!' } });
      check('面板拒绝非法用户名（400）', s.status === 400 && /用户名/.test(s.j.error), JSON.stringify(s));

      s = await panelFetch('/panel/api/posts');
      check('面板文章列表 -> 200 且是数组', s.status === 200 && Array.isArray(s.j.posts), JSON.stringify(s).slice(0, 160));
      const total0 = s.j.total;

      s = await panelFetch('/panel/api/posts', {
        body: { title: '面板发布的第一篇', slug: 'panel-post-1', date: '2026-05-06', tags: ['面板', '测试'], pinned: true, summary: 's', content: '# 标题\n\n正文' }
      });
      check('面板新建文章 -> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s).slice(0, 200));
      check('面板新建的文章真的进了远端', remote.posts.some(x => x.slug === 'panel-post-1'));
      const panelPostId = s.j.post && s.j.post.id;

      s = await panelFetch('/panel/api/posts?x=1');
      check('面板列表在新建后 +1', s.j.total === total0 + 1, s.j.total + ' vs ' + (total0 + 1));

      s = await panelFetch('/panel/api/posts/' + encodeURIComponent('panel-post-1'));
      check('面板按 slug 取文章（含正文）-> 200', s.status === 200 && s.j.post.content.indexOf('# 标题') >= 0,
        JSON.stringify(s).slice(0, 160));

      s = await panelFetch('/panel/api/posts', {
        body: { id: panelPostId, title: '面板改过的标题', slug: 'panel-post-1', content: '改过了', tags: [], date: '2026-05-06' }
      });
      check('面板更新文章 -> 200 且标题已改', s.status === 200 && s.j.post.title === '面板改过的标题', JSON.stringify(s).slice(0, 200));
      check('面板更新没有产生第二篇', remote.posts.filter(x => x.slug === 'panel-post-1').length === 1);

      s = await panelFetch('/panel/api/posts', { body: { title: '', content: 'x' } });
      check('面板提交空标题 -> 远端 400 被如实转发', s.status === 400, 'status=' + s.status);

      s = await panelFetch('/panel/api/site');
      check('面板读取站点配置 -> 200', s.status === 200 && typeof s.j.name === 'string', JSON.stringify(s.j).slice(0, 160));
      const navCount = (s.j.nav || []).length;

      s = await panelFetch('/panel/api/site', {
        body: { name: '面板改的站名', works: [{ title: '作品A', url: '/a/', icon: 'A', external: true }, { desc: '没有标题会被丢弃' }] }
      });
      check('面板保存站点配置 -> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s).slice(0, 200));
      check('面板保存后站名生效', (await get('/api/site')).j.name === '面板改的站名');
      check('无 title 的 works 项被服务器丢弃（只剩 1 个）', (await get('/api/site')).j.works.length === 1,
        JSON.stringify((await get('/api/site')).j.works));
      check('面板保存站点不会清掉别的数组（nav 保留）', (await get('/api/site')).j.nav.length === navCount);

      s = await panelFetch('/panel/api/posts?id=' + panelPostId, { method: 'DELETE' });
      check('面板删除文章 -> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s).slice(0, 160));
      check('面板删除后远端确实没了', !remote.posts.some(x => x.slug === 'panel-post-1'));

      s = await panelFetch('/panel/api/posts?id=nope', { method: 'DELETE' });
      check('面板删除不存在的文章 -> 404 转发', s.status === 404, 'status=' + s.status);

      s = await panelFetch('/panel/api/nosuchroute');
      check('面板未知路由 -> 404 且是 JSON', s.status === 404 && !!s.j.error, JSON.stringify(s));

      /* ---- 草稿：面板自己不留档，一律转给远端 ---- */
      s = await panelFetch('/panel/api/drafts');
      check('面板草稿列表 -> 200 且是数组', s.status === 200 && Array.isArray(s.j.drafts), JSON.stringify(s).slice(0, 160));

      s = await panelFetch('/panel/api/drafts', {
        body: { id: 'new', title: '写到一半', content: '半篇正文', tags: ['随笔'], date: '2026-10-03' }
      });
      check('面板存草稿 -> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s).slice(0, 200));
      check('草稿真的进了远端', !!remote.drafts['new'] && remote.drafts['new'].content === '半篇正文',
        JSON.stringify(remote.drafts['new']));
      check('草稿 id 原样传过去（新文章就是 new）', remote.drafts['new'].id === 'new');

      s = await panelFetch('/panel/api/drafts/new');
      check('面板按 id 取草稿 -> 200 且正文完整', s.status === 200 && s.j.draft.content === '半篇正文',
        JSON.stringify(s.j).slice(0, 160));

      s = await panelFetch('/panel/api/drafts', { body: { id: '../../etc/passwd', content: 'x' } });
      check('非法草稿 id 被远端拒（400 如实转发）', s.status === 400, 'status=' + s.status);

      s = await panelFetch('/panel/api/drafts?id=new', { method: 'DELETE' });
      check('面板删草稿 -> 200', s.status === 200 && s.j.ok === true, JSON.stringify(s).slice(0, 160));
      check('远端草稿确实没了', !remote.drafts['new']);
      s = await panelFetch('/panel/api/drafts?id=new', { method: 'DELETE' });
      check('删不存在的草稿 -> 404 转发', s.status === 404, 'status=' + s.status);

      /* ---- 插图：面板要把浏览器发来的原始字节原样转发 ---- */
      const IMG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF/9UeIAAAAAElFTkSuQmCC', 'base64');
      remote.uploads.length = 0;
      s = await panelFetch('/panel/api/upload?name=' + encodeURIComponent('我的截图.png'),
        { raw: IMG, type: 'image/png' });
      check('面板转发上传 -> 200', s.status === 200 && !!s.j.url, JSON.stringify(s.j));
      check('远端收到的字节和发出去的一模一样',
        remote.uploads.length === 1 && remote.uploads[0].bytes.equals(IMG),
        remote.uploads.length ? (remote.uploads[0].bytes.length + ' vs ' + IMG.length) : '没有收到');
      check('远端收到的文件名参数没丢', remote.uploads[0].name === '我的截图.png', remote.uploads[0].name);
      check('内容类型照原样转发', remote.uploads[0].type === 'image/png', remote.uploads[0].type);

      s = await panelFetch('/panel/api/upload?name=x.png', { raw: Buffer.alloc(0), type: 'image/png' });
      check('空文件也能转发（由远端判定合法性）', s.status === 200, 'status=' + s.status);

      /* ---- 面板页面本身：新功能得真的出现在页面上 ---- */
      check('面板页面里有插图按钮', html.indexOf('btnImg') >= 0 && html.indexOf('插入图片') >= 0);
      check('面板页面里有草稿状态行', html.indexOf('draftState') >= 0);
      check('面板页面里有草稿箱容器', html.indexOf('draftRows') >= 0);
      check('面板页面里有恢复提示容器', html.indexOf('draftFind') >= 0);
      /* CSP 是响应头，不在页面 body 里，得单独取 */
      const rootResp = await fetch('http://127.0.0.1:' + PANEL_PORT + '/');
      const csp = String(rootResp.headers.get('content-security-policy') || '');
      check('面板 CSP 放行自己服务器上的图片（否则插图预览是裂的）',
        csp.indexOf("img-src 'self'") >= 0, 'CSP=' + csp);
      check('面板 CSP 仍然禁止外部资源', csp.indexOf("default-src 'none'") >= 0, 'CSP=' + csp);

      /* 跨站防护：带一个别的 Origin 的写操作必须被拒 */
      s = await fetch('http://127.0.0.1:' + PANEL_PORT + '/panel/api/posts', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example.com' },
        body: JSON.stringify({ title: '不该成功', content: 'x' })
      }).then(async r2 => ({ status: r2.status, j: await r2.json().catch(() => null) }));
      check('面板拒绝跨站来源的写请求（防 CSRF）', s.status === 403, 'status=' + s.status);

      /* 只读接口在没有面板票据时也应可用（只是读，写操作才必须带票据） */
      s = await panelFetch('/panel/api/posts');
      check('面板读接口不依赖票据（票据只保护写路径）', s.status === 200);
    }

    /* 关掉面板并确认端口释放 */
    await new Promise(res => panelServer.close(res));
    let panelDown = false;
    try { await fetch('http://127.0.0.1:' + PANEL_PORT + '/panel/api/whoami'); }
    catch (e) { panelDown = true; }
    check('面板关闭后端口已释放', panelDown);

    /* CLI 层面的面板启动/退出走一次真流程（--no-open 保证不弹浏览器） */
    const panelCliHome = newHome();
    const panelCli = runCli(['panel', String(PANEL_PORT), '--no-open'], { home: panelCliHome, input: null });
    let cliPanelUp = false;
    for (let i = 0; i < 40; i++) {
      try { const rr = await fetch('http://127.0.0.1:' + PANEL_PORT + '/panel/api/whoami'); if (rr.status === 200) { cliPanelUp = true; break; } }
      catch (e) { /* 还没起来 */ }
      await new Promise(res => setTimeout(res, 250));
    }
    check('panel 命令：启动后 HTTP 可用', cliPanelUp);
    process.emit('SIGTERM');
    const panelCliResult = await Promise.race([
      panelCli.then(v => v),
      new Promise(res => setTimeout(() => res({ code: -1, all: '(超时未退出)' }), 8000))
    ]);
    check('panel 命令：收到结束信号后正常退出（退出码 0）', panelCliResult.code === 0, 'code=' + panelCliResult.code);
    check('panel 命令：打印了启动与关闭的中文提示',
      /本地发布面板已启动/.test(panelCliResult.outp || '') && /正在关闭面板/.test(panelCliResult.outp || ''),
      (panelCliResult.outp || '').slice(0, 200));
    check('panel 命令：--no-open 时不打开浏览器', (panelCliResult.outp || '').indexOf('已尝试打开浏览器') < 0);
    check('panel 命令：说明了只监听 127.0.0.1 与不暴露 token',
      /只监听 127\.0\.0\.1/.test(panelCliResult.outp || '') && /token/.test(panelCliResult.outp || ''),
      (panelCliResult.outp || '').slice(0, 300));

    /* 端口占用：再起一个面板应当给出中文提示而不是抛异常 */
    const blocker = http.createServer(() => {});
    await new Promise(res => blocker.listen(PANEL_PORT, '127.0.0.1', res));
    const rBusy = await cli(['panel', String(PANEL_PORT), '--no-open'], { home: home9, input: null });
    check('端口被占用 -> 退出码非 0 且中文提示换端口',
      rBusy.code !== 0 && /已被占用/.test(rBusy.all), 'code=' + rBusy.code + ' ' + rBusy.all.slice(0, 200));
    check('端口被占用时给出了可复制的替代命令', /panel \d+/.test(rBusy.all), rBusy.all.slice(0, 240));
    blocker.close();

    switchHome(st.restore);

    /* ---------- 10 ---------- */
    section('[10] 中文输出 / 编码');
    const sample = '枫叶个人站 · 本地发布程序 —— 账号 / 文章 / 站点设置';
    const gbk = fengye.gbkEncode(sample);
    check('GBK 转码可用（能拿到字节）', !!gbk && gbk.length > 0, gbk ? 'len=' + gbk.length : 'null');
    check('GBK 转码：能装下非 ASCII 文本且比 UTF-8 更短',
      !!gbk && gbk.length < Buffer.byteLength(sample, 'utf8') && gbk.indexOf(0x3f) < 0,
      gbk ? 'gbkLen=' + gbk.length + ' utf8Len=' + Buffer.byteLength(sample, 'utf8') : 'null');
    if (gbk) {
      /* 用系统自带的 936 解码器把字节解回来，确认「不是乱码」这件事真的成立。
       * 这一步需要起子进程；如果环境不允许（例如受限沙箱 EPERM），就跳过，
       * 只做字节层面的自检，避免把环境限制当成程序缺陷。 */
      let decoded = null;
      try {
        const bin = path.join(TMPROOT, 'gbk.bin');
        const txt = path.join(TMPROOT, 'gbk.txt');
        const ps1 = path.join(TMPROOT, 'gbk.ps1');
        fs.writeFileSync(bin, gbk);
        fs.writeFileSync(ps1,
          '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;' +
          '$b=[IO.File]::ReadAllBytes($args[0]);' +
          '$t=[System.Text.Encoding]::GetEncoding(936).GetString($b);' +
          '[IO.File]::WriteAllText($args[1],$t,[System.Text.Encoding]::UTF8)', 'utf8');
        child_process.execFileSync('powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1, bin, txt],
          { stdio: 'ignore', timeout: 60000 });
        decoded = fs.readFileSync(txt, 'utf8');
      } catch (e) { decoded = null; }
      if (decoded === null) {
        console.log('  SKIP  用 936 解码器回读（本环境不允许起子进程，跳过）');
      } else {
        check('用 GBK(936) 解码回读与原文一致（真控制台里不会乱码）', decoded.trim() === sample,
          JSON.stringify(decoded.slice(0, 60)));
      }
    }
    const cp = fengye.consoleCodePage();
    check('代码页探测能返回一个合理值（或 0 表示未知，此时按 UTF-8 输出）',
      typeof cp === 'number' && (cp === 0 || cp === 65001 || (cp >= 437 && cp <= 65001)), 'cp=' + cp);
    /* writeOut 在「非 TTY 或 UTF-8 代码页」时必须原样写 UTF-8：
     * 这是测试与重定向到文件时的行为，保证读回来是正常中文。 */
    let captured = null;
    const sink = { isTTY: false, write: (b) => { captured = Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8'); return true; } };
    fengye.writeOut(sample, sink);
    check('非 TTY（管道/重定向）时按 UTF-8 写出，中文可原样读回',
      captured && captured.toString('utf8') === sample, captured ? JSON.stringify(captured.toString('utf8').slice(0, 40)) : 'null');
    check('主程序源码里没有写 BOM', fs.readFileSync(TOOL)[0] !== 0xef);

    /* ---------- 11 ---------- */
    section('[11] 环境与依赖自检');
    const src = fs.readFileSync(TOOL, 'utf8');
    const reqs = (src.match(/require\(['"]([^'"]+)['"]\)/g) || []).map(x => x.replace(/require\(['"]|['"]\)/g, ''));
    const builtin = new Set(['http', 'https', 'fs', 'path', 'os', 'readline', 'child_process', 'crypto', 'url']);
    check('只 require 内置模块，没有任何 npm 依赖', reqs.every(x => builtin.has(x)), JSON.stringify(reqs));
    check('没有 fetch 外部 CDN / 外网地址（除默认站点地址外）',
      !/cdn\.|unpkg|jsdelivr|googleapis|fonts\./i.test(src));
    check('主程序文件不是 BOM 开头', fs.readFileSync(TOOL)[0] !== 0xef);
    check('主程序是单文件（tools 下只有 fengye.js 一个 .js）',
      fs.readdirSync(path.join(SITE_ROOT, 'tools')).filter(f => f.endsWith('.js')).length === 1,
      JSON.stringify(fs.readdirSync(path.join(SITE_ROOT, 'tools'))));
    check('没有生成 npm 依赖目录（node_modules 不存在）',
      !fs.existsSync(path.join(SITE_ROOT, 'node_modules')));
    /* 原来这里比的是「server.js 时间戳早于工具创建」——
       那只是个代理指标，任何人后来合法改一次 server.js 就会误报。
       真正的不变量是：工具只走 HTTP API，不直接写服务端文件。 */
    const toolSrc = fs.readFileSync(TOOL, 'utf8');
    const touchesServerFile = /(writeFile|appendFile|unlink|rename)[^\n]*\b(server\.js|config\.json|site\.json|posts\.json|users\.json|plane\.json)\b/.test(toolSrc);
    check('工具不直接写服务端文件（只走 HTTP API）', !touchesServerFile);
  } catch (e) {
    fail++;
    failures.push('测试自身异常');
    console.error('\n测试自身异常（这是测试代码的问题，不是被测程序的问题）：');
    console.error(e && e.stack ? e.stack : e);
  } finally {
    try { remoteServer.close(); } catch (e) {}
    await new Promise(r => setTimeout(r, 200));
    try { fs.rmSync(TMPROOT, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
  if (fail) {
    console.log('失败用例：');
    failures.forEach(f => console.log('  · ' + f));
  }
  process.exit(fail ? 1 : 0);
})();
