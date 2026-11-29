/* 小飞机躲弹幕：无头测试。
 * 没有浏览器可用，所以用 DOM 桩跑页面里的真实脚本，直接驱动 step()/fit()，
 * 验证弹幕逻辑、碰撞判定、输入模式、画布缩放这些**能被证伪的部分**。
 * 用法：node personal-site/test/plane.test.js
 */
'use strict';
const fs=require('fs');
const path=require('path');
const vm=require('vm');

const HTML=path.join(__dirname,'..','public','plane.html');
let pass=0,fail=0;
const check=(n,c,d)=>{ if(c){pass++;console.log('  PASS  '+n);} else {fail++;console.log('  FAIL  '+n+(d?'  ->  '+d:''));} };

if(!fs.existsSync(HTML)){ console.log('  SKIP  plane.html 不存在'); process.exit(0); }
const html=fs.readFileSync(HTML,'utf8');
const code=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).pop();
check('页面含内联脚本', !!code && code.length>2000, 'len='+(code||'').length);

/* 记录绘制调用：用于断言「缩放设置」和「绘制前确实裁剪到棋盘」 */
function ctx2d(rec){
  const noop=()=>{};
  const mk=name=>{ rec.push(name); };
  return {
    setTransform:(a,b,c,d,e,f)=>{ rec.push('setTransform'); rec._t=[a,b,c,d,e,f]; },
    clearRect:()=>mk('clearRect'), beginPath:()=>mk('beginPath'), moveTo:noop, lineTo:noop,
    arc:()=>mk('arc'), closePath:noop, stroke:()=>mk('stroke'), fill:()=>mk('fill'),
    save:()=>mk('save'), restore:()=>mk('restore'), translate:noop, rotate:noop,
    rect:()=>mk('rect'), clip:()=>mk('clip'), fillRect:noop, strokeRect:noop,
    fillStyle:'', strokeStyle:'', lineWidth:1, lineJoin:'', font:'', textAlign:'',
    measureText:()=>({width:10}), fillText:noop
  };
}

/* 真实 DOM 的 classList，documentElement 和方向键按钮都要用 */
function mkClassList(){
  const s=new Set();
  return {
    _s:s,
    add(...c){c.forEach(x=>s.add(x));}, remove(...c){c.forEach(x=>s.delete(x));},
    toggle(c,on){ if(on===undefined){s.has(c)?s.delete(c):s.add(c);} else if(on)s.add(c); else s.delete(c);},
    contains(c){return s.has(c);}
  };
}

function el(id){
  const rec=[];
  const e={
    id:id, _html:'', _text:'', width:0, height:0, clientWidth:640, _rec:rec,
    style:{}, _l:{}, dataset:{}, _a:{},
    getAttribute(k){ return e._a[k]; },
    setAttribute(k,v){ e._a[k]=String(v); },
    classList:mkClassList(),
    get innerHTML(){return this._html;}, set innerHTML(v){this._html=String(v==null?'':v);},
    get textContent(){return this._text;}, set textContent(v){this._text=String(v==null?'':v);},
    addEventListener(t,fn){(this._l[t]=this._l[t]||[]).push(fn);},
    dispatchEvent(e){(this._l[e&&e.type]||[]).forEach(fn=>fn(e));return true;},
    getBoundingClientRect:()=>({left:0,top:0,width:e.clientWidth,height:e.clientWidth*760/640}),
    setPointerCapture(){}, releasePointerCapture(){},
    getContext:()=>e._ctx, appendChild(){}, focus(){}
  };
  e._ctx=ctx2d(rec);
  e._ctx._rec=rec;
  return e;
}

