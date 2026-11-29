#!/usr/bin/env node
'use strict';
/* fengye 个人站 · 本地发布程序（单文件，零依赖）
 * 用法：node tools/fengye.js <命令>
 *
 * token 存在 tools/.fengye.local.json，只在本地读写。面板不直接请求远端，
 * 而是「浏览器 → 本机面板后端（持 token）→ 远端」，否则 token 得写进页面 JS，同机谁都能读走。
 * 面板只绑 127.0.0.1。中文输出在代码页 936 下转 GBK 写入，否则乱码（见 reconfigureStdout）。
 * 测试用环境变量：FENGYE_HOME / FENGYE_BASE_URL / FENGYE_EDITOR / FENGYE_NO_COLOR。
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const child_process = require('child_process');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const DEFAULT_BASE = 'http://127.0.0.1:8080/';
const MAX_PANEL_PORT = 65535;

/* ---------- 基础工具 ---------- */

/* Windows 控制台默认代码页是 936(GBK)。Node 输出的是 UTF-8 字节，
 * 直接写出去会被按 GBK 解释成乱码。这里判断代码页，必要时把文本转成 GBK 再写。
 * 不引入 iconv：内置 TextEncoder 只有 UTF-8，所以借系统自带的 .NET 生成映射表。
 *
 * 判断顺序（哪一步能用就用哪一步，全失败才假定 UTF-8）：
 *  1) 注册表 HKCU\Console\CodePage —— 不需要起子进程，最稳；
 *  2) chcp 命令的输出 —— 注册表没写时兜底（沙箱/受限环境里可能 spawn 不了）；
 *  3) 都没有：按 0 处理，即当作 UTF-8 直接输出。 */
let _cpCache = null;
function readCodePageFromRegistry() {
  try {
    const out = child_process.execFileSync('reg.exe',
      ['query', 'HKCU\\Console', '/v', 'CodePage'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true });
    const m = String(out).match(/CodePage\s+REG_\w+\s+0x([0-9a-f]+)/i);
    if (m) return parseInt(m[1], 16);
    const d = String(out).match(/CodePage\s+REG_\w+\s+(\d+)/i);
    if (d) return parseInt(d[1], 10);
  } catch (e) { /* 拿不到就返回 0，交给调用方走 chcp */ }
  return 0;
}
function consoleCodePage() {
  if (_cpCache !== null) return _cpCache;
  _cpCache = 0;
  if (process.platform !== 'win32') return _cpCache;
  const fromReg = readCodePageFromRegistry();
  if (fromReg > 0) { _cpCache = fromReg; return _cpCache; }
  try {
    const out = child_process.execSync('chcp', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 });
    const m = String(out).match(/(\d{3,5})/);
    _cpCache = m ? parseInt(m[1], 10) : 0;
  } catch (e) { _cpCache = 0; }
  return _cpCache;
}

/* GBK 编码表缓存。
 *
 * 为什么不直接用 Node 写 UTF-8：Windows 老控制台（chcp 936）会把 Node 写出的
 * UTF-8 字节按 GBK 解释，于是「中文」变乱码。内置模块里没有 GBK 转换，
 * 所以借系统自带的 .NET 生成一张码表。
 *
 * 关键点：GBK 是「双字节、结构固定」的编码，所以**不需要**把上万个字都试一遍，
 * 只要让 .NET 把两个字节的解码结果一次性回传即可（单字节 0x00-0xFF +
 * 双字节 [0x81-0xFE] × [0x40-0xFE] 去掉 0x7F），一共约 2.4 万个字符，
 * 一次 PowerShell 调用就能拿到，然后反转成「码点 -> GBK 字节」。
 * 生成结果缓存到临时目录，30 天内复用。
 * 万一拿不到表（例如沙箱禁止起子进程），gbkEncode 返回 null，
 * 调用方退回直接写 UTF-8（现代终端 / 重定向到文件都是对的）。 */
const GBK_LEAD = [];        // 0x81-0xFE
for (let b = 0x81; b <= 0xFE; b++) GBK_LEAD.push(b);
const GBK_TRAIL = [];       // 0x40-0x7E, 0x80-0xFE
for (let b = 0x40; b <= 0xFE; b++) if (b !== 0x7F) GBK_TRAIL.push(b);
const GBK_SINGLE = [];
for (let b = 0x00; b <= 0xFF; b++) GBK_SINGLE.push(b);

function buildGbkMap() {
  const cache = path.join(os.tmpdir(), 'fengye-gbk-936.json');
  try {
    const st = fs.statSync(cache);
    if (st.size > 1000 && Date.now() - st.mtimeMs < 30 * 86400000) {
      return JSON.parse(fs.readFileSync(cache, 'utf8'));
    }
  } catch (e) { /* 没有缓存就现生成 */ }

  const psScript = [
    '$ErrorActionPreference="Stop"',
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    '$g=[System.Text.Encoding]::GetEncoding(936)',
    '$single = 0..255',
    '$leads = 129..254',
    '$trails = @(64..126) + @(128..254)',
    '$chars = New-Object System.Collections.Generic.List[char]',
    'foreach($b in $single){ $chars.Add($g.GetChars([byte[]]@($b))[0]) }',
    'foreach($l in $leads){ foreach($t in $trails){ $chars.Add($g.GetChars([byte[]]@($l,$t))[0]) } }',
    '[IO.File]::WriteAllText($args[0], (-join $chars), (New-Object System.Text.UTF8Encoding($false)))'
  ].join('\n');
  const outFile = cache + '.' + process.pid + '.txt';
  const tmpPs = cache + '.' + process.pid + '.ps1';
  fs.writeFileSync(tmpPs, psScript, 'utf8');
  try {
    child_process.execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpPs, outFile],
      { stdio: 'ignore', timeout: 120000, windowsHide: true });
    const chars = Array.from(fs.readFileSync(outFile, 'utf8'));
    const map = {};
    let i = 0;
    for (const cp of GBK_SINGLE) { map[chars[i++].codePointAt(0)] = cp; }
    for (const l of GBK_LEAD) {
      for (const t of GBK_TRAIL) {
        const code = (l << 8) | t;
        const ch = chars[i++];
        if (ch !== undefined && ch !== '\uFFFD' && ch.codePointAt(0) !== 0xFFFD) map[ch.codePointAt(0)] = code;
      }
    }
    const json = JSON.stringify(map);
    try { fs.writeFileSync(cache, json, 'utf8'); } catch (e) { /* 缓存写不进去也无所谓 */ }
    return map;
  } catch (e) {
    return null;
  } finally {
    for (const f of [tmpPs, outFile]) { try { fs.unlinkSync(f); } catch (e) {} }
  }
}
let _gbkMap;
let _gbkTried = false;
function gbkEncode(text) {
  if (!_gbkTried) { _gbkTried = true; try { _gbkMap = buildGbkMap(); } catch (e) { _gbkMap = null; } }
  if (!_gbkMap) return null;
  const parts = [];
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0);
    if (cp < 128) { parts.push(Buffer.from([cp])); continue; }
    const v = _gbkMap[cp];
    if (typeof v === 'number') {
      parts.push(v > 0xFF ? Buffer.from([(v >> 8) & 0xff, v & 0xff]) : Buffer.from([v & 0xff]));
      continue;
    }
    parts.push(Buffer.from('?', 'ascii'));   // GBK 里没有这个字（例如 emoji）
  }
  return Buffer.concat(parts);
}

function writeOut(text, stream) {
  stream = stream || process.stdout;
  const cp = process.platform === 'win32' ? consoleCodePage() : 65001;
  const legacyConsole = process.platform === 'win32' && stream.isTTY && cp !== 0 && cp !== 65001;
  if (legacyConsole) {
    const buf = gbkEncode(text);
    if (buf) { stream.write(buf); return; }
  }
  stream.write(text);
}
function out(text) { writeOut(String(text) + '\n', process.stdout); }
function errOut(text) { writeOut(String(text) + '\n', process.stderr); }

function padEndW(s, width) {
  s = String(s == null ? '' : s);
  let w = 0;
  for (const ch of s) w += ch.codePointAt(0) > 0x2e80 ? 2 : 1;
  let r = s;
  while (w < width) { r += ' '; w += 1; }
  return r;
}
function cutW(s, width) {
  s = String(s == null ? '' : s);
  let w = 0, r = '';
  for (const ch of s) {
    const cw = ch.codePointAt(0) > 0x2e80 ? 2 : 1;
    if (w + cw > width) { r += '…'; break; }
    r += ch; w += cw;
  }
  return r;
}

function slugify(s, fallbackPrefix) {
  const t = String(s || '').trim().toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5- ]/g, '').replace(/\s+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return t || ((fallbackPrefix || 'post') + '-' + crypto.randomBytes(4).toString('hex'));
}
function today() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/* 剥掉行尾 \r，避免 CRLF 文件把 tags 里塞进 \r */
function splitLines(text) { return String(text).replace(/\r\n?/g, '\n').split('\n'); }

/* 把 http://host:80 规整成 http://host/，并统一带结尾斜杠 */
function normalizeBase(u) {
  let s = String(u || '').trim();
  if (!s) return DEFAULT_BASE;
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  try {
    const x = new URL(s);
    if (!x.pathname || x.pathname === '') x.pathname = '/';
    if (x.pathname !== '/' && x.pathname.endsWith('/')) x.pathname = x.pathname.replace(/\/+$/, '');
    return x.origin + x.pathname;
  } catch (e) {
    throw new Error('服务器地址不合法：' + u);
  }
}
function joinUrl(base, p) {
  const b = String(base).replace(/\/+$/, '');
  const q = String(p).startsWith('/') ? p : '/' + p;
  return b + q;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- API 客户端 ---------- */

class ApiError extends Error {
  constructor(kind, message, status, body) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;          // http | network | timeout | badjson
    this.status = status || 0; // HTTP 状态码，0 表示没连上
    this.body = body;
  }
  get isAuth() { return this.status === 401; }
  get isAdminDenied() { return this.status === 403; }
  get isConflict() { return this.status === 409; }
}

function friendlyError(e) {
  if (e instanceof ApiError) {
    if (e.kind === 'network') {
      return '连不上服务器（' + e.message + '）\n' +
        '  · 检查网络是否通、地址是否正确（当前地址见 config 命令）\n' +
        '  · 默认地址是 http://127.0.0.1:8080/';
    }
    if (e.kind === 'timeout') return '请求超时：服务器响应太慢或网络不稳定，稍后重试';
    if (e.status === 401) return '登录状态已失效（token 无效或已过期），请重新执行：login';
    if (e.status === 403) return '没有权限：' + (e.body && e.body.error ? e.body.error : '当前账号不是管理员');
    if (e.status === 404) return '没找到：' + (e.body && e.body.error ? e.body.error : '目标不存在（用户名可能未注册）');
    if (e.status === 409) return '冲突：' + (e.body && e.body.error ? e.body.error : '已存在（用户名重复或短链被占用）');
    if (e.status === 400) return '请求被服务器拒绝：' + (e.body && e.body.error ? e.body.error : '参数不合法');
    return '服务器返回错误 ' + e.status + '：' + (e.body && e.body.error ? e.body.error : '未知错误');
  }
  return e && e.message ? e.message : String(e);
}

