/* 背单词测试总入口：node test/run-all.js
 * 实际都在 run.js 里（构建产物、解析器、标题、前端冒烟、API 端到端），这里只是统一各 app 的入口名 */
'use strict';
const { spawn } = require('child_process');
const path = require('path');

const p = spawn(process.execPath, [path.join(__dirname, 'run.js')], { cwd: path.join(__dirname, '..'), stdio: 'inherit' });
p.on('exit', c => process.exit(c === null ? 1 : c));
