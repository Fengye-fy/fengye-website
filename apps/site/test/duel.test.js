/* 黑白空战 · 联机部分无头测试
 * 没有浏览器，用 DOM 桩跑页面里的真实脚本，直接驱动 netApply/netTick，
 * 验证「座位、远端机体、射击复现、血量不被旧值覆盖、联机时本地不判胜负」这些能被证伪的点。
 */
'use strict';
const fs=require('fs');
const path=require('path');
const vm=require('vm');

const HTML=path.join(__dirname,'..','public','duel.html');
let pass=0,fail=0;
const check=(n,c,d)=>{ if(c){pass++;console.log('  PASS  '+n);} else {fail++;console.log('  FAIL  '+n+(d?'  ->  '+d:''));} };

if(!fs.existsSync(HTML)){ console.log('  SKIP  duel.html 不存在'); process.exit(0); }
const html=fs.readFileSync(HTML,'utf8');
const code=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).pop();
check('页面含内联脚本', !!code && code.length>3000, 'len='+(code||'').length);

function mkClassList(){
  const s=new Set();
  return {_s:s,add(...c){c.forEach(x=>s.add(x))},remove(...c){c.forEach(x=>s.delete(x))},
    toggle(c,on){ if(on===undefined){s.has(c)?s.delete(c):s.add(c)} else if(on)s.add(c); else s.delete(c) },
    contains(c){return s.has(c)}};
}
function ctx2d(){ const noop=()=>{}; return new Proxy({},{get:(t,k)=>{
  if(k==='canvas') return {width:1,height:1};
  if(k==='measureText') return ()=>({width:10});
  if(typeof k==='string'&&/^(fillStyle|strokeStyle|lineWidth|lineJoin|font|textAlign|globalAlpha|shadowBlur|shadowColor|lineCap|filter)$/.test(k)) return '';
  return noop;
}});}

function el(id){
  const e={
    id:id,_html:'',_text:'',value:'',checked:false,disabled:false,width:0,height:0,
    clientWidth:960,_l:{},style:{},dataset:{},_a:{},children:[],
    classList:mkClassList(),
    get innerHTML(){return this._html}, set innerHTML(v){this._html=String(v==null?'':v)},
    style:{setProperty(k,v){this[k]=String(v)},getPropertyValue(k){return this[k]||''}},
    get textContent(){return this._text}, set textContent(v){this._text=String(v==null?'':v)},
    addEventListener(t,fn){(this._l[t]=this._l[t]||[]).push(fn)},
    removeEventListener(){},
    dispatchEvent(ev){(this._l[ev&&ev.type]||[]).forEach(fn=>fn(ev));return true},
    appendChild(c){this.children.push(c);return c},
    insertAdjacentHTML(p,h){this._html+=h},
    getAttribute(k){return k in this._a?this._a[k]:null},
    setAttribute(k,v){this._a[k]=String(v)},
    removeAttribute(k){delete this._a[k]},
    closest(){return null},
    querySelector(){return el('div')},
    querySelectorAll(){return []},
    getContext(){return ctx2d()},
    getBoundingClientRect(){return {left:0,top:0,width:960,height:600}},
    focus(){},blur(){},click(){},remove(){},scrollTo(){},
    get firstChild(){return this.children[0]||null}
  };
  return e;
}

function buildEnv(){
  const byId={},bySel={};
  const doc={
    title:'',documentElement:el('html'),head:el('head'),body:el('body'),
    getElementById(id){return byId[id]||(byId[id]=el(id))},
    querySelector(sel){
      if(bySel[sel])return bySel[sel];
      const m=/^#([\w-]+)$/.exec(sel);
      const e=m?doc.getElementById(m[1]):el('div');
      bySel[sel]=e; return e;
    },
    querySelectorAll(){return []},
    createElement(t){return el(t)},
    addEventListener(){}
  };
  const store={};
  const calls=[];
  let nextReply=null;
  const clock={t:0};   // 可控时钟：插值测试要能把时间推进到两帧样本之间
  const win={
    document:doc,location:{search:'',hash:'',href:'http://x/duel.html'},
    localStorage:{getItem:k=>(k in store?store[k]:null),setItem:(k,v)=>{store[k]=String(v)},removeItem:k=>{delete store[k]}},
    addEventListener(){},removeEventListener(){},
    requestAnimationFrame(){return 0},cancelAnimationFrame(){},
    setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},console,
    performance:{now:()=>clock.t},
    getComputedStyle:()=>({getPropertyValue:()=>''}),
    URLSearchParams,
    innerWidth:1280,innerHeight:900,devicePixelRatio:1,
    fetch:(url,opt)=>{
      calls.push({url:String(url),opt:opt||{},body:opt&&opt.body?JSON.parse(opt.body):null});
      const j=nextReply||{ok:true,slot:0,round:1,shotSeq:0,players:[],shots:[]};
      return Promise.resolve({ok:true,status:200,json:()=>Promise.resolve(j)});
    }
  };
  win.window=win; win.globalThis=win;
  win.__setReply=j=>{nextReply=j};
  win.__calls=calls;
  win.__clock=clock;
  return {win,doc,store,byId,calls};
}

const env=buildEnv();
let loadErr=null;
try{
  vm.createContext(env.win);
  vm.runInContext(code,env.win,{filename:'duel.html'});
}catch(e){ loadErr=e; }
check('脚本加载无异常', !loadErr, loadErr && (loadErr.message+' @ '+(loadErr.stack||'').split('\n')[1]));
if(loadErr){ console.log('\n===== 通过 '+pass+' / 失败 '+fail+' ====='); process.exit(1); }

const D=vm.runInContext('globalThis.__duel',env.win);
check('核心状态已导出（可被测试驱动）', !!(D&&D.G&&D.players&&D.netApply&&D.netStart));
if(!D){ console.log('\n===== 通过 '+pass+' / 失败 '+fail+' ====='); process.exit(1); }
const {G,players,NET}=D;
const slotOf=s=>players.find(p=>p.slot===s);

console.log('\n[1] 出生点与本地双人');
check('本地默认两个座位', G.slots.length===2 && G.slots[0]===0 && G.slots[1]===1, JSON.stringify(G.slots));
check('两个座位各有飞机', players.length===2, 'n='+players.length);
check('本地双人不带联机标记', players.every(p=>p.remote===false));
check('本地模式不联网', NET.on===false);

console.log('\n[2] 联机：座位与远端机体');
D.netStart('abcd','甲');
check('房间码转成大写', NET.code==='ABCD', NET.code);
check('联机开关打开', NET.on===true);
check('自己的名字记下了', NET.name==='甲', NET.name);
check('开局先建了本地两个座位', players.length===2, 'n='+players.length);

env.win.__setReply({ok:true,slot:0,round:1,shotSeq:0,
  players:[{slot:0,name:'甲',x:100,y:200,ang:0,hp:100,wins:0,dead:false},
           {slot:1,name:'乙',x:800,y:500,ang:3,hp:100,wins:0,dead:false}]});
D.netApply(env.win.__setReply&&{ok:true,slot:0,round:1,shotSeq:0,
  players:[{slot:0,name:'甲',x:100,y:200,ang:0,hp:100,wins:0,dead:false},
           {slot:1,name:'乙',x:800,y:500,ang:3,hp:100,wins:0,dead:false}]});
check('按服务端名单重建了座位', players.length===2 && players.map(p=>p.slot).join(',')==='0,1',
  players.map(p=>p.slot).join(','));
check('自己不是 remote', slotOf(0)&&slotOf(0).remote===false);
check('别人是 remote', slotOf(1)&&slotOf(1).remote===true, JSON.stringify(slotOf(1)&&slotOf(1).remote));
check('远端位置进了插值缓冲（不再收到就瞬移）',
  NET.buf[1] && NET.buf[1].length===1 && NET.buf[1][0].x===800 && NET.buf[1][0].y===500,
  JSON.stringify(NET.buf[1]));
check('远端朝向也在样本里', !!(NET.buf[1] && NET.buf[1][0].ang===3), JSON.stringify(NET.buf[1]));
check('自己固定用 WASD（不随机位变）', JSON.stringify(slotOf(0).keys)===JSON.stringify(D.KIT[0]),
  JSON.stringify(slotOf(0).keys));

console.log('\n[3] 联机：血量以本地为准（别被服务端旧值覆盖）');
slotOf(0).hp=40;                                  // 本地刚吃了伤害
D.netApply({ok:true,slot:0,round:1,shotSeq:0,
  players:[{slot:0,name:'甲',x:100,y:200,ang:0,hp:100,wins:0,dead:false},
           {slot:1,name:'乙',x:800,y:500,ang:3,hp:70,wins:0,dead:false}],shots:[]});
check('★ 自己的血量不会被服务端上一帧的旧值退回', slotOf(0).hp===40, 'hp='+slotOf(0).hp);
check('远端血量按服务端的走', slotOf(1).hp===70, 'hp='+slotOf(1).hp);
check('★ 名字要同步过来（联机弹窗让填名字，别填了没用）',
  slotOf(1).name==='乙' && slotOf(0).name==='甲', slotOf(0).name+'/'+slotOf(1).name);
check('远端阵亡标记生效', (()=>{ D.netApply({ok:true,slot:0,round:1,shotSeq:0,
  players:[{slot:0,name:'甲',x:1,y:1,ang:0,hp:40,wins:0,dead:false},
           {slot:1,name:'乙',x:2,y:2,ang:0,hp:0,wins:0,dead:true}],shots:[]});
  return slotOf(1).alive===false; })());

console.log('\n[4] 联机：射击只报事件，各端本地复现');
const before=D.bullets.length;
D.netApply({ok:true,slot:0,round:1,shotSeq:5,
  players:[{slot:0,name:'甲',x:1,y:1,ang:0,hp:40,wins:0,dead:false},
           {slot:1,name:'乙',x:2,y:2,ang:0,hp:0,wins:0,dead:true}],
  shots:[{id:1,slot:1,x:300,y:300,ang:1.5}]});
