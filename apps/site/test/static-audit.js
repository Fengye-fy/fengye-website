/* 静态审计
 *
 * 补 DOM 桩的盲区：桩会为任何选择器自动造元素，所以 `$('#拼错的id')` 在冒烟测试里
 * 永远不报错，但真实浏览器里是 null，`.textContent = x` 直接抛异常 —— 整页白屏。
 * 这里做纯静态检查，把这类问题在部署前拦住。
 *
 * 检查项：
 *   1. 页面引用的每个 #id 是否真的存在（HTML 静态标签 + JS 字符串里的动态模板）
 *   2. HTML 里有没有重复 id
 *   3. CSS 大括号是否配平
 *   4. CSS 用到的 var(--x) 是否都有定义
 *   5. 关键结构标签是否闭合
 *   6. 有没有残留的构建占位符
 *
 * 用法: node test/static-audit.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HTML = path.join(ROOT, 'public', 'index.html');

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

if (!fs.existsSync(HTML)) { console.log('  SKIP  public/index.html 不存在'); process.exit(0); }
const html = require('./page-source')(HTML);

/* 分隔 HTML 与脚本区：把 <script> 内容单独拿出来 */
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const scriptText = scripts.join('\n');
const styleBlocks = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => m[1]);
const css = styleBlocks.join('\n');

console.log('[1] 页面引用的 #id 是否都存在');

