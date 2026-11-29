'use strict';
/* ---------- 后台 ---------- */
function adminHtml(){
  const s=SITE;
  return '<section class="admin"><div class="wrap">'+
    '<div class="sec-h"><h2>管理后台</h2><span class="more">'+esc(ME.name)+'</span></div>'+

    '<div class="card">'+
      '<h3 class="card-h">站点信息</h3>'+
      '<div class="row2">'+
        '<div><label for="sName">站点名称</label><input id="sName" value="'+esc(s.name||'')+'"></div>'+
        '<div><label for="sTagline">副标题 / 签名</label><input id="sTagline" value="'+esc(s.tagline||'')+'"></div>'+
      '</div>'+
      '<label for="sIntro">简介</label><textarea id="sIntro" rows="3">'+esc(s.intro||'')+'</textarea>'+
      '<label for="sAvatar">头像图片地址<span class="lab-note">留空则用站点线条标记</span></label>'+
      '<input id="sAvatar" value="'+esc(s.avatar||'')+'" placeholder="https://...">'+
      '<label for="sFooter">页脚文字</label><input id="sFooter" value="'+esc(s.footer||'')+'">'+
      '<label for="sIcp">ICP 备案号<span class="lab-note">备案通过后填这里，会显示在页脚</span></label>'+
      '<input id="sIcp" value="'+esc(s.icp||'')+'" placeholder="豫ICP备xxxxxxxx号">'+
      '<label for="sContact">反馈邮箱<span class="lab-note">页脚、关于页、反馈页显示它，网页上交的反馈也转发到这里</span></label>'+
      '<input id="sContact" type="email" value="'+esc(s.contact||'')+'" placeholder="you@example.com">'+
      '<div class="form-act"><button class="btn" id="btnSaveSite">保存站点信息</button></div>'+
    '</div>'+

    '<div class="card">'+
      '<h3 class="card-h">留言板<span class="lab-note" id="gbaCount"></span></h3>'+
      '<div class="fbl" id="gbAdmin"><p class="hint">加载中…</p></div>'+
    '</div>'+

    '<div class="card">'+
      '<h3 class="card-h">私信<span class="lab-note" id="fbCount"></span></h3>'+
      '<div class="fbl" id="fbAdmin"><p class="hint">加载中…</p></div>'+
    '</div>'+

    '<div class="card">'+
      '<h3 class="card-h">作品入口</h3>'+
      '<p class="hint">首页「作品」区块的卡片，每行一个。<br>'+
      '格式：<code>图标|标题|说明|链接|标签</code>（标签可留空）<br>'+
      '图标填线条图标名 <code>book</code> <code>robot</code> <code>game</code> <code>code</code> <code>note</code> <code>link</code>，'+
      '也可以填 emoji（会显示为灰色）</p>'+
      '<textarea id="sWorks" class="code" rows="5">'+esc(worksToText(s.works))+'</textarea>'+
      '<div class="form-act"><button class="btn" id="btnSaveWorks">保存作品入口</button></div>'+
    '</div>'+

    '<div class="card">'+
      '<h3 class="card-h">文章<span class="lab-note">共 '+POSTS.length+' 篇</span></h3>'+
      '<div class="form-act"><button class="btn" id="btnNewPost">＋ 写新文章</button></div>'+
      draftsHtml()+
      '<div class="posts">'+(POSTS.length?POSTS.map(p=>
        '<div class="post post-row"><div class="pd">'+fmtDate(p.date)+'</div>'+
        '<div class="pc"><h3>'+esc(p.title)+'</h3><div class="ps">/'+esc(p.slug)+'</div></div>'+
        '<button class="btn ghost sm" data-edit="'+esc(p.id)+'">编辑</button>'+
        '<button class="btn ghost sm" data-del="'+esc(p.id)+'">删除</button></div>').join(''):'<p class="hint">还没有文章</p>')+
      '</div>'+
    '</div>'+
  '</div></section>';
}
function worksToText(w){return (w||[]).map(x=>[x.icon||'link',x.title,x.desc||'',x.url||'',x.tag||''].join('|')).join('\n');}
function textToWorks(t){
  return String(t||'').split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{
    const a=l.split('|').map(x=>x.trim());
    return {icon:a[0]||'link',title:a[1]||'',desc:a[2]||'',url:a[3]||'#',tag:a[4]||''};
  }).filter(x=>x.title);
}
function bindAdmin(){
  const applySavedSite=res=>{ if(res&&res.site)SITE=res.site; applySite(); };
  $('#btnSaveSite').addEventListener('click',async()=>{
    try{
      const r=await api('/api/admin/site',{body:Object.assign({},SITE,{
        name:$('#sName').value,tagline:$('#sTagline').value,intro:$('#sIntro').value,
        avatar:$('#sAvatar').value,footer:$('#sFooter').value,icp:$('#sIcp').value,contact:$('#sContact').value.trim()})});
      applySavedSite(r); toast('站点信息已保存');
    }catch(e){toast('保存失败：'+e.message);}
  });
  loadFeedbackAdmin();
  loadGuestbookAdmin();
  $('#btnSaveWorks').addEventListener('click',async()=>{
    try{
      const r=await api('/api/admin/site',{body:Object.assign({},SITE,{works:textToWorks($('#sWorks').value)})});
      applySavedSite(r); toast('作品入口已保存');
    }catch(e){toast('保存失败：'+e.message);}
  });
  $('#btnNewPost').addEventListener('click',()=>showPostEditor(null));
  $$('#view [data-draft]').forEach(b=>b.addEventListener('click',async()=>{
    try{const r=await api('/api/admin/drafts/'+encodeURIComponent(b.dataset.draft));showPostEditor(null,r.draft);}
    catch(e){toast('打开草稿失败：'+e.message);}
  }));
  $$('#view [data-draftdel]').forEach(b=>b.addEventListener('click',async()=>{
    if(!confirm('丢弃这份草稿？正文就找不回来了。'))return;
    try{await api('/api/admin/drafts?id='+encodeURIComponent(b.dataset.draftdel),{method:'DELETE'});
      toast('已丢弃');await loadDrafts();render();}
    catch(e){toast('丢弃失败：'+e.message);}
  }));
  $$('#view [data-edit]').forEach(b=>b.addEventListener('click',async()=>{
    const d=await api('/api/posts/'+b.dataset.edit);
    showPostEditor(d.post);
  }));
  $$('#view [data-del]').forEach(b=>b.addEventListener('click',async()=>{
    if(!confirm('确定删除这篇文章？'))return;
    try{await api('/api/admin/posts?id='+encodeURIComponent(b.dataset.del),{method:'DELETE'});
      toast('已删除'); await loadPosts(); render();}
    catch(e){toast('删除失败：'+e.message);}
  }));
}
/* ---------- 后台：用户反馈 ---------- */
const FB_LABEL={idea:'想法',feature:'功能建议',bug:'问题反馈',other:'其他'};
async function loadFeedbackAdmin(){
  const box=$('#fbAdmin');
  let d;
  try{d=await api('/api/admin/feedback');}
  catch(e){box.innerHTML='<p class="hint">反馈加载失败：'+esc(e.message)+'</p>';return;}
  const list=d.feedback||[], open=list.filter(f=>!f.done).length;
  $('#fbCount').textContent=list.length?('共 '+list.length+' 条 · '+open+' 条没处理'):'';
  box.innerHTML=(d.mail?'':'<p class="hint">发信邮箱还没配（服务器上 website mail setup），反馈只存在这里、不会转发到邮箱。</p>')+
    (list.length?list.map(f=>'<div class="fb'+(f.done?' done':'')+'">'+
      '<div class="fh"><b>'+esc(FB_LABEL[f.kind]||'反馈')+'</b><span>'+ago(f.ts)+'</span>'+
      '<span>'+esc(f.user?f.user:'游客')+'</span>'+(f.contact?'<span>联系：'+esc(f.contact)+'</span>':'')+
      (f.page?'<span>'+esc(f.page)+'</span>':'')+'</div>'+
      '<div class="fc">'+esc(f.content)+'</div>'+
      '<div class="fa"><button class="btn ghost sm" data-fbdone="'+esc(f.id)+'" data-v="'+(f.done?'0':'1')+'">'+(f.done?'标为没处理':'标为已处理')+'</button>'+
      '<button class="btn ghost sm" data-fbdel="'+esc(f.id)+'">删除</button></div></div>').join('')
    :'<p class="hint">还没有人提反馈。</p>');
  $$('#fbAdmin [data-fbdone]').forEach(b=>b.addEventListener('click',async()=>{
    try{await api('/api/admin/feedback',{body:{id:b.dataset.fbdone,done:b.dataset.v==='1'}});loadFeedbackAdmin();}
    catch(e){toast('操作失败：'+e.message);}
  }));
  $$('#fbAdmin [data-fbdel]').forEach(b=>b.addEventListener('click',async()=>{
    if(!confirm('删掉这条反馈？'))return;
    try{await api('/api/admin/feedback?id='+encodeURIComponent(b.dataset.fbdel),{method:'DELETE'});loadFeedbackAdmin();}
    catch(e){toast('删除失败：'+e.message);}
  }));
}

