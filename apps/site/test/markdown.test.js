/* Markdown 渲染器测试
 *
 * 从 public/index.html 抽出真实的 md() / esc() 求值，覆盖之前踩过的坑：
 * 代码块含空行、行内代码被二次格式化、危险协议、XSS 转义等。
 *
 * 用法: node test/markdown.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const HTML = path.join(ROOT, 'public', 'index.html');

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

if (!fs.existsSync(HTML)) { console.log('  SKIP  public/index.html 不存在'); process.exit(0); }
const html = require('./page-source')(HTML);

// 精确抽取：esc 是单行箭头函数，md 是普通函数（用花括号配平取出完整函数体）
function extractFn(src, name) {
  const re = new RegExp('function\\s+' + name + '\\s*\\([^)]*\\)\\s*\\{');
  const m = re.exec(src);
  if (!m) return null;
  let i = m.index + m[0].length - 1, depth = 0, inStr = null, inRe = false, prev = '';
  for (; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (inRe) { if (c === '\\') { i++; continue; } if (c === '/') inRe = false; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '/' && prev === '(' ) { inRe = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(m.index, i + 1); }
    prev = c;
  }
  return null;
}
function extractEsc(src) {
  const m = /const\s+esc\s*=\s*[\s\S]*?;\n/.exec(src);
  return m ? m[0] : null;
}

const escSrc = extractEsc(html);
const mdSrc = extractFn(html, 'md');
if (!escSrc || !mdSrc) {
  console.log('  FAIL  无法定位渲染器代码段 (esc=' + !!escSrc + ' md=' + !!mdSrc + ')');
  process.exit(1);
}
const seg = escSrc + '\n' + mdSrc;
const ctx = { console };
vm.createContext(ctx);
// 注意：const 声明不会挂到 vm 的全局对象上（只有 function 声明会），
// 所以 esc 需要显式导出，否则 ctx.esc 是 undefined。
vm.runInContext(seg + '\n;globalThis.__esc = esc;', ctx);
const md = ctx.md;
const esc = ctx.__esc;
if (typeof md !== 'function' || typeof esc !== 'function') {
  console.log('  FAIL  未能取到 md()/esc()  (md=' + typeof md + ' esc=' + typeof esc + ')');
  process.exit(1);
}
console.log('  (已抽取 ' + seg.length + ' 字符的渲染代码)\n');

console.log('[1] 基础语法');
check('标题 # -> h2', md('# 标题') === '<h2>标题</h2>', md('# 标题'));
check('标题 ## -> h2', /<h2>标题<\/h2>/.test(md('## 标题')));
check('标题 ### -> h3', /<h3>标题<\/h3>/.test(md('### 标题')));
check('加粗', /<strong>x<\/strong>/.test(md('**x**')), md('**x**'));
check('斜体', /<em>x<\/em>/.test(md('*x*')), md('*x*'));
check('段落', md('一段话') === '<p>一段话</p>', md('一段话'));
check('引用', /<blockquote>引/.test(md('> 引用')), md('> 引用'));
check('无序列表', /<ul><li>a<\/li><li>b<\/li><\/ul>/.test(md('- a\n- b')), md('- a\n- b'));
check('有序列表', /<ol><li>a<\/li><li>b<\/li><\/ol>/.test(md('1. a\n2. b')), md('1. a\n2. b'));
check('段落内换行 -> <br>', /<br>/.test(md('第一行\n第二行')));
check('空输入不报错', md('') === '' && md(null) === '' && md(undefined) === '');

console.log('\n[2] 代码块（之前的坑：含空行会被切碎）');
let r = md('```js\nfunction a() {\n  return 1;\n}\n```');
check('基本代码块', /<pre><code>/.test(r) && r.indexOf('function a()') >= 0, r);
r = md('```\nline1\n\nline2\n\nline3\n```');
check('★ 代码块中的空行被保留', r.indexOf('line1') >= 0 && r.indexOf('line2') >= 0 && r.indexOf('line3') >= 0 && (r.match(/<pre>/g) || []).length === 1, r);
check('★ 代码块不被拆成多段', (r.match(/<pre>/g) || []).length === 1 && (r.match(/<p>/g) || []).length === 0, r);
r = md('```\n<script>alert(1)</script>\n```');
check('代码块内容被转义', r.indexOf('&lt;script&gt;') >= 0 && r.indexOf('<script>') < 0, r);
r = md('```\nconst s = "a<b>&c";\n```');
check('尖括号与 & 被转义', r.indexOf('&lt;b&gt;') >= 0 && r.indexOf('&amp;') >= 0, r);

console.log('\n[3] 行内代码（之前的坑：内容被二次格式化）');
r = md('`a**b**c`');
check('★ 行内代码里的 ** 不被当作加粗', r.indexOf('<strong>') < 0 && /<code>a\*\*b\*\*c<\/code>/.test(r), r);
r = md('`[x](http://y)`');
check('★ 行内代码里的链接不被解析', r.indexOf('<a ') < 0 && r.indexOf('<code>') >= 0, r);
r = md('`<div>`');
check('行内代码内容被转义', r.indexOf('&lt;div&gt;') >= 0, r);
r = md('普通 `code` 普通');
check('行内代码嵌在段落里', /<p>普通 <code>code<\/code> 普通<\/p>/.test(r), r);

console.log('\n[4] 链接与图片');
r = md('[文字](https://example.com/)');
check('https 链接', /<a href="https:\/\/example\.com\/" target="_blank" rel="noopener">文字<\/a>/.test(r), r);
r = md('[文字](http://example.com/)');
check('http 链接', r.indexOf('href="http://example.com/"') >= 0, r);
r = md('[文字](/cet4/)');
check('★ 站内相对链接可用', r.indexOf('href="/cet4/"') >= 0, r);
r = md('[文字](javascript:alert(1))');
check('★ javascript: 链接被拒绝', r.indexOf('<a ') < 0, r);
r = md('![说明](https://x.com/a.png)');
check('图片', /<img src="https:\/\/x\.com\/a\.png" alt="说明">/.test(r), r);
r = md('![说明](javascript:alert(1))');
check('★ javascript: 图片被拒绝', r.indexOf('<img') < 0, r);

console.log('\n[5] XSS 转义（文章内容由管理员撰写，但仍不能允许注入）');
r = md('<script>alert(1)</script>');
check('裸 script 被转义', r.indexOf('<script>') < 0 && r.indexOf('&lt;script&gt;') >= 0, r);
r = md('<img src=x onerror=alert(1)>');
check('onerror 被转义', r.indexOf('onerror=alert') < 0 || r.indexOf('&lt;img') >= 0, r);
r = md('**<b>x</b>**');
check('加粗内的标签被转义', r.indexOf('<b>') < 0 && r.indexOf('&lt;b&gt;') >= 0, r);
r = md('[x](https://a.com/"onmouseover="alert(1))');
check('★ URL 里的引号不能逃逸出属性', (r.match(/"/g) || []).length === (r.match(/&quot;/g) || []).length + 6 || r.indexOf('onmouseover="alert') < 0, r);
check('esc() 基本正确', esc('<a href="x">&\'') === '&lt;a href=&quot;x&quot;&gt;&amp;&#39;', esc('<a href="x">&\''));

console.log('\n[6] 混合与边界');
r = md('# 标题\n\n段落\n\n```\ncode\n\nmore\n```\n\n> 引用\n\n- 列表');
check('多块混合渲染', /<h2>/.test(r) && /<p>/.test(r) && /<pre>/.test(r) && /<blockquote>/.test(r) && /<ul>/.test(r), r.slice(0, 200));
check('★ 占位符全部还原（不留 \\u0000）', r.indexOf('\u0000') < 0, JSON.stringify(r.slice(0, 120)));
r = md('```未闭合的代码块');
check('未闭合代码块不崩溃', typeof r === 'string' && r.length > 0, r);
r = md('**未闭合加粗');
check('未闭合强调不崩溃', typeof r === 'string', r);
r = md('a'.repeat(5000));
check('超长输入不崩溃', r.length > 5000);

console.log('\n[7] 不靠空行也要正确分段（用户就是这么写的）');
/* 这三条都是真实踩过的坑：按空行切块时，标题会吞掉正文、列表会丢掉正文、引用完全不生效 */
r = md('# 标题\n正文一段。');
check('★ 标题紧贴正文，正文不会被吞进标题',
  r === '<h2>标题</h2><p>正文一段。</p>', r);
