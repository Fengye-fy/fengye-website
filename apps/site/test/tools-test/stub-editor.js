/* 测试专用的「假编辑器」：代替记事本。
 *
 * 真记事本在自动化测试里会卡住（它不阻塞父进程、还要人工关闭），
 * 所以 publish/edit/site 这些会打开编辑器的命令，在测试里用 FENGYE_EDITOR
 * 指向本文件，由它按键值对文件做确定的修改。
 *
 * 用法：FENGYE_EDITOR="node <本文件>" FENGYE_STUB_MODE=<模式> node tools/fengye.js site
 * 模式：
 *   leave   原样不动（验证「没有变化」的分支）
 *   broken  把文件写成非法 JSON（验证语法校验拦得住）
 *   其它    读入 JSON，把 name 改成 FENGYE_STUB_NAME（默认「测试站点」）后写回，其余键全部保留。
 *           只对本来就是 JSON 的文件动手，markdown 草稿一律不碰。
 *
 * 这个文件只在测试里用，不参与正式程序。
 */
'use strict';
const fs = require('fs');

const file = process.argv[2];
if (!file) {
  process.stderr.write('[stub-editor] 没有拿到文件参数\n');
  process.exit(1);
}
const mode = String(process.env.FENGYE_STUB_MODE || 'leave');
let raw = '';
try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { raw = ''; }

if (mode === 'leave') {
  process.exit(0);
}
if (mode === 'broken') {
  fs.writeFileSync(file, '{ "name": "坏的 JSON",, }', 'utf8');
  process.exit(0);
}

let obj = null;
try { obj = JSON.parse(raw); } catch (e) { obj = null; }
if (!obj || typeof obj !== 'object' || Array.isArray(obj)) process.exit(0);   // 不是 JSON：不动
obj.name = String(process.env.FENGYE_STUB_NAME || '测试站点');
if (Array.isArray(obj.friends)) {
  obj.friends = obj.friends.concat([{ name: '测试友链', url: 'http://example.com/', desc: '由测试写入' }]);
}
fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
process.exit(0);
