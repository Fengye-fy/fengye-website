/* 直接执行 public/index.html 里的真实脚本，验证 workUrl() 的作品链接改写逻辑。
 * 关键：必须在「当前是 IP 访问」的上下文里跑，才能复现用户遇到的情况。
 *
 * 用法：node personal-site/test/works-url.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HTML = path.join(__dirname, '..', 'public', 'index.html');
const html = require('./page-source')(HTML);
const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop();

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

/* 最小 DOM 桩：只需让脚本能跑起来（boot 会发请求，这里直接喂假响应） */
function makeEl(tag, id) {
  return {
    tagName: (tag || 'div').toUpperCase(), id: id || '', _text: '', _html: '', value: '', checked: false,
    style: {}, dataset: {}, children: [], _attrs: {}, _listeners: {},
    classList: { _s: new Set(), add(...c) { c.forEach(x => this._s.add(x)); }, remove(...c) { c.forEach(x => this._s.delete(x)); },
      toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); } },
    get textContent() { return this._text; }, set textContent(v) { this._text = String(v == null ? '' : v); },
    get innerHTML() { return this._html; }, set innerHTML(v) { this._html = String(v == null ? '' : v); this.children = []; },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    removeEventListener() {}, dispatchEvent(e) { (this._listeners[e && e.type] || []).forEach(fn => fn(e)); return true; },
    appendChild(c) { this.children.push(c); return c; }, insertAdjacentHTML(p, h) { this._html += h; },
    setAttribute(k, v) { this._attrs[k] = String(v); }, getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
    removeAttribute(k) { delete this._attrs[k]; }, closest() { return null; },
    querySelector() { return makeEl('div'); }, querySelectorAll() { return []; },
    focus() {}, blur() {}, click() {}, scrollTo() {}, remove() {}
  };
}

/* 真实的站点配置（和线上一致，两个入口：一个应用 + 一个控制台） */
const SITE = {
  name: 'fengye', handle: 'fengye', tagline: '', intro: '学习中...', avatar: '',
  nav: [{ key: 'home', label: '首页' }, { key: 'posts', label: '文章' }, { key: 'works', label: '作品' }, { key: 'about', label: '关于' }],
  works: [
    { icon: 'book', title: '四级背单词', desc: '', url: '/cet4/', tag: '', external: false },
    { icon: 'robot', title: 'QQ 机器人', desc: '', url: 'http://agent.fengyefy.cn:8080/', tag: '', external: true }
  ],
  social: [], friends: [], footer: '© fengye', icp: '', updatedAt: 0
};

function run(hostname, href, scheme) {
  const byId = {}, bySel = {};
  const doc = {
    title: '', documentElement: makeEl('html'), head: makeEl('head'), body: makeEl('body'),
    getElementById(id) { return byId[id] || (byId[id] = makeEl('div', id)); },
    querySelector(sel) { if (bySel[sel]) return bySel[sel]; const m = /^#([\w-]+)$/.exec(sel); const el = m ? doc.getElementById(m[1]) : makeEl('div'); bySel[sel] = el; return el; },
    querySelectorAll() { return []; }, createElement(t) { return makeEl(t); }, addEventListener() {}
  };
  const sandbox = {
    document: doc,
    location: { hostname: hostname, href: href, hash: '#/', protocol: scheme || 'http:', search: '' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(SITE) }),
    addEventListener() {}, removeEventListener() {}, scrollTo() {}, requestAnimationFrame(fn) { return 0; },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, confirm: () => true, alert() {},
    console, innerWidth: 1280, innerHeight: 800, navigator: { userAgent: 'node' },
    URLSearchParams, URL
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','public','auth.js'),'utf8'), sandbox, { filename: 'auth.js' });
  vm.runInContext(code, sandbox, { filename: 'index.html' });
  /* 直接调用真实函数，把 SITE 换成线上那份 */
  return vm.runInContext('SITE = ' + JSON.stringify(SITE) + '; worksHtml();', sandbox);
}

console.log('=== 场景 A：用 IP 访问（域名还没解析时的情况）===');
const a = run('192.0.2.1', 'http://192.0.2.1/', 'http:');
for (const m of a.matchAll(/class="work" href="([^"]+)"/g)) console.log('    实际链接 -> ' + m[1]);
check('控制台链接被改写成本机 IP + 8080（能直达面板）',
  a.includes('http://192.0.2.1:8080/'),
  a.match(/href="[^"]*"/g)?.join(' '));
check('规则：只换主机名，端口 8080 原样保留', /http:\/\/192\.0\.2\.1:8080\//.test(a));
check('/cet4/ 相对链接不动', /href="\/cet4\/"/.test(a));
/* 这是曾经的真实事故：链接写成不带端口的 agent.fengyefy.cn 时，
   改写后端口丢失变成 http://<IP>/，跑到个人网站去了 —— 用户报的就是「入口不可用」 */
check('没有出现丢端口的主站链接（曾经的事故）', !/href="http:\/\/192\.0\.2\.1\/"/.test(a));

console.log('');
console.log('=== 场景 B：备案后用域名访问 ===');
const b = run('fengyefy.cn', 'http://fengyefy.cn/', 'http:');
for (const m of b.matchAll(/class="work" href="([^"]+)"/g)) console.log('    实际链接 -> ' + m[1]);
check('域名访问时不改写', b.includes('http://agent.fengyefy.cn:8080/'));
check('没有把域名换成 IP', !/192\.0\.2\.1/.test(b));

console.log('');
console.log('===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
process.exit(fail ? 1 : 0);
