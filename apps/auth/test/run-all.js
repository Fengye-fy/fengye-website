/* 登录服务测试：node test/run-all.js
 * 临时数据目录里起真实服务，走完整流程；不碰线上数据 */
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const C = require('../lib/crypto');
const mail = require('../lib/mail');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.AUTH_TEST_PORT || 18760);
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));

let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log('  PASS  ' + n); } else { fail++; console.log('  FAIL  ' + n + (d ? '  -> ' + d : '')); } };

// 一个浏览器 = 一个 Cookie 罐（登录会话 fy_session、记住的设备 fy_device）
function browser(init) {
  const jar = Object.assign({}, init || {});
  async function call(p, body, opt) {
    opt = opt || {};
    const h = Object.assign({}, opt.headers || {});
    if (body !== undefined) h['Content-Type'] = h['Content-Type'] || 'application/json';
    const sent = Object.keys(jar).map(k => k + '=' + jar[k]).join('; ');
    if (sent && !opt.noCookie) h.Cookie = sent;
    const r = await fetch(BASE + p, { method: body !== undefined ? 'POST' : 'GET', headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const list = r.headers.getSetCookie();
    for (const c of list) {
      const m = /^([^=]+)=([^;]*)/.exec(c);
      if (m && m[2] && !/Max-Age=0\b/.test(c)) jar[m[1]] = m[2]; else if (m) delete jar[m[1]];
    }
    let j = null; try { j = await r.json(); } catch (e) {}
    return { status: r.status, j: j || {}, h: r.headers, setCookie: list.join(', ') || null };
  }
  return {
    call,
    has: name => !!jar[name],
    get: name => jar[name],
    get cookie() { return jar.fy_session ? 'fy_session=' + jar.fy_session : ''; }
  };
}

// 假邮件服务器：明文 SMTP，收到的信都记在 mails 里；密码不是 right-pass 就拒，收件人 bounce@ 开头就退
const mails = [];
function mockSmtp() {
  return new Promise(resolve => {
    const srv = net.createServer(sock => {
      sock.setEncoding('utf8');
      let buf = '', state = 'cmd', cur = {};
      const say = l => sock.write(l + '\r\n');
      say('220 mock ESMTP');
      sock.on('data', d => {
        buf += d;
        for (;;) {
          if (state === 'data') {
            const end = buf.indexOf('\r\n.\r\n');
            if (end < 0) return;
            cur.raw = buf.slice(0, end); buf = buf.slice(end + 5);
            mails.push(cur); cur = { user: cur.user }; state = 'cmd'; say('250 queued');
            continue;
          }
          const i = buf.indexOf('\r\n');
          if (i < 0) return;
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          const dec = Buffer.from(line, 'base64').toString();
          if (state === 'user') { cur.user = dec; state = 'pass'; say('334 UGFzc3dvcmQ6'); continue; }
          if (state === 'pass') { state = 'cmd'; say(dec === 'right-pass' ? '235 ok' : '535 Login fail'); continue; }
          const up = line.toUpperCase();
          if (up.startsWith('EHLO')) sock.write('250-mock\r\n250 AUTH LOGIN\r\n');
          else if (up === 'AUTH LOGIN') { state = 'user'; say('334 VXNlcm5hbWU6'); }
          else if (up.startsWith('MAIL FROM:')) { cur.from = line.slice(10).replace(/[<>]/g, ''); say('250 ok'); }
          else if (up.startsWith('RCPT TO:')) {
            const to = line.slice(8).replace(/[<>]/g, '');
            if (/^bounce@/.test(to)) say('550 no such user'); else { cur.to = to; say('250 ok'); }
          } else if (up === 'DATA') { state = 'data'; say('354 go ahead'); }
          else if (up === 'QUIT') { say('221 bye'); sock.end(); }
          else say('502 what');
        }
      });
      sock.on('error', () => {});
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
// 拆开一封信：标题和正文都是 UTF-8 base64
function readMail(m) {
  const [head, body] = m.raw.split('\r\n\r\n');
  const sub = (/^Subject: =\?UTF-8\?B\?([^?]+)\?=/m.exec(head) || [])[1] || '';
  return { to: m.to, head, subject: Buffer.from(sub, 'base64').toString(), text: Buffer.from(body.replace(/\s/g, ''), 'base64').toString() };
}
const mailTo = to => { const m = mails.filter(x => x.to === to).pop(); return m && readMail(m); };
const codeOf = m => (/验证码：(\d{6})/.exec(m.text) || [])[1];

const verify = (need, headers) => fetch(BASE + '/verify' + (need ? '?need=' + need : ''), { headers: headers || {} });
const totpNow = secret => C.hotp(C.b32decode(secret), Math.floor(Date.now() / 30000));
const cli = (...args) => execFileSync(process.execPath, [path.join(ROOT, 'cli.js'), ...args], { env: Object.assign({}, process.env, { AUTH_DATA_DIR: TMP }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// 要连假邮件服务器的命令不能用同步调用：假服务器就跑在本进程里，同步会把它卡住
const cliAsync = (env, ...args) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'cli.js'), ...args],
  { env: Object.assign({}, process.env, { AUTH_DATA_DIR: TMP }, env), encoding: 'utf8' }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))));
const cliIn = (input, ...args) => execFileSync(process.execPath, [path.join(ROOT, 'cli.js'), ...args], { env: Object.assign({}, process.env, { AUTH_DATA_DIR: TMP }), encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });

let smtpPort = 0;
const MAIL_ENV = () => ({ MAIL_HOST: '127.0.0.1', MAIL_PORT: String(smtpPort), MAIL_SECURE: '0', MAIL_USER: 'bot@fengyefy.cn', MAIL_PASS: 'right-pass' });

function start(extraEnv) {
  return spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      AUTH_PORT: String(PORT), AUTH_DATA_DIR: TMP, AUTH_COOKIE_DOMAIN: '', AUTH_INSECURE_COOKIE: '1',
      AUTH_LEGACY_USERS: path.join(TMP, 'users.json'), AUTH_ADMINS: 'fengye',
      /* 前面几段测的是「过渡期内」的行为，截止日期要钉在将来：不写的话用的是线上真实的截止日，
         过了那天这几段就全挂（2026-11-25 就是这么拦住了部署）。过渡期结束的行为在 [10] 里单独测 */
      AUTH_LEGACY_UNTIL: '2999-01-01T00:00:00Z'
    }, MAIL_ENV(), extraEnv || {})
  });
}
async function ready() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) return true; } catch (e) {}
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

