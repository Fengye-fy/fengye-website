/* 前端渲染冒烟测试
 *
 * 之前几轮我一直靠"没有浏览器"跳过前端验证 —— 这个测试补上这块：
 * 用最小 DOM 桩把 public/index.html 里的**真实脚本**执行一遍，
 * 走完 boot -> applySite -> loadPosts -> loadMe -> render 全流程，
 * 断言最终渲染出来的 HTML 内容正确。
 *
 * 能抓到的问题：拼写错误、未定义函数、渲染期异常、模板拼接错误、
 * 以及路由切换后视图没更新之类的逻辑缺陷。
 *
 * 用法: node test/render.smoke.js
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
    tagName: (tag || 'div').toUpperCase(),
    id: id || '',
    _text: '', _html: '', value: '', checked: false, disabled: false,
    style: {}, dataset: {}, children: [],
    _attrs: {}, _listeners: {},
    classList: {
      _s: new Set(),
      add(...c) { c.forEach(x => this._s.add(x)); },
      remove(...c) { c.forEach(x => this._s.delete(x)); },
      toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v == null ? '' : v); },
    get innerHTML() { return this._html; },
    set innerHTML(v) { this._html = String(v == null ? '' : v); this.children = []; if (this._onHtml) this._onHtml(this._html); },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatchEvent(e) { (this._listeners[e && e.type] || []).forEach(fn => fn(e)); return true; },
    appendChild(c) { this.children.push(c); return c; },
    insertAdjacentHTML(pos, h) { this._html += h; },
    removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
    removeAttribute(k) { delete this._attrs[k]; },
    closest() { return null; },
    querySelector() { return makeEl('div'); },
    querySelectorAll() { return []; },
    focus() {}, blur() {}, click() {}, scrollTo() {}, remove() {},
    get firstChild() { return this.children[0] || null; }
  };
  return el;
}

function buildEnv(fetchImpl) {
  const byId = {};
  const bySel = {};
  const doc = {
    title: '',
    documentElement: makeEl('html'),
    head: makeEl('head'),
    body: makeEl('body'),
    getElementById(id) {
      if (byId[id]) return byId[id];
      const el = makeEl('div', id);
      /* #view 和 #modalRoot 会被反复重建。真实浏览器里重建后里面是全新元素；
         桩按选择器缓存元素，不清缓存的话监听器会跨次累积 ——
         表现是「点一次触发 N 次」，看着像应用 bug，其实是桩不忠实。
         这里按新 HTML 里出现的 id 清缓存，让桩贴近真实 DOM。 */
      if (id === 'view' || id === 'modalRoot') {
        el._onHtml = function (html) {
          const re = /id="([\w-]+)"/g;
          let m;
          while ((m = re.exec(String(html)))) { delete byId[m[1]]; delete bySel['#' + m[1]]; }
        };
      }
      byId[id] = el;
      return el;
    },
    querySelector(sel) {
      // 关键：同一个选择器必须返回**同一个**元素，否则应用写进 A、测试读 B，
      // 看上去就像"渲染失败"。带 #id 的选择器与 getElementById 共用缓存。
      if (bySel[sel]) return bySel[sel];
      const m = /^#([\w-]+)$/.exec(sel);
      const el = m ? doc.getElementById(m[1]) : makeEl('div');
      bySel[sel] = el;
      return el;
    },
    /* 桩不解析 HTML，判断不了"选择器匹配到什么"；但至少要保证 querySelectorAll
       和 querySelector 指向同一个缓存元素，否则「查得到 / 绑不上」会像幽灵 bug */
    querySelectorAll(sel) { return [doc.querySelector(sel)]; },
    createElement(t) { return makeEl(t); },
    addEventListener() {}
  };
  const store = {};
  const win = {
    document: doc,
    location: { hash: '#/', protocol: 'http:', search: '', href: 'http://x/' },
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    fetch: fetchImpl,
    addEventListener() {}, removeEventListener() {},
    scrollTo() {}, requestAnimationFrame(fn) { return setTimeout(fn, 0); },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    confirm: () => true, alert() {}, console,
    innerWidth: 1280, innerHeight: 800,
    navigator: { userAgent: 'node-smoke' },
    URLSearchParams
  };
  win.window = win;
  Object.assign(win, { document: doc, location: win.location, localStorage: win.localStorage });
  return { win, doc, store, byId };
}

/* ---------- 取脚本 ---------- */
if (!fs.existsSync(HTML)) { console.log('  SKIP  public/index.html 不存在'); process.exit(0); }
const html = require('./page-source')(HTML);
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
check('页面含至少 1 个内联脚本块', scripts.length >= 1, 'count=' + scripts.length);
const code = scripts[scripts.length - 1];
console.log('  (将执行 ' + code.length + ' 字符的页面脚本)');

/* ---------- 假数据 ---------- */
const SITE = {
  name: '枫叶', handle: 'fengye', tagline: '记录与折腾', intro: '这里是我的自留地。',
  avatar: '', nav: [], footer: '© 枫叶', icp: '豫ICP备00000000号',
  works: [
    { icon: '📚', title: '四级背单词', desc: '多端同步', url: '/cet4/', tag: '自研' },
    { icon: '🤖', title: 'QQ 机器人', desc: '智能助手', url: 'http://qq.fengyefy.cn/', tag: '自研' }
  ],
  social: [{ label: 'GitHub', url: 'https://github.com/x', icon: '🐙' }],
  friends: [{ name: 'Bug侠', url: 'https://bugxia.com/', desc: '技术博客' }]
};
const POSTS = [
  { id: 'p1', slug: 'hello-world', title: '你好，世界', date: '2026-09-30', tags: ['随笔'], summary: '开场白', pinned: true, views: 3 },
  { id: 'p2', slug: 'second-post', title: '第二篇', date: '2026-09-29', tags: ['折腾'], summary: '摘要二', pinned: false, views: 1 }
];
const FULL = { id: 'p1', slug: 'hello-world', title: '你好，世界', date: '2026-09-30', tags: ['随笔'],
  summary: '开场白', views: 4, content: '# 大标题\n\n正文**加粗**。\n\n```\ncode\n```\n\n> 引用\n\n- 项目一\n- 项目二' };

