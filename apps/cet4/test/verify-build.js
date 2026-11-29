/* 构建产物校验：词库完整性 + 内联脚本语法 + 关键修复是否落地
 * 用法: node test/verify-build.js
 */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = path.join(__dirname, '..');
const built = path.join(ROOT, 'public', 'index.html');
const standalone = path.join(ROOT, 'CET4背单词.html');
const wordsFile = path.join(ROOT, 'src', 'cet4_words.json');

let pass = 0, fail = 0, skip = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };
const skipCheck = n => { skip++; console.log('  SKIP  ' + n); };

const html = require('./page-source')(built);

// 最小部署包不含 src（只为重建用），此时跳过与源词库比对的项，不算失败
const hasSource = fs.existsSync(wordsFile);
const src = hasSource ? JSON.parse(fs.readFileSync(wordsFile, 'utf8')) : null;

console.log('[1] 产物一致性');
if (fs.existsSync(standalone)) {
    check('在线版展开本地资源后与单机版一致',
        Buffer.from(html).equals(fs.readFileSync(standalone)));
} else {
    skipCheck('单机版 CET4背单词.html 未随包部署（最小包不含，属正常）');
}

console.log('\n[2] 词库完整性');
const m = html.match(/const BUILTIN_WORDS=(\[[\s\S]*?\]);<\/script>/);
check('能提取到内嵌内置词库数组', !!m);
if (m) {
  let arr = null;
  try { arr = JSON.parse(m[1]); } catch (e) { check('WORDS 是合法 JSON', false, e.message); }
  if (arr) {
    check('WORDS 是合法 JSON', true);
    if (hasSource) {
      check('单词数量与源文件一致 (' + src.length + ')', arr.length === src.length, 'built=' + arr.length);
      check('词表内容与源文件完全一致',
        arr.map(x => x.w).sort().join(',') === src.map(x => x.w).sort().join(','));
    } else {
      console.log('        内嵌词数: ' + arr.length);
      skipCheck('与源词库逐词比对（src 未部署）');
    }
    check('每个词条都有词形与释义',
      arr.every(x => x && typeof x.w === 'string' && x.w && Array.isArray(x.t) && x.t.length > 0));
    check('无重复词条', new Set(arr.map(x => x.w)).size === arr.length);
  }
}

console.log('\n[3] 内联脚本语法');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]);
check('找到 4 个脚本块（主题、词库、同步、应用）', scripts.length === 4, 'count=' + scripts.length);
scripts.forEach((code, i) => {
  try { new vm.Script(code); check('脚本块 #' + (i + 1) + ' 语法正确', true); }
  catch (e) { check('脚本块 #' + (i + 1) + ' 语法正确', false, e.message); }
});

console.log('\n[4] 本次修复是否落地');
check('同步不再把令牌放进 URL (sendBeacon 已移除)', !/navigator\.sendBeacon/.test(html));
check('使用 keepalive fetch 兜底同步', /keepalive:true/.test(html));
check('settings.u 在修改目标时写入', /settings\.u=Date\.now\(\)/.test(html));
check('initDB 归一化 settings.u', /typeof d\.settings\.u!=='number'/.test(html));
check('401 会清理令牌并回到登录页', /登录状态已失效/.test(html));
check('退出登录复用 dropToken', /function dropToken/.test(html));
check('单机存档迁移后被消费（避免串号）', /removeItem\('cet4_v1'\)/.test(html));
check('清空记录保留偏好设置', /settings:db\.settings/.test(html));

console.log('\n[5] 词库导入通道与可自定义标题');
check('内置词库与可切换词库分离 (BUILTIN_WORDS)', /const BUILTIN_WORDS=/.test(html));
check('词库切换与索引重建 (applyLexicon)', /function applyLexicon/.test(html));
check('条目归一化（兼容多种字段名）', /function normEntry/.test(html));
check('文本/JSON 双格式解析', /function parseWordSet/.test(html));
check('导入落库 (importLexicon)', /function importLexicon/.test(html));
check('UI: 导入文件按钮', /id="btnImportLex"/.test(html));
check('UI: 粘贴文本导入', /id="btnDoImport"/.test(html));
check('UI: 词库列表与切换', /data-lex=/.test(html) && /data-del=/.test(html));
check('UI: 应用名称输入框', /id="titleInput"/.test(html));
check('标题不再硬编码为「四级背单词」', !/四级背单词/.test(html));
check('会话快照词表引用（切库不错位）', /W:WORDS,M:WMAP,lex:curLex/.test(html));
check('会话开始时记录词库名', /sess=newSess\(/.test(html));

function sz(p) { return fs.existsSync(p) ? (fs.statSync(p).size / 1024).toFixed(1) + ' KB' : '(未部署)'; }
console.log('\n产物: ' + sz(built) + '  |  词库源: ' + sz(wordsFile));
console.log('===== 通过 ' + pass + ' / 跳过 ' + skip + ' / 失败 ' + fail + ' =====');
process.exit(fail ? 1 : 0);
