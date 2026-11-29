// QQ 页：只看文字和图片，图片滚到才拉缩略图，仅文字模式一张不拉；后端在 qq-agent 的 /api/qq/*
'use strict';

const $ = (s) => document.querySelector(s);
const LOGIN = '/login';
const st = {
  chats: [],
  key: null,            // 当前打开的聊天
  msgs: [],             // 当前聊天已加载的消息（时间正序）
  more: true,
  loading: false,
  textOnly: (() => { try { return localStorage.getItem('qq_text_only') === '1'; } catch (e) { return false; } })()
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
function hm(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function dayOf(ts) { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function listTime(ts) {
  if (!ts) return '';
  return dayOf(ts) === dayOf(Date.now()) ? hm(ts) : `${new Date(ts).getMonth() + 1}/${new Date(ts).getDate()}`;
}
const slug = (key) => key.replace(':', '_');

async function api(path, opt = {}) {
  const res = await fetch(path, { redirect: 'manual', headers: { 'content-type': 'application/json' }, ...opt });
  // 登录过期会被 302 去登录页，跨域读不到，直接整页跳
  if (res.type === 'opaqueredirect' || res.status === 401) { location.href = `${LOGIN}?next=${encodeURIComponent(location.href)}`; throw new Error('登录过期'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function loadChats() {
  const data = await api('/api/qq/chats');
  st.chats = data.chats;
  $('#me').textContent = data.self?.name || 'QQ';
  $('#online').classList.toggle('on', !!data.online);
  $('#online').title = data.online ? 'QQ 在线' : 'QQ 没连上（服务器上看 website status）';
  renderChats();
}

function renderChats() {
  const q = $('#search').value.trim().toLowerCase();
  const list = q ? st.chats.filter((c) => c.name.toLowerCase().includes(q) || c.key.includes(q)) : st.chats;
  $('#chats').innerHTML = list.map((c) => `
    <li data-key="${esc(c.key)}" class="${c.key === st.key ? 'on' : ''}">
      <span class="n">${esc(c.name)}</span><span class="t">${listTime(c.lastTs)}</span>
      <span class="p">${esc(c.preview || (c.key.startsWith('group:') ? '群聊' : '好友'))}</span>${c.unread ? `<span class="u">${c.unread > 99 ? '99+' : c.unread}</span>` : '<span></span>'}
    </li>`).join('') || '<li class="mut">' + (q ? '没有匹配的会话' : '还没有聊天记录') + '</li>';
  const total = st.chats.reduce((n, c) => n + c.unread, 0);
  document.title = total ? `(${total}) QQ` : 'QQ';
}

$('#chats').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-key]');
  if (li) location.hash = slug(li.dataset.key);
});
$('#search').addEventListener('input', renderChats);

function partHtml(p) {
  if (p.t === 'text') return esc(p.v);
  if (p.t === 'at') return `<span class="at">@${esc(p.v)}</span>`;
  if (p.t === 'ph') return `<span class="ph">${esc(p.v)}</span>`;
  if (p.t === 'img') {
    // 表情包和仅文字模式先给个标签，点了才加载
    if (st.textOnly || p.s) return `<span class="chip" data-img="${p.id}" data-s="${p.s}">${p.s ? '表情' : '图片'}</span>`;
    return imgTag(p.id, p.s);
  }
  return '';
}
const imgTag = (id, s) => `<img class="img${s ? ' s' : ''}" loading="lazy" decoding="async" src="/api/qq/media/${id}" data-id="${id}" alt="[图片]">`;

// 拼的是纯文本，用的地方自己转义
const plainOf = (parts) => parts.map((p) => (p.t === 'img' ? (p.s ? '[表情]' : '[图片]') : p.t === 'at' ? `@${p.v}` : p.v)).join('');

function quoteOf(mid) {
  const m = st.msgs.find((x) => x.mid === mid);
  if (!m) return '<span class="q">回复了一条消息</span>';
  return `<span class="q">${esc(m.name)}：${esc(plainOf(m.parts).slice(0, 50))}</span>`;
}

function msgsHtml(list, prev) {
  let html = '';
  for (const m of list) {
    if (!prev || dayOf(prev.ts) !== dayOf(m.ts)) html += `<div class="day">${dayOf(m.ts) === dayOf(Date.now()) ? '今天' : dayOf(m.ts)}</div>`;
    // 同一个人三分钟内连着说只写一次名字
    const head = !prev || prev.from !== m.from || prev.self !== m.self || m.ts - prev.ts > 180000 || dayOf(prev.ts) !== dayOf(m.ts);
    html += `<div class="m${m.self ? ' self' : ''}${head ? ' head' : ''}" data-id="${m.id}">`
      + (head ? `<span class="who">${m.self ? '' : `${esc(m.name)} `}${hm(m.ts)}</span>` : '')
      + `<div class="b">${m.reply ? quoteOf(m.reply) : ''}${m.parts.map(partHtml).join('')}</div></div>`;
    prev = m;
  }
  return html;
}

const flow = $('#flow');
const atBottom = () => flow.scrollHeight - flow.scrollTop - flow.clientHeight < 60;

async function openChat(key) {
  st.key = key;
  st.msgs = [];
  st.more = true;
  document.body.classList.add('in-chat');
  const c = st.chats.find((x) => x.key === key);
  $('#title').textContent = c?.name || key;
  $('#sub').textContent = key.startsWith('group:') ? `群 ${key.slice(6)}` : `QQ ${key.slice(8)}`;
  $('#msgs').innerHTML = '';
  $('#top').textContent = '加载中…';
  renderChats();
  try {
    const data = await api(`/api/qq/chats/${slug(key)}/messages`);
    if (st.key !== key) return;
    st.msgs = data.messages;
    st.more = data.more;
    $('#msgs').innerHTML = msgsHtml(st.msgs, null);
    $('#top').textContent = st.more ? '' : (st.msgs.length ? '没有更早的了' : '还没有消息');
    flow.scrollTop = flow.scrollHeight;
    if (c) { c.unread = 0; renderChats(); }
    // 一页占不满屏幕就滚不动，直接再拉一页
    if (st.more && flow.scrollHeight <= flow.clientHeight + 40) loadOlder();
  } catch (e) {
    $('#top').textContent = `加载失败：${e.message}`;
  }
}

/** 往上翻：滚到顶就拉更早的一页，拉完保持原来看的位置不动。 */
async function loadOlder() {
  if (!st.key || !st.more || st.loading || !st.msgs.length) return;
  st.loading = true;
  const key = st.key;
  $('#top').textContent = '加载更早的…';
  try {
    const data = await api(`/api/qq/chats/${slug(key)}/messages?before=${st.msgs[0].id}`);
    if (st.key !== key) return;
    st.more = data.more;
    if (data.messages.length) {
      // 整段重画，引用要在全部消息里找原文；图片有缓存不会重下
      const h = flow.scrollHeight;
      st.msgs = data.messages.concat(st.msgs);
      $('#msgs').innerHTML = msgsHtml(st.msgs, null);
      flow.scrollTop += flow.scrollHeight - h;
    }
    $('#top').textContent = st.more ? '' : '没有更早的了';
  } catch (e) {
    $('#top').textContent = `加载失败：${e.message}`;
  } finally {
    st.loading = false;
  }
}
new IntersectionObserver((es) => { if (es[0].isIntersecting) loadOlder(); }, { root: flow }).observe($('#top'));

flow.addEventListener('scroll', () => { if (atBottom()) $('#jump').hidden = true; });
$('#jump').addEventListener('click', () => { flow.scrollTop = flow.scrollHeight; $('#jump').hidden = true; });

// 点标签加载图，点缩略图看原图
$('#msgs').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (chip) { chip.outerHTML = imgTag(chip.dataset.img, chip.dataset.s === '1'); return; }
  const img = e.target.closest('img.img');
  if (img && !img.classList.contains('bad')) {
    $('#viewer img').src = `/api/qq/media/${img.dataset.id}?full=1`;
    $('#viewer').hidden = false;
  }
});
// 图没存下来就换成文字
$('#msgs').addEventListener('error', (e) => {
  if (e.target.matches?.('img.img')) e.target.outerHTML = '<span class="ph">[图片已过期]</span>';
}, true);
$('#viewer').addEventListener('click', () => { $('#viewer').hidden = true; $('#viewer img').removeAttribute('src'); });

$('#textOnly').checked = st.textOnly;
$('#textOnly').addEventListener('change', (e) => {
  st.textOnly = e.target.checked;
  try { localStorage.setItem('qq_text_only', st.textOnly ? '1' : '0'); } catch (err) { /* 记不住也能用 */ }
  if (st.key) { const keep = flow.scrollTop; $('#msgs').innerHTML = msgsHtml(st.msgs, null); flow.scrollTop = keep; }
});

// #group_123 直接打开那个聊天，控制台能链过来
function route() {
  const m = /^#(group|private)_(\d+)$/.exec(location.hash);
  if (m) {
    const key = `${m[1]}:${m[2]}`;
    if (key !== st.key) openChat(key);
  } else {
    st.key = null;
    document.body.classList.remove('in-chat');
    $('#title').textContent = '选一个聊天';
    $('#sub').textContent = '';
    $('#msgs').innerHTML = '';
    $('#top').textContent = '';
    renderChats();
  }
}
window.addEventListener('hashchange', route);
$('#back').addEventListener('click', () => { location.hash = ''; });

let readTimer = null;
function connect() {
  const es = new EventSource('/api/qq/stream');
  es.addEventListener('msg', (ev) => {
    const { chat, message } = JSON.parse(ev.data);
    const i = st.chats.findIndex((c) => c.key === chat.key);
    if (i >= 0) st.chats.splice(i, 1);
    st.chats.unshift(chat);
    if (chat.key === st.key) {
      chat.unread = 0;
      const stick = atBottom();
      const prev = st.msgs[st.msgs.length - 1];
      st.msgs.push(message);
      $('#msgs').insertAdjacentHTML('beforeend', msgsHtml([message], prev));
      if (stick) flow.scrollTop = flow.scrollHeight; else $('#jump').hidden = false;
      // 正看着的聊天来消息就算读了，攒一下再报
      clearTimeout(readTimer);
      readTimer = setTimeout(() => api(`/api/qq/chats/${slug(chat.key)}/read`, { method: 'POST', body: '{}' }).catch(() => {}), 1500);
    }
    renderChats();
  });
  es.onerror = () => {
    if (es.readyState !== 2) return;
    // 彻底断了多半是登录过期，探一下再重连
    api('/api/qq/chats').then(() => setTimeout(connect, 3000)).catch(() => {});
  };
}

// 手机切回前台补一次列表，SSE 可能断过
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadChats().catch(() => {}); });

loadChats().then(route).catch((e) => { $('#chats').innerHTML = `<li class="mut">加载失败：${esc(e.message)}</li>`; });
connect();