function buildEnv(){
  const byId={};
  /* 方向键的 4 个按钮：页面用 querySelectorAll('.pk') 拿它们，桩里得真的给出来 */
  const padBtns=['ArrowUp','ArrowLeft','ArrowRight','ArrowDown'].map(k=>{
    const b=el('pk-'+k); b.dataset={k:k}; return b;
  });
  const doc={
    hidden:false,
    documentElement:{_a:{'data-theme':'light'},classList:mkClassList(),
      getAttribute(k){return this._a[k];},setAttribute(k,v){this._a[k]=String(v);}},
    head:{appendChild(){}},
    getElementById(id){ return byId[id]||(byId[id]=el(id)); },
    querySelector(sel){ const m=/^#([\w-]+)$/.exec(sel); return m?doc.getElementById(m[1]):el('div'); },
    querySelectorAll(sel){ return /\.pk/.test(sel)?padBtns:[]; }, createElement(){return el('div');},
    addEventListener(){}, readyState:'complete'
  };
  const store={};
  const calls=[];
  const win={
    document:doc, devicePixelRatio:1, innerWidth:1200, innerHeight:800,
    addEventListener(){}, removeEventListener(){},
    matchMedia:q=>({matches:false,media:String(q)}),   // 桩 = 电脑：不带触屏
    location:{search:'',href:'http://127.0.0.1:8766/plane.html'},
    requestAnimationFrame(){ return 0; },
    localStorage:{ getItem:k=>(k in store?store[k]:null), setItem:(k,v)=>{store[k]=String(v);}, removeItem:k=>{delete store[k];} },
    fetch:(url,opt)=>{
      const u=String(url);
      calls.push({ url:u, opt:opt||{} });
      /* /api/plane/board 里也含 /api/plane，必须先判更长的那个 */
      let body;
      if(u.indexOf('/api/me')>=0) body = env && env.mePayload ? env.mePayload : { name:null, admin:false };
      else if(u.indexOf('/api/plane/board')>=0) body = (env && env.boardPayload) || { board:[], total:0, meRank:0, meBest:0 };
      else body = (env && env.planePayload) || { best:0, total:0, runs:[] };
      return Promise.resolve({ ok:true, status:200, json:()=>Promise.resolve(body) });
    },
    setTimeout, clearTimeout, setInterval:()=>0, clearInterval(){}, console,
    prompt:()=>null, alert(){}
  };
  win.window=win; win.globalThis=win;
  win.__calls=calls;
  return {win,doc,store,byId,calls,padBtns};
}

const env=buildEnv();
const AUTHJS=path.join(__dirname,'..','public','auth.js');
const authCode=fs.existsSync(AUTHJS)?fs.readFileSync(AUTHJS,'utf8'):'';
check('账号模块 auth.js 存在', !!authCode);

let loadErr=null;
try{
  vm.createContext(env.win);
  vm.runInContext(authCode,env.win,{filename:'auth.js'});
  vm.runInContext(code,env.win,{filename:'plane.html'});
}
catch(e){ loadErr=e; }
check('脚本加载无异常', !loadErr, loadErr && (loadErr.message+' @ '+(loadErr.stack||'').split('\n')[1]));
if(loadErr){ console.log('\n===== 通过 '+pass+' / 失败 '+fail+' ====='); process.exit(1); }

check('页面用的是全局 Auth（调用统一）', !!vm.runInContext('typeof Auth==="object" && typeof Auth.api==="function"',env.win));

const P=vm.runInContext('globalThis.__plane',env.win);
check('核心状态已导出（可被测试驱动）', !!(P&&P.S&&P.step&&P.reset&&P.fit));
if(!P){ console.log('\n===== 通过 '+pass+' / 失败 '+fail+' ====='); process.exit(1); }

const S=P.S, step=P.step, reset=P.reset, W=P.W, H=P.H;
const CW=P.CW, CH=P.CH, M=P.M;
const cvEl=env.byId['cv'];

console.log('\n[1] 初始状态');
check('棋盘 640×760，外加边距', W===640 && H===760 && M>0 && CW===W+2*M && CH===H+2*M, CW+'x'+CH+' M='+M);
check('判定半径远小于机身（弹幕游戏的常见约定）', P.HIT_R<6, 'HIT_R='+P.HIT_R);
check('初始无弹幕、无墨迹、计时为 0、未结束',
  S.bullets.length===0 && S.ink.length===0 && S.t===0 && S.over===false);

console.log('\n[2] 落雨：弹幕持续生成、向下运动、会被回收');
reset();
for(let i=0;i<120;i++) step(1/60);
check('2 秒内生成了弹幕', S.bullets.length>0, 'count='+S.bullets.length);
check('计时在累计', Math.abs(S.t-2)<0.05, S.t.toFixed(2));
check('弹幕都在向下运动', S.bullets.every(b=>b.vy>0));
reset();
for(let i=0;i<2400;i++) step(1/60);
check('长时间运行不会堆积旧弹幕', S.bullets.length<900, 'count='+S.bullets.length);

console.log('\n[3] 难度按波次推进');
reset();
const waves=new Set();
/* 每帧清掉弹幕 = 模拟不会中弹的玩家；否则飞机会被打死，测的是「我会不会中弹」而不是难度推进 */
for(let i=0;i<60*42;i++){ S.bullets.length=0; step(1/60); waves.add(S.wave); }
check('波次覆盖 1~4', [1,2,3,4].every(w=>waves.has(w)), 'seen='+[...waves].join(','));

console.log('\n[4] 键盘操控：松开方向键不能回弹');
reset(); S.running=true; S.mode='keys';
S.aim.x=W/2; S.aim.y=H*0.78;                 // 鼠标停在初始位置（回弹 bug 就是把飞机拉向这里）
S.keys.a=true;
for(let i=0;i<40;i++) step(1/60);
const xHeld=S.player.x;
check('按住 A 会向左移动', xHeld < W/2-50, 'x='+xHeld.toFixed(1));
S.keys.a=false;
for(let i=0;i<60;i++) step(1/60);
check('松开 A 后位置不再变化（不回弹）', Math.abs(S.player.x-xHeld)<1e-6,
  xHeld.toFixed(2)+' -> '+S.player.x.toFixed(2));
S.keys.w=true;
for(let i=0;i<20;i++) step(1/60);
S.keys.w=false;
const yHeld=S.player.y;
for(let i=0;i<60;i++) step(1/60);
check('松开 W 后纵向也不回弹', Math.abs(S.player.y-yHeld)<1e-6, yHeld.toFixed(2)+' -> '+S.player.y.toFixed(2));

console.log('\n[5] 鼠标操控：飞机与指针位置一致（无滞后偏移）');
reset(); S.running=true; S.mode='pointer';
S.aim.x=137; S.aim.y=402;
step(1/60);
check('飞机就在指针位置', S.player.x===137 && S.player.y===402, S.player.x+','+S.player.y);
S.aim.x=600; S.aim.y=700;
for(let i=0;i<3;i++) step(1/60);
check('连续跟随时也不落后（不是渐变追随）', S.player.x===600 && S.player.y===700, S.player.x+','+S.player.y);

console.log('\n[6] 指针越界会被收进棋盘');
const rect={clientWidth:640};
S.aim.x=W+999; S.aim.y=H+999;
step(1/60);
check('指针超出右下角 → 飞机被夹在棋盘内', S.player.x<=W && S.player.y<=H, S.player.x+','+S.player.y);
S.aim.x=-999; S.aim.y=-999;
step(1/60);
check('指针超出左上角 → 飞机被夹在棋盘内', S.player.x>=0 && S.player.y>=0, S.player.x+','+S.player.y);

console.log('\n[7] 画布缩放：逻辑坐标必须正好铺满画布（墨点跑到棋盘外的根因）');
cvEl.clientWidth=800;
env.win.devicePixelRatio=2;                  // 高 DPI 屏，之前就是这里被 draw() 重置成 1 才错位
P.fit();
const tr=cvEl._ctx._rec._t;
check('fit() 设置了缩放矩阵', Array.isArray(tr), JSON.stringify(tr));
if(Array.isArray(tr)){
  const sx=tr[0], sy=tr[3];
  check('横向缩放 = 后备像素 / 画布逻辑宽度', Math.abs(sx-cvEl.width/CW)<1e-9, 'sx='+sx+' 期望='+(cvEl.width/CW));
  check('纵向与横向一致（画面不会被压扁/拉伸）', Math.abs(sx-sy)<1e-9, sx+' vs '+sy);
  check('无平移偏移', tr[4]===0 && tr[5]===0, tr[4]+','+tr[5]);
  check('画布逻辑高度 × 缩放 = 后备高度（正好铺满）', Math.abs(CH*sy-cvEl.height)<=1,
    (CH*sy).toFixed(1)+' vs '+cvEl.height);
}
const before=P.S.t;
cvEl._rec.length=0;
vm.runInContext('draw()',env.win);
check('draw() 不会重置变换（不覆盖 fit 设的缩放）',
  !cvEl._rec.includes('setTransform'), '调用序列='+cvEl._rec.slice(0,6).join(','));
check('绘制前裁剪到棋盘范围（防止画到棋盘外）',
  cvEl._rec.includes('clip'), '调用序列='+cvEl._rec.slice(0,8).join(','));

console.log('\n[8] 碰撞：撞上就结束并记分；判定只认中心小圈');
reset(); S.running=true;
P.fire(S.player.x,S.player.y,0,0,4);
step(1/60);
check('撞上后进入结束态', S.over===true);
check('撞上后停止运行', S.running===false);
check('最高分写进 localStorage', parseFloat(env.store['plane_best_v1'])>0, env.store['plane_best_v1']);
reset(); S.running=true;
P.fire(S.player.x+P.HIT_R+12,S.player.y,0,0,3);
step(1/60);
check('擦过机身但没碰到判定点 → 不算中弹', S.over===false);

console.log('\n[9] 重开一局会清空上一局');
reset(); S.running=true;
for(let i=0;i<300;i++) step(1/60);
const had=S.bullets.length;
reset();
check('弹幕清空', S.bullets.length===0, 'was='+had);
check('计时归零', S.t===0);
check('回到未结束态', S.over===false);
check('飞机回到初始位置', Math.abs(S.player.x-W/2)<0.01);

console.log('\n[10] 配色只用站点调色板（群星与诗行）与零外部依赖');
/* 2026-11 起站点不再限定纯黑白；但脚本里写死的颜色仍只能是调色板里的（夜/晨两套墨色和网格色），
   防止随手塞进一个和全站不搭的颜色 */
const PALETTE=['#ece9f5','#191a2c','#161b31','#e6e4ef'];
const lits=[...code.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m=>m[0].toLowerCase());
const offPalette=lits.filter(h=>PALETTE.indexOf(h)<0);
check('脚本里的颜色值都来自站点调色板', offPalette.length===0, offPalette.join(','));
check('无外部资源引用', !/(?:src|href)=["']https?:|@import/.test(html));
check('无外部字体', !/fonts\.googleapis|@font-face/.test(html));

console.log('\n[11] 界面只保留最基本的信息');
check('没有操控提示文本', !/WASD|方向键|鼠标|拖动|空格/.test(html), '仍含操控说明');
const cmts=(code.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g)||[]);
const multi=cmts.filter(c=>c.indexOf('\n')>=0);
check('没有多行注释', multi.length===0, multi.slice(0,2).join(' | '));
check('注释很少（≤2 条，只允许解释不显然的常量）', cmts.length<=2, '共 '+cmts.length+' 条: '+cmts.slice(0,3).join(' | '));

console.log('\n[11.5] 墨迹：弹幕冲出棋盘会留下痕迹');
reset();
P.fire(W/2, 120, 0, -600, 3);                 // 向上射，约 0.2 秒就冲出上边
for(let i=0;i<20;i++) step(1/60);
check('冲出棋盘时记下一块墨迹', S.ink.length>0, 'ink='+S.ink.length);
const ink=S.ink[0];
check('墨迹落在棋盘外（这才是「飞出框架」）',
  !!ink && ink.y<0, ink&&JSON.stringify(ink));
check('墨迹带生命值，会渐隐', !!ink && ink.life>0 && ink.life<=1, ink&&ink.life);
const mark=S.ink[0];
/* 每帧清掉弹幕，否则会不断产生新墨迹，总数只会涨、看不出「消失」 */
for(let i=0;i<200;i++){ S.bullets.length=0; step(1/60); }
check('墨迹会自己消失（清掉新弹幕后再看）', S.ink.indexOf(mark)<0, 'ink='+S.ink.length);
check('墨迹总量有上限', S.ink.length<=120, 'ink='+S.ink.length);
reset();
check('重开一局会清掉墨迹', S.ink.length===0, 'ink='+S.ink.length);

console.log('\n[12] 历史记录：本地兜底 + 登录后同步到账号');
env.store['plane_best_v1']='7.5';
env.store['plane_runs_v1']=JSON.stringify([{s:7.5,t:Date.now()},{s:3.1,t:Date.now()}]);
const loc=P.readLocal();
check('能从本地读出历史', loc.best===7.5 && loc.runs.length===2, JSON.stringify(loc));

S.name=null;
P.setData(loc);
check('未登录时用本地记录填历史面板', S.runs.length===2 && S.best===7.5, JSON.stringify(S.runs));

S.name=null;
P.saveRun(9.2);
check('未登录：成绩写进 localStorage', parseFloat(env.store['plane_best_v1'])===9.2, env.store['plane_best_v1']);
check('未登录：历史被更新（新的在最前）', P.readLocal().runs[0].s===9.2, JSON.stringify(P.readLocal().runs[0]));

console.log('\n[13] 平板/手机的虚拟按键');
const pk=k=>env.padBtns.filter(b=>b.dataset.k===k)[0];
const press=(b,id)=>b.dispatchEvent({type:'pointerdown',pointerId:id,preventDefault(){}});
const lift =(b,id)=>b.dispatchEvent({type:'pointerup',pointerId:id,preventDefault(){}});
check('电脑默认不出现虚拟按键', !env.doc.documentElement.classList.contains('touch'));
P.usePad();
check('触屏设备会打开虚拟按键', env.doc.documentElement.classList.contains('touch'));
check('四个键都绑好了', env.padBtns.length===4 && env.padBtns.every(b=>b.dataset.k&&b._html.indexOf('<svg')===0),
  env.padBtns.map(b=>b.dataset.k).join(','));

reset(); S.running=true; S.mode='pointer';
press(pk('ArrowUp'),1);
check('按下 ↑ 就切到按键模式', S.mode==='keys' && S.keys.ArrowUp===true, S.mode);
check('按下的键有视觉反馈', pk('ArrowUp').classList.contains('on'));
const y0=S.player.y;
for(let i=0;i<20;i++){ S.bullets.length=0; step(1/60); }
check('一直按着就一直向上飞', S.player.y<y0-40, y0.toFixed(1)+' -> '+S.player.y.toFixed(1));
lift(pk('ArrowUp'),1);
const y1=S.player.y;
for(let i=0;i<60;i++){ S.bullets.length=0; step(1/60); }
check('松手就停住（不回弹）', Math.abs(S.player.y-y1)<1e-6, y1.toFixed(2)+' -> '+S.player.y.toFixed(2));

S.player.x=W/2; S.player.y=H/2;
press(pk('ArrowUp'),2); press(pk('ArrowLeft'),3);
check('两指同按 = 斜向（多指不能互相打断）', P.padHeld.size===2 && S.keys.ArrowUp && S.keys.ArrowLeft,
  'held='+P.padHeld.size);
for(let i=0;i<20;i++){ S.bullets.length=0; step(1/60); }
check('斜向时两个轴同时动', S.player.x<W/2-40 && S.player.y<H/2-40,
  S.player.x.toFixed(1)+','+S.player.y.toFixed(1));
lift(pk('ArrowUp'),2);
check('松开一指，另一指仍然生效', P.padHeld.size===1 && S.keys.ArrowLeft===true && S.keys.ArrowUp===false);
lift(pk('ArrowLeft'),3);
check('全部松开后状态和高亮都清干净',
  P.padHeld.size===0 && !S.keys.ArrowLeft && !pk('ArrowLeft').classList.contains('on'));

press(pk('ArrowUp'),4);
S.mode='keys';
cvEl.dispatchEvent({type:'pointerdown',pointerId:9,clientX:100,clientY:100});
check('按着虚拟按键时，棋盘上的误触抢不走控制权', S.mode==='keys' && S.aim.x===W/2, S.mode);
lift(pk('ArrowUp'),4);
cvEl.dispatchEvent({type:'pointerdown',pointerId:10,clientX:100,clientY:100});
check('没按虚拟按键时，棋盘拖拽照旧可用', S.mode==='pointer');

press(pk('ArrowUp'),5);
P.clearPad();
check('切走窗口时虚拟按键全部弹起',
  P.padHeld.size===0 && S.keys.ArrowUp===false && !pk('ArrowUp').classList.contains('on'));
check('棋盘尺寸里给虚拟按键留了位置', /--padh:\s*\d+px/.test(html));
/* 桌面宽窗口也吃到 --padh 的话，棋盘会平白缩小一圈 —— 这条专门盯着这个坑。
   注意要逐个选择器判：`:root,html.touch` 这种写法里也含 "touch"，光看整串会漏掉 */
const padhRules=[...html.matchAll(/([^{}]+)\{([^{}]*--padh:\s*(\d+)px[^{}]*)\}/g)]
  .map(m=>({ sel:m[1].trim().split('\n').pop().trim(), v:Number(m[3]) }));
const touchOnly=s=>s.split(',').every(x=>/\.touch\b/.test(x));
check('留白只在触屏下生效', padhRules.length>0 && padhRules.every(r=>r.v===0||touchOnly(r.sel)),
  JSON.stringify(padhRules));

console.log('\n[14] 用户排行');
const rankHtml=()=>env.byId['rank'].innerHTML;
const R=P.paintRank;
S.name='fengye';
R({ board:[{rank:1,name:'alice',best:42.3,total:5,me:false},{rank:2,name:'fengye',best:10,total:2,me:true}],
    total:9, meRank:2, meBest:10 });
check('渲染出名次、名字和成绩',
  rankHtml().indexOf('alice')>=0 && rankHtml().indexOf('42.3s')>=0 && rankHtml().indexOf('>1<')>=0, rankHtml());
check('自己那一行被标出来', rankHtml().indexOf('rank me')>=0, rankHtml());
check('别人那一行不被标', rankHtml().indexOf('<div class="rank"><i>1</i><span>alice')>=0, rankHtml());

R({ board:[{rank:1,name:'alice',best:42.3,total:5,me:false}], total:9, meRank:7, meBest:3.4 });
check('不在前几名时补上自己的位置', rankHtml().indexOf('rank me')>=0 && rankHtml().indexOf('>7<')>=0, rankHtml());
check('补的那行是自己的成绩', rankHtml().indexOf('3.4s')>=0, rankHtml());

R({ board:[{rank:1,name:'a',best:1,total:1,me:true}], total:1, meRank:1, meBest:1 });
check('已在榜内就不重复补自己', (rankHtml().match(/rank me/g)||[]).length===1, rankHtml());

R({ board:[{rank:1,name:'<img src=x onerror=alert(1)>',best:1,total:1,me:false}], total:1, meRank:0, meBest:0 });
check('名字里的尖括号被转义（不能注入）',
  rankHtml().indexOf('<img')<0 && rankHtml().indexOf('&lt;img')>=0, rankHtml());

S.name=null;
R(null);
check('未登录时排行提示先登录', rankHtml().indexOf('登录后可见')>=0, rankHtml());
S.name='fengye';
R(null);
check('已登录但没成绩时说的是「暂无成绩」', rankHtml().indexOf('暂无成绩')>=0, rankHtml());

console.log('\n[15] 排行可展开可收缩');
const rankHd=env.byId['rankHd'], rankBox=env.byId['rank'];
const hd=()=>env.byId['rankHd'];
check('排行标题是个可点的按钮（键盘也能用）',
  /<button class="side-h sec" id="rankHd"[^>]*>/.test(html) && !!env.byId['rankHd'],
  (html.match(/<button class="side-h sec"[^>]*>/)||[''])[0]);
check('标题带折叠箭头', /id="rankHd"[\s\S]{0,220}?<span class="chev">[\s\S]{0,120}?<\/svg><\/span>/.test(html));
check('初始是展开的', !rankBox.classList.contains('hide') && hd().getAttribute('aria-expanded')==='true',
  'hide=' + rankBox.classList.contains('hide') + ' aria=' + hd().getAttribute('aria-expanded'));

hd().dispatchEvent({ type:'click' });
check('点一下收起来', rankBox.classList.contains('hide'), 'hide=' + rankBox.classList.contains('hide'));
check('收起时箭头转向、aria 同步', hd().classList.contains('closed') && hd().getAttribute('aria-expanded')==='false',
  'closed=' + hd().classList.contains('closed') + ' aria=' + hd().getAttribute('aria-expanded'));
check('收起状态写进本地，刷新后还记得', env.store['plane_rank_open']==='0', env.store['plane_rank_open']);

hd().dispatchEvent({ type:'click' });
check('再点一下又展开', !rankBox.classList.contains('hide') && hd().getAttribute('aria-expanded')==='true');
check('展开状态也记下来', env.store['plane_rank_open']==='1', env.store['plane_rank_open']);

P.setRankOpen(false);
S.name='fengye';
R({ board:[{rank:1,name:'alice',best:42.3,total:5,me:false}], total:1, meRank:0, meBest:0 });
check('收起时列表内容照样更新，展开即见',
  rankBox.innerHTML.indexOf('alice')>=0 && rankBox.classList.contains('hide'), rankBox.innerHTML);
P.setRankOpen(true);
check('展开后内容就在那儿', !rankBox.classList.contains('hide') && rankBox.innerHTML.indexOf('42.3s')>=0);
check('折叠样式只作用于排行，历史面板不受影响',
  /#rank\.hide\{display:none\}/.test(html) && !/#runs\.hide/.test(html));

/* 这一段要等 Promise，所以整体放进 async 函数 —— 顶层 await 会让 Node 把本文件当 ES 模块 */
(async function () {
  env.calls.length=0;
  S.name='tester';   // 登录态靠 Cookie，前端只记名字
  env.planePayload={ best:12.5, total:6, runs:[{s:12.5,t:Date.now()}] };
  P.saveRun(11.0);
  await vm.runInContext('S.lastSync || Promise.resolve()',env.win);
  await new Promise(r=>setTimeout(r,10));

  const posted=env.calls.find(c=>c.url==='/api/plane'&&c.opt&&c.opt.method==='POST');
  check('登录后：成绩 POST 到 /api/plane', !!posted,
    JSON.stringify(env.calls.map(c=>((c.opt&&c.opt.method)||'GET')+' '+c.url)));
  check('载荷只带分数', !!(posted&&JSON.parse(posted.opt.body).score===11), posted&&posted.opt.body);
  check('请求带 Cookie（credentials: same-origin），不再塞令牌',
    !!(posted&&posted.opt.credentials==='same-origin'&&!(posted.opt.headers||{}).Authorization),
    posted&&JSON.stringify({credentials:posted.opt.credentials,headers:posted.opt.headers}));

  /* 回包刷新面板这一步只验证 setData 本身：
     跨 vm realm 等 Promise 会受两个 realm 的微任务队列影响，在这个桩里测不准，
     真正的「服务端存了什么/返回什么」交给 site.test.js 打真实接口验证。 */
  vm.runInContext('setData({best:12.5,total:6,runs:[{s:12.5,t:1}]})',env.win);
  check('服务端回包能刷新历史面板', S.best===12.5 && S.total===6, S.best+'/'+S.total);
  const runsHtml=vm.runInContext('document.querySelector("#runs").innerHTML',env.win);
  check('历史面板渲染出条目', runsHtml.indexOf('12.5s')>=0, runsHtml.slice(0,80));

  env.calls.length=0;
  env.boardPayload={ board:[{rank:1,name:'tester',best:12.5,total:6,me:true}], total:1, meRank:1, meBest:12.5 };
  P.loadRank();
  await new Promise(r=>setTimeout(r,10));
  check('登录后拉取排行榜', !!env.calls.find(c=>c.url==='/api/plane/board'),
    JSON.stringify(env.calls.map(c=>c.url)));
  check('排行榜用的是服务端返回的数据', rankHtml().indexOf('12.5s')>=0 && rankHtml().indexOf('tester')>=0, rankHtml());

  env.boardPayload=undefined;
  env.calls.length=0;
  P.loadRank();
  await new Promise(r=>setTimeout(r,10));
  check('排行榜取不到时退回空状态，不残留旧数据',
    rankHtml().indexOf('empty')>=0 && rankHtml().indexOf('12.5s')<0, rankHtml());

  console.log('\n===== 通过 '+pass+' / 失败 '+fail+' =====');
  process.exit(fail?1:0);
})();
