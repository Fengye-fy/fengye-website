'use strict';
// auth.db 的全部读写都在这里，服务端和命令行共用
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { sha256 } = require('./crypto');

const MIGRATIONS = [`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    display TEXT NOT NULL,
    pw TEXT,
    totp TEXT,
    totp_last INTEGER NOT NULL DEFAULT 0,
    roles TEXT NOT NULL DEFAULT 'member',
    created INTEGER NOT NULL,
    last_login INTEGER,
    disabled INTEGER NOT NULL DEFAULT 0
  );
  -- kind: cookie 记住了的浏览器会话 / temp 没勾记住、关浏览器就掉 / api 命令行和本地面板用的令牌 / legacy 从旧背单词账号迁来的令牌
  -- scope: full 按角色给权限 / member 只给普通用户权限（没密码、没绑两步验证的管理员都是这个）
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    scope TEXT NOT NULL,
    label TEXT,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    seen INTEGER NOT NULL,
    ip TEXT,
    ua TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE resets (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires INTEGER NOT NULL
  );
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY,
    ts INTEGER NOT NULL,
    user TEXT,
    action TEXT NOT NULL,
    detail TEXT,
    ip TEXT
  );
`, `
  -- 记住的设备：在这台设备上过过两步验证，30 天内再登录只要密码
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    seen INTEGER NOT NULL,
    ip TEXT,
    ua TEXT
  );
  CREATE INDEX devices_user ON devices(user_id);
`, `
  -- 绑了邮箱就能用邮箱验证码登录；一个邮箱只能绑一个账号
  ALTER TABLE users ADD COLUMN email TEXT;
  CREATE UNIQUE INDEX users_email ON users(email);
  -- 邮箱验证码只存哈希。没绑账号的邮箱也记一条（不发信），免得从冷却时间看出这个邮箱有没有绑
  -- 用过的码把 expires 置 0，行留到第二天给每日上限计数
  CREATE TABLE codes (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    hash TEXT NOT NULL,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    ip TEXT
  );
  CREATE INDEX codes_email ON codes(email);
`, `
  ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'legacy';
  UPDATE sessions SET scope = 'member'
    WHERE user_id IN (SELECT id FROM users WHERE instr(',' || roles || ',', ',admin,') > 0);
  DELETE FROM devices WHERE user_id IN (SELECT id FROM users WHERE instr(',' || roles || ',', ',admin,') > 0);
`];

const DAY = 86400e3;

function open(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const v = db.prepare('PRAGMA user_version').get().user_version;
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    db.exec(MIGRATIONS[i]);
    db.exec('PRAGMA user_version = ' + (i + 1));
    db.exec('COMMIT');
  }
  return createStore(db);
}

