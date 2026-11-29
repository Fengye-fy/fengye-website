/* 端到端验证：多端互通 + 账号隔离 + 同步合并语义
 * 身份按线上的样子用 X-Auth-* 头模拟（线上由 nginx + 登录服务写入），所以只能打本机实例。
 * 幂等、可重复运行：每次使用随机用户名，不污染真实数据。
 * 用法: node test/probe.js [base]        默认 http://127.0.0.1:8765
 */
'use strict';
const base = process.argv[2] || 'http://127.0.0.1:8765';
// 用户名上限 16 字符，这里保持足够短
const TAG = 'p' + Date.now().toString(36).slice(-7);

// who：用户名，或 { name, perms }；不给就是没登录
function as(who) {
  if (!who) return {};
  const w = typeof who === 'string' ? { name: who } : who;
  return { 'X-Auth-User': encodeURIComponent(w.name.toLowerCase()), 'X-Auth-Display': encodeURIComponent(w.name), 'X-Auth-Perms': w.perms || 'cet4.sync' };
}
async function call(p, body, who, method) {
  const r = await fetch(base + p, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...as(who) },
    body: body ? JSON.stringify(body) : undefined
  });
  let j = null;
  try { j = await r.json(); } catch (e) {}
  return { status: r.status, j };
}

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}

const NOW = Date.now();
const words = (w, u) => (w ? { [w]: { s: 1, due: NOW, u: u || NOW, added: '2026-09-18' } } : {});
const mkdb = (w, extra) => Object.assign({
  words: words(w), log: {}, checkins: {}, settings: { goal: 20, u: 0 }
}, extra || {});

