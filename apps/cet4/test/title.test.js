/* 自定义标题逻辑测试
 *
 * 从 src/app_template.html 抽出真实的 appTitle / renderTitle 求值，
 * 用最小 DOM 桩验证：三个位置（顶部 h1、登录页 h2、浏览器标签）是否都被改到，
 * 以及「登录页应该显示缓存标题」这个修复是否成立。
 *
 * 用法: node test/title.test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const tpl = path.join(ROOT, 'src', 'app_template.html');

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

if (!fs.existsSync(tpl)) {
  console.log('  SKIP  src/app_template.html 不存在（最小部署包），跳过标题测试');
  console.log('===== 通过 0 / 跳过 1 / 失败 0 =====');
  process.exit(0);
}

const html = fs.readFileSync(tpl, 'utf8');

// 抽取 appTitle / renderTitle 所在代码段
const s1 = html.indexOf("const TITLE_CACHE=");
const s2 = html.indexOf('function renderHeader()');
if (s1 < 0 || s2 < 0 || s2 <= s1) {
  console.log('  FAIL  无法定位标题相关代码段');
  process.exit(1);
}
const code = html.slice(s1, s2);

/* ---------- 最小 DOM 桩 ---------- */
function makeEnv() {
  const els = {};
  ['brandTitle', 'loginTitle', 'titlePreview'].forEach(id => { els[id] = { id, textContent: '' }; });
  const store = {};
  const doc = { title: '' };
  const env = {
    db: null,
    $: id => els[id] || null,
    document: doc,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    els, store, doc
  };
  vm.createContext(env);
  vm.runInContext(code, env);
  return env;
}

console.log('  (已从模板抽取 ' + code.length + ' 字符的标题逻辑)');

console.log('\n[1] 默认标题');
let e = makeEnv();
check('db 为 null 时回退到「背单词」', e.appTitle() === '背单词', e.appTitle());
e.renderTitle();
check('顶部 h1 被设置为「背单词」', e.els.brandTitle.textContent === '背单词', e.els.brandTitle.textContent);
check('登录页 h2 被设置为「背单词」', e.els.loginTitle.textContent === '背单词', e.els.loginTitle.textContent);
check('浏览器标签标题被设置', e.doc.title === '背单词', e.doc.title);
check('预览文字被设置', e.els.titlePreview.textContent === '背单词', e.els.titlePreview.textContent);

console.log('\n[2] 自定义标题（db 里有值）');
e = makeEnv();
e.db = { settings: { title: '我的单词本', tu: 1 } };
e.renderTitle();
check('顶部 h1 = 自定义标题', e.els.brandTitle.textContent === '我的单词本', e.els.brandTitle.textContent);
check('登录页 h2 = 自定义标题', e.els.loginTitle.textContent === '我的单词本', e.els.loginTitle.textContent);
check('浏览器标签 = 自定义标题', e.doc.title === '我的单词本', e.doc.title);
check('预览 = 自定义标题', e.els.titlePreview.textContent === '我的单词本', e.els.titlePreview.textContent);
check('标题已写入本机缓存', e.store[TITLE_CACHE_KEY(e)] === '我的单词本', JSON.stringify(e.store));

console.log('\n[3] 登录页应显示缓存标题（本次修复点）');
e = makeEnv();
e.db = { settings: { title: '考研词汇', tu: 1 } };
e.renderTitle();                       // 已登录时渲染一次 -> 写入缓存
e.db = null;                           // 模拟「回到登录页 / db 尚未加载」
e.renderTitle();
check('db 为空时仍显示缓存标题，而不是回退默认', e.els.loginTitle.textContent === '考研词汇',
  e.els.loginTitle.textContent);
check('此时 appTitle() 也返回缓存标题', e.appTitle() === '考研词汇', e.appTitle());

console.log('\n[4] 边界');
e = makeEnv();
e.db = { settings: { title: '', tu: 1 } };
e.renderTitle();
check('空字符串标题回退到默认', e.els.brandTitle.textContent === '背单词', e.els.brandTitle.textContent);
check('空标题不污染缓存', !e.store[TITLE_CACHE_KEY(e)], JSON.stringify(e.store));

e = makeEnv();
e.db = { settings: {} };
e.renderTitle();
check('settings 缺少 title 字段不报错', e.els.brandTitle.textContent === '背单词', e.els.brandTitle.textContent);

e = makeEnv();
e.db = { settings: { title: 'x' } };
e.renderTitle();
e.renderTitle();
check('重复渲染幂等', e.els.brandTitle.textContent === 'x' && e.doc.title === 'x');

e = makeEnv();
e.db = { settings: { title: '  两端有空格  ' } };
check('原样返回值（trim 由输入框处理）', typeof e.appTitle() === 'string');

console.log('\n[5] 缓存键名与产物一致性');
const built = path.join(ROOT, 'public', 'index.html');
if (fs.existsSync(built)) {
  const b = fs.readFileSync(built, 'utf8');
  check('产物含 brandTitle', /id="brandTitle"/.test(b));
  check('产物含 loginTitle', /id="loginTitle"/.test(b));
  check('产物含 titlePreview', /id="titlePreview"/.test(b));
  check('产物不含硬编码「四级背单词」', !/四级背单词/.test(b));
  check('产物在启动时先渲染标题', /renderTitle\(\);\s*\n\s*const forceLocal/.test(b));
}

function TITLE_CACHE_KEY(env) {
  // 从抽取到的代码里读出实际使用的键名，避免测试写死
  const m = code.match(/const TITLE_CACHE='([^']+)'/);
  return m ? m[1] : 'words_title_v1';
}

console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
process.exit(fail ? 1 : 0);