check('收到远端射击后本地多了一发子弹', D.bullets.length===before+1, D.bullets.length+' vs '+before);
check('这一发归属开枪的人', D.bullets[D.bullets.length-1].owner===1, D.bullets[D.bullets.length-1].owner);
check('since 跟到最新', NET.since===5, NET.since);

console.log('\n[5] 联机：局数由服务端下发');
G.slots=[0,1];
D.netApply({ok:true,slot:0,round:2,shotSeq:5,
  players:[{slot:0,name:'甲',x:1,y:1,ang:0,hp:100,wins:1,dead:false},
           {slot:1,name:'乙',x:2,y:2,ang:0,hp:100,wins:0,dead:false}],shots:[]});
check('round 跟着服务端走', NET.round===2 && G.round===2, NET.round+'/'+G.round);
check('胜场跟着服务端走', slotOf(0).wins===1, 'wins='+slotOf(0).wins);
check('新一局把双方复活', slotOf(1).alive===true, JSON.stringify(slotOf(1).alive));

console.log('\n[6] 联机：自己发出去的子弹要报给服务器');
NET.out.length=0;
D.addBullet(slotOf(0));
check('自己开火会进上报队列', NET.out.length===1, JSON.stringify(NET.out));
check('上报的是「谁在哪儿朝哪开」而不是子弹轨迹',
  NET.out[0] && typeof NET.out[0].x==='number' && typeof NET.out[0].ang==='number' &&
  NET.out[0].vx===undefined, JSON.stringify(NET.out[0]));
const out2=0;
D.addBullet(slotOf(1));
check('远端机体本地开火不会重复上报', NET.out.length===1, JSON.stringify(NET.out));

console.log('\n[7] 联机时本地不自己判胜负');
const winsBefore=players.map(p=>p.wins).join(',');
slotOf(1).alive=false;                             // 制造「只剩我活着」
D.update(1/60);
check('本地不会因为只剩自己就给分', players.map(p=>p.wins).join(',')===winsBefore,
  players.map(p=>p.wins).join(',')+' vs '+winsBefore);
check('也不会自己跳进回合结束状态', G.state!=='roundover', G.state);

console.log('\n[8] 断线提示');
D.netStop('房间不可用');
check('断开后关掉联机', NET.on===false);
check('断开原因写在状态栏上', String(env.byId['net'].textContent).indexOf('房间不可用')>=0,
  env.byId['net'].textContent);

console.log('\n[9] 带 ?room= 打开页面必须能起来');
/* 唯一真实的联机入口就是「页面带 ?room= 参数」。曾经 NET 是 const 且声明在启动代码之后，
   求值时抛暂时性死区错误，整个脚本死掉 —— 手动调 netStart() 的测试完全绕开了这条路径。 */
const env2 = buildEnv();
env2.win.location.search = '?room=abcd&n=%E7%94%B2';
let err2 = null;
try {
  vm.createContext(env2.win);
  vm.runInContext(code, env2.win, { filename: 'duel.html?room' });
} catch (e) { err2 = e; }
check('★ 带房间参数加载脚本不抛错（TDZ 死区回归）', !err2,
  err2 && (err2.name + ': ' + err2.message + ' @ ' + String(err2.stack || '').split('\n')[1]));
if (!err2) {
  const D2 = vm.runInContext('globalThis.__duel', env2.win);
  check('脚本完整跑完（导出了 __duel）', !!D2);
  check('自动进了房', !!(D2 && D2.NET.on === true), D2 && String(D2.NET.on));
  check('房间码转成大写', !!(D2 && D2.NET.code === 'ABCD'), D2 && D2.NET.code);
  check('名字从 URL 解码后带进来', !!(D2 && D2.NET.name === '甲'), D2 && D2.NET.name);
  check('开局直接进倒计时（不用再点开始）', !!(D2 && D2.G.state === 'countdown'), D2 && D2.G.state);
}

console.log('\n[10] 远端飞机要插值，不能收到就瞬移');
/* 曾经是 p.x=sp.x 直接照抄，实测 79% 的帧位置不变、单帧最多跳 396px，肉眼一卡一卡 */
const RF=(slot,x,y,ang)=>({ok:true,slot:0,round:1,shotSeq:0,
  players:[{slot:0,name:'甲',x:0,y:0,ang:0,hp:100,wins:0,dead:false},
           {slot:slot,name:'乙',x:x,y:y,ang:ang,hp:100,wins:0,dead:false}],shots:[]});
env.win.__clock.t=1000;
NET.buf={};
D.netApply(RF(1,100,100,0));
check('第一帧只进缓冲，飞机还停在原地（不瞬移）', NET.buf[1].length===1 && slotOf(1).x!==100,
  'buf='+NET.buf[1].length+' x='+slotOf(1).x);
env.win.__clock.t=1066;
D.netApply(RF(1,200,300,0));
check('两帧样本都收下了', NET.buf[1].length===2, 'buf='+NET.buf[1].length);

/* 回看窗口 110ms：墙钟 1140 时渲染的是 1030，正好落在 1000~1066 之间 */
env.win.__clock.t=1140;
D.netInterp();
const ix=slotOf(1).x, iy=slotOf(1).y;
check('★ 插在前后两帧之间（而不是停在某一帧上）', ix>100 && ix<200, 'x='+ix.toFixed(1));
check('★ y 也跟着插值', iy>100 && iy<300, 'y='+iy.toFixed(1));
check('插值比例与时差一致（按自适应回看窗口算）', (()=>{
  const k=(1140-D.netDelay()-1000)/66;
  return Math.abs(ix-(100+100*k))<0.5;
})(), 'x='+ix.toFixed(2)+' delay='+D.netDelay());

env.win.__clock.t=1200;
D.netInterp();
check('时间往前推，位置继续前进（不是卡住再跳）', slotOf(1).x>ix,
  slotOf(1).x.toFixed(1)+' > '+ix.toFixed(1));

env.win.__clock.t=9000;
D.netInterp();
const ex1=slotOf(1).x, ey1=slotOf(1).y;
env.win.__clock.t=30000;
D.netInterp();
check('长时间没帧时按最后速度外推，但有上限（不会一路飘出场地）',
  ex1>200 && ex1<200+150, 'x='+ex1.toFixed(1));
check('外推到位后就定住不再增长（不是无限往前冲）',
  slotOf(1).x===ex1 && slotOf(1).y===ey1,
  ex1.toFixed(1)+','+ey1.toFixed(1)+' -> '+slotOf(1).x.toFixed(1)+','+slotOf(1).y.toFixed(1));

check('重复帧被丢掉（轮询相位错开时不会白占缓冲）', (()=>{
  const n=NET.buf[1].length;
  D.netApply(RF(1,200,300,0));
  D.netApply(RF(1,200,300,0));
  return NET.buf[1].length===n;
})(), JSON.stringify(NET.buf[1]));

