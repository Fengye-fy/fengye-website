'use strict';
// 发信：最小的 SMTP 客户端，465 直连 TLS + AUTH LOGIN，只够发验证码。腾讯云封了 25，只能走 465
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

function config(env) {
  env = env || process.env;
  const user = env.MAIL_USER || '';
  return {
    host: env.MAIL_HOST || '',
    port: +env.MAIL_PORT || 465,
    secure: env.MAIL_SECURE !== '0',   // 只有测试里的假邮件服务器才关
    user,
    pass: env.MAIL_PASS || '',
    from: env.MAIL_FROM || user,
    name: env.MAIL_NAME || 'fengyefy'
  };
}
const configured = cfg => !!(cfg.host && cfg.from);

const EMAIL_RE = /^[^\s@<>"]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const normEmail = s => String(s || '').trim().toLowerCase();
const validEmail = s => s.length <= 120 && EMAIL_RE.test(s);

const b64 = s => Buffer.from(String(s), 'utf8').toString('base64');
const word = s => '=?UTF-8?B?' + b64(s) + '?=';

// 正文 base64 编码，每行不到 76 字符，也就用不着处理行首的点；replyTo 只收校验过的邮箱，防头注入
function message(cfg, to, subject, text, opt) {
  const domain = cfg.from.split('@')[1] || 'localhost';
  const replyTo = opt && opt.replyTo && validEmail(normEmail(opt.replyTo)) ? normEmail(opt.replyTo) : '';
  return [
    'From: ' + word(cfg.name) + ' <' + cfg.from + '>',
    'To: <' + to + '>',
    ...(replyTo ? ['Reply-To: <' + replyTo + '>'] : []),
    'Subject: ' + word(subject),
    'Date: ' + new Date().toUTCString(),
    'Message-ID: <' + crypto.randomBytes(12).toString('hex') + '@' + domain + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text).replace(/.{76}/g, '$&\r\n'),
    ''
  ].join('\r\n');
}

async function send(cfg, to, subject, text, opt) {
  if (!configured(cfg)) throw new Error('没配发信邮箱');
  const sock = cfg.secure
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.connect({ host: cfg.host, port: cfg.port });
  sock.setEncoding('utf8');
  sock.setTimeout(15000, () => sock.destroy(new Error('邮件服务器没响应')));

  let buf = '', waiting = null, failure = null;
  const settle = (fn, v) => { const w = waiting; waiting = null; if (w) w[fn](v); };
  // 一条回复可能有多行：250-... 接着 250 ...，最后一行的代码后面是空格
  const take = () => {
    const m = /^(?:\d{3}-[^\n]*\n)*(\d{3})(?:[ \t][^\n]*)?\r?\n/.exec(buf);
    if (!m || !waiting) return;
    buf = buf.slice(m[0].length);
    settle('resolve', { code: m[1], text: m[0].trim().split(/\r?\n/).pop() });
  };
  sock.on('data', d => { buf += d; take(); });
  sock.on('error', e => { failure = e; settle('reject', e); });
  sock.on('close', () => settle('reject', failure || new Error('邮件服务器断开了')));
  const read = () => new Promise((resolve, reject) => {
    if (failure) return reject(failure);
    waiting = { resolve, reject };
    take();
  });
  async function step(line, expect) {
    if (line !== null) sock.write(line + '\r\n');
    const r = await read();
    if (r.code[0] !== expect) throw new Error('邮件服务器拒绝：' + r.text.slice(0, 160));
  }

  try {
    await step(null, '2');
    await step('EHLO ' + (cfg.from.split('@')[1] || 'localhost'), '2');
    if (cfg.user) {
      await step('AUTH LOGIN', '3');
      await step(b64(cfg.user), '3');
      await step(b64(cfg.pass), '2');
    }
    await step('MAIL FROM:<' + cfg.from + '>', '2');
    await step('RCPT TO:<' + to + '>', '2');
    await step('DATA', '3');
    await step(message(cfg, to, subject, text, opt) + '.', '2');
    sock.write('QUIT\r\n');
  } finally {
    sock.end();
  }
}

module.exports = { config, configured, send, message, normEmail, validEmail };
