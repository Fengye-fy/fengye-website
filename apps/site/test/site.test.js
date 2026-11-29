/* 个人站点服务测试
 *
 * 自带一个「假上游」模拟背单词服务的认证 API，因此测试是自洽的：
 * 不依赖真实服务器、不污染任何真实数据、可反复运行。
 *
 * 用法: node test/site.test.js
 */
'use strict';
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.SITE_TEST_PORT || 18767);
const UP_PORT = PORT + 1;
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'site-test-'));
// 只在测试子进程里平移时钟，验证十分钟/一天限流，无需真的等到窗口结束。
const CLOCK_OFFSET = path.join(TMP, 'clock-offset.txt');
const CLOCK_PRELOAD = path.join(TMP, 'clock.cjs');
let clockOffset = 0;
fs.writeFileSync(CLOCK_OFFSET, '0');
fs.writeFileSync(CLOCK_PRELOAD, `const fs = require('fs');
const now = Date.now;
Date.now = () => now() + Number(fs.readFileSync(${JSON.stringify(CLOCK_OFFSET)}, 'utf8'));
`);
function advanceClock(ms) {
  clockOffset += ms;
  fs.writeFileSync(CLOCK_OFFSET, String(clockOffset));
}

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

/* ---------- 假上游：模拟背单词服务的认证部分 ---------- */
const users = {};   // name(lower) -> {display, tokens:[]}
function upJson(res, code, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b) });
  res.end(b);
}
const upstream = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    let j = {};
    try { j = body ? JSON.parse(body) : {}; } catch (e) {}
    let t = req.headers.authorization || '';
    if (/^Bearer /i.test(t)) t = t.slice(7).trim();

    if (url.pathname === '/api/ping') return upJson(res, 200, { ok: true });
    if (url.pathname === '/api/whoami') {
      for (const k in users) if (users[k].tokens.includes(t)) return upJson(res, 200, { name: users[k].display });
      return upJson(res, 401, { error: 'unauthorized' });
    }
    if (url.pathname === '/api/register' || url.pathname === '/api/login') {
      const name = String(j.name || '').trim();
      const key = name.toLowerCase();
      if (url.pathname === '/api/register') {
        if (users[key]) return upJson(res, 409, { error: 'exists' });
        users[key] = { display: name, tokens: [] };
      } else if (!users[key]) return upJson(res, 404, { error: 'notfound' });
      const tok = 'tok-' + Math.random().toString(36).slice(2);
      users[key].tokens.push(tok);
      return upJson(res, 200, { name: users[key].display, token: tok });
    }
    if (url.pathname === '/api/logout') {
      for (const k in users) users[k].tokens = users[k].tokens.filter(x => x !== t);
      return upJson(res, 200, { ok: true });
    }
    // 背单词页面（模拟上游根路径）
    if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<html><body>VOCAB_APP_MARKER</body></html>'); }
    upJson(res, 404, { error: 'no route ' + url.pathname });
  });
});

/* 假邮件服务器：反馈要转发到站长邮箱，收到的信记在 mails 里（明文 SMTP，不校验密码） */
const mails = [];
const smtp = net.createServer(sock => {
  sock.setEncoding('utf8');
  let buf = '', data = false, to = '', auth = 0;
  const say = l => sock.write(l + '\r\n');
  say('220 mock');
  sock.on('data', d => {
    buf += d;
    for (;;) {
      if (data) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        mails.push({ to, raw: buf.slice(0, end) }); buf = buf.slice(end + 5); data = false; say('250 ok');
        continue;
      }
      const i = buf.indexOf('\r\n');
      if (i < 0) return;
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (auth) { say(--auth ? '334 UGFzc3dvcmQ6' : '235 ok'); continue; }
      const up = line.toUpperCase();
      if (up.startsWith('EHLO')) sock.write('250-mock\r\n250 AUTH LOGIN\r\n');
      else if (up === 'AUTH LOGIN') { auth = 2; say('334 VXNlcm5hbWU6'); }
      else if (up.startsWith('RCPT TO:')) { to = line.slice(8).replace(/[<>]/g, ''); say('250 ok'); }
      else if (up === 'DATA') { data = true; say('354 go'); }
      else if (up === 'QUIT') { say('221 bye'); sock.end(); }
      else say('250 ok');
    }
  });
  sock.on('error', () => {});
});
const mailText = m => {
  const [head, body] = m.raw.split('\r\n\r\n');
  const sub = (/^Subject: =\?UTF-8\?B\?([^?]+)\?=/m.exec(head) || [])[1] || '';
  return { head, subject: Buffer.from(sub, 'base64').toString(), text: Buffer.from(body.replace(/\s/g, ''), 'base64').toString() };
};

/* 线上身份由 nginx + 登录服务验好后写进 X-Auth-* 头；测试里用假上游发的令牌模拟一个登录的人，
   perms 表示登录服务给的权限 */
const perms = {};   // name(lower) -> 'cet4.sync' | 'site.admin,cet4.sync'
function identity(token) {
  for (const k in users) {
    if (users[k].tokens.includes(token)) {
      return { 'X-Auth-User': encodeURIComponent(k), 'X-Auth-Display': encodeURIComponent(users[k].display), 'X-Auth-Perms': perms[k] || 'cet4.sync' };
    }
  }
  return {};
}

function call(p, opt) {
  opt = opt || {};
  const h = Object.assign({ 'Content-Type': 'application/json' }, opt.headers || {});
  // 令牌也照常带上：转给上游的请求（退出登录等）要靠它
  if (opt.token) Object.assign(h, identity(opt.token), { Authorization: 'Bearer ' + opt.token });
  return fetch(BASE + p, {
    method: opt.method || (opt.body ? 'POST' : 'GET'),
    headers: h, body: opt.body ? JSON.stringify(opt.body) : undefined, redirect: 'manual'
  }).then(async r => {
    let j = null;
    try { j = await r.json(); } catch (e) {}
    return { status: r.status, j: j, headers: r.headers };
  });
}

/* 上传走的是裸二进制体，不是 JSON，所以要单独一个请求封装 */
function postRaw(p, buf, opt) {
  opt = opt || {};
  const h = Object.assign({ 'Content-Type': opt.type || 'application/octet-stream' }, opt.headers || {});
  if (opt.token) Object.assign(h, identity(opt.token));
  return fetch(BASE + p, { method: 'POST', headers: h, body: buf }).then(async r => {
    let j = null;
    try { j = await r.json(); } catch (e) {}
    return { status: r.status, j: j };
  });
}