(async () => {
  console.log('base = ' + base);
  console.log('随机用户名前缀 = ' + TAG + '\n');

  console.log('[1] 连通性与静态托管');
  const ping = await call('/api/ping');
  check('GET /api/ping -> 200 {ok:true}', ping.status === 200 && ping.j && ping.j.ok === true, JSON.stringify(ping.j));
  const idx = await fetch(base + '/');
  const html = await idx.text();
  check('GET / 返回应用页面', idx.status === 200 && html.includes('id="brandTitle"'), 'status=' + idx.status);
  // 词库拆成带哈希的独立文件（words.<hash>.js），页面只引用它
  const wordsUrl = (/<script src="\.\/(words\.[0-9a-f]{16}\.js)"><\/script>/.exec(html) || [])[1];
  const wordsJs = wordsUrl ? await (await fetch(base + '/' + wordsUrl)).text() : '';
  check('页面引用内置词库且能取到', !!wordsUrl && /const BUILTIN_WORDS=\[\{/.test(wordsJs), wordsUrl || '页面没有引用 words.*.js');
  const trav = await fetch(base + '/../server.js');
  check('静态目录穿越被阻止', trav.status === 403 || trav.status === 404, 'status=' + trav.status);
  const nf = await fetch(base + '/definitely-missing.html');
  check('不存在的静态文件 -> 404', nf.status === 404, 'status=' + nf.status);

  console.log('\n[2] 身份来自 nginx 转来的头（账号和登录归登录服务）');
  const uA = TAG + 'a', uB = TAG + 'b';
  // 同一个人的两台设备：身份相同
  const tokA1 = uA, tokA2 = uA;
  let r = await call('/api/register', { name: uA });
  check('旧的注册接口 -> 410', r.status === 410, 'status=' + r.status);
  r = await call('/api/login', { name: uA });
  check('旧的登录接口 -> 410', r.status === 410, 'status=' + r.status);
  r = await call('/api/whoami', null, tokA1);
  check('whoami 认头里的身份', r.status === 200 && r.j.name === uA, JSON.stringify(r.j));
  r = await call('/api/whoami', null, '张三');
  check('中文名经 URL 编码也能还原', r.status === 200 && r.j.name === '张三', JSON.stringify(r.j));
  r = await call('/api/whoami');
  check('没有身份头 -> 401', r.status === 401, 'status=' + r.status);
  r = await call('/api/sync', { db: mkdb('nope') }, { name: uA, perms: 'site.admin' });
  check('没有 cet4.sync 权限不能同步 -> 403', r.status === 403, 'status=' + r.status);

  console.log('\n[3] 多端同步');
  r = await call('/api/sync', { db: mkdb('alpha') }, tokA1);
  check('设备1 推送 alpha -> 200', r.status === 200 && r.j.db && !!r.j.db.words.alpha, JSON.stringify(r.j).slice(0, 120));

  r = await call('/api/sync', { db: mkdb('beta') }, tokA2);
  check('设备2 推送 beta（合并而非覆盖）',
    r.status === 200 && !!r.j.db.words.alpha && !!r.j.db.words.beta,
    'words=' + Object.keys(r.j.db.words || {}).join(','));

  r = await call('/api/sync', { db: mkdb(null) }, tokA2);
  check('空库拉取保留服务端数据（新设备不丢数据）',
    r.status === 200 && Object.keys(r.j.db.words).length === 2,
    'words=' + Object.keys(r.j.db.words || {}).join(','));

  console.log('\n[3b] 回归：新设备的默认设置不得覆盖用户已保存的目标');
  const t1 = Date.now();
  r = await call('/api/sync', { db: mkdb(null, { settings: { goal: 30, u: t1 } }) }, tokA1);
  check('设备1 设目标 30（带时间戳）-> 服务端为 30', r.j.db.settings.goal === 30, 'goal=' + r.j.db.settings.goal);

  r = await call('/api/sync', { db: mkdb('gamma2', { settings: { goal: 20, u: 0 } }) }, tokA2);
  check('新设备推送默认 goal=20(u=0) 后仍为 30  ★本次修复',
    r.j.db.settings.goal === 30, 'goal=' + r.j.db.settings.goal);

  r = await call('/api/sync', { db: mkdb(null, { settings: { goal: 50, u: t1 + 5000 } }) }, tokA2);
  check('设备2 改目标 50（更新的时间戳）-> 生效', r.j.db.settings.goal === 50, 'goal=' + r.j.db.settings.goal);

  r = await call('/api/sync', { db: mkdb(null, { settings: { goal: 30, u: t1 } }) }, tokA1);
  check('设备1 用过期时间戳回推 30 -> 不生效（保持 50）', r.j.db.settings.goal === 50, 'goal=' + r.j.db.settings.goal);

  console.log('\n[3c] 单词级合并按 u 取新');
  const tOld = Date.now() - 60000, tNew = Date.now();
  await call('/api/sync', { db: { words: { lww: { s: 5, due: tNew, u: tNew, added: '2026-09-18' } }, log: {}, checkins: {}, settings: { goal: 50, u: t1 + 5000 } } }, tokA1);
  r = await call('/api/sync', { db: { words: { lww: { s: 1, due: tOld, u: tOld, added: '2026-09-18' } }, log: {}, checkins: {}, settings: { goal: 50, u: t1 + 5000 } } }, tokA2);
  check('较旧的单词记录不会覆盖较新的', r.j.db.words.lww.s === 5, 's=' + r.j.db.words.lww.s);

  console.log('\n[4] 账号隔离');
  const tokB = uB;
  r = await call('/api/sync', { db: mkdb('zulu') }, tokB);
  check('B 只能看到自己的数据',
    r.status === 200 && Object.keys(r.j.db.words).join(',') === 'zulu',
    'words=' + Object.keys(r.j.db.words || {}).join(','));
  r = await call('/api/sync', { db: mkdb(null) }, tokA1);
  check('A 看不到 B 的 zulu', !Object.keys(r.j.db.words).includes('zulu'),
    'words=' + Object.keys(r.j.db.words || {}).join(','));
  r = await call('/api/sync', { db: mkdb('nope') });
  check('无令牌同步 -> 401', r.status === 401, 'status=' + r.status);
  r = await call('/api/whoami', null, tokB);
  check('B 的 whoami 返回 B', r.j.name === uB, JSON.stringify(r.j));

  console.log('\n[5] 退出登录归登录服务管');
  r = await call('/api/logout', {}, tokA1);
  check('旧的退出接口 -> 410', r.status === 410, 'status=' + r.status);
  r = await call('/api/sync', { db: mkdb(null) }, tokA2);
  check('另一台设备照常同步', r.status === 200 && !!r.j.db, 'status=' + r.status);

  console.log('\n[6] 输入校验与边界');
  // 用明显大于前面用例的时间戳，确保这些设置一定会被采纳（否则会被判为过期而保留旧值）
  const tBig = Date.now() + 600000;
  r = await call('/api/sync', { db: { words: { bad: { s: 999, due: 'x', u: 'y' } }, log: {}, checkins: {}, settings: { goal: 9999, u: tBig } } }, tokA2);
  check('畸形记录被规范化（s 收敛到 0-6）', r.status === 200 && r.j.db.words.bad.s === 6, 's=' + (r.j.db.words.bad || {}).s);
  check('goal 上界收敛到 200', r.j.db.settings.goal === 200, 'goal=' + r.j.db.settings.goal);
  r = await call('/api/sync', { db: { words: {}, log: {}, checkins: {}, settings: { goal: 3, u: tBig + 1000 } } }, tokA2);
  check('goal 下界收敛到 5', r.j.db.settings.goal === 5, 'goal=' + r.j.db.settings.goal);
  const huge = await fetch(base + '/api/sync', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, as(tokA2)), body: 'x'.repeat(1000) });
  check('非法 JSON 请求体 -> 400', huge.status === 400, 'status=' + huge.status);
  r = await call('/api/nosuchroute', {});
  check('未知 api 路由被拒绝（认证优先）', r.status === 401 || r.status === 404, 'status=' + r.status);

  console.log('\n[7] 导入词库（lexicons）');
  const tokC = TAG + 'c';
  r = await call('/api/sync', { db: mkdb(null) }, tokC);
  check('新账号第一次同步就建档（空库）', r.status === 200 && Object.keys(r.j.db.words).length === 0, 'status=' + r.status);

  const mkLex = n => {
    const w = [];
    for (let i = 0; i < n; i++) w.push({ w: 'lw' + i, uk: '', us: '', t: [{ p: 'n', c: '释义' + i }], s: null });
    return w;
  };
  const baseDb = extra => Object.assign({ words: {}, log: {}, checkins: {}, settings: { goal: 20, u: 0 } }, extra || {});
  const tL = Date.now();

  r = await call('/api/sync', { db: baseDb({
    lexicons: { '我的词库': { w: mkLex(5), ts: tL } }, activeLex: '我的词库', lexU: tL
  }) }, tokC);
  check('推送导入词库 -> 200', r.status === 200, 'status=' + r.status);
  check('词库已保存', !!(r.j.db.lexicons && r.j.db.lexicons['我的词库']),
    'keys=' + Object.keys(r.j.db.lexicons || {}).join(','));
  check('词条数量正确 (5)', r.j.db.lexicons['我的词库'].w.length === 5,
    'n=' + (r.j.db.lexicons['我的词库'] || { w: [] }).w.length);
  check('activeLex 已保存', r.j.db.activeLex === '我的词库', 'activeLex=' + r.j.db.activeLex);

  r = await call('/api/sync', { db: baseDb({
    lexicons: { '我的词库': { w: mkLex(9), ts: tL + 5000 } }, activeLex: '我的词库', lexU: tL + 5000
  }) }, tokC);
  check('较新版本覆盖较旧 (5 -> 9)', r.j.db.lexicons['我的词库'].w.length === 9,
    'n=' + r.j.db.lexicons['我的词库'].w.length);

  r = await call('/api/sync', { db: baseDb({
    lexicons: { '我的词库': { w: mkLex(2), ts: tL } }, activeLex: '我的词库', lexU: tL
  }) }, tokC);
  check('过期版本不回退 (仍为 9)', r.j.db.lexicons['我的词库'].w.length === 9,
    'n=' + r.j.db.lexicons['我的词库'].w.length);

  // 切回内置词库时 activeLex 是空串 —— 必须能生效，这正是需要 lexU 的原因
  r = await call('/api/sync', { db: baseDb({
    lexicons: { '我的词库': { w: mkLex(9), ts: tL + 5000 } }, activeLex: '', lexU: tL + 9000
  }) }, tokC);
  check('切回内置词库（空串）能生效 ★', r.j.db.activeLex === '', 'activeLex=' + JSON.stringify(r.j.db.activeLex));
  check('切换不等于删除，词库仍在', !!r.j.db.lexicons['我的词库']);

  r = await call('/api/sync', { db: baseDb({
    lexicons: { '我的词库': { w: mkLex(9), ts: tL + 5000 } }, activeLex: '我的词库', lexU: tL + 100
  }) }, tokC);
  check('过期的切换请求不生效（保持内置）', r.j.db.activeLex === '', 'activeLex=' + JSON.stringify(r.j.db.activeLex));

  r = await call('/api/sync', { db: baseDb({
    lexicons: { '脏数据': { w: [
      { w: 'good', t: [{ p: 'n', c: '好的' }] },
      { w: '', t: [{ c: '空词形' }] },
      { w: 'notrans', t: [] },
      null,
      'plain string',
      { w: 'good', t: [{ c: '重复词' }] }
    ], ts: tL + 20000 } }
  }) }, tokC);
  check('畸形条目被清理且去重（只留 1 个）',
    !!r.j.db.lexicons['脏数据'] && r.j.db.lexicons['脏数据'].w.length === 1,
    JSON.stringify(((r.j.db.lexicons['脏数据'] || {}).w || []).map(x => x.w)));

  r = await call('/api/sync', { db: baseDb({
    lexicons: { '超大': { w: mkLex(60000), ts: tL + 30000 } }
  }) }, tokC);
  const bigN = r.j.db.lexicons['超大'] ? r.j.db.lexicons['超大'].w.length : 0;
  check('超大词库被截断到服务端上限 (<=50000)', bigN > 0 && bigN <= 50000, 'n=' + bigN);

  /* 回归 1：单个词库也必须受体积预算约束。
   * 早期实现的循环条件是 keys.length > 1，只剩一个词库时预算完全不执行。
   * 注意必须用「接近真实体量」的词条 —— 迷你词条 5 万条本来就在预算内，测不出问题。 */
  const mkBigLex = n => {
    const w = [];
    for (let i = 0; i < n; i++) w.push({
      w: 'big' + i, uk: 'wɜːd' + i, us: 'wɝd' + i,
      t: [{ p: 'n', c: '释义' + i + '，这是一段长度接近真实词库的中文解释内容' }],
      s: { e: 'Example sentence number ' + i + ' for testing purposes.', c: '这是第 ' + i + ' 个例句。' }
    });
    return w;
  };
  r = await call('/api/sync', { db: baseDb({
    lexicons: { '唯一超大': { w: mkBigLex(30000), ts: tL + 90000 } }
  }) }, tokC);
  const oneLex = r.j.db.lexicons['唯一超大'];
  check('★ 单个词库受体积预算约束（被裁剪）',
    !!oneLex && oneLex.w.length > 0 && oneLex.w.length < 30000, 'n=' + (oneLex ? oneLex.w.length : 0));
  check('★ 裁剪后如实标记 truncated', !!oneLex && oneLex.truncated === true,
    String(oneLex ? oneLex.truncated : null));
  check('★ 记录原始词数供前端提示用户', !!oneLex && oneLex.origWords === 30000,
    'origWords=' + (oneLex ? oneLex.origWords : null));

  /* 回归 2：合并之后也必须重新执行预算。
   * 否则「多推几个词库」就能让总体积突破上限（实测 7.11MB vs 预算 4MB）。 */
  for (let bi = 0; bi < 3; bi++) {
    const o = {}; o['批量' + bi] = { w: mkBigLex(20000), ts: tL + 100000 + bi };
    r = await call('/api/sync', { db: baseDb({ lexicons: o }) }, tokC);
  }
  const totalBytes = Buffer.byteLength(JSON.stringify(r.j.db.lexicons), 'utf8');
  check('★ 反复推送多个大词库后总体积仍受控（<=4.5MB）',
    totalBytes <= 4.5 * 1024 * 1024, (totalBytes / 1024 / 1024).toFixed(2) + ' MB');
  check('★ 预算不靠丢弃词库实现（词库数量保留）',
    Object.keys(r.j.db.lexicons).length >= 3, 'n=' + Object.keys(r.j.db.lexicons).length);

  r = await call('/api/sync', { db: mkdb(null) }, tokA2);
  check('词库不跨用户泄漏', !r.j.db.lexicons || !r.j.db.lexicons['我的词库'],
    'keys=' + Object.keys(r.j.db.lexicons || {}).join(','));

  console.log('\n[8] 可自定义标题');
  r = await call('/api/sync', { db: baseDb({ settings: { goal: 20, u: 0, title: '我的背单词', tu: tL + 40000 } }) }, tokC);
  check('标题已保存', r.j.db.settings.title === '我的背单词', 'title=' + r.j.db.settings.title);
  r = await call('/api/sync', { db: baseDb({ settings: { goal: 20, u: 0, title: '旧标题', tu: tL } }) }, tokC);
  check('过期标题不覆盖新的', r.j.db.settings.title === '我的背单词', 'title=' + r.j.db.settings.title);
  r = await call('/api/sync', { db: baseDb({ settings: { goal: 20, u: 0, title: '', tu: tL + 50000 } }) }, tokC);
  check('空标题不会把已有标题抹掉', r.j.db.settings.title === '我的背单词', 'title=' + r.j.db.settings.title);
  r = await call('/api/sync', { db: baseDb({ settings: { goal: 99, u: tL + 60000, title: 'x'.repeat(80), tu: tL + 60000 } }) }, tokC);
  check('标题超长被截断到 24 字', r.j.db.settings.title.length === 24, 'len=' + r.j.db.settings.title.length);

  console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('探测异常:', e); process.exit(2); });