/* ---------- 后台：留言板（隐藏 / 置顶 / 回复 / 删除） ---------- */
async function loadGuestbookAdmin(){
  const box=$('#gbAdmin');
  let d;
  try{d=await api('/api/admin/guestbook');}
  catch(e){box.innerHTML='<p class="hint">留言板加载失败：'+esc(e.message)+'</p>';return;}
  const list=d.messages||[];
  $('#gbaCount').textContent=list.length?('共 '+list.length+' 条'):'';
  box.innerHTML=list.length?list.map(m=>'<div class="fb'+(m.hidden?' done':'')+'">'+
      '<div class="fh"><b>'+esc(m.name||'无名')+'</b>'+(m.verified?'<span>登录用户</span>':'<span>游客</span>')+'<span>'+ago(m.ts)+'</span>'+
      (m.pinned?'<span>置顶</span>':'')+(m.hidden?'<span>已隐藏</span>':'')+'</div>'+
      '<div class="fc">'+esc(m.content)+'</div>'+
      (m.reply&&m.reply.content?'<div class="fc" style="color:var(--acc)">回复：'+esc(m.reply.content)+'</div>':'')+
      '<div class="fa">'+
        '<button class="btn ghost sm" data-gb="'+esc(m.id)+'" data-k="pinned" data-v="'+(m.pinned?'0':'1')+'">'+(m.pinned?'取消置顶':'置顶')+'</button>'+
        '<button class="btn ghost sm" data-gb="'+esc(m.id)+'" data-k="hidden" data-v="'+(m.hidden?'0':'1')+'">'+(m.hidden?'重新显示':'隐藏')+'</button>'+
        '<button class="btn ghost sm" data-gbreply="'+esc(m.id)+'">'+(m.reply&&m.reply.content?'改回复':'回复')+'</button>'+
        '<button class="btn ghost sm" data-gbdel="'+esc(m.id)+'">删除</button></div></div>').join('')
    :'<p class="hint">还没有留言。</p>';
  $$('#gbAdmin [data-gb]').forEach(b=>b.addEventListener('click',async()=>{
    const body={id:b.dataset.gb};body[b.dataset.k]=b.dataset.v==='1';
    try{await api('/api/admin/guestbook',{body});loadGuestbookAdmin();}catch(e){toast('操作失败：'+e.message);}
  }));
  $$('#gbAdmin [data-gbreply]').forEach(b=>b.addEventListener('click',async()=>{
    const m=list.find(x=>x.id===b.dataset.gbreply);
    const t=prompt('回复（留空就是删掉回复）',(m&&m.reply&&m.reply.content)||'');
    if(t===null)return;
    try{await api('/api/admin/guestbook',{body:{id:b.dataset.gbreply,reply:t.trim()}});loadGuestbookAdmin();}catch(e){toast('回复失败：'+e.message);}
  }));
  $$('#gbAdmin [data-gbdel]').forEach(b=>b.addEventListener('click',async()=>{
    if(!confirm('删掉这条留言？删了就找不回来了。'))return;
    try{await api('/api/admin/guestbook?id='+encodeURIComponent(b.dataset.gbdel),{method:'DELETE'});loadGuestbookAdmin();}
    catch(e){toast('删除失败：'+e.message);}
  }));
}

