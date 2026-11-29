/* 个人网站测试总入口
 *
 *   node test/run-all.js        跑全部（隔离数据 + 无需真实服务器，可反复运行）
 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
function run(file, args) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [file].concat(args || []), { cwd: ROOT, stdio: 'inherit' });
    p.on('exit', c => resolve(c === null ? 1 : c));
  });
}

(async () => {
  const suites = [
    ['静态审计（id 引用、CSS 变量、标签闭合、外部依赖）', 'test/static-audit.js', []],
    ['构建产物与站点服务（隔离数据，自带假上游）', 'test/site.test.js', []],
    ['前端渲染与后台交互（DOM 桩执行真实页面脚本）', 'test/render.smoke.js', []],
    ['Markdown 渲染器（含 XSS 与边角用例）', 'test/markdown.test.js', []],
    ['内联 SVG 图标（标签配平、属性引号）', 'test/svg.test.js', []],
    ['作品链接改写（按 IP / 按域名两种访问）', 'test/works-url.test.js', []],
    ['小飞机躲弹幕（无头驱动游戏逻辑）', 'test/plane.test.js', []],
    ['黑白空战 · 联机（无头驱动同步逻辑）', 'test/duel.test.js', []]
  ];
  let failed = 0;
  for (let i = 0; i < suites.length; i++) {
    const [label, file] = suites[i];
    console.log('\n=== ' + (i + 1) + '/' + suites.length + '  ' + label + ' ===');
    const code = await run(path.join(ROOT, file), suites[i][2]);
    if (code !== 0) failed++;
  }
  console.log('\n' + (failed ? ('有 ' + failed + ' 个套件未通过') : '全部套件通过'));
  process.exit(failed ? 1 : 0);
})();