r = md('## 二级标题\n正文。');
check('二级标题同理', r === '<h2>二级标题</h2><p>正文。</p>', r);
r = md('### 三级标题\n正文。');
check('三级标题同理', r === '<h3>三级标题</h3><p>正文。</p>', r);

r = md('正文\n> 引用内容');
check('★ 正文后紧跟引用，引用要真的生效（而不是显示成字面的 >）',
  r === '<p>正文</p><blockquote>引用内容</blockquote>', r);

r = md('正文\n- 一\n- 二');
check('★ 正文紧挨无序列表，正文那一行不能被整行丢掉',
  r === '<p>正文</p><ul><li>一</li><li>二</li></ul>', r);
r = md('正文\n1. 一\n2. 二');
check('正文紧挨有序列表同理', r === '<p>正文</p><ol><li>一</li><li>二</li></ol>', r);

r = md('正文\n```\ncode\n```\n后面');
check('正文夹着代码块，前后两段都还在',
  r === '<p>正文</p><pre><code>code</code></pre><p>后面</p>', r);
r = md('# 标题\n\n正文\n- 列表\n\n> 引用\n\n结尾');
check('多种块混排且不靠空行也分得开',
  r === '<h2>标题</h2><p>正文</p><ul><li>列表</li></ul><blockquote>引用</blockquote><p>结尾</p>', r);

r = md('第一行\n第二行');
check('同一段内的换行仍然是 <br>（没有被拆成两段）',
  r === '<p>第一行<br>第二行</p>', r);
r = md('#没有空格的井号\n\n正文');
check('# 后面必须有空格才算标题（避免误伤 #话题 这种写法）',
  r.indexOf('<h2>') < 0 && r.indexOf('<p>#没有空格的井号</p>') === 0, r);

console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
process.exit(fail ? 1 : 0);