(async () => {
  const smtp = await mockSmtp();
  smtpPort = smtp.address().port;

  console.log('[1] 密码与两步验证算法');
  const h = await C.hashPassword('correct horse');
  check('scrypt 哈希能验证', await C.verifyPassword('correct horse', h));
  check('错密码验不过', !(await C.verifyPassword('wrong horse', h)));
  check('同一密码两次哈希不同（有盐）', h !== await C.hashPassword('correct horse'));
  const rfcKey = Buffer.from('12345678901234567890');
  const vectors = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037']];
  check('RFC 6238 测试向量全对', vectors.every(([t, c]) => C.hotp(rfcKey, Math.floor(t / 30)) === c),
    vectors.map(([t]) => C.hotp(rfcKey, Math.floor(t / 30))).join(','));
  const sec = C.newTotpSecret();
  check('base32 来回转换不丢', C.b32encode(C.b32decode(sec)) === sec);
  check('当前验证码能对上', C.checkTotp(sec, totpNow(sec)) >= 0);
  check('前一个窗口的码也认', C.checkTotp(sec, C.hotp(C.b32decode(sec), Math.floor(Date.now() / 30000) - 1)) >= 0);
  check('两个窗口以前的码不认', C.checkTotp(sec, C.hotp(C.b32decode(sec), Math.floor(Date.now() / 30000) - 3)) < 0);
  check('邮箱验证码是 6 位数字', Array.from({ length: 50 }, C.newCode).every(c => /^\d{6}$/.test(c)));

  console.log('\n[1b] 发信');
  check('邮箱统一小写、去空格', mail.normEmail(' Boss@Example.COM ') === 'boss@example.com');
  check('邮箱格式校验', mail.validEmail('a.b+c@qq.com') && !mail.validEmail('a@b') && !mail.validEmail('x y@qq.com') && !mail.validEmail('<a>@qq.com'));
  const mcfg = mail.config(MAIL_ENV());
  check('读配置：发件人默认就是登录邮箱', mail.configured(mcfg) && mcfg.from === 'bot@fengyefy.cn' && !mail.configured(mail.config({})));
  await mail.send(mcfg, 'me@example.com', '中文标题 123456', '第一行\n第二行，长一点的正文'.repeat(8));
  const got = mailTo('me@example.com');
  check('发出去的信标题、正文中文原样', got && got.subject === '中文标题 123456' && got.text === '第一行\n第二行，长一点的正文'.repeat(8), got && got.subject);
  check('正文 base64 每行不超过 76 字符', got && got.head && mails[mails.length - 1].raw.split('\r\n\r\n')[1].split('\r\n').every(l => l.length <= 76));
  let err = '';
  try { await mail.send(Object.assign({}, mcfg, { pass: 'wrong' }), 'me@example.com', 'x', 'x'); } catch (e) { err = e.message; }
  check('授权码不对：报错带上服务器的原话', /535/.test(err), err);
  err = '';
  try { await mail.send(mcfg, 'bounce@example.com', 'x', 'x'); } catch (e) { err = e.message; }
  check('收件人被退：报错', /550/.test(err), err);
  err = '';
  try { await mail.send(Object.assign({}, mcfg, { port: 1 }), 'me@example.com', 'x', 'x'); } catch (e) { err = e.message || e.code; }
  check('连不上邮件服务器：报错不挂起', !!err, err);

  // 旧背单词账号库
  fs.writeFileSync(path.join(TMP, 'users.json'), JSON.stringify({
    fengye: { display: 'fengye', created: 1, tokens: [{ t: 'legacy-admin-token', created: 2 }] },
    '小明': { display: '小明', created: 3, tokens: [{ t: 'legacy-xm-token', created: 4 }] },
    old: { display: 'Old', created: 5, tokens: [] }
  }));

  let child = start();
  if (!(await ready())) { console.error('服务没起来'); child.kill(); process.exit(1); }

  try {
    console.log('\n[2] 旧账号导入');
    const list = cli('list');
    check('三个旧账号都导进来了', /fengye/.test(list) && /小明/.test(list) && /Old/.test(list), list);
    check('AUTH_ADMINS 里的人是管理员', /fengye\s+admin,member/.test(list), list);
    let r = await verify('', { Authorization: 'Bearer legacy-xm-token' });
    check('旧令牌还能用', r.status === 200 && decodeURIComponent(r.headers.get('x-auth-user')) === '小明', r.status);
    check('中文名在头里是编码过的', r.headers.get('x-auth-user') === encodeURIComponent('小明'));
    check('旧令牌只给普通权限', r.headers.get('x-auth-perms') === 'cet4.sync', r.headers.get('x-auth-perms'));
    r = await verify('site.admin', { Authorization: 'Bearer legacy-admin-token' });
    check('管理员的旧令牌也进不了后台', r.status === 403, r.status);

    const xm = browser();
    r = await xm.call('/auth/upgrade', {}, { headers: { Authorization: 'Bearer legacy-xm-token' } });
    check('旧令牌换成 Cookie', r.status === 200 && !!xm.cookie && r.j.name === '小明', JSON.stringify(r.j));
    check('Cookie 是 HttpOnly + SameSite=Lax', /HttpOnly/.test(r.setCookie) && /SameSite=Lax/.test(r.setCookie), r.setCookie);
    r = await verify('', { Authorization: 'Bearer legacy-xm-token' });
    check('换完旧令牌就作废', !r.headers.get('x-auth-user'));
    r = await xm.call('/auth/me');
    check('/auth/me 认 Cookie，提示该设密码', r.j.name === '小明' && r.j.needPassword === true, JSON.stringify(r.j));

    console.log('\n[3] 注册与登录');
    const a = browser();
    r = await a.call('/auth/register', { name: 'alice', password: 'short' });
    check('密码太短 -> 400', r.status === 400, r.status);
    r = await a.call('/auth/register', { name: 'a b', password: 'longenough' });
    check('用户名不合规 -> 400', r.status === 400, r.status);
    r = await a.call('/auth/register', { name: 'Alice', password: 'longenough' });
    check('注册 -> 200 并登录', r.status === 200 && !!a.cookie && r.j.scope === 'full', JSON.stringify(r.j));
    r = await browser().call('/auth/register', { name: 'alice', password: 'longenough' });
    check('重名（大小写不敏感）-> 409', r.status === 409, r.status);

    const b = browser();
    r = await b.call('/auth/login', { name: 'nobody' });
    check('没注册的名字 -> 404 并提示注册', r.status === 404 && r.j.need === 'register', JSON.stringify(r.j));
    r = await b.call('/auth/login', { name: 'ALICE' });
    check('有密码的账号先要密码', r.status === 200 && r.j.need === 'password' && !b.cookie, JSON.stringify(r.j));
    r = await b.call('/auth/login', { name: 'alice', password: 'wrongpass' });
    check('错密码 -> 401', r.status === 401 && !b.cookie, r.status);
    r = await b.call('/auth/login', { name: 'alice', password: 'longenough' });
    check('对的密码 -> 登录', r.status === 200 && !!b.cookie, JSON.stringify(r.j));
    r = await verify('cet4.sync', { Cookie: b.cookie });
    check('普通用户有背单词权限', r.status === 200);
    r = await verify('agent.console', { Cookie: b.cookie });
    check('普通用户进不了控制台 -> 403', r.status === 403, r.status);
    r = await verify('agent.console');
    check('没登录 -> 401', r.status === 401, r.status);
    r = await verify('', {});
    check('不要求权限时没登录也是 200（只是没有身份头）', r.status === 200 && !r.headers.get('x-auth-user'));

    console.log('\n[4] 过渡期：没密码的老账号只填名字');
    const o = browser();
    r = await o.call('/auth/login', { name: 'old' });
    check('能进，但只给普通权限', r.status === 200 && r.j.scope === 'member' && r.j.needPassword === true, JSON.stringify(r.j));
    r = await o.call('/auth/password', { password: 'newpassword1' });
    check('第一次设密码不用原密码', r.status === 200 && r.j.scope === 'full', JSON.stringify(r.j));
    r = await browser().call('/auth/login', { name: 'old' });
    check('设了密码以后只填名字不行了', r.status === 200 && r.j.need === 'password', JSON.stringify(r.j));
    r = await o.call('/auth/password', { old: 'bad', password: 'another12' });
    check('再改密码要对原密码', r.status === 401, r.status);
    r = await browser().call('/auth/login', { name: 'fengye' });
    check('没密码的管理员只填名字 -> 403', r.status === 403, JSON.stringify(r.j));
    r = await browser().call('/auth/login', { name: 'old', mode: 'token' });
    check('没密码不能领 API 令牌', r.status === 200 && r.j.need === 'password', JSON.stringify(r.j));

    console.log('\n[5] 管理员：设置链接 → 密码 → 两步验证');
    const link = cli('reset', 'fengye').trim().split('\n')[0];
    const t = new URL(link).searchParams.get('t');
    check('命令行给出设置链接', /^http:\/\/localhost:8080\/reset\?t=/.test(link), link);
    r = await browser().call('/auth/reset/info?t=' + encodeURIComponent(t));
    check('链接能查到是谁、是不是管理员', r.j.name === 'fengye' && r.j.admin === true, JSON.stringify(r.j));
    const adm = browser();
    r = await adm.call('/auth/reset', { t, password: 'admin-password' });
    check('用链接设密码并登录', r.status === 200 && !!adm.cookie, JSON.stringify(r.j));
    check('没绑两步验证前只有普通权限', r.j.scope === 'member' && r.j.needTotp === true, JSON.stringify(r.j));
    r = await browser().call('/auth/reset', { t, password: 'admin-password' });
    check('链接只能用一次', r.status === 400, r.status);
    r = await verify('agent.console', { Cookie: adm.cookie });
    check('这时进不了控制台', r.status === 403, r.status);
    r = await adm.call('/auth/totp/confirm', { code: '123456' });
    check('没开始绑就确认 -> 400', r.status === 400, r.status);
    r = await adm.call('/auth/totp/begin', {});
    check('开始绑定给出密钥和 otpauth 链接', !!r.j.secret && /^otpauth:\/\/totp\//.test(r.j.uri), JSON.stringify(r.j).slice(0, 120));
    const secret = r.j.secret;
    r = await adm.call('/auth/totp/confirm', { code: '000000' === totpNow(secret) ? '111111' : '000000' });
    check('验证码错 -> 401', r.status === 401, r.status);
    const code1 = totpNow(secret);
    r = await adm.call('/auth/totp/confirm', { code: code1 });
    check('绑定成功，当前会话升成完整权限', r.status === 200 && r.j.scope === 'full' && r.j.hasTotp, JSON.stringify(r.j));
    r = await verify('agent.console', { Cookie: adm.cookie });
    check('现在能进控制台', r.status === 200 && r.headers.get('x-auth-perms').split(',').includes('qq.view'), r.headers.get('x-auth-perms'));

    const adm2 = browser();
    r = await adm2.call('/auth/login', { name: 'fengye', password: 'admin-password' });
    check('管理员登录要验证码', r.j.need === 'totp' && !adm2.cookie, JSON.stringify(r.j));
    r = await adm2.call('/auth/login', { name: 'fengye', password: 'admin-password', totp: code1 });
    check('同一个验证码不能用第二次', r.status === 401, r.status);
    const nextCode = C.hotp(C.b32decode(secret), Math.floor(Date.now() / 30000) + 1);
    r = await adm2.call('/auth/login', { name: 'fengye', password: 'admin-password', totp: nextCode });
    check('下一个窗口的码能登录，拿到完整权限', r.status === 200 && r.j.scope === 'full', JSON.stringify(r.j));

    console.log('\n[5b] 记住这台设备');
    check('过了验证码就记住这台设备：只发给 /auth、HttpOnly、30 天',
      adm2.has('fy_device') && /fy_device=[^;]+; Path=\/auth; Max-Age=2592000; HttpOnly/.test(r.setCookie || ''), r.setCookie);
    check('绑两步验证的那台也记住了', adm.has('fy_device'));
    // 同一台设备上的另一次登录（adm2 留着给后面的会话管理用）
    const dev = browser({ fy_device: adm2.get('fy_device') });
    r = await dev.call('/auth/login', { name: 'fengye', password: 'admin-password' });
    check('记住的设备只要密码，拿到完整权限', r.status === 200 && r.j.scope === 'full' && !!dev.cookie, JSON.stringify(r.j));
    await dev.call('/auth/logout', {});
    check('退出登录不会忘掉设备', !dev.cookie && dev.has('fy_device'));
    r = await dev.call('/auth/login', { name: 'fengye', password: 'not-the-password' });
    check('记住的设备也要对密码', r.status === 401, r.status);
    r = await browser({ fy_device: 'x'.repeat(43) }).call('/auth/login', { name: 'fengye', password: 'admin-password' });
    check('乱写的设备 Cookie 不认，照样要验证码', r.j.need === 'totp', JSON.stringify(r.j));
    await dev.call('/auth/login', { name: 'fengye', password: 'admin-password' });
    r = await dev.call('/auth/sessions');
    const here = (r.j.devices || []).find(d => d.current);
    check('账号页列出记住的设备，标出这台', (r.j.devices || []).length >= 2 && !!here, JSON.stringify(r.j.devices));
    r = await dev.call('/auth/sessions/revoke', { device: here.id });
    check('忘掉这台设备', r.status === 200 && r.j.revoked === 1, JSON.stringify(r.j));
    await dev.call('/auth/logout', {});
    r = await dev.call('/auth/login', { name: 'fengye', password: 'admin-password' });
    check('忘掉以后又要验证码', r.j.need === 'totp', JSON.stringify(r.j));
    const nr = browser();
    r = await nr.call('/auth/login', { name: 'alice', password: 'longenough', remember: false });
    check('不勾记住：关浏览器就掉的会话 Cookie，也不记设备',
      r.status === 200 && !!nr.cookie && !/Max-Age/.test(r.setCookie) && !nr.has('fy_device'), r.setCookie);
    r = await nr.call('/auth/sessions');
    check('这种会话记成 temp', (r.j.sessions || []).some(s => s.current && s.kind === 'temp'), JSON.stringify(r.j.sessions));

    console.log('\n[6] API 令牌（本地面板）');
    r = await browser().call('/auth/login', { name: 'alice', password: 'longenough', mode: 'token', label: '笔记本' });
    check('用账号密码领令牌', r.status === 200 && !!r.j.token, JSON.stringify(r.j).slice(0, 80));
    r = await verify('cet4.sync', { Authorization: 'Bearer ' + r.j.token });
    check('令牌走 Bearer 能用', r.status === 200);
    const cliTok = cli('token', 'fengye', '面板').trim().split('\n')[0];
    r = await verify('site.admin', { Authorization: 'Bearer ' + cliTok });
    check('命令行发的管理员令牌有后台权限', r.status === 200, r.status);

    console.log('\n[7] 会话管理');
    r = await adm.call('/auth/sessions');
    check('能列出自己的登录', r.status === 200 && r.j.sessions.length >= 3 && r.j.sessions.some(s => s.current), JSON.stringify(r.j).slice(0, 120));
    r = await adm.call('/auth/sessions/revoke', { id: 'others' });
    check('退出其他设备（API 令牌保留）', r.status === 200 && r.j.revoked >= 1, JSON.stringify(r.j));
    r = await verify('', { Cookie: adm2.cookie });
    check('另一个浏览器被踢下线', !r.headers.get('x-auth-user'));
    r = await verify('site.admin', { Authorization: 'Bearer ' + cliTok });
    check('API 令牌没被踢', r.status === 200);
    r = await b.call('/auth/logout', {});
    check('退出登录清掉 Cookie', r.status === 200 && /Max-Age=0/.test(r.setCookie), r.setCookie);
    r = await verify('', { Cookie: 'fy_session=' + 'x'.repeat(43) });
    check('乱写的 Cookie 不认', !r.headers.get('x-auth-user'));

    console.log('\n[8] 防护');
    r = await fetch(BASE + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"name":"alice"}' });
    check('不是 JSON 的提交 -> 415（挡跨站表单）', r.status === 415, r.status);
    r = await fetch(BASE + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad' });
    check('坏 JSON -> 400', r.status === 400, r.status);
    const att = browser();
    for (let i = 0; i < 8; i++) await att.call('/auth/login', { name: 'old', password: 'nope-nope' }, { headers: { 'X-Real-IP': '10.0.0.' + i } });
    r = await att.call('/auth/login', { name: 'old', password: 'newpassword1' }, { headers: { 'X-Real-IP': '10.0.1.1' } });
    check('连错 8 次锁账号（换 IP 也没用）', r.status === 429, r.status);
    let limitedHit = false;
    for (let i = 0; i < 35; i++) { const x = await browser().call('/auth/login', { name: 'nobody' }, { headers: { 'X-Real-IP': '10.9.9.9' } }); if (x.status === 429) { limitedHit = true; break; } }
    check('同一 IP 刷接口会被限流', limitedHit);
    r = await fetch(BASE + '/login');
    const html = await r.text();
    check('登录页能打开，带 CSP', r.status === 200 && /<form id="form"/.test(html) && /default-src 'self'/.test(r.headers.get('content-security-policy')));
    r = await fetch(BASE + '/auth/assets/../server.js');
    check('静态资源不能越出 public', r.status === 404, r.status);

    console.log('\n[9] 命令行');
    check('grant / revoke', /admin/.test(cli('grant', 'alice', 'admin')) && !/admin/.test(cli('revoke', 'alice', 'admin')));
    cli('disable', 'alice');
    r = await browser().call('/auth/login', { name: 'alice', password: 'longenough' });
    check('停用的账号登不进', r.status === 404, r.status);
    cli('enable', 'alice');
    check('审计日志记了登录和权限变更', /grant/.test(cli('audit', '100')) && /login/.test(cli('audit', '100')));
    let short = false;
    try { cliIn('12345\n', 'passwd', 'old'); } catch (e) { short = /6 到 128/.test(String(e.stderr)); }
    check('命令行设密码：不到 6 位不行', short);
    check('命令行设密码从标准输入读', /设好密码/.test(cliIn('080430\n', 'passwd', 'alice')));
    r = await browser().call('/auth/login', { name: 'alice', password: '080430' });
    check('命令行设的 6 位密码能登录', r.status === 200 && r.j.scope === 'full', JSON.stringify(r.j));
    check('设完密码，原来记住的设备也作废', /设好密码/.test(cliIn('admin-password\n', 'passwd', 'fengye')) && !/记住的设备/.test(cli('show', 'fengye')));

    // 后面的请求换 IP，免得撞上同一 IP 的限流
    const ipA = { headers: { 'X-Real-IP': '10.30.0.1' } }, ipB = { headers: { 'X-Real-IP': '10.30.0.2' } }, ipC = { headers: { 'X-Real-IP': '10.30.0.3' } };

    console.log('\n[11] 邮箱验证码登录');
    check('命令行绑邮箱，统一成小写', /boss@example\.com/.test(cli('email', 'fengye', 'Boss@Example.COM')) && /邮箱 boss@example\.com/.test(cli('show', 'fengye')));
    let dup = false;
    try { cli('email', 'alice', 'boss@example.com'); } catch (e) { dup = /已经绑在/.test(String(e.stderr)); }
    check('一个邮箱不能绑两个账号', dup);
    cli('totp-off', 'fengye');
    r = await browser().call('/auth/login', { name: 'fengye', password: 'admin-password' }, ipA);
    check('只绑了邮箱的管理员：密码对了也要去用邮箱验证码', r.status === 200 && r.j.need === 'email' && !r.j.name, JSON.stringify(r.j));

    const mb = browser();
    let before = mails.length;
    r = await mb.call('/auth/email/send', { email: 'nobody@example.com' }, ipA);
    check('没绑账号的邮箱也回「发了」，但不真发', r.status === 200 && r.j.ok && mails.length === before, JSON.stringify(r.j));
    r = await mb.call('/auth/email/send', { email: 'not-an-email' }, ipA);
    check('邮箱格式不对 -> 400', r.status === 400, r.status);
    r = await mb.call('/auth/email/send', { email: ' BOSS@example.com ' }, ipA);
    const m1 = mailTo('boss@example.com');
    check('发登录验证码 -> 收到信', r.status === 200 && !!m1 && /^\d{6}$/.test(codeOf(m1) || ''), JSON.stringify(r.j));
    check('标题里就有验证码（通知栏直接能看）', !!m1 && m1.subject.includes(codeOf(m1)) && /登录验证码/.test(m1.subject), m1 && m1.subject);
    check('信里写了有效期，发件人是配的邮箱', !!m1 && /10 分钟/.test(m1.text) && /^From: =\?UTF-8\?B\?[^?]+\?= <bot@fengyefy\.cn>$/m.test(m1.head), m1 && m1.head.split('\r\n')[0]);
    r = await mb.call('/auth/email/send', { email: 'boss@example.com' }, ipA);
    check('60 秒内再发 -> 429，告诉还要等几秒', r.status === 429 && r.j.wait > 0 && r.j.wait <= 60, JSON.stringify(r.j));
    const good = codeOf(m1), wrong = good === '000000' ? '111111' : '000000';
    r = await mb.call('/auth/email/login', { email: 'boss@example.com', code: wrong }, ipB);
    check('验证码不对 -> 401', r.status === 401 && !mb.cookie, r.status);
    r = await mb.call('/auth/email/login', { email: 'Boss@Example.com', code: good }, ipB);
    check('验证码对了 -> 登录，完整权限', r.status === 200 && !!mb.cookie && r.j.scope === 'full' && r.j.email === 'boss@example.com', JSON.stringify(r.j));
    check('有邮箱就不再催设密码、绑两步验证', r.j.needPassword === false && r.j.needTotp === false, JSON.stringify(r.j));
    check('勾着记住：30 天的登录 Cookie', /Max-Age=2592000/.test(r.setCookie || ''), r.setCookie);
    r = await verify('agent.console', { Cookie: mb.cookie });
    check('邮箱登录的管理员能进控制台', r.status === 200, r.status);
    r = await browser().call('/auth/email/login', { email: 'boss@example.com', code: good }, ipB);
    check('同一个验证码不能用第二次', r.status === 400, r.status);
    check('审计里记了邮箱登录', /login\s+full email/.test(cli('audit', '300')));

    // 没绑账号的邮箱码照样记着，正好拿来试「错 5 次作废」
    let last;
    for (let i = 0; i < 5; i++) last = await browser().call('/auth/email/login', { email: 'nobody@example.com', code: wrong }, ipB);
    check('错 5 次提示重新发', last.status === 401 && /太多/.test(last.j.error), JSON.stringify(last.j));
    r = await browser().call('/auth/email/login', { email: 'nobody@example.com', code: wrong }, ipB);
    check('作废以后再试就是过期', r.status === 400, r.status);

    cli('email', 'old', 'bounce@example.com');
    r = await browser().call('/auth/email/send', { email: 'bounce@example.com' }, ipA);
    check('信发不出去 -> 502', r.status === 502, JSON.stringify(r.j));
    r = await browser().call('/auth/email/send', { email: 'bounce@example.com' }, ipA);
    check('发失败不算冷却，能马上重发', r.status === 502, r.status);

    console.log('\n[11b] 账号页绑邮箱');
    const al = browser();
    r = await al.call('/auth/login', { name: 'alice', password: '080430' }, ipC);
    check('alice 用密码登录', r.status === 200 && !!al.cookie, JSON.stringify(r.j));
    r = await al.call('/auth/email/send', { email: 'boss@example.com', purpose: 'bind' }, ipC);
    check('别人绑了的邮箱不能再绑 -> 409', r.status === 409, r.status);
    r = await browser().call('/auth/email/send', { email: 'alice@example.com', purpose: 'bind' }, ipC);
    check('没登录不能发绑定码 -> 401', r.status === 401, r.status);
    r = await al.call('/auth/email/send', { email: 'alice@example.com', purpose: 'bind' }, ipC);
    const m2 = mailTo('alice@example.com');
    check('发绑定验证码', r.status === 200 && !!m2 && /绑定邮箱验证码/.test(m2.subject), JSON.stringify(r.j));
    r = await mb.call('/auth/email/bind', { email: 'alice@example.com', code: codeOf(m2) }, ipC);
    check('拿别人的绑定码绑到自己账号上 -> 不行', r.status === 401, r.status);
    r = await al.call('/auth/email/bind', { email: 'alice@example.com', code: codeOf(m2) }, ipC);
    check('确认后绑上', r.status === 200 && r.j.email === 'alice@example.com', JSON.stringify(r.j));
    check('命令行能看到', /邮箱 alice@example\.com/.test(cli('show', 'alice')));

    console.log('\n[11c] 管理员的强验证方式不能被只有密码的人换掉');
    const bob = browser();
    await bob.call('/auth/register', { name: 'bob', password: 'bobpassword' }, ipC);
    cli('grant', 'bob', 'admin');
    const bob2 = browser();
    r = await bob2.call('/auth/login', { name: 'bob', password: 'bobpassword' }, ipC);
    check('没邮箱没两步验证的管理员用密码只拿到普通权限，并提示去绑', r.j.scope === 'member' && r.j.needTotp === true, JSON.stringify(r.j));
    r = await bob2.call('/auth/email/send', { email: 'bob@example.com', purpose: 'bind' }, ipC);
    check('这种会话不能在网页上给管理员绑邮箱（要走命令行）', r.status === 403 && /website user email/.test(r.j.error), JSON.stringify(r.j));
    cli('email', 'bob', 'bob@example.com');
    r = await bob2.call('/auth/totp/begin', {}, ipC);
    check('有了邮箱以后，普通权限的会话也不能再绑两步验证', r.status === 403, r.status);
    r = await browser().call('/auth/login', { name: 'bob', password: 'bobpassword', mode: 'token' }, ipC);
    check('只有邮箱的管理员用密码领面板令牌 -> 403，告诉去命令行领', r.status === 403 && /website user token bob/.test(r.j.error), JSON.stringify(r.j));
    await browser().call('/auth/email/send', { email: 'bob@example.com' }, ipC);
    r = await browser().call('/auth/email/login', { email: 'bob@example.com', code: codeOf(mailTo('bob@example.com')), mode: 'token', label: '面板' }, ipC);
    check('邮箱验证码也能直接领 API 令牌', r.status === 200 && !!r.j.token && !r.setCookie, JSON.stringify(r.j).slice(0, 80));
    r = await verify('site.admin', { Authorization: 'Bearer ' + r.j.token });
    check('这个令牌有管理员权限', r.status === 200, r.status);
    const cliTok2 = cli('token', 'bob', '面板').trim().split('\n')[0];
    r = await verify('site.admin', { Authorization: 'Bearer ' + cliTok2 });
    check('命令行给只有邮箱的管理员发的令牌也有完整权限', r.status === 200, r.status);
    cli('revoke', 'bob', 'admin');

    console.log('\n[11d] 命令行');
    check('解绑邮箱', /已解绑/.test(cli('email', 'fengye', '-')) && /邮箱 没绑/.test(cli('show', 'fengye')));
    r = await browser().call('/auth/login', { name: 'fengye', password: 'admin-password' }, ipA);
    check('解绑后管理员用密码又只有普通权限', r.status === 200 && r.j.scope === 'member' && r.j.needTotp === true, JSON.stringify(r.j));
    let bad = false;
    try { cli('email', 'fengye', 'nope'); } catch (e) { bad = /用法/.test(String(e.stderr)); }
    check('邮箱格式不对命令行也拦', bad);
    const out = await cliAsync(MAIL_ENV(), 'mail-test', 'Ops@Example.com');
    check('mail-test 发测试信', /已从 bot@fengyefy\.cn 发到 ops@example\.com/.test(out) && !!mailTo('ops@example.com'), out);
    err = '';
    try { await cliAsync(Object.assign(MAIL_ENV(), { MAIL_PASS: 'wrong' }), 'mail-test'); } catch (e) { err = e.message; }
    check('授权码不对，mail-test 报出原因', /发不出去.*535/.test(err), err);

    child.kill();
    await new Promise(r => setTimeout(r, 300));
    child = start({ AUTH_LEGACY_UNTIL: '2000-01-01T00:00:00Z', MAIL_HOST: '' });
    await ready();
    console.log('\n[10] 过渡期结束、没配发信邮箱');
    r = await browser().call('/auth/email/send', { email: 'alice@example.com' }, ipA);
    check('没配发信邮箱 -> 503，告诉怎么配', r.status === 503 && /website mail setup/.test(r.j.error), JSON.stringify(r.j));
    r = await browser().call('/auth/login', { name: '小明' });
    check('过了截止日期，没密码的老账号要找管理员', r.status === 403 && r.j.need === 'reset', JSON.stringify(r.j));
    check('重启后不会重复导入旧账号', (cli('list').match(/小明/g) || []).length === 1);
  } catch (e) {
    fail++; console.log('  FAIL  测试异常：' + (e.stack || e));
  } finally {
    child.kill();
    smtp.close();
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(TMP, { recursive: true, force: true });
  }

  console.log('\n===== 通过 ' + pass + ' / 失败 ' + fail + ' =====');
  process.exit(fail ? 1 : 0);
})();