async function apiRequest(baseUrl, method, apiPath, opts) {
  opts = opts || {};
  const target = joinUrl(baseUrl, apiPath);
  const u = new URL(target);
  const lib = u.protocol === 'https:' ? https : http;
  const payload = opts.rawBody !== undefined ? opts.rawBody
    : (opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body), 'utf8'));
  const headers = {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
    'User-Agent': 'fengye-local-publisher/1.0'
  };
  if (payload) headers['Content-Type'] = opts.contentType || 'application/json; charset=utf-8';
  if (payload) headers['Content-Length'] = String(payload.length);
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;

  const timeout = opts.timeout || 20000;
  const raw = await new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, arg) => { if (!done) { done = true; fn(arg); } };
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method,
      headers, timeout
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => finish(resolve, { status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', e => finish(reject, new ApiError('network', e.message, 0, null)));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', e => {
      if (String(e.message).indexOf('timeout') >= 0) finish(reject, new ApiError('timeout', 'timeout', 0, null));
      else finish(reject, new ApiError('network', e.message, 0, null));
    });
    if (payload) req.write(payload);
    req.end();
  });

  let data = null;
  const t = String(raw.text || '').trim();
  if (t) {
    try { data = JSON.parse(t); }
    catch (e) {
      if (raw.status >= 200 && raw.status < 300) throw new ApiError('badjson', '服务器返回的不是 JSON', raw.status, null);
      data = { error: t.slice(0, 200) };
    }
  }
  return { status: raw.status, data: data || {}, raw: raw.text };
}

/* 状态码非 2xx 一律抛 ApiError，调用方按 e.status 分支 */
async function apiJson(baseUrl, method, apiPath, opts) {
  const r = await apiRequest(baseUrl, method, apiPath, opts);
  if (r.status < 200 || r.status >= 300) {
    const msg = (r.data && r.data.error) ? String(r.data.error) : ('HTTP ' + r.status);
    throw new ApiError('http', msg, r.status, r.data);
  }
  return r.data;
}

function apiGet(base, p, token) { return apiJson(base, 'GET', p, { token: token }); }
function apiPost(base, p, body, token) { return apiJson(base, 'POST', p, { body: body === undefined ? {} : body, token: token }); }
function apiDelete(base, p, token) { return apiJson(base, 'DELETE', p, { token: token }); }
/* 图片上传：把浏览器发来的原始字节原样转给远端，不做 JSON 包装 */
function apiPostRaw(base, p, buf, contentType, token) {
  return apiJson(base, 'POST', p, { rawBody: buf, contentType: contentType, token: token, timeout: 60000 });
}

async function checkConnection(base) {
  try {
    const r = await apiRequest(base, 'GET', '/api/site', { timeout: 8000 });
    if (r.status >= 200 && r.status < 500) return true;
    return false;
  } catch (e) { return false; }
}

async function fetchIdentity(base, token) {
  try { return await apiGet(base, '/api/me', token); }
  catch (e) { return null; }
}

/* ---------- 本地配置 ---------- */

function makePaths() {
  const home = process.env.FENGYE_HOME ? path.resolve(process.env.FENGYE_HOME) : __dirname;
  return {
    home: home,
    config: path.join(home, '.fengye.local.json'),
    drafts: path.join(home, 'drafts')
  };
}
let PATHS = makePaths();
/* 每次读配置前先按当前 FENGYE_HOME 重算一次路径。
 * 为什么需要：PATHS 是模块加载时算出来的，而面板（panel 命令）在进程内长期运行，
 * 如果期间家目录变了（测试里会用临时目录，或多环境切换），还算老路径就会读到
 * 别人的凭据。重算一次很便宜，换来「配置文件路径永远跟着环境走」。 */
function refreshPaths() { PATHS = makePaths(); }

function readConfig() {
  refreshPaths();
  try {
    const raw = fs.readFileSync(PATHS.config, 'utf8').replace(/^\uFEFF/, '');
    const j = JSON.parse(raw);
    return {
      baseUrl: j.baseUrl || DEFAULT_BASE,
      name: j.name || '',
      token: j.token || ''
    };
  } catch (e) {
    return { baseUrl: DEFAULT_BASE, name: '', token: '' };
  }
}
function saveConfig(cfg) {
  try { fs.mkdirSync(PATHS.home, { recursive: true }); } catch (e) {}
  const tmp = PATHS.config + '.tmp';
  const text = JSON.stringify({
    baseUrl: normalizeBase(cfg.baseUrl),
    name: cfg.name || '',
    token: cfg.token || ''
  }, null, 2) + '\n';
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, PATHS.config);
  restrictFile(PATHS.config);
  return PATHS.config;
}
/* token 是敏感信息，尽量收紧权限：POSIX 下 chmod 600；
 * Windows 下用 icacls 去掉继承并只给当前用户读权限（失败不致命）。 */
function restrictFile(file) {
  try { fs.chmodSync(file, 0o600); } catch (e) {}
  if (process.platform !== 'win32') return;
  const me = process.env.USERNAME;
  if (!me) return;
  try {
    child_process.execFileSync('icacls', [file, '/inheritance:r', '/grant:r', me + ':F'],
      { stdio: 'ignore', timeout: 5000, windowsHide: true });
  } catch (e) { /* 没权限或没有 icacls：忽略，不影响使用 */ }
}

function getBaseUrl() {
  return normalizeBase(process.env.FENGYE_BASE_URL || readConfig().baseUrl);
}

/* ---------- 交互输入 ---------- */

