/* 一体化测试入口：在临时数据目录里拉起一个独立服务实例跑完整套件，
 * 不触碰线上的 progress.json，因此可以随时重复运行。
 *
 * 用法: node test/run.js
 *
 * 注意：子进程一律用 stdio:'inherit' / 'ignore'，不使用管道捕获输出
 *（某些受限环境下管道会因权限被拒绝）。
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.CET4_TEST_PORT || 18765);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cet4-test-'));
const BASE = 'http://127.0.0.1:' + PORT;

function run(file, args, opts) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [file].concat(args || []), Object.assign({ cwd: ROOT, stdio: 'inherit' }, opts));
    p.on('exit', code => resolve(code === null ? 1 : code));
  });
}

async function waitReady(timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(BASE + '/api/ping'); if (r.ok) return true; } catch (e) {}
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

(async () => {
  let code = 1;
  let server = null;
  try {
    console.log('=== 1/5  构建产物校验 ===');
    const b = await run(path.join('test', 'verify-build.js'));
    if (b !== 0) { console.log('\n构建产物校验未通过，已中止。'); process.exit(b); }

    console.log('\n=== 2/5  词库导入解析器 ===');
    const pi = await run(path.join('test', 'import-parser.test.js'));
    if (pi !== 0) { console.log('\n解析器测试未通过，已中止。'); process.exit(pi); }

    console.log('\n=== 3/5  自定义标题逻辑 ===');
    const ti = await run(path.join('test', 'title.test.js'));
    if (ti !== 0) { console.log('\n标题逻辑测试未通过，已中止。'); process.exit(ti); }

    console.log('\n=== 4/5  前端渲染与交互（DOM 桩执行真实页面脚本）===');
    const ui = await run(path.join('test', 'ui.smoke.js'));
    if (ui !== 0) { console.log('\n前端冒烟测试未通过，已中止。'); process.exit(ui); }

    console.log('\n=== 5/5  API 端到端验证（临时数据目录，不污染真实数据）===');
    console.log('  数据目录: ' + TMP);
    console.log('  测试端口: ' + PORT + '\n');

    // 账号还归背单词管时留下的 users.json：启动时只迁学习进度，令牌丢掉
    fs.writeFileSync(path.join(TMP, 'users.json'), JSON.stringify({
      legacyuser: { display: 'LegacyUser', created: 1, tokens: [{ t: 'old-token', created: 1 }],
        db: { words: { apple: { s: 3, due: 1, u: 1, added: '2026-01-01' } }, log: {}, checkins: {}, settings: { goal: 33, u: 1 } } }
    }));

    server = spawn(process.execPath, ['server.js'], {
      cwd: ROOT, stdio: 'ignore',
      env: Object.assign({}, process.env, {
        CET4_HTTP_PORT: String(PORT), CET4_BIND: '127.0.0.1', CET4_DATA_DIR: TMP
      })
    });
    server.on('error', e => { console.error('无法启动测试服务: ' + e.message); });

    if (!await waitReady(15000)) { console.error('\n测试服务 15 秒内未就绪，已中止。'); process.exit(1); }

    console.log('[0] 从老 users.json 迁移');
    let migrated = 0;
    const prog = JSON.parse(fs.readFileSync(path.join(TMP, 'progress.json'), 'utf8'));
    const ok0 = (n, c) => { console.log('  ' + (c ? 'PASS' : 'FAIL') + '  ' + n); if (!c) migrated++; };
    ok0('生成了 progress.json', !!prog.legacyuser);
    ok0('令牌没带过来', !('tokens' in prog.legacyuser));
    ok0('老 users.json 原样保留', fs.existsSync(path.join(TMP, 'users.json')));
    const r0 = await fetch(BASE + '/api/sync', {
      method: 'POST', body: JSON.stringify({ db: { words: {}, log: {}, checkins: {}, settings: { goal: 20, u: 0 } } }),
      headers: { 'Content-Type': 'application/json', 'X-Auth-User': 'legacyuser', 'X-Auth-Display': 'LegacyUser', 'X-Auth-Perms': 'cet4.sync' }
    }).then(r => r.json());
    ok0('老账号登录后学习进度还在', !!(r0.db && r0.db.words.apple && r0.db.settings.goal === 33));
    console.log('');

    code = await run(path.join('test', 'probe.js'), [BASE]);
    if (migrated) code = 1;
  } catch (e) {
    console.error('测试入口异常: ' + e.message);
    code = 2;
  } finally {
    if (server && !server.killed) server.kill();
    await new Promise(r => setTimeout(r, 300));
    try { fs.rmSync(TMP, { recursive: true, force: true }); console.log('\n已清理临时数据目录。'); } catch (e) {}
  }
  process.exit(code);
})();