console.log('\n[11] 手机 / 平板的触屏按键');
const env3=buildEnv();
env3.win.ontouchstart=null;                    // 让 TOUCH 检测为真
let err3=null;
try{ vm.createContext(env3.win); vm.runInContext(code,env3.win,{filename:'duel.html touch'}); }
catch(e){ err3=e; }
check('触屏环境下脚本照常加载（别又踩死区）', !err3, err3&&(err3.name+': '+err3.message));
if(!err3){
  const D3=vm.runInContext('globalThis.__duel',env3.win);
  check('识别为触屏设备', D3.TOUCH===true, String(D3.TOUCH));
  check('给 html 打了 touch 标记（CSS 靠它显示按键）',
    env3.doc.documentElement.classList.contains('touch'));
  const ph=env3.byId['pads'].innerHTML;
  check('本地双人出两副方向盘', (ph.match(/class="pad /g)||[]).length===2, ph.slice(0,140));
  const segs=ph.split('<div class="pad ');
  const topSeg=segs.filter(s=>s.indexOf('top')===0)[0]||'';
  const botSeg=segs.filter(s=>s.indexOf('bottom')===0)[0]||'';
  check('P1 那副是摇杆 + 空格开火', /class="stick"/.test(botSeg) && /data-code="Space"/.test(botSeg),
    botSeg.slice(0,240));
  check('P2 那副是摇杆 + 斜杠开火（用他那架飞机真正在听的键位）',
    /class="stick"/.test(topSeg) && /data-code="Slash"/.test(topSeg), topSeg.slice(0,240));
  check('摇杆是圆的（圆形才没有「按不住的斜向」）',
    fs.readFileSync(HTML,'utf8').indexOf('.stick{position:relative;width:calc(var(--pk)*2.6)')>=0);

  /* 八向映射：这是把四向换成摇杆的全部意义 */
  const K0=D3.KIT[0], K1=D3.KIT[1], R=70;
  const set=(k,x,y)=>D3.stickKeys(k,x,y,R).slice().sort().join(',');
  check('推向右 → 只按右', set(K0,R,0)===[K0.right].sort().join(','), set(K0,R,0));
  check('推向上 → 只按上', set(K0,0,-R)===[K0.up].sort().join(','), set(K0,0,-R));
  check('★ 推向右下 → 同时按右和下（四个方向键做不到的斜向）',
    set(K0,R*0.7,R*0.7)===[K0.right,K0.down].sort().join(','), set(K0,R*0.7,R*0.7));
  check('推向左上 → 同时按左和上',
    set(K0,-R*0.7,-R*0.7)===[K0.left,K0.up].sort().join(','), set(K0,-R*0.7,-R*0.7));
  check('死区内不动（手指微抖不该判出方向）',
    D3.stickKeys(K0,3,3,R).length===0, JSON.stringify(D3.stickKeys(K0,3,3,R)));
  check('★ 八个扇区各自都出到正确方向（八向齐全）', (()=>{
    const exp=[[K0.right],[K0.right,K0.down],[K0.down],[K0.down,K0.left],
               [K0.left],[K0.left,K0.up],[K0.up],[K0.up,K0.right]];
    for(let i=0;i<8;i++){
      const a=i*Math.PI/4;
      const got=D3.stickKeys(K0,Math.cos(a)*R,Math.sin(a)*R,R).slice().sort().join(',');
      if(got!==exp[i].slice().sort().join(','))return false;
    }
    return true;
  })());
  check('P2 那套键位（方向键）也照样出八向',
    set(K1,R,0)===[K1.right].sort().join(',') && set(K1,R*0.7,R*0.7)===[K1.right,K1.down].sort().join(','),
    set(K1,R,0)+' / '+set(K1,R*0.7,R*0.7));
  check('摇杆按绝对方向算，两端不用镜像（换方向时旧键要松开）', (()=>{
    D3.padApply(0,[K0.up]);
    if(!D3.held.has(K0.up))return false;
    D3.padApply(0,[K0.right]);                     // 手指从「上」滑到「右」
    if(D3.held.has(K0.up)||!D3.held.has(K0.right))return false;
    D3.padApply(0,[]);                             // 回中
    return !D3.held.has(K0.right);
  })(), Array.from(D3.held).join(','));
  check('下副给 P1、上副给 P2（P2 那副整体转 180°，方向感才对）',
    /pad bottom/.test(ph) && /pad top/.test(ph));
  D3.players[1].remote=true;                   // 联机时对方是远端
  D3.buildPads();
  check('远端玩家不给他出按键（触屏只管自己那架）',
    (env3.byId['pads'].innerHTML.match(/class="pad /g)||[]).length===1,
    env3.byId['pads'].innerHTML.slice(0,140));
  check('按键样式里有 touch-action:none（不然拖动会滚页面）',
    fs.readFileSync(HTML,'utf8').indexOf('touch-action:none;user-select:none')>=0);

  /* 之前这条只测了过滤逻辑，没测「什么时候调用」——
     真机上表现为：联机进房后仍然出两副按键，上面那副是给对手的死按键。 */
  D3.netStart('ABCD','甲');
  D3.netApply({ok:true,slot:0,round:1,shotSeq:0,
    players:[{slot:0,name:'甲',x:1,y:1,ang:0,hp:100,wins:0,dead:false},
             {slot:1,name:'乙',x:2,y:2,ang:0,hp:100,wins:0,dead:false}],shots:[]});
  check('★ 联机进房后只剩自己那副按键（不能给对手也来一副死按键）',
    (env3.byId['pads'].innerHTML.match(/class="pad /g)||[]).length===1,
    env3.byId['pads'].innerHTML.slice(0,160));

  /* AI 的 remote 也是 false，只按 remote 判会给每架 AI 都做一副 —— PvE 里就冒出 P2 按键 */
  D3.startPve(3);
  check('★ 闯关里也只出自己那副按键（不给 AI 出按键，更不该冒出 P2）',
    (env3.byId['pads'].innerHTML.match(/class="pad /g)||[]).length===1 &&
    env3.byId['pads'].innerHTML.indexOf('pad top')<0,
    env3.byId['pads'].innerHTML.slice(0,200));
  check('闯关时那副按键用的仍是自己飞机的键位',
    /class="pk fire" data-code="Space"/.test(env3.byId['pads'].innerHTML),
    env3.byId['pads'].innerHTML.slice(0,200));
  D3.startMatch();   // 退出闯关，别把 G.pve 留给下面那段联机测试（否则 1 号位会被标成 AI）

  /* 联机分到 1 号位时：一台设备只有一个人，按键要在下面、不镜像，
     而且要发自己飞机真正在听的 WASD（自机联机时固定 WASD，不能按座位号发方向键） */
  D3.players.length=0;
  D3.netApply({ok:true,slot:1,round:1,shotSeq:0,
    players:[{slot:0,name:'甲',x:1,y:1,ang:0,hp:100,wins:0,dead:false},
             {slot:1,name:'乙',x:2,y:2,ang:0,hp:100,wins:0,dead:false}],shots:[]});
  const oh=env3.byId['pads'].innerHTML;
  check('联机分到 1 号位时按键仍放下面（一台设备就一个人）', oh.indexOf('pad bottom')>=0, oh.slice(0,160));
  check('★ 联机时火键必须发自己飞机在听的那套键（按座位号猜的话按了没反应）',
    /class="pk fire" data-code="Space"/.test(oh), oh.slice(0,240));

  /* 真机上表现为：P2 那副按键压在顶栏上，「返回」和标题整块看不见（顶栏重叠 15910 px²） */
  env3.doc.querySelector('header').offsetHeight=47;
  D3.resize();
  check('★ 顶栏高度写进 --hdr（按键贴在它下面，不再盖住返回和标题）',
    env3.doc.documentElement.style.getPropertyValue('--hdr')==='47px',
    env3.doc.documentElement.style.getPropertyValue('--hdr'));
  check('上面那副按键的定位确实用了 --hdr',
    fs.readFileSync(HTML,'utf8').indexOf('top:calc(var(--hdr')>=0);
  /* P2 从对面看屏幕左右是反的，所以要横向翻转，否则他看到的是「开火在左、摇杆在右」 */
  check('★ P2 那副横向翻转（让他看到的也是摇杆在左、开火在右）',
    /\.pad\.top\{[^}]*flex-direction:row-reverse/.test(fs.readFileSync(HTML,'utf8')),
    (fs.readFileSync(HTML,'utf8').match(/\.pad\.top\{[^}]*\}/)||[])[0]);
  check('翻转只加在 P2 那副上，P1 不受影响',
    !/\.pad\.bottom\{[^}]*row-reverse/.test(fs.readFileSync(HTML,'utf8')));

  /* 触屏上 pointer 会被隐式捕获到按下的按钮，手指滑出去 pointerleave 不一定触发，
     方向键会卡住不放。window 上挂了兜底松开（pointerup / pointercancel）。 */
  const src=fs.readFileSync(HTML,'utf8');
  check('window 上挂了抬手兜底', /window\.addEventListener\('pointerup',e=>padRelease/.test(src) &&
    /window\.addEventListener\('pointercancel',e=>padRelease/.test(src));
  let removed=null;
  D3.padDown[7]={getAttribute:()=>'KeyW',classList:{remove:c=>{removed=c}}};
  D3.held.add('KeyW');
  D3.padRelease(7);
  check('★ 在别处抬手也能把卡住的方向键松开',
    !D3.held.has('KeyW') && !(7 in D3.padDown) && removed==='on', 'held='+Array.from(D3.held));
  check('按键够大，拇指点得准（≥48px）',
    /--pk:54px/.test(src), (src.match(/--pk:\d+px/)||[])[0]);
  check('矮屏（横屏手机）时按键缩小，给场地留地方',
    fs.readFileSync(HTML,'utf8').indexOf('@media (max-height:560px)')>=0);
  /* 矮屏上 main 默认撑满后垂直居中，会把画布顶到下面那副按键底下 */
  check('矮屏改用顶部对齐，画布落在按键上方',
    fs.readFileSync(HTML,'utf8').indexOf('main{align-items:flex-start;padding:8px 0}')>=0);
}

console.log('\n[12] 联机优化：自适应回看 / 断档外推 / 后台降频');
NET.ping=0;
check('回看窗口有下限（网再快也留够缓冲）', D.netDelay()===90, String(D.netDelay()));
NET.ping=40;
check('延迟变大时回看窗口跟着变大', D.netDelay()>90, String(D.netDelay()));
NET.ping=999;
check('回看窗口有上限（别越看越迟钝）', D.netDelay()===220, String(D.netDelay()));
NET.ping=0;

/* 断档外推：对方这一会儿没发帧，飞机要按最后速度继续走，而不是冻住再猛跳 */
env.win.__clock.t=5000; NET.buf={};
D.netApply(RF(1,100,100,0));
env.win.__clock.t=5066;
D.netApply(RF(1,200,100,0));
env.win.__clock.t=5300;                        // 远超过最后一帧，缓冲已断档
D.netInterp();
check('★ 断档时按最后速度外推（不再原地冻住）', slotOf(1).x>200, 'x='+slotOf(1).x.toFixed(1));
/* 上限是 90ms 的时间量，换算成距离要乘速度：这里 100px/66ms → 90ms 约 136px */
check('外推有上限（90ms 的量），不会一路飘出去',
  slotOf(1).x<=200+(100/66)*90+2, 'x='+slotOf(1).x.toFixed(1));

/* 站着不动的人不能被外推跑偏：重复帧只更新时间戳 */
env.win.__clock.t=6000; NET.buf={};
D.netApply(RF(1,500,500,0));
env.win.__clock.t=6100;
D.netApply(RF(1,500,500,0));                   // 人没动
env.win.__clock.t=6800;
D.netInterp();
check('★ 站着不动的人不会被外推飘走', slotOf(1).x===500 && slotOf(1).y===500,
  slotOf(1).x+','+slotOf(1).y);

console.log('\n[14] 联机：道具以服务端为准');
NET.on=true;   // 第 [8] 节测断线时关了联机开关，这里要打开才走联机分支
D.powerups.length=0; NET.took=null;
const RPU=(list)=>({ok:true,slot:0,round:20,shotSeq:0,over:null,powerups:list,
  players:[{slot:0,name:'甲',x:100,y:100,ang:0,hp:50,wins:0,dead:false},
           {slot:1,name:'乙',x:800,y:500,ang:0,hp:50,wins:0,dead:false}],shots:[]});
D.netApply(RPU([{id:1,x:200,y:200,type:'rapid',life:12},{id:2,x:300,y:300,type:'heal',life:11}]));
check('服道具按服务端下发（两端才会看到同一份）', D.powerups.length===2, 'n='+D.powerups.length);
check('id / 位置 / 类型都跟着服务端',
  D.powerups[0].id===1 && D.powerups[0].x===200 && D.powerups[0].type==='rapid',
  JSON.stringify(D.powerups[0]));
check('服务端没有的道具本地要删掉', (()=>{
  D.netApply(RPU([{id:2,x:300,y:300,type:'heal',life:11}]));
  return D.powerups.length===1 && D.powerups[0].id===2;
})(), JSON.stringify(D.powerups.map(u=>u.id)));

console.log('\n[15] 联机：自己吃到才上报，别人的不吃我的');
D.powerups.length=0; NET.took=null;
D.netApply(RPU([{id:9,x:100,y:100,type:'rapid',life:12}]));
const me0=slotOf(0);
me0.rapid=0; me0.alive=true; me0.x=100; me0.y=100;
D.stepPowerups(1/60);
check('★ 碰到就吃到了，效果生效', me0.rapid>0, 'rapid='+me0.rapid);
check('★ 并上报给服务端（不然两端道具不同步）', NET.took===9, String(NET.took));
check('本地立刻移除，不等下一次同步', D.powerups.length===0, 'n='+D.powerups.length);

/* 远端玩家碰到道具：不该由我这边结算，也不该吃掉我的上报 */
D.powerups.length=0; NET.took=null;
D.netApply(RPU([{id:10,x:800,y:500,type:'heal',life:12}]));
const me1=slotOf(0), other=slotOf(1);
me1.hp=50; other.hp=50;
D.stepPowerups(1/60);
check('别人的飞机碰到道具不由我结算', other.hp===50, 'hp='+other.hp);
check('也不会替别人上报', NET.took===null, String(NET.took));

console.log('\n[16] 联机时不在本地生成道具（否则两端各掉各的）');
D.powerups.length=0;
for(let i=0;i<600;i++) D.stepPowerups(1/60);   // 推 10 秒
check('★ 联机时本地一帧都不生成道具', D.powerups.length===0, 'n='+D.powerups.length);

console.log('\n[13] 联机：赢满整场要出获胜画面');
NET.on=true;   // 第 [8] 节测断线时把它关了，这里要重新打开才走联机分支
const ROOMJ=(over,round)=>({ok:true,slot:0,round:round,shotSeq:0,over:over,
  players:[{slot:0,name:'甲',x:1,y:1,ang:0,hp:100,wins:over===null?0:5,dead:false},
           {slot:1,name:'乙',x:2,y:2,ang:0,hp:0,wins:0,dead:true}],shots:[]});
D.netApply(ROOMJ(0,9));
check('★ 服务端宣布获胜 → 弹出获胜画面', G.state==='matchover', G.state);
check('记住赢家座位', G.winner===0, String(G.winner));
check('NET 也记下获胜状态', NET.over===0, String(NET.over));
check('获胜画面里写的是赢家的名字',
  String(env.byId['veil'].innerHTML).indexOf('甲')>=0, env.byId['veil'].innerHTML.slice(0,160));

/* 点「再来一局」：联机不能自己重开，得请服务端清胜场 */
NET.restart=false;
/* 假的 closest 不能按选择器字符串判：代码里的选择器改成 '#btnGo,.lv' 之后就再也匹配不上了 */
env.byId['veil'].dispatchEvent({type:'click',target:{closest:()=>({})}});
check('★ 联机点「再来一局」是去请服务端重开（不是本地自己 startMatch）',
  NET.restart===true, String(NET.restart));

/* 服务端清空胜负并开新的一场：客户端要跟着回到倒计时 */
D.netApply(ROOMJ(null,10));
check('服务端重开后回到倒计时', G.state==='countdown', G.state);
check('获胜状态清掉', NET.over===null, String(NET.over));
check('胜场清零', players.every(p=>p.wins===0), JSON.stringify(players.map(p=>p.wins)));

console.log('\n[17] 闯关（PvE）：四关 + AI');
check('★ 一共四关（第 4 关是 BOSS）', D.LEVELS.length===4, 'n='+D.LEVELS.length);
G.state='menu'; D.renderVeil();
check('菜单把第 4 关明确标成 BOSS', env.byId['veil'].innerHTML.includes('data-lv="4">BOSS</button>'));
check('黑白主题的辅助文字对比度有保障', D.PAL.light.mut==='#6a6c84' && D.PAL.dark.mut==='#8f91ad',
  D.PAL.light.mut+'/'+D.PAL.dark.mut);
check('关卡难度递增（敌机越来越多）',
  D.LEVELS[0].bots===1 && D.LEVELS[1].bots===2 && D.LEVELS[2].bots===3,
  D.LEVELS.map(L=>L.bots).join(','));
check('AI 一关比一关准、射得也更快',
  D.LEVELS[0].aim>D.LEVELS[1].aim && D.LEVELS[1].aim>D.LEVELS[2].aim &&
  D.LEVELS[0].weave>D.LEVELS[1].weave && D.LEVELS[1].weave>D.LEVELS[2].weave &&
  D.LEVELS[0].cd>D.LEVELS[1].cd && D.LEVELS[1].cd>D.LEVELS[2].cd, JSON.stringify(D.LEVELS));

const aiTimeBeforePause=D.getAiClock();
G.state='paused'; D.update(0.25);
check('★ 暂停时 AI 游戏时钟停住', D.getAiClock()===aiTimeBeforePause,
  aiTimeBeforePause+' -> '+D.getAiClock());
G.state='playing'; D.update(0.25);
check('恢复游戏后 AI 时钟按游戏时间推进', Math.abs(D.getAiClock()-aiTimeBeforePause-0.25)<1e-9,
  aiTimeBeforePause+' -> '+D.getAiClock());
G.state='paused';

NET.on=false;                       // 闯关是单机
D.startPve(1);
check('第 1 关：玩家 + 1 架 AI', players.length===2 && G.slots.join(',')==='0,1',
  players.length+' / '+G.slots.join(','));
check('1 号位是 AI，0 号位不是', players[0].bot===false && players[1].bot===true,
  players.map(p=>p.slot+':'+p.bot).join(' '));
check('AI 名字标成 AI（HUD 上看得出）', players[1].name==='AI', players[1].name);
check('闯关状态记下了', G.pve===1 && G.botCount===1, G.pve+'/'+G.botCount);

D.startPve(3);
check('第 3 关：玩家 + 3 架 AI', players.length===4, 'n='+players.length);
check('三架都是 AI', players.filter(p=>p.bot).length===3, players.map(p=>p.bot).join(','));

/* AI 标记必须在每回合重建飞机后重新打上，否则第二回合就是木头人 */
D.startRound();
check('★ 换回合后 AI 标记还在', players.filter(p=>p.bot).length===3 && players[1].name==='AI',
  players.map(p=>p.slot+':'+(p.bot?'AI':'人')).join(' '));

G.state='playing';
const bot=players[1], human=players[0];
human.x=300; human.y=530; human.alive=true;   // x=300 那条竖线没有障碍物
bot.x=300; bot.y=120; bot.alive=true; bot.input={x:0,y:0,fire:false};
G.sampleInput(bot);
check('★ AI 自己会算输入（不靠键盘）',
  Math.abs(bot.input.x)+Math.abs(bot.input.y)>0.5, JSON.stringify(bot.input));
check('★ 敌机在下方时 AI 朝下追', bot.input.y>0.3, 'y='+bot.input.y.toFixed(2));
check('输入是单位向量（不会越推越快）',
  Math.abs(Math.hypot(bot.input.x,bot.input.y)-1)<0.01, Math.hypot(bot.input.x,bot.input.y).toFixed(3));
check('★ 对准了才开火', bot.input.fire===true, String(bot.input.fire));

/* 看得见才开火：中央那块障碍物 (448,268,64,64) 正好挡在中间时不该开枪 */
check('★ 视线判定：隔着障碍物算看不见',
  D.losClear(480,100,480,450)===false, '挡住的路径却算通了');
check('视线判定：没挡着就算通', D.losClear(300,100,300,450)===true, '没挡却算堵住了');
check('线段与矩形相交判定正确',
  D.segRect(480,100,480,450,{x:448,y:268,w:64,h:64})===true &&
  D.segRect(300,100,300,450,{x:448,y:268,w:64,h:64})===false,
  'segRect 结果不对');

bot.x=480; bot.y=150; human.x=480; human.y=500;   // 中间隔着障碍物
G.sampleInput(bot);
check('★ 隔着障碍物 AI 不开火（不然全打在石头上）', bot.input.fire===false, String(bot.input.fire));
bot.x=300; bot.y=120; human.y=530;                 // 挪到没遮挡的那条通道
G.sampleInput(bot);
check('视线通了才开火', bot.input.fire===true, String(bot.input.fire));

/* 只留玩家和这一架活着，目标就不可能是别人（AI 会优先追更近的同伴，合成坐标不好保证） */
players.forEach(p=>{ p.alive=p.slot<2; });
/* 贴脸时 AI 侧后拉开，而机头继续瞄准目标。 */
human.x=300; human.y=530; bot.x=300; bot.y=500;   // 距离 30px：触发近身拉扯
G.sampleInput(bot);
check('★ 贴近目标时切换到拉扯，不再无脑冲脸', bot._tactic==='kite',
  bot._tactic+' / y='+bot.input.y.toFixed(2));

human.input={x:0,y:0,fire:false};           // 真人那架仍然读键盘
G.sampleInput(human);
check('真人那架不归 AI 管（没按键盘就不动）',
  human.input.x===0 && human.input.y===0 && human.input.fire===false, JSON.stringify(human.input));

G.state='playing';
players.forEach(p=>{ p.wins=0; p.alive=false; });
human.alive=true; human.wins=0;
D.update(1/60); D.update(2);   // 先 roundover，再判满 5 胜
check('赢满后进入结算', G.state==='matchover', G.state);
check('★ 闯关赢了自己：显示「第 3 关 通过」',
  String(env.byId['veil'].innerHTML).indexOf('第 3 关 通过')>=0,
  env.byId['veil'].innerHTML.slice(0,120));
check('闯关通关只增加一格，不会直接变成五格',human.wins===1,'wins='+human.wins);

D.startPve(3);
G.state='playing';                          // startPve 会进倒计时，直接推到 playing 才走胜负判定
players.forEach(p=>{ p.wins=0; p.alive=false; });
players[1].alive=true; players[1].wins=5;
D.update(1/60); D.update(2);
check('★ 闯关输了：显示「第 3 关 失败」',
  String(env.byId['veil'].innerHTML).indexOf('第 3 关 失败')>=0,
  env.byId['veil'].innerHTML.slice(0,120));

D.startMatch();
check('回到同屏双人时 AI 清空',
  players.length===2 && players.every(p=>!p.bot) && G.pve===0, players.map(p=>p.bot).join(','));

console.log('\n[18] BOSS 关「大肥鱼」');
check('★ 第 4 关存在、只有 1 架、标了 boss',
  !!D.LEVELS[3] && D.LEVELS[3].bots===1 && D.LEVELS[3].boss===true, JSON.stringify(D.LEVELS[3]));
check('闯关提供四张不同的可选地图', D.MAPS.length===4&&D.MAPS.every(m=>m.length>=5)&&D.MAP_NAMES.length===4,
  D.MAPS.map(m=>m.length).join(','));
NET.on=false;
D.startPve(4);
check('★ startPve(4)：1 号位是 BOSS，名字/三倍血/体型都对', (()=>{
  const b=players[1];
  return b.boss===true && b.name==='大肥鱼' && b.hp===300 && b.hp===D.HP_MAX*3 &&
         b.maxHp===D.HP_MAX*3 && b.r===D.BOSS_R && b.r>13;
})(), JSON.stringify(players.map(p=>[p.slot,p.name,p.hp,p.r,!!p.boss])));
check('BOSS 也走 AI 那条输入通路（bot=true，触屏不给他出按键）',
  players[1].bot===true && players[0].bot===false && !players[0].boss);
check('大肥鱼的常规移速设为普通飞机的 75%',
  players[1].speedMul===0.75 && players[0].speedMul===1,
  players[1].speedMul+'/'+players[0].speedMul);
const speedFish=players[1], speedHuman=players[0];
for(const p of [speedFish,speedHuman]){
  p.x=p===speedFish?100:500; p.y=520; p.vx=0; p.vy=0; p.input={x:1,y:0,fire:false};
  for(let i=0;i<60;i++) D.movePlane(p,1/60);
}
check('大肥鱼实际常规移速为普通飞机的 75%',
  Math.abs(Math.hypot(speedFish.vx,speedFish.vy)/Math.hypot(speedHuman.vx,speedHuman.vy)-0.75)<0.002,
  Math.hypot(speedFish.vx,speedFish.vy).toFixed(2)+' / '+Math.hypot(speedHuman.vx,speedHuman.vy).toFixed(2)+
  ' (mul '+speedFish.speedMul+'/'+speedHuman.speedMul+')');
check('普通飞机移速仍为基准速度',
  Math.hypot(speedHuman.vx,speedHuman.vy)>D.VMAX*0.7,
  Math.hypot(speedHuman.vx,speedHuman.vy).toFixed(2));
/* 每回合都重建飞机，标记和血量必须在 resetPlayers 里重新打上 */
D.startRound();
check('★ 换回合后 BOSS 标记、血量、体型都还在',
  players[1].boss===true && players[1].hp===300 && players[1].r===D.BOSS_R &&
  players[1].name==='大肥鱼' && players[1].charge && players[1].charge.state==='roam',
  JSON.stringify([players[1].hp,players[1].r,players[1].name]));
check('★ 画鱼不抛异常（canvas 桩下真跑一遍）', (()=>{
  try{ D.drawFish(players[1]); D.draw(); }catch(e){ return false; }
  return true;
})());
check('★ 蓄力预警的虚线路径也画得出来（朝 0 / π/2 / π 都不炸）', (()=>{
  const b=players[1];
  if(!b.charge) b.charge={state:'roam'};   // 老代码没有这个状态，别把套件抛崩
  const st=b.charge.state;
  b.charge.state='windup';
  try{ b.facing=0; D.draw(); b.facing=Math.PI/2; D.draw(); b.facing=Math.PI; D.draw(); }
  catch(e){ b.charge.state=st; return false; }
  b.charge.state=st; return true;
})());
const lockFish=players[1], lockHuman=players[0];
G.state='playing';
lockFish.x=700; lockFish.y=300; lockFish.facing=Math.PI;
lockHuman.x=300; lockHuman.y=300; lockHuman.vx=0; lockHuman.vy=0;
lockFish.charge.state='roam'; lockFish.charge.t=0.01;
D.bossBrain(lockFish,0.02); G.sampleInput(lockFish);
const lockedAim=lockFish.charge.aim;
lockHuman.x=700; lockHuman.y=80;                 // 预警期间目标换位置
D.bossBrain(lockFish,0.1); G.sampleInput(lockFish);
check('大肥鱼预备冲撞后不再跟踪玩家转向',
  lockFish.charge.state==='windup' && Math.abs(lockFish.facing-lockedAim)<1e-9,
  lockFish.charge.state+' / '+lockFish.facing.toFixed(3)+' / '+lockedAim.toFixed(3));
lockFish.charge.t=0.01; D.bossBrain(lockFish,0.02);
check('冲撞方向沿预警时锁定的方向发出',
  lockFish.charge.state==='dash' && Math.abs(lockFish.charge.dx-Math.cos(lockedAim))<1e-9 &&
  Math.abs(lockFish.charge.dy-Math.sin(lockedAim))<1e-9,
  lockFish.charge.dx.toFixed(3)+','+lockFish.charge.dy.toFixed(3));

console.log('\n[19] BOSS 子弹：双倍伤害、更大更粗');
D.startPve(4); G.state='playing';
const me=players[0], bos=players[1];
me.x=100; me.y=100; me.facing=0; me.rapid=0;
bos.x=100; bos.y=200; bos.facing=0; bos.rapid=0;
D.bullets.length=0;
D.addBullet(me); D.addBullet(bos);
check('普通弹：伤害 DMG、半径 3.2', D.bullets[0].dmg===D.DMG && D.bullets[0].r===3.2,
  JSON.stringify(D.bullets[0]));
check('★ BOSS 弹伤害是普通的两倍', D.bullets[1].dmg===D.DMG*2, 'dmg='+D.bullets[1].dmg);
check('BOSS 弹半径更大（约 5.5）', D.bullets[1].r===D.BOSS_BR && D.bullets[1].r>D.bullets[0].r,
  'r='+D.bullets[1].r);
check('枪口按体型往前挪（不然大身子会挡住自己的弹）',
  (D.bullets[1].x-bos.x)>(D.bullets[0].x-me.x),
  (D.bullets[1].x-bos.x)+' vs '+(D.bullets[0].x-me.x));
/* 挨一发 BOSS 弹掉 20 而不是 10：stepBullets 必须读子弹自带的伤害 */
const hitByDmg=(dmg)=>{
  D.bullets.length=0;
  me.hp=100; me.alive=true; me.x=400; me.y=300; me.vx=0; me.vy=0;
  const b={x:390,y:300,vx:0,vy:0,owner:1,r:D.BOSS_BR,life:1};
  if(dmg!=null) b.dmg=dmg;
  D.bullets.push(b);
  D.stepBullets(1/60);
  return me.hp;
};
check('★ 挨一发 BOSS 弹掉 20（读子弹自带的 dmg，不是写死 10）',
  hitByDmg(D.BOSS_DMG)===80, 'hp='+hitByDmg(D.BOSS_DMG));
check('没写 dmg 的弹仍按 DMG 结算（老子弹 / 联机复现的弹不受影响）',
  hitByDmg(null)===90, 'hp='+hitByDmg(null));

console.log('\n[20] BOSS 冲撞：路径伤害 / 每次只吃一次 / 绝不卡墙');
D.startPve(4); G.state='playing';
const fish=players[1], prey=players[0];
/* 老代码没有 charge 这个状态：补一个空壳，让后面这些断言「失败」而不是把整个套件抛崩 */
if(!fish.charge) fish.charge={state:'roam',t:0,dist:0,dx:1,dy:0,hit:{}};
prey.hp=1000; prey.maxHp=1000; prey.alive=true; prey.vx=0; prey.vy=0;
/* 让鱼从 (100,100) 朝 +x 一路冲过去，靶子就摆在路径正中间 */
fish.x=100; fish.y=100; fish.vx=0; fish.vy=0; fish.facing=0;
fish.charge.state='dash'; fish.charge.t=0; fish.charge.hit={};
fish.charge.dist=D.CHARGE_DASH; fish.charge.dx=1; fish.charge.dy=0;
prey.x=300; prey.y=100;
let g1=0;
while(fish.charge.state==='dash'&&g1++<600) D.update(1/60);
check('冲撞结束进入僵直（不是一直冲）', fish.charge.state==='rest'&&g1<600,
  fish.charge.state+' / '+g1+' 帧');
check('★ 路径上的飞机掉 DMG*2*5 = '+D.CHARGE_DMG+' 血', prey.hp===1000-D.CHARGE_DMG,
  'hp='+prey.hp+'（重复结算会掉得更多）');
check('★ 同一次冲刺同一个目标只掉一次血（命中记录按次清空）',
  prey.hp===1000-D.CHARGE_DMG && fish.charge.hit[0]===1, 'hp='+prey.hp);
check('撞到的目标被顶飞（用上了飞机之间会互相推的机制）', Math.abs(prey.vx)>0,
  'vx='+prey.vx);
/* 第二次冲刺：记录清空后同一个目标还能再吃一次 */
fish.x=200; fish.y=100; fish.vx=0; fish.vy=0;
fish.charge.state='dash'; fish.charge.t=0; fish.charge.hit={};
fish.charge.dist=200; fish.charge.dx=1; fish.charge.dy=0;
prey.x=300; prey.y=100; prey.vx=0; prey.vy=0;
let g2=0;
while(fish.charge.state==='dash'&&g2++<600) D.update(1/60);
check('下一次冲撞可以再打同一个目标', prey.hp===1000-D.CHARGE_DMG*2, 'hp='+prey.hp);

/* 终点正好落在障碍物里：冲刺结束后必须被推出来 */
const OB=D.OBSTACLES[4];   // {448,268,64,64}
const fishOverlap=()=>D.OBSTACLES.some(o=>{
  const cx=Math.max(o.x,Math.min(fish.x,o.x+o.w)), cy=Math.max(o.y,Math.min(fish.y,o.y+o.h));
  return Math.hypot(fish.x-cx,fish.y-cy)<fish.r;
});
prey.x=60; prey.y=560; prey.hp=1000; prey.vx=0; prey.vy=0;
fish.x=OB.x+OB.w/2; fish.y=OB.y-88; fish.vx=0; fish.vy=0; fish.facing=Math.PI/2;
fish.charge.state='dash'; fish.charge.t=0; fish.charge.hit={};
fish.charge.dist=150; fish.charge.dx=0; fish.charge.dy=1;
check('构造前提：起点不重叠、终点确实落在石头里',
  !fishOverlap() && (OB.y-88+150)>OB.y && (OB.y-88+150)<OB.y+OB.h,
  'y0='+(OB.y-88)+' y1='+(OB.y-88+150));
let sawInside=false, g3=0;
while(fish.charge.state==='dash'&&g3++<300){
  D.update(1/60);
  if(fish.charge.state==='dash'&&fishOverlap()) sawInside=true;   // 冲刺中确实穿墙了
}
check('★ 冲刺中确实穿过了障碍物（不然「穿墙」是空话）', sawInside,
  'x='+fish.x.toFixed(1)+' y='+fish.y.toFixed(1));
check('★ 冲撞结束后 BOSS 不与任何障碍物重叠', !fishOverlap(),
  'x='+fish.x.toFixed(1)+' y='+fish.y.toFixed(1)+' r='+fish.r);
check('刚好停在障碍物外侧（沿最近的一条边推出去）',
  fish.y>=OB.y+OB.h+fish.r-0.01||fish.y<=OB.y-fish.r+0.01||
  fish.x>=OB.x+OB.w+fish.r-0.01||fish.x<=OB.x-fish.r+0.01,
  'x='+fish.x.toFixed(1)+' y='+fish.y.toFixed(1));
check('★ 圆心压在石头里时也能推干净（pushOutObstacles 可单独用）', (()=>{
  if(typeof D.pushOutObstacles!=='function') return false;   // 老代码没有这个函数：判为失败，别抛崩
  const p={x:OB.x+OB.w/2,y:OB.y+OB.h/2,r:D.BOSS_R};
  D.pushOutObstacles(p);
  const cx=Math.max(OB.x,Math.min(p.x,OB.x+OB.w)), cy=Math.max(OB.y,Math.min(p.y,OB.y+OB.h));
  return Math.hypot(p.x-cx,p.y-cy)>=p.r-1e-6 && p.x>=p.r && p.x<=D.W-p.r && p.y>=p.r && p.y<=D.H-p.r;
})());

console.log('\n[20.5] 冲撞自动发动与节奏');
/* 上面那几段是手推状态，这里完全不碰状态机：光推时间，鱼得自己蓄力、自己冲 */
D.startPve(4); G.state='playing';
const f2=players[1], p2=players[0];
if(!f2.charge) f2.charge={state:'roam',t:0,dist:0,dx:1,dy:0,hit:{}};   // 老代码没有这个状态
p2.x=100; p2.y=560; p2.alive=true; p2.hp=1000; p2.maxHp=1000; p2.vx=0; p2.vy=0;
f2.x=700; f2.y=80; f2.vx=0; f2.vy=0;
let firstWindup=-1, sawWindup=false, sawDash=false;
for(let i=0;i<Math.round(3.2*60);i++){
  D.update(1/60);
  if(f2.charge.state==='windup'){ sawWindup=true; if(firstWindup<0) firstWindup=i; }
  if(f2.charge.state==='dash') sawDash=true;
}
check('★ 到点自己就蓄力（不用外部推状态机）', sawWindup,
  'state='+f2.charge.state+' 帧='+firstWindup);
check('★ 蓄力之后真的冲出去了', sawDash, 'state='+f2.charge.state);
check('第一次来得早（约 '+D.CHARGE_FIRST+' 秒，比之后的周期早）',
  firstWindup>=0 && Math.abs(firstWindup/60-D.CHARGE_FIRST)<0.1,
  (firstWindup/60).toFixed(2)+'s');
check('之后的发动间隔随短前摇缩至约 3.7~5.7 秒（僵直 + 游走 + 蓄力）', (()=>{
  const g=D.CHARGE_GAP||[NaN,NaN];   // 老代码没有这个常量：判为失败，别抛崩
  const lo=D.CHARGE_REST+g[0]+D.CHARGE_WINDUP, hi=D.CHARGE_REST+g[1]+D.CHARGE_WINDUP;
  return lo>=3.6 && hi<=5.8;
})(), JSON.stringify(D.CHARGE_GAP));

console.log('\n[21] AI 拉扯：追击 / 侧移 / 低血后撤 / 躲弹');
D.startPve(1); G.state='playing';
/* 固定墙钟让追击摆动 sin(...)=0，方向断言才是确定的（摆动幅度另有断言） */
env.win.__clock.t=Math.round(((Math.PI-2.1)/1.6)*1000);
const ai=players[1], foe=players[0];
foe.vx=0; foe.vy=0;
foe.x=300; foe.y=120; ai.x=300; ai.y=530;
ai._t=null; ai._stuck=0; ai._push=0;
G.sampleInput(ai);
check('★ 默认就朝目标压过去（不再等到 230px 才靠近）', ai.input.y<-0.5,
  'y='+ai.input.y.toFixed(2));
check('远距离处于追击模式', ai._tactic==='chase', String(ai._tactic));
check('输入是单位向量', Math.abs(Math.hypot(ai.input.x,ai.input.y)-1)<0.01,
  Math.hypot(ai.input.x,ai.input.y).toFixed(3));
/* 中距离处于环绕侧移；机头仍瞄准目标，便于边拉扯边开火 */
ai.x=300; ai.y=80; foe.x=300; foe.y=300; ai.hp=100; foe.hp=100;
ai._tactic=null; ai._t=null; ai._stuck=0; ai._push=0;
G.sampleInput(ai);
check('中距离进入侧移拉扯，而不是直线冲脸',
  ai._tactic==='strafe' && Math.abs(ai.input.y)<0.35, ai._tactic+' y='+ai.input.y.toFixed(2));
check('侧移时机头仍瞄着玩家', Math.abs(ai.facing-Math.PI/2)<1e-6, ai.facing.toFixed(3));
/* 低血近身时主动拉开；只要没拉开安全距离，就保持后撤状态 */
ai.x=300; ai.y=200; foe.x=300; foe.y=240; ai.hp=25; foe.hp=100;
ai._tactic=null; ai._t=null; ai._stuck=0; ai._push=0;
G.sampleInput(ai);
check('★ 低血近身时切换到后撤拉扯', ai._tactic==='kite' && ai.input.y<-0.2,
  ai._tactic+' y='+ai.input.y.toFixed(2));
ai.y=60; foe.y=380;                           // 仍在回撤区间内
G.sampleInput(ai);
check('未拉开距离前保持拉扯模式', ai._tactic==='kite', String(ai._tactic));
ai.y=20; foe.y=500;                           // 超出回撤区间
G.sampleInput(ai);
check('拉开安全距离后重新追击', ai._tactic==='chase', String(ai._tactic));
/* 用碰撞：目标是横着跑的，AI 要朝「将要在的位置」切进去，而不是咬在屁股后面 */
ai.hp=100; foe.hp=100; ai._tactic=null;
ai.x=300; ai.y=530; foe.x=300; foe.y=200; foe.vx=300; foe.vy=0;
G.sampleInput(ai);
check('★ 冲的是提前量（目标横跑时会横向切进去撞人；旧实现 x≈0）', ai.input.x>0.05,
  'x='+ai.input.x.toFixed(2));
check('提前量没有夺走主方向：仍然是压上去', ai.input.y<-0.5, 'y='+ai.input.y.toFixed(2));
foe.vx=0; foe.vy=0;
/* 打不中的弹：旧实现只要「朝我飞来且在 150px 内」就大幅横移 */
foe.x=300; foe.y=100; ai.x=300; ai.y=500; ai.vx=0; ai.vy=0; ai._t=null; ai._stuck=0; ai._push=0;
D.bullets.length=0;
D.bullets.push({x:380,y:400,vx:0,vy:600,owner:0,r:3.2,life:1,dmg:D.DMG});
G.sampleInput(ai);
check('★ 擦身而过的弹不理会（按相对速度算最近距离，打不中就不让）',
  Math.abs(ai.input.x)<0.2, 'x='+ai.input.x.toFixed(2));
check('不躲弹时方向就是纯粹的追击方向', ai.input.y<-0.5, 'y='+ai.input.y.toFixed(2));
/* 真会打中的弹：切入短暂闪避；射击方向独立于移动方向 */
D.bullets.length=0;
ai._t=null; ai._stuck=0; ai._push=0;
D.bullets.push({x:300,y:300,vx:0,vy:600,owner:0,r:3.2,life:1,dmg:D.DMG});
G.sampleInput(ai);
check('★ 真会命中的弹触发闪避模式', ai._tactic==='evade' && Math.abs(ai.input.x)>0.8,
  ai._tactic+' x='+ai.input.x.toFixed(2));
check('闪避时仍可瞄准并射击', ai.input.fire===true, 'fire='+ai.input.fire);
D.bullets.length=0;
/* 三关难度差仍然落在 cd/weave/aim 上（第 1 关晃、第 3 关直） */
check('三关的摆动/冷却仍然逐关收紧',
  D.LEVELS[0].weave>D.LEVELS[1].weave && D.LEVELS[1].weave>D.LEVELS[2].weave &&
  D.LEVELS[0].cd>D.LEVELS[1].cd && D.LEVELS[1].cd>D.LEVELS[2].cd);

console.log('\n[22] 联机 / 同屏里不会冒出 BOSS');
D.startMatch();
check('★ 同屏双人没人带 boss 标记，血量体型也是普通机',
  players.every(p=>!p.boss) && players.every(p=>p.hp===D.HP_MAX && p.r===13 && p.maxHp===D.HP_MAX),
  JSON.stringify(players.map(p=>[p.boss,p.hp,p.r])));
D.netStart('ABCD','甲');
D.netApply({ok:true,slot:0,round:1,shotSeq:0,
  players:[{slot:0,name:'甲',x:100,y:100,ang:0,hp:100,wins:0,dead:false},
           {slot:1,name:'乙',x:800,y:500,ang:0,hp:100,wins:0,dead:false}],shots:[]});
check('★ 联机（含远端机体）也不带 boss 标记',
  players.every(p=>!p.boss) && players.every(p=>p.hp===D.HP_MAX),
  JSON.stringify(players.map(p=>[p.slot,!!p.boss,p.hp])));
D.netStop('测试结束');

console.log('\n[23] BOSS 开火音效（正弦、快速上滑再回落）');
const recOsc={};
const env4=buildEnv();
env4.win.AudioContext=function(){
  this.state='running'; this.currentTime=0; this.destination={};
  this.resume=function(){};
  this.createOscillator=function(){
    const o={type:'',
      frequency:{v:[],setValueAtTime(x){this.v.push(x)},exponentialRampToValueAtTime(x){this.v.push(x)}},
      connect(){},start(t){recOsc.started=t},stop(t){recOsc.stopped=t}};
    recOsc.osc=o; return o;
  };
  this.createGain=function(){
    return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}};
  };
};
let err4=null;
try{ vm.createContext(env4.win); vm.runInContext(code,env4.win,{filename:'duel.html audio'}); }
catch(e){ err4=e; }
check('装了 AudioContext 的环境下脚本照常加载', !err4, err4&&(err4.name+': '+err4.message));
if(!err4){
  const D4=vm.runInContext('globalThis.__duel',env4.win);
  D4.sfx('fire');
  const fireType=recOsc.osc.type, fireStop=recOsc.stopped;
  D4.sfx('boss');
  const v=recOsc.osc.frequency.v;
  check('★ BOSS 音是正弦波（fire 仍然是方波那条老路）',
    recOsc.osc.type==='sine' && fireType==='square', recOsc.osc.type+' / '+fireType);
  check('★ 频率先上滑再回落：'+JSON.stringify(v),
    v.length>=3 && v[1]>v[0] && v[2]<v[1], JSON.stringify(v));
  check('上滑很快、回落慢一点，音尾比 fire 长一倍以上 —— 这才是「啾」不是「哔」',
    v[1]>v[0]*3 && recOsc.stopped>fireStop*2,
    'peak='+v[1]+' start='+v[0]+' stop='+recOsc.stopped+' fire='+fireStop);
  check('音头和音尾都用指数包络（不硬切，听感圆润）', (()=>{
    const src=fs.readFileSync(HTML,'utf8');
    return /type==='boss'[\s\S]{0,460}exponentialRampToValueAtTime\(0\.0006/.test(src);
  })());
}

console.log('\n[24] 鱼形几何（没法目视，只能用数值确认它像鱼）');
/* 老代码没有 fishShape：给个 NaN 空壳让下面几条失败，而不是把套件抛崩 */
const N=NaN;
const fg=(typeof D.fishShape==='function')?D.fishShape(30)
  :{rx:N,ry:N,tail:[N,N,N,N,N,N,N,N],fin:[N,N,N,N,N,N],eye:{x:N,y:N,r:N},pupil:N,gill:N};
check('身长明显大于体高（2.2r × 1.32r，是鱼身不是圆球）',
  fg.rx*2 > fg.ry*2*1.5 && Math.abs(fg.rx-33)<1e-9 && Math.abs(fg.ry-19.8)<1e-9,
  'rx='+fg.rx+' ry='+fg.ry);
check('尾鳍整个在身体后面（最远 -1.55r，比鱼身 -1.1r 还靠后）',
  fg.tail[2]<-fg.rx && fg.tail[4]<-fg.rx && fg.tail[6]<-fg.rx, JSON.stringify(fg.tail));
check('背鳍伸出身体上缘', fg.fin[3]<-fg.ry, JSON.stringify(fg.fin));
check('眼睛在鱼头一侧、且落在身体轮廓内（(x/rx)²+(y/ry)²<1）',
  fg.eye.x>0 && Math.pow(fg.eye.x/fg.rx,2)+Math.pow(fg.eye.y/fg.ry,2)<1,
  JSON.stringify(fg.eye));
check('体型随 r 缩放（r 减半，几何也减半）', (()=>{
  if(typeof D.fishShape!=='function') return false;
  const s=D.fishShape(15);
  return Math.abs(s.rx-fg.rx/2)<1e-9 && Math.abs(s.eye.x-fg.eye.x/2)<1e-9;
})());
check('冲刺伤害是 BOSS 弹伤的 5 倍（具名常量，方便调）',
  D.CHARGE_DMG===D.DMG*2*5 && D.CHARGE_DMG===100 && D.CHARGE_SPEED>D.VMAX,
  'CHARGE_DMG='+D.CHARGE_DMG+' speed='+D.CHARGE_SPEED+' VMAX='+D.VMAX);
check('蓄力预警减半至 0.3 秒、冲完有僵直', D.CHARGE_WINDUP===0.3 && D.CHARGE_REST>=0.5,
  D.CHARGE_WINDUP+' / '+D.CHARGE_REST);

console.log('\n[25] 闯关队伍结算 / 地图 / 新道具');
NET.on=false;
D.startPve(3,0); G.state='playing';
const teamHuman=players[0], teamBot=players[1];
teamHuman.x=100; teamHuman.y=300;
teamBot.x=400; teamBot.y=300;
players[2].x=410; players[2].y=300;
players[3].x=700; players[3].y=500;
G.sampleInput(teamBot);
check('AI 小队优先集火玩家，不把队友当目标', Math.cos(teamBot.facing)<-0.95,
  'facing='+teamBot.facing.toFixed(2));
players[1].alive=false;
D.update(1/60);
check('只击落一架 AI 时闯关仍继续', G.state==='playing'&&teamHuman.alive&&players.slice(1).some(p=>p.alive),G.state);
players[2].alive=false; D.update(1/60);
check('仍有 AI 存活时不会误判玩家胜利',G.state==='playing',G.state);
players[3].alive=false; D.update(1/60);
check('全部 AI 被击落才判玩家通关',G.state==='matchover'&&G.pveResult==='win',G.state+'/'+G.pveResult);
D.startPve(3,0); G.state='playing';
players[0].alive=false; players[1].alive=true; players[2].alive=false; players[3].alive=false;
D.update(1/60);
check('玩家倒下判失败，即使剩余 AI 数量不同',G.state==='matchover'&&G.pveResult==='loss',G.state+'/'+G.pveResult);
check('失败画面不会因平分时玩家排第一而误显示通关',
  String(env.byId['veil'].innerHTML).includes('第 3 关 失败'),env.byId['veil'].innerHTML.slice(0,100));

D.startPve(1,3);
check('URL/选关地图选择会切换实际障碍布局',G.map===3&&D.obstacles().length===D.MAPS[3].length,
  G.map+'/'+D.obstacles().length);
D.startPve(3,0); G.state='playing';
const puHuman=players[0],puBot=players[1];
check('开局首轮道具刷新数量为一到两个',
  D.powerups.length>=1&&D.powerups.length<=2,'n='+D.powerups.length);
puHuman.x=100;puHuman.y=100;puBot.x=800;puBot.y=500;
players[2].x=700;players[2].y=500;players[3].x=600;players[3].y=500;
D.powerups.length=0;D.powerups.push({x:puBot.x,y:puBot.y,type:'mine',life:10,t:0});
D.stepPowerups(.01);
check('AI 不拾取道具',D.powerups.length===1&&puBot.mineCount===0,'items='+D.powerups.length);
puHuman.x=800;puHuman.y=500;D.stepPowerups(.01);
check('拾取地雷后获得三次普攻替代次数',puHuman.mineCount===3&&puHuman.weapon==='mine'&&D.powerups.length===0,
  'mines='+puHuman.mineCount+' weapon='+puHuman.weapon);
const beforeWave=D.powerups.length;
D.stepPowerups(D.POWER_INTERVAL-.1);
check('固定五秒周期未到时不刷新',D.powerups.length===beforeWave,'n='+D.powerups.length);
D.stepPowerups(.11);
check('五秒周期到达时随机刷新一到两个道具',
  D.powerups.length-beforeWave>=1&&D.powerups.length-beforeWave<=2,
  'added='+(D.powerups.length-beforeWave));
puHuman.x=200;puHuman.y=200;puBot.x=200;puBot.y=200;
puHuman.input.fire=true;
D.tryFire(puHuman,.01);
check('普攻键释放地雷并消耗一次充能',puHuman.mineCount===2&&D.mines.length===1,'ammo='+puHuman.mineCount+' mines='+D.mines.length);
puBot.hp=100;const mineHp=puBot.hp;D.stepMines(.01);
check('地雷中心伤害削减为普通子弹两倍',puBot.hp===mineHp-D.DMG*2&&D.MINE_DAMAGE===D.DMG*2,
  puBot.hp+'/'+mineHp+' dmg='+D.MINE_DAMAGE);
puHuman.specialCd=0;D.tryFire(puHuman,.01);puHuman.specialCd=0;D.tryFire(puHuman,.01);
check('同一地雷道具最多释放三次',puHuman.mineCount===0&&puHuman.weapon===null&&D.mines.length===2,
  'ammo='+puHuman.mineCount+' mines='+D.mines.length);
D.bullets.length=0;D.tryFire(puHuman,.3);
check('特殊充能耗尽后普攻恢复普通子弹',D.bullets.length===1,'bullets='+D.bullets.length);

D.startPve(3,0);G.state='playing';
const laserUser=players[0],laserVictim=players[1];
laserUser.x=350;laserUser.y=300;laserUser.facing=0;laserUser.laserCount=3;laserUser.weapon='laser';laserUser.input.fire=true;
laserVictim.x=560;laserVictim.y=300;laserVictim.hp=100;laserVictim.alive=true;
players[2].y=480;players[3].y=520;
check('激光普攻先进入0.3秒蓄力且暂不命中',(()=>{
  D.tryFire(laserUser,.01);
  return laserVictim.alive&&laserVictim.hp===100&&laserUser.laserCount===2&&
    Math.abs(laserUser.laserWindup-D.LASER_WINDUP)<1e-9&&D.LASER_WINDUP===.3;
})(),'alive='+laserVictim.alive+' windup='+laserUser.laserWindup);
D.tryFire(laserUser,.28);
check('激光蓄力未满时仍不造成伤害',laserVictim.alive&&laserVictim.hp===100,
  'alive='+laserVictim.alive+' hp='+laserVictim.hp);
D.tryFire(laserUser,.03);
check('蓄力完成后激光穿墙命中并让满血普通飞机仅剩10血',laserVictim.alive&&laserVictim.hp===10&&
  laserUser.laserCount===2&&D.LASER_DAMAGE===D.HP_MAX-D.DMG,
  'alive='+laserVictim.alive+' hp='+laserVictim.hp+' ammo='+laserUser.laserCount);

D.startPve(1,0);G.state='playing';
const shielded=players[0], incoming=players[1];
/* 反弹护盾已经删掉：现在被子弹打中就是实打实掉血，不再把子弹弹回去 */
shielded.x=400;shielded.y=100;shielded.hp=100;shielded.alive=true;
incoming.x=500;incoming.y=100;
D.bullets.length=0;D.bullets.push({x:414,y:100,vx:-500,vy:0,owner:1,r:3,life:1,dmg:10});
D.stepBullets(.01);
check('★ 反弹护盾已移除：挨打就是掉血，不再把子弹弹回去',
  shielded.hp===90&&D.bullets.length===0&&shielded.reflect===undefined,
  'hp='+shielded.hp+' 剩余弹='+D.bullets.length+' reflect='+shielded.reflect);
check('★ 道具表里是追踪、不再有反弹',
  D.POWER_TYPES.indexOf('homing')>=0&&D.POWER_TYPES.indexOf('reflect')<0,D.POWER_TYPES.join(','));

/* 追踪子弹：出膛后自己往敌人拐 */
shielded.x=200;shielded.y=520;shielded.facing=0;shielded.hp=100;shielded.alive=true;
shielded.homingCount=3;shielded.weapon='homing';shielded.specialCd=0;
incoming.x=600;incoming.y=480;incoming.hp=100;incoming.maxHp=100;incoming.alive=true;
incoming.vx=0;incoming.vy=0;
D.bullets.length=0;
check('普攻键打出追踪弹并消耗一次',
  D.firePrimary(shielded)&&D.bullets.length===1&&D.bullets[0].homing>0&&shielded.homingCount===2,
  '弹='+D.bullets.length+' homing='+(D.bullets[0]&&D.bullets[0].homing)+' 余='+shielded.homingCount);

/* 拐弯：把弹摆成朝正上飞、目标在正右，推 30 帧后角度必须往右转 */
const hb=D.bullets[0];
hb.x=400;hb.y=520;hb.vx=0;hb.vy=-400;
incoming.x=800;incoming.y=520;
const angBefore=Math.atan2(hb.vy,hb.vx);
for(let i=0;i<30&&D.bullets[0]===hb;i++) D.stepBullets(1/60);
const angAfter=Math.atan2(hb.vy,hb.vx);
check('★ 追踪弹会自己朝目标拐弯（从朝上拐向右侧）',
  Math.abs(angAfter)<Math.abs(angBefore)&&hb.vx>0,
  angBefore.toFixed(3)+' -> '+angAfter.toFixed(3)+'  v=('+hb.vx.toFixed(0)+','+hb.vy.toFixed(0)+')');

/* 追踪有时间上限，否则就是必中、躲不掉 */
hb.homing=0;hb.x=400;hb.y=520;hb.vx=0;hb.vy=-400;
incoming.x=800;incoming.y=520;
D.stepBullets(1/60);
check('★ 追踪失效后不再拐弯（有上限才躲得掉）',
  Math.abs(hb.vx)<1e-6&&hb.vy<0&&D.HOMING_TIME>0&&D.HOMING_TIME<=2,
  'v=('+hb.vx+','+hb.vy+') HOMING_TIME='+D.HOMING_TIME);

/* 端到端：斜前方飘着的目标，追踪弹最终要能打中 */
D.startPve(1,0);G.state='playing';
const s2=players[0], t2=players[1];
s2.x=200;s2.y=520;s2.facing=0;s2.alive=true;s2.input={x:0,y:0,fire:false};
s2.homingCount=3;s2.weapon='homing';s2.specialCd=0;
t2.x=620;t2.y=470;t2.hp=100;t2.maxHp=100;t2.alive=true;t2.vx=0;t2.vy=0;
D.bullets.length=0;
D.firePrimary(s2);
for(let i=0;i<200&&D.bullets.length;i++) D.stepBullets(1/60);
check('★ 追踪弹最终能命中（不是只会在天上拐弯）', t2.hp<100,
  'hp='+t2.hp+' 剩余弹='+D.bullets.length);

/* startPve 会重建玩家数组，上面那两个引用已经失效了，这里必须重新取 */
const incoming2=players[1];
incoming2.x=500;incoming2.y=200;incoming2.hp=100;incoming2.alive=true;
D.bullets.length=0;D.bullets.push({x:500,y:200,vx:0,vy:0,owner:0,r:3,life:1,dmg:10});
D.stepBullets(.01);
check('保留友军误伤：玩家子弹仍可击中 AI',incoming2.hp===90,incoming2.hp+'');

console.log('\n[26] BOSS 八向激光');
{   // 包一层作用域：fish/prey 这些名字文件别处已经用过
D.startPve(4); G.state='playing'; NET.on=false;
const fish=players[1], prey=players[0];
check('★ 正好八条射线', D.BOSS_RAYS===8, String(D.BOSS_RAYS));
check('激光伤害按 BOSS 弹伤算（双倍）',
  D.BOSS_LASER_DMG===D.BOSS_DMG && D.BOSS_LASER_DMG===20,
  D.BOSS_LASER_DMG+' / 弹伤 '+D.BOSS_DMG);
check('★ 激光有独立的瞄准字段（不和冲撞的 aim 打架）',
  fish.charge && 'laserAim' in fish.charge, JSON.stringify(Object.keys(fish.charge||{})));

/* 八条射线按 45° 均分：八个方向都打得到，两条之间打不到。
   鱼要摆在场地中央、采样半径小一点，否则有些点会落到场外或压边界（那样测的是边界不是方向） */
fish.x=480; fish.y=300; fish.alive=true;
fish.charge.laserAim=0;
const hitAt=deg=>{
  fish.charge.state='laserFire'; fish.charge.hit={};
  const a=deg*Math.PI/180;
  prey.x=480+150*Math.cos(a); prey.y=300+150*Math.sin(a);
  prey.hp=100; prey.maxHp=100; prey.alive=true; prey.vx=0; prey.vy=0;
  D.bossLaser(fish,1/60);
  return prey.hp===80;
};
check('★ 八个方向（0/45/90/…/315）都命中',
  [0,45,90,135,180,225,270,315].every(hitAt),
  [0,45,90,135,180,225,270,315].map(d=>d+':'+hitAt(d)).join(' '));
check('★ 两条射线中间（22.5/67.5）打不到 —— 说明真是八向、不是全体伤害',
  !hitAt(22.5) && !hitAt(67.5), '22.5:'+hitAt(22.5)+' 67.5:'+hitAt(67.5));

/* 同一条射线对同一目标只结算一次，不是每帧一次 */
fish.charge.state='laserFire'; fish.charge.hit={}; fish.charge.laserAim=0;
fish.x=200; fish.y=300;
prey.x=600; prey.y=300; prey.hp=100; prey.maxHp=100; prey.alive=true; prey.vx=0; prey.vy=0;
D.bossLaser(fish,1/60);
check('★ 站在激光线上挨 20 伤害', prey.hp===80, 'hp='+prey.hp);
D.bossLaser(fish,1/60); D.bossLaser(fish,1/60);
check('★ 同一条射线不会每帧重复结算', prey.hp===80, 'hp='+prey.hp);

/* 收招后进僵直 */
fish.charge.state='laserFire'; fish.charge.t=0.01;
D.bossBrain(fish,1/60);
check('激光打完进僵直', fish.charge.state==='rest', fish.charge.state);

/* 蓄力时定住，预警位置才可预判 */
fish.charge.state='laserWindup'; fish.charge.t=D.BOSS_LASER_WINDUP; fish.input={x:1,y:1,fire:true};
D.bossBrain(fish,1/60);
check('★ 蓄力期间输入被清零（定住，八条虚线才可预判）',
  fish.input.x===0 && fish.input.y===0 && fish.input.fire===false, JSON.stringify(fish.input));

/* 朝向取最近的那个玩家 */
fish.x=200; fish.y=300; prey.x=200; prey.y=600; prey.alive=true;
check('激光朝向取最近的玩家', Math.abs(D.bossAim(fish)-Math.PI/2)<0.01, D.bossAim(fish).toFixed(3));

/* 技能交替：冲撞打头阵，之后轮到激光 */
fish.charge.state='roam'; fish.charge.t=0; fish.charge.next='dash';
fish.x=760; fish.y=90; fish.vx=0; fish.vy=0;
prey.x=120; prey.y=560; prey.alive=true; prey.maxHp=999999;
const seq=[];
for(let i=0;i<Math.round(20*60);i++){
  prey.hp=999999;                       // 别让玩家死掉触发回合重建
  D.update(1/60);
  const st=fish.charge.state;
  if(st!==seq[seq.length-1]) seq.push(st);
}
const chain=seq.join('>');
check('★ 技能交替：冲撞 → 激光 → 冲撞…',
  chain.indexOf('windup>dash>rest>roam>laserWindup>laserFire>rest')>=0, chain);

check('★ 激光的预警和开火都画得出来（canvas 桩里真跑）', (()=>{
  try{
    fish.charge.state='laserWindup'; fish.charge.t=D.BOSS_LASER_WINDUP; D.draw();
    fish.charge.state='laserFire';   fish.charge.t=D.BOSS_LASER_FIRE;   D.draw();
  }catch(e){ return false; }
  return true;
})());

}   // [26] 结束
console.log('\n===== 通过 '+pass+' / 失败 '+fail+' =====');
process.exit(fail?1:0);
