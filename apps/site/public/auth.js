/* fengye 站点账号模块：站内页面与游戏页共用。
 * 登录统一在 /login 完成（Cookie 全站通用），这里只读登录态、带 Cookie 调接口；
 * 旧版留在 localStorage 里的令牌，第一次打开时自动换成 Cookie。 */
(function (global) {
  'use strict';

  var OLD_KEY = 'site_token';
  var listeners = [];
  var ORIGIN = '';

  function emit() { listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

  function api(path, opt) {
    opt = opt || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, opt.headers || {});
    /* opt.raw 走二进制直通（图片上传）；其余一律 JSON */
    var isRaw = opt.raw !== undefined;
    var body;
    if (isRaw) {
      body = opt.raw;
      if (opt.type) headers['Content-Type'] = opt.type;
    } else {
      body = opt.body ? JSON.stringify(opt.body) : undefined;
    }
    return fetch(path, {
      method: opt.method || ((opt.body || isRaw) ? 'POST' : 'GET'),
      headers: headers,
      body: body,
      credentials: 'same-origin'
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var e = new Error((j && j.error) || ('HTTP ' + r.status));
          e.status = r.status;
          throw e;
        }
        return j;
      });
    });
  }

  function oldToken() { try { return localStorage.getItem(OLD_KEY) || ''; } catch (e) { return ''; } }
  function dropOld() { try { localStorage.removeItem(OLD_KEY); } catch (e) {} }

  function upgrade() {
    var t = oldToken();
    if (!t) return Promise.resolve();
    return fetch('/auth/upgrade', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: '{}'
    }).catch(function () {}).then(dropOld);
  }

  function me() {
    return upgrade().then(function () { return api('/api/me'); }).catch(function () {
      return { name: null, admin: false, perms: [] };
    });
  }

  /* 去统一登录页，登完回到当前页面；页面要跳走了，返回一个不会结束的 Promise */
  function login(opt) {
    opt = opt || {};
    location.href = ORIGIN + '/login?next=' + encodeURIComponent(location.href) +
      (opt.register ? '&register=1' : '') + (opt.name ? '&name=' + encodeURIComponent(opt.name) : '');
    return new Promise(function () {});
  }

  function logout() {
    return api('/auth/logout', { body: {} }).catch(function () {}).then(function () {
      dropOld();
      emit();
    });
  }

  global.Auth = {
    api: api,
    me: me,
    login: login,
    register: function () { return login({ register: true }); },
    signin: function (name) { return login({ name: name }); },
    logout: logout,
    accountUrl: ORIGIN + '/account',
    onChange: function (fn) { listeners.push(fn); }
  };
})(window);
