/* 提取 public/index.html 里的内联 SVG 常量并逐个做严格 XML 校验。
   为什么要单独做：DOM 桩只执行 JS 逻辑，不会解析 SVG。
   内联 SVG 少一个闭合标签，浏览器里就是图标不显示甚至整块布局错乱，
   而所有现有测试都发现不了。 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = require('./page-source')(path.join(__dirname, '..', 'public', 'index.html'));
const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).pop();

const start = code.indexOf('const MARK_SVG');
// 结束锚点用一个稳定的代码行，而不是注释横幅 —— 横幅样式改过一次就把它弄失效了
const end = code.indexOf('const $=');
if (start < 0 || end < 0 || end < start) { console.log('FAIL 找不到常量区'); process.exit(1); }

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(code.slice(start, end) + '\nglobalThis.OUT={MARK_SVG:MARK_SVG,ICO_SUN:ICO_SUN,ICO_MOON:ICO_MOON,ICO:ICO};', sandbox);
const { MARK_SVG, ICO_SUN, ICO_MOON, ICO } = sandbox.OUT;

const items = [['MARK_SVG', MARK_SVG], ['ICO_SUN', ICO_SUN], ['ICO_MOON', ICO_MOON]];
for (const k of Object.keys(ICO)) items.push(['ICO.' + k, ICO[k]]);

const out = [];
let bad = 0;
for (const [name, s] of items) {
  const probs = [];
  if (!/^<svg[\s>]/.test(s)) probs.push('不是以 <svg 开头');
  if (!/<\/svg>$/.test(s)) probs.push('不是以 </svg> 结尾');
  // 标签配平：统计开标签与闭标签
  const opens = (s.match(/<(?!\/)[a-zA-Z][\w:-]*/g) || []).length;
  const closes = (s.match(/<\/[a-zA-Z][\w:-]*>/g) || []).length;
  const selfClose = (s.match(/\/>/g) || []).length;
  if (opens !== closes + selfClose) probs.push('标签不配平: 开=' + opens + ' 闭=' + closes + ' 自闭=' + selfClose);
  // 引号配平
  const dq = (s.match(/"/g) || []).length;
  if (dq % 2 !== 0) probs.push('双引号数量为奇数: ' + dq);
  // 属性必须有值且带引号（JS 拼接最容易在这儿出错）
  if (/[a-zA-Z-]+=\s*[^"'\s>]/.test(s)) probs.push('有无引号属性值');
  if (probs.length) { bad++; out.push('  [FAIL] ' + name.padEnd(10) + probs.join('; ')); }
  else out.push('  [OK]   ' + name.padEnd(10) + '标签配平 ' + opens + ' 个, 长度 ' + s.length);
  fs.writeFileSync(path.join(require('os').tmpdir(), 'svg_' + name.replace('.', '_') + '.svg'), s, 'utf8');
}
console.log(out.join('\n'));
console.log('\n共 ' + items.length + ' 个内联 SVG，异常 ' + bad + ' 个');
process.exit(bad ? 1 : 0);
