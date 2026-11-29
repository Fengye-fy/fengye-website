'use strict';
/* ---------- 基础 ---------- */
const $=s=>document.querySelector(s);
const $$=s=>Array.from(document.querySelectorAll(s));
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let toastT=null;
function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('on');
  clearTimeout(toastT);toastT=setTimeout(()=>t.classList.remove('on'),2600);}
/* 账号与请求统一走 auth.js，站内各页面共用同一份实现 */
const api=Auth.api;
function fmtDate(s){
  if(!s)return '';
  // 只有日期的字符串原样显示：new Date('2026-10-23') 按 UTC 零点算，西半球的人会看成前一天
  if(/^\d{4}-\d{2}-\d{2}$/.test(String(s)))return String(s);
  const d=new Date(s);
  if(isNaN(d))return s;
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}

/* ---------- 状态 ---------- */
let SITE=null, POSTS=[], route='home', DRAFTS=[];
let ME={name:null,admin:false,perms:[]};
const postCache={};   // slug -> post（避免重渲染时重复请求，从而虚增阅读数）
function clearPostCache(){ for(const k in postCache) delete postCache[k]; }

/* ---------- 主题 ---------- */
/* 每次打开都是「夜」；点按钮切到「晨」只在这次浏览里有效（sessionStorage），关掉再开又是夜。
   以前存在 localStorage 里的选择清掉一次，免得背单词、游戏这些同域页面还读到旧的浅色 */
function applyTheme(t,save){
  document.documentElement.setAttribute('data-theme',t);
  $('#btnTheme').innerHTML = t==='dark'?ICO_SUN:ICO_MOON;
  if(save){try{sessionStorage.setItem('site_theme',t);}catch(e){}}
}
$('#btnTheme').addEventListener('click',e=>{
  const next=document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark';
  FX.theme(()=>applyTheme(next,true),e);
});
$('#icoSearch').innerHTML=ICO_SEARCH;
$('#icoSearch2').innerHTML=ICO_SEARCH;
try{localStorage.removeItem('site_theme');}catch(e){}
const savedTheme=(()=>{try{return sessionStorage.getItem('site_theme');}catch(e){return null;}})();
applyTheme(savedTheme==='light'?'light':'dark');

/* ---------- 登录态 ---------- */
function renderAuth(){
  const box=$('#whoBox'), lb=$('#btnLogin'), lo=$('#btnLogout');
  if(ME.name){
    box.classList.remove('hide');lb.classList.add('hide');lo.classList.remove('hide');
    box.innerHTML='<b>'+esc(ME.name)+'</b>'+(ME.admin?' · 管理':'');
  }else{
    box.classList.add('hide');lb.classList.remove('hide');lo.classList.add('hide');
  }
  renderNav();
}
async function loadMe(){
  ME=await Auth.me();
  renderAuth();
}
$('#btnLogout').addEventListener('click',async()=>{
  await Auth.logout();
  ME={name:null,admin:false,perms:[]};
  renderAuth();toast('已退出登录');go(location.hash||'#/');
});

/* ---------- 弹窗 ---------- */
function closeModal(){ $('#modalRoot').innerHTML=''; }
function showModal(html){
  $('#modalRoot').innerHTML='<div class="ov"><div class="modal'+(html.wide?' wide':'')+'" role="dialog" aria-modal="true">'+html.body+'</div></div>';
  const ov=$('#modalRoot .ov');
  ov.addEventListener('click',e=>{if(e.target===ov)closeModal();});
  /* 弹窗里可能有多个 [data-close]（右上角 ✕ 和底部的「取消」），要全部绑上 */
  $$('#modalRoot [data-close]').forEach(b=>b.addEventListener('click',closeModal));
  const first=$('#modalRoot input, #modalRoot select, #modalRoot textarea');
  if(first&&first.focus)setTimeout(()=>first.focus(),0);
}
/* Esc 关弹窗：等于点一下 ✕，编辑器挂在 ✕ 上的「关前补存草稿」也会跑 */
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  const x=document.querySelector('#modalRoot [data-close]');
  if(x&&$('#modalRoot').innerHTML)x.click();
});
/* 登录和注册都在统一登录页，登完会回到这里 */
$('#btnLogin').addEventListener('click',()=>Auth.login());

/* ---------- 导航与路由 ---------- */
/* 导航以后台存的 site.json 为准（顺序、名字、显隐都在后台改）；没配或者还没加载完时用默认的 */
const NAV_HASH={home:'#/',posts:'#/posts',works:'#/works',game:'#/game',about:'#/about',feedback:'#/feedback'};
const NAV_DEFAULT=[{key:'home',label:'首页'},{key:'posts',label:'文章'},{key:'works',label:'作品'},
                   {key:'game',label:'游戏'},{key:'about',label:'关于'},{key:'feedback',label:'留言板'}];
