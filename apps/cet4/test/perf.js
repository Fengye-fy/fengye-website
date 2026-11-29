/* 性能与体积测试
 *
 * 背景：同步是「整包传输 + 每次全量写盘」，而用户会导入自己的词库。
 * 需要量化：导入大词库后，单次同步的耗时、流量，以及服务端写盘开销。
 *
 * 在临时数据目录里起独立实例，不碰线上数据。
 *
 * 用法: node test/perf.js
 */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PERF_PORT || 18770);
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-test-'));

function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const t0 = process.hrtime.bigint();
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
        resolve({ status: res.statusCode, j, ms, bytes: Buffer.concat(chunks).length });
      });
    });
    r.on('error', reject);
    r.setTimeout(180000, () => r.destroy(new Error('timeout')));
    if (data) r.write(data);
    r.end();
  });
}

/* 造一个词条，大小接近真实词库（约 120 字节/词） */
function mkWords(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      w: 'word' + i,
      uk: "wɜːd" + i,
      us: "wɝd" + i,
      t: [{ p: 'n', c: '释义' + i + '，这是一个长度接近真实词库的中文解释' }],
      s: { e: 'This is an example sentence number ' + i + ' for testing.', c: '这是第 ' + i + ' 个例句。' }
    });
  }
  return out;
}

(async () => {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      CET4_HTTP_PORT: String(PORT), CET4_BIND: '127.0.0.1', CET4_DATA_DIR: TMP
    })
  });
  child.on('error', e => console.error('子进程启动失败:', e.message));

  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/ping'); if (r.ok) { ready = true; break; } } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  if (!ready) { console.error('服务未就绪'); child.kill(); process.exit(1); }
  console.log('隔离实例已就绪: ' + BASE);
  console.log('数据目录: ' + TMP + '\n');

  const DATA = path.join(TMP, 'users.json');
  const dbSize = () => (fs.existsSync(DATA) ? fs.statSync(DATA).size : 0);
  const mb = b => (b / 1024 / 1024).toFixed(2) + ' MB';
  const kb = b => (b / 1024).toFixed(1) + ' KB';

  try {
    const user = 'perf' + Date.now().toString(36).slice(-6);
    let r = await req('POST', '/api/register', { name: user });
    const tok = r.j.token;
    console.log('[1] 基线（空词库）');
    console.log('  注册耗时      : ' + r.ms.toFixed(1) + ' ms');
    console.log('  users.json    : ' + kb(dbSize()));

    const empty = { words: {}, log: {}, checkins: {}, settings: { goal: 20, u: 0 } };
    r = await req('POST', '/api/sync', { db: empty }, tok);
    console.log('  空库同步耗时  : ' + r.ms.toFixed(1) + ' ms  响应 ' + kb(r.bytes));

    console.log('\n[2] 逐步导入更大的词库，测同步成本');

    const sizes = [1000, 5000, 20000];
    for (const n of sizes) {
      const words = mkWords(n);
      const lex = { w: words, ts: Date.now() };
      const payload = { words: {}, log: {}, checkins: {}, settings: { goal: 20, u: 0 }, lexicons: { 'perf': lex }, activeLex: 'perf', lexU: Date.now() };
      const uploadBytes = Buffer.byteLength(JSON.stringify(payload));

      const t0 = Date.now();
      r = await req('POST', '/api/sync', { db: payload }, tok);
      const ms = Date.now() - t0;

      // 再发一次空库同步：模拟客户端平时的"拉取"，此时返回的是全量 db
      const t1 = Date.now();
      r = await req('POST', '/api/sync', { db: empty }, tok);
      const pullMs = Date.now() - t1;

      const saved = r.j.db.lexicons && r.j.db.lexicons['perf'] ? r.j.db.lexicons['perf'].w.length : 0;
      console.log('  ' + String(n).padStart(6) + ' 词:');
      console.log('      推送耗时 ' + String(ms).padStart(6) + ' ms   上传 ' + kb(uploadBytes) + '   响应 ' + kb(r.bytes));
      console.log('      拉取耗时 ' + String(pullMs).padStart(6) + ' ms');
      console.log('      服务端已存 ' + saved + ' 词   users.json ' + kb(dbSize()));
    }

    console.log('\n[3] 服务端写盘开销（persist 是同步阻塞的）');
    const sizeNow = dbSize();
    const tW = Date.now();
    fs.writeFileSync(path.join(TMP, '_wtest'), fs.readFileSync(DATA));
    const writeMs = Date.now() - tW;
    fs.unlinkSync(path.join(TMP, '_wtest'));
    console.log('  写一份 ' + kb(sizeNow) + ' 的文件耗时约 ' + writeMs + ' ms');
    console.log('  → 每次 sync 都会触发一次这样的写盘（writeFileSync + rename）');

    console.log('\n[4] 并发与阻塞观察');
    const t0 = Date.now();
    const parallel = [];
    for (let i = 0; i < 5; i++) parallel.push(req('POST', '/api/sync', { db: empty }, tok));
    const rs = await Promise.all(parallel);
    console.log('  5 个并发 sync 全部完成耗时 ' + (Date.now() - t0) + ' ms');
    console.log('  状态码: ' + rs.map(x => x.status).join(','));
    const pingMs = (await req('GET', '/api/ping')).ms;
    console.log('  并发后 /api/ping 耗时 ' + pingMs.toFixed(1) + ' ms');

    console.log('\n[5] 结论');
    console.log('  users.json 最终体积: ' + mb(dbSize()));
    console.log('  说明: 客户端 scheduleSync 有 1.2s 防抖，连续背卡片只会触发一次同步；');
    console.log('        因此真实负载是「每次停顿同步一次」，而不是每张卡片一次。');

  } catch (e) {
    console.error('测试异常:', e.message);
  } finally {
    child.kill();
    await new Promise(r => setTimeout(r, 500));
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  }
  process.exit(0);
})();