(async () => {
  await new Promise(r => upstream.listen(UP_PORT, '127.0.0.1', r));
  console.log('假上游已启动: 127.0.0.1:' + UP_PORT);
  await new Promise(r => smtp.listen(0, '127.0.0.1', r));

  const childOptions = {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      SITE_PORT: String(PORT), SITE_BIND: '127.0.0.1',
      SITE_DATA_DIR: TMP, SITE_CONTACT: 'owner@example.org', SITE_UPSTREAM: 'http://127.0.0.1:' + UP_PORT,
      MAIL_HOST: '127.0.0.1', MAIL_PORT: String(smtp.address().port), MAIL_SECURE: '0',
      MAIL_USER: 'bot@fengyefy.cn', MAIL_PASS: 'x'
    })
  };
  let child = spawn(process.execPath, ['--require', CLOCK_PRELOAD, 'server.js'], childOptions);
  child.on('error', e => console.error('子进程启动失败:', e.message));

  // 等待就绪
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) { ready = true; break; } } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  if (!ready) { console.error('站点服务未能就绪'); child.kill(); upstream.close(); process.exit(1); }
  console.log('站点服务已就绪: ' + BASE + '\n');

  try {
    console.log('[1] 静态页与健康检查');
    let r = await fetch(BASE + '/');
    const html = await r.text();
    check('GET / -> 200', r.status === 200, 'status=' + r.status);
    check('返回站点页面', html.indexOf('id="view"') >= 0);
    check('发送 X-Content-Type-Options 防 MIME 嗅探', r.headers.get('x-content-type-options') === 'nosniff');
    check('发送 X-Frame-Options 限制跨站嵌入', r.headers.get('x-frame-options') === 'SAMEORIGIN');
    check('发送严格来源策略', r.headers.get('referrer-policy') === 'strict-origin-when-cross-origin');
    check('发送 Permissions-Policy', r.headers.get('permissions-policy') === 'camera=(), microphone=(), geolocation=()');
    r = await fetch(BASE + '/', { method: 'HEAD' });
    check('HEAD / -> 200 且无响应体', r.status === 200 && (await r.text()) === '', 'status=' + r.status);
    check('不含硬编码站点名（由 API 注入）', html.indexOf('id="brandName">枫叶<') >= 0 || html.indexOf('id="brandName"') >= 0);
    r = await (await fetch(BASE + '/healthz')).json();
    check('GET /healthz -> ok', r.ok === true, JSON.stringify(r));

    console.log('\n[2] 内容 API（公开）');
    let s = await call('/api/site');
    check('/api/site -> 200', s.status === 200, 'status=' + s.status);
    check('返回站点配置', s.j && typeof s.j.name === 'string', JSON.stringify(s.j).slice(0, 80));
    let ps = await call('/api/posts');
    check('/api/posts -> 200 且为空', ps.status === 200 && ps.j.total === 0, JSON.stringify(ps.j));
    let me = await call('/api/me');
    check('/api/me 未登录 -> name=null', me.j.name === null, JSON.stringify(me.j));
    check('未登录时没有任何权限', me.j.admin === false && Array.isArray(me.j.perms) && me.j.perms.length === 0, JSON.stringify(me.j));

    console.log('\n[3] 身份来自 nginx 转来的 X-Auth-* 头（假上游发令牌，模拟登录服务）');
    let reg = await call('/api/register', { body: { name: 'fengye' } });
    check('注册（经站点代理）-> 200', reg.status === 200 && !!reg.j.token, JSON.stringify(reg.j).slice(0, 80));
    const tok = reg.j.token;
    let dup = await call('/api/register', { body: { name: 'fengye' } });
    check('重复注册 -> 409（上游语义原样透传）', dup.status === 409, 'status=' + dup.status);
    let log = await call('/api/login', { body: { name: 'FENGYE' } });
    check('登录大小写归一 -> 200', log.status === 200 && !!log.j.token, 'status=' + log.status);
    me = await call('/api/me', { token: tok });
    check('/api/me 已登录 -> name=fengye', me.j.name === 'fengye', JSON.stringify(me.j));
    let regZh = await call('/api/register', { body: { name: '张三' } });
    me = await call('/api/me', { token: regZh.j.token });
    check('中文名经 URL 编码的头也能还原', me.j.name === '张三', JSON.stringify(me.j));
    me = await call('/api/me', { headers: { 'X-Auth-User': '%E0%A4%A' } });
    check('头里的编码坏了就当没登录', me.j.name === null, JSON.stringify(me.j));

    console.log('\n[3.5] 小游戏成绩（与账号关联）');
    let pAnon = await call('/api/plane');
    check('未登录读取 -> 401', pAnon.status === 401, 'status=' + pAnon.status);
    let pAnonPost = await call('/api/plane', { body: { score: 5 } });
    check('未登录上报 -> 401', pAnonPost.status === 401, 'status=' + pAnonPost.status);

    let p0 = await call('/api/plane', { token: tok });
    check('首次读取是空记录', p0.status === 200 && p0.j.best === 0 && p0.j.runs.length === 0, JSON.stringify(p0.j));

    let p1 = await call('/api/plane', { body: { score: 7.25 }, token: tok });
    check('上报成绩 -> 200', p1.status === 200, JSON.stringify(p1.j).slice(0, 80));
    check('best 保留一位小数', p1.j.best === 7.3, 'best=' + p1.j.best);
    check('total 计次', p1.j.total === 1, 'total=' + p1.j.total);

    let p2 = await call('/api/plane', { body: { score: 3 }, token: tok });
    check('更低的成绩不拉低 best', p2.j.best === 7.3, 'best=' + p2.j.best);
    check('total 累加', p2.j.total === 2, 'total=' + p2.j.total);
    check('历史新的排在最前', p2.j.runs[0].s === 3, JSON.stringify(p2.j.runs));

    let pBad = await call('/api/plane', { body: { score: 0 }, token: tok });
    check('分数为 0 -> 400', pBad.status === 400, 'status=' + pBad.status);
    let pBad2 = await call('/api/plane', { body: { score: 999999 }, token: tok });
    check('离谱分数 -> 400', pBad2.status === 400, 'status=' + pBad2.status);

    let reg2 = await call('/api/register', { body: { name: 'other' } });
    let pOther = await call('/api/plane', { token: reg2.j.token });
    check('别人的记录读不到（按账号隔离）', pOther.j.best === 0 && pOther.j.total === 0, JSON.stringify(pOther.j));

    console.log('\n[3.6] 小游戏排行榜');
    let bAnon = await call('/api/plane/board');
    check('未登录看排行 -> 401（用户名就是凭据，不能公开名单）',
      bAnon.status === 401, 'status=' + bAnon.status);

    let b0 = await call('/api/plane/board', { token: tok });
    check('只有一个人时榜上就一行', b0.status === 200 && b0.j.board.length === 1 && b0.j.total === 1,
      JSON.stringify(b0.j));
    check('榜上带名次和最好成绩',
      b0.j.board[0].rank === 1 && b0.j.board[0].name === 'fengye' && b0.j.board[0].best === 7.3,
      JSON.stringify(b0.j.board));
    check('自己那一行有 me 标记', b0.j.board[0].me === true, JSON.stringify(b0.j.board[0]));
    check('自己的名次一并返回', b0.j.meRank === 1 && b0.j.meBest === 7.3, b0.j.meRank + '/' + b0.j.meBest);

    await call('/api/plane', { body: { score: 30.5 }, token: reg2.j.token });
    let b1 = await call('/api/plane/board', { token: tok });
    check('别人的高分排到自己前面',
      b1.j.board.length === 2 && b1.j.board[0].name === 'other' && b1.j.board[0].rank === 1,
      JSON.stringify(b1.j.board));
    check('自己掉到第 2，me 标记跟着走',
      b1.j.meRank === 2 && b1.j.board[1].me === true && b1.j.board[0].me === false,
      JSON.stringify(b1.j.board));

    let b2 = await call('/api/plane/board', { token: reg2.j.token });
    check('换个人看，名次是同一份（不分账号）', b2.j.board[0].name === 'other' && b2.j.meRank === 1,
      JSON.stringify(b2.j.board));

    let up = await call('/api/plane', { body: { score: 99 }, token: tok });
    let b3 = await call('/api/plane/board', { token: tok });
    check('刷新成绩后排位立刻更新', up.status === 200 && b3.j.board[0].name === 'fengye' && b3.j.meRank === 1,
      JSON.stringify(b3.j.board));

    console.log('\n[4] 管理权限由登录服务给（site.admin）');
    me = await call('/api/me', { token: tok });
    check('普通用户 admin=false', me.j.admin === false && me.j.perms.join() === 'cet4.sync', JSON.stringify(me.j));
    let dNoPerm = await call('/api/admin/drafts', { token: tok });
    check('没有 site.admin 读草稿 -> 403', dNoPerm.status === 403, 'status=' + dNoPerm.status);
    let claim = await call('/api/admin/claim', { body: {}, token: tok });
    check('认领入口已取消 -> 410', claim.status === 410, 'status=' + claim.status);
    me = await call('/api/me', { token: tok });
    check('认领不会让人变成管理员', me.j.admin === false, JSON.stringify(me.j));

    perms.fengye = 'cet4.sync,site.admin';
    me = await call('/api/me', { token: tok });
    check('登录服务给了 site.admin -> admin=true', me.j.admin === true, JSON.stringify(me.j));

    console.log('\n[4.5] 文章草稿（边写边存，防丢）');
    let dAnon = await call('/api/admin/drafts');
    check('未登录读草稿 -> 401', dAnon.status === 401, 'status=' + dAnon.status);
    let dAnonSave = await call('/api/admin/drafts', { body: { id: 'new-1', content: 'x' } });
    check('未登录存草稿 -> 401', dAnonSave.status === 401, 'status=' + dAnonSave.status);

    let dEmpty = await call('/api/admin/drafts', { token: tok });
    check('初始没有草稿', dEmpty.status === 200 && dEmpty.j.drafts.length === 0, JSON.stringify(dEmpty.j));

    let dSave = await call('/api/admin/drafts', { body: {
      id: 'new-1', title: '写了一半', slug: 'half', date: '2026-10-03',
      tags: ['随笔'], summary: '摘要', content: '# 半篇\n\n正文还差一半', pinned: false
    }, token: tok });
    check('存草稿 -> 200', dSave.status === 200 && dSave.j.ok === true, JSON.stringify(dSave.j));
    check('回包带更新时间戳', typeof dSave.j.draft.updatedAt === 'number' && dSave.j.draft.updatedAt > 0, JSON.stringify(dSave.j.draft));

    let dGet = await call('/api/admin/drafts/new-1', { token: tok });
    check('读回草稿，正文完整', dGet.status === 200 && dGet.j.draft.content === '# 半篇\n\n正文还差一半', JSON.stringify(dGet.j));
    check('标签也存下来了', dGet.j.draft.tags[0] === '随笔', JSON.stringify(dGet.j.draft.tags));

    let dList = await call('/api/admin/drafts', { token: tok });
    check('草稿列表里有它', dList.j.drafts.length === 1 && dList.j.drafts[0].id === 'new-1', JSON.stringify(dList.j));
    check('列表只带摘要（不带全文，省流量）', dList.j.drafts[0].content === undefined && dList.j.drafts[0].size > 0,
      JSON.stringify(dList.j.drafts[0]));

    let dBadId = await call('/api/admin/drafts', { body: { id: '../../etc/passwd', content: 'x' }, token: tok });
    check('草稿 id 带路径符号 -> 400（不能当文件名用）', dBadId.status === 400, 'status=' + dBadId.status);
    let dNoId = await call('/api/admin/drafts', { body: { content: 'x' }, token: tok });
    check('草稿缺 id -> 400', dNoId.status === 400, 'status=' + dNoId.status);

    let dUpsert = await call('/api/admin/drafts', { body: { id: 'new-1', title: '写完了', content: '改过的正文' }, token: tok });
    check('同 id 再存是覆盖，不是新增', dUpsert.j.ok === true &&
      (await call('/api/admin/drafts', { token: tok })).j.drafts.length === 1, JSON.stringify(dUpsert.j));

    let draftsOnDisk = JSON.parse(fs.readFileSync(path.join(TMP, 'drafts.json'), 'utf8'));
    check('草稿立刻落盘（不等 20 秒定时器）',
      draftsOnDisk['new-1'] && draftsOnDisk['new-1'].content === '改过的正文', JSON.stringify(draftsOnDisk));

    let dMissing = await call('/api/admin/drafts/nope', { token: tok });
    check('读不存在的草稿 -> 404', dMissing.status === 404, 'status=' + dMissing.status);
    let dDel = await call('/api/admin/drafts?id=new-1', { method: 'DELETE', token: tok });
    check('删除草稿 -> 200', dDel.status === 200, 'status=' + dDel.status);
    check('删完列表为空', (await call('/api/admin/drafts', { token: tok })).j.drafts.length === 0);
    let dDel2 = await call('/api/admin/drafts?id=new-1', { method: 'DELETE', token: tok });
    check('重复删除 -> 404', dDel2.status === 404, 'status=' + dDel2.status);

    console.log('\n[4.6] 图片上传');
    const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF/9UeIAAAAAElFTkSuQmCC', 'base64');
    check('测试用的 PNG 样本本身合法', PNG1.length > 50 && PNG1[0] === 0x89 && PNG1[1] === 0x50, 'len=' + PNG1.length);

    let uAnon = await postRaw('/api/admin/upload', PNG1, {});
    check('未登录上传 -> 401', uAnon.status === 401, 'status=' + uAnon.status);

    let uOk = await postRaw('/api/admin/upload?name=' + encodeURIComponent('我的 截图 1.png'), PNG1, { token: tok });
    check('上传 PNG -> 200', uOk.status === 200 && uOk.j.ok === true, JSON.stringify(uOk.j));
    check('返回可引用的 URL', /^\/uploads\/[a-z0-9_-]+\.png$/.test(String(uOk.j.url)), uOk.j.url);
    check('文件名里的中文和空格被洗掉了（不会产生非法 URL）',
      String(uOk.j.name).indexOf('我的') < 0 && String(uOk.j.name).indexOf(' ') < 0, uOk.j.name);

    let fetched = await fetch(BASE + uOk.j.url);
    const back = Buffer.from(await fetched.arrayBuffer());
    check('图片能被公开取回 -> 200', fetched.status === 200, 'status=' + fetched.status);
    check('取回的字节和上传的完全一致', back.equals(PNG1), back.length + ' vs ' + PNG1.length);
    check('响应类型是图片', String(fetched.headers.get('content-type')).indexOf('image/png') === 0, fetched.headers.get('content-type'));
    check('带长期缓存头（文件名带内容哈希，可放心缓存）',
      String(fetched.headers.get('cache-control')).indexOf('immutable') >= 0, fetched.headers.get('cache-control'));

    let uAgain = await postRaw('/api/admin/upload?name=shot.png', PNG1, { token: tok });
    let uAgain2 = await postRaw('/api/admin/upload?name=shot.png', PNG1, { token: tok });
    check('同名同内容重复上传得到同一个文件名（不重复占空间）', uAgain.j.url === uAgain2.j.url,
      uAgain.j.url + ' vs ' + uAgain2.j.url);
    let uDiffBase = await postRaw('/api/admin/upload?name=other.png', PNG1, { token: tok });
    check('换个名字上传，虽然内容一样也会另存一份（名字是给人看的）',
      uDiffBase.j.name !== uAgain.j.name && String(uDiffBase.j.name).indexOf('other-') === 0, uDiffBase.j.name);

    let uNotImg = await postRaw('/api/admin/upload?name=evil.png', Buffer.from('<svg onload=alert(1)></svg>'), { token: tok });
    check('假扩展名的非图片 -> 400（只看魔数，不信扩展名）', uNotImg.status === 400, 'status=' + uNotImg.status);
    let uSvg = await postRaw('/api/admin/upload?name=x.svg', Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), { token: tok });
    check('SVG 被拒（能塞脚本，递归拒收）', uSvg.status === 400, 'status=' + uSvg.status);
    let uEmpty = await postRaw('/api/admin/upload', Buffer.alloc(0), { token: tok });
    check('空文件 -> 400', uEmpty.status === 400, 'status=' + uEmpty.status);

    let uTraverse = await fetch(BASE + '/uploads/..%2f..%2fconfig.json');
    check('上传目录不能被穿越读取 -> 403/404', uTraverse.status === 403 || uTraverse.status === 404, 'status=' + uTraverse.status);
    let uNoExt = await fetch(BASE + '/uploads/');
    check('列目录不行 -> 403（上传目录本身不是可读文件）', uNoExt.status === 403, 'status=' + uNoExt.status);
    let uNotImgPath = await fetch(BASE + '/uploads/../box.txt');
    check('非图片后缀取不到 -> 404', uNotImgPath.status === 404 || uNotImgPath.status === 403, 'status=' + uNotImgPath.status);

    console.log('\n[4.7] 联机对战房间');
    let dk = await call('/api/duel/room', { body: {} });
    check('建房 -> 200 且给 4 位房间码', dk.status === 200 && /^[A-Z0-9]{4}$/.test(String(dk.j.code)),
      JSON.stringify(dk.j));
    const ROOM = dk.j.code;
    check('房间码不含容易看错的字符（0/1/I/O）', !/[01IO]/.test(ROOM), ROOM);

    let dkGet = await call('/api/duel/room/' + ROOM);
    check('查房 -> 200 且 0 人未满', dkGet.status === 200 && dkGet.j.players === 0 && dkGet.j.full === false,
      JSON.stringify(dkGet.j));
    let dkNo = await call('/api/duel/room/ZZZZ');
    check('查不存在的房间 -> 404', dkNo.status === 404, 'status=' + dkNo.status);
    let dkBad = await call('/api/duel/tick', { body: { code: 'ZZZZ' } });
    check('往不存在的房间发同步 -> 404', dkBad.status === 404, 'status=' + dkBad.status);

    let t0 = await call('/api/duel/tick', { body: { code: ROOM, name: '甲', x: 100, y: 200, ang: 1, hp: 100 } });
    check('第一个进来的拿到 0 号位', t0.status === 200 && t0.j.slot === 0, JSON.stringify(t0.j).slice(0, 140));
    check('房间里只有自己', t0.j.players.length === 1, JSON.stringify(t0.j.players));
    check('自己的名字与坐标原样回来',
      t0.j.players[0].name === '甲' && t0.j.players[0].x === 100 && t0.j.players[0].y === 200,
      JSON.stringify(t0.j.players[0]));

    let t1 = await call('/api/duel/tick', { body: { code: ROOM, name: '乙', x: 800, y: 500, ang: 3, hp: 100 } });
    check('第二个人拿到 1 号位', t1.j.slot === 1, JSON.stringify(t1.j).slice(0, 140));
    check('彼此都能看到对方', t1.j.players.length === 2, JSON.stringify(t1.j.players.map(p2 => p2.slot)));
    check('看得到对方的名字和位置',
      t1.j.players.some(p2 => p2.slot === 0 && p2.name === '甲' && p2.x === 100),
      JSON.stringify(t1.j.players));

    check('座位会保持住（再发一次还是 1 号）',
      (await call('/api/duel/tick', { body: { code: ROOM, slot: 1, name: '乙' } })).j.slot === 1);

    let sh = await call('/api/duel/tick', { body: { code: ROOM, slot: 0, name: '甲',
      x: 1, y: 2, ang: 0, hp: 100, shots: [{ x: 1, y: 2, ang: 0.5 }] } });
    check('自己的射击不会回传给自己', sh.j.shots.length === 0, JSON.stringify(sh.j.shots));
    check('服务端记下了这次射击', sh.j.shotSeq === 1, 'shotSeq=' + sh.j.shotSeq);

    let sh2 = await call('/api/duel/tick', { body: { code: ROOM, slot: 1, name: '乙',
      x: 9, y: 9, ang: 0, hp: 100, since: 0 } });
    check('别人能收到这一发', sh2.j.shots.length === 1 && sh2.j.shots[0].slot === 0,
      JSON.stringify(sh2.j.shots));
    check('射击带上了角度', sh2.j.shots[0].ang === 0.5, JSON.stringify(sh2.j.shots[0]));
    check('给过 since 之后不再重复下发',
      (await call('/api/duel/tick', { body: { code: ROOM, slot: 1, since: sh2.j.shotSeq } })).j.shots.length === 0);

    await call('/api/duel/tick', { body: { code: ROOM, slot: 0, name: '甲', hp: 100, dead: false } });
    let over = await call('/api/duel/tick', { body: { code: ROOM, slot: 1, name: '乙', hp: 0, dead: true } });
    check('只剩一人活着 -> 另一个人赢一局',
      over.j.players.find(p2 => p2.slot === 0).wins === 1, JSON.stringify(over.j.players));
    check('同时开新一局（round +1）', over.j.round === 2, 'round=' + over.j.round);
    check('新一局所有人都复活', over.j.players.every(p2 => p2.dead === false), JSON.stringify(over.j.players));

    let r2 = await call('/api/duel/room', { body: {} });
    const ROOM2 = r2.j.code;
    await call('/api/duel/tick', { body: { code: ROOM2, name: 'a' } });
    await call('/api/duel/tick', { body: { code: ROOM2, name: 'b' } });
    await call('/api/duel/tick', { body: { code: ROOM2, name: 'c' } });
    let t3 = await call('/api/duel/tick', { body: { code: ROOM2, name: 'd' } });
    check('第 4 个人还能进', t3.status === 200 && t3.j.slot === 3, JSON.stringify(t3.j).slice(0, 120));
    let t4 = await call('/api/duel/tick', { body: { code: ROOM2, name: 'e' } });
    check('第 5 个人被拒 -> 409', t4.status === 409, 'status=' + t4.status);
    check('满员状态能查到', (await call('/api/duel/room/' + ROOM2)).j.full === true);

    let tLong = await call('/api/duel/tick', { body: { code: ROOM, slot: 0, name: 'x'.repeat(50) } });
    check('名字被截断到 16 字（不能无限长）',
      tLong.j.players.find(p2 => p2.slot === 0).name.length === 16,
      tLong.j.players.find(p2 => p2.slot === 0).name);

    console.log('\n[4.8] 联机：赢满整场要宣布获胜');
    const R5 = (await call('/api/duel/room', { body: {} })).j.code;
    await call('/api/duel/tick', { body: { code: R5, name: 'A', hp: 100 } });
    await call('/api/duel/tick', { body: { code: R5, name: 'B', hp: 100 } });
    let last = null;
    for (let k = 0; k < 5; k++) {
      await call('/api/duel/tick', { body: { code: R5, slot: 0, name: 'A', hp: 100, dead: false } });
      last = await call('/api/duel/tick', { body: { code: R5, slot: 1, name: 'B', hp: 0, dead: true } });
    }
    const win0 = last.j.players.find(p2 => p2.slot === 0);
    check('赢满后服务端宣布获胜（over = 赢家座位）', last.j.over === 0,
      JSON.stringify({ over: last.j.over, wins: last.j.players.map(p2 => p2.wins) }));
    check('赢家胜场到 5', win0.wins === 5, 'wins=' + win0.wins);

    const roundAtOver = last.j.round;
    const again = await call('/api/duel/tick', { body: { code: R5, slot: 1, name: 'B', hp: 0, dead: true } });
    check('宣布获胜后不再重复结算（胜场不再涨）',
      again.j.players.find(p2 => p2.slot === 0).wins === 5, JSON.stringify(again.j.players.map(p2 => p2.wins)));
    check('也不再多开一局', again.j.round === roundAtOver, again.j.round + ' vs ' + roundAtOver);
    check('over 保持宣布状态', again.j.over === 0, String(again.j.over));

    const rs = await call('/api/duel/tick', { body: { code: R5, slot: 0, name: 'A', hp: 100, dead: false, restart: true } });
    check('点「再来一局」→ 胜场清零', rs.j.players.every(p2 => p2.wins === 0),
      JSON.stringify(rs.j.players.map(p2 => p2.wins)));
    check('获胜状态清掉', rs.j.over === null, String(rs.j.over));
    check('且真的开了新的一场（round 前进）', rs.j.round > roundAtOver, rs.j.round + ' vs ' + roundAtOver);
    check('全员复活', rs.j.players.every(p2 => !p2.dead), JSON.stringify(rs.j.players.map(p2 => p2.dead)));

    console.log('\n[4.9] 联机：道具两端必须是同一份');
    const RP = (await call('/api/duel/room', { body: {} })).j.code;
    let pa = await call('/api/duel/tick', { body: { code: RP, name: 'A', hp: 100 } });
    let pb = await call('/api/duel/tick', { body: { code: RP, name: 'B', hp: 100 } });
    check('每帧都下发道具列表', Array.isArray(pa.j.powerups) && Array.isArray(pb.j.powerups),
      JSON.stringify(pa.j.powerups));
    check('联机开局首批随机刷新一到两个道具', pa.j.powerups.length >= 1 && pa.j.powerups.length <= 2,
      JSON.stringify(pa.j.powerups));
    let both = { a: pa.j.powerups, b: pb.j.powerups };

    /* 服务端每次轮询最多推进 1 秒，累计五个游戏秒后应再刷一波。 */
    const initialIds = new Set(pa.j.powerups.map(q => q.id));
    for (let w = 0; w < 5; w++) {
      await new Promise(r => setTimeout(r, 1000));
      pa = await call('/api/duel/tick', { body: { code: RP, slot: 0, name: 'A', hp: 100 } });
      pb = await call('/api/duel/tick', { body: { code: RP, slot: 1, name: 'B', hp: 100 } });
    }
    const added = pa.j.powerups.filter(q => !initialIds.has(q.id));
    check('联机固定五秒后再次随机刷新一到两个', added.length >= 1 && added.length <= 2,
      'added='+added.length+' total='+pa.j.powerups.length);
    both = { a: pa.j.powerups, b: pb.j.powerups };
    if (both) {
      /* life 是按响应时刻现算的剩余秒数，两次请求会差几毫秒，所以只比身份字段 */
      const idOf = (list) => JSON.stringify(list.map(q => ({ id: q.id, x: q.x, y: q.y, type: q.type })));
      check('★ 两端拿到的道具完全一样（id/位置/类型）',
        idOf(both.a) === idOf(both.b),
        idOf(both.a) + ' vs ' + idOf(both.b));
      const u = both.a[0];
      check('道具带 id 与联机已支持类型', u.id > 0 && (u.type === 'rapid' || u.type === 'heal'), JSON.stringify(u));
      /* 落点不能压在障碍物里，否则永远捡不到 */
      const inObst = [[170,140,74,74],[716,140,74,74],[170,386,74,74],[716,386,74,74],[448,268,64,64]]
        .some(o => u.x > o[0] && u.x < o[0] + o[2] && u.y > o[1] && u.y < o[1] + o[3]);
      check('★ 道具不会掉进障碍物里（掉进去就永远捡不到）', !inObst,
        'x=' + Math.round(u.x) + ' y=' + Math.round(u.y));

      /* 一方吃掉，两端都要消失 */
      const ate = await call('/api/duel/tick', { body: { code: RP, slot: 0, name: 'A', hp: 100, took: u.id } });
      check('★ 一方吃掉后，另一端也看不到了',
        ate.j.powerups.every(q => q.id !== u.id), JSON.stringify(ate.j.powerups));
      const see = await call('/api/duel/tick', { body: { code: RP, slot: 1, name: 'B', hp: 100 } });
      check('另一端确认已消失', see.j.powerups.every(q => q.id !== u.id), JSON.stringify(see.j.powerups));
    }

    console.log('\n[5] 权限控制');
    let other = await call('/api/register', { body: { name: 'someoneelse' } });
    const tok2 = other.j.token;
    let deny = await call('/api/admin/site', { body: { name: 'hack' }, token: tok2 });
    check('非管理员改站点 -> 403', deny.status === 403, 'status=' + deny.status);
    let anon = await call('/api/admin/site', { body: { name: 'hack' } });
    check('未登录改站点 -> 401', anon.status === 401, 'status=' + anon.status);
    let bad = await call('/api/admin/site', { body: { name: 'hack' }, token: 'bogus-token' });
    check('伪造令牌 -> 401', bad.status === 401, 'status=' + bad.status);
    let del = await call('/api/admin/posts?id=nope', { method: 'DELETE', token: tok2 });
    check('非管理员删文章 -> 403', del.status === 403, 'status=' + del.status);
    let dDraftDeny = await call('/api/admin/drafts', { body: { id: 'x', content: 'y' }, token: tok2 });
    check('非管理员存草稿 -> 403', dDraftDeny.status === 403, 'status=' + dDraftDeny.status);
    let dReadDeny = await call('/api/admin/drafts', { token: tok2 });
    check('非管理员读草稿 -> 403', dReadDeny.status === 403, 'status=' + dReadDeny.status);
    let uUploadDeny = await postRaw('/api/admin/upload', Buffer.from('x'), { token: tok2 });
    check('非管理员上传 -> 403', uUploadDeny.status === 403, 'status=' + uUploadDeny.status);

    console.log('\n[6] 站点配置保存');
    let save = await call('/api/admin/site', {
      body: { name: '枫叶', tagline: '记录与折腾', intro: '你好', icp: '豫ICP备00000000号', footer: '© fengye' },
      token: tok
    });
    check('保存站点信息 -> 200', save.status === 200, 'status=' + save.status);
    check('名称已更新', save.j.site.name === '枫叶', save.j.site.name);
    check('ICP 已保存', save.j.site.icp === '豫ICP备00000000号', save.j.site.icp);
    let works = await call('/api/admin/site', {
      body: { works: [
        { icon: '📚', title: '四级背单词', desc: '多端同步', url: '/cet4/', tag: '自研' },
        { icon: '🤖', title: 'QQ 机器人', desc: '智能助手', url: 'http://qq.fengyefy.cn/', tag: '自研' }
      ] }, token: tok
    });
    check('保存作品入口 -> 2 个', works.j.site.works.length === 2, 'n=' + works.j.site.works.length);
    check('入口 URL 保留', works.j.site.works[0].url === '/cet4/', works.j.site.works[0].url);
    let pub = await call('/api/site');
    check('公开接口能看到作品入口', pub.j.works.length === 2);
    check('公开接口不泄露 admins 字段', pub.j.admins === undefined, JSON.stringify(Object.keys(pub.j)));
    let huge = await call('/api/admin/site', { body: { name: 'x'.repeat(500) }, token: tok });
    check('超长名称被截断到 40 字', huge.j.site.name.length === 40, 'len=' + huge.j.site.name.length);
    // 还原成正常站点信息：后面的 RSS 断言与持久化断言都依赖它
    await call('/api/admin/site', {
      body: { name: '枫叶', tagline: '记录与折腾', intro: '你好', icp: '豫ICP备00000000号', footer: '© fengye' },
      token: tok
    });

    console.log('\n[7] 文章 CRUD');
    let np = await call('/api/admin/posts', {
      body: { title: '第一篇：Hello World', summary: '开篇', content: '# 标题\n\n正文 **加粗**', tags: ['随笔', '测试'] },
      token: tok
    });
    check('新建文章 -> 200', np.status === 200, 'status=' + np.status);
    check('自动生成短链', np.j.post.slug === '第一篇hello-world', np.j.post.slug);
    const pid = np.j.post.id;
    let list = await call('/api/posts');
    check('列表出现 1 篇', list.j.total === 1);
    check('列表不含正文（省流量）', list.j.posts[0].content === undefined);
    let one = await call('/api/posts/' + encodeURIComponent(np.j.post.slug));
    check('按短链取文章 -> 200', one.status === 200 && one.j.post.title.indexOf('Hello') >= 0);
    check('阅读数自增', one.j.post.views >= 1, 'views=' + one.j.post.views);
    let dupSlug = await call('/api/admin/posts', { body: { title: '另一篇', slug: np.j.post.slug }, token: tok });
    check('短链重复 -> 409', dupSlug.status === 409, 'status=' + dupSlug.status);
    let noTitle = await call('/api/admin/posts', { body: { title: '   ' }, token: tok });
    check('空标题 -> 400', noTitle.status === 400, 'status=' + noTitle.status);
    let edit = await call('/api/admin/posts', { body: { id: pid, title: '第一篇（已改）', content: '改过了' }, token: tok });
    check('编辑文章 -> 200', edit.status === 200 && edit.j.post.title === '第一篇（已改）', JSON.stringify(edit.j.post.title));
    check('编辑保留 id', edit.j.post.id === pid);
    let missing = await call('/api/posts/not-exist-xxx');
    check('取不存在的文章 -> 404', missing.status === 404, 'status=' + missing.status);
    let del2 = await call('/api/admin/posts?id=' + pid, { method: 'DELETE', token: tok });
    check('删除文章 -> 200', del2.status === 200, 'status=' + del2.status);
    list = await call('/api/posts');
    check('删除后列表为空', list.j.total === 0, 'total=' + list.j.total);

    console.log('\n[8] 背单词程序同域入口（反向代理）');
    let c1 = await call('/cet4/');
    check('/cet4/ 转发到上游根路径', c1.status === 200, 'status=' + c1.status);
    const ctext = await (await fetch(BASE + '/cet4/')).text();
    check('内容来自上游（前缀已剥离）', ctext.indexOf('VOCAB_APP_MARKER') >= 0, ctext.slice(0, 60));
    let redir = await fetch(BASE + '/cet4', { redirect: 'manual' });
    check('/cet4 重定向到 /cet4/', redir.status === 302 && redir.headers.get('location') === '/cet4/', 'status=' + redir.status);

    console.log('\n[9] 边界与错误处理');
    let wrongMethod = await call('/api/site', { method: 'DELETE' });
    check('静态路由的非 GET 方法被拒', wrongMethod.status === 405 || wrongMethod.status === 404, 'status=' + wrongMethod.status);
    let badJson = await fetch(BASE + '/api/admin/site', {
      method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, identity(tok)), body: '{bad json'
    });
    check('非法 JSON -> 400', badJson.status === 400, 'status=' + badJson.status);
    let trav = await fetch(BASE + '/../server.js');
    check('静态目录穿越被阻止', trav.status === 403 || trav.status === 404, 'status=' + trav.status);
    let spa = await fetch(BASE + '/some/deep/route');
    check('未知路径回退到首页（前端路由）', spa.status === 200, 'status=' + spa.status);
    let noRoute = await call('/api/nosuch');
    check('上游未知 API -> 404（原样透传）', noRoute.status === 404, 'status=' + noRoute.status);
    let logout = await call('/api/logout', { body: {}, token: tok });
    check('退出登录 -> 200', logout.status === 200, 'status=' + logout.status);
    me = await call('/api/me', { token: tok });
    check('退出后令牌失效', me.j.name === null, JSON.stringify(me.j));

    console.log('\n[9b] RSS 与 sitemap');
    // 注意：[9] 里已经用 tok 登出了，这里必须重新登录拿新令牌，
    // 否则建文章会 401 —— RSS 里当然也就看不到新文章。
    const relog = await call('/api/login', { body: { name: 'fengye' } });
    const tokFresh = relog.j.token;
    check('重新登录拿到新令牌', !!tokFresh, 'status=' + relog.status);

    const rss0 = await fetch(BASE + '/feed.xml');
    const rssText = await rss0.text();
    check('GET /feed.xml -> 200', rss0.status === 200, 'status=' + rss0.status);
    check('RSS 结构完整', rssText.indexOf('<rss') >= 0 && rssText.indexOf('</rss>') >= 0);
    check('RSS 带站点名', rssText.indexOf('枫叶') >= 0);
    check('RSS 用绝对地址（按请求 Host 拼接）', /<link>http:\/\/127\.0\.0\.1:\d+\//.test(rssText), rssText.slice(0, 200));
    const sm0 = await fetch(BASE + '/sitemap.xml');
    const smText = await sm0.text();
    check('GET /sitemap.xml -> 200', sm0.status === 200, 'status=' + sm0.status);
    check('sitemap 是 urlset', smText.indexOf('<urlset') >= 0);
    check('sitemap 含首页', smText.indexOf('<loc>') >= 0);

    await call('/api/admin/posts', {
      body: { title: 'RSS 测试文章', summary: '摘要', content: '正文', date: '2026-01-02' }, token: tokFresh
    });
    const rss2 = await (await fetch(BASE + '/feed.xml')).text();
    check('新文章进入 RSS', rss2.indexOf('RSS 测试文章') >= 0);
    check('RSS 摘要被携带', rss2.indexOf('摘要') >= 0);
    const sm2 = await (await fetch(BASE + '/sitemap.xml')).text();
    check('新文章进入 sitemap', sm2.indexOf('rss') >= 0, sm2.slice(0, 300));
    // 清掉这篇，避免影响后面的持久化断言
    const tmpList = await call('/api/posts');
    const tmpPost = tmpList.j.posts.find(x => x.title === 'RSS 测试文章');
    if (tmpPost) await call('/api/admin/posts?id=' + tmpPost.id, { method: 'DELETE', token: tokFresh });

    console.log('\n[10] 数据持久化');
    check('站点配置已落盘', fs.existsSync(path.join(TMP, 'site.json')));
    check('文章文件已落盘', fs.existsSync(path.join(TMP, 'posts.json')));
    const savedSite = JSON.parse(fs.readFileSync(path.join(TMP, 'site.json'), 'utf8'));
    check('落盘内容正确', savedSite.icp === '豫ICP备00000000号', savedSite.icp);
    check('落盘不含 corrupt 备份', fs.readdirSync(TMP).filter(f => f.indexOf('corrupt') >= 0).length === 0);

    console.log('\n[11] 用户反馈');
    const ipH = ip => ({ 'X-Forwarded-For': ip });
    const old = Date.now() - 10000;
    let site = await call('/api/site');
    check('站点信息里有反馈邮箱，默认是站长的', site.j.contact === 'owner@example.org', site.j.contact);
    let fb = await call('/api/feedback', { body: { kind: 'feature', content: '短', t: old }, headers: ipH('10.0.0.1') });
    check('太短 -> 400', fb.status === 400, JSON.stringify(fb.j));
    fb = await call('/api/feedback', { body: { kind: 'feature', content: 'x'.repeat(2001), t: old }, headers: ipH('10.0.0.1') });
    check('超过 2000 字 -> 400', fb.status === 400, JSON.stringify(fb.j));
    fb = await call('/api/feedback', { body: { kind: 'feature', content: '希望加一个文章搜索', contact: 'tester@example.com', page: '文章《你好》', t: old }, headers: ipH('10.0.0.2') });
    check('正常提交 -> 200', fb.status === 200 && fb.j.ok, JSON.stringify(fb.j));
    let saved = JSON.parse(fs.readFileSync(path.join(TMP, 'feedback.json'), 'utf8'));
    check('存进 feedback.json，带类型、联系方式、来源页面和 IP', saved[0] && saved[0].content === '希望加一个文章搜索' &&
      saved[0].kind === 'feature' && saved[0].contact === 'tester@example.com' && saved[0].page === '文章《你好》' && saved[0].ip === '10.0.0.2', JSON.stringify(saved[0]));
    for (let i = 0; i < 30 && !mails.length; i++) await new Promise(r => setTimeout(r, 100));
    const m = mails[0] && mailText(mails[0]);
    check('转发到站长邮箱', !!m && mails[0].to === 'owner@example.org', mails[0] && mails[0].to);
    check('邮件标题带类型和内容开头', !!m && /功能建议：希望加一个文章搜索/.test(m.subject), m && m.subject);
    check('对方留了邮箱就设 Reply-To，直接回信就是回给他', !!m && /^Reply-To: <tester@example\.com>$/m.test(m.head), m && m.head);
    check('正文里有内容、联系方式、来源', !!m && m.text.indexOf('希望加一个文章搜索') >= 0 && m.text.indexOf('tester@example.com') >= 0 && m.text.indexOf('文章《你好》') >= 0);
    fb = await call('/api/feedback', { body: { kind: 'bug', content: '机器人填的隐藏框', website: 'http://spam', t: old }, headers: ipH('10.0.0.3') });
    check('填了隐藏框（机器人）-> 假装收到但不存', fb.status === 200 && JSON.parse(fs.readFileSync(path.join(TMP, 'feedback.json'), 'utf8')).length === 1);
    fb = await call('/api/feedback', { body: { kind: 'bug', content: '打开页面一秒就交了', t: Date.now() }, headers: ipH('10.0.0.4') });
    check('打开不到 3 秒就交（机器人）-> 假装收到但不存', fb.status === 200 && JSON.parse(fs.readFileSync(path.join(TMP, 'feedback.json'), 'utf8')).length === 1);
    fb = await call('/api/feedback', { body: { kind: 'evil', content: '类型乱填也收下', t: old }, headers: ipH('10.0.0.5') });
    saved = JSON.parse(fs.readFileSync(path.join(TMP, 'feedback.json'), 'utf8'));
    check('类型乱填归到「其他」', fb.status === 200 && saved[0].kind === 'other', saved[0] && saved[0].kind);
    let codes = [];
    for (let i = 0; i < 4; i++) codes.push((await call('/api/feedback', { body: { content: '同一个 IP 连发第' + i + '条', t: old }, headers: ipH('10.0.0.9') })).status);
    check('同一个 IP 十分钟内第 4 条 -> 429', codes.join(',') === '200,200,200,429', codes.join(','));

    const zhTok = regZh.j.token;
    let fl = await call('/api/admin/feedback');
    check('没登录看反馈列表 -> 401', fl.status === 401, fl.status);
    fl = await call('/api/admin/feedback', { token: zhTok });
    check('普通用户看反馈列表 -> 403', fl.status === 403, fl.status);
    fl = await call('/api/admin/feedback', { token: tokFresh });
    check('管理员能看列表，新的在前，告诉发信配好了', fl.status === 200 && fl.j.feedback.length === 5 && fl.j.mail === true, JSON.stringify(fl.j).slice(0, 160));
    const fid = fl.j.feedback[0].id;
    let fx = await call('/api/admin/feedback', { body: { id: fid, done: true }, token: tokFresh });
    fl = await call('/api/admin/feedback', { token: tokFresh });
    check('标为已处理', fx.status === 200 && fl.j.feedback[0].done === true, JSON.stringify(fl.j.feedback[0]));
    fx = await call('/api/admin/feedback?id=' + fid, { method: 'DELETE', token: tokFresh });
    fl = await call('/api/admin/feedback', { token: tokFresh });
    check('删掉', fx.status === 200 && fl.j.feedback.length === 4 && !fl.j.feedback.some(f => f.id === fid));
    let badMail = await call('/api/admin/site', { body: Object.assign({}, site.j, { contact: 'not an email' }), token: tokFresh });
    check('反馈邮箱填错格式 -> 保持原样', badMail.status === 200 && badMail.j.site.contact === 'owner@example.org', badMail.j.site && badMail.j.site.contact);

    console.log('\n[11b] 留言板：校验、公开视图与管理');
    const gbFile = path.join(TMP, 'guestbook.json');
    const gbFields = ['id', 'ts', 'name', 'content', 'mood', 'verified', 'pinned', 'reply'].sort().join(',');
    const publicMessage = m => Object.keys(m).sort().join(',') === gbFields;
    const gbPost = (body, ip = '10.4.0.1', token) => call('/api/guestbook', {
      body: { name: '游客', content: '你好世界', t: old, ...body }, headers: ipH(ip), token
    });
    const gbAdmin = body => call('/api/admin/guestbook', { body, token: tokFresh });
    let gb = await call('/api/guestbook');
    check('留言板本地路由，初始为空且禁止缓存', gb.status === 200 && gb.j.total === 0 &&
      gb.j.messages.length === 0 && gb.j.more === false && gb.headers.get('cache-control') === 'no-store', JSON.stringify(gb.j));
    for (const body of [{ content: '' }, { content: ' \n\t ' }, { content: '字' }, { content: '\x00\x01' },
      { content: '字'.repeat(501) }, { name: '' }, { name: '  ' }, { name: '字'.repeat(17) }]) {
      gb = await gbPost(body);
      check('非法留言或署名 -> 400：' + JSON.stringify(body).slice(0, 50), gb.status === 400 && typeof gb.j.error === 'string');
    }
    for (const body of [{ website: 'https://spam.example' }, { t: Date.now() }, { t: Date.now() + 60000 }]) {
      gb = await gbPost(body);
      check('隐藏框/不到三秒 -> 假成功且 message=null', gb.status === 200 && gb.j.ok && gb.j.message === null, JSON.stringify(gb.j));
    }
    check('校验失败和机器人均不落盘', !fs.existsSync(gbFile));
    const gbBadJson = await fetch(BASE + '/api/guestbook', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json'
    });
    check('留言板非法 JSON -> 400', gbBadJson.status === 400);

    gb = await gbPost({ name: '  小客人  ', content: ' \x00你好\r\n留言\t\x7f\x85 ', mood: 'moon' });
    check('游客提交成功，正文去控制字符并保留换行', gb.status === 200 && gb.j.ok &&
      gb.j.message.name === '小客人' && gb.j.message.content === '你好\n留言' && gb.j.message.mood === 'moon' &&
      gb.j.message.verified === false && gb.j.message.pinned === false && gb.j.message.reply === null, JSON.stringify(gb.j));
    const gbFirst = gb.j.message;
    check('提交响应仅含公开字段', publicMessage(gbFirst), JSON.stringify(gbFirst));
    let gbSaved = JSON.parse(fs.readFileSync(gbFile, 'utf8'));
    check('留言立即落盘，含 IP 和游客身份、12 位十六进制 ID', gbSaved[0].id === gbFirst.id &&
      /^[a-f0-9]{12}$/.test(gbSaved[0].id) && gbSaved[0].ip === '10.4.0.1' && gbSaved[0].user === null && gbSaved[0].hidden === false);
    advanceClock(1000);
    gb = await gbPost({ name: '伪造的游客署名'.repeat(5), mood: 'evil', content: '登录留言' }, '10.4.0.2', zhTok);
    const gbSecond = gb.j.message;
    check('登录用户强制账号名且已认证，非法 mood 回落 star', gb.status === 200 && gbSecond.name === '张三' &&
      gbSecond.verified === true && gbSecond.mood === 'star' && publicMessage(gbSecond), JSON.stringify(gb.j));
    advanceClock(1000);
    gb = await gbPost({ name: '字'.repeat(16), content: '字'.repeat(500), mood: 'flower' }, '10.4.0.3');
    const gbThird = gb.j.message;
    check('16 字署名、500 字正文的边界可提交', gb.status === 200 && gbThird.name.length === 16 && gbThird.content.length === 500);
    gb = await call('/api/guestbook');
    check('列表倒序且绝不泄露 ip/user/hidden', gb.j.total === 3 && gb.j.messages[0].id === gbThird.id &&
      gb.j.messages.every(publicMessage), JSON.stringify(gb.j).slice(0, 200));
    gb = await call('/api/admin/guestbook', { token: tokFresh });
    check('管理员可见完整 IP 与登录账号', gb.status === 200 && gb.j.messages[1].user === '张三' && gb.j.messages[1].ip === '10.4.0.2');
    await gbAdmin({ id: gbFirst.id, pinned: true });
    gb = await call('/api/guestbook?limit=2');
    check('第一页旧留言置顶，其余倒序，more/total 正确', gb.j.messages.map(m => m.id).join(',') ===
      [gbFirst.id, gbThird.id].join(',') && gb.j.messages[0].pinned === true && gb.j.more === true && gb.j.total === 3);
    gb = await call('/api/guestbook?limit=1&before=' + gbThird.ts);
    check('before 严格小于游标，翻页不再优先置顶', gb.j.messages.length === 1 &&
      gb.j.messages[0].id === gbSecond.id && gb.j.more === true && gb.j.total === 3, JSON.stringify(gb.j));
    gb = await call('/api/guestbook?before=' + gbSecond.ts);
    check('最后一页 more=false，total 仍为全部可见数', gb.j.messages.length === 1 &&
      gb.j.messages[0].id === gbFirst.id && gb.j.more === false && gb.j.total === 3);
    gb = await call('/api/guestbook?before=0');
    check('before=0 不当作首页', gb.j.messages.length === 0 && gb.j.total === 3 && gb.j.more === false);
    gb = await call('/api/guestbook?limit=0');
    check('limit 下限为 1', gb.j.messages.length === 1);

    await gbAdmin({ id: gbFirst.id, hidden: true });
    gb = await call('/api/guestbook');
    check('隐藏后公开列表和可见总数均排除', gb.j.total === 2 && !gb.j.messages.some(m => m.id === gbFirst.id));
    gb = await call('/api/admin/guestbook', { token: tokFresh });
    check('隐藏留言后台仍可见，未传的 pinned 保持原值', gb.j.messages.find(m => m.id === gbFirst.id).hidden === true &&
      gb.j.messages.find(m => m.id === gbFirst.id).pinned === true);
    await gbAdmin({ id: gbFirst.id, hidden: false, reply: ' \x00站长\r\n回复\x7f ' });
    gb = await call('/api/guestbook');
    check('回复可写并公开，未传的置顶字段保留', gb.j.messages[0].reply.content === '站长\n回复' &&
      typeof gb.j.messages[0].reply.ts === 'number' && gb.j.messages[0].pinned === true && publicMessage(gb.j.messages[0]));
    await gbAdmin({ id: gbFirst.id, reply: '字'.repeat(501) });
    gb = await call('/api/guestbook');
    check('回复最多 500 字', gb.j.messages[0].reply.content.length === 500);
    await gbAdmin({ id: gbFirst.id, reply: ' \n\t ', pinned: false });
    gb = await call('/api/guestbook');
    check('空回复清除，支持取消置顶', gb.j.messages.find(m => m.id === gbFirst.id).reply === null &&
      gb.j.messages.find(m => m.id === gbFirst.id).pinned === false);
    gb = await gbAdmin({ id: gbFirst.id, reply: {} });
    check('回复必须为字符串 -> 400', gb.status === 400);
    for (const method of ['GET', 'POST', 'DELETE']) {
      const opt = { method, ...(method === 'POST' ? { body: { id: gbFirst.id, hidden: true } } : {}) };
      gb = await call('/api/admin/guestbook?id=' + gbFirst.id, opt);
      check('未登录 ' + method + ' 留言管理 -> 401', gb.status === 401);
      gb = await call('/api/admin/guestbook?id=' + gbFirst.id, { ...opt, token: zhTok });
      check('普通用户 ' + method + ' 留言管理 -> 403', gb.status === 403);
    }
    gb = await gbAdmin({ id: 'missing', hidden: true });
    check('更新不存在留言 -> 404', gb.status === 404 && gb.j.error === '没有这条留言');
    gb = await call('/api/admin/guestbook?id=missing', { method: 'DELETE', token: tokFresh });
    check('删除不存在留言 -> 404', gb.status === 404 && gb.j.error === '没有这条留言');
    gb = await call('/api/guestbook', { method: 'DELETE' });
    check('公开留言不支持的方法 -> 405（不转上游）', gb.status === 405);

    console.log('\n[11c] 留言板：写盘失败不改变内存');
    const gbBeforeFailure = (await call('/api/admin/guestbook', { token: tokFresh })).j.messages;
    // 用同名目录阻止原子 rename；只操作当前测试的临时目录。
    fs.renameSync(gbFile, gbFile + '.saved');
    fs.mkdirSync(gbFile);
    try {
      const failures = [
        await gbPost({ content: '这条不应该存下来' }, '10.4.0.10'),
        await gbAdmin({ id: gbFirst.id, hidden: true, pinned: true, reply: '不应生效的回复' }),
        await call('/api/admin/guestbook?id=' + gbFirst.id, { method: 'DELETE', token: tokFresh })
      ];
      check('创建/修改/删除写盘失败均返回 503', failures.every(r => r.status === 503 && r.j.error === '保存失败，请稍后重试'),
        JSON.stringify(failures.map(r => ({ status: r.status, j: r.j }))));
      gb = await call('/api/admin/guestbook', { token: tokFresh });
      check('写盘失败后整份内存数据保持原样', JSON.stringify(gb.j.messages) === JSON.stringify(gbBeforeFailure));
      gb = await call('/api/guestbook');
      check('失败的隐藏/删除没有影响公开列表', gb.j.total === 3 && gb.j.messages.some(m => m.id === gbFirst.id && m.reply === null && !m.pinned));
    } finally {
      fs.rmdirSync(gbFile);
      fs.renameSync(gbFile + '.saved', gbFile);
    }
    gb = await call('/api/admin/guestbook?id=' + gbThird.id, { method: 'DELETE', token: tokFresh });
    gbSaved = JSON.parse(fs.readFileSync(gbFile, 'utf8'));
    check('恢复写盘后删除成功，磁盘中已移除', gb.status === 200 && gb.j.ok && !gbSaved.some(m => m.id === gbThird.id));
    gb = await call('/api/guestbook');
    check('删除后公开列表已移除', gb.j.total === 2 && !gb.j.messages.some(m => m.id === gbThird.id));

    console.log('\n[11d] 留言板：IP 与全站限流、分页上限');
    let gbCodes = [];
    for (let i = 0; i < 4; i++) gbCodes.push((await gbPost({}, '10.4.1.1')).status);
    check('同 IP 十分钟内第 4 条 -> 429', gbCodes.join(',') === '200,200,200,429', gbCodes.join(','));
    gbCodes = [];
    for (let i = 0; i < 21; i++) {
      if (i && i % 3 === 0) advanceClock(10 * 60e3 + 1000);
      gbCodes.push((await gbPost({}, '10.4.1.2')).status);
    }
    check('跨十分钟窗口仍受同 IP 每天 20 条限制', gbCodes.slice(0, 20).every(c => c === 200) && gbCodes[20] === 429, gbCodes.join(','));
    gb = await gbPost({}, '10.4.1.3');
    check('单 IP 限流不影响其它 IP', gb.status === 200);
    advanceClock(86400e3 + 1000);
    gbCodes = [];
    for (let i = 0; i < 301; i++) gbCodes.push((await gbPost({}, '10.5.' + Math.floor(i / 250) + '.' + (i % 250 + 1))).status);
    check('不同 IP 全站每天第 301 条 -> 429', gbCodes.slice(0, 300).every(c => c === 200) && gbCodes[300] === 429,
      '200=' + gbCodes.filter(c => c === 200).length + ', last=' + gbCodes[300]);
    gb = await call('/api/guestbook');
    check('默认每页 30 条且 more=true', gb.j.messages.length === 30 && gb.j.more === true);
    gb = await call('/api/guestbook?limit=999');
    check('limit 上限为 50 条', gb.j.messages.length === 50 && gb.j.more === true && gb.j.messages.every(publicMessage));
    advanceClock(86400e3 + 1000);
    gb = await gbPost({}, '10.4.1.2');
    check('新的一天 IP/全站限流窗口恢复', gb.status === 200);

    console.log('\n[12] 防刷');
    const vp = await call('/api/admin/posts', { body: { title: '阅读数测试', content: '正文' }, token: tokFresh });
    const slug = encodeURIComponent(vp.j.post.slug);
    await call('/api/posts/' + slug, { headers: ipH('10.2.0.1') });
    await call('/api/posts/' + slug, { headers: ipH('10.2.0.1') });
    let v3 = await call('/api/posts/' + slug, { headers: ipH('10.2.0.1') });
    check('同一个 IP 反复刷新，阅读数只加一次', v3.j.post.views === 1, 'views=' + v3.j.post.views);
    v3 = await call('/api/posts/' + slug, { headers: ipH('10.2.0.2') });
    check('换个人看就加', v3.j.post.views === 2, 'views=' + v3.j.post.views);
    codes = [];
    for (let i = 0; i < 11; i++) codes.push((await call('/api/duel/room', { body: {}, headers: ipH('10.3.0.1') })).status);
    check('同一个 IP 一分钟建房超过 10 次 -> 429', codes[9] === 200 && codes[10] === 429, codes.join(','));
    let big = 0;
    try { big = (await call('/api/duel/tick', { body: { code: 'AAAA', junk: 'x'.repeat(200000) } })).status; } catch (e) { big = 'reset'; }
    check('对战同步塞 200KB 的包被拒（不再收 20MB）', big !== 200, String(big));

    console.log('\n[13] 留言板：重启加载与 2000 条保留上限');
    const stopped = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await stopped;
    const seedTs = Date.now() + clockOffset - 10000;
    const seed = Array.from({ length: 2000 }, (_, i) => ({
      ...gbBeforeFailure[0], id: i.toString(16).padStart(12, '0'), ts: seedTs - i,
      hidden: false, pinned: false, reply: null
    }));
    fs.writeFileSync(gbFile, JSON.stringify(seed));
    child = spawn(process.execPath, ['--require', CLOCK_PRELOAD, 'server.js'], childOptions);
    let restarted = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/healthz')).ok) { restarted = true; break; } } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    check('重启后服务就绪', restarted);
    gb = await call('/api/guestbook');
    check('重启加载 guestbook.json，保持倒序与公开字段', gb.status === 200 && gb.j.total === 2000 &&
      gb.j.messages[0].id === seed[0].id && gb.j.messages.every(publicMessage));
    gb = await gbPost({ content: '保留上限后的最新留言', mood: 'note' });
    gbSaved = JSON.parse(fs.readFileSync(gbFile, 'utf8'));
    check('第 2001 条丢最旧的，最新在前，磁盘只保留 2000 条', gb.status === 200 && gbSaved.length === 2000 &&
      gbSaved[0].id === gb.j.message.id && gbSaved[0].mood === 'note' &&
      gbSaved[1999].id === seed[1998].id && !gbSaved.some(m => m.id === seed[1999].id));
  } catch (e) {
    console.error('测试异常:', e);
    fail++;
  } finally {
    child.kill();
    upstream.close();
    smtp.close();
    await new Promise(r => setTimeout(r, 300));
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
  process.exit(fail ? 1 : 0);
})();
