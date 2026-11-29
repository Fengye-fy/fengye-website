/* 登录页：/login 登录和注册（用户名密码 / 邮箱验证码），/account 账号（邮箱、密码、两步验证、设备），/reset 用管理员给的链接设密码 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var q = new URLSearchParams(location.search);
  var ROOT = location.hostname;

  try { var t = sessionStorage.getItem('site_theme'); if (t) document.documentElement.setAttribute('data-theme', t); } catch (e) {}

  // 只允许跳回本站：相对路径，或者主域和它的子域的 https 地址
  function safeNext(raw) {
    raw = String(raw || '');
    if (/^\/(?![\/\\])/.test(raw)) return raw;
    try {
      var u = new URL(raw);
      if (u.origin === location.origin && /^https?:$/.test(u.protocol)) return u.href;
      if (u.protocol === 'https:' && (u.hostname === ROOT || u.hostname.slice(-ROOT.length - 1) === '.' + ROOT)) return u.href;
    } catch (e) {}
    return '/';
  }
  var next = safeNext(q.get('next'));

  function api(path, body) {
    return fetch(path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || ('出错了（' + r.status + '）')); e.status = r.status; e.need = j.need; e.wait = j.wait; throw e; }
        return j;
      });
    });
  }

  function show(ids, on) { ids.forEach(function (id) { $(id).hidden = !on; }); }
  function remember() { return $('remember').checked; }
  function msg(t) { $('msg').textContent = t || ''; }
  function note(t) { $('note').textContent = t || ''; $('note').hidden = !t; }
  function busy(b) { $('go').disabled = b; }
  function done(me) {
    if (me.needPassword || me.needTotp) location.replace('/account?next=' + encodeURIComponent(next));
    else location.replace(next);
  }

  /* ---------- 发邮箱验证码：按钮倒计时 ---------- */
  function cooldown(btn, s) {
    var label = btn.dataset.label || (btn.dataset.label = btn.textContent);
    btn.disabled = true;
    (function tick() {
      if (s <= 0) { btn.disabled = false; btn.textContent = label; return; }
      btn.textContent = s-- + ' 秒后重发';
      setTimeout(tick, 1000);
    })();
  }
  function sendCode(emailEl, btn, purpose, say, codeEl) {
    var email = emailEl.value.trim();
    if (!email) { say('先填邮箱'); return emailEl.focus(); }
    btn.disabled = true;
    api('/auth/email/send', { email: email, purpose: purpose }).then(function (r) {
      say(''); cooldown(btn, r.wait || 60);
      note('验证码发到 ' + email + ' 了，10 分钟内有效。没收到就翻翻垃圾箱');
      codeEl.focus();
    }, function (e) {
      if (e.wait) cooldown(btn, e.wait); else btn.disabled = false;
      say(e.message);
    });
  }

  /* ---------- 登录 / 注册 ---------- */
  // mode：name 用户名密码 / email 邮箱验证码；记住上次用的哪种
  var step = 'name', mode = 'name';
  try { if (localStorage.getItem('auth_mode') === 'email') mode = 'email'; } catch (e) {}

  function modeLink() {
    $('alt2').innerHTML = mode === 'email' ? '<a href="#" id="swapMode">用用户名密码登录</a>' : '<a href="#" id="swapMode">用邮箱验证码登录</a>';
    $('swapMode').onclick = function (e) { e.preventDefault(); msg(''); note(''); setMode(mode === 'email' ? 'name' : 'email'); };
  }

  function setMode(m) {
    mode = m;
    try { localStorage.setItem('auth_mode', m); } catch (e) {}
    if (m === 'name') return setStep('name');
    show(['fName', 'fPw', 'fPw2', 'fCode'], false);
    show(['fEmail', 'fMailCode', 'fRemember'], true);
    $('title').textContent = '登录';
    $('go').textContent = '登录';
    $('alt').textContent = '';
    modeLink();
    setTimeout(function () { ($('email').value ? $('mcode') : $('email')).focus(); }, 0);
  }

  function setStep(s) {
    step = s;
    show(['fEmail', 'fMailCode'], false);
    show(['fName'], true);
    show(['fPw'], s === 'password' || s === 'register');
    show(['fPw2'], s === 'register');
    show(['fCode'], s === 'totp');
    show(['fRemember'], s !== 'name');
    $('name').readOnly = s !== 'name' && s !== 'register';
    $('pw').autocomplete = s === 'register' ? 'new-password' : 'current-password';
    $('title').textContent = s === 'register' ? '注册' : '登录';
    $('go').textContent = s === 'register' ? '注册' : '继续';
    $('alt').innerHTML = s === 'register' ? '有账号了？<a href="#" id="swap">登录</a>' : '没有账号？<a href="#" id="swap">注册</a>';
    $('swap').onclick = function (e) { e.preventDefault(); msg(''); setStep(step === 'register' ? 'name' : 'register'); };
    if (s === 'register') $('alt2').textContent = ''; else modeLink();
    var f = { name: 'name', password: 'pw', register: 'name', totp: 'code' }[s];
    setTimeout(function () { $(f).focus(); }, 0);
  }

  function submitLogin() {
    if (mode === 'email') {
      var email = $('email').value.trim(), code = $('mcode').value.trim();
      if (!email) return msg('先填邮箱');
      if (!/^\d{6}$/.test(code)) return msg('填邮件里的 6 位验证码');
      return api('/auth/email/login', { email: email, code: code, remember: remember() }).then(done);
    }
    var name = $('name').value.trim();
    if (!name) return msg('先填用户名');
    if (step === 'register') {
      if ($('pw').value.length < 8) return msg('密码至少 8 位');
      if ($('pw').value !== $('pw2').value) return msg('两次密码不一样');
      return api('/auth/register', { name: name, password: $('pw').value, remember: remember() }).then(done);
    }
    var body = { name: name, remember: remember() };
    if (step !== 'name') body.password = $('pw').value;
    if (step === 'totp') body.totp = $('code').value.trim();
    return api('/auth/login', body).then(function (r) {
      if (r.need === 'password') { msg(''); setStep('password'); }
      else if (r.need === 'totp') { msg(''); setStep('totp'); }
      else if (r.need === 'email') { setMode('email'); note('这个账号用邮箱验证码登录：填绑定的邮箱，点「发验证码」'); }
      else done(r);
    }, function (e) {
      if (e.need === 'register') { setStep('register'); throw new Error('这个名字还没注册，设个密码就能注册'); }
      throw e;
    });
  }

  /* ---------- 用设置链接设密码 ---------- */
  function initReset() {
    var t = q.get('t') || '';
    $('title').textContent = '设置密码';
    show(['fPw', 'fPw2', 'fRemember'], true);
    $('pw').autocomplete = 'new-password';
    $('name').readOnly = true;
    api('/auth/reset/info?t=' + encodeURIComponent(t)).then(function (r) {
      $('name').value = r.name;
      if (r.admin) note('管理员账号：完整权限要靠邮箱验证码登录（服务器上 website user email 绑邮箱）或两步验证');
    }, function (e) { msg(e.message); busy(true); });
    return function () {
      if ($('pw').value.length < 8) return msg('密码至少 8 位');
      if ($('pw').value !== $('pw2').value) return msg('两次密码不一样');
      return api('/auth/reset', { t: t, password: $('pw').value, remember: remember() }).then(done);
    };
  }

  /* ---------- 账号页 ---------- */
  var totpSecret = false;
  function initAccount() {
    $('title').textContent = '账号';
    show(['fName'], false);
    $('alt').textContent = '';
    var submit = function () {};
    api('/auth/me').then(function (me) {
      if (!me.name) return location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search));
      $('title').textContent = me.name;
      $('acct').hidden = false;
      initMail(me);
      loadSessions();
      if (me.needPassword) {
        note('这个账号还没有密码，设一个吧' + (me.needTotp ? '' : '（可以先跳过，或者在下面绑邮箱改用邮箱验证码登录）'));
        show(['fPw', 'fPw2'], true); $('pw').autocomplete = 'new-password'; $('go').textContent = '设置密码';
        if (!me.needTotp) skipLink();
        submit = setPassword;
      } else if (me.needTotp) {
        note('管理员要有邮箱验证码或两步验证才有完整权限。邮箱：服务器上执行 website user email ' + me.key + ' <邮箱>；' +
          '两步验证：用手机验证器（微信小程序「腾讯身份验证器」、Google Authenticator 等）扫码，再填 6 位验证码');
        $('go').textContent = '绑两步验证';
        submit = beginTotp;
      } else {
        show(['fPw', 'fPw2'], true); $('pw').autocomplete = 'new-password';
        show(['fOld'], me.hasPassword);
        $('go').textContent = me.hasPassword ? '改密码' : '设密码（可选）';
        if (q.get('next')) skipLink('继续');
        submit = setPassword;
      }
    });
    function skipLink(label) {
      var a = document.createElement('a'); a.href = next; a.textContent = label || '先跳过';
      $('alt').textContent = ''; $('alt').appendChild(a);
    }
    function setPassword() {
      if ($('pw').value.length < 8) return msg('密码至少 8 位');
      if ($('pw').value !== $('pw2').value) return msg('两次密码不一样');
      return api('/auth/password', { old: $('old').value, password: $('pw').value }).then(function (me) {
        if (me.needTotp) return location.reload();
        if (q.get('next')) return location.replace(next);
        $('old').value = $('pw').value = $('pw2').value = ''; msg(''); note('密码设好了');
        show(['fOld'], true); $('go').textContent = '改密码';
      });
    }
    function beginTotp() {
      if (totpSecret) {
        return api('/auth/totp/confirm', { code: $('code').value.trim(), remember: remember() }).then(function () { location.replace(next); });
      }
      return api('/auth/totp/begin', {}).then(function (r) {
        totpSecret = true;
        $('qrImg').src = r.svg ? 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(r.svg))) : '';
        $('qrImg').hidden = !r.svg;
        $('qrKey').textContent = r.secret.replace(/(.{4})/g, '$1 ').trim();
        show(['qr', 'fCode', 'fRemember'], true); $('go').textContent = '确认';
        $('code').focus();
      });
    }
    return function () { return submit(); };
  }

  // 绑邮箱 / 换邮箱。管理员第一次绑要在服务器上用命令行，网页上只有完整登录后才能换
  function initMail(me) {
    var bmsg = function (t) { $('bMsg').textContent = t || ''; };
    var admin = (me.roles || []).indexOf('admin') >= 0;
    $('mailNow').textContent = me.email ? '已绑 ' + me.email + '，登录页选「用邮箱验证码登录」就行' : '还没绑。绑上以后能用邮箱验证码登录，不用记密码';
    if (admin && me.scope !== 'full') {
      if (!me.email) $('mailNow').textContent += '（管理员第一次绑：服务器上执行 website user email ' + me.key + ' <邮箱>）';
      return;
    }
    $('mailForm').hidden = false;
    $('bGo').textContent = me.email ? '换成这个邮箱' : '绑定';
    $('bSend').onclick = function () { sendCode($('bEmail'), $('bSend'), 'bind', bmsg, $('bCode')); };
    $('mailForm').addEventListener('submit', function (e) {
      e.preventDefault(); bmsg('');
      var code = $('bCode').value.trim();
      if (!/^\d{6}$/.test(code)) return bmsg('填邮件里的 6 位验证码');
      $('bGo').disabled = true;
      api('/auth/email/bind', { email: $('bEmail').value.trim(), code: code }).then(function (r) {
        $('mailNow').textContent = '已绑 ' + r.email + '，登录页选「用邮箱验证码登录」就行';
        $('bEmail').value = $('bCode').value = ''; $('bGo').textContent = '换成这个邮箱'; note('');
        if (q.get('next') && !r.needPassword && !r.needTotp) location.replace(next);
      }, function (err) { bmsg(err.message); }).then(function () { $('bGo').disabled = false; });
    });
  }

  function loadSessions() {
    api('/auth/sessions').then(function (r) {
      var ul = $('sessions'); ul.innerHTML = '';
      r.sessions.forEach(function (s) {
        var li = document.createElement('li');
        var d = document.createElement('div');
        d.textContent = s.kind === 'api' ? ('令牌 ' + (s.label || '')) : ((s.ua || '').replace(/^Mozilla\/5\.0 \(([^)]*)\).*$/, '$1') || '浏览器');
        var sm = document.createElement('small');
        sm.textContent = (s.current ? '当前 · ' : '') + new Date(s.seen).toLocaleString() + (s.ip ? ' · ' + s.ip : '');
        d.appendChild(sm); li.appendChild(d);
        if (!s.current) {
          var b = document.createElement('button'); b.className = 'ghost'; b.type = 'button'; b.textContent = '退出';
          b.onclick = function () { api('/auth/sessions/revoke', { id: s.id }).then(loadSessions); };
          li.appendChild(b);
        }
        ul.appendChild(li);
      });
      var dl = $('devices'); dl.innerHTML = '';
      $('hDevices').hidden = !r.devices.length;
      r.devices.forEach(function (d) {
        var li = document.createElement('li');
        var div = document.createElement('div');
        div.textContent = (d.ua || '').replace(/^Mozilla\/5\.0 \(([^)]*)\).*$/, '$1') || '浏览器';
        var sm = document.createElement('small');
        sm.textContent = (d.current ? '这台 · ' : '') + '记到 ' + new Date(d.expires).toLocaleDateString() + (d.ip ? ' · ' + d.ip : '');
        div.appendChild(sm); li.appendChild(div);
        var b = document.createElement('button'); b.className = 'ghost'; b.type = 'button'; b.textContent = '忘掉';
        b.onclick = function () { api('/auth/sessions/revoke', { device: d.id }).then(loadSessions); };
        li.appendChild(b);
        dl.appendChild(li);
      });
    });
  }
  $('btnOthers').onclick = function () { api('/auth/sessions/revoke', { id: 'others' }).then(loadSessions); };
  $('btnLogout').onclick = function () { api('/auth/logout', {}).then(function () { location.replace('/'); }); };

  /* ---------- 启动 ---------- */
  var submit;
  if (location.pathname === '/reset') submit = initReset();
  else if (location.pathname === '/account') submit = initAccount();
  else {
    if (q.get('name')) { $('name').value = q.get('name'); mode = 'name'; }
    if (q.get('register')) setStep('register');
    else setMode(mode);
    $('send').onclick = function () { sendCode($('email'), $('send'), 'login', msg, $('mcode')); };
    submit = submitLogin;
    api('/auth/me').then(function (me) { if (me.name && !q.get('switch')) note('已经以 ' + me.name + ' 登录。继续登录会换成别的账号'); });
  }
  $('form').addEventListener('submit', function (e) {
    e.preventDefault(); msg(''); busy(true);
    Promise.resolve().then(submit).catch(function (err) { msg(err.message); }).then(function () { busy(false); });
  });
})();
