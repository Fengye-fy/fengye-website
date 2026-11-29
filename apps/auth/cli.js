/* 账号管理命令行。服务器上用 website user <命令> 调，会以 website 用户身份运行 */
'use strict';
const path = require('path');
const { open, DAY } = require('./lib/store');
const C = require('./lib/crypto');
const mail = require('./lib/mail');
const { ROLES, parseRoles, permsOf } = require('./lib/perms');

const dataDir = path.resolve(process.env.AUTH_DATA_DIR || path.join(__dirname, 'data'));
const domain = process.env.AUTH_DOMAIN || 'localhost';
const origin = process.env.AUTH_PUBLIC_ORIGIN || (domain === 'localhost' ? 'http://localhost:8080' : 'https://' + domain);
const store = open(path.join(dataDir, 'auth.db'));
const [cmd, name, arg] = process.argv.slice(2);
const fmt = t => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '-');

function need(n) {
  const u = n && store.user(n);
  if (!u) { console.error(n ? '没有这个账号：' + n : '要给出账号名'); process.exit(1); }
  return u;
}

// 标准输入的第一行（管道或手敲都行）
function readLine() {
  return new Promise(resolve => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { buf += d; });
    process.stdin.on('end', () => resolve(buf.split(/\r?\n/)[0]));
  });
}