function createStore(db) {
  const q = sql => db.prepare(sql);
  const s = {
    userByName: q('SELECT * FROM users WHERE name = ?'),
    userById: q('SELECT * FROM users WHERE id = ?'),
    userCount: q('SELECT COUNT(*) AS n FROM users'),
    users: q('SELECT u.*, (SELECT MAX(seen) FROM sessions WHERE user_id = u.id) AS seen FROM users u ORDER BY u.created'),
    addUser: q('INSERT INTO users (name, display, pw, roles, created) VALUES (?, ?, ?, ?, ?)'),
    setPw: q('UPDATE users SET pw = ? WHERE id = ?'),
    setTotp: q('UPDATE users SET totp = ?, totp_last = 0 WHERE id = ?'),
    setTotpLast: q('UPDATE users SET totp_last = ? WHERE id = ?'),
    setRoles: q('UPDATE users SET roles = ? WHERE id = ?'),
    setDisabled: q('UPDATE users SET disabled = ? WHERE id = ?'),
    setLogin: q('UPDATE users SET last_login = ? WHERE id = ?'),
    addSession: q('INSERT INTO sessions (id, user_id, kind, scope, label, created, expires, seen, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    session: q('SELECT * FROM sessions WHERE id = ?'),
    touch: q('UPDATE sessions SET seen = ?, expires = MAX(expires, ?) WHERE id = ?'),
    setScope: q('UPDATE sessions SET scope = ? WHERE id = ?'),
    setMethod: q('UPDATE sessions SET auth_method = ? WHERE id = ?'),
    dropSession: q('DELETE FROM sessions WHERE id = ?'),
    dropUserSessions: q('DELETE FROM sessions WHERE user_id = ?'),
    dropOtherCookies: q("DELETE FROM sessions WHERE user_id = ? AND id != ? AND kind != 'api'"),
    userSessions: q('SELECT * FROM sessions WHERE user_id = ? ORDER BY seen DESC'),
    sweep: q('DELETE FROM sessions WHERE expires < ?'),
    addReset: q('INSERT INTO resets (id, user_id, expires) VALUES (?, ?, ?)'),
    reset: q('SELECT * FROM resets WHERE id = ?'),
    dropReset: q('DELETE FROM resets WHERE id = ?'),
    sweepResets: q('DELETE FROM resets WHERE expires < ?'),
    addDevice: q('INSERT INTO devices (id, user_id, created, expires, seen, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    device: q('SELECT * FROM devices WHERE id = ?'),
    touchDevice: q('UPDATE devices SET seen = ? WHERE id = ?'),
    userDevices: q('SELECT * FROM devices WHERE user_id = ? ORDER BY seen DESC'),
    dropDevice: q('DELETE FROM devices WHERE id = ?'),
    dropUserDevices: q('DELETE FROM devices WHERE user_id = ?'),
    dropOtherDevices: q('DELETE FROM devices WHERE user_id = ? AND id != ?'),
    sweepDevices: q('DELETE FROM devices WHERE expires < ?'),
    userByEmail: q('SELECT * FROM users WHERE email = ?'),
    setEmail: q('UPDATE users SET email = ? WHERE id = ?'),
    addCode: q('INSERT INTO codes (email, purpose, user_id, hash, created, expires, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    lastCode: q('SELECT * FROM codes WHERE email = ? AND purpose = ? ORDER BY id DESC LIMIT 1'),
    codeStats: q('SELECT MAX(created) AS last, COUNT(*) AS n FROM codes WHERE email = ? AND created > ?'),
    useCode: q('UPDATE codes SET expires = 0 WHERE id = ?'),
    bumpCode: q('UPDATE codes SET tries = tries + 1 WHERE id = ?'),
    dropCode: q('DELETE FROM codes WHERE id = ?'),
    sweepCodes: q('DELETE FROM codes WHERE created < ?'),
    addAudit: q('INSERT INTO audit (ts, user, action, detail, ip) VALUES (?, ?, ?, ?, ?)'),
    audit: q('SELECT * FROM audit ORDER BY id DESC LIMIT ?')
  };

  return {
    db,
    user: name => s.userByName.get(String(name).toLowerCase()),
    userById: id => s.userById.get(id),
    count: () => s.userCount.get().n,
    list: () => s.users.all(),
    addUser(name, display, pw, roles) {
      const r = s.addUser.run(String(name).toLowerCase(), display, pw || null, roles || 'member', Date.now());
      return s.userById.get(r.lastInsertRowid);
    },
    setPassword: (id, pw) => s.setPw.run(pw, id),
    setTotp: (id, secret) => s.setTotp.run(secret, id),
    setTotpLast: (id, c) => s.setTotpLast.run(c, id),
    setRoles(id, roles) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const user = s.userById.get(id);
        if (user && user.roles !== roles) {
          s.setRoles.run(roles, id);
          s.dropUserSessions.run(id);
          s.dropUserDevices.run(id);
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    setDisabled: (id, v) => s.setDisabled.run(v ? 1 : 0, id),
    markLogin: id => s.setLogin.run(Date.now(), id),

    // 只存令牌的哈希，库被拿走也冒充不了
    addSession(token, userId, { kind, scope, authMethod = 'legacy', label = null, ttl, ip = null, ua = null }) {
      const now = Date.now();
      s.addSession.run(sha256(token), userId, kind, scope, label, now, now + ttl, now, ip, ua);
      s.setMethod.run(authMethod, sha256(token));
    },
    session(token) {
      const row = s.session.get(sha256(token));
      return row && row.expires > Date.now() ? row : null;
    },
    touch: (id, extendTo) => s.touch.run(Date.now(), extendTo || 0, id),
    setScope: (id, scope) => s.setScope.run(scope, id),
    setAuthentication(id, scope, method) {
      db.exec('BEGIN IMMEDIATE');
      try {
        s.setScope.run(scope, id);
        s.setMethod.run(method, id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    dropSession: id => s.dropSession.run(id),
    dropUserSessions: userId => s.dropUserSessions.run(userId),
    dropOtherCookies: (userId, keepId) => s.dropOtherCookies.run(userId, keepId),
    sessions: userId => s.userSessions.all(userId).filter(x => x.expires > Date.now()),
    sweep() { s.sweep.run(Date.now()); s.sweepResets.run(Date.now()); s.sweepDevices.run(Date.now()); s.sweepCodes.run(Date.now() - DAY); },

    userByEmail: email => (email ? s.userByEmail.get(email) : undefined),
    setEmail: (id, email) => s.setEmail.run(email || null, id),
    addCode(email, purpose, userId, hash, ttl, ip) {
      const now = Date.now();
      return s.addCode.run(email, purpose, userId || null, hash, now, now + ttl, ip || null).lastInsertRowid;
    },
    // 只认最新发的那个码，之前发的自动作废
    code(email, purpose) {
      const row = s.lastCode.get(email, purpose);
      return row && row.expires > Date.now() ? row : null;
    },
    codeStats: email => s.codeStats.get(email, Date.now() - DAY),
    useCode: id => s.useCode.run(id),
    bumpCode: id => s.bumpCode.run(id),
    dropCode: id => s.dropCode.run(id),

    // 设备令牌也只存哈希；一个人最多记 10 台，多了挤掉最久没用的
    addDevice(token, userId, { ttl, ip = null, ua = null }) {
      const now = Date.now();
      s.addDevice.run(sha256(token), userId, now, now + ttl, now, ip, ua);
      for (const d of s.userDevices.all(userId).slice(10)) s.dropDevice.run(d.id);
    },
    device(token) {
      const row = token ? s.device.get(sha256(token)) : null;
      return row && row.expires > Date.now() ? row : null;
    },
    touchDevice: id => s.touchDevice.run(Date.now(), id),
    devices: userId => s.userDevices.all(userId).filter(x => x.expires > Date.now()),
    dropDevice: id => s.dropDevice.run(id),
    dropUserDevices: userId => s.dropUserDevices.run(userId),
    dropOtherDevices: (userId, keepId) => s.dropOtherDevices.run(userId, keepId || ''),

    addReset(token, userId, ttl) { s.addReset.run(sha256(token), userId, Date.now() + ttl); },
    takeReset(token) {
      const row = s.reset.get(sha256(token));
      if (!row || row.expires < Date.now()) return null;
      s.dropReset.run(row.id);
      return row;
    },
    peekReset(token) {
      const row = s.reset.get(sha256(token));
      return row && row.expires >= Date.now() ? row : null;
    },

    audit: (user, action, detail, ip) => s.addAudit.run(Date.now(), user || null, action, detail || null, ip || null),
    auditLog: n => s.audit.all(n || 50),

    /* 第一次启动时把背单词的 users.json 导进来：账号原样保留，旧令牌按 legacy 收着，
       只给普通用户权限，前端会把它换成 Cookie 会话 */
    importLegacy(file, admins) {
      if (!file || !fs.existsSync(file) || s.userCount.get().n > 0) return 0;
      const src = JSON.parse(fs.readFileSync(file, 'utf8'));
      const adminSet = new Set((admins || []).map(x => String(x).toLowerCase()));
      let n = 0;
      db.exec('BEGIN');
      try {
        for (const key of Object.keys(src)) {
          const u = src[key] || {};
          const roles = adminSet.has(key.toLowerCase()) ? 'admin,member' : 'member';
          const r = s.addUser.run(key.toLowerCase(), String(u.display || key), null, roles, +u.created || Date.now());
          for (const t of u.tokens || []) {
            if (!t || !t.t) continue;
            const created = +t.created || Date.now();
            s.addSession.run(sha256(t.t), r.lastInsertRowid, 'legacy', 'member', null, created, Date.now() + 60 * DAY, created, null, t.ua || null);
          }
          n++;
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return n;
    }
  };
}

module.exports = { open, DAY };