let mePayload = { name: null, admin: false, perms: [] };
/* 留言板的假后端：GB_DOWN 为真时模拟接口还没上线（404） */
const GB_MSGS = [{ id: 'g1', name: '夜行人', content: '星星很好看', mood: 'moon', ts: Date.now() - 3600e3, verified: false, reply: { content: '谢谢你来', ts: Date.now() } }];
let GB_DOWN = false;
const calls = [];
const sent = [];   // 记录写请求的请求体，用来断言前端组装的载荷是否正确
const DRAFT_LIST = [];  // 服务器上的草稿列表（用例可改）
let DRAFT_ONE = null;   // 打开编辑器时"服务器上那份旧草稿"

function makeFetch() {
  return (url, opt) => {
    const method = (opt && opt.method) || 'GET';
    let parsed = null;
    if (opt && opt.body) { try { parsed = JSON.parse(opt.body); } catch (e) { parsed = opt.body; } }
    calls.push({ url: String(url), method: method, body: parsed });
    if (method !== 'GET') sent.push({ url: String(url), method: method, body: parsed });
    const u = String(url).split('?')[0];
    let body = null, status = 200;
    if (u === '/api/site') body = SITE;
    else if (u === '/api/posts') body = { posts: POSTS, total: POSTS.length };
    else if (u === '/api/me') body = mePayload;
    else if (u.startsWith('/api/posts/')) body = { post: FULL };
    else if (u === '/api/admin/drafts') body = { drafts: DRAFT_LIST };
    else if (u.startsWith('/api/admin/drafts/')) {
      if (DRAFT_ONE) body = { draft: DRAFT_ONE };
      else { body = { error: '草稿不存在' }; status = 404; }
    }
    else if (u === '/api/admin/upload') body = { ok: true, url: '/uploads/shot-1a2b3c.png', name: 'shot-1a2b3c.png' };
    else if (u === '/api/guestbook') {
      if (GB_DOWN) { body = { error: 'not found' }; status = 404; }
      else if (method === 'GET') body = { messages: GB_MSGS, more: false, total: GB_MSGS.length };
      else body = { ok: true, message: Object.assign({ id: 'new', ts: Date.now(), verified: false }, parsed) };
    }
    else if (u === '/api/duel/room') body = { ok: true, code: 'AB3D' };
    else if (u.indexOf('/api/duel/room/') === 0) {
      const c = u.slice('/api/duel/room/'.length).toUpperCase();
      if (c === 'AB3D') body = { ok: true, code: c, players: 1, full: false };
      else { body = { error: '房间不存在' }; status = 404; }
    }
    else if (opt && opt.method && opt.method !== 'GET') body = { ok: true };
    else { body = { error: 'not found' }; status = 404; }
    return Promise.resolve({
      ok: status === 200, status: status,
      json: () => Promise.resolve(body)
    });
  };
}