const cmds = {
  list() {
    for (const u of store.list()) {
      const flags = [u.pw ? '密码' : '无密码', u.email ? '邮箱' : '', u.totp ? '两步' : '', u.disabled ? '已停用' : ''].filter(Boolean).join(' ');
      console.log(u.display.padEnd(16) + ' ' + parseRoles(u.roles).join(',').padEnd(14) + ' ' + flags.padEnd(14) + ' 最近 ' + fmt(u.seen));
    }
  },
  show() {
    const u = need(name);
    console.log(u.display + '（' + u.name + '）  角色 ' + parseRoles(u.roles).join(',') + '  权限 ' + permsOf(u.roles, 'full').join(','));
    console.log('密码 ' + (u.pw ? '有' : '没有') + '  邮箱 ' + (u.email || '没绑') + '  两步验证 ' + (u.totp ? '已绑' : '没绑') +
      '  注册 ' + fmt(u.created) + '  上次登录 ' + fmt(u.last_login));
    for (const s of store.sessions(u.id)) console.log('  ' + s.kind.padEnd(7) + s.scope.padEnd(7) + fmt(s.seen) + '  ' + (s.label || s.ip || '') + '  ' + (s.ua || '').slice(0, 60));
    for (const d of store.devices(u.id)) console.log('  记住的设备  ' + fmt(d.seen) + '  到 ' + fmt(d.expires) + '  ' + (d.ip || '') + '  ' + (d.ua || '').slice(0, 60));
  },
  grant() {
    const u = need(name);
    if (!ROLES[arg]) { console.error('角色只有：' + Object.keys(ROLES).join(' / ')); process.exit(1); }
    const roles = [...new Set(parseRoles(u.roles).concat(arg))];
    store.setRoles(u.id, roles.join(','));
    store.audit('cli', 'grant', u.name + ' ' + arg);
    console.log(u.display + ' 现在是 ' + roles.join(',') + '；角色变化后旧会话、API 令牌和记住的设备均失效，需重新登录' + (arg === 'admin' && !u.totp && !u.email ? '（先绑定邮箱或两步验证：website user email ' + u.name + ' <邮箱>）' : ''));
  },
  revoke() {
    const u = need(name);
    const roles = parseRoles(u.roles).filter(r => r !== arg);
    store.setRoles(u.id, roles.join(',') || 'member');
    store.audit('cli', 'revoke', u.name + ' ' + arg);
    console.log(u.display + ' 现在是 ' + (roles.join(',') || 'member') + '；角色变化后需重新登录');
  },
  reset() {
    const u = need(name);
    const t = C.newToken();
    store.addReset(t, u.id, 30 * 60e3);
    store.audit('cli', 'reset.link', u.name);
    console.log(origin + '/reset?t=' + t);
    console.log('30 分钟内有效，只能用一次' + (parseRoles(u.roles).includes('admin') ? '；设完密码会接着绑两步验证' : ''));
  },
  // 直接替人设密码：从标准输入读，不进命令行参数和 shell 历史
  async passwd() {
    const u = need(name);
    const pw = await readLine();
    if (pw.length < 6 || pw.length > 128) { console.error('密码要 6 到 128 位（网页上自己改要 8 位以上）'); process.exit(1); }
    store.setPassword(u.id, await C.hashPassword(pw));
    store.dropUserSessions(u.id);
    store.dropUserDevices(u.id);
    store.audit('cli', 'password.set', u.name);
    console.log('已给 ' + u.display + ' 设好密码，旧的登录都下线了' +
      (parseRoles(u.roles).includes('admin') && !u.totp && !u.email ? '；管理员还要绑邮箱（website user email）才有完整权限' : ''));
  },
  // 绑邮箱：服务器上的人说了算，不用再收一次验证码；- 表示解绑
  email() {
    const u = need(name);
    if (arg === '-') {
      store.setEmail(u.id, null);
      store.audit('cli', 'email.unbind', u.name);
      return console.log('已解绑 ' + u.display + ' 的邮箱' + (parseRoles(u.roles).includes('admin') && !u.totp ? '；这个管理员现在没有能拿到完整权限的登录方式了' : ''));
    }
    const email = mail.normEmail(arg);
    if (!mail.validEmail(email)) { console.error('用法：website user email <名字> <邮箱>（- 是解绑）'); process.exit(1); }
    const other = store.userByEmail(email);
    if (other && other.id !== u.id) { console.error('这个邮箱已经绑在 ' + other.display + ' 上了'); process.exit(1); }
    store.setEmail(u.id, email);
    store.audit('cli', 'email.bind', u.name + ' ' + email);
    console.log('已给 ' + u.display + ' 绑上 ' + email + '：登录页选「邮箱验证码」就能登');
  },
  // 发一封测试信，看发信邮箱配得对不对（website mail test 会带上 /etc/website/mail.env 里的配置来调）
  async 'mail-test'() {
    const cfg = mail.config();
    if (!mail.configured(cfg)) { console.error('没配发信邮箱：website mail setup'); process.exit(1); }
    const to = mail.normEmail(name || cfg.from);
    try {
      await mail.send(cfg, to, domain + ' 测试邮件', '能收到这封信，说明 ' + domain + ' 的邮箱验证码能发出去了。\n\n' + new Date().toLocaleString('zh-CN', { hour12: false }));
      console.log('已从 ' + cfg.from + ' 发到 ' + to + '，去邮箱看看（没有就翻垃圾箱）');
    } catch (e) {
      console.error('发不出去：' + e.message);
      process.exit(1);
    }
  },
  token() {
    const u = need(name);
    const t = C.newToken();
    // 命令行是服务器上的人在操作：管理员有邮箱或两步验证就给完整权限
    const admin = parseRoles(u.roles).includes('admin');
    const scope = (u.pw || u.email) && (!admin || u.totp || u.email) ? 'full' : 'member';
    store.addSession(t, u.id, { kind: 'api', scope, authMethod: 'operator', label: arg || 'cli', ttl: 180 * DAY });
    store.audit('cli', 'token.issue', u.name + ' ' + (arg || 'cli'));
    console.log(t);
    console.log('180 天有效，权限 ' + permsOf(u.roles, scope).join(','));
  },
  logout() {
    const u = need(name);
    store.dropUserSessions(u.id);
    store.dropUserDevices(u.id);
    store.audit('cli', 'logout.all', u.name);
    console.log(u.display + ' 的所有登录、令牌和记住的设备都已作废');
  },
  disable() { const u = need(name); store.setDisabled(u.id, true); store.dropUserSessions(u.id); store.dropUserDevices(u.id); store.audit('cli', 'disable', u.name); console.log('已停用 ' + u.display); },
  enable() { const u = need(name); store.setDisabled(u.id, false); store.audit('cli', 'enable', u.name); console.log('已启用 ' + u.display); },
  'totp-off'() {
    const u = need(name);
    store.setTotp(u.id, null);
    store.dropUserDevices(u.id);
    store.audit('cli', 'totp.off', u.name);
    console.log('已清掉 ' + u.display + ' 的两步验证，下次登录后到账号页重新绑');
  },
  audit() {
    for (const a of store.auditLog(+name || 30).reverse()) console.log(fmt(a.ts) + '  ' + (a.user || '').padEnd(12) + a.action.padEnd(16) + (a.detail || '') + (a.ip ? '  ' + a.ip : ''));
  }
};

if (!cmds[cmd]) {
  console.log(`website user list                 所有账号
website user show <名字>          账号详情和登录设备
website user grant <名字> <角色>  加角色（admin / member）
website user revoke <名字> <角色> 去掉角色
website user reset <名字>         生成设置密码的链接（30 分钟，一次性）
website user passwd <名字>        直接设密码（从标准输入读，至少 6 位）
website user email <名字> <邮箱>  绑邮箱，之后能用邮箱验证码登录（- 是解绑）
website user token <名字> [备注]  发 API 令牌（本地面板用，180 天）
website user logout <名字>        作废这个账号所有登录、令牌和记住的设备
website user disable|enable <名字>
website user totp-off <名字>      清掉两步验证（换手机时用）
website user audit [条数]         最近的登录和权限变更`);
  process.exit(cmd ? 1 : 0);
}
cmds[cmd]();
