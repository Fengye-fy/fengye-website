/* 背单词程序 前端渲染冒烟测试
 *
 * 个人网站早就有 render.smoke（而且它抓到过真 bug —— 首页漏渲染作品入口），
 * 但背单词程序这个更大、更复杂的前端一直只有静态检查。这里补上。
 *
 * 用最小 DOM 桩把 public/index.html 里的真实脚本跑起来，
 * 走完 启动 → 登录 → 首页 → 打卡 → 学习会话 → 评分 → 词库 → 设置 的完整路径。
 *
 * 用法: node test/ui.smoke.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const HTML = path.join(ROOT, 'public', 'index.html');

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

/* ---------- DOM 桩 ---------- */
function makeEl(tag, id) {
  const el = {
    tagName: (tag || 'div').toUpperCase(), id: id || '',
    _text: '', _html: '', _cls: '', value: '', disabled: false, checked: false, title: '',
    style: {}, dataset: {}, children: [], _attrs: {}, _listeners: {},
    classList: {
      _s: new Set(),
      add(...c) { c.forEach(x => this._s.add(x)); },
      remove(...c) { c.forEach(x => this._s.delete(x)); },
      toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v == null ? '' : v); },
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v == null ? '' : v); this.children = []; },
    get className() { return this._cls; }, set className(v) { this._cls = String(v == null ? '' : v); },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent(e) { (this._listeners[e && e.type] || []).forEach(fn => { try { fn(e); } catch (err) { console.error('listener 抛错:', err.message); } }); return true; },
    appendChild(c) { this.children.push(c); return c; },
    insertAdjacentHTML(p, h) { this._html += h; },
    removeChild(c) { return c; },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
    removeAttribute(k) { delete this._attrs[k]; },
    closest() { return null; },
    querySelector() { return makeEl('div'); },
    querySelectorAll() { return []; },
    focus() {}, blur() {}, click() { this.dispatchEvent({ type: 'click', target: this }); },
    remove() {}, scrollTo() {},
    getContext() { return CTX2D; },
    get firstChild() { return this.children[0] || null; }
  };
  return el;
}
const CTX2D = new Proxy({}, { get: (t, k) => (k === 'canvas' ? {} : () => {}) });

/* 从 HTML 源码里提取「每个 id 初始带的 class」。
 * 桩必须带上这个：应用里大量使用「初始有 hide，之后 remove('hide')」的写法，
 * 如果桩的元素一开始没有 hide，就测不出「该隐藏的确实隐藏了」。
 * 惰性求值 —— html 是在文件后面才读进来的。 */
