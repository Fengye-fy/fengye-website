'use strict';
/* 动效与交互层：首屏星空、作品星环、滚动显现、卡片聚光、导航指示条、顶栏收起、阅读进度、目录、
   图片放大、命令面板（Ctrl/⌘+K 或 /）、主题圆形揭幕。
   原则：一律特性检测；缺 IntersectionObserver / matchMedia / canvas 时什么都不做，页面照常可用。
   main.js 只调用 FX.after(route) / FX.nav() / FX.theme(fn, ev) 三个入口，其余都在这里。 */
const FX=(function(){
  const W=typeof window!=='undefined'?window:{};
  const D=typeof document!=='undefined'?document:null;
  const mm=q=>(W.matchMedia?W.matchMedia(q):null);
  const reduced=()=>{const m=mm('(prefers-reduced-motion: reduce)');return !!(m&&m.matches);};
  const canIO=typeof W.IntersectionObserver==='function';
  const q=(s,root)=>(root||D).querySelector(s);
  const qa=(s,root)=>Array.prototype.slice.call((root||D).querySelectorAll(s)||[]);
  const has=(el,k)=>el&&typeof el[k]==='function';

  /* ---------- 滚动显现 ---------- */
  const RV_SEL='.sec-h,.ring,.gr,.sc-feats li,.sc-lead,.sc-gallery,.sc-stack,.feat,.plist a,.posts .post,.yr,.card,.post-nav a,.tags,.ptools,.nf,.about-lead';
  let io=null;
  function reveal(){
    if(!canIO||!D||reduced())return;
    if(!io)io=new W.IntersectionObserver(es=>es.forEach(e=>{
      if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}
    }),{rootMargin:'0px 0px -6% 0px',threshold:.06});
    const seen=new Map();
    qa(RV_SEL,q('#view')).forEach(el=>{
      if(!el.classList||el.classList.contains('rv'))return;
      const p=el.parentNode, n=seen.get(p)||0; seen.set(p,n+1);
      el.style.setProperty&&el.style.setProperty('--i',String(Math.min(n,8)));
      el.classList.add('rv');io.observe(el);
    });
  }

  /* ---------- 卡片聚光：指针位置写进 --mx/--my，CSS 画径向高光 ---------- */
  function bindSpot(){
    if(!D||!has(D,'addEventListener'))return;
    D.addEventListener('pointermove',e=>{
      const c=e.target&&e.target.closest&&e.target.closest('.spot,.btn');
      if(!c||!has(c,'getBoundingClientRect'))return;
      const r=c.getBoundingClientRect();
      c.style.setProperty('--mx',(e.clientX-r.left)+'px');
      c.style.setProperty('--my',(e.clientY-r.top)+'px');
    },{passive:true});
  }

  /* ---------- 导航指示条：滑到当前项下面 ---------- */
  function nav(){
    const n=q('#nav'), ind=n&&q('.nav-ind',n), on=n&&q('a.on',n);
    if(!ind||!ind.style)return;
    if(!on||typeof on.offsetLeft!=='number'){ind.style.opacity='0';return;}
    ind.style.opacity='1';
    ind.style.transform='translateX('+on.offsetLeft+'px)';
    ind.style.width=on.offsetWidth+'px';
  }
  /* 悬停时指示条跟过去，离开回到当前项 */
  function bindNavHover(){
    const n=q('#nav');if(!n||!has(n,'addEventListener'))return;
    n.addEventListener('pointerover',e=>{
      const a=e.target.closest&&e.target.closest('a');const ind=q('.nav-ind',n);
      if(!a||!ind||typeof a.offsetLeft!=='number')return;
      ind.style.opacity='1';ind.style.transform='translateX('+a.offsetLeft+'px)';ind.style.width=a.offsetWidth+'px';
    });
    n.addEventListener('pointerleave',nav);
  }

  /* ---------- 滚动：顶栏下滚收起/上滚出现、阅读进度、回顶环 ---------- */
  let lastY=0, ticking=false;
  function onScroll(){
    if(ticking)return;ticking=true;
    (W.requestAnimationFrame||setTimeout)(()=>{
      ticking=false;
      const y=W.scrollY||0, b=D.body;
      const docH=Math.max(1,(D.documentElement.scrollHeight||0)-(W.innerHeight||0));
      if(b&&b.classList){
        const down=y>lastY+4, up=y<lastY-4;
        if(down&&y>140&&!b.classList.contains('cmdk-on'))b.classList.add('hd-hide');
        else if(up||y<140)b.classList.remove('hd-hide');
        b.classList.toggle('scrolled',y>8);
      }
      lastY=y;
      const ring=q('#toTop circle.pr');
      if(ring&&ring.style)ring.style.strokeDashoffset=String(113.1*(1-Math.min(1,y/docH)));
      const bar=q('#readBar'), art=q('#view .article');
      if(bar&&bar.style){
        if(art&&has(art,'getBoundingClientRect')){
          const r=art.getBoundingClientRect(), total=Math.max(1,r.height-(W.innerHeight||0)*.6);
          bar.style.transform='scaleX('+Math.max(0,Math.min(1,-r.top/total))+')';
          bar.classList.add('on');
        }else bar.classList.remove('on');
      }
      spy();
      tiltWin();
    });
  }

  /* ---------- 文章：标题锚点、目录、目录高亮、图片放大 ---------- */
  let heads=[];
  function article(){
    const body=q('#view .article .body'), toc=q('#toc');
    heads=[];
    if(!body||!toc||!has(body,'querySelectorAll'))return;
    const hs=qa('h2,h3',body);
    hs.forEach((h,i)=>{h.id='h-'+(i+1);});
    heads=hs;
    qa('img',body).forEach(img=>{img.classList.add('zoomable');img.addEventListener('click',()=>lightbox(img));});
    if(hs.length<2){toc.innerHTML='';return;}
    toc.innerHTML='<div class="toc-h">目录</div>'+hs.map(h=>
      '<a href="#" data-to="'+h.id+'" class="'+(h.tagName==='H3'?'sub':'')+'">'+esc(h.textContent)+'</a>').join('');
    qa('a[data-to]',toc).forEach(a=>a.addEventListener('click',e=>{
      e.preventDefault();
      const t=D.getElementById(a.getAttribute('data-to'));
      if(t&&has(t,'getBoundingClientRect'))W.scrollTo({top:t.getBoundingClientRect().top+(W.scrollY||0)-84,behavior:reduced()?'auto':'smooth'});
    }));
    spy();
  }
  function spy(){
    if(!heads.length)return;
    let cur=heads[0];
    for(const h of heads){if(has(h,'getBoundingClientRect')&&h.getBoundingClientRect().top<120)cur=h;}
    qa('#toc a[data-to]').forEach(a=>a.classList.toggle('on',a.getAttribute('data-to')===cur.id));
  }
  function lightbox(img){
    const lb=q('#lightbox');if(!lb)return;
    lb.innerHTML='<img alt="" src="'+esc(img.currentSrc||img.src)+'">';
    lb.classList.add('on');
    const close=()=>{lb.classList.remove('on');D.removeEventListener('keydown',esc1);};
    const esc1=e=>{if(e.key==='Escape')close();};
    lb.onclick=close;D.addEventListener('keydown',esc1);
  }

  /* ---------- 首屏夜空：星（会眨）、风（几缕斜着吹过的细光）、指针附近的星连成星座、偶尔一颗流星 ---------- */
  const loops=[];             // 当前页面上在跑的动画，切页时统一停掉
  const recolors=[];          // 换主题时要重新取色的画布
  function stopLoops(){while(loops.length){try{loops.pop()();}catch(e){}}recolors.length=0;}
  const cssVar=(k,d)=>{try{return getComputedStyle(D.documentElement).getPropertyValue(k).trim()||d;}catch(e){return d;}};
  /* 通用：画布按容器尺寸和 DPR 设好，只在看得见时跑 */
  function canvasLoop(cv,setup){
    if(!cv||!has(cv,'getContext'))return;
    const ctx=cv.getContext('2d');if(!ctx)return;
    const st={w:0,h:0,t:0,dpr:1,ctx,cv};
    let raf=0,vis=true,alive=true,io2=null;
    const size=()=>{const r=cv.getBoundingClientRect();st.dpr=Math.min(2,W.devicePixelRatio||1);st.w=r.width;st.h=r.height;
      cv.width=Math.round(st.w*st.dpr);cv.height=Math.round(st.h*st.dpr);ctx.setTransform(st.dpr,0,0,st.dpr,0,0);if(api.resize)api.resize(st);};
    const api=setup(st)||{};
    if(api.recolor)recolors.push(api.recolor);
    const frame=()=>{if(!alive)return;st.t+=1/60;api.draw(st);raf=vis?W.requestAnimationFrame(frame):0;};
    size();
    if(reduced()){api.draw(st);}
    else{
      if(canIO){io2=new W.IntersectionObserver(es=>{vis=es[0].isIntersecting;if(vis&&!raf&&alive)frame();});io2.observe(cv);}
      frame();
    }
    W.addEventListener('resize',size);
    const stop=()=>{alive=false;if(raf)W.cancelAnimationFrame(raf);W.removeEventListener('resize',size);if(io2)io2.disconnect();if(api.stop)api.stop();};
    loops.push(stop);
    return api;
  }
  let skyApi=null;
  function sky(){
    skyApi=canvasLoop(q('#sky'),st=>{
      let stars=[],winds=[],shoot=null,col={};
      const m={x:-9999,y:-9999,tx:-9999,ty:-9999};
      const recolor=()=>{col={ink:cssVar('--ink','#ece9f5'),acc:cssVar('--acc','#ecc97a'),acc2:cssVar('--acc2','#a99cff'),acc3:cssVar('--acc3','#7fd3d8')};};
      recolor();
      const resize=s=>{
        const n=Math.round(Math.min(260,s.w*s.h/5200));
        stars=Array.from({length:n},()=>({x:Math.random()*s.w,y:Math.random()*s.h*.92,r:Math.random()<.08?1.6+Math.random():.4+Math.random()*1.1,
          p:Math.random()*6.28,sp:.6+Math.random()*1.8,z:.2+Math.random()*.8,c:Math.random()<.12?'acc':Math.random()<.12?'acc2':'ink'}));
        winds=Array.from({length:s.w<640?3:6},(_,i)=>({y:s.h*(.15+i*.13),off:Math.random()*s.w,len:160+Math.random()*260,sp:.35+Math.random()*.5,amp:10+Math.random()*16}));
      };
      const onMove=e=>{const r=st.cv.getBoundingClientRect();m.tx=e.clientX-r.left;m.ty=e.clientY-r.top;};
      const onLeave=()=>{m.tx=m.ty=-9999;};
      W.addEventListener('pointermove',onMove,{passive:true});D.addEventListener('pointerleave',onLeave);
      const draw=s=>{
        const c=s.ctx,t=s.t;c.clearRect(0,0,s.w,s.h);
        const lightMode=D.documentElement.getAttribute('data-theme')==='light';
        m.x+=(m.tx-m.x)*.08;m.y+=(m.ty-m.y)*.08;
        const px=(m.x>-999?(m.x/s.w-.5):0)*14, py=(m.y>-999?(m.y/s.h-.5):0)*10;
        // 风：几缕很淡的斜向光带，像风吹过的痕迹
        c.lineWidth=1;
        winds.forEach(w=>{
          const x0=((w.off+t*60*w.sp)%(s.w+w.len*2))-w.len;
          const g=c.createLinearGradient(x0,0,x0+w.len,0);
          g.addColorStop(0,'transparent');g.addColorStop(.5,col.acc3);g.addColorStop(1,'transparent');
          c.strokeStyle=g;c.globalAlpha=.14;c.beginPath();
          for(let k=0;k<=24;k++){const x=x0+w.len*k/24,y=w.y+Math.sin(x*.012+t*.8)*w.amp-(x-x0)*.08;k?c.lineTo(x,y):c.moveTo(x,y);}
          c.stroke();
        });
        // 星：随风轻轻往右漂，各自眨眼；离指针近的被点亮
        const near=[];
        stars.forEach(a=>{
          a.x+=.03*a.z;if(a.x>s.w+4)a.x=-4;
          const x=a.x+px*a.z,y=a.y+py*a.z;
          const tw=.55+.45*Math.sin(t*a.sp+a.p);
          const d=Math.hypot(x-m.x,y-m.y);
          const lit=d<150?1-d/150:0;
          c.globalAlpha=Math.min(1,tw*(.35+.65*a.z)+lit*.6);
          c.fillStyle=col[a.c];c.beginPath();c.arc(x,y,a.r*(1+lit*.6),0,6.283);c.fill();
          if(a.r>1.5&&!lightMode){c.globalAlpha*=.25;c.beginPath();c.arc(x,y,a.r*4,0,6.283);c.fill();}
          if(lit>0)near.push({x,y,l:lit});
        });
        // 星座：指针附近的星两两相连
        if(near.length>1){
          c.strokeStyle=col.acc;
          for(let i=0;i<near.length;i++)for(let j=i+1;j<near.length;j++){
            const a=near[i],b=near[j],d=Math.hypot(a.x-b.x,a.y-b.y);
            if(d<110){c.globalAlpha=Math.min(a.l,b.l)*(1-d/110)*.7;c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke();}
          }
        }
        // 流星：大约每七八秒一颗
        if(!shoot&&Math.random()<.0022)shoot={x:s.w*(.3+Math.random()*.7),y:s.h*Math.random()*.4,life:0};
        if(shoot){
          shoot.life+=1/60;const k=shoot.life/1.1,x=shoot.x-k*320,y=shoot.y+k*150;
          const g=c.createLinearGradient(x,y,x+110,y-52);g.addColorStop(0,col.ink);g.addColorStop(1,'transparent');
          c.globalAlpha=Math.sin(Math.min(1,k)*3.14);c.strokeStyle=g;c.lineWidth=1.3;c.beginPath();c.moveTo(x,y);c.lineTo(x+110,y-52);c.stroke();c.lineWidth=1;
          if(k>=1)shoot=null;
        }
        c.globalAlpha=1;
      };
      return{draw,resize,recolor,stop(){W.removeEventListener('pointermove',onMove);D.removeEventListener('pointerleave',onLeave);}};
    });
  }

  /* ---------- 两侧星环：宽屏时左右各一架很淡的「星盘」，极慢地转（CSS 动画，脚本只负责把 SVG 画出来） ---------- */
  function orrery(){
    const box=q('#orrery');
    if(!box||box.getAttribute('data-built'))return;
    // 同一套种子，每次画出来的星位置都一样，不会刷新一次换一次
    let seed=7;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647;};
    const pol=(r,deg)=>{const a=deg*Math.PI/180;return [(Math.cos(a)*r).toFixed(1),(Math.sin(a)*r).toFixed(1)];};
    const ring=(side)=>{
      let ticks='';
      for(let d=0;d<360;d+=3){const big=d%30===0,mid=d%15===0;const a=pol(470,d),b=pol(big?446:mid?456:462,d);
        ticks+='<line x1="'+a[0]+'" y1="'+a[1]+'" x2="'+b[0]+'" y2="'+b[1]+'" class="'+(big?'tk b':'tk')+'"/>';}
      let marks='';
      ['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'].forEach((t,k)=>{const c=pol(424,k*30-90);
        marks+='<text x="'+c[0]+'" y="'+c[1]+'" class="nm" transform="rotate('+(k*30)+' '+c[0]+' '+c[1]+')">'+t+'</text>';});
      let stars='';
      [[380,9],[300,7],[220,6]].forEach(([r,n])=>{for(let k=0;k<n;k++){const c=pol(r,rnd()*360);const gold=rnd()<.35;
        stars+='<circle cx="'+c[0]+'" cy="'+c[1]+'" r="'+(gold?2.6:1.6+rnd())+'" class="'+(gold?'st g':'st')+'"/>';}});
      // 一小段星座，挂在内圈
      const pts=[[150,200],[175,240],[140,262],[188,300],[120,320]].map(([r,d])=>pol(r,d+(side==='r'?160:0)));
      const cons='<polyline class="cn" points="'+pts.map(p=>p.join(',')).join(' ')+'"/>'+pts.map(p=>'<circle cx="'+p[0]+'" cy="'+p[1]+'" r="2.2" class="st g"/>').join('');
      return '<svg viewBox="-500 -500 1000 1000" class="orb orb-'+side+'" aria-hidden="true">'+
        '<g class="spin-a"><circle r="470" class="rg"/>'+ticks+marks+'</g>'+
        '<g class="spin-b"><circle r="380" class="rg dot"/><circle r="300" class="rg"/>'+stars+'</g>'+
        '<g class="spin-c"><ellipse rx="340" ry="96" class="rg tilt" transform="rotate(-22)"/><circle r="220" class="rg dash"/>'+cons+
        '<circle r="5" class="st g"/><circle r="22" class="rg"/></g></svg>';
    };
    box.innerHTML=ring('l')+ring('r');
    box.setAttribute('data-built','1');
  }

  /* ---------- 作品星环：引力透镜 ----------
     宽屏（≥980px）时，作品区背后是一页演算纸（/img/works/lens-page.webp，远层 lens-far.webp），随时间和页面滚动缓缓漂移；
     中心一团看不见的质量按透镜方程 β = θ − θ_E²/θ 把纸上的字弯成弧，亮度按放大率 μ 增强——星环就是被弯过来的公式。
     这一层是 WebGL 着色器（浏览器自带，不引任何库），画在 .ring-gl 上；不支持 WebGL 或贴图加载失败时退回线稿行星（.ring-art）。
     透镜背后还有一团淡光源：选中哪件作品，它就偏向那一侧（角度和颜色缓动），被透镜成像成一道亮弧，沿着环滑到作品旁边。
     作品是静止挂在环前半圈上的「珠子」，按顺序均匀排在内容栏的宽度里；排不下时才能拖动 / 横向滚轮拨动，
     键盘聚焦到看不见的那颗会把它拨回来。鼠标指到就选中；触屏第一下选中、第二下才打开；离开不复原。
     窄屏和没有脚本时去掉 .live，CSS 把同一份标记排成竖线星表。 */
  const LENS_SRC=['/img/works/lens-page.webp','/img/works/lens-far.webp'];
  let lensImgs=null;            // 两张贴图只下载一次，切页回来直接用
  function lensImages(){
    if(!lensImgs){
      lensImgs=Promise.all(LENS_SRC.map(src=>new Promise((ok,no)=>{const i=new W.Image();i.onload=()=>ok(i);i.onerror=no;i.src=src;})));
      lensImgs.catch(()=>{lensImgs=null;});
    }
    return lensImgs;
  }
  const LENS_FS='precision highp float;'+
    'uniform sampler2D uPage,uFar;uniform vec2 uRes,uC,uSrc;uniform float uTE,uSQ,uShift,uScale,uSig,uLight,uGain;uniform vec3 uCol,uInk;'+
    /* 横向平铺：贴图左右不一定无缝，接缝处用 10% 的交叉淡化接上 */
    'vec3 tile(sampler2D t,vec2 u){float P=.9,o=.1,x=mod(u.x,P),y=clamp(u.y,0.,1.);vec3 a=texture2D(t,vec2(x,y)).rgb;'+
      'if(x<o){a=mix(texture2D(t,vec2(x+P,y)).rgb,a,x/o);}return a;}'+
    'void main(){'+
      'vec2 p=vec2(gl_FragCoord.x,uRes.y-gl_FragCoord.y),d=p-uC,th=vec2(d.x,d.y/uSQ);'+
      'float r2=max(dot(th,th),1.),q=uTE*uTE/r2;'+
      'vec2 b=th*(1.-q),bf=th*(1.-q*1.2);'+                   // 透镜方程；远层离得更远，偏折更大
      'vec3 page=tile(uPage,vec2((b.x+uShift)/(1536.*uScale),b.y*uSQ/(1024.*uScale)+.5));'+
      'vec3 far=tile(uFar,vec2((bf.x+uShift*.45)/(2073.6*uScale)+.37,bf.y*uSQ/(1382.4*uScale)+.5));'+
      'float m=min(1./abs(1.-q*q),3.5);'+                     // 放大率 μ
      'float yy=p.y/uRes.y,k=smoothstep(0.,.16,yy)*smoothstep(0.,.18,1.-yy)*smoothstep(.15,.27,q<1.?1.:1./q);'+
      'vec3 c=(page*uGain+far*1.3)*(.5+.5*m);float tn=smoothstep(1.35,3.,m)*.8;'+
      'vec2 bs=b-uSrc;float glow=exp(-dot(bs,bs)/(2.*uSig*uSig))*mix(.22,1.,smoothstep(.9,1.02,1./q));'+
      'if(uLight<.5){c=(mix(c,c*uCol*1.7,tn)+uCol*glow*.95)*k;gl_FragColor=vec4(c,clamp(max(c.r,max(c.g,c.b)),0.,1.));}'+
      'else{float a=clamp(max(c.r,max(c.g,c.b))*.8*k,0.,1.),g=clamp(glow*.8*k,0.,1.);'+
        'gl_FragColor=vec4(mix(uInk,uCol,tn)*a+uCol*g,clamp(a+g,0.,1.));}'+
    '}';
  function makeLens(cv){
    let g=null;
    try{g=cv.getContext('webgl',{alpha:true,premultipliedAlpha:true,antialias:false,depth:false,stencil:false});}catch(e){}
    if(!g)return null;
    const sh=(type,src)=>{const s=g.createShader(type);g.shaderSource(s,src);g.compileShader(s);return g.getShaderParameter(s,g.COMPILE_STATUS)?s:null;};
    const vs=sh(g.VERTEX_SHADER,'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'),fs=sh(g.FRAGMENT_SHADER,LENS_FS);
    if(!vs||!fs)return null;
    const pr=g.createProgram();g.attachShader(pr,vs);g.attachShader(pr,fs);g.linkProgram(pr);
    if(!g.getProgramParameter(pr,g.LINK_STATUS))return null;
    g.useProgram(pr);
    g.bindBuffer(g.ARRAY_BUFFER,g.createBuffer());g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),g.STATIC_DRAW);
    const loc=g.getAttribLocation(pr,'a');g.enableVertexAttribArray(loc);g.vertexAttribPointer(loc,2,g.FLOAT,false,0,0);
    const u={};['uPage','uFar','uRes','uC','uSrc','uTE','uSQ','uShift','uScale','uSig','uLight','uGain','uCol','uInk'].forEach(n=>{u[n]=g.getUniformLocation(pr,n);});
    g.uniform1i(u.uPage,0);g.uniform1i(u.uFar,1);
    return{
      textures(imgs){imgs.forEach((img,i)=>{const t=g.createTexture();g.activeTexture(g.TEXTURE0+i);g.bindTexture(g.TEXTURE_2D,t);
        [[g.TEXTURE_MIN_FILTER,g.LINEAR],[g.TEXTURE_MAG_FILTER,g.LINEAR],[g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE],[g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE]].forEach(p=>g.texParameteri(g.TEXTURE_2D,p[0],p[1]));
        g.texImage2D(g.TEXTURE_2D,0,g.RGB,g.RGB,g.UNSIGNED_BYTE,img);});},
      draw(s){
        g.viewport(0,0,cv.width,cv.height);
        g.uniform2f(u.uRes,cv.width,cv.height);g.uniform2f(u.uC,s.cx,s.cy);g.uniform2f(u.uSrc,s.sx,s.sy);
        g.uniform1f(u.uTE,s.te);g.uniform1f(u.uSQ,s.sq);g.uniform1f(u.uShift,s.shift);g.uniform1f(u.uScale,s.scale);g.uniform1f(u.uSig,s.sig);
        g.uniform1f(u.uLight,s.light?1:0);g.uniform1f(u.uGain,s.light?.36:.3);
        g.uniform3f(u.uCol,s.col[0],s.col[1],s.col[2]);g.uniform3f(u.uInk,s.ink[0],s.ink[1],s.ink[2]);
        g.clearColor(0,0,0,0);g.clear(g.COLOR_BUFFER_BIT);g.drawArrays(g.TRIANGLE_STRIP,0,4);
      },
      lost(){return g.isContextLost();},
      release(){const x=g.getExtension('WEBGL_lose_context');if(x)x.loseContext();}
    };
  }
  const rgb01=s=>{const m=/^#?([0-9a-f]{6})$/i.exec(String(s||'').trim());if(!m)return[.93,.79,.48];const n=parseInt(m[1],16);return[(n>>16)/255,(n>>8&255)/255,(n&255)/255];};

  function ring(){
    const box=q('#ring'), track=q('#ringTrack'), art=q('#ringArt'), lens=q('#ringLens');
    if(!box||!track||!art||!has(box,'getBoundingClientRect'))return;
    const beads=qa('.ri',track), N=beads.length;
    if(!N)return;
    const wide=mm('(min-width: 980px)');
    const BEAD=140, GAP_MIN=170, GAP_MAX=250, SQ=.245;   // 珠子宽、相邻珠子的最小 / 最大间距、环的扁度
    let on=false,Wd=0,Hd=0,cx=0,cy=0,Rx=0,Ry=0,gap=0,edge=0,lim=0,off=0,goal=null,sel=-1,raf=0,alive=true;
    let drag=null,moved=0,touch=false,wasOn=false;
    /* 透镜层：'pending' 贴图加载中（先只画细线和刻字），'ready' 着色器在画，'fail' 退回线稿行星 */
    let lensState='pending',gl=null,cv=null,glRaf=0,glLast=0,glVis=true,io4=null,ang=null,col=null,ink=[.93,.91,.96],light=false,insLen=null,insTl=0;
    const f=n=>n.toFixed(1);
    const clampOff=v=>Math.max(-lim,Math.min(lim,v));
    const kindOf=b=>(String(b.className||'').match(/\bk-[a-z]+/)||[''])[0];
    const lensMode=()=>lensState!=='fail';
    const layout=()=>{
      const r=box.getBoundingClientRect();Wd=r.width;Hd=r.height;cx=Wd/2;
      Rx=Math.min(Wd*.44,640);Ry=Rx*SQ;cy=Hd*.42;
      // 珠子整颗落在内容栏里，和上面的标题左右对齐（名字长的珠子更宽，按最宽的那颗留边）
      let wMax=BEAD;
      beads.forEach(b=>{b._w=b.offsetWidth||BEAD;wMax=Math.max(wMax,b._w);});
      edge=Math.max(0,(Math.min(Wd,1160)-64-wMax)/2);
      gap=N>1?Math.max(GAP_MIN,Math.min(GAP_MAX,2*edge/(N-1),Rx*.44)):0;
      lim=Math.max(0,gap*(N-1)/2-edge);off=clampOff(off);
      box.classList.toggle('can-drag',lim>0);
      art.setAttribute('viewBox','0 0 '+f(Wd)+' '+f(Hd));
      const half=(k,front)=>'M'+f(cx-Rx*k)+' '+f(cy)+' A'+f(Rx*k)+' '+f(Ry*k)+' 0 0 '+(front?0:1)+' '+f(cx+Rx*k)+' '+f(cy);
      if(lensMode()){
        // 观测窗是透镜中央那块暗区；环外后半圈上流过一行刻字（透镜方程），两端淡出
        if(lens&&lens.style){lens.style.left=f(cx-Rx*.5)+'px';lens.style.top=f(cy-Ry*.72)+'px';lens.style.width=f(Rx)+'px';lens.style.height=f(Ry*1.44)+'px';}
        const k=1.17,a0=Math.PI+.42,a1=2*Math.PI-.42,pt=a=>f(cx+Rx*k*Math.cos(a))+' '+f(cy+Ry*k*Math.sin(a));
        art.innerHTML='<defs><linearGradient id="ringInkFade" gradientUnits="userSpaceOnUse" x1="'+f(cx-Rx*k*.92)+'" y1="0" x2="'+f(cx+Rx*k*.92)+'" y2="0">'+
            '<stop offset="0" class="if0"/><stop offset=".22" class="if1"/><stop offset=".78" class="if1"/><stop offset="1" class="if0"/></linearGradient>'+
            '<path id="ringInkPath" d="M'+pt(a0)+' A'+f(Rx*k)+' '+f(Ry*k)+' 0 0 1 '+pt(a1)+'"/></defs>'+
          '<ellipse class="rg lens-main" cx="'+f(cx)+'" cy="'+f(cy)+'" rx="'+f(Rx)+'" ry="'+f(Ry)+'"/>'+
          '<text class="ins" fill="url(#ringInkFade)"><textPath href="#ringInkPath" id="ringInk">β = θ − θ<tspan dy="4" font-size="70%">E</tspan><tspan dy="-4">²</tspan> / θ</textPath></text>';
        insLen=null;
      }else{
        // 退回：线稿行星 + 几道环。画环：后半圈 → 行星 → 前半圈（带刻度），这样环看起来是绕过行星的
        const rp=Ry*.84;
        if(lens&&lens.style){lens.style.left=f(cx-rp)+'px';lens.style.top=f(cy-rp)+'px';lens.style.width=lens.style.height=f(rp*2)+'px';}
        const ks=[.74,.84,.92,1,1.08,1.18], cls=['a','b dash','c','main','d dash2','e'];
        let lat='';
        [-.62,-.3,.04,.38,.7].forEach(d=>{const yy=cy+d*rp, rx=Math.sqrt(Math.max(0,rp*rp-(d*rp)*(d*rp)));
          lat+='<ellipse cx="'+f(cx)+'" cy="'+f(yy)+'" rx="'+f(rx)+'" ry="'+f(rx*.16)+'"/>';});
        let ticks='';
        for(let a=0;a<=180;a+=3){const th=a*Math.PI/180, x=cx+Rx*Math.cos(th), y=cy+Ry*Math.sin(th), big=a%15===0;
          ticks+='<line x1="'+f(x)+'" y1="'+f(y)+'" x2="'+f(x)+'" y2="'+f(y+(big?9:4))+'" class="'+(big?'tk b':'tk')+'"/>';}
        art.innerHTML='<defs><clipPath id="ringPlanet"><circle cx="'+f(cx)+'" cy="'+f(cy)+'" r="'+f(rp)+'"/></clipPath></defs>'+
          '<g class="back">'+ks.map((k,n)=>'<path class="rg '+cls[n]+'" d="'+half(k,false)+'"/>').join('')+'</g>'+
          '<circle class="planet-body" cx="'+f(cx)+'" cy="'+f(cy)+'" r="'+f(rp)+'"/>'+
          '<g class="lat" clip-path="url(#ringPlanet)">'+lat+'<ellipse cx="'+f(cx)+'" cy="'+f(cy)+'" rx="'+f(rp*.42)+'" ry="'+f(rp)+'"/></g>'+
          '<g class="front">'+ks.map((k,n)=>'<path class="rg '+cls[n]+'" d="'+half(k,true)+'"/>').join('')+ticks+'</g>';
      }
      if(cv){const dpr=Math.min(1.5,W.devicePixelRatio||1);cv.width=Math.round(Wd*dpr);cv.height=Math.round(Hd*dpr);cv._dpr=dpr;}
      kick();
    };
    /* 珠子 i 在前半圈上的横向位置 sx：中间最低、最大，往两端沿着环升起、略微变小；
       超出内容栏的（只有排不下时才会有）往外渐隐，淡到看不清就不可点 */
    const place=()=>{
      beads.forEach((b,i)=>{
        const sx=(i-(N-1)/2)*gap-off;
        const t=Math.max(-.97,Math.min(.97,sx/Rx)), k=Math.sqrt(1-t*t);
        const x=cx+sx, y=cy+Ry*k, sc=.84+.16*k;
        const fade=Math.max(0,1-Math.max(0,Math.abs(sx)-edge)/90);
        b._sx=sx;b._k=k;
        b.style.opacity=fade.toFixed(3);
        b.style.pointerEvents=fade<.3?'none':'';
        b.style.zIndex=String(1+Math.round(k*10));
        b.style.transform='translate('+f(x-b._w/2)+'px,'+f(y)+'px) scale('+sc.toFixed(3)+')';
      });
      kick();
    };
    const tween=to=>{
      if(reduced()){off=to;goal=null;place();return;}
      goal=to;if(raf)return;
      const step=()=>{
        raf=0;if(!alive||goal===null)return;
        off+=(goal-off)*.18;if(Math.abs(goal-off)<.5){off=goal;goal=null;}
        place();if(goal!==null)raf=W.requestAnimationFrame(step);
      };
      raf=W.requestAnimationFrame(step);
    };

    /* ---- 透镜层的颜色与绘制 ---- */
    const readColors=()=>{
      light=D.documentElement.getAttribute('data-theme')==='light';
      ink=rgb01(cssVar('--ink','#ece9f5'));
    };
    const selColor=()=>{const b=beads[sel];let c='';try{c=b&&getComputedStyle(b).getPropertyValue('--c');}catch(e){}return rgb01(c||cssVar('--acc','#ecc97a'));};
    const drawLens=(t,dt)=>{
      if(!gl||lensState!=='ready'||!on||!cv)return;
      if(gl.lost()){fail();return;}
      const b=beads[Math.max(0,sel)],want=Math.atan2(Rx*(b._k||1),b._sx||0),tc=selColor();
      const e=(reduced()||ang===null)?1:1-Math.exp(-dt/.42);
      if(ang===null){ang=want;col=tc.slice();}
      let dA=want-ang;dA=Math.atan2(Math.sin(dA),Math.cos(dA));ang+=dA*e;
      col=col.map((v,i)=>v+(tc[i]-v)*e);
      const dpr=cv._dpr||1,te=Rx*dpr,still=reduced();
      gl.draw({cx:cx*dpr,cy:cy*dpr,te,sq:SQ,sx:Math.cos(ang)*te*.24,sy:Math.sin(ang)*te*.24,sig:te*.036,
        shift:still?0:(t*16+(W.scrollY||0)*.5)*dpr,scale:.62*dpr,light,col,ink});
      // 刻字沿后半圈流过去；减少动态效果时停在正中
      const tp=q('#ringInk',art);
      if(tp&&has(tp,'setAttribute')){
        const path=q('#ringInkPath',art);
        if(insLen==null&&path&&has(path,'getTotalLength')){insLen=path.getTotalLength();insTl=has(tp,'getComputedTextLength')?tp.getComputedTextLength():120;}
        if(insLen){const span=insLen+insTl;tp.setAttribute('startOffset',f(still?(insLen-insTl)/2:((t*30)%span)-insTl));}
      }
    };
    const frame=ts=>{
      glRaf=0;if(!alive)return;
      const t=ts/1000,dt=glLast?Math.min(.05,t-glLast):0;glLast=t;
      drawLens(t,dt);
      if(!reduced()&&glVis&&!D.hidden&&on&&lensState==='ready')glRaf=W.requestAnimationFrame(frame);
    };
    // 需要重画时调用：动画在跑就什么都不用做；停着（减少动态效果、滚出视野）就补画一帧
    function kick(){if(!glRaf&&alive&&lensState==='ready'&&on&&W.requestAnimationFrame){glLast=0;glRaf=W.requestAnimationFrame(frame);}}
    function fail(){
      if(lensState==='fail')return;
      lensState='fail';box.classList.remove('lens','gl');
      if(gl){try{gl.release();}catch(e){}}gl=null;
      if(cv&&cv.parentNode)cv.parentNode.removeChild(cv);cv=null;
      if(on){layout();place();}
    }
    const startLens=()=>{
      if(gl||lensState==='fail')return;
      if(!has(D,'createElement')||typeof W.Image!=='function'){fail();return;}
      cv=D.createElement('canvas');cv.className='ring-gl';cv.setAttribute('aria-hidden','true');
      gl=makeLens(cv);
      if(!gl){cv=null;fail();return;}
      box.insertBefore(cv,box.firstChild);
      cv.addEventListener('webglcontextlost',e=>{e.preventDefault();fail();});
      readColors();
      lensImages().then(imgs=>{
        if(!alive||!gl)return;
        gl.textures(imgs);lensState='ready';layout();
        W.requestAnimationFrame(()=>{if(alive)box.classList.add('gl');});
      }).catch(fail);
      if(canIO){io4=new W.IntersectionObserver(es=>{glVis=es[0].isIntersecting;if(glVis)kick();});io4.observe(box);}
    };
    const onVis=()=>{if(!D.hidden)kick();};
    D.addEventListener('visibilitychange',onVis);
    W.addEventListener('scroll',kick,{passive:true});
    recolors.push(()=>{readColors();kick();});

    /* 选中第 i 件：珠子点亮，环和窗里的字换成它的颜色；窗里旧的一句淡出、新的同时淡入 */
    const select=(i,instant)=>{
      const b=beads[i];
      if(i===sel||!b)return;
      if(beads[sel])beads[sel].classList.remove('on');
      sel=i;b.classList.add('on');
      String(box.className||'').split(/\s+/).filter(c=>/^k-/.test(c)).forEach(c=>box.classList.remove(c));
      const kind=kindOf(b);if(kind)box.classList.add(kind);
      kick();
      if(!lens||!has(D,'createElement'))return;
      const no=q('.ri-no',b), d=q('.ri-d',b)||q('.ri-c',b);
      const pane=D.createElement('div');pane.className='ln';
      pane.innerHTML='<span class="ln-no">'+esc(no?no.textContent:'')+'</span><p class="ln-d">'+esc(d?d.textContent:'')+'</p>';
      qa('.ln',lens).forEach(o=>{o.classList.add('out');setTimeout(()=>{if(o.parentNode)o.parentNode.removeChild(o);},600);});
      if(instant||reduced()){lens.appendChild(pane);return;}
      pane.classList.add('pre');lens.appendChild(pane);
      W.requestAnimationFrame(()=>W.requestAnimationFrame(()=>pane.classList.remove('pre')));
    };
    beads.forEach((b,i)=>{
      b.addEventListener('pointerenter',e=>{if(on&&e.pointerType!=='touch')select(i);});
      b.addEventListener('focus',()=>{
        if(!on)return;select(i);
        const sx=(i-(N-1)/2)*gap;
        if(lim&&Math.abs(sx-off)>edge)tween(clampOff(sx));
      });
    });
    // 触屏：第一下只选中（看介绍），第二下才打开；拖过就不算点击
    box.addEventListener('pointerdown',e=>{
      touch=e.pointerType==='touch';
      const a=e.target&&e.target.closest&&e.target.closest('.ri');
      wasOn=!!(a&&a.classList.contains('on'));
      moved=0;
      if(on&&lim){drag={x:e.clientX,o:off};goal=null;}
    });
    const mv=e=>{if(!drag)return;const dx=e.clientX-drag.x;moved=Math.max(moved,Math.abs(dx));off=clampOff(drag.o-dx);place();};
    const up=()=>{drag=null;};
    W.addEventListener('pointermove',mv);
    W.addEventListener('pointerup',up);
    box.addEventListener('click',e=>{
      if(!on)return;
      if(moved>6){e.preventDefault();e.stopPropagation();moved=0;return;}
      const a=e.target&&e.target.closest&&e.target.closest('.ri');
      if(a&&touch&&e.detail!==0&&!wasOn){e.preventDefault();select(beads.indexOf(a));}
    },true);
    box.addEventListener('wheel',e=>{
      if(!on||!lim||Math.abs(e.deltaX)<=Math.abs(e.deltaY))return;
      goal=null;off=clampOff(off+e.deltaX);place();e.preventDefault();
    },{passive:false});
    /* 宽窄切换：宽屏挂上 .live 画环（先挂 .lens，等着色器就绪再挂 .gl 淡入）；窄屏撤掉，交还给 CSS 排成星表 */
    const mode=()=>{
      if(!alive)return;
      if(!wide||wide.matches){
        if(!on){on=true;box.classList.add('live');if(lensMode())box.classList.add('lens');}
        startLens();
        layout();place();
        if(sel<0)select(0,true);
      }else if(on){
        // .lens / .gl 留着：它们只在 .live 下生效，回到宽屏时透镜直接接着画
        on=false;box.classList.remove('live','can-drag');art.innerHTML='';
        beads.forEach(b=>{b.style.transform='';b.style.opacity='';b.style.zIndex='';b.style.pointerEvents='';});
      }
    };
    mode();
    // 字体加载完珠子的宽度会变，重新量一次
    if(D.fonts&&D.fonts.ready)D.fonts.ready.then(()=>{if(alive&&on){layout();place();}}).catch(()=>{});
    W.addEventListener('resize',mode);
    loops.push(()=>{alive=false;if(raf)W.cancelAnimationFrame(raf);if(glRaf)W.cancelAnimationFrame(glRaf);if(io4)io4.disconnect();
      if(gl){try{gl.release();}catch(e){}}gl=null;
      D.removeEventListener('visibilitychange',onVis);W.removeEventListener('scroll',kick);
      W.removeEventListener('resize',mode);W.removeEventListener('pointermove',mv);W.removeEventListener('pointerup',up);});
  }

  /* ---------- 作品专属页：截图窗口随滚动由斜到正，图片点开放大 ---------- */
  function showcase(){
    qa('#view img.zoomable').forEach(img=>img.addEventListener('click',()=>lightbox(img)));
    tiltWin();
  }
  function tiltWin(){
    const w=q('#scWin');
    if(!w||!has(w,'getBoundingClientRect')||!w.style)return;
    const r=w.getBoundingClientRect(), vh=W.innerHeight||800;
    const p=Math.max(0,Math.min(1,(vh-r.top)/(vh*.75)));
    w.style.setProperty('--tilt',(reduced()?0:(1-p)*22).toFixed(2)+'deg');
  }

  /* ---------- 主题：从按钮位置圆形揭幕（支持 View Transitions 的浏览器） ---------- */
  function theme(apply,ev){
    const done=()=>{recolors.forEach(f=>{try{f();}catch(e){}});};
    if(!D||typeof D.startViewTransition!=='function'||reduced()){apply();done();return;}
    const x=ev&&ev.clientX!=null?ev.clientX:(W.innerWidth||0)-40, y=ev&&ev.clientY!=null?ev.clientY:30;
    const r=Math.hypot(Math.max(x,(W.innerWidth||0)-x),Math.max(y,(W.innerHeight||0)-y));
    const vt=D.startViewTransition(()=>{apply();done();});
    vt.ready.then(()=>{
      D.documentElement.animate({clipPath:['circle(0px at '+x+'px '+y+'px)','circle('+r+'px at '+x+'px '+y+'px)']},
        {duration:520,easing:'cubic-bezier(.2,.7,.2,1)',pseudoElement:'::view-transition-new(root)'});
    }).catch(()=>{});
  }

  /* ---------- 命令面板 ---------- */
  let items=[], sel=0;
  function cmdkItems(){
    const out=[];
    const pages=(typeof navItems==='function'?navItems():[]);
    pages.forEach(p=>out.push({k:'页面',t:p.label,h:p.hash}));
    if(typeof ME!=='undefined'&&ME.admin)out.push({k:'页面',t:'后台',h:'#/admin'});
    (typeof POSTS!=='undefined'?POSTS:[]).forEach(p=>out.push({k:'文章',t:p.title,s:(p.tags||[]).join(' · ')||fmtDate(p.date),h:'#/posts/'+encodeURIComponent(p.slug),x:(p.summary||'')+' '+(p.tags||[]).join(' ')}));
    (typeof allTags==='function'?allTags():[]).forEach(t=>out.push({k:'标签',t:'# '+t,h:'#/tags/'+encodeURIComponent(t)}));
    out.push({k:'操作',t:'切换深浅色',fn:()=>{const b=q('#btnTheme');b&&b.click();}});
    out.push({k:'操作',t:'小飞机躲弹幕',h:'/plane.html'});
    out.push({k:'操作',t:'黑白空战',h:'/duel.html'});
    out.push({k:'操作',t:'RSS 订阅',h:'/feed.xml'});
    return out;
  }
  function score(it,s){
    if(!s)return 1;
    const a=(it.t||'').toLowerCase(), b=(it.x||'').toLowerCase()+' '+(it.s||'').toLowerCase();
    if(a.indexOf(s)===0)return 4;
    if(a.indexOf(s)>=0)return 3;
    if(b.indexOf(s)>=0)return 1.5;
    // 依次包含每个字符（简单的模糊匹配）
    let i=0;for(const c of a){if(c===s[i])i++;if(i===s.length)return 1;}
    return 0;
  }
  function cmdkRender(){
    const inp=q('#cmdkInput'), list=q('#cmdkList');if(!inp||!list)return;
    const s=String(inp.value||'').trim().toLowerCase();
    items=cmdkItems().map(it=>({it,sc:score(it,s)})).filter(x=>x.sc>0)
      .sort((a,b)=>b.sc-a.sc).slice(0,s?40:14).map(x=>x.it);
    sel=Math.min(sel,Math.max(0,items.length-1));
    let lastK='';
    list.innerHTML=items.length?items.map((it,i)=>{
      const head=(!s&&it.k!==lastK)?'<div class="ck-k">'+it.k+'</div>':'';lastK=it.k;
      return head+'<a class="ck-i'+(i===sel?' on':'')+'" data-i="'+i+'" href="'+esc(it.h||'#')+'">'+
        '<span class="ck-t">'+esc(it.t)+'</span>'+(it.s?'<span class="ck-s">'+esc(it.s)+'</span>':'')+
        '<span class="ck-tag">'+(s?it.k:'↵')+'</span></a>';
    }).join(''):'<div class="ck-empty">没有匹配的结果</div>';
    const on=q('.ck-i.on',list);if(on&&has(on,'scrollIntoView'))on.scrollIntoView({block:'nearest'});
  }
  function cmdkGo(i){
    const it=items[i];if(!it)return;
    cmdkClose();
    if(it.fn)return it.fn();
    if(it.h.charAt(0)==='#')location.hash=it.h;else location.href=it.h;
  }
  function cmdkOpen(){
    const box=q('#cmdk');if(!box||!D.body)return;
    D.body.classList.add('cmdk-on');D.body.classList.remove('hd-hide');
    box.classList.add('on');box.setAttribute('aria-hidden','false');
    const inp=q('#cmdkInput');inp.value='';sel=0;cmdkRender();
    setTimeout(()=>inp.focus(),10);
  }
  function cmdkClose(){
    const box=q('#cmdk');if(!box)return;
    box.classList.remove('on');box.setAttribute('aria-hidden','true');
    D.body&&D.body.classList.remove('cmdk-on');
  }
  function bindCmdk(){
    const box=q('#cmdk'), inp=q('#cmdkInput'), list=q('#cmdkList'), btn=q('#btnSearch');
    if(!box||!inp||!has(inp,'addEventListener'))return;
    btn&&btn.addEventListener('click',cmdkOpen);
    inp.addEventListener('input',()=>{sel=0;cmdkRender();});
    inp.addEventListener('keydown',e=>{
      if(e.key==='ArrowDown'){e.preventDefault();sel=Math.min(items.length-1,sel+1);cmdkRender();}
      else if(e.key==='ArrowUp'){e.preventDefault();sel=Math.max(0,sel-1);cmdkRender();}
      else if(e.key==='Enter'){e.preventDefault();cmdkGo(sel);}
      else if(e.key==='Escape'){e.preventDefault();cmdkClose();}
    });
    list.addEventListener('click',e=>{
      const a=e.target.closest&&e.target.closest('.ck-i');if(!a)return;
      e.preventDefault();cmdkGo(+a.getAttribute('data-i'));
    });
    list.addEventListener('pointermove',e=>{
      const a=e.target.closest&&e.target.closest('.ck-i');if(!a)return;
      const i=+a.getAttribute('data-i');if(i!==sel){sel=i;qa('.ck-i',list).forEach(x=>x.classList.toggle('on',+x.getAttribute('data-i')===i));}
    });
    box.addEventListener('click',e=>{if(e.target===box)cmdkClose();});
    D.addEventListener('keydown',e=>{
      const k=String(e.key||'').toLowerCase();
      const typing=/^(input|textarea|select)$/i.test((e.target&&e.target.tagName)||'')||(e.target&&e.target.isContentEditable);
      if((e.ctrlKey||e.metaKey)&&k==='k'){e.preventDefault();box.classList.contains('on')?cmdkClose():cmdkOpen();}
      else if(k==='/'&&!typing&&!box.classList.contains('on')){e.preventDefault();cmdkOpen();}
    });
  }

  /* ---------- 每次路由渲染之后 ---------- */
  function after(r){
    if(!D)return;
    const v=q('#view');
    if(v&&v.classList&&!reduced()){
      v.classList.remove('enter');void v.offsetWidth;v.classList.add('enter');
    }
    nav();
    stopLoops();
    if(r&&r.name==='home')sky();
    if(r&&(r.name==='home'||r.name==='works'))ring();
    if(r&&r.name==='show')showcase();
    if(r&&r.name==='post')article();else heads=[];
    reveal();
    onScroll();
  }

  /* ---------- 启动 ---------- */
  (function init(){
    if(!D||!has(D,'addEventListener'))return;
    try{
      bindSpot();bindNavHover();bindCmdk();orrery();
      W.addEventListener('scroll',onScroll,{passive:true});
      W.addEventListener('resize',nav);
      // 字体加载完宽度会变，指示条重新量一次
      if(D.fonts&&D.fonts.ready)D.fonts.ready.then(nav).catch(()=>{});
    }catch(e){}
  })();
  return{after,nav,theme,open:cmdkOpen};
})();