/* 全文件范围内收集 id 定义：静态标签 + JS 模板字符串里拼的 */
const definedIds = new Set();
for (const m of html.matchAll(/\bid=["']([\w-]+)["']/g)) definedIds.add(m[1]);

/* 收集脚本里所有 $('#xxx') / querySelector('#xxx') 的引用 */
const refIds = new Set();
for (const m of scriptText.matchAll(/\$\(\s*['"]#([\w-]+)['"]\s*\)/g)) refIds.add(m[1]);
for (const m of scriptText.matchAll(/getElementById\(\s*['"]([\w-]+)['"]\s*\)/g)) refIds.add(m[1]);
for (const m of scriptText.matchAll(/querySelector\(\s*['"]#([\w-]+)['"]\s*\)/g)) refIds.add(m[1]);

const missing = [...refIds].filter(id => !definedIds.has(id));
check('脚本引用的 ' + refIds.size + ' 个 id 全部有定义', missing.length === 0,
  '缺失: ' + missing.join(', '));
if (missing.length) {
  console.log('        以下 id 在页面里找不到，真实浏览器中会是 null：');
  missing.forEach(id => console.log('          #' + id));
}

console.log('\n[2] 重复 id');
const idCount = {};
for (const m of html.matchAll(/\bid=["']([\w-]+)["']/g)) idCount[m[1]] = (idCount[m[1]] || 0) + 1;
/* JS 模板里同一段字符串出现一次是正常的；这里只看静态 HTML 部分的重复 */
const staticPart = html.replace(/<script>[\s\S]*?<\/script>/g, '');
const staticIds = {};
for (const m of staticPart.matchAll(/\bid=["']([\w-]+)["']/g)) staticIds[m[1]] = (staticIds[m[1]] || 0) + 1;
const dupStatic = Object.keys(staticIds).filter(k => staticIds[k] > 1);
check('静态 HTML 里没有重复 id', dupStatic.length === 0, '重复: ' + dupStatic.join(', '));

console.log('\n[3] CSS 大括号配平');
let depth = 0, unbalanced = false;
for (const ch of css) { if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth < 0) { unbalanced = true; break; } } }
check('大括号配平', depth === 0 && !unbalanced, 'depth=' + depth + ' unbalanced=' + unbalanced);
check('CSS 非空', css.length > 1000, 'len=' + css.length);

console.log('\n[4] CSS 变量：用到的都有定义');
const definedVars = new Set();
for (const m of css.matchAll(/(^|[\s;{])(--[\w-]+)\s*:/g)) definedVars.add(m[2]);
const usedVars = new Set();
for (const m of css.matchAll(/var\(\s*(--[\w-]+)/g)) usedVars.add(m[1]);
/* JS 内联样式里也可能用 var() */
for (const m of scriptText.matchAll(/var\(\s*(--[\w-]+)/g)) usedVars.add(m[1]);
const undefVars = [...usedVars].filter(v => !definedVars.has(v));
check('用到的 ' + usedVars.size + ' 个 CSS 变量都有定义', undefVars.length === 0,
  '未定义: ' + undefVars.join(', '));
check('定义了 ' + definedVars.size + ' 个变量', definedVars.size > 10, definedVars.size);

console.log('\n[5] 关键结构标签闭合');
const pairs = [['html', 'html'], ['head', 'head'], ['body', 'body'], ['style', 'style'], ['script', 'script']];
for (const [tag] of pairs) {
  const open = (html.match(new RegExp('<' + tag + '[\\s>]', 'g')) || []).length;
  const close = (html.match(new RegExp('</' + tag + '>', 'g')) || []).length;
  check('<' + tag + '> 开闭匹配 (' + open + '/' + close + ')', open === close, open + ' vs ' + close);
}
const openDiv = (html.match(/<div[\s>]/g) || []).length;
const closeDiv = (html.match(/<\/div>/g) || []).length;
check('静态 div 数量合理（模板字符串里的不算）', Math.abs(openDiv - closeDiv) <= 40, openDiv + ' vs ' + closeDiv);

console.log('\n[6] 构建占位符与遗留物');
check('没有未替换的 __WORDS_DATA__ 占位符', html.indexOf('__WORDS_DATA__') < 0);
check('没有未替换的通用占位符', !/__[A-Z_]{4,}__/.test(html));
check('没有遗留的 console.log 调试语句', (scriptText.match(/console\.log\(/g) || []).length === 0,
  'count=' + (scriptText.match(/console\.log\(/g) || []).length);
check('没有 debugger 语句', scriptText.indexOf('debugger') < 0);

console.log('\n[7] 元信息与站点标识');
check('有 charset 声明', /<meta charset=/i.test(html));
check('有 viewport 声明', /name="viewport"/i.test(html));
check('有 lang 属性', /<html[^>]+lang=/i.test(html));
check('有 og:title', /property="og:title"/i.test(html));
check('有 RSS 自动发现链接', /application\/rss\+xml/.test(html));
check('有 favicon', /rel="icon"/i.test(html));

console.log('\n[8] 资源引用全部为站内相对路径（不依赖外部 CDN，断网也能开）');
// 页脚备案号按规定要链到工信部，是跳转不是资源依赖
const extRes = [...html.matchAll(/(?:src|href)=["'](https?:\/\/[^"']+)["']/g)].map(m => m[1])
  .filter(u => !/^https:\/\/beian\.miit\.gov\.cn\//.test(u));
check('没有外部脚本/样式依赖', extRes.length === 0, extRes.join(', '));

console.log('\n[9] 后台表单控件必须真的被 CSS 覆盖（这类问题测试原本抓不到）');
/* 踩过的坑：输入框样式一度只写在 `.modal input` 下，只覆盖弹窗；
   而后台表单是在 `.card` 里，于是**一条都没命中** —— 输入框退回浏览器默认宽度、
   <label> 是行内元素挤在输入框左边、<button> 跟着行内流乱跑。
   表现是「后台很难看」，但根因在选择器没匹配上，改视觉参数永远改不好。
   所以这里直接断言 .card 作用域下确实写了 input / textarea / label 的规则。 */
const hasCardControl = /\.card[^{}]*\b(input|textarea|select)\b/.test(css);
const hasCardLabel = /\.card[^{}]*\blabel\b/.test(css);
check('CSS 覆盖了 .card 里的输入控件（input/textarea/select）', hasCardControl,
  '缺少 .card 作用域的控件规则 —— 后台表单会退回浏览器默认样式');
check('CSS 覆盖了 .card 里的 label', hasCardLabel);
/* 反向断言：后台用到的这些 id 必须都出现在 .card 的表单里（防止以后被挪走又没样式） */
const adminIds = ['sName', 'sTagline', 'sIntro', 'sAvatar', 'sFooter', 'sIcp', 'sWorks'];
const missingInAdmin = adminIds.filter(id => !new RegExp('<input id="' + id + '"|<textarea id="' + id + '"').test(html));
check('后台 ' + adminIds.length + ' 个表单字段都还在', missingInAdmin.length === 0, '缺失: ' + missingInAdmin.join(', '));

console.log('\n[10] 顶栏不能透明地浮在正文上');
/* 真实反馈过的问题：顶栏背景透明又钉在屏幕上时，向下滚动它会**浮在正文上面**，
   正文从图标和导航底下穿过去。2026-11 改版后顶栏是 sticky 细条：
   没滚动时透明（首屏线场从底下透出来），一旦滚动（body.scrolled）就必须有底色和分隔线；
   往下滚时整条收起（body.hd-hide）。这里把这条约束固化下来。 */
const ruleOf = sel => {
  const m = css.match(new RegExp('(^|\\})\\s*' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  return m ? m[2] : null;
};
const scrolledHeader = ruleOf('body.scrolled header');
check('存在 body.scrolled header 规则', !!scrolledHeader);
check('滚动后顶栏有底色（不是透明）',
  !!scrolledHeader && /background\s*:/.test(scrolledHeader) && !/background\s*:\s*transparent/.test(scrolledHeader), scrolledHeader);
check('滚动后顶栏有分隔线', !!scrolledHeader && /border-bottom-color\s*:\s*var\(--line\)/.test(scrolledHeader), scrolledHeader);
check('下滚收起顶栏的规则存在', !!ruleOf('body.hd-hide header'));
check('不再残留首屏悬浮导航（body.home nav）', !ruleOf('body.home nav'));
check('不再残留 .rolled 相关规则（旧方案已废弃）', css.indexOf('.rolled') < 0);
check('脚本里不再有旧的 rolled 滚动状态', scriptText.indexOf('classList.toggle(\'rolled\'') < 0);

console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
process.exit(fail ? 1 : 0);
