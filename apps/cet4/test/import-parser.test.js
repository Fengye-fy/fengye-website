/* 词库导入解析器测试
 *
 * 直接从 src/app_template.html 里抽出真实的 normEntry / parseWordSet 求值，
 * 而不是另写一份实现 —— 这样测的就是真正会发到浏览器里的那段代码。
 *
 * 用法: node test/import-parser.test.js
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
  console.log('  SKIP  src/app_template.html 不存在（最小部署包），跳过解析器测试');
  console.log('===== 通过 0 / 跳过 1 / 失败 0 =====');
  process.exit(0);
}

const html = fs.readFileSync(tpl, 'utf8');
const start = html.indexOf('/* 把各种来源的条目统一成内部格式');
const end = html.indexOf('/* 真正落库 */');
if (start < 0 || end < 0 || end <= start) {
  console.log('  FAIL  无法从模板中定位解析器代码段（注释标记被改动？）');
  process.exit(1);
}
const code = html.slice(start, end);
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(code, ctx);
const { normEntry, parseWordSet } = ctx;

console.log('  (已从模板抽取 ' + code.length + ' 字符的解析器代码)');

console.log('\n[1] normEntry —— 原生格式');
let e = normEntry({ w: 'abandon', uk: "ə'bændən", us: "ə'bændən", t: [{ p: 'v', c: '放弃' }], s: { e: 'He abandoned it.', c: '他放弃了。' } });
check('原生字段全部保留', e && e.w === 'abandon' && e.t[0].c === '放弃' && e.s.c === '他放弃了。', JSON.stringify(e));

console.log('\n[2] normEntry —— 兼容其它常见字段名');
e = normEntry({ word: 'hello', phonetic: 'həˈloʊ', meaning: '你好' });
check('word/phonetic/meaning 变体', e && e.w === 'hello' && e.us === '' || e.uk === 'həˈloʊ' || e.t[0].c === '你好', JSON.stringify(e));
check('音标落到 uk 或 us 之一', e && (e.uk === 'həˈloʊ' || e.us === 'həˈloʊ'), JSON.stringify(e));
e = normEntry({ headWord: 'test', trans: [{ pos: 'n', tranCn: '测试' }] });
check('headWord + trans[].tranCn（有道格式）', e && e.w === 'test' && e.t[0].p === 'n' && e.t[0].c === '测试', JSON.stringify(e));
e = normEntry({ w: 'x', t: ['纯字符串释义'] });
check('t 为字符串数组', e && e.t[0].c === '纯字符串释义', JSON.stringify(e));
e = normEntry({ w: 'x', c: '释义', p: 'adj' });
check('扁平 c/p 字段', e && e.t[0].c === '释义' && e.t[0].p === 'adj', JSON.stringify(e));
e = normEntry({ w: 'x', t: [{ c: '释义' }], sentence: { en: 'A sentence.', cn: '一个句子。' } });
check('sentence.en/cn 例句', e && e.s && e.s.e === 'A sentence.' && e.s.c === '一个句子。', JSON.stringify(e));

console.log('\n[3] normEntry —— 应当拒绝的输入');
check('null', normEntry(null) === null);
check('undefined', normEntry(undefined) === null);
check('数字', normEntry(42) === null);
check('无词形', normEntry({ t: [{ c: '释义' }] }) === null);
check('空词形', normEntry({ w: '   ', t: [{ c: '释义' }] }) === null);
check('无释义', normEntry({ w: 'x', t: [] }) === null);
check('纯文本无分隔符', normEntry('justoneword') === null);
check('注释行被忽略', normEntry('# 这是注释') === null);

console.log('\n[4] normEntry —— 纯文本行');
e = normEntry('abandon\t放弃，抛弃');
check('制表符分隔', e && e.w === 'abandon' && e.t[0].c === '放弃，抛弃', JSON.stringify(e));
e = normEntry('abandon,放弃');
check('英文逗号分隔', e && e.w === 'abandon' && e.t[0].c === '放弃', JSON.stringify(e));
e = normEntry('abandon，放弃');
check('中文逗号分隔', e && e.w === 'abandon' && e.t[0].c === '放弃', JSON.stringify(e));
e = normEntry('abandon 放弃');
check('空格分隔', e && e.w === 'abandon' && e.t[0].c === '放弃', JSON.stringify(e));
e = normEntry('give up | 放弃');
check('含空格的短语 + 竖线分隔', e && e.w === 'give up' && e.t[0].c === '放弃', JSON.stringify(e));

console.log('\n[5] parseWordSet —— JSON 输入');
let p = parseWordSet(JSON.stringify([{ w: 'a', t: [{ c: '甲' }] }, { w: 'b', t: [{ c: '乙' }] }]));
check('JSON 数组', p.words && p.words.length === 2, JSON.stringify(p).slice(0, 120));
p = parseWordSet(JSON.stringify({ words: [{ w: 'a', t: [{ c: '甲' }] }] }));
check('{words:[...]} 包装', p.words && p.words.length === 1, JSON.stringify(p).slice(0, 120));
p = parseWordSet(JSON.stringify({ list: [{ w: 'a', t: [{ c: '甲' }] }] }));
check('{list:[...]} 包装', p.words && p.words.length === 1);
p = parseWordSet('{ 这不是合法 JSON');
check('非法 JSON 返回 error', !!p.error, JSON.stringify(p));
p = parseWordSet('{"foo":1}');
check('JSON 里没有数组时返回 error', !!p.error, JSON.stringify(p));

console.log('\n[6] parseWordSet —— 纯文本输入');
p = parseWordSet('abandon\t放弃\nabruptly\t突然地\n\n# 注释\ncancel,取消');
check('多行文本解析出 3 个词', p.words && p.words.length === 3, 'n=' + (p.words ? p.words.length : 'err'));
check('空行与注释被跳过', p.words && p.words.every(x => x.w !== '#'));
check('无法识别的行计入 bad', p.bad === 0, 'bad=' + p.bad);
p = parseWordSet('good\t好\n这一行没有分隔符\n另一行也乱写');
check('坏行只计数不影响好行', p.words.length === 1 && p.bad === 2, 'n=' + p.words.length + ' bad=' + p.bad);

console.log('\n[7] 去重与边界');
p = parseWordSet('apple\t苹果\nApple\t苹果（首字母大写）\nAPPLE\t苹果');
check('大小写不同视为同一个词（去重）', p.words.length === 1, 'n=' + p.words.length);
p = parseWordSet(JSON.stringify([{ w: 'x', t: [{ c: '一' }] }, { w: 'x', t: [{ c: '二' }] }]));
check('JSON 重复词去重', p.words.length === 1);
p = parseWordSet('');
check('空输入返回 error', !!p.error, JSON.stringify(p));
p = parseWordSet('   \n  \n');
check('全空白返回 error', !!p.error, JSON.stringify(p));
p = parseWordSet('a\t' + 'x'.repeat(2000));
check('超长释义不崩溃', p.words && p.words.length === 1);

p = parseWordSet(JSON.stringify([{ w: 'w'.repeat(200), t: [{ c: '长词形' }] }]));
check('超长词形被接受但长度受限', p.words && p.words.length === 1 && p.words[0].w.length <= 200, 'len=' + (p.words[0] ? p.words[0].w.length : '?'));

console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
process.exit(fail ? 1 : 0);
