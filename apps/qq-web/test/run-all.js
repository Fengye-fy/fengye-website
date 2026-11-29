// QQ 页静态检查：node apps/qq-web/test/run-all.js（部署前会跑）
// 页面是纯静态的（nginx 直出），后端逻辑的测试在 apps/qq-agent/test/test-qqweb.mjs。
// 这里守住几件容易悄悄坏掉的事：体积预算、不引第三方资源、只调 /api/qq/、引用的文件都在。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PUB = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
let pass = 0;
let fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log(`  ok    ${name}`); } catch (e) { fail++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const html = read('index.html');
const js = read('app.js');
const css = read('style.css');

check('页面引用的本地文件都存在', () => {
  for (const ref of html.match(/(?:src|href)="\.\/[^"]+"/g) || []) {
    const file = ref.replace(/^(?:src|href)="\.\//, '').replace(/"$/, '');
    assert(fs.existsSync(path.join(PUB, file)), `缺 ${file}`);
  }
  assert(html.includes('/shared/tokens.css'), '要用全站共用的配色');
});

check('体积预算：页面三件压缩后合计 < 12 KB（小带宽）', () => {
  const gz = [html, js, css].reduce((n, s) => n + zlib.gzipSync(s, { level: 9 }).length, 0);
  assert(gz < 12 * 1024, `现在 ${gz} 字节`);
});

check('不引第三方资源（字体、CDN、统计都不要）', () => {
  const urls = (html + js + css).match(/https?:\/\/[^\s'"`)]+/g) || [];
  const bad = urls.filter((u) => !u.startsWith('https://fengyefy.cn/'));
  assert(!bad.length, `外部地址：${bad.join(', ')}`);
});

check('只调 QQ 页自己的接口 /api/qq/*', () => {
  const calls = js.match(/['"`]\/api\/[^'"`$?]*/g) || [];
  assert(calls.length >= 4, `找到的接口太少：${calls}`);
  const bad = calls.filter((c) => !c.slice(1).startsWith('/api/qq/'));
  assert(!bad.length, `不该调：${bad.join(', ')}`);
});

check('消息内容一律转义后再进 HTML', () => {
  // plainOf 拼的是纯文本（用的地方再转义），不算
  const code = js.split('\n').filter((l) => !l.startsWith('const plainOf =')).join('\n');
  assert(/esc\(plainOf\(/.test(js), 'plainOf 的结果要转义后再用');
  for (const field of ['p.v', 'm.name', 'c.name', 'c.preview']) {
    const raw = new RegExp(`\\$\\{${field.replace('.', '\\.')}\\}`);
    assert(!raw.test(code), `${field} 没转义就拼进了 HTML`);
  }
});

check('「仅文字」模式下不生成任何 <img>', () => {
  assert(/if \(st\.textOnly \|\| p\.s\) return `<span class="chip"/.test(js), '仅文字/表情包应先显示成标签');
});

check('登录过期整页去登录（不在 fetch 里跟着跨域重定向）', () => {
  assert(js.includes("redirect: 'manual'") && js.includes('opaqueredirect'), '没处理登录过期');
});

console.log(fail ? `\n通过 ${pass} 项，失败 ${fail} 项` : `\n全部通过：通过 ${pass} 项`);
process.exit(fail ? 1 : 0);