function navItems(){
  const src=(SITE&&Array.isArray(SITE.nav)&&SITE.nav.length)?SITE.nav:NAV_DEFAULT;
  const list=src.filter(i=>NAV_HASH[i.key]).map(i=>({key:i.key,label:(i.key==='feedback'&&/^反馈/.test(i.label||''))?'留言板':(i.label||i.key),hash:NAV_HASH[i.key]}));
  // 反馈入口总得在：后台配的导航里没有就补在最后
  if(!list.some(i=>i.key==='feedback'))list.push({key:'feedback',label:'留言板',hash:NAV_HASH.feedback});
  return list;
}
function renderNav(){
  const items=navItems();
  if(ME.admin)items.push({key:'admin',label:'后台',hash:'#/admin'});
  $('#nav').innerHTML=items.map(i=>
    '<a href="'+i.hash+'" class="'+(route===i.key?'on':'')+'"'+(route===i.key?' aria-current="page"':'')+'>'+esc(i.label)+'</a>').join('')+
    '<span class="nav-ind" aria-hidden="true"></span>';
  FX.nav();
}
function go(hash){ location.hash=hash; }
function parseHash(){
  const raw=(location.hash||'#/').replace(/^#\/?/,'');
  const qi=raw.indexOf('?');
  const query=new URLSearchParams(qi<0?'':raw.slice(qi+1));
  let parts;
  try { parts=(qi<0?raw:raw.slice(0,qi)).split('/').filter(Boolean).map(decodeURIComponent); }
  catch { return {name:'404',query}; }
  const r=(()=>{
    if(!parts.length)return{name:'home'};
    if(parts[0]==='posts')return parts[1]?{name:'post',slug:parts[1]}:{name:'posts'};
    if(parts[0]==='tags'&&parts[1])return{name:'posts',tag:parts[1]};
    if(parts[0]==='works')return parts[1]?{name:'show',key:parts[1]}:{name:'works'};
    if(parts[0]==='game')return{name:'game'};
    if(parts[0]==='about')return{name:'about'};
    if(parts[0]==='feedback'||parts[0]==='guestbook')return{name:'feedback'};
    if(parts[0]==='admin')return{name:'admin'};
    return{name:'404'};
  })();
  r.query=query;
  return r;
}
/* 切页回到顶部；用浏览器的后退/前进回来时，回到当时看到的位置 */
const scrollMem={};
let lastHash=location.hash, viaLink=false;
document.addEventListener('click',e=>{
  const a=e.target&&e.target.closest&&e.target.closest('a[href^="#"]');
  if(a)viaLink=true;
},true);
window.addEventListener('hashchange',()=>{ scrollMem[lastHash]=window.scrollY||0; render(); });
function settleScroll(){
  const y=viaLink?0:(scrollMem[location.hash]||0);
  viaLink=false; lastHash=location.hash;
  window.scrollTo({top:y,behavior:'instant'});
}
/* 回到顶部按钮：往下翻一屏多才出现 */
window.addEventListener('scroll',()=>{ $('#toTop').classList.toggle('show',(window.scrollY||0)>900); },{passive:true});
$('#toTop').addEventListener('click',()=>window.scrollTo({top:0,behavior:'smooth'}));

/* ---------- 视图 ---------- */
/* 后台填的链接只认这几种开头，javascript: 之类的一律变成 # */
const safeHref=u=>/^(https?:|\/|#|mailto:)/i.test(String(u||'').trim())?String(u).trim():'#';
const mailtoHref=(addr,subject)=>'mailto:'+addr+(subject?'?subject='+encodeURIComponent(subject):'');
/* 区块标题：斜体英文小引 + 中文标题 + 右侧「更多」 */
function secH(en,title,more){
  return '<div class="sec-h"><h2><span class="sec-no">'+en+'</span>'+title+'</h2>'+(more||'')+'</div>';
}
/* 站名逐字升起：每个字包一层，aria-label 给读屏软件完整的名字 */
function wordmarkHtml(name){
  return '<h1 class="wordmark" aria-label="'+esc(name)+'"><span class="wl" aria-hidden="true">'+
    Array.from(name).map((c,i)=>'<span class="ch" style="--i:'+i+'">'+(c===' '?'&nbsp;':esc(c))+'</span>').join('')+
    '</span></h1>';
}
/* 首屏右侧的一联英文诗：VERSES 在 js/verses.js（公版英文诗，近两百联）。
   每次打开随机一联，静止不动；点「another verse」才换，避免老在眼前晃 */
let verseAt=-1;
function pickVerse(){
  if(typeof VERSES==='undefined'||!VERSES.length)return null;
  let i=Math.floor(Math.random()*VERSES.length);
  if(VERSES.length>1&&i===verseAt)i=(i+1)%VERSES.length;
  verseAt=i;return VERSES[i];
}
function verseInner(v){
  return '<blockquote><p>'+esc(v[0])+'</p><p>'+esc(v[1])+'</p></blockquote>'+
    '<figcaption>— '+esc(v[2])+'<i>'+esc(v[3])+'</i></figcaption>';
}
function verseHtml(){
  const v=pickVerse();
  if(!v)return '';
  return '<figure class="verse fade" style="--d:.7s"><span class="vq" aria-hidden="true">“</span>'+
    '<div id="verseBody">'+verseInner(v)+'</div>'+
    '<button class="verse-next" id="verseNext" type="button">another verse <span aria-hidden="true">↻</span></button></figure>';
}
function bindVerse(){
  const b=$('#verseNext'), box=$('#verseBody');
  if(!b||!box)return;
  b.addEventListener('click',()=>{
    box.classList.add('swap');
    setTimeout(()=>{const v=pickVerse();if(v)box.innerHTML=verseInner(v);box.classList.remove('swap');},380);
  });
}
function heroHtml(){
  const tg=(SITE.tagline||'').trim();
  return '<section class="hero"><canvas id="sky" aria-hidden="true"></canvas><div class="wrap hero-in"><div>'+
    '<span class="kicker fade" style="--d:.05s">Stars &amp; Verses</span>'+
    wordmarkHtml(SITE.name||'fengye')+
    (tg?'<div class="tg fade" style="--d:.5s">'+esc(tg)+'</div>':'')+
    (SITE.intro?'<p class="intro fade" style="--d:.6s">'+esc(SITE.intro)+'</p>':'')+
    '<div class="hero-cta fade" style="--d:.72s"><a class="btn" href="#/posts">读文章</a><a class="btn ghost" href="#/works">看作品</a></div>'+
    (SITE.social&&SITE.social.length?'<div class="socials fade" style="--d:.85s">'+SITE.social.map(s=>
      '<a href="'+esc(safeHref(s.url))+'" target="_blank" rel="noopener">'+
      (ICO[s.icon]?ICO[s.icon]:'')+(ICO[s.icon]?'':esc(s.icon||''))+esc(s.label)+'</a>').join('')+'</div>':'')+
    '</div>'+verseHtml()+
    '</div><div class="cue" aria-hidden="true">scroll<i></i></div></section>';
}
/* 作品图标：填线条图标名则渲染成 SVG，填其它字符原样显示 */
function workIco(x){
  const k=String(x.icon||'').trim();
  if(ICO[k])return '<div class="w-ico">'+ICO[k]+'</div>';
  return '<div class="w-ico emo">'+esc(k||'·')+'</div>';
}
/* 按 IP 访问时，把本站域名下的外链换成本机 IP；端口原样保留（要写在链接里） */
function workUrl(x){
  const u=String(x.url||'#');
  try{
    const m=/^(https?):\/\/([^\/:?#]+)(:\d+)?([\/?#].*)?$/i.exec(u);
    if(!m)return u;
    const host=m[2].toLowerCase(), port=m[3]||'', rest=m[4]||'/';
    const me=String(location.hostname||(/^https?:\/\/([^\/:?#]+)/i.exec(location.href||'')||[])[1]||'').toLowerCase();
    const root=String(SITE.domain||'fengyefy.cn').toLowerCase();
    const isMine=h=>h===root||h.slice(-(root.length+1))==='.'+root;
    // 只在「当前是 IP 访问」且「链接指向本站域名」时才改写
    if(host!==me&&isMine(host)&&!isMine(me)&&/^\d{1,3}(\.\d{1,3}){3}$/.test(me)){
      return m[1]+'://'+me+port+rest;
    }
  }catch(e){}
  return u;
}
/* 作品是哪一类：决定它在星环上是什么颜色。后台填的数据不用改，按链接/图标/标题认 */
function workKind(x){
  const s=[x.url,x.icon,x.title].join(' ').toLowerCase();
  if(/cet4|单词|book|📚/.test(s))return 'vocab';
  if(/qq|robot|机器人|bot|🤖/.test(s))return 'bot';
  if(/coco/.test(s))return 'coco';
  if(/workbench|linux/.test(s))return 'bench';
  // 桌游要排在「游戏」前面认：它的链接 /board-games/ 里也带 game
  if(/board-games|桌游|tabletop/.test(s))return 'board';
  if(/game|游戏|plane|duel/.test(s))return 'game';
  return '';
}
const KIND_TAG={vocab:'Words',bot:'Companion',game:'Play',board:'Tabletop',coco:'Agent',bench:'Terminal'};
const ROMAN=['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
/* 作品：引力透镜弯出的一道静止星环。每个作品是挂在环前半圈上的一颗「珠子」（发光节点 + 线稿字形 + 名字），
   按 I、II、III… 从左到右排好。环中央是「观测窗」：指到、聚焦或点一下某件作品，亮弧滑到它旁边、
   环换成它的颜色，窗里显示它的编号和一句话介绍。位置和透镜由 fx.js 的 ring() 算。
   窄屏（<980px）和没有脚本时，同一份标记显示成一条竖线串起的星表，介绍直接写在名字下面。 */
function workHref(x,kind){
  return SHOWCASE_OF[kind]?'#/works/'+SHOWCASE_OF[kind]:safeHref(workUrl(x));
}
function worksHtml(){
  const w=SITE.works||[];
  if(!w.length)return '<p class="hint">还没有公开作品。</p>';
  const beads=w.map((x,i)=>{
    const kind=workKind(x), url=workHref(x,kind), ext=/^https?:/i.test(url);
    return '<a class="ri'+(kind?' k-'+kind:'')+'" data-i="'+i+'" href="'+esc(url)+'"'+(ext?' target="_blank" rel="noopener"':'')+'>'+
      '<span class="ri-node" aria-hidden="true"></span>'+
      '<span class="ri-glyph" aria-hidden="true">'+(GLYPH[kind]||GLYPH.star)+'</span>'+
      '<span class="ri-head"><span class="ri-no">'+(ROMAN[i]||i+1)+'</span>'+
        '<span class="ri-t">'+esc(x.title)+'</span>'+
        '<span class="ri-c">'+(KIND_TAG[kind]||'Work')+(x.tag?' · '+esc(x.tag):'')+(ext?' ↗':'')+'</span></span>'+
      (x.desc?'<span class="ri-d">'+esc(x.desc)+'</span>':'')+'</a>';
  }).join('');
  return '<div class="ring" id="ring"><svg class="ring-art" id="ringArt" aria-hidden="true"></svg>'+
    '<div class="ring-lens" id="ringLens" aria-hidden="true"></div>'+
    '<div class="ring-track" id="ringTrack">'+beads+'</div></div>';
}

/* 作品专属页：#/works/coco、#/works/linux-workbench */
function showcaseHtml(sc){
  const link=l=>{const ext=/^https?:/.test(l[1]);
    return '<a class="'+(l[0]==='GitHub'?'btn':'btn ghost')+'" href="'+esc(l[1])+'"'+(ext?' target="_blank" rel="noopener"':'')+'>'+esc(l[0])+(ext?' ↗':' →')+'</a>';};
  return '<article class="show k-'+sc.kind+'">'+
    '<section class="sc-hero"><div class="sc-orbit" aria-hidden="true"><i></i><i></i><i></i></div>'+
      '<div class="sc-glyph" aria-hidden="true">'+(GLYPH[sc.kind]||GLYPH.star)+'</div>'+
      '<div class="wrap sc-head"><a class="back" href="#/works"><b>←</b> 作品</a>'+
        '<span class="kicker">'+esc(sc.cat)+' · '+esc(sc.ver)+'</span>'+
        '<h1 class="sc-title">'+esc(sc.name)+'</h1>'+
        '<p class="sc-tag">'+esc(sc.tagline)+'</p>'+
        '<div class="hero-cta">'+sc.links.map(link).join('')+'</div></div></section>'+
    (sc.shots.length?'<section class="wrap sc-shot"><figure class="win" id="scWin"><div class="win-bar"><i></i><i></i><i></i></div>'+
      '<img src="'+esc(sc.shots[0])+'" alt="'+esc(sc.name)+' 主界面" class="zoomable"></figure></section>':'')+
    '<section class="wrap sc-lead"><p>'+esc(sc.lead)+'</p></section>'+
    '<section class="wrap"><ol class="sc-feats">'+sc.feats.map((f,i)=>
      '<li><span class="sf-no">'+(ROMAN[i]||i+1)+'</span><h3>'+esc(f[0])+'</h3><p>'+esc(f[1])+'</p></li>').join('')+'</ol></section>'+
    (sc.shots.length>1?'<section class="sc-gallery"><div class="sg-track">'+sc.shots.slice(1).map(u=>
      '<figure class="win sm"><div class="win-bar"><i></i><i></i><i></i></div><img src="'+esc(u)+'" alt="" loading="lazy" class="zoomable"></figure>').join('')+'</div></section>':'')+
    '<section class="wrap sc-stack">'+sc.stack.map(t=>'<span>'+esc(t)+'</span>').join('<i>✦</i>')+'</section>'+
  '</article>';
}
/* 首页的文章：一篇主推（置顶或最新）+ 右侧一列 */
function homePostsHtml(){
  const list=POSTS.slice(0,6), f=list[0], rest=list.slice(1);
  return '<div class="writing">'+
    '<a class="feat spot" href="#/posts/'+encodeURIComponent(f.slug)+'"><span class="feat-q" aria-hidden="true">“</span>'+
      '<span class="fd">'+fmtDate(f.date)+'</span>'+
      '<h3>'+(f.pinned?'<span class="pin">置顶</span>':'')+esc(f.title)+'</h3>'+
      (f.summary?'<p>'+esc(f.summary)+'</p>':'')+
      ((f.tags&&f.tags.length)?'<div class="pt">'+f.tags.map(t=>'<span class="tg">'+esc(t)+'</span>').join('')+'</div>':'')+
      '<span class="read">读这一篇 <b>→</b></span></a>'+
    (rest.length?'<div class="plist">'+rest.map(p=>
      '<a href="#/posts/'+encodeURIComponent(p.slug)+'"><span class="pd">'+fmtDate(p.date)+'</span>'+
      '<h4>'+(p.pinned?'<span class="pin">置顶</span>':'')+esc(p.title)+'</h4><span class="pa">→</span></a>').join('')+'</div>':'')+
    '</div>';
}
/* 游戏仓：每个游戏一整行，像展厅里的一件展品——一侧是名字、玩法入口，右边封面；单双行左右交替。
   游戏信息和入口统一放在 GAMES。 */
const GAMES=[
  {key:'plane',icon:'game',title:'小飞机躲弹幕',en:'Bullet Rain',tag:'单机',players:'1 人',href:'/plane.html',cover:'/img/plane.webp',lineArt:true,
   line:'在星雨里穿行，活得越久越好。'},
  {key:'duel',icon:'game',title:'黑白空战',en:'Monochrome Duel',tag:'对战',players:'2–4 人',href:'/duel.html',cover:'/img/duel.webp',fit:'contain',lineArt:true,
   line:'同屏对打、开房间联机，或者一关一关闯过去。'}
];
function gameHtml(){
  return '<div class="hall">'+GAMES.map((g,i)=>
    '<div class="gr'+(i%2?' flip':'')+'" data-go="'+g.href+'">'+
      '<div class="gr-text">'+
        '<span class="gr-en">'+esc(g.en)+'</span>'+
        '<h3>'+workIco(g)+esc(g.title)+'</h3>'+
        '<div class="gr-meta"><span>'+esc(g.tag)+'</span><i>✦</i><span>'+esc(g.players)+'</span></div>'+
        '<p class="gr-line">'+esc(g.line)+'</p>'+
        '<div class="gr-acts"><a class="btn" href="'+g.href+'">'+(g.key==='duel'?'同屏双人':g.key==='dune'?'进大厅':g.key==='terrorscape'||g.key==='a-feast-for-odin'?'开房联机':'开始')+'</a>'+
        (g.key==='duel'?'<button class="btn ghost" id="btnOnline">联机</button><button class="btn ghost" id="btnPve">闯关</button>':'')+
        '</div></div>'+
      '<div class="gr-cover'+(g.fit==='contain'?' contain':'')+(g.lineArt?' line-art':'')+'"><img src="'+esc(g.cover)+'" alt="" loading="lazy"></div>'+
    '</div>').join('')+'</div>';
}
/* 闯关和「同屏双人」「联机」是同级入口，所以放在同一排按钮里 */
function showPve(){
  const info=['1 架敌机','2 架敌机','3 架敌机','BOSS · 三倍血量'];
  const name=n=>(n===4?'大肥鱼':'第 '+n+' 关');
  const maps=['经典交叉','双通道','折返迷宫','环形要塞'];
  showModal({body:
    '<h3>闯关<button class="icon-btn" data-close>✕</button></h3>'+
    '<select id="pveMap" class="pve-map" aria-label="选择地图">'+maps.map((m,i)=>'<option value="'+i+'">地图 '+(i+1)+' · '+m+'</option>').join('')+'</select>'+ 
    '<div class="pve">'+[1,2,3,4].map(n=>
      '<a data-pve="'+n+'" href="/duel.html?pve='+n+'&amp;map=0"><b>'+name(n)+'</b><span>'+info[n-1]+'</span></a>').join('')+'</div>'});
  const pick=$('#pveMap');
  if(pick) pick.addEventListener('change',()=>{
    $$('.pve a[data-pve]').forEach(a=>a.href='/duel.html?pve='+a.getAttribute('data-pve')+'&map='+pick.value);
  });
}
function bindGame(){
  /* 整张卡可点：卡片看着就是能点的（作品页的卡就是整块可点），只让小按钮当链接会被当成点不动。
     链接和按钮自己处理自己的点击，避免重复跳转。 */
  $$('#view .gr[data-go]').forEach(card=>card.addEventListener('click',e=>{
    if(e.target.closest('button')||e.target.closest('a'))return;
    location.href=card.getAttribute('data-go');
  }));
  const b=$('#btnOnline');
  if(b)b.addEventListener('click',showOnline);
  const p=$('#btnPve');
  if(p)p.addEventListener('click',showPve);
}
function showOnline(){
  showModal({body:
    '<h3>联机对战<button class="icon-btn" data-close>✕</button></h3>'+
    '<input id="mkName" maxlength="16" placeholder="你的名字" autocomplete="off" value="'+esc(ME.name||'')+'">'+
    '<button class="btn" id="btnMk" style="width:100%">创建房间</button>'+
    '<div class="row2" style="margin-top:12px">'+
    '<input id="mkCode" maxlength="4" placeholder="房间码" autocomplete="off">'+
    '<button class="btn ghost" id="btnJoin">加入</button></div>'+
    '<p class="msg err" id="mkMsg"></p>'});
  const msg=t=>{const m=$('#mkMsg');if(m)m.textContent=t;};
  const enter=code=>location.href='/duel.html?room='+code+'&n='+encodeURIComponent(String($('#mkName').value||'').trim());
  $('#btnMk').addEventListener('click',async()=>{
    msg('');
    try{const r=await api('/api/duel/room',{body:{}});enter(r.code);}
    catch(e){msg('建房失败：'+e.message);}
  });
  $('#btnJoin').addEventListener('click',async()=>{
    const code=String($('#mkCode').value||'').trim().toUpperCase();
    if(!/^[A-Z0-9]{4}$/.test(code))return msg('房间码是 4 位');
    msg('');
    try{
      const r=await api('/api/duel/room/'+code);
      if(r.full)return msg('房间满了');
      enter(code);
    }catch(e){msg('没有这个房间');}
  });
}
function postRowHtml(p){
  return '<a class="post" href="#/posts/'+encodeURIComponent(p.slug)+'">'+
    '<div class="pd">'+fmtDate(p.date)+'</div>'+
    '<div class="pc"><h3>'+(p.pinned?'<span class="pin">置顶</span>':'')+esc(p.title)+'</h3>'+
    (p.summary?'<div class="ps">'+esc(p.summary)+'</div>':'')+
    ((p.tags&&p.tags.length)?'<div class="pt">'+p.tags.map(t=>'<span class="tg">'+esc(t)+'</span>').join('')+'</div>':'')+
    '</div><span class="pa" aria-hidden="true">→</span></a>';
}
function postsHtml(list){
  if(!POSTS.length)return '<p class="hint">还没有公开文章。</p>';
  if(!list.length)return '<p class="empty">没找到相关的文章，换个词试试</p>';
  // 按年份分组，年份用空心大字压在每组前面
  let yr='';
  return '<div class="posts">'+list.map(p=>{
    const y=String(p.date||'').slice(0,4), head=(y&&y!==yr)?'<div class="yr" aria-hidden="true">'+esc(y)+'</div>':'';
    if(y)yr=y;
    return head+postRowHtml(p);
  }).join('')+'</div>';
}
/* 文章页的搜索词：切到别的页再回来还在 */
let postQuery='';
function allTags(){
  const n={};
  POSTS.forEach(p=>(p.tags||[]).forEach(t=>{n[t]=(n[t]||0)+1;}));
  return Object.keys(n).sort((a,b)=>n[b]-n[a]||a.localeCompare(b));
}
function filterPosts(tag){
  const q=postQuery.trim().toLowerCase();
  return POSTS.filter(p=>(!tag||(p.tags||[]).indexOf(tag)>=0)&&
    (!q||[p.title,p.summary].concat(p.tags||[]).join(' ').toLowerCase().indexOf(q)>=0));
}
function postsPageHtml(tag){
  const tags=allTags(), list=filterPosts(tag);
  return '<section><div class="wrap">'+secH('Writing',tag?'标签 · '+esc(tag):'文章','<span class="more" id="postCount">共 '+list.length+' 篇</span>')+
    (POSTS.length>3?'<div class="ptools"><input class="search" id="postSearch" type="search" placeholder="搜标题、摘要、标签（任意页面按 / 全站搜索）" aria-label="搜索文章" value="'+esc(postQuery)+'"></div>':'')+
    (tags.length>1?'<div class="tags"><a href="#/posts" class="'+(tag?'':'on')+'">全部</a>'+
      tags.map(t=>'<a href="#/tags/'+encodeURIComponent(t)+'" class="'+(t===tag?'on':'')+'">'+esc(t)+'</a>').join('')+'</div>':'')+
    '<div id="postList">'+postsHtml(list)+'</div></div></section>';
}
function bindPosts(tag){
  const s=$('#postSearch');
  if(!s)return;
  s.addEventListener('input',()=>{
    postQuery=s.value;
    const list=filterPosts(tag);
    $('#postList').innerHTML=postsHtml(list);
    $('#postCount').textContent='共 '+list.length+' 篇';
  });
}
function aboutHtml(){
  // 「朋友们」板块已按需求移除，但 site.json 里的 friends 数据还留着，想恢复把渲染加回来即可。
  const mail=SITE.contact||'';
  return (SITE.tagline?'<p class="about-lead fade">'+esc(SITE.tagline.replace(/[。.!！?？]+$/,''))+'。</p>':'')+'<div class="about-grid">'+
    '<div class="card"><h3 class="card-h">关于我</h3>'+
      '<p style="color:var(--ink2)">'+esc(SITE.intro||'这个人很懒，什么都没写。')+'</p></div>'+
    '<div class="card"><h3 class="card-h">联系与反馈</h3>'+
      '<p style="color:var(--ink2)">想要什么新功能、哪里用着别扭、发现了 bug，都欢迎告诉我：'+
      (mail?'发邮件到 <a href="'+esc(mailtoHref(mail,'['+(SITE.name||'fengye')+'] 建议'))+'" style="color:var(--acc)">'+esc(mail)+'</a>，或者':'')+
      '去 <a href="#/feedback" style="color:var(--acc)">留言板</a> 写几句。</p></div>'+
    '</div>';
}

/* ---------- 留言板 ----------
   上面一封「信」：写几句话、挑一个小记号、署名，寄出就贴到下面的留言墙上（/api/guestbook）。
   勾上「只给站长看」就不公开，走原来的私信通道（/api/feedback，站长邮箱也会收到）。
   后端接口还没上线时：留言墙显示空，公开寄出会提示先用私信。 */
const MOODS=[['star','✦'],['moon','☾'],['cloud','☁'],['flower','✿'],['note','♪']];
const moodGlyph=k=>(MOODS.find(m=>m[0]===k)||MOODS[0])[1];
let GB={list:[],more:false,ready:false};
function agoText(ts){
  const s=Math.max(0,(Date.now()-ts)/1000);
  if(s<60)return '刚刚';
  if(s<3600)return Math.floor(s/60)+' 分钟前';
  if(s<86400)return Math.floor(s/3600)+' 小时前';
  if(s<86400*30)return Math.floor(s/86400)+' 天前';
  return fmtDate(ts);
}
function noteHtml(m,i){
  return '<article class="note k-'+esc(m.mood||'star')+(m.pinned?' pinned':'')+'" style="--i:'+(i%8)+'">'+
    '<span class="nt-mood" aria-hidden="true">'+moodGlyph(m.mood)+'</span>'+
    '<p class="nt-text">'+esc(m.content)+'</p>'+
    '<div class="nt-foot"><b>'+esc(m.name||'无名')+'</b>'+(m.verified?'<i class="nt-v" title="登录用户">✓</i>':'')+
    '<time datetime="'+new Date(m.ts).toISOString()+'">'+agoText(m.ts)+'</time>'+(m.pinned?'<span class="nt-pin">置顶</span>':'')+'</div>'+
    (m.reply&&m.reply.content?'<div class="nt-reply"><p>'+esc(m.reply.content)+'</p><span>— '+esc(SITE.name||'fengye')+'</span></div>':'')+
  '</article>';
}
function wallHtml(){
  if(!GB.ready)return '<p class="gb-empty">…</p>';
  if(!GB.list.length)return '<p class="gb-empty"><span aria-hidden="true">✦</span>还没有留言，第一句留给你</p>';
  return GB.list.map(noteHtml).join('');
}
function feedbackHtml(from){
  const mail=SITE.contact||'';
  const me=ME.name||'';
  return '<section class="gb"><div class="wrap">'+secH('Guestbook','留言板','<span class="more" id="gbCount"></span>')+
    '<form class="letter" id="fbCard" novalidate>'+
      (from?'<p class="lt-from">关于：'+esc(from)+'</p>':'')+
      '<textarea id="fbContent" rows="4" maxlength="500" placeholder="写点什么吧……" aria-label="留言内容"></textarea>'+
      '<div class="lt-row">'+
        '<div class="moods" role="radiogroup" aria-label="选一个小记号">'+MOODS.map((m,i)=>
          '<button type="button" class="mood'+(i?'':' on')+'" data-mood="'+m[0]+'" role="radio" aria-checked="'+(i?'false':'true')+'" aria-label="'+m[0]+'">'+m[1]+'</button>').join('')+'</div>'+
        '<label class="sign">— <input id="gbName" maxlength="16" placeholder="署名" autocomplete="nickname" value="'+esc(me)+'"'+(me?' readonly':'')+'></label>'+
      '</div>'+
      '<div class="lt-row lt-foot">'+
        '<label class="whisper"><input type="checkbox" id="gbPrivate"'+(from?' checked':'')+'><span class="sw" aria-hidden="true"></span>只给站长看</label>'+
        '<input id="fbContact" class="lt-contact'+(from?'':' hide')+'" maxlength="100" placeholder="怎么联系你（选填）" autocomplete="email">'+
        '<span class="msg err" id="fbMsg" role="alert"></span>'+
        '<button class="btn" id="fbSend" type="submit">寄出</button>'+
      '</div>'+
      '<input class="hp" id="fbWebsite" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">'+
    '</form>'+
    '<div class="gb-wall" id="gbWall">'+wallHtml()+'</div>'+
    '<div class="gb-more"><button class="btn ghost hide" id="gbMore" type="button">更早的留言</button></div>'+
    (mail?'<p class="gb-mail">也可以写信：<a href="'+esc(mailtoHref(mail,'['+(SITE.name||'fengye')+'] 留言'))+'">'+esc(mail)+'</a>'+
      '<button class="copy-mail" id="fbCopy" type="button">复制</button></p>':'')+
  '</div></section>';
}
async function loadGuestbook(more){
  try{
    const before=more&&GB.list.length?GB.list[GB.list.length-1].ts:'';
    const d=await api('/api/guestbook?limit=30'+(before?'&before='+before:''));
    const got=Array.isArray(d.messages)?d.messages:[];
    GB.list=more?GB.list.concat(got):got;GB.more=!!d.more;
    if(d.total!=null){const c=$('#gbCount');if(c)c.textContent=d.total+' 条';}
  }catch(e){if(!more)GB.list=[];GB.more=false;}
  GB.ready=true;
  const w=$('#gbWall');if(w)w.innerHTML=wallHtml();
  const b=$('#gbMore');if(b)b.classList.toggle('hide',!GB.more);
}
function bindFeedback(from){
  const shownAt=Date.now();
  let mood='star';
  const msg=t=>{const m=$('#fbMsg');if(m)m.textContent=t||'';};
  $$('.moods .mood').forEach(b=>b.addEventListener('click',()=>{
    mood=b.getAttribute('data-mood');
    $$('.moods .mood').forEach(x=>{const on=x===b;x.classList.toggle('on',on);x.setAttribute('aria-checked',on?'true':'false');});
  }));
  const priv=$('#gbPrivate');
  if(priv)priv.addEventListener('change',()=>{const c=$('#fbContact');if(c)c.classList.toggle('hide',!priv.checked);});
  const copy=$('#fbCopy');
  if(copy)copy.addEventListener('click',()=>copyText(SITE.contact||'').then(()=>toast('邮箱已复制')).catch(()=>toast('复制失败，长按邮箱手动复制吧')));
  const more=$('#gbMore');
  if(more)more.addEventListener('click',()=>loadGuestbook(true));
  const send=async e=>{
    if(e&&e.preventDefault)e.preventDefault();
    const content=String($('#fbContent').value||'').trim();
    const isPriv=!!(priv&&priv.checked);
    if(content.length<(isPriv?5:2))return msg(isPriv?'多写几个字吧（至少 5 个字）':'多写一个字吧');
    const name=String(($('#gbName')||{}).value||'').trim();
    if(!isPriv&&!name)return msg('留个署名吧');
    const btn=$('#fbSend');btn.disabled=true;msg('');
    try{
      if(isPriv){
        await api('/api/feedback',{body:{kind:'other',content:(from?'关于'+from+'：':'')+content,contact:String($('#fbContact').value||'').trim(),
          website:$('#fbWebsite').value,t:shownAt,page:from||''}});
        $('#fbCard').innerHTML='<div class="fb-done"><b>收到了，谢谢！</b>只有站长看得到这封信。<br><br><a class="btn ghost sm" href="#/">回首页</a></div>';
        return;
      }
      const d=await api('/api/guestbook',{body:{name,content,mood,website:$('#fbWebsite').value,t:shownAt}});
      const m=d.message||{id:'local',name,content,mood,ts:Date.now(),verified:!!ME.name};
      GB.list=[m].concat(GB.list);GB.ready=true;
      const w=$('#gbWall');
      if(w){w.innerHTML=wallHtml();const first=w.querySelector('.note');if(first&&first.classList)first.classList.add('just');}
      $('#fbContent').value='';btn.disabled=false;toast('已经贴到墙上了');
    }catch(err){
      btn.disabled=false;
      msg(err&&err.status===404?'留言墙还没开放，可以先勾上「只给站长看」寄给我':(err.message||'没寄出去，稍后再试'));
    }
  };
  $('#fbSend').addEventListener('click',send);
  const form=$('#fbCard');
  if(form&&form.addEventListener)form.addEventListener('submit',send);
  loadGuestbook(false);
}
/* 复制到剪贴板：新接口不能用时退回老办法 */
function copyText(t){
  if(navigator.clipboard&&navigator.clipboard.writeText)return navigator.clipboard.writeText(t);
  return new Promise((ok,no)=>{
    const ta=document.createElement('textarea');
    ta.value=t;ta.style.position='fixed';ta.style.opacity='0';
    document.body.appendChild(ta);ta.select&&ta.select();
    const done=document.execCommand&&document.execCommand('copy');
    document.body.removeChild(ta);
    done?ok():no(new Error('copy'));
  });
}

let adminLoading=null;
function loadAdmin(){
  if(typeof adminHtml==='function')return Promise.resolve();
  if(!adminLoading){
    adminLoading=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='/js/admin.js';
      script.onload=resolve;
      script.onerror=()=>{script.remove();adminLoading=null;reject(new Error('后台加载失败，请刷新重试'));};
      document.head.appendChild(script);
    });
  }
  return adminLoading;
}

/* 每次渲染完交给动效层：切页进入、滚动显现、首屏星空、作品星环、文章目录 */
async function render(){
  await renderView();
  FX.after(parseHash());
}
async function renderView(){
  const r=parseHash();
  route = r.name==='post'?'posts':r.name==='show'?'works':r.name;
  renderNav();
  const v=$('#view');

  if(!SITE){ v.innerHTML='<div class="center">加载中…</div>'; return; }

  if(r.name==='home'){
    // 首页必须直接给出作品入口 —— 背单词和 QQ 机器人是这个站的核心内容，
    // 藏在「作品」二级页里没人看得到。
    const hasWorks=(SITE.works&&SITE.works.length);
    v.innerHTML = heroHtml()
      + (hasWorks
          ? '<section><div class="wrap">'+secH('Works','作品','<a class="more" href="#/works">全部作品 →</a>')+worksHtml()+'</div></section>'
          : '')
      + (POSTS.length
          ? '<section><div class="wrap">'+secH('Writing','最近写的','<a class="more" href="#/posts">全部 '+POSTS.length+' 篇 →</a>')+
            homePostsHtml()+'</div></section>'
          : '');
    bindVerse();
  }
  else if(r.name==='posts'){
    v.innerHTML=postsPageHtml(r.tag||'');
    bindPosts(r.tag||'');
  }
  else if(r.name==='works'){
    v.innerHTML='<section><div class="wrap">'+secH('Works','作品')+worksHtml()+'</div></section>';
  }
  else if(r.name==='show'){
    const sc=SHOWCASE[r.key];
    if(!sc){ document.title='作品不存在 · '+(SITE.name||'fengye'); v.innerHTML='<div class="nf"><div class="nf-n" aria-hidden="true">404</div><p>没有这个作品</p><p><a href="#/works">回到作品</a></p></div>'; }
    else{ v.innerHTML=showcaseHtml(sc); document.title=sc.name+' · '+(SITE.name||'fengye'); }
  }
  else if(r.name==='game'){
    v.innerHTML='<section><div class="wrap">'+secH('Play','游戏仓')+gameHtml()+'</div></section>';
    bindGame();
  }
  else if(r.name==='about'){
    v.innerHTML='<section><div class="wrap">'+secH('About','关于')+aboutHtml()+'</div></section>';
  }
  else if(r.name==='post'){
    // 详情接口每次调用都会让阅读数 +1，所以缓存起来：
    // 主题切换、同步、窗口事件等触发的重渲染不应该把阅读数刷上去。
    let p=postCache[r.slug];
    if(!p){
      v.innerHTML='<div class="article"><div class="center">加载中…</div></div>';
      try{
        const d=await api('/api/posts/'+encodeURIComponent(r.slug));
        p=d.post; postCache[r.slug]=p;
      }catch(e){
        if(parseHash().slug!==r.slug)return;
        document.title='文章加载失败 · '+(SITE.name||'fengye');
        v.innerHTML='<div class="center">文章不存在或加载失败<br><br><a href="#/posts">返回列表</a></div>';
        settleScroll();
        return;
      }
    }
    // 路由已经切走了（加载期间用户点了别处）就别再画这一篇
    if(parseHash().slug!==r.slug)return;
    document.title=p.title+' · '+(SITE.name||'fengye');
    setMeta('og:title', p.title, true);
    setMeta('og:description', p.summary||p.title, true);
    const mins=Math.max(1,Math.round(String(p.content||'').replace(/\s/g,'').length/450));
    v.innerHTML='<div class="art-wrap"><article class="article"><a class="back" href="#/posts"><b>←</b> 返回列表</a>'+
      '<h1>'+esc(p.title)+'</h1>'+
      '<div class="meta"><span>'+fmtDate(p.date)+'</span>'+
      ((p.tags&&p.tags.length)?p.tags.map(t=>'<a class="tag-pill" href="#/tags/'+encodeURIComponent(t)+'">'+esc(t)+'</a>').join(''):'')+
      '<span>约 '+mins+' 分钟读完</span><span>'+(p.views||0)+' 次阅读</span></div>'+
      '<div class="body">'+md(p.content||'')+'</div>'+
      '<p class="post-end">读完有想法，或者发现哪里写错了？<a href="#/feedback?from='+encodeURIComponent('文章《'+p.title+'》')+'">告诉我</a></p>'+
      postNavHtml(p)+'</article><aside class="toc" id="toc" aria-label="目录"></aside></div>';
    addCopyButtons();
  }
  else if(r.name==='feedback'){
    const from=(r.query.get('from')||'').slice(0,120);
    v.innerHTML=feedbackHtml(from);
    bindFeedback(from);
  }
  else if(r.name==='404'){
    v.innerHTML='<div class="nf"><div class="nf-n" aria-hidden="true">404</div><p>这个页面不存在</p>'+
      '<p><a href="#/">回首页</a> · <a href="#/posts">看看文章</a> · 或者按 <kbd>/</kbd> 搜一下</p></div>';
  }
  else if(r.name==='admin'){
    if(!ME.name){ v.innerHTML='<div class="center">请先登录<br><br><button class="btn" id="btnAdminLogin">登录</button></div>'; $('#btnAdminLogin').addEventListener('click',()=>Auth.login()); return; }
    if(!ME.admin){ v.innerHTML='<div class="center">当前账号没有管理权限</div>'; return; }
    try{await loadAdmin();await loadDrafts();}catch(e){v.textContent=e.message;return;}
    if(parseHash().name!=='admin')return;
    v.innerHTML=adminHtml();
    bindAdmin();
  }
  const titles={feedback:'留言板',about:'关于',works:'作品',game:'游戏','404':'页面不存在',admin:'后台'};
  if(r.name==='posts') document.title=(r.tag?r.tag+' · ':'文章 · ')+(SITE.name||'fengye');
  else if(titles[r.name]) document.title=titles[r.name]+' · '+(SITE.name||'fengye');
  else if(r.name!=='post'&&r.name!=='show') document.title=(SITE.name||'fengye')+(SITE.tagline?' · '+SITE.tagline:'');
  settleScroll();
}

/* 上一篇 / 下一篇：按日期排，不管置顶 */
function postNavHtml(p){
  const list=POSTS.slice().sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const i=list.findIndex(x=>x.slug===p.slug);
  if(i<0)return '';
  const older=list[i+1], newer=list[i-1];
  if(!older&&!newer)return '';
  const a=(x,label,cls)=>'<a class="'+cls+'" href="#/posts/'+encodeURIComponent(x.slug)+'"><small>'+label+'</small>'+esc(x.title)+'</a>';
  return '<nav class="post-nav" aria-label="上一篇和下一篇">'+(older?a(older,'← 上一篇','pv'):'')+(newer?a(newer,'下一篇 →','nx'):'')+'</nav>';
}
/* 代码块右上角的「复制」 */
function addCopyButtons(){
  $$('#view .article .body pre').forEach(pre=>{
    const b=document.createElement('button');
    b.className='copy';b.type='button';b.textContent='复制';
    b.addEventListener('click',()=>{
      const code=pre.querySelector('code');
      copyText(code?code.textContent:'').then(()=>{b.textContent='已复制';setTimeout(()=>{b.textContent='复制';},1500);})
        .catch(()=>toast('复制失败'));
    });
    pre.appendChild(b);
  });
}

/* ---------- 站点渲染辅助 ---------- */
function setMeta(name, content, isProp){
  const sel = (isProp ? 'meta[property="' : 'meta[name="') + name + '"]';
  let m = document.querySelector(sel);
  if(!m){ m=document.createElement('meta'); m.setAttribute(isProp?'property':'name',name); document.head.appendChild(m); }
  m.setAttribute('content', content||'');
}
function applySite(){
  const n=SITE.name||'fengye';
  $('#brandName').textContent=n;
  // 品牌标记：默认是内联的线条 f 字形；配了头像图片就用头像
  $('#brandMark').innerHTML = SITE.avatar
    ? '<img class="av" src="'+esc(SITE.avatar)+'" alt="">'
    : MARK_SVG;
  document.title=n+(SITE.tagline?' · '+SITE.tagline:'');
  $('#ftLeft').textContent=SITE.footer||('© '+n);
  $('#ftLinks').innerHTML='<a href="#/feedback">留言板</a>'+
    (SITE.contact?'<a href="'+esc(mailtoHref(SITE.contact,'['+n+'] 建议'))+'">'+esc(SITE.contact)+'</a>':'')+
    '<a href="/feed.xml">RSS</a>';
  /* 备案号按规矩要能点进工信部，纯文本不合规。用 createElement 而不是拼字符串，避免注入 */
  const icpBox=$('#ftRight'), icpNo=SITE.icp||'';
  icpBox.textContent='';
  if(icpNo){
    const a=document.createElement('a');
    a.href='https://beian.miit.gov.cn/';
    a.target='_blank';
    a.rel='noopener';
    a.textContent=icpNo;
    icpBox.appendChild(a);
  }
  const desc=SITE.intro||SITE.tagline||n;
  setMeta('description', desc);
  setMeta('og:site_name', n, true);
  setMeta('og:title', n, true);
  setMeta('og:description', desc, true);
}
async function loadPosts(){
  clearPostCache();
  try{const d=await api('/api/posts');POSTS=d.posts||[];}catch(e){POSTS=[];}
}

/* ---------- 启动 ---------- */
(async function boot(){
  try{ SITE=await api('/api/site'); }catch(e){ SITE={name:'fengye',tagline:'',intro:'',works:[],social:[],friends:[]}; }
  applySite();
  await loadPosts();
  await loadMe();
  await render();
})();