/* ---------- 执行 ---------- */
(async () => {
  console.log('\n[1] 脚本能在 DOM 桩下无异常加载并完成首屏渲染');
  const env = buildEnv(makeFetch());
  const ctx = vm.createContext(env.win);
  let loadErr = null;
  try {
    // 页面用全局 Auth（账号调用统一），这里加载真实模块而不是打桩
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'auth.js'), 'utf8'), ctx, { filename: 'auth.js' });
    vm.runInContext(code, ctx, { filename: 'index.html:inline' });
  }
  catch (e) { loadErr = e; }
  check('加载期无异常', !loadErr, loadErr && (loadErr.message + ' @ ' + (loadErr.stack || '').split('\n')[1]));
  if (loadErr) { console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' ====='); process.exit(1); }

  // boot() 是 async，等它把 promise 链跑完
  await new Promise(r => setTimeout(r, 300));

  const viewEl = env.byId['view'];
  const viewHtml = viewEl ? viewEl.innerHTML : '';
  check('boot 期间发起了 /api/site 请求', calls.some(c => c.url === '/api/site'), JSON.stringify(calls.map(c => c.url)));
  check('boot 期间发起了 /api/posts 请求', calls.some(c => c.url === '/api/posts'));
  check('boot 期间发起了 /api/me 请求', calls.some(c => c.url === '/api/me'));
  check('首屏渲染出内容', viewHtml.length > 100, 'len=' + viewHtml.length);

  console.log('\n[2] 首页内容正确');
  check('渲染了站点名', viewHtml.indexOf('枫叶') >= 0);
  check('渲染了签名', viewHtml.indexOf('记录与折腾') >= 0);
  check('渲染了简介', viewHtml.indexOf('这里是我的自留地') >= 0);
  check('渲染了两个作品入口', viewHtml.indexOf('四级背单词') >= 0 && viewHtml.indexOf('QQ 机器人') >= 0);
  check('作品入口带链接', viewHtml.indexOf('/cet4/') >= 0 && viewHtml.indexOf('qq.fengyefy.cn') >= 0);
  check('作品入口带标签', viewHtml.indexOf('自研') >= 0);
  check('外部链接加了 target=_blank', /target="_blank"/.test(viewHtml));
  check('渲染了社交链接', viewHtml.indexOf('GitHub') >= 0);
  check('渲染了最近文章', viewHtml.indexOf('你好，世界') >= 0 && viewHtml.indexOf('第二篇') >= 0);
  // 站点风格改成纯黑白后，原来的彩色 📌 emoji 换成了黑底的「置顶」小标签
  check('置顶文章带标记', /<span class="pin">置顶<\/span>/.test(viewHtml),
    (viewHtml.match(/<span class="pin">[^<]*<\/span>/) || ['(没找到置顶标记)'])[0]);
  check('文章链接指向详情路由', viewHtml.indexOf('#/posts/hello-world') >= 0);

  console.log('\n[3] head / 站点信息被正确设置');
  const dt = env.win.document.title;
  check('document.title = 名称 · 签名', dt === '枫叶 · 记录与折腾', dt);
  const brand = env.doc.getElementById('brandName');
  check('页头品牌名被写入', brand.textContent === '枫叶', brand.textContent);
  const ftL = env.doc.getElementById('ftLeft');
  const ftR = env.doc.getElementById('ftRight');
  check('页脚文字被写入', ftL.textContent === '© 枫叶', ftL.textContent);
  const icpA = ftR.children[0];
  check('ICP 被写入页脚（链到工信部备案系统）', !!icpA && icpA.textContent === '豫ICP备00000000号' && /beian\.miit\.gov\.cn/.test(icpA.href),
    icpA ? icpA.textContent + ' ' + icpA.href : '页脚没有链接');

  console.log('\n[4] 路由切换（文章列表 / 关于 / 作品）');
  const run = async (hash) => {
    env.win.location.hash = hash;
    // 直接调用 hashchange 监听器（桩里 addEventListener 收在 window 上）
    const st = (require('vm').runInContext('typeof render === "function" ? render : null', ctx));
    if (st) await st();
    await new Promise(r => setTimeout(r, 60));
    return env.byId['view'].innerHTML;
  };
  let h = await run('#/posts');
  check('/#/posts 渲染文章列表', h.indexOf('共 2 篇') >= 0 || h.indexOf('你好，世界') >= 0, h.slice(0, 120));
  h = await run('#/about');
  check('/#/about 渲染关于页', h.indexOf('关于我') >= 0, h.slice(0, 120));
  // 「朋友们」板块已按需求整体移除：断言它确实不出现了（而不是只删掉旧断言）
  check('关于页已移除朋友们板块', h.indexOf('朋友们') < 0 && h.indexOf('bugxia.com') < 0,
    h.slice(0, 200));
  h = await run('#/works');
  check('/#/works 渲染作品页', h.indexOf('四级背单词') >= 0);
  h = await run('#/posts/hello-world');
  check('/#/posts/:slug 渲染文章详情', h.indexOf('大标题') >= 0, h.slice(0, 160));
  check('Markdown 标题被渲染成 h2', /<h2>大标题<\/h2>/.test(h));
  check('Markdown 加粗被渲染', /<strong>加粗<\/strong>/.test(h));
  check('Markdown 代码块被渲染', /<pre><code>/.test(h));
  check('Markdown 引用被渲染', /<blockquote>/.test(h));
  check('Markdown 列表被渲染', /<ul>/.test(h) && /<li>/.test(h));
  check('详情页标题写进 document.title', env.win.document.title.indexOf('你好，世界') >= 0, env.win.document.title);

  console.log('\n[5] 未登录时的后台引导');
  h = await run('#/admin');
  check('未登录访问后台提示登录', h.indexOf('请先登录') >= 0, h.slice(0, 140));

  console.log('\n[6] 已登录但没有 site.admin 权限');
  mePayload = { name: 'fengye', admin: false, perms: ['cet4.sync'] };
  const st2 = require('vm').runInContext('typeof loadMe === "function" ? loadMe : null', ctx);
  if (st2) await st2();
  h = await run('#/admin');
  check('提示没有管理权限', h.indexOf('没有管理权限') >= 0, h.slice(0, 160));
  check('认领入口已经没了', h.indexOf('认领') < 0 && h.indexOf('claimCode') < 0, h.slice(0, 200));

  console.log('\n[7] 已是管理员时显示后台面板');
  mePayload = { name: 'fengye', admin: true, perms: ['site.admin'] };
  if (st2) await st2();
  h = await run('#/admin');
  check('显示管理后台标题', h.indexOf('管理后台') >= 0, h.slice(0, 160));
  check('有站点信息表单', h.indexOf('sName') >= 0 && h.indexOf('sIcp') >= 0);
  check('有作品入口编辑框', h.indexOf('sWorks') >= 0);
  check('已移除友链编辑框（功能整体下线）', h.indexOf('sFriends') < 0);
  check('列出已有文章并给编辑/删除按钮', h.indexOf('data-edit') >= 0 && h.indexOf('data-del') >= 0);
  check('有写新文章按钮', h.indexOf('btnNewPost') >= 0);
  check('作品入口回填为可编辑文本', /📚\|四级背单词/.test(h), (h.match(/📚\|[^<]*/) || [''])[0]);

  console.log('\n[8] 边界');
  mePayload = { name: 'someoneelse', admin: false, perms: [] };
  if (st2) await st2();
  h = await run('#/admin');
  check('已有管理员且自己不是管理员 -> 提示无权限', h.indexOf('没有管理权限') >= 0, h.slice(0, 140));
  mePayload = { name: null, admin: false, perms: [] };
  if (st2) await st2();
  h = await run('#/admin');
  check('未登录访问后台 -> 提示登录', h.indexOf('请先登录') >= 0, h.slice(0, 140));
  h = await run('#/不存在的路由');
  check('未知路由给 404 页而不是报错，带回首页的链接', h.indexOf('页面不存在') >= 0 && h.indexOf('href="#/"') >= 0, h.slice(0, 120));

  /* ---------- 交互：后台保存流程 ---------- */
  console.log('\n[9] 纯函数：作品文本解析（后台用行文本编辑，这里验证往返）');
  const tw = vm.runInContext('typeof textToWorks === "function" ? textToWorks : null', ctx);
  const wt = vm.runInContext('typeof worksToText === "function" ? worksToText : null', ctx);
  check('作品转换函数都存在', !!(tw && wt));
  // 友链的两个函数（textToFriends / friendsToText）随「朋友们」板块一起去掉了，
  // 这里断言它们确实不在了，避免以后有人误以为功能还在
  check('友链转换函数已移除',
    vm.runInContext('typeof textToFriends === "undefined" && typeof friendsToText === "undefined"', ctx));
  if (tw && wt) {
    const w = tw('📚|背单词|多端同步|/cet4/|自研\n🤖|QQ 机器人|智能助手|http://qq.fengyefy.cn/|自研');
    check('解析出 2 个作品', w.length === 2, JSON.stringify(w));
    check('字段拆分正确', w[0].icon === '📚' && w[0].title === '背单词' && w[0].url === '/cet4/' && w[0].tag === '自研', JSON.stringify(w[0]));
    check('空行被忽略', tw('\n\n📚|A||/a|\n\n').length === 1);
    check('缺少标题的行被丢弃', tw('📚||没有标题|/x|').length === 0);
    const back = tw(wt(w));
    check('作品 文本→对象→文本 往返一致', JSON.stringify(back) === JSON.stringify(w), JSON.stringify(back));
    // 标签留空时应当正常往返（作品卡片不再显示「自研」这类标签）
    check('标签留空可正常解析', tw('book|背单词|说明|/cet4/|')[0].tag === '');
  }

  console.log('\n[10] 交互：点击「保存站点信息」应发出正确的写请求');
  mePayload = { name: 'fengye', admin: true, perms: ['site.admin'] };
  if (st2) await st2();
  await run('#/admin');
  sent.length = 0;
  const $q = sel => env.doc.querySelector(sel);
  $q('#sName').value = '枫叶小站';
  $q('#sTagline').value = '折腾不止';
  $q('#sIntro').value = '新的简介';
  $q('#sAvatar').value = '';
  $q('#sFooter').value = '© 2026 枫叶';
  $q('#sIcp').value = '豫ICP备12345678号';
  $q('#btnSaveSite').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 120));
  const saveCall = sent.find(c => c.url === '/api/admin/site');
  check('发出 POST /api/admin/site', !!saveCall, JSON.stringify(sent.map(c => c.method + ' ' + c.url)));
  if (saveCall) {
    check('载荷含站点名', saveCall.body.name === '枫叶小站', JSON.stringify(saveCall.body.name));
    check('载荷含签名', saveCall.body.tagline === '折腾不止');
    check('载荷含 ICP', saveCall.body.icp === '豫ICP备12345678号');
    check('载荷保留作品入口（不会被清空）', Array.isArray(saveCall.body.works) && saveCall.body.works.length === 2,
      'works=' + JSON.stringify(saveCall.body.works));
  }

  console.log('\n[11] 交互：点击「保存作品入口」应正确解析行文本');
  await run('#/admin');
  sent.length = 0;
  $q('#sWorks').value = '🔥|新作品|描述|https://example.com/|实验';
  $q('#btnSaveWorks').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 120));
  const wCall = sent.find(c => c.url === '/api/admin/site');
  check('发出保存作品请求', !!wCall);
  if (wCall) {
    check('作品被解析为 1 个', wCall.body.works.length === 1, JSON.stringify(wCall.body.works));
    check('图标/标题/链接/标签都正确',
      wCall.body.works[0].icon === '🔥' && wCall.body.works[0].title === '新作品' &&
      wCall.body.works[0].url === 'https://example.com/' && wCall.body.works[0].tag === '实验',
      JSON.stringify(wCall.body.works[0]));
  }

  console.log('\n[12] 交互：已下线的友链功能不残留，且不误删数据');
  await run('#/admin');
  sent.length = 0;
  const adminNow = env.doc.querySelector('#view').innerHTML;
  check('后台已无友链编辑框', adminNow.indexOf('sFriends') < 0 && adminNow.indexOf('btnSaveFriends') < 0);
  // 友链的界面下线了，但 site.json 里的 friends 数据不能被「保存站点信息」顺手清掉 ——
  // 保存是整体替换语义，载荷漏字段就等于删数据，这条断言专门守这个坑。
  //
  // 注意：本测试桩的写接口只回 {ok:true}，**故意不带 site 字段**（真实后端会带）。
  // 这正是要覆盖的最坏情况：页面若直接 SITE = r.site 就会把 SITE 变成 undefined，
  // 之后拼出的载荷只剩表单里的标量字段，works/social/nav 全丢、服务端照单全收。
  // 现在页面用 applySavedSite() 判空后再更新，所以这里能拿到完整载荷。
  $q('#sName').value = 'fengye';
  $q('#btnSaveSite').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 120));
  const sCall2 = sent.find(c => c.url === '/api/admin/site');
  check('保存站点信息时 friends 数据仍被原样带回（不会丢）',
    !!sCall2 && Array.isArray(sCall2.body.friends) && sCall2.body.friends.length === 1,
    'body.friends=' + JSON.stringify(sCall2 && sCall2.body && sCall2.body.friends));

  console.log('\n[13] 交互：点「写新文章」弹出编辑器，保存时载荷正确');
  await run('#/admin');
  sent.length = 0;
  $q('#btnNewPost').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  const root = env.doc.querySelector('#modalRoot');
  check('弹层里生成了编辑器 HTML', root.innerHTML.indexOf('pTitle') >= 0, root.innerHTML.slice(0, 120));
  $q('#pTitle').value = '交互测试文章';
  $q('#pSlug').value = '';
  $q('#pDate').value = '2026-10-01';
  $q('#pTags').value = '测试, 交互';
  $q('#pSummary').value = '摘要';
  $q('#pContent').value = '正文内容';
  $q('#pPin').checked = true;
  $q('#pSave').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 120));
  const pCall = sent.find(c => c.url === '/api/admin/posts');
  check('发出新建文章请求', !!pCall, JSON.stringify(sent.map(c => c.method + ' ' + c.url)));
  if (pCall) {
    check('标题正确', pCall.body.title === '交互测试文章', pCall.body.title);
    check('标签按逗号切分并去空格', JSON.stringify(pCall.body.tags) === '["测试","交互"]', JSON.stringify(pCall.body.tags));
    check('日期正确', pCall.body.date === '2026-10-01');
    check('正文正确', pCall.body.content === '正文内容');
    check('置顶为真', pCall.body.pinned === true);
    check('新建时不带 id', pCall.body.id === undefined, JSON.stringify(pCall.body.id));
  }

  console.log('\n[14] 交互：错误要有反馈，不能静默失败');
  sent.length = 0;
  await run('#/admin');
  const origFetch = env.win.fetch;
  env.win.fetch = (url, opt) => {
    if (String(url).indexOf('/api/admin/site') === 0) {
      return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: '服务器炸了' }) });
    }
    return origFetch(url, opt);
  };
  $q('#btnSaveSite').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 150));
  const toastEl = env.doc.querySelector('#toast');
  check('保存失败时给出提示而不是静默', toastEl.textContent.indexOf('失败') >= 0 || toastEl.textContent.indexOf('服务器') >= 0,
    'toast=' + JSON.stringify(toastEl.textContent));
  env.win.fetch = origFetch;

  console.log('\n[15] 草稿：边写边存，关掉页面不会丢');
  await run('#/admin');
  sent.length = 0; DRAFT_LIST.length = 0; DRAFT_ONE = null;
  $q('#btnNewPost').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  check('编辑器里有草稿状态行', env.doc.querySelector('#modalRoot').innerHTML.indexOf('pDraft') >= 0);
  check('编辑器里有插图按钮', !!env.doc.querySelector('#pImg'));
  check('插图按钮在正文标题行里（不是飘在别处）',
    env.doc.querySelector('#modalRoot').innerHTML.indexOf('ed-head') >= 0);

  $q('#pTitle').value = '写了一半';
  $q('#pTitle').dispatchEvent({ type: 'input' });
  $q('#pContent').value = '正文写到一半，手一抖关了页面';
  $q('#pContent').dispatchEvent({ type: 'input' });
  check('刚打完字还没到防抖时间，先不发请求',
    sent.filter(c => c.url === '/api/admin/drafts').length === 0, JSON.stringify(sent.map(c => c.method + ' ' + c.url)));
  check('状态行提示正在写', String($q('#pDraft').textContent).indexOf('写着') >= 0, $q('#pDraft').textContent);

  await new Promise(r => setTimeout(r, 1150));
  const dc = sent.filter(c => c.url === '/api/admin/drafts');
  check('静置一秒后自动存草稿', dc.length === 1, JSON.stringify(dc));
  if (dc[0]) {
    check('新文章的草稿 id 固定为 new（换次打开还能找回同一份）', dc[0].body.id === 'new', JSON.stringify(dc[0].body.id));
    check('草稿带上了正文', dc[0].body.content === '正文写到一半，手一抖关了页面', dc[0].body.content);
    check('草稿带上了标题', dc[0].body.title === '写了一半', dc[0].body.title);
    check('草稿不带 postId（这是新文章）', !dc[0].body.postId, JSON.stringify(dc[0].body.postId));
  }
  check('状态行变成已保存', String($q('#pDraft').textContent).indexOf('已保存') >= 0, $q('#pDraft').textContent);

  /* 关弹窗前要把没到防抖时间的那一秒补存上 */
  sent.length = 0;
  $q('#pContent').value = '最后一句还没到防抖时间就关了';
  $q('#pContent').dispatchEvent({ type: 'input' });
  $q('#modalRoot [data-close]').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 80));
  const dc2 = sent.filter(c => c.url === '/api/admin/drafts');
  check('点关闭时立刻补存一次（不等防抖）', dc2.length === 1, JSON.stringify(dc2));
  check('补存的是关闭前最后那次输入',
    !!dc2[0] && dc2[0].body.content === '最后一句还没到防抖时间就关了', dc2[0] && dc2[0].body.content);
  check('弹窗确实关掉了', env.doc.querySelector('#modalRoot').innerHTML === '');

  console.log('\n[16] 草稿恢复与丢弃');
  await run('#/admin');
  sent.length = 0;
  DRAFT_ONE = { id: 'new', postId: '', title: '上次那半篇', slug: '', date: '2026-10-03',
    tags: ['随笔'], summary: '', content: '这是上次没写完的正文', pinned: false, updatedAt: Date.now() - 60000 };
  $q('#btnNewPost').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 80));
  const findHtml = $q('#pFind').innerHTML;
  check('发现旧草稿时给出提示条', findHtml.indexOf('写了一半的草稿') >= 0, findHtml.slice(0, 120));
  check('提示条说明是多久以前的', findHtml.indexOf('分钟前') >= 0, findHtml);
  $q('#pRestore').dispatchEvent({ type: 'click' });
  check('点恢复后正文回来了', $q('#pContent').value === '这是上次没写完的正文', $q('#pContent').value);
  check('标题、标签也跟着回来', $q('#pTitle').value === '上次那半篇' && $q('#pTags').value === '随笔',
    $q('#pTitle').value + ' / ' + $q('#pTags').value);
  check('恢复后提示条收起', $q('#pFind').innerHTML === '');

  await run('#/admin');
  sent.length = 0;
  $q('#btnNewPost').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 80));
  $q('#pDrop').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  check('点丢弃会删掉服务端的草稿',
    sent.some(c => c.method === 'DELETE' && c.url.indexOf('/api/admin/drafts?id=new') === 0),
    JSON.stringify(sent.map(c => c.method + ' ' + c.url)));

  console.log('\n[17] 插图：上传后自动插入 Markdown');
  await run('#/admin');
  sent.length = 0;
  DRAFT_ONE = null;
  $q('#btnNewPost').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  $q('#pContent').value = '前面的话';
  $q('#pFile').files = [{ name: '我的截图.png', type: 'image/png' }];
  $q('#pFile').dispatchEvent({ type: 'change' });
  await new Promise(r => setTimeout(r, 120));
  const upCall = sent.find(c => c.url.indexOf('/api/admin/upload') === 0);
  check('选完文件就上传', !!upCall, JSON.stringify(sent.map(c => c.method + ' ' + c.url)));
  check('上传时把文件名带在参数里', !!upCall && upCall.url.indexOf('name=') > 0, upCall && upCall.url);
  check('文件名做了 URL 编码（中文名不能裸传）',
    !!upCall && upCall.url.indexOf(encodeURIComponent('我的截图.png')) > 0, upCall && upCall.url);
  check('上传用的是二进制直通，不是 JSON 字符串',
    !!upCall && typeof upCall.body === 'object' && upCall.body !== null && upCall.body.name === '我的截图.png',
    upCall && JSON.stringify(upCall.body));
  check('正文里插入了 Markdown 图片',
    $q('#pContent').value.indexOf('![我的截图](/uploads/shot-1a2b3c.png)') >= 0, $q('#pContent').value);
  check('插在原有文字后面，没有顶掉前面的话',
    $q('#pContent').value.indexOf('前面的话') === 0, $q('#pContent').value);

  /* 发布成功后草稿要清掉，否则列表里永远挂着一条已发布的"草稿" */
  sent.length = 0;
  DRAFT_ONE = { id: 'new', title: '要发布', content: '正文', updatedAt: Date.now() };
  $q('#pTitle').value = '要发布';
  $q('#pContent').value = '正文';
  $q('#pSave').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 150));
  check('保存成功后把草稿删掉',
    sent.some(c => c.method === 'DELETE' && c.url.indexOf('/api/admin/drafts?id=new') === 0),
    JSON.stringify(sent.map(c => c.method + ' ' + c.url)));

  console.log('\n[18] 草稿箱入口常驻（没草稿时也必须找得到）');
  DRAFT_LIST.length = 0;
  await run('#/admin');
  vm.runInContext('loadDrafts().then(function(){return render()})', env.win);
  await new Promise(r => setTimeout(r, 60));
  let av = env.doc.querySelector('#view').innerHTML;
  check('没有草稿时草稿箱也在（否则用户根本不知道有这个功能）', av.indexOf('草稿箱') >= 0, av.slice(0, 160));
  check('空的时候说明了会自动保存', av.indexOf('自动存') >= 0, av.slice(0, 200));

  DRAFT_LIST.push({ id: 'new', title: '写了一半的标题', updatedAt: Date.now() - 120000, size: 12 });
  vm.runInContext('loadDrafts().then(function(){return render()})', env.win);
  await new Promise(r => setTimeout(r, 60));
  av = env.doc.querySelector('#view').innerHTML;
  check('有草稿时列出来，带「继续写」', av.indexOf('写了一半的标题') >= 0 && av.indexOf('继续写') >= 0, av.slice(0, 220));
  check('还显示是多久以前写的', av.indexOf('分钟前') >= 0, av.slice(0, 220));
  check('草稿条数写在标题上', av.indexOf('没发布的') >= 0, av.slice(0, 220));
  DRAFT_LIST.length = 0;

  console.log('\n[19] 编辑器里要能看见排版样式怎么写');
  await run('#/admin');
  $q('#btnNewPost').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  const edHtml = env.doc.querySelector('#modalRoot').innerHTML;
  check('正文框上方有样式清单', edHtml.indexOf('ed-tip') >= 0, edHtml.slice(0, 160));
  check('列了标题写法', edHtml.indexOf('# 标题') >= 0);
  check('列了引用、列表、代码块', edHtml.indexOf('引用') >= 0 && edHtml.indexOf('列表') >= 0 && edHtml.indexOf('代码块') >= 0);
  check('列了粗体、斜体、行内代码', edHtml.indexOf('粗体') >= 0 && edHtml.indexOf('斜体') >= 0 && edHtml.indexOf('行内代码') >= 0);
  check('列了链接与图片写法', edHtml.indexOf('[文字](链接)') >= 0 && edHtml.indexOf('![说明](图片地址)') >= 0);
  check('明确说了不用特意空行', edHtml.indexOf('不用特意空行') >= 0, edHtml.slice(0, 300));
  check('并且指了插图按钮', edHtml.indexOf('插图') >= 0);

  console.log('\n[20] 游戏页：两个游戏都在，入口指向 #/game');
  let gv = await run('#/game');
  check('游戏页能渲染（游戏仓）', gv.indexOf('class="hall"') >= 0, gv.slice(0, 120));
  check('第一个游戏在（小飞机躲弹幕）', gv.indexOf('小飞机躲弹幕') >= 0, gv.slice(0, 300));
  check('第二个游戏在（黑白空战）', gv.indexOf('黑白空战') >= 0, gv.slice(0, 300));
  check('两个游戏各自指向自己的页面',
    gv.indexOf('/plane.html') >= 0 && gv.indexOf('/duel.html') >= 0, gv.slice(0, 400));
  const gameRows = gv.split(/<div class="gr(?: flip)?" data-go=/).slice(1);
  check('每张游戏卡都有线条图标', gameRows.length > 0 && gameRows.every(row => row.includes('class="w-ico"><svg')), gv.slice(0, 300));
  check('只有对战那张卡有「联机」按钮',
    (gv.match(/id="btnOnline"/g) || []).length === 1, gv.slice(0, 400));
  /* 闯关要和「同屏双人」「联机」同级，不能藏进二级菜单 */
  check('★ 三个入口同级：同屏双人 / 联机 / 闯关',
    gv.indexOf('同屏双人') >= 0 && gv.indexOf('id="btnOnline"') >= 0 && gv.indexOf('id="btnPve"') >= 0,
    gv.slice(0, 500));

  console.log('\n[21.5] 游戏页：闯关面板与四关入口');
  $q('#btnPve').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  const pvHtml = env.doc.querySelector('#modalRoot').innerHTML;
  check('弹出闯关面板', pvHtml.indexOf('闯关') >= 0, pvHtml.slice(0, 160));
  check('★ 四关都在，BOSS 关带有说明',
    pvHtml.indexOf('第 1 关') >= 0 && pvHtml.indexOf('第 2 关') >= 0 && pvHtml.indexOf('第 3 关') >= 0 &&
    pvHtml.indexOf('大肥鱼') >= 0 && pvHtml.indexOf('BOSS · 三倍血量') >= 0 &&
    pvHtml.indexOf('1 架敌机') >= 0 && pvHtml.indexOf('3 架敌机') >= 0, pvHtml.slice(0, 500));
  check('★ 每关都能直接进对应对局（?pve=N，含第 4 关）',
    pvHtml.indexOf('/duel.html?pve=1') >= 0 && pvHtml.indexOf('/duel.html?pve=4') >= 0, pvHtml.slice(0, 500));
  check('闯关选择地图并把所选地图参数带入对局',
    pvHtml.indexOf('id="pveMap"')>=0&&pvHtml.indexOf('data-pve="4"')>=0&&pvHtml.indexOf('&amp;map=0')>=0,
    pvHtml.slice(0,500));
  /* 整张卡可点：卡片有悬停抬起，只让小按钮当链接会被当成「点不动」（真浏览器里另有一次点击验证） */
  check('两张卡都标了整卡跳转目标',
    gv.indexOf('data-go="/plane.html"') >= 0 && gv.indexOf('data-go="/duel.html"') >= 0, gv.slice(0, 400));
  check('整行可点时有手型光标', html.indexOf('.gr[data-go]{cursor:pointer}') >= 0);
  check('导航里有「游戏」', (env.byId['nav'].innerHTML || '').indexOf('#/game') >= 0,
    env.byId['nav'].innerHTML);
  // 后台导航编辑器存进 site.json 的顺序和名字要真的生效（以前前台写死了一份，改了没用）
  vm.runInContext("SITE.nav=[{key:'posts',label:'博客'},{key:'home',label:'主页'},{key:'nosuch',label:'坏的'}];renderNav();", env.win);
  const navHtml = env.byId['nav'].innerHTML || '';
  check('导航按 site.json 的顺序和名字来', navHtml.indexOf('博客') >= 0 && navHtml.indexOf('博客') < navHtml.indexOf('主页') && navHtml.indexOf('游戏') < 0, navHtml);
  check('site.json 里没有对应页面的导航项被忽略', navHtml.indexOf('坏的') < 0, navHtml);
  vm.runInContext('SITE.nav=[];renderNav();', env.win);
  check('site.json 没配导航时用默认的', (env.byId['nav'].innerHTML || '').indexOf('#/game') >= 0, env.byId['nav'].innerHTML);

  console.log('\n[21] 游戏页：联机面板与建房');
  sent.length = 0;
  $q('#btnOnline').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  const ovHtml = env.doc.querySelector('#modalRoot').innerHTML;
  check('弹出联机面板', ovHtml.indexOf('联机对战') >= 0, ovHtml.slice(0, 160));
  check('有名字输入（不然分不清谁是谁）', ovHtml.indexOf('mkName') >= 0);
  check('有房间码输入和加入按钮', ovHtml.indexOf('mkCode') >= 0 && ovHtml.indexOf('btnJoin') >= 0);
  check('登录过就把名字预填上', ovHtml.indexOf('value="fengye"') >= 0, ovHtml.slice(0, 300));

  $q('#mkName').value = '甲';
  $q('#btnMk').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 90));
  check('建房会请求 /api/duel/room',
    sent.some(c => c.url === '/api/duel/room'), JSON.stringify(sent.map(c => c.method + ' ' + c.url)));
  check('拿到房间码后跳到对局页并带上名字',
    String(env.win.location.href).indexOf('/duel.html?room=AB3D') === 0 &&
    String(env.win.location.href).indexOf('n=%E7%94%B2') > 0, env.win.location.href);

  console.log('\n[22] 游戏页：加入房间的校验');
  env.win.location.href = 'http://x/';
  await run('#/game');
  $q('#btnOnline').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  $q('#mkCode').value = 'ab';
  $q('#btnJoin').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 60));
  check('房间码位数不对 -> 提示且不跳转',
    env.doc.querySelector('#mkMsg').textContent.indexOf('4 位') >= 0 && env.win.location.href === 'http://x/',
    env.doc.querySelector('#mkMsg').textContent + ' / ' + env.win.location.href);

  $q('#mkCode').value = 'zzzz';
  $q('#btnJoin').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 90));
  check('房间不存在 -> 提示且不跳转',
    env.doc.querySelector('#mkMsg').textContent.indexOf('没有这个房间') >= 0 && env.win.location.href === 'http://x/',
    env.doc.querySelector('#mkMsg').textContent);

  $q('#mkCode').value = 'ab3d';
  $q('#btnJoin').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 90));
  check('房间存在 -> 跳进对局页（房间码转大写）',
    String(env.win.location.href).indexOf('/duel.html?room=AB3D') === 0, env.win.location.href);
  env.win.location.href = 'http://x/';

  console.log('\n[23] 留言板：导航、页脚、关于页都有入口；公开留言、私信、接口没上线时的退路');
  SITE.contact = 'owner@example.org';
  vm.runInContext('applySite();renderNav();', ctx);
  check('导航里有留言板', (env.byId['nav'].innerHTML || '').indexOf('#/feedback') >= 0 && (env.byId['nav'].innerHTML || '').indexOf('留言板') >= 0, env.byId['nav'].innerHTML);
  vm.runInContext("SITE.nav=[{key:'posts',label:'博客'},{key:'feedback',label:'反馈'}];renderNav();", ctx);
  check('后台导航里旧的「反馈」显示成「留言板」', (env.byId['nav'].innerHTML || '').indexOf('留言板') >= 0, env.byId['nav'].innerHTML);
  vm.runInContext("SITE.nav=[{key:'posts',label:'博客'}];renderNav();", ctx);
  check('后台配的导航里没有留言板时自动补上', (env.byId['nav'].innerHTML || '').indexOf('#/feedback') >= 0, env.byId['nav'].innerHTML);
  vm.runInContext('SITE.nav=[];renderNav();', ctx);
  const links = env.byId['ftLinks'].innerHTML || '';
  check('页脚有留言板入口和邮箱（mailto）', links.indexOf('#/feedback') >= 0 && links.indexOf('mailto:owner@example.org') >= 0, links);
  check('页脚文字本身没被链接挤掉', env.doc.getElementById('ftLeft').textContent === '© 枫叶');
  h = await run('#/about');
  check('关于页有联系与反馈', h.indexOf('联系与反馈') >= 0 && h.indexOf('owner@example.org') >= 0, h.slice(0, 300));
  h = await run('#/feedback');
  await new Promise(r => setTimeout(r, 60));
  check('留言板有信纸、记号、署名、私信开关和防机器人的隐藏框',
    h.indexOf('id="fbContent"') >= 0 && h.indexOf('data-mood="moon"') >= 0 && h.indexOf('id="gbName"') >= 0 &&
    h.indexOf('id="gbPrivate"') >= 0 && h.indexOf('id="fbWebsite"') >= 0, h.slice(0, 400));
  check('页面底下有邮箱和复制按钮', h.indexOf('owner@example.org') >= 0 && h.indexOf('id="fbCopy"') >= 0);
  check('留言墙读了 /api/guestbook 并画出留言和站长回复',
    calls.some(c => c.url.indexOf('/api/guestbook') === 0) && ($q('#gbWall').innerHTML || '').indexOf('星星很好看') >= 0 &&
    ($q('#gbWall').innerHTML || '').indexOf('谢谢你来') >= 0, ($q('#gbWall').innerHTML || '').slice(0, 300));
  sent.length = 0;
  $q('#fbContent').value = '';
  $q('#fbSend').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 40));
  check('空着不寄，给出提示', !sent.length && ($q('#fbMsg').textContent || '').length > 0, $q('#fbMsg').textContent);
  $q('#fbContent').value = '路过，留个脚印';
  $q('#gbName').value = '';
  $q('#fbSend').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 40));
  check('没署名不寄', !sent.some(c => c.url === '/api/guestbook') && ($q('#fbMsg').textContent || '').indexOf('署名') >= 0, $q('#fbMsg').textContent);
  $q('#gbName').value = '路过的人';
  $q('#fbSend').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 80));
  const gp = sent.find(c => c.url === '/api/guestbook');
  check('公开留言 POST /api/guestbook，带署名、内容、记号、打开页面的时间和隐藏框',
    !!gp && gp.body.name === '路过的人' && gp.body.content === '路过，留个脚印' && gp.body.mood === 'star' && gp.body.t > 0 && 'website' in gp.body,
    JSON.stringify(gp && gp.body));
  check('寄出后立刻出现在墙上', ($q('#gbWall').innerHTML || '').indexOf('路过，留个脚印') >= 0);
  GB_DOWN = true;
  sent.length = 0;
  $q('#fbContent').value = '再来一句';
  $q('#fbSend').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 80));
  check('接口还没上线时提示改用私信', ($q('#fbMsg').textContent || '').indexOf('只给站长看') >= 0, $q('#fbMsg').textContent);
  GB_DOWN = false;
  sent.length = 0;
  $q('#gbPrivate').checked = true;
  $q('#fbContent').value = '希望文章能按标签筛选';
  $q('#fbContact').value = 'me@qq.com';
  $q('#fbSend').dispatchEvent({ type: 'click' });
  await new Promise(r => setTimeout(r, 80));
  const fb = sent.find(c => c.url === '/api/feedback');
  check('勾「只给站长看」走私信 POST /api/feedback，带内容、联系方式、打开页面的时间', !!fb && fb.body.content === '希望文章能按标签筛选' &&
    fb.body.contact === 'me@qq.com' && fb.body.t > 0 && 'website' in fb.body && !sent.some(c => c.url === '/api/guestbook'), JSON.stringify(fb && fb.body));
  check('私信寄完显示谢谢', ($q('#fbCard').innerHTML || '').indexOf('收到了') >= 0, $q('#fbCard').innerHTML);
  h = await run('#/feedback?from=' + encodeURIComponent('文章《你好，世界》'));
  check('从文章末尾点进来会带上是哪篇，并默认只给站长看', h.indexOf('文章《你好，世界》') >= 0 && /id="gbPrivate" checked/.test(h), h.slice(0, 600));

  console.log('\n[24] 文章：标签筛选、上下篇、阅读时间');
  h = await run('#/tags/' + encodeURIComponent('随笔'));
  check('按标签筛出来', h.indexOf('你好，世界') >= 0 && h.indexOf('第二篇') < 0 && h.indexOf('共 1 篇') >= 0, h.slice(0, 400));
  check('标签条里当前标签高亮', /class="on">随笔</.test(h), h.slice(0, 600));
  h = await run('#/posts/hello-world');
  check('文章页有约几分钟读完', h.indexOf('分钟读完') >= 0);
  check('文章页的标签能点进筛选', h.indexOf('href="#/tags/') >= 0);
  check('有上一篇（按日期更早的那篇）', h.indexOf('上一篇') >= 0 && h.indexOf('#/posts/second-post') >= 0, h.slice(-400));
  check('文末有反馈入口', h.indexOf('#/feedback?from=') >= 0);
  h = await run('#/');
  check('首页「全部」写了一共几篇', h.indexOf('全部 2 篇') >= 0);

  console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('冒烟测试异常:', e);
  process.exit(2);
});