/* ---------- 草稿 ---------- */
function ago(ts){
  const n=Date.now()-Number(ts||0);
  if(!ts)return '';
  if(n<60000)return '刚刚';
  if(n<3600000)return Math.floor(n/60000)+' 分钟前';
  if(n<86400000)return Math.floor(n/3600000)+' 小时前';
  const d=new Date(Number(ts));
  return (d.getMonth()+1)+'月'+d.getDate()+'日';
}
async function loadDrafts(){
  try{const d=await api('/api/admin/drafts');DRAFTS=d.drafts||[];}catch(e){DRAFTS=[];}
}
/* 草稿箱常驻显示：只在「有草稿」时才出现的话，没人知道这个功能存在（这就是「找不到入口」的原因）。
   没有草稿时给一行说明，顺手把「会自动存」这件事告诉作者。 */
function draftsHtml(){
  if(!DRAFTS.length){
    return '<div class="drafts"><div class="dh">草稿箱</div>'+
      '<p class="hint" style="margin:2px 0 0">空的。写文章时会自动存到这里，关掉页面也丢不了。</p></div>';
  }
  return '<div class="drafts"><div class="dh">草稿箱 · '+DRAFTS.length+' 份没发布的</div>'+
    DRAFTS.map(d=>'<div class="dr"><span class="dt">'+esc(d.title||'（还没写标题）')+'</span>'+
      '<span class="dd">'+ago(d.updatedAt)+'</span>'+
      '<button class="btn ghost sm" data-draft="'+esc(d.id)+'">继续写</button>'+
      '<button class="btn ghost sm" data-draftdel="'+esc(d.id)+'">丢弃</button></div>').join('')+
    '</div>';
}
/* 在光标处插入；光标不在正文框里就追加到末尾 */
function insertAt(ta,text){
  const focused=document.activeElement===ta;
  const s=focused?ta.selectionStart:ta.value.length;
  const e=focused?ta.selectionEnd:ta.value.length;
  const pre=(s>0&&ta.value.slice(s-1,s)!=='\n')?'\n\n':'';
  ta.value=ta.value.slice(0,s)+pre+text+ta.value.slice(e);
  ta.selectionStart=ta.selectionEnd=s+pre.length+text.length;
  ta.focus();
}
function showPostEditor(post,prefill){
  const src=prefill||post||{title:'',slug:'',date:new Date().toISOString().slice(0,10),tags:[],summary:'',content:''};
  const postId=(post&&post.id)||(prefill&&prefill.postId)||'';
  /* 新文章的草稿 id 必须是固定的，否则关掉页面再开就找不回上次那半篇 */
  const draftId=postId?('post-'+postId):'new';
  showModal({wide:true,body:
    '<h3>'+(postId?'编辑文章':'写新文章')+'<button class="icon-btn" data-close>✕</button></h3>'+
    '<div id="pFind"></div>'+
    '<label for="pTitle">标题</label><input id="pTitle" value="'+esc(src.title)+'">'+
    '<div class="ed-head"><label for="pContent">正文（Markdown）</label>'+
    '<button class="btn ghost sm" id="pImg" type="button">＋ 插图</button>'+
    '<input type="file" id="pFile" accept="image/png,image/jpeg,image/gif,image/webp" style="display:none"></div>'+
    /* 样式清单：写文章时得看得见每种样式怎么写才生效，所以放在正文框正上方 */
    '<details class="hint ed-tip"><summary>Markdown 写法</summary>'+
    '块级（各自独立成行即可，不用特意空行）：'+
    '<code># 标题</code> <code>## 标题</code> <code>### 小标题</code> · '+
    '<code>&gt; 引用</code> · <code>- 列表</code> <code>1. 编号列表</code> · <code>``` 代码块 ```</code><br>'+
    '行内：<code>**粗体**</code> <code>*斜体*</code> <code>`行内代码`</code> '+
    '<code>[文字](链接)</code> <code>![说明](图片地址)</code><br>'+
    '图片直接点上面的「＋ 插图」上传，会自动插好 Markdown。</details>'+
    '<textarea id="pContent" rows="14" style="font-family:var(--mono);font-size:13px">'+esc(src.content||'')+'</textarea>'+
    '<div class="row2"><div><label for="pDate">日期</label><input id="pDate" value="'+esc(src.date)+'" placeholder="2026-09-30"></div>'+
    '<div><label for="pSlug">短链（留空自动生成）</label><input id="pSlug" value="'+esc(src.slug||'')+'" placeholder="my-first-post"></div></div>'+
    '<label for="pTags">标签（逗号分隔）</label><input id="pTags" value="'+esc((src.tags||[]).join(','))+'">'+
    '<label for="pSummary">摘要（列表页显示）</label><textarea id="pSummary" rows="2">'+esc(src.summary||'')+'</textarea>'+
    '<label style="display:flex;align-items:center;gap:7px;margin:4px 0 10px"><input type="checkbox" id="pPin" style="width:auto;margin:0" '+(src.pinned?'checked':'')+'> 置顶</label>'+
    '<div class="msg err" id="pMsg"></div>'+
    '<div class="ed-foot"><span class="ed-draft" id="pDraft"></span>'+
    '<span class="grow" style="flex:1"></span>'+
    '<button class="btn" id="pSave">保存</button>'+
    '<button class="btn ghost" data-close>取消</button></div>'});

  let dirty=false,timer=null,snap=null,saving=false;
  const mark=(t,on)=>{const e=$('#pDraft');if(e){e.textContent=t;e.classList.toggle('on',!!on);}};
  /* 快照在读 DOM 的时候就定下来：弹窗一关 DOM 就没了，但快照还在，关窗时还能抢救一次 */
  function read(){
    snap={id:draftId,postId:postId,title:$('#pTitle').value,slug:$('#pSlug').value.trim(),
      date:$('#pDate').value,
      tags:$('#pTags').value.split(/[,，]/).map(s=>s.trim()).filter(Boolean),
      summary:$('#pSummary').value,content:$('#pContent').value,pinned:$('#pPin').checked};
    return snap;
  }
  function flush(){
    if(!dirty||!snap||saving)return;
    saving=true;dirty=false;
    const body=snap;
    api('/api/admin/drafts',{body:body}).then(()=>{
      const d=new Date();
      mark('草稿已保存 '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2),true);
      loadDrafts();
    }).catch(()=>{dirty=true;mark('草稿没存上（检查网络）',false);}).then(()=>{saving=false;});
  }
  function touch(){
    read();dirty=true;mark('写着呢…',false);
    if(timer)clearTimeout(timer);
    timer=setTimeout(flush,1000);
  }
  ['pTitle','pSlug','pDate','pTags','pSummary','pContent'].forEach(id=>$('#'+id).addEventListener('input',touch));
  $('#pPin').addEventListener('change',touch);
  /* 关弹窗（✕ / 取消 / 点遮罩）之前把没存的那一秒补上 */
  $$('#modalRoot [data-close]').forEach(b=>b.addEventListener('click',flush));
  $('#modalRoot .ov').addEventListener('click',e=>{if(e.target===e.currentTarget)flush();});
  window.addEventListener('beforeunload',flush);

  /* 有旧草稿就提示一下；内容和当前表单一样就不用打扰 */
  api('/api/admin/drafts/'+encodeURIComponent(draftId)).then(r=>{
    const d=r&&r.draft;
    if(!d||!String(d.content||'').trim())return;
    const same=String(d.content)===src.content&&String(d.title||'')===String(src.title||'')
      &&String(d.summary||'')===String(src.summary||'')&&String(d.slug||'')===String(src.slug||'');
    if(same)return;
    $('#pFind').innerHTML='<div class="ed-find"><span>找到 '+ago(d.updatedAt)+'写了一半的草稿</span>'+
      '<span class="grow"></span><button class="btn sm" id="pRestore" type="button">恢复</button>'+
      '<button class="btn ghost sm" id="pDrop" type="button">丢弃</button></div>';
    $('#pRestore').addEventListener('click',()=>{
      $('#pTitle').value=d.title||'';$('#pSlug').value=d.slug||'';$('#pDate').value=d.date||'';
      $('#pTags').value=(d.tags||[]).join(',');$('#pSummary').value=d.summary||'';
      $('#pContent').value=d.content||'';$('#pPin').checked=!!d.pinned;
      $('#pFind').innerHTML='';read();mark('已恢复草稿',true);
    });
    $('#pDrop').addEventListener('click',()=>{
      api('/api/admin/drafts?id='+encodeURIComponent(draftId),{method:'DELETE'}).catch(()=>{});
      $('#pFind').innerHTML='';loadDrafts();
    });
  }).catch(()=>{});

  $('#pImg').addEventListener('click',()=>$('#pFile').click());
  $('#pFile').addEventListener('change',()=>{
    const f=$('#pFile').files&&$('#pFile').files[0];
    if(!f)return;
    const btn=$('#pImg'),old=btn.textContent;
    btn.disabled=true;btn.textContent='上传中…';
    $('#pMsg').textContent='';
    api('/api/admin/upload?name='+encodeURIComponent(f.name),{raw:f,type:f.type||'application/octet-stream'})
      .then(r=>{
        insertAt($('#pContent'),'!['+String(f.name).replace(/\.[^.]+$/,'')+']('+r.url+')');
        touch();mark('图片已插入',true);
      })
      .catch(e=>{$('#pMsg').textContent='插图失败：'+e.message;})
      .then(()=>{btn.disabled=false;btn.textContent=old;$('#pFile').value='';});
  });

  $('#pSave').addEventListener('click',async()=>{
    const b=read();
    const body={id:postId||undefined,title:b.title,slug:b.slug,date:b.date,
      tags:b.tags,summary:b.summary,content:b.content,pinned:b.pinned};
    try{
      await api('/api/admin/posts',{body});
      /* 发布成功，草稿使命结束 */
      dirty=false;if(timer)clearTimeout(timer);
      api('/api/admin/drafts?id='+encodeURIComponent(draftId),{method:'DELETE'}).catch(()=>{});
      closeModal();toast('已保存');await loadDrafts();await loadPosts();render();
    }catch(e){$('#pMsg').textContent='保存失败：'+e.message;}
  });
}