function createAsk() {
  // 每次新建 rl，避免 question 回调与 process.stdin 的 pause 状态互相干扰
  return function ask(questionText, opts) {
    opts = opts || {};
    return new Promise(resolve => {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      let settled = false;
      const done = v => { if (settled) return; settled = true; try { rl.close(); } catch (e) {} resolve(v); };
      rl.question(questionText, ans => done(String(ans == null ? '' : ans).trim()));
      rl.on('close', () => done(''));
    });
  };
}
function askHidden(questionText) {
  /* 不用 readline 的回显屏蔽（跨平台不一致），直接读原始字节，回显 * */
  return new Promise(resolve => {
    if (!process.stdin.isTTY) {
      // 非交互（管道/CI）：按普通行读一次
      return createAsk()(questionText).then(resolve);
    }
    process.stdout.write(questionText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    let buf = '';
    const onData = chunk => {
      const s = chunk.toString('utf8');
      for (const ch of s) {
        if (ch === '\n' || ch === '\r') {
          cleanup();
          process.stdout.write('\n');
          return resolve(buf.trim());
        } else if (ch === '\u0003') {           // Ctrl+C
          cleanup(); process.stdout.write('\n'); process.exit(130);
        } else if (ch === '\u007f' || ch === '\b') {
          if (buf) { buf = buf.slice(0, -1); process.stdout.write('\b \b'); }
        } else {
          buf += ch; process.stdout.write('*');
        }
      }
    };
    const cleanup = () => {
      stdin.removeListener('data', onData);
      try { stdin.setRawMode(!!wasRaw); } catch (e) {}
      stdin.pause();
    };
    try { stdin.setRawMode(true); } catch (e) {}
    stdin.resume();
    stdin.on('data', onData);
  });
}
async function confirm(questionText) {
  const ans = await createAsk()(questionText + ' [y/N] ');
  return /^(y|yes|是|好|确认)$/i.test(ans);
}

function validName(n) {
  return /^[\u4e00-\u9fa5A-Za-z0-9_.\-]{1,16}$/.test(String(n || ''));
}
function assertValidName(n) {
  if (!validName(n)) {
    const e = new ApiError('http', '用户名必须是 1-16 位中文、英文字母、数字或 _ - .', 400, { error: 'invalid name' });
    throw e;
  }
}

/* ---------- 编辑器 ---------- */

function editorCommand() {
  const env = process.env.FENGYE_EDITOR;
  if (env && env.trim()) return env.trim();
  if (process.platform === 'win32') throw new Error('windows-notepad');
  const e = process.env.VISUAL || process.env.EDITOR;
  return e && e.trim() ? e.trim() : 'vi';
}

/* 打开编辑器并等它退出。记事本 (notepad.exe) 不阻塞父进程，用 start /wait 等它。
 * 用 exec 而不是 spawn：要拿到退出码，并且需要 shell 来解析 PATH 与 /wait。
 *
 * 之所以做成「可替换」：自动化测试里真记事本会卡住等人关闭，测试需要一个
 * 立即返回的替代实现（见 tools.overrideOpenInEditor）。正常使用时它就是记事本。 */
let openInEditorImpl = defaultOpenInEditor;
function openInEditor(file) { return openInEditorImpl(file); }

function defaultOpenInEditor(file) {
  return new Promise((resolve, reject) => {
    let cmd;
    let opts;
    const custom = process.env.FENGYE_EDITOR && process.env.FENGYE_EDITOR.trim();
    if (process.platform === 'win32') {
      cmd = custom || ('start "" /wait notepad.exe ' + quoteWin(file));
      opts = { shell: 'cmd.exe', windowsHide: false, stdio: 'inherit' };
    } else {
      cmd = (custom || (process.env.VISUAL || process.env.EDITOR || 'vi')) + ' ' + quoteSh(file);
      opts = { shell: '/bin/sh', stdio: 'inherit' };
    }
    child_process.exec(cmd, opts, (err) => {
      if (err && err.code === 'ENOENT') return reject(new Error('找不到编辑器：' + cmd));
      resolve();
    });
  });
}
function quoteWin(p) { return '"' + String(p).replace(/"/g, '""') + '"'; }
function quoteSh(p) { return "'" + String(p).replace(/'/g, "'\\''") + "'"; }

/* ---------- front-matter ---------- */

const FM_KEYS = ['title', 'slug', 'date', 'tags', 'pinned', 'summary', 'id'];

function parseTags(v) {
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean).slice(0, 8);
  return String(v == null ? '' : v)
    .split(/[,，、]/)                       // 英文逗号 / 中文逗号 / 顿号都认
    .map(x => x.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean).slice(0, 8);
}
function parseBool(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return ['true', '1', 'yes', 'y', 'on', '是', '真', '置顶'].indexOf(s) >= 0;
}

/* 解析草稿文件：宽松但可预测。
 *  - 有 front-matter：第一行是 ---，遇到下一个 --- 结束；简单 key: value，值不加引号。
 *  - 没有 front-matter：文件名（去扩展名、去日期前缀）当标题，全文当正文。
 *  - 未知 key 忽略；空值行忽略。 */
function parseFrontMatter(text, fallbackTitle) {
  const lines = splitLines(text);
  const meta = {};
  let body = String(text);
  let has = false;
  if (lines.length && lines[0].trim() === '---') {
    let endIdx = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---' || lines[i].trim() === '...') { endIdx = i; break; }
    }
    if (endIdx > 0) {
      has = true;
      for (let i = 1; i < endIdx; i++) {
        const raw = lines[i];
        if (!raw.trim() || /^\s*#/.test(raw)) continue;
        const m = raw.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
        if (!m) continue;
        const k = m[1].toLowerCase();
        meta[k] = String(m[2]).trim().replace(/^["']|["']$/g, '');
      }
      body = lines.slice(endIdx + 1).join('\n');
    }
  }
  const title = (meta.title || '').trim() || fallbackTitle || '';
  const result = {
    hasFrontMatter: has,
    title: title,
    slug: (meta.slug || '').trim(),
    date: (meta.date || '').trim(),
    tags: parseTags(meta.tags || ''),
    pinned: parseBool(meta.pinned || ''),
    summary: (meta.summary || '').trim(),
    id: (meta.id || '').trim(),
    content: body.replace(/^\n+/, '').replace(/\s+$/, '')
  };
  if (result.date && !/^\d{4}-\d{2}-\d{2}$/.test(result.date)) {
    // 容忍 2026/1/2 这类写法：补齐成 YYYY-MM-DD
    const m = result.date.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/);
    if (m) result.date = m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');
  }
  return result;
}

function buildFrontMatter(post) {
  const tags = parseTags(post.tags || []);
  const L = ['---'];
  if (post.id) L.push('id: ' + post.id);
  L.push('title: ' + String(post.title || '').replace(/\r?\n/g, ' ').trim());
  L.push('slug: ' + (post.slug || ''));
  L.push('date: ' + (post.date || today()));
  L.push('tags: ' + tags.join(', '));
  L.push('pinned: ' + (post.pinned ? 'true' : 'false'));
  L.push('summary: ' + String(post.summary || '').replace(/\r?\n/g, ' ').trim());
  L.push('---');
  return L.join('\n');
}
function buildMarkdown(post) {
  return buildFrontMatter(post) + '\n\n' + String(post.content || '') + '\n';
}

/* 从路径猜标题：去扩展名、去 YYYY-MM-DD- 前缀、把 - 换成空格 */
function titleFromFilename(file) {
  let b = path.basename(String(file)).replace(/\.[^.]+$/, '');
  b = b.replace(/^\d{4}-\d{2}-\d{2}[-_]?/, '');
  return b.replace(/[-_]+/g, ' ').trim() || '未命名草稿';
}

/* ---------- 远端操作封装 ---------- */

async function remoteCreateOrUpdate(base, token, payload) {
  const hasId = payload && payload.id;
  try {
    const r = await apiPost(base, '/api/admin/posts', payload, token);
    return { post: r.post, created: !hasId };
  } catch (e) {
    // 更新时若 id 已失效（文章被删过），退化成新建，避免用户白写一篇
    if (hasId && e instanceof ApiError && e.status === 404) {
      const copy = Object.assign({}, payload);
      delete copy.id;
      const r = await apiPost(base, '/api/admin/posts', copy, token);
      return { post: r.post, created: true, degraded: true };
    }
    throw e;
  }
}

async function findPostBySlug(base, token, slug) {
  try {
    const r = await apiGet(base, '/api/posts/' + encodeURIComponent(slug), token);
    return r && r.post ? r.post : null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/* ---------- 子命令 ---------- */

async function cmdLogin(args) {
  const base = getBaseUrl();
  out('服务器：' + base);
  let name = (args[0] || '').trim();
  if (!name) {
    name = await createAsk()('请输入用户名（1-16 位中文/英文/数字/_.-）：');
  }
  if (!name) { errOut('已取消：用户名为空'); return 1; }
  if (!validName(name)) {
    errOut('用户名不合法：只能是 1-16 位中文、英文字母、数字或 _ - .');
    return 1;
  }

  if (!await checkConnection(base)) {
    errOut('连不上服务器 ' + base);
    errOut('  · 请检查网络；若服务器地址变了，改 ' + PATHS.config + ' 里的 baseUrl');
    return 1;
  }

  const r = await tokenLogin(base, name, () => askHidden('密码（输入时不显示）：'), () => createAsk()('两步验证码（6 位）：'));
  if (r.need) { errOut('已取消：' + (r.need === 'password' ? '密码' : '验证码') + '为空'); return 1; }
  if (r.error) { errOut('登录失败：' + r.error); return 1; }

  saveConfig({ baseUrl: base, name: r.name, token: r.token });
  out('登录成功，当前身份：' + r.name);
  out('凭据已保存到 ' + PATHS.config + '（含 token，请勿外发）');

  const me = await fetchIdentity(base, r.token);
  if (me) out(me.admin ? '身份：管理员' : '身份：普通用户（不是管理员）');
  return 0;
}

/* 用账号密码（管理员还要两步验证码）向登录服务换一个 API 令牌。
   askPw / askCode 只在服务器要的时候才调；返回空串表示用户没给，结果里带 need */
async function tokenLogin(base, name, askPw, askCode) {
  const body = { name: name, mode: 'token', label: '本地面板' };
  for (let i = 0; i < 3; i++) {
    let r;
    try { r = await apiPost(base, '/auth/login', body); }
    catch (e) {
      if (e instanceof ApiError && e.status === 404) return { error: '账号不存在，先到 ' + joinUrl(base, '/login') + ' 注册' };
      if (e instanceof ApiError && e.body && e.body.error && [401, 403, 429].indexOf(e.status) >= 0) return { error: e.body.error };
      return { error: friendlyError(e) };
    }
    if (r.token) return { token: r.token, name: r.name || name };
    if (r.need === 'password') { body.password = await askPw(); if (!body.password) return { need: 'password' }; }
    else if (r.need === 'totp') { body.totp = await askCode(); if (!body.totp) return { need: 'totp' }; }
    else return { error: '服务器没有返回令牌' };
  }
  return { error: '登录没完成' };
}

async function cmdClaim() {
  errOut('认领管理员已经取消：权限由登录服务统一给，管理员在服务器上执行 website user grant <名字> admin');
  return 1;
}

/* 保存服务器上用 website user token <名字> 发的令牌（不想在本机输密码时用） */
async function cmdToken(args) {
  const base = getBaseUrl();
  const tok = (args[0] || '').trim() || await askHidden('令牌（输入时不显示）：');
  if (!tok) { errOut('已取消：令牌为空'); return 1; }
  const me = await fetchIdentity(base, tok);
  if (!me || !me.name) { errOut('服务器不认这个令牌（过期了或者输错了）'); return 1; }
  saveConfig({ baseUrl: base, name: me.name, token: tok });
  out('令牌已保存，当前身份：' + me.name + (me.admin ? '（管理员）' : ''));
  return 0;
}

async function cmdWhoami() {
  const base = getBaseUrl();
  const cfg = readConfig();
  out('服务器  ：' + base);
  out('配置文件：' + PATHS.config + (fs.existsSync(PATHS.config) ? '' : '（尚未创建）'));
  if (!cfg.token) {
    out('登录状态：未登录（执行 login 你的用户名）');
    const online = await checkConnection(base);
    out('连接状态：' + (online ? '服务器可达' : '连不上服务器'));
    return online ? 0 : 1;
  }
  out('本地记录的账号：' + cfg.name);
  const online = await checkConnection(base);
  if (!online) {
    out('连接状态：连不上服务器（无法确认 token 是否有效）');
    return 1;
  }
  try {
    const me = await apiGet(base, '/api/me', cfg.token);
    if (!me.name) {
      out('登录状态：token 已失效（服务器不认这个令牌），请重新执行 login');
      return 1;
    }
    out('服务器确认的身份：' + me.name);
    out('管理员：' + (me.admin ? '是' : '否'));
    if (!me.admin) out('提示：这个账号不是管理员，请用管理员账号登录');
    return 0;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      out('登录状态：token 已失效，请重新执行 login');
      return 1;
    }
    errOut('查询失败：' + friendlyError(e));
    return 1;
  }
}

async function cmdList() {
  const base = getBaseUrl();
  let data;
  try { data = await apiGet(base, '/api/posts'); }
  catch (e) { errOut('读取文章列表失败：' + friendlyError(e)); return 1; }
  const posts = (data && data.posts) || [];
  if (!posts.length) {
    out('服务器上还没有文章。用 new 写一篇，然后 publish 发布。');
    return 0;
  }
  out('共 ' + posts.length + ' 篇（服务器：' + base + '）');
  out('');
  out(padEndW('#', 5) + padEndW('日期', 13) + padEndW('顶', 5) + padEndW('短链(slug)', 26) +
      padEndW('标题', 34) + padEndW('标签', 20) + '浏览');
  out('-'.repeat(104));
  posts.forEach((p, i) => {
    out(padEndW(String(i + 1), 5) + padEndW(p.date || '', 13) + padEndW(p.pinned ? '顶' : '', 5) +
        padEndW(cutW(p.slug || '', 24), 26) + padEndW(cutW(p.title || '', 32), 34) +
        padEndW(cutW((p.tags || []).join(','), 18), 20) + String(p.views || 0));
  });
  out('');
  out('提示：edit <slug> 编辑、rm <slug> 删除');
  return 0;
}

async function ensureDraftsDir() {
  fs.mkdirSync(PATHS.drafts, { recursive: true });
  return PATHS.drafts;
}

async function cmdNew(args) {
  let title = (args[0] || '').trim();
  if (!title) title = await createAsk()('文章标题：');
  if (!title) { errOut('已取消：标题为空'); return 1; }
  const slug = slugify(title, 'post');
  const dir = await ensureDraftsDir();
  let file = path.join(dir, today() + '-' + slug + '.md');
  let n = 2;
  while (fs.existsSync(file)) { file = path.join(dir, today() + '-' + slug + '-' + n + '.md'); n++; }
  const text = buildMarkdown({
    title: title, slug: slug, date: today(), tags: [], pinned: false, summary: '', content: ''
  });
  fs.writeFileSync(file, text, 'utf8');
  out('草稿已创建：' + file);
  out('正在用记事本打开，写完保存并关闭记事本即可（关闭后本程序不会自动发布）。');
  out('写完后执行：node tools/fengye.js publish "' + file + '"');
  try { await openInEditor(file); }
  catch (e) { errOut('打开编辑器失败：' + e.message + '（草稿已保存，可手动打开）'); }
  return 0;
}

function resolveDraftPath(p) {
  const candidates = [p, path.join(process.cwd(), p), path.join(PATHS.drafts, p)];
  for (const c of candidates) {
    if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return path.resolve(c);
  }
  return null;
}

async function cmdPublish(args) {
  const base = getBaseUrl();
  const cfg = readConfig();
  if (!cfg.token) { errOut('还没有登录，请先执行：node tools/fengye.js login 你的用户名'); return 1; }
  const arg = (args[0] || '').trim();
  if (!arg) { errOut('用法：node tools/fengye.js publish <草稿文件路径>'); return 1; }
  const file = resolveDraftPath(arg);
  if (!file) {
    errOut('找不到草稿文件：' + arg);
    const dir = PATHS.drafts;
    if (fs.existsSync(dir)) {
      const list = fs.readdirSync(dir).filter(f => /\.(md|markdown|txt)$/i.test(f));
      if (list.length) out('drafts 目录下现有：' + list.join('、'));
    }
    return 1;
  }
  const fm = parseFrontMatter(fs.readFileSync(file, 'utf8'), titleFromFilename(file));
  if (!fm.title) { errOut('草稿里没有标题：请在 front-matter 里写 title，或用 new 重新创建'); return 1; }
  if (!fm.content) out('提示：草稿正文是空的，将发布一篇空正文文章。');

  const payload = {
    title: fm.title,
    slug: fm.slug,
    date: fm.date || today(),
    tags: fm.tags,
    summary: fm.summary,
    pinned: fm.pinned,
    content: fm.content
  };

  let existing = null;
  if (fm.id) existing = { id: fm.id };
  if (!existing && fm.slug) existing = await findPostBySlug(base, cfg.token, fm.slug);
  if (existing) payload.id = existing.id;

  let res;
  try { res = await remoteCreateOrUpdate(base, cfg.token, payload); }
  catch (e) { errOut('发布失败：' + friendlyError(e)); return 1; }

  if (res.degraded) out('提示：原文章已不存在，已改为新建。');
  out((res.created ? '已新建' : '已更新') + '文章：' + res.post.title);
  out('  短链：' + res.post.slug);
  out('  正文：' + res.post.content.length + ' 字符');
  out('  日期：' + res.post.date + (res.post.pinned ? '  已置顶' : ''));
  out('  地址：' + joinUrl(base, '/#/posts/' + encodeURIComponent(res.post.slug)));
  return 0;
}

async function cmdEdit(args) {
  const base = getBaseUrl();
  const cfg = readConfig();
  if (!cfg.token) { errOut('还没有登录，请先执行：node tools/fengye.js login 你的用户名'); return 1; }
  const key = (args[0] || '').trim();
  if (!key) { errOut('用法：node tools/fengye.js edit <slug 或 id>'); return 1; }

  let post;
  try {
    const r = await apiGet(base, '/api/posts/' + encodeURIComponent(key), cfg.token);
    post = r.post;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      errOut('服务器上没有这篇文章：' + key + '（可用 list 查看所有短链）');
      return 1;
    }
    errOut('读取文章失败：' + friendlyError(e));
    return 1;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengye-edit-'));
  const file = path.join(tmpDir, (post.slug || post.id) + '.md');
  fs.writeFileSync(file, buildMarkdown(post), 'utf8');
  out('已导出到临时文件：' + file);
  out('正在用记事本打开，改完保存并关闭记事本，本程序会把改动推送到服务器。');
  out('（如果想放弃修改，直接把正文内容清空即可 —— 空标题会被拒绝。）');
  try { await openInEditor(file); }
  catch (e) { errOut('打开编辑器失败：' + e.message); return 1; }

  let after;
  try { after = fs.readFileSync(file, 'utf8'); }
  catch (e) { errOut('读回临时文件失败：' + e.message); return 1; }

  const fm = parseFrontMatter(after, post.title);
  const payload = {
    id: post.id,
    title: fm.title || post.title,
    slug: fm.slug || post.slug,
    date: fm.date || post.date,
    tags: fm.tags,
    summary: fm.summary,
    pinned: fm.pinned,
    content: fm.content
  };
  if (!payload.title.trim()) { errOut('标题不能为空，未推送。请重新执行 edit'); return 1; }
  if (payload.content === String(post.content || '')) {
    out('内容没有变化，未推送。');
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    return 0;
  }
  try {
    const r = await apiPost(base, '/api/admin/posts', payload, cfg.token);
    out('已更新文章：' + r.post.title + '（' + r.post.slug + '）');
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    return 0;
  } catch (e) {
    errOut('推送失败：' + friendlyError(e));
    errOut('你的修改还留在：' + file + '（可复制出来，稍后用 publish 重发）');
    return 1;
  }
}

async function cmdRm(args) {
  const base = getBaseUrl();
  const cfg = readConfig();
  if (!cfg.token) { errOut('还没有登录，请先执行：node tools/fengye.js login 你的用户名'); return 1; }
  let key = (args[0] || '').trim();
  if (!key) key = await createAsk()('要删除的 slug 或 id：');
  if (!key) { errOut('已取消'); return 1; }

  // 先查一下，让确认提示里能显示真实标题，避免删错
  let title = '';
  try {
    const r = await apiGet(base, '/api/posts/' + encodeURIComponent(key), cfg.token);
    title = r.post.title;
    key = r.post.id;      // 用 id 删更稳妥
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      errOut('服务器上没有这篇文章：' + key);
      return 1;
    }
    errOut('查询文章失败：' + friendlyError(e));
    return 1;
  }
  out('即将删除：' + title);
  out('  id      ：' + key);
  out('  服务器  ：' + base);
  const yes = await confirm('确认删除？此操作不可撤销');
  if (!yes) { out('已取消，没有删除任何东西。'); return 0; }
  try {
    await apiDelete(base, '/api/admin/posts?id=' + encodeURIComponent(key), cfg.token);
    out('已删除：' + title);
    return 0;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) { errOut('删除失败：文章不存在（可能已被删除）'); return 1; }
    errOut('删除失败：' + friendlyError(e));
    return 1;
  }
}

/* 编辑 JSON 文件并在语法错误时让用户重开编辑器。
 * 返回 null 表示用户放弃。 */
async function editJsonFile(file, label) {
  for (let round = 1; round <= 20; round++) {
    try { await openInEditor(file); }
    catch (e) { errOut('打开编辑器失败：' + e.message); return null; }
    let raw;
    try { raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
    catch (e) { errOut('读取临时文件失败：' + e.message); return null; }
    if (!raw.trim()) {
      errOut('文件是空的，' + label + '没有变化。');
      return null;
    }
    try { return JSON.parse(raw); }
    catch (e) {
      errOut('');
      errOut('JSON 语法错误，没有推送到服务器：');
      errOut('  ' + e.message);
      errOut('  文件位置：' + file);
      errOut('  常见原因：少了逗号、多了逗号、引号用了中文引号「」、“”、括号没配对。');
      const again = await confirm('要重新打开记事本修改吗？（选 N 则放弃本次修改）');
      if (!again) return null;
    }
  }
  errOut('反复出错，已放弃。');
  return null;
}

async function cmdSite(args) {
  const base = getBaseUrl();
  const cfg = readConfig();
  if (!cfg.token) { errOut('还没有登录，请先执行：node tools/fengye.js login 你的用户名'); return 1; }

  let site;
  try { site = await apiGet(base, '/api/site'); }
  catch (e) { errOut('读取站点配置失败：' + friendlyError(e)); return 1; }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengye-site-'));
  const file = path.join(tmpDir, 'site.json');
  fs.writeFileSync(file, JSON.stringify(site, null, 2) + '\n', 'utf8');
  out('站点配置已导出：' + file);
  out('正在用记事本打开。保存并关闭后会自动校验并推送回服务器。');
  out('注意：works / social / friends / nav 是数组，一改就是整段覆盖；标量字段不填则保持原值。');

  const edited = await editJsonFile(file, '站点配置');
  if (!edited) { out('已放弃，服务器配置没有变化。'); return 0; }

  /* 用户一个字都没改就别白白推一次（会无意义地刷新 updatedAt）。
   * 用规范化后的 JSON 字符串比较，避免缩进/键顺序不同造成误判。 */
  const canon = o => JSON.stringify(o, Object.keys(o || {}).sort());
  if (canon(edited) === canon(site)) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    out('配置没有变化，未推送到服务器。');
    return 0;
  }

  // 数组字段做一次本地体检，把明显的问题在推送前说出来
  const warns = [];
  const checkArr = (k, need) => {
    if (edited[k] === undefined) return;
    if (!Array.isArray(edited[k])) { warns.push(k + ' 必须是数组，已按空数组处理（原值会保留）'); delete edited[k]; return; }
    (edited[k] || []).forEach((it, i) => {
      if (!it || typeof it !== 'object') { warns.push(k + ' 第 ' + (i + 1) + ' 项不是对象，服务器会丢弃它'); return; }
      need.forEach(n => { if (!String(it[n] || '').trim()) warns.push(k + ' 第 ' + (i + 1) + ' 项缺少 ' + n + '，服务器会丢弃它'); });
    });
  };
  checkArr('works', ['title']);
  checkArr('social', ['label', 'url']);
  checkArr('friends', ['name', 'url']);
  checkArr('nav', ['key', 'label']);
  if (warns.length) {
    out('');
    out('提醒（不影响推送，但可能不是你想要的结果）：');
    warns.slice(0, 12).forEach(w => out('  · ' + w));
  }

  // 服务端是「整体替换」语义，但为稳妥起见仍以完整配置为基准推送（本地读到的完整配置 + 你的修改）
  const payload = Object.assign({}, site, edited);
  try {
    const r = await apiPost(base, '/api/admin/site', payload, cfg.token);
    out('站点配置已保存。');
    const s = r.site || {};
    out('  站名：' + (s.name || '') + '   昵称：' + (s.handle || ''));
    out('  作品 ' + ((s.works || []).length) + ' 个 · 社交 ' + ((s.social || []).length) +
        ' 个 · 友链 ' + ((s.friends || []).length) + ' 个 · 导航 ' + ((s.nav || []).length) + ' 项');
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    return 0;
  } catch (e) {
    errOut('保存失败：' + friendlyError(e));
    errOut('你的修改还留在：' + file + '（可复制出来，稍后重新执行 site）');
    return 1;
  }
}

/* ---------- 本地面板 ---------- */

const PANEL_CSS = `
:root{--fg:#111;--bg:#fff;--line:#d8d8d8;--muted:#6b6b6b;--soft:#f6f6f6;--dark:#e9e9e9}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--fg);
font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei","PingFang SC","Hiragino Sans GB","Source Han Sans SC",sans-serif}
header{border-bottom:1px solid var(--line);padding:14px 20px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
header h1{font-size:15px;margin:0;font-weight:600;letter-spacing:.02em}
.status{color:var(--muted);font-size:13px}
.status b{color:var(--fg);font-weight:600}
.dot{display:inline-block;width:7px;height:7px;border:1px solid var(--fg);border-radius:50%;margin-right:6px;vertical-align:1px}
.dot.on{background:var(--fg)}
.dot.off{background:var(--bg)}
nav{border-bottom:1px solid var(--line);padding:0 20px;display:flex;gap:0}
nav button{background:none;border:0;border-bottom:2px solid transparent;padding:11px 16px;font:inherit;
color:var(--muted);cursor:pointer}
nav button.active{color:var(--fg);border-bottom-color:var(--fg);font-weight:600}
main{padding:20px;max-width:960px}
section{display:none}section.active{display:block}
h2{font-size:14px;font-weight:600;margin:0 0 12px}
h3{font-size:13px;font-weight:600;margin:20px 0 8px;padding-bottom:5px;border-bottom:1px solid var(--line)}
label{display:block;font-size:12px;color:var(--muted);margin:10px 0 4px}
input[type=text],input[type=date],input[type=number],textarea,select{width:100%;padding:7px 9px;
border:1px solid var(--line);border-radius:2px;background:var(--bg);color:var(--fg);font:inherit}
input:focus,textarea:focus{outline:1px solid var(--fg);border-color:var(--fg)}
textarea{resize:vertical}
textarea.body{min-height:340px;font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:13px;line-height:1.6}
button{background:var(--bg);border:1px solid var(--fg);color:var(--fg);padding:7px 15px;font:inherit;
border-radius:2px;cursor:pointer}
button:hover{background:var(--soft)}
button.primary{background:var(--fg);color:var(--bg)}
button.primary:hover{background:#333}
button.small{padding:4px 9px;font-size:12px}
button[disabled]{opacity:.45;cursor:not-allowed}
.row{display:flex;gap:14px;flex-wrap:wrap}
.row>div{flex:1;min-width:210px}
.actions{display:flex;gap:9px;flex-wrap:wrap;margin:16px 0 0;align-items:center}
.lblrow{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:14px 0 6px}
.lblrow label{margin:0}
.mdhint{font-size:12.5px;color:var(--muted);line-height:2;margin:0 0 8px}
.mdhint code{font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:12px;
  background:rgba(127,127,127,.13);padding:1px 5px;border-radius:4px}
.draftstate{font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:12px;color:var(--muted);margin-left:auto}
.draftstate.on{color:var(--fg)}
.dfind{border:1px solid var(--line);border-radius:6px;padding:9px 12px;margin:0 0 14px;font-size:13px;
  display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dfind .grow{flex:1}
.draftbox{margin:0 0 16px}
.draftbox h3{font-size:13px;font-weight:600;color:var(--muted);margin:0 0 6px}
.draftbox .dhint{font-size:13px;color:var(--muted);margin:0}
.draftbox .drow{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid var(--line);font-size:13px}
.draftbox .drow .dt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.draftbox .drow .dd{color:var(--muted);font-size:12px}
.tip{margin-top:12px;padding:9px 11px;border:1px solid var(--line);border-left:3px solid var(--fg);
background:var(--soft);font-size:13px;white-space:pre-wrap;display:none}
.tip.show{display:block}
.wizard{border:1px solid var(--fg);padding:16px;margin:16px 0;max-width:560px}
.wizard p{margin:0 0 6px;font-size:13px;color:var(--muted)}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;border-bottom:1px solid var(--line);padding:8px 7px;vertical-align:top}
th{font-weight:600;font-size:12px;color:var(--muted);white-space:nowrap}
tbody tr{cursor:pointer}
tbody tr:hover{background:var(--soft)}
td.title{font-weight:600}
.empty{color:var(--muted);padding:22px 0;text-align:center;border:1px dashed var(--line)}
.itemrow{border:1px solid var(--line);padding:11px;margin:9px 0;position:relative}
.itemrow .del{position:absolute;right:9px;top:9px}
.mono{font-family:ui-monospace,Consolas,"Courier New",monospace;font-size:12px;color:var(--muted)}
footer{border-top:1px solid var(--line);padding:12px 20px;color:var(--muted);font-size:12px}
`;

const PANEL_JS = String.raw`
var S={me:null,site:null,posts:[],drafts:[],cur:null,dirty:false,
  draftId:'new',draftDirty:false,draftTimer:null,draftSnap:null,draftSaving:false};
function $(id){return document.getElementById(id)}
function el(tag,cls,txt){var e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e}
function tip(msg,ok){
  var t=$('tip');t.textContent=msg;t.className='tip show';
  t.style.borderLeftColor=ok===false?'#111':'#111';
  t.style.fontWeight=ok===false?'600':'400';
  clearTimeout(tip._t);tip._t=setTimeout(function(){t.className='tip'},9000);
}
function api(method,path,body){
  var opt={method:method,headers:{'X-Panel-Token':window.__PANEL_TOKEN__}};
  if(body!==undefined){opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(body)}
  return fetch(path,opt).then(function(r){
    return r.text().then(function(t){
      var j=null;try{j=JSON.parse(t)}catch(e){}
      if(!r.ok){var m=(j&&(j.error||j.message))||('HTTP '+r.status);throw new Error(m)}
      return j;
    });
  });
}
function esc(s){
  return String(s==null?'':s).replace(/[&<>"']/g,function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function ago(ts){
  var n=Date.now()-Number(ts||0);
  if(!ts)return '';
  if(n<60000)return '刚刚';
  if(n<3600000)return Math.floor(n/60000)+' 分钟前';
  if(n<86400000)return Math.floor(n/3600000)+' 小时前';
  var d=new Date(Number(ts));
  return (d.getMonth()+1)+'月'+d.getDate()+'日';
}
function draftIdFor(p){return (p&&p.id)?('post-'+p.id):'new'}
function readEditor(){
  S.draftSnap={
    id:S.draftId,postId:(S.cur&&S.cur.id)||'',
    title:$('fTitle').value,slug:$('fSlug').value.trim(),date:$('fDate').value,
    tags:$('fTags').value.split(/[,，、]/).map(function(s){return s.trim()}).filter(Boolean),
    summary:$('fSummary').value.trim(),content:$('fContent').value,pinned:$('fPinned').checked
  };
  return S.draftSnap;
}
function markDraft(t,on){
  var e=$('draftState');if(!e)return;
  e.textContent=t;e.className='draftstate'+(on?' on':'');
}
function flushDraft(){
  if(!S.draftDirty||!S.draftSnap||S.draftSaving)return;
  S.draftDirty=false;S.draftSaving=true;
  var body=S.draftSnap;
  api('POST','/panel/api/drafts',body).then(function(){
    var d=new Date();
    markDraft('草稿已保存 '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2),true);
    loadDrafts();
  }).catch(function(){S.draftDirty=true;markDraft('草稿没存上（检查网络）',false)})
    .then(function(){S.draftSaving=false});
}
function touchDraft(){
  readEditor();S.draftDirty=true;markDraft('写着呢…',false);
  if(S.draftTimer)clearTimeout(S.draftTimer);
  S.draftTimer=setTimeout(flushDraft,1000);
}
function insertAt(ta,text){
  var focused=document.activeElement===ta;
  var s=focused?ta.selectionStart:ta.value.length;
  var e=focused?ta.selectionEnd:ta.value.length;
  var pre=(s>0&&ta.value.slice(s-1,s)!=='\n')?'\n\n':'';
  ta.value=ta.value.slice(0,s)+pre+text+ta.value.slice(e);
  ta.selectionStart=ta.selectionEnd=s+pre.length+text.length;
  ta.focus();
}
function uploadImage(file){
  return fetch('/panel/api/upload?name='+encodeURIComponent(file.name),{
    method:'POST',
    headers:{'X-Panel-Token':window.__PANEL_TOKEN__,'Content-Type':file.type||'application/octet-stream'},
    body:file
  }).then(function(r){
    return r.text().then(function(t){
      var j=null;try{j=JSON.parse(t)}catch(e){}
      if(!r.ok)throw new Error((j&&j.error)||('HTTP '+r.status));
      return j;
    });
  });
}
function loadDrafts(){
  return api('GET','/panel/api/drafts').then(function(d){S.drafts=d.drafts||[];renderDrafts()})
    .catch(function(){S.drafts=[];renderDrafts()});
}
function renderDrafts(){
  var box=$('draftRows');if(!box)return;
  /* 草稿箱常驻：只在有草稿时才出现的话，没人知道这个功能存在 */
  if(!S.drafts.length){
    box.innerHTML='<div class="draftbox"><h3>草稿箱</h3>'+
      '<p class="dhint">空的。写文章时会自动存到这里，关掉面板也丢不了。</p></div>';
    return;
  }
  var h='<div class="draftbox"><h3>草稿箱 · '+S.drafts.length+' 份没发布的</h3>';
  S.drafts.forEach(function(d){
    h+='<div class="drow"><span class="dt">'+esc(d.title||'（还没写标题）')+'</span>'+
       '<span class="dd">'+ago(d.updatedAt)+'</span>'+
       '<button data-open="'+esc(d.id)+'">继续写</button>'+
       '<button data-drop="'+esc(d.id)+'">丢弃</button></div>';
  });
  box.innerHTML=h+'</div>';
  var rows=box.querySelectorAll('.drow');
  for(var i=0;i<rows.length;i++){
    (function(row){
      var id=row.querySelector('[data-open]').getAttribute('data-open');
      row.querySelector('[data-open]').onclick=function(){
        api('GET','/panel/api/drafts/'+encodeURIComponent(id)).then(function(d){openDraft(d.draft)})
          .catch(function(e){tip('打开草稿失败：'+e.message,false)});
      };
      row.querySelector('[data-drop]').onclick=function(){
        if(!confirm('丢弃这份草稿？正文就找不回来了。'))return;
        api('DELETE','/panel/api/drafts?id='+encodeURIComponent(id)).then(function(){
          tip('已丢弃');return loadDrafts();
        }).catch(function(e){tip('丢弃失败：'+e.message,false)});
      };
    })(rows[i]);
  }
}
function openDraft(d){
  S.cur=d.postId?{id:d.postId}:null;
  S.draftId=d.id;
  $('editorTitle').textContent=d.postId?('编辑文章：'+(d.title||'')):'新建文章';
  $('fTitle').value=d.title||'';$('fSlug').value=d.slug||'';$('fDate').value=d.date||'';
  $('fTags').value=(d.tags||[]).join(', ');$('fPinned').checked=!!d.pinned;
  $('fSummary').value=d.summary||'';$('fContent').value=d.content||'';
  $('draftFind').innerHTML='';
  S.draftDirty=false;
  tabs('editor');
  if(d.postId)api('GET','/panel/api/posts/'+encodeURIComponent(d.postId)).then(function(r){S.cur=r.post})
    .catch(function(){});
  markDraft('已恢复草稿',true);
}
function tabs(name){
  var bs=document.querySelectorAll('nav button');
  for(var i=0;i<bs.length;i++){
    var on=bs[i].getAttribute('data-tab')===name;
    bs[i].className=on?'active':'';
    $(bs[i].getAttribute('data-tab')).className=on?'active':'';
  }
  if(name==='site')renderSite();
  if(name==='posts'){loadDrafts();if(!S.posts.length)loadPosts();}
  if(name!=='editor')flushDraft();
}
function renderStatus(){
  var me=S.me||{};
  var st=$('conn'),u=$('user'),a=$('role');
  st.innerHTML='<span class="dot '+(me.online?'on':'off')+'"></span>'+(me.online?'连接正常':'连接异常');
  u.textContent=me.name?('当前用户：'+me.name):'未登录';
  a.textContent=me.name?(me.admin?'管理员':'普通用户'):'';
  $('wizard').style.display=!me.name?'block':'none';
  $('setupName').value=me.name||'';
  $('wizardNote').textContent='用 fengyefy 账号登录；管理员还要填手机上的两步验证码。';
}
function loadState(){
  return api('GET','/panel/api/whoami').then(function(d){
    S.me=d;renderStatus();
    return loadSite();
  }).catch(function(e){
    S.me={online:false,name:null,admin:false};renderStatus();
    tip('无法连接远端服务器：'+e.message,false);
  });
}
function loadSite(){
  return api('GET','/panel/api/site').then(function(d){S.site=d;$('siteName').textContent=d.name||'';return d});
}
function loadPosts(){
  return api('GET','/panel/api/posts').then(function(d){S.posts=d.posts||[];renderPosts()})
    .catch(function(e){tip('读取文章失败：'+e.message,false)});
}
function renderPosts(){
  var tb=$('postRows');tb.innerHTML='';
  if(!S.posts.length){
    tb.appendChild(el('div','empty','还没有文章。点上面的「新建文章」写第一篇。'));
    return;
  }
  var t=el('table');
  var h=el('thead');var hr=el('tr');
  ['标题','日期','标签','置顶','浏览','操作'].forEach(function(x){hr.appendChild(el('th',null,x))});
  h.appendChild(hr);t.appendChild(h);
  var b=el('tbody');
  S.posts.forEach(function(p){
    var tr=el('tr');
    tr.appendChild(el('td','title',p.title||''));
    tr.appendChild(el('td',null,p.date||''));
    tr.appendChild(el('td',null,(p.tags||[]).join(', ')));
    tr.appendChild(el('td',null,p.pinned?'是':''));
    tr.appendChild(el('td',null,String(p.views||0)));
    var td=el('td');
    td.appendChild(el('span','mono',p.slug||''));
    tr.appendChild(td);
    tr.onclick=function(){openPost(p.id||p.slug)};
    b.appendChild(tr);
  });
  t.appendChild(b);tb.appendChild(t);
}
function fillForm(p){
  S.cur=p||null;S.dirty=false;
  S.draftId=draftIdFor(p);S.draftDirty=false;S.draftSnap=null;
  $('editorTitle').textContent=p?('编辑文章：'+(p.title||'')):'新建文章';
  $('fTitle').value=p?p.title||'':'';
  $('fSlug').value=p?p.slug||'':'';
  $('fDate').value=(p&&p.date)||new Date().toISOString().slice(0,10);
  $('fTags').value=p?(p.tags||[]).join(', '):'';
  $('fPinned').checked=!!(p&&p.pinned);
  $('fSummary').value=p?p.summary||'':'';
  $('fContent').value=p?p.content||'':'';
  $('draftFind').innerHTML='';markDraft('');
  tabs('editor');
  checkDraft(p);
}
/* 打开时问一句：上次那份没写完的还在，要不要接着写 */
function checkDraft(p){
  var base=p||{};
  api('GET','/panel/api/drafts/'+encodeURIComponent(S.draftId)).then(function(r){
    var d=r&&r.draft;
    if(!d||String(d.content||'').trim()==='')return;
    var same=String(d.content||'')===String(base.content||'')
      &&String(d.title||'')===String(base.title||'')
      &&String(d.summary||'')===String(base.summary||'')
      &&String(d.slug||'')===String(base.slug||'');
    if(same)return;
    $('draftFind').innerHTML='<div class="dfind"><span>找到 '+ago(d.updatedAt)+'写了一半的草稿</span>'+
      '<span class="grow"></span><button id="dFindRestore">恢复</button>'+
      '<button id="dFindDrop">丢弃</button></div>';
    $('dFindRestore').onclick=function(){
      $('fTitle').value=d.title||'';$('fSlug').value=d.slug||'';$('fDate').value=d.date||'';
      $('fTags').value=(d.tags||[]).join(', ');$('fPinned').checked=!!d.pinned;
      $('fSummary').value=d.summary||'';$('fContent').value=d.content||'';
      $('draftFind').innerHTML='';S.draftDirty=false;markDraft('已恢复草稿',true);
    };
    $('dFindDrop').onclick=function(){
      api('DELETE','/panel/api/drafts?id='+encodeURIComponent(S.draftId))
        .then(function(){loadDrafts()}).catch(function(){});
      $('draftFind').innerHTML='';
    };
  }).catch(function(){});
}
function openPost(key){
  api('GET','/panel/api/posts/'+encodeURIComponent(key)).then(function(d){fillForm(d.post)})
    .catch(function(e){tip('打开文章失败：'+e.message,false)});
}
function newPost(){
  fillForm(null);
  $('fContent').value='';tip('已切换到新建模式，填好标题后点保存。');
}
function savePost(){
  var body={
    title:$('fTitle').value.trim(),
    slug:$('fSlug').value.trim(),
    date:$('fDate').value.trim(),
    tags:$('fTags').value.split(/[,，、]/).map(function(s){return s.trim()}).filter(Boolean),
    pinned:$('fPinned').checked,
    summary:$('fSummary').value.trim(),
    content:$('fContent').value
  };
  if(!body.title){tip('标题不能为空。',false);return}
  if(S.cur&&S.cur.id)body.id=S.cur.id;
  api('POST','/panel/api/posts',body).then(function(d){
    tip('已保存：'+(d.post.title||'')+'（短链 '+(d.post.slug||'')+'）');
    /* 发布成功，草稿使命结束，删掉免得列表里一直挂着一条已发布的"草稿" */
    S.draftDirty=false;if(S.draftTimer)clearTimeout(S.draftTimer);
    api('DELETE','/panel/api/drafts?id='+encodeURIComponent(S.draftId)).catch(function(){});
    S.cur=d.post;fillForm(d.post);loadDrafts();
    return loadPosts();
  }).catch(function(e){tip('保存失败：'+e.message,false)});
}
function delPost(){
  if(!S.cur||!S.cur.id){tip('当前是新建状态，没有可删除的文章。',false);return}
  if(!confirm('确认删除「'+(S.cur.title||'')+'」？此操作不可撤销。'))return;
  api('DELETE','/panel/api/posts?id='+encodeURIComponent(S.cur.id)).then(function(){
    tip('已删除。');fillForm(null);return loadPosts();
  }).catch(function(e){tip('删除失败：'+e.message,false)});
}
var FIELDS=[
  ['name','站名'],['handle','昵称/handle'],['tagline','一句话标语'],['intro','自我介绍',true],
  ['avatar','头像地址'],['footer','页脚'],['icp','ICP 备案号']
];
var ARRAYS=[
  {k:'works',t:'作品（缺 title 的会被服务器丢弃）',f:[['icon','图标'],['title','标题'],['desc','说明'],['url','链接'],['tag','标签'],['external','新窗口打开','bool']]},
  {k:'social',t:'社交链接（label 与 url 必填）',f:[['icon','图标'],['label','名称'],['url','链接']]},
  {k:'friends',t:'友链（name 与 url 必填）',f:[['name','名称'],['url','链接'],['desc','说明']]},
  {k:'nav',t:'导航（key 与 label 必填）',f:[['key','key'],['label','显示文字']]}
];
function renderSite(){
  if(!S.site)return;
  var f=$('siteFields');f.innerHTML='';
  FIELDS.forEach(function(x){
    var lab=el('label',null,x[1]);f.appendChild(lab);
    var inp=x[2]?el('textarea'):el('input');
    if(!x[2])inp.type='text';
    inp.id='s_'+x[0];inp.value=S.site[x[0]]||'';
    f.appendChild(inp);
  });
  var box=$('arrays');box.innerHTML='';
  ARRAYS.forEach(function(a){
    var wrap=el('div');wrap.appendChild(el('h3',null,a.t));
    var rows=el('div');rows.id='rows_'+a.k;
    (S.site[a.k]||[]).forEach(function(item){rows.appendChild(arrayRow(a,item))});
    wrap.appendChild(rows);
    var add=el('button','small','添加一行');
    add.onclick=function(){rows.appendChild(arrayRow(a,{}))};
    wrap.appendChild(add);
    box.appendChild(wrap);
  });
}
function arrayRow(a,item){
  var d=el('div','itemrow');
  a.f.forEach(function(fd){
    var lab=el('label',null,fd[1]);d.appendChild(lab);
    var inp;
    if(fd[2]==='bool'){
      inp=el('input');inp.type='checkbox';inp.checked=!!item[fd[0]];inp.style.width='auto';
    }else{
      inp=el('input');inp.type='text';inp.value=item[fd[0]]||'';
    }
    inp.setAttribute('data-k',fd[0]);
    d.appendChild(inp);
  });
  var del=el('button','small del','删除本行');
  del.onclick=function(){d.parentNode.removeChild(d)};
  d.appendChild(del);
  return d;
}
function saveSite(){
  var body={};
  FIELDS.forEach(function(x){var e=$('s_'+x[0]);if(e)body[x[0]]=e.value});
  ARRAYS.forEach(function(a){
    var rows=$('rows_'+a.k);if(!rows)return;
    var list=[];
    for(var i=0;i<rows.children.length;i++){
      var r=rows.children[i],item={},empty=true;
      for(var j=0;j<r.children.length;j++){
        var e=r.children[j];
        var k=e.getAttribute&&e.getAttribute('data-k');
        if(!k)continue;
        if(e.type==='checkbox'){item[k]=e.checked}
        else{item[k]=e.value.trim();if(item[k])empty=false}
      }
      if(!empty)list.push(item);
    }
    body[a.k]=list;
  });
  api('POST','/panel/api/site',body).then(function(d){
    S.site=d.site||S.site;renderSite();
    tip('站点设置已保存到服务器。');
  }).catch(function(e){tip('保存失败：'+e.message,false)});
}
function setup(){
  var name=$('setupName').value.trim(),pw=$('setupPw').value,code=$('setupCode').value.trim();
  if(!name){tip('请填写用户名。',false);return}
  $('btnSetup').disabled=true;
  api('POST','/panel/api/setup',{name:name,password:pw,totp:code}).then(function(d){
    $('setupPw').value='';$('setupCode').value='';
    tip('登录成功，当前用户：'+d.name+(d.admin?'（管理员）':'（不是管理员）'));
    return loadState();
  }).catch(function(e){
    if(/验证码/.test(e.message))$('setupCodeRow').style.display='block';
    tip('登录失败：'+e.message,false);
  }).then(function(){$('btnSetup').disabled=false});
}
document.addEventListener('DOMContentLoaded',function(){
  var bs=document.querySelectorAll('nav button');
  for(var i=0;i<bs.length;i++){
    bs[i].onclick=function(){tabs(this.getAttribute('data-tab'))};
  }
  $('btnReload').onclick=function(){loadState().then(loadPosts).then(function(){tip('已刷新。')})};
  $('btnSetup').onclick=setup;
  $('btnNew').onclick=newPost;
  $('btnSave').onclick=savePost;
  $('btnDel').onclick=delPost;
  ['fTitle','fSlug','fDate','fTags','fSummary','fContent'].forEach(function(id){$(id).oninput=touchDraft});
  $('fPinned').onchange=touchDraft;
  $('btnImg').onclick=function(){$('fImg').click()};
  $('fImg').onchange=function(){
    var f=$('fImg').files&&$('fImg').files[0];
    if(!f)return;
    var btn=$('btnImg');btn.disabled=true;btn.textContent='上传中…';
    uploadImage(f).then(function(r){
      insertAt($('fContent'),'!['+String(f.name).replace(/\.[^.]+$/,'')+']('+r.url+')');
      touchDraft();markDraft('图片已插入',true);tip('图片已插入正文');
    }).catch(function(e){tip('插图失败：'+e.message,false)})
      .then(function(){btn.disabled=false;btn.textContent='＋ 插入图片';$('fImg').value=''});
  };
  window.addEventListener('beforeunload',flushDraft);
  $('btnSiteSave').onclick=saveSite;
  loadState();loadPosts();
});
`;

function panelHtml(port, panelToken) {
  const head = '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
    '<meta name="referrer" content="no-referrer">\n' +
    '<title>fengye · 本地发布面板</title>\n<style>' + PANEL_CSS + '</style>\n</head>\n';
  const body = [
    '<body>',
    '<header>',
    '  <h1>fengye · 本地发布面板</h1>',
    '  <span class="status" id="conn"></span>',
    '  <span class="status" id="user"></span>',
    '  <span class="status" id="role"></span>',
    '  <span class="status mono" style="margin-left:auto">127.0.0.1:' + port + '</span>',
    '  <button class="small" id="btnReload">刷新</button>',
    '</header>',
    '<nav>',
    '  <button data-tab="posts" class="active">文章</button>',
    '  <button data-tab="editor">编辑器</button>',
    '  <button data-tab="site">站点设置</button>',
    '  <button data-tab="help">帮助</button>',
    '</nav>',
    '<main>',
    '  <div class="tip" id="tip"></div>',
    '  <div class="wizard" id="wizard" style="display:none">',
    '    <p>登录</p>',
    '    <label for="setupName">用户名</label>',
    '    <input type="text" id="setupName" autocomplete="off" spellcheck="false">',
    '    <label for="setupPw">密码</label>',
    '    <input type="password" id="setupPw" autocomplete="off">',
    '    <div id="setupCodeRow" style="display:none">',
    '      <label for="setupCode">两步验证码（6 位）</label>',
    '      <input type="text" id="setupCode" autocomplete="off" inputmode="numeric" maxlength="6">',
    '    </div>',
    '    <p id="wizardNote" style="margin-top:9px"></p>',
    '    <div class="actions"><button class="primary" id="btnSetup">登录</button></div>',
    '    <p style="margin-top:9px">密码只用来换一个令牌，令牌只存在这台电脑上，不会出现在本页面里。</p>',
    '  </div>',
    '  <section id="posts" class="active">',
    '    <h2>文章列表</h2>',
    '    <div class="actions"><button class="primary" id="btnNew">新建文章</button></div>',
    '    <div id="draftRows"></div>',
    '    <div id="postRows"></div>',
    '  </section>',
    '  <section id="editor">',
    '    <h2 id="editorTitle">新建文章</h2>',
    '    <div id="draftFind"></div>',
    '    <div class="row">',
    '      <div><label for="fTitle">标题</label><input type="text" id="fTitle"></div>',
    '      <div><label for="fSlug">短链 slug（留空按标题自动生成）</label><input type="text" id="fSlug"></div>',
    '    </div>',
    '    <div class="row">',
    '      <div><label for="fDate">日期</label><input type="date" id="fDate"></div>',
    '      <div><label for="fTags">标签（逗号分隔，最多 8 个）</label><input type="text" id="fTags"></div>',
    '      <div style="flex:0 0 auto;min-width:0">',
    '        <label for="fPinned">置顶</label>',
    '        <input type="checkbox" id="fPinned" style="width:auto">',
    '      </div>',
    '    </div>',
    '    <label for="fSummary">摘要（一句话，最多 300 字）</label>',
    '    <input type="text" id="fSummary">',
    '    <div class="lblrow"><label for="fContent">正文（Markdown）</label>',
    '      <button id="btnImg" type="button">＋ 插入图片</button></div>',
    '    <p class="mdhint">块级（各自独立成行即可，不用特意空行）：'+
      '<code># 标题</code> <code>## 标题</code> <code>### 小标题</code> · <code>&gt; 引用</code> · '+
      '<code>- 列表</code> <code>1. 编号列表</code> · <code>``` 代码块 ```</code><br>'+
      '行内：<code>**粗体**</code> <code>*斜体*</code> <code>`行内代码`</code> '+
      '<code>[文字](链接)</code> <code>![说明](图片地址)</code></p>',
    '    <textarea id="fContent" class="body" spellcheck="false"></textarea>',
    '    <input type="file" id="fImg" accept="image/png,image/jpeg,image/gif,image/webp" style="display:none">',
    '    <div class="actions">',
    '      <button class="primary" id="btnSave">保存到服务器</button>',
    '      <button id="btnDel">删除这篇文章</button>',
    '      <span id="draftState" class="draftstate"></span>',
    '    </div>',
    '  </section>',
    '  <section id="site">',
    '    <h2>站点设置</h2>',
    '    <div id="siteFields"></div>',
    '    <div id="arrays"></div>',
    '    <div class="actions"><button class="primary" id="btnSiteSave">保存站点设置</button></div>',
    '  </section>',
    '  <section id="help">',
    '    <h2>说明</h2>',
    '    <p>本面板只监听本机 127.0.0.1，浏览器不直接访问远端服务器；远端 token 保存在本机配置文件中，'
      + '由面板后端代为请求，因此页面里看不到 token。</p>',
    '    <p>标量字段（站名、标语等）服务器会保留未提交的原值；数组字段（作品/社交/友链/导航）一提交就是整段覆盖，'
      + '删除行即等于删除该条。</p>',
    '    <p>面板是临时工具：关掉运行它的窗口，面板就停止了。命令行等价操作用 node tools/fengye.js help 查看。</p>',
    '  </section>',
    '</main>',
    '<footer>fengye 个人站 · 本地发布程序 · 只在本机运行</footer>',
    '<script>window.__PANEL_TOKEN__=' + JSON.stringify(panelToken) + ';</script>',
    '<script>' + PANEL_JS + '</script>',
    '</body>\n</html>\n'
  ].join('\n');
  return head + body;
}

function sendJson(res, code, obj) {
  const b = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': b.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(b);
}
function readJsonBody(req, limit) {
  return new Promise(resolve => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > (limit || 2e6)) { req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const t = Buffer.concat(chunks).toString('utf8').trim();
      if (!t) return resolve({});
      try { resolve(JSON.parse(t)); } catch (e) { resolve(undefined); }
    });
    req.on('error', () => resolve(undefined));
  });
}
/* 上传是裸二进制体，不能走 readJsonBody */
function readRawBody(req, limit) {
  return new Promise(resolve => {
    let n = 0, over = false; const chunks = [];
    req.on('data', c => { n += c.length; if (n > (limit || 9e6)) { over = true; req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}
function panelErrOut(res, e) {
  if (e instanceof ApiError) {
    if (e.kind === 'network') return sendJson(res, 502, { error: '连不上远端服务器，请检查网络' });
    if (e.kind === 'timeout') return sendJson(res, 504, { error: '远端服务器响应超时' });
    return sendJson(res, e.status || 500, { error: e.body && e.body.error ? e.body.error : e.message });
  }
  return sendJson(res, 500, { error: e && e.message ? e.message : '面板内部错误' });
}

function createPanel(baseUrl, port, debug) {
  refreshPaths();          // 面板长期驻留，先在启动时把路径对齐当前环境
  const log = m => { if (debug) out(m); };
  let browserInfo = '正在检查远端服务器…';
  const server = http.createServer((req, res) => {
    handlePanelRequest(req, res, baseUrl, server, log);
  });
  server.on('listening', () => {
    probe();
  });
  async function probe() {
    const online = await checkConnection(baseUrl);
    if (online) {
      const cfg = readConfig();
      const me = cfg.token ? await fetchIdentity(baseUrl, cfg.token) : null;
      browserInfo = online ? (me && me.name ? '已连接，当前身份：' + me.name : '已连接远端服务器') : '连不上远端服务器';
      if (browserInfo) log('  远端状态：' + browserInfo);
    } else {
      browserInfo = '连不上远端服务器（' + baseUrl + '）';
      log('  远端状态：' + browserInfo);
      log('  · 面板仍会启动，但读写操作会失败；请检查网络或配置里的 baseUrl');
    }
  }
  return server;
}

async function handlePanelRequest(req, res, baseUrl, server, log) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  const method = req.method;

  /* 只允许来自本机的请求（双保险：服务本身也只绑 127.0.0.1） */
  const ra = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (ra !== '127.0.0.1' && ra !== '::1') { sendJson(res, 403, { error: '只接受本机访问' }); return; }

  /* 简单的同源校验：浏览器发来的跨站表单/脚本一定带别的 Origin，直接拒绝 */
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch (e) { host = null; }
    if (host !== req.headers.host) { sendJson(res, 403, { error: '拒绝跨站请求' }); return; }
  }

  if (p === '/panel/api/whoami' && method === 'GET') {
    const base = baseUrl;
    const cfg = readConfig();
    let out2 = { online: false, name: null, admin: false, baseUrl: base };
    const online = await checkConnection(base);
    out2.online = online;
    if (online) {
      try {
        const me = await apiGet(base, '/api/me', cfg.token);
        out2.name = me.name; out2.admin = !!me.admin;
      } catch (e) { /* 保持未登录 */ }
    }
    return sendJson(res, 200, out2);
  }

  if (p === '/panel/api/setup' && method === 'POST') {
    const body = await readJsonBody(req);
    if (body === undefined) return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    const name = String(body.name || '').trim();
    if (!validName(name)) return sendJson(res, 400, { error: '用户名必须是 1-16 位中文、英文字母、数字或 _ - .' });
    const base = baseUrl;
    const r = await tokenLogin(base, name, async () => String(body.password || ''), async () => String(body.totp || ''));
    if (r.need) return sendJson(res, 400, { error: r.need === 'password' ? '请填写密码' : '这个账号要两步验证码', need: r.need });
    if (r.error) return sendJson(res, 400, { error: r.error });
    saveConfig({ baseUrl: base, name: r.name, token: r.token });
    const me = await fetchIdentity(base, r.token);
    return sendJson(res, 200, { ok: true, name: r.name, admin: !!(me && me.admin) });
  }

  if (p === '/panel/api/site' && method === 'GET') {
    try { return sendJson(res, 200, await apiGet(baseUrl, '/api/site')); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/site' && method === 'POST') {
    const body = await readJsonBody(req);
    if (body === undefined) return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    const cfg = readConfig();
    try { return sendJson(res, 200, await apiPost(baseUrl, '/api/admin/site', body, cfg.token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/posts' && method === 'GET') {
    try { return sendJson(res, 200, await apiGet(baseUrl, '/api/posts')); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/posts' && method === 'POST') {
    const body = await readJsonBody(req);
    if (body === undefined) return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    const cfg = readConfig();
    try { return sendJson(res, 200, await apiPost(baseUrl, '/api/admin/posts', body, cfg.token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/posts' && method === 'DELETE') {
    const cfg = readConfig();
    const id = u.searchParams.get('id') || '';
    if (!id) return sendJson(res, 400, { error: '缺少 id 参数' });
    try { return sendJson(res, 200, await apiDelete(baseUrl, '/api/admin/posts?id=' + encodeURIComponent(id), cfg.token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p.startsWith('/panel/api/posts/') && method === 'GET') {
    const key = decodeURIComponent(p.slice('/panel/api/posts/'.length));
    const cfg = readConfig();
    try { return sendJson(res, 200, await apiGet(baseUrl, '/api/posts/' + encodeURIComponent(key), cfg.token)); }
    catch (e) { return panelErrOut(res, e); }
  }

  /* 草稿：面板自己不留档，一律转给远端（这样换台电脑也找得回来） */
  if (p === '/panel/api/drafts' && method === 'GET') {
    try { return sendJson(res, 200, await apiGet(baseUrl, '/api/admin/drafts', readConfig().token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/drafts' && method === 'POST') {
    const body = await readJsonBody(req);
    if (body === undefined) return sendJson(res, 400, { error: '请求体不是合法 JSON' });
    try { return sendJson(res, 200, await apiPost(baseUrl, '/api/admin/drafts', body, readConfig().token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/drafts' && method === 'DELETE') {
    const id = u.searchParams.get('id') || '';
    if (!id) return sendJson(res, 400, { error: '缺少 id 参数' });
    try { return sendJson(res, 200, await apiDelete(baseUrl, '/api/admin/drafts?id=' + encodeURIComponent(id), readConfig().token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p.indexOf('/panel/api/drafts/') === 0 && method === 'GET') {
    const id = decodeURIComponent(p.slice('/panel/api/drafts/'.length));
    try { return sendJson(res, 200, await apiGet(baseUrl, '/api/admin/drafts/' + encodeURIComponent(id), readConfig().token)); }
    catch (e) { return panelErrOut(res, e); }
  }
  if (p === '/panel/api/upload' && method === 'POST') {
    const buf = await readRawBody(req, 9 * 1024 * 1024);
    if (!buf) return sendJson(res, 413, { error: '图片太大或读取失败' });
    const name = u.searchParams.get('name') || '';
    try {
      return sendJson(res, 200, await apiPostRaw(baseUrl, '/api/admin/upload?name=' + encodeURIComponent(name),
        buf, req.headers['content-type'] || 'application/octet-stream', readConfig().token));
    } catch (e) { return panelErrOut(res, e); }
  }

  if (p === '/' && (method === 'GET' || method === 'HEAD')) {
    const html = Buffer.from(panelHtml(server.address() ? server.address().port : 0, server.__panelToken), 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      // 面板不引用任何外部资源；插图功能要显示自己服务器上的图片，所以放行 img-src 'self'
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self'"
    });
    return res.end(method === 'HEAD' ? undefined : html);
  }
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }

  sendJson(res, 404, { error: '面板没有这个路由：' + p });
}

async function cmdPanel(args) {
  if (typeof fetch !== 'function') {
    errOut('当前 Node 版本过低（需要 18+），无法运行面板。');
    return 1;
  }
  const noOpen = args.indexOf('--no-open') >= 0;
  const portArg = args.filter(a => /^\d+$/.test(a))[0];
  const port = portArg ? parseInt(portArg, 10) : 8799;
  if (!port || port > MAX_PANEL_PORT) { errOut('端口不合法：' + portArg); return 1; }
  const base = getBaseUrl();

  const server = createPanel(base, port, true);
  server.__panelToken = crypto.randomBytes(16).toString('hex');

  const started = await new Promise(resolve => {
    let settled = false;
    server.once('error', e => {
      if (settled) return; settled = true;
      if (e.code === 'EADDRINUSE') {
        errOut('端口 ' + port + ' 已被占用。换一个端口，例如：');
        errOut('  node tools/fengye.js panel ' + (port + 1));
      } else {
        errOut('面板启动失败：' + e.message);
      }
      resolve(false);
    });
    server.listen(port, '127.0.0.1', () => { if (!settled) { settled = true; resolve(true); } });
  });
  if (!started) return 1;

  const url = 'http://127.0.0.1:' + port + '/';
  out('');
  out('本地发布面板已启动：' + url);
  out('  远端服务器：' + base);
  out('  只监听 127.0.0.1，同一局域网的其它机器访问不到。');
  out('  浏览器里不会出现 token（由面板后端代为请求远端）。');
  out('  按 Ctrl+C 退出面板。');
  out('');
  if (!noOpen) {
    try {
      child_process.exec('start "" ' + quoteWin(url), { shell: 'cmd.exe', windowsHide: true });
      out('已尝试打开默认浏览器。若没有自动打开，请手动访问上面的地址。');
    } catch (e) {
      out('自动打开浏览器失败，请手动访问：' + url);
    }
  }

  await new Promise(resolve => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      /* 摘掉自己的信号监听：否则反复启停面板会不断堆积监听器
       * （Node 到 11 个就告警，测试里能明显看到）。 */
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      out('');
      out('正在关闭面板…');
      try { server.close(); } catch (e) {}
      resolve();
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    server.on('close', () => { if (!stopped) { stopped = true; resolve(); } });
  });
  return 0;
}

/* ---------- 帮助 ---------- */

function helpText() {
  return [
    'fengye 个人站 · 本地发布程序（零依赖，Windows）',
    '',
    '用法：node tools/fengye.js <命令> [参数...]',
    '',
    '账号',
    '  login [用户名]        用账号密码（管理员加两步验证码）换一个令牌并保存',
    '  token [令牌]          保存服务器上 website user token <名字> 发的令牌',
    '  whoami                显示当前用户名、是否管理员、服务器地址',
    '',
    '文章',
    '  list                  列出服务器上的所有文章',
    '  new [标题]            新建草稿并用记事本打开（草稿在 tools/drafts 下）',
    '  publish <草稿路径>    发布草稿；草稿里的 slug 已存在则更新，否则新建',
    '  edit <slug或id>       拉取文章到临时文件，用记事本改完后自动推回服务器',
    '  rm <slug或id>         删除文章（会二次确认）',
    '',
    '站点',
    '  site                  用记事本编辑完整站点配置（作品/社交/友链/导航）',
    '  panel [端口]          启动本地浏览器面板（默认 127.0.0.1:8799）',
    '                        --no-open 只启动不打开浏览器',
    '',
    '  help                  显示本帮助',
    '',
    '配置文件：' + PATHS.config,
    '  内容为 { baseUrl, name, token }。token 等同密码，请不要发给任何人。',
    '  改服务器地址：直接编辑该文件的 baseUrl（默认 http://127.0.0.1:8080/）。',
    '',
    '草稿格式（front-matter，用 --- 包围；tags 支持中英文逗号分隔，pinned 可写 true/false 或 是/否）：',
    '  ---',
    '  title: 文章标题',
    '  slug: my-post',
    '  date: ' + today(),
    '  tags: 生活, 技术',
    '  pinned: false',
    '  summary: 一句话摘要',
    '  ---',
    '  （空行之后是 Markdown 正文）',
    '',
    '退出码：0 成功；非 0 表示失败（脚本里可据此判断）。'
  ].join('\n');
}

/* ---------- 入口 ---------- */

const COMMANDS = {
  login: cmdLogin,
  token: cmdToken,
  claim: cmdClaim,
  whoami: cmdWhoami,
  list: cmdList,
  new: cmdNew,
  publish: cmdPublish,
  edit: cmdEdit,
  rm: cmdRm,
  del: cmdRm,
  remove: cmdRm,
  site: cmdSite,
  panel: cmdPanel,
  help: async () => { out(helpText()); return 0; },
  '--help': async () => { out(helpText()); return 0; },
  '-h': async () => { out(helpText()); return 0; }
};

async function main(argv) {
  const args = argv.slice(2);
  // 允许 --home / --base 出现在任意位置（测试与多环境用），解析后从参数里剔除
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--home' && args[i + 1]) { process.env.FENGYE_HOME = args[i + 1]; i++; continue; }
    if (a.startsWith('--home=')) { process.env.FENGYE_HOME = a.slice(7); continue; }
    if (a === '--base' && args[i + 1]) { process.env.FENGYE_BASE_URL = args[i + 1]; i++; continue; }
    if (a.startsWith('--base=')) { process.env.FENGYE_BASE_URL = a.slice(7); continue; }
    rest.push(a);
  }
  PATHS = makePaths();

  const name = (rest[0] || '').toLowerCase();
  if (!name) { out(helpText()); return 0; }
  const fn = COMMANDS[name];
  if (!fn) {
    errOut('未知命令：' + rest[0]);
    errOut('');
    errOut(helpText());
    return 1;
  }
  try {
    const code = await fn(rest.slice(1));
    return typeof code === 'number' ? code : 0;
  } catch (e) {
    errOut('出错了：' + friendlyError(e));
    return 1;
  }
}

/* 被 require 时只导出内部函数，不执行 CLI —— 测试要直接测解析逻辑 */
module.exports = {
  parseFrontMatter: parseFrontMatter,
  buildFrontMatter: buildFrontMatter,
  buildMarkdown: buildMarkdown,
  parseTags: parseTags,
  parseBool: parseBool,
  slugify: slugify,
  titleFromFilename: titleFromFilename,
  normalizeBase: normalizeBase,
  joinUrl: joinUrl,
  validName: validName,
  apiRequest: apiRequest,
  apiJson: apiJson,
  friendlyError: friendlyError,
  ApiError: ApiError,
  createPanel: createPanel,
  panelHtml: panelHtml,
  readConfig: readConfig,
  saveConfig: saveConfig,
  makePaths: function (home) {
    if (home) process.env.FENGYE_HOME = home;
    PATHS = makePaths();
    return PATHS;
  },
  paths: function () { return PATHS; },
  main: main,
  today: today,
  /* 输出相关（测试要单独验证 GBK 转码与代码页判断，不能只靠管道输出） */
  gbkEncode: gbkEncode,
  consoleCodePage: consoleCodePage,
  writeOut: writeOut,
  /* 测试用：把「打开编辑器」换成自己的实现（返回 null 恢复默认的记事本） */
  overrideOpenInEditor: function (fn) {
    const prev = openInEditorImpl;
    openInEditorImpl = fn || defaultOpenInEditor;
    return prev;
  },
  defaultOpenInEditor: defaultOpenInEditor
};

if (require.main === module) {
  main(process.argv).then(code => {
    process.exitCode = code || 0;
    // 交互命令（rm 等）后 stdin 可能还开着，显式结束进程
    if (process.stdin.isTTY) { try { process.stdin.pause(); } catch (e) {} }
  }).catch(e => {
    errOut('未预期的错误：' + (e && e.stack ? e.stack : e));
    process.exitCode = 1;
  });
}