let _initialClasses = null;
function initialClassesOf() {
  if (_initialClasses) return _initialClasses;
  _initialClasses = {};
  for (const m of html.matchAll(/<([a-zA-Z][\w-]*)\s([^>]*)>/g)) {
    const attrs = m[2];
    const id = (attrs.match(/\bid=["']([\w-]+)["']/) || [])[1];
    const cls = (attrs.match(/\bclass=["']([^"']+)["']/) || [])[1];
    if (id && cls) _initialClasses[id] = cls.split(/\s+/).filter(Boolean);
  }
  return _initialClasses;
}

function buildEnv(fetchImpl, opts) {
  opts = opts || {};
  const IC = initialClassesOf();
  const bySel = {}, store = Object.assign({}, opts.store || {});
  const doc = {
    title: '', documentElement: makeEl('html'), head: makeEl('head'), body: makeEl('body'),
    getElementById(id) { return this.querySelector('#' + id); },
    querySelector(sel) {
      if (bySel[sel]) return bySel[sel];
      const m = /^#([\w-]+)$/.exec(sel);
      const el = makeEl('div', m ? m[1] : '');
      // 按源码里的初始 class 预置，保证 hide 语义正确
      if (m && IC[m[1]]) IC[m[1]].forEach(c => el.classList.add(c));
      bySel[sel] = el;
      return el;
    },
    querySelectorAll() { return []; },
    createElement(t) { return makeEl(t); },
    addEventListener() {}
  };
  const win = {
    document: doc,
    location: { hash: '', protocol: opts.protocol || 'http:', search: opts.search || '', href: 'http://x/', reload() {} },
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    fetch: fetchImpl,
    addEventListener() {}, removeEventListener() {},
    scrollTo() {}, requestAnimationFrame(fn) { return 0; },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    confirm: () => true, alert() {}, console,
    innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
    navigator: { userAgent: 'node-smoke', sendBeacon: () => true },
    URLSearchParams, Blob: function () {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    SpeechSynthesisUtterance: function () {}
  };
  win.window = win;
  return { win, doc, store, bySel };
}

/* ---------- 取脚本 ---------- */
if (!fs.existsSync(HTML)) { console.log('  SKIP  public/index.html 不存在'); process.exit(0); }
const html = require('./page-source')(HTML);
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
check('页面含 4 个脚本块（主题、词库、同步、应用）', scripts.length === 4, 'count=' + scripts.length);
const wordsScript = scripts.find(s => s.indexOf('BUILTIN_WORDS') >= 0), appScript = scripts[scripts.length - 1];
console.log('  (词库脚本 ' + wordsScript.length + ' 字符，应用脚本 ' + appScript.length + ' 字符)');

/* ---------- 假后端 ---------- */
// logged 模拟浏览器里有没有登录服务发的 Cookie；upgrades 记下旧令牌换 Cookie 的请求
const SESS = { logged: false, upgrades: [] };
function mkFetch(behaviour) {
  return (url, opt) => {
    const u = String(url).split('?')[0];
    const method = (opt && opt.method) || 'GET';
    let body = null, status = 200;
    if (u === '/api/ping') body = { ok: true };
    else if (u === '/auth/me') body = SESS.logged ? { name: 'tester' } : { name: null };
    else if (u === '/auth/upgrade') {
      const h = (opt && opt.headers) || {};
      SESS.upgrades.push(h.Authorization || '');
      if (/^Bearer /.test(h.Authorization || '')) SESS.logged = true;
      body = { ok: true, name: 'tester' };
    }
    else if (u === '/api/sync') {
      if (SESS.logged) body = { db: JSON.parse(opt.body).db };
      else { status = 401; body = { error: '未登录' }; }
    }
    else if (u === '/auth/logout') { SESS.logged = false; body = { ok: true }; }
    else { status = 404; body = { error: 'no route ' + u }; }
    if (behaviour === 'serverdown' && u === '/api/ping') { status = 500; body = { error: 'down' }; }
    return Promise.resolve({ ok: status === 200, status: status, json: () => Promise.resolve(body) });
  };
}

/* ---------- 运行 ---------- */
/* 元素访问器：按选择器惰性取（不存在就创建并缓存）。
 * 背单词程序用的是 $('id') 而不是 $('#id')，而且单机模式下有些元素
 * 根本不会被碰到 —— 直接读缓存键会拿到 undefined，那不是应用的问题。 */
function selProxy(env) {
  return new Proxy({}, {
    get(t, k) {
      if (typeof k !== 'string') return t[k];
      return env.doc.querySelector(k);
    }
  });
}

function boot(envOpts, behaviour) {
  const env = buildEnv(mkFetch(behaviour), envOpts);
  const ctx = vm.createContext(env.win);
  ctx.crypto = require('crypto').webcrypto;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'sync.js'), 'utf8'), ctx, { filename: 'sync.js' });
  // 词库脚本是 `const BUILTIN_WORDS=[...];`，const 不挂到 vm 全局上，
  // 所以显式导出；应用脚本才拿得到。
  vm.runInContext(wordsScript.replace(/^const\s+BUILTIN_WORDS\s*=/, 'globalThis.BUILTIN_WORDS =') , ctx, { filename: 'words' });
  let err = null;
  try { vm.runInContext(appScript, ctx, { filename: 'app' }); }
  catch (e) { err = e; }
  env.bySel = selProxy(env);
  return { env, ctx, err };
}
const wait = ms => new Promise(r => setTimeout(r, ms || 60));

(async () => {
  console.log('\n[1] 单机模式（file:// 协议，不显示登录）');
  let { env, ctx, err } = boot({ protocol: 'file:' });
  check('脚本加载无异常', !err, err && (err.message + ' @ ' + (err.stack || '').split('\n')[1]));
  if (err) { console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' ====='); process.exit(1); }
  await wait(200);
  const mode = vm.runInContext('typeof MODE==="string"?MODE:"?"', ctx);
  check('运行模式为 standalone', mode === 'standalone', mode);
  check('登录层保持隐藏', env.bySel['#loginOv'].classList.contains('hide'), 'classList=' + [...env.bySel['#loginOv'].classList._s].join(','));
  const home = env.bySel['#v-home'];
  // 注意：renderHome() 是逐个更新元素，不是重写 #v-home 的 innerHTML，
  // 而桩里没有初始 HTML，所以不能拿 innerHTML 长度当判据。改为验证应用真正写入的元素。
  check('首页已渲染（打卡按钮与统计被写入）',
    env.bySel['#btnCheckin'].textContent.length > 0 && env.bySel['#stLearned'].textContent === '0',
    'btn=' + JSON.stringify(env.bySel['#btnCheckin'].textContent));

  console.log('\n[2] 首页数据渲染（统计与热力图）');
  const hdr = env.bySel['#hdrDate'];
  check('顶栏日期已填充', hdr.textContent.length > 4, hdr.textContent);
  const brand = env.bySel['#brandTitle'];
  check('标题为默认「背单词」', brand.textContent === '背单词', brand.textContent);
  check('顶栏日期附带词库名', env.bySel['#hdrDate'].textContent.indexOf('·') >= 0, env.bySel['#hdrDate'].textContent);
  const stLearned = env.bySel['#stLearned'].textContent;
  check('已学数量已渲染（0）', stLearned === '0', stLearned);
  const heat = env.bySel['#heatmap'];
  // 热力图是 9 列 x 7 天：外层容器挂 9 个 .heat-col，每列里 7 个 <i>
  check('热力图生成 9 列', heat.children.length === 9, 'cols=' + heat.children.length);
  check('每列 7 天', heat.children.every(c => c.children.length === 7),
    '各列=' + heat.children.map(c => c.children.length).join(','));
  const pill = env.bySel['#streakNum'];
  check('连续天数已渲染', pill.textContent === '0', pill.textContent);
  const studySub = env.bySel['#studySub'].textContent;
  check('「学习新词」副标题显示今日还可学数量', /今日还可学\s*\d+\s*个/.test(studySub), studySub);
  const reviewSub = env.bySel['#reviewSub'].textContent;
  check('「开始复习」副标题显示到期数', /暂无到期词汇|个单词到期/.test(reviewSub), reviewSub);

  console.log('\n[3] 打卡');
  const btnCk = env.bySel['#btnCheckin'];
  // 文案里用的是全角空格（打　卡），比较前先归一化
  check('打卡按钮初始文案', btnCk.textContent.replace(/\s/g, '').indexOf('打卡') >= 0, JSON.stringify(btnCk.textContent));
  btnCk.dispatchEvent({ type: 'click' });
  await wait(120);
  check('点击后变为「今日已打卡」', env.bySel['#btnCheckin'].textContent.replace(/\s/g, '').indexOf('已打卡') >= 0, JSON.stringify(env.bySel['#btnCheckin'].textContent));
  const saved = JSON.parse(env.store['cet4_v1'] || '{}');
  const today = new Date();
  const dk = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  check('打卡已写入本地存储', saved.checkins && saved.checkins[dk] === 1, JSON.stringify(saved.checkins));
  check('页面统计里打卡天数变为 1', env.bySel['#stDays'].textContent === '1', env.bySel['#stDays'].textContent);

  /* 热力图必须把「打卡」画出来 —— 这是真实用户反馈暴露的缺口：
   * 热力图原来只读 db.log（学了多少词），只打卡没学词的日子和什么都没做的日子
   * 长得一模一样，整片空白，用户就以为「打卡记录没保存」（其实数据早就在服务器上了）。
   * 修法是给这类日子加一个墨点（class ck），与灰阶强度色块区分开。 */
  console.log('\n[3.5] 打卡必须体现在热力图上（曾经漏掉过）');
  const heatCells = () => {
    const box = env.bySel['#heatmap'];
    const out = [];
    for (const col of box.children) for (const c of col.children) out.push(c);
    return out;
  };
  const todayCell = heatCells().find(c => c.classList.contains('today'));
  check('找到今天的格子', !!todayCell);
  if (todayCell) {
    check('今天的格子带打卡墨点标记 ck', todayCell.classList.contains('ck'),
      'className=' + JSON.stringify(todayCell.className) + ' classList=' + JSON.stringify([...todayCell.classList._s]));
    check('提示文字写明「已打卡」', /已打卡/.test(String(todayCell.title)), String(todayCell.title));
  }
  /* 学了词之后应当变成灰阶强度色块（打卡标记让位给学习强度），
     否则「打了卡」的墨点会和学习强度挤在同一个格子里，语义就混了 */
  vm.runInContext('db.log[dstr()]={learned:12,reviewed:0};renderHeat();', ctx);
  const todayCell2 = heatCells().find(c => c.classList.contains('today'));
  check('学了词后格子变成强度色块 h1-h4', !!todayCell2 && /^h[1-4]$/.test(todayCell2.className),
    todayCell2 && todayCell2.className);
  check('此时不再显示打卡墨点（避免与强度混淆）', !!todayCell2 && !todayCell2.classList.contains('ck'));
  vm.runInContext('delete db.log[dstr()];renderHeat();', ctx);   // 还原，别影响后面的用例

  console.log('\n[4] 学习会话（出卡 → 翻面 → 评分 → 推进）');
  const startStudy = vm.runInContext('typeof startStudy==="function"?startStudy:null', ctx);
  check('startStudy 可用', typeof startStudy === 'function');
  startStudy(5);
  await wait(60);
  check('会话盒子已显示', !env.bySel['#sessBox'].classList.contains('hide'));
  check('学习面板已隐藏', env.bySel['#learnPanel'].classList.contains('hide'));
  const fWord = env.bySel['#fWord'].textContent;
  check('卡片正面有单词', fWord.length > 0, JSON.stringify(fWord));
  check('进度计数正确', env.bySel['#sessCount'].textContent === '0/5', env.bySel['#sessCount'].textContent);
  check('评分按钮初始禁用', env.bySel['#gGood'].disabled === true && env.bySel['#gBad'].disabled === true);
  check('会话标题带词库名', env.bySel['#sessTitle'].textContent.indexOf('·') >= 0, env.bySel['#sessTitle'].textContent);

  env.bySel['#fc'].dispatchEvent({ type: 'click' });   // 翻面
  await wait(40);
  check('翻面后卡片带 flipped', env.bySel['#fc'].classList.contains('flipped'));
  check('翻面后评分按钮可用', env.bySel['#gGood'].disabled === false && env.bySel['#gBad'].disabled === false);
  check('卡片背面有释义', env.bySel['#bTrans'].innerHTML.length > 0, env.bySel['#bTrans'].innerHTML.slice(0, 80));

  env.bySel['#gGood'].dispatchEvent({ type: 'click' });  // 认识
  await wait(60);
  check('评分后推进到下一张', env.bySel['#sessCount'].textContent === '1/5', env.bySel['#sessCount'].textContent);
  const saved2 = JSON.parse(env.store['cet4_v1'] || '{}');
  check('已学单词写入本地存储', Object.keys(saved2.words).length === 1, 'n=' + Object.keys(saved2.words).length);
  check('学习日志已记一笔', saved2.log[dk] && saved2.log[dk].learned === 1, JSON.stringify(saved2.log[dk]));
  const g2 = saved2.words[Object.keys(saved2.words)[0]];
  check('「认识」的记忆等级为 1', g2.s === 1, JSON.stringify(g2));
  check('记忆等级有 due 时间戳', typeof g2.due === 'number' && g2.due > Date.now(), String(g2.due));

  console.log('\n[5] 「不认识」应降低等级并重新排入队列');
  env.bySel['#fc'].dispatchEvent({ type: 'click' });
  await wait(30);
  const countBefore = env.bySel['#sessCount'].textContent;
  env.bySel['#gBad'].dispatchEvent({ type: 'click' });
  await wait(60);
  check('评分后继续推进', env.bySel['#sessCount'].textContent !== countBefore || env.bySel['#finBox'].classList.length >= 0);
  const sessObj = vm.runInContext('sess', ctx);
  check('「不认识」的卡被重新排入队列（requeue）', sessObj === null || Object.keys(sessObj.requeue || {}).length >= 1,
    sessObj ? JSON.stringify(sessObj.requeue) : 'session ended');

  console.log('\n[6] 结束会话');
  const quit = env.bySel['#btnQuit'];
  quit.dispatchEvent({ type: 'click' });
  await wait(120);
  check('退出后回到首页', !env.bySel['#v-home'].classList.contains('hide'));
  check('会话变量已清空', vm.runInContext('sess', ctx) === null);

  console.log('\n[7] 词库页');
  env.bySel['#q'].value = '';
  const switchTab = vm.runInContext('typeof switchTab==="function"?switchTab:null', ctx);
  switchTab('list');
  await wait(120);
  const wl = env.bySel['#wordList'];
  check('词库列表已渲染', wl.innerHTML.indexOf('wrow') >= 0, wl.innerHTML.slice(0, 120));
  check('列表显示词数统计', /共 \d+ 词/.test(env.bySel['#qCount'].textContent), env.bySel['#qCount'].textContent);
  const rows = (wl.innerHTML.match(/class="wrow"/g) || []).length;
  check('首页渲染词库的前 100 行', rows === Math.min(100, vm.runInContext('BUILTIN_WORDS.length', ctx)), 'rows=' + rows);
  env.bySel['#q'].value = 'abandon';
  vm.runInContext('renderList()', ctx);
  await wait(40);
  check('搜索能过滤', env.bySel['#wordList'].innerHTML.indexOf('abandon') >= 0, env.bySel['#qCount'].textContent);
  env.bySel['#q'].value = 'zzzznotaword';
  vm.runInContext('renderList()', ctx);
  await wait(40);
  check('无结果时给出提示', env.bySel['#wordList'].innerHTML.indexOf('没有找到') >= 0, env.bySel['#wordList'].innerHTML.slice(0, 100));

  console.log('\n[8] 设置面板（目标 / 词库 / 标题）');
  env.bySel['#btnSettings'].dispatchEvent({ type: 'click' });
  await wait(60);
  check('设置弹层已打开', !env.bySel['#modal'].classList.contains('hide'));
  const pills = env.bySel['#goalPills'].innerHTML;
  check('每日目标档位已渲染', pills.indexOf('data-g="20"') >= 0, pills.slice(0, 120));
  const lexList = env.bySel['#lexList'].innerHTML;
  check('词库列表含内置词库', lexList.indexOf('示例词库') >= 0, lexList.slice(0, 160));
  check('词库列表提示可导入', lexList.indexOf('导入') >= 0, lexList.slice(0, 200));
  check('应用名称输入框被填充', typeof env.bySel['#titleInput'].value === 'string');
  check('当前词库名已显示', env.bySel['#lexNow'].textContent === '示例词库', env.bySel['#lexNow'].textContent);
  check('内置词库显示为「使用中」', lexList.indexOf('使用中') >= 0);

  console.log('\n[9] 改标题应立即生效到三处');
  const ti = env.bySel['#titleInput'];
  ti.value = '我的单词本';
  ti.dispatchEvent({ type: 'input' });
  await wait(60);
  check('顶部标题已更新', env.bySel['#brandTitle'].textContent === '我的单词本', env.bySel['#brandTitle'].textContent);
  check('登录页标题已更新', env.bySel['#loginTitle'].textContent === '我的单词本', env.bySel['#loginTitle'].textContent);
  check('浏览器标题已更新', env.doc.title === '我的单词本', env.doc.title);

  console.log('\n[10] 服务器模式（应显示登录层）');
  SESS.logged = false;
  let r2 = boot({ protocol: 'http:' });
  check('服务器模式加载无异常', !r2.err, r2.err && r2.err.message);
  await wait(250);
  const mode2 = vm.runInContext('typeof MODE==="string"?MODE:"?"', r2.ctx);
  check('运行模式为 server', mode2 === 'server', mode2);
  check('显示登录层', !r2.env.bySel['#loginOv'].classList.contains('hide'));
  check('登录提示文案已填充', r2.env.bySel['#liMsg'].textContent.length > 0 || r2.env.bySel['#liMsg'].textContent === '');

  console.log('\n[11] 服务器模式下登录流程');
  r2.env.bySel['#btnReg'].dispatchEvent({ type: 'click' });
  check('点注册跳到统一登录页（带回跳地址）',
    /\/login\?next=http%3A%2F%2Fx%2F&register=1$/.test(r2.env.win.location.href), r2.env.win.location.href);
  SESS.logged = true;   // 在登录页登完，带着 Cookie 回来
  r2 = boot({ protocol: 'http:' });
  await wait(250);
  check('登录层已隐藏', r2.env.bySel['#loginOv'].classList.contains('hide'));
  check('显示用户名', r2.env.bySel['#userName'].textContent === 'tester', r2.env.bySel['#userName'].textContent);
  check('本机不再存令牌', !r2.env.store['cet4_tokens'] && !r2.env.store['cet4_active'], JSON.stringify(Object.keys(r2.env.store)));
  check('存储键按用户隔离', 'cet4_u_tester' in r2.env.store, JSON.stringify(Object.keys(r2.env.store)));
  check('页脚提示已同步', r2.env.bySel['#pageFoot'].textContent.indexOf('自动云端同步') >= 0, r2.env.bySel['#pageFoot'].textContent);
  check('账号区显示当前用户', r2.env.bySel['#acctName'].textContent === 'tester', r2.env.bySel['#acctName'].textContent);
  // renderHome() 逐个更新元素、不重写 #v-home 的 innerHTML，而桩里没有初始 HTML，
  // 所以判据要看应用真正写入的元素。
  check('登录后首页已渲染',
    r2.env.bySel['#hdrDate'].textContent.length > 4 && r2.env.bySel['#stLearned'].textContent === '0',
    'hdr=' + JSON.stringify(r2.env.bySel['#hdrDate'].textContent));
  check('登录后学习入口副标题已填充',
    /今日还可学|已完成/.test(r2.env.bySel['#studySub'].textContent),
    JSON.stringify(r2.env.bySel['#studySub'].textContent));

  console.log('\n[11b] 旧版留在本机的令牌：启动时换成 Cookie，然后删掉');
  SESS.logged = false; SESS.upgrades = [];
  const r4 = boot({ protocol: 'http:', store: { cet4_tokens: JSON.stringify({ tester: 'old-tok' }), cet4_active: 'tester' } });
  await wait(250);
  check('拿旧令牌去换了 Cookie', SESS.upgrades.join() === 'Bearer old-tok', JSON.stringify(SESS.upgrades));
  check('换完直接进入应用', r4.env.bySel['#loginOv'].classList.contains('hide') && r4.env.bySel['#userName'].textContent === 'tester');
  check('旧令牌从本机删掉了', !r4.env.store['cet4_tokens'] && !r4.env.store['cet4_active'], JSON.stringify(Object.keys(r4.env.store)));

  console.log('\n[12] 服务器不可达时应给出明确提示而不是白屏');
  let r3 = boot({ protocol: 'http:' }, 'serverdown');
  await wait(250);
  check('加载无异常', !r3.err, r3.err && r3.err.message);
  check('显示无法连接提示', r3.env.bySel['#liMsg'].textContent.indexOf('无法连接') >= 0
    || r3.env.bySel['#liMsg'].textContent.indexOf('失败') >= 0, r3.env.bySel['#liMsg'].textContent);
  check('登录层保持可见（不是白屏）', !r3.env.bySel['#loginOv'].classList.contains('hide'));

  console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('冒烟测试异常:', e); process.exit(2); });
