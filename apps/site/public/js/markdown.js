/* Markdown 渲染器。这里是全站唯一一处「把每种样式都注释清楚」的地方 —— 特例：
   排版语法是给人看的接口，写文章得知道每种样式怎么写才生效。其余代码保持少注释。 */
function md(src){
  let s=String(src==null?'':src).replace(/\r\n/g,'\n');
  const stash=[];
  const keep=html=>'\u0000'+(stash.push(html)-1)+'\u0000';
  /* 链接白名单：只放行这几种开头，其余（javascript: data: 等）一律丢掉，防注入 */
  const safeUrl=u=>/^(https?:|\/|#|mailto:)/i.test(u)?u:'';

  /* 一、先把代码抽出来藏好：代码里的 # - > * 只是普通字符，不能被当成排版标记，
     所以先把整段代码换成占位符，等全篇解析完再放回去。 */

  /* 围栏代码块：``` 开头、``` 结尾；语言名可写可不写（```js 也行），中间可跨多行 */
  s=s.replace(/```[^\n]*\n([\s\S]*?)```/g,(m,code)=>keep('<pre><code>'+esc(code.replace(/\n+$/,''))+'</code></pre>'));
  /* 只写一个 ``` 把内容包住的兜底写法 */
  s=s.replace(/```([\s\S]*?)```/g,(m,code)=>keep('<pre><code>'+esc(code)+'</code></pre>'));
  /* 行内代码：`这样` —— 单反引号包住一小段 */
  s=s.replace(/`([^`]+)`/g,(m,c)=>keep('<code>'+esc(c)+'</code>'));

  /* 二、行内样式：写在一行文字内部的东西 */
  const inl=t=>esc(t)
    /* 粗体：**这样** */
    .replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
    /* 斜体：*这样* 。前面必须不是 * ，否则会把上面粗体的第二个 * 抢走 */
    .replace(/(^|[^*])\*([^*]+)\*/g,'$1<em>$2</em>')
    /* 图片：![说明](图片地址) —— 地址过白名单，不安全就整段丢掉 */
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g,(m,alt,url)=>{const u=safeUrl(url);return u?keep('<img src="'+u+'" alt="'+alt+'">'):'';})
    /* 链接：[文字](链接地址) —— 同样过白名单，外链带 rel="noopener" */
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,(m,txt,url)=>{const u=safeUrl(url);return u?'<a href="'+u+'" target="_blank" rel="noopener">'+txt+'</a>':m;});

  /* 三、块级样式：逐行判定，遇到空行收束。
     不用「先按空行切成大块」是因为那样有三种毛病：`# 标题` 紧贴正文会把整段吞进标题；
     正文紧挨列表会让正文那一行消失；正文后紧跟 `>` 引用则引用完全不生效。
     逐行判定后这些写法都能正确分段，不必强迫每两行之间加空行。 */
  const lines=String(s).split('\n');
  const out=[];
  const isCode =t=>/^\u0000\d+\u0000$/.test(t);   /* 整行就是一个代码占位符 */
  const isHead =t=>/^#{1,3}\s/.test(t);           /* # ## ### 后必须跟一个空格 */
  const isQuote=t=>/^>\s?/.test(t);               /* > 引用 */
  const isUl   =t=>/^[-*]\s/.test(t);             /* - 或 * 开头，后跟空格 */
  const isOl   =t=>/^\d+\.\s/.test(t);            /* 1. 2. 3. 开头 */
  const HEAD=/^(#{1,3})\s/;
  let i=0;

  while(i<lines.length){
    const t=lines[i].trim();
    if(!t){ i++; continue; }

    /* 整行代码块：原样放回占位符，最后统一还原 */
    if(isCode(t)){ out.push(t); i++; continue; }

    /* 标题：# 一级、## 二级、### 三级。
       # 和 ## 都输出 h2 —— 文章标题本身已经是页面上的 h1，正文里再出 h1 会乱套 */
    if(isHead(t)){
      const lv=HEAD.exec(t)[1].length;
      const body=inl(t.replace(/^#{1,3}\s/,''));
      out.push(lv===3?'<h3>'+body+'</h3>':'<h2>'+body+'</h2>');
      i++; continue;
    }

    /* 引用：连续的 > 行合成一个引用块；行内的 \n 保留（浏览器会当空格，整段缩进显示） */
    if(isQuote(t)){
      const buf=[];
      while(i<lines.length&&isQuote(lines[i].trim())){ buf.push(lines[i].trim().replace(/^>\s?/,'')); i++; }
      out.push('<blockquote>'+inl(buf.join('\n'))+'</blockquote>');
      continue;
    }

    /* 无序列表：连续的 - 或 * 行合成一个 <ul> */
    if(isUl(t)){
      const buf=[];
      while(i<lines.length&&isUl(lines[i].trim())){ buf.push('<li>'+inl(lines[i].trim().replace(/^[-*]\s/,''))+'</li>'); i++; }
      out.push('<ul>'+buf.join('')+'</ul>');
      continue;
    }

    /* 有序列表：连续的 1. 2. 3. 行合成一个 <ol> */
    if(isOl(t)){
      const buf=[];
      while(i<lines.length&&isOl(lines[i].trim())){ buf.push('<li>'+inl(lines[i].trim().replace(/^\d+\.\s/,''))+'</li>'); i++; }
      out.push('<ol>'+buf.join('')+'</ol>');
      continue;
    }

    /* 普通段落：一直吃到空行、或下一个块级标记出现为止。
       段内单个换行保留成 <br>，所以同一段里不想分行就别敲回车 */
    const para=[t]; i++;
    while(i<lines.length){
      const n=lines[i].trim();
      if(!n||isCode(n)||isHead(n)||isQuote(n)||isUl(n)||isOl(n))break;
      para.push(n); i++;
    }
    out.push('<p>'+inl(para.join('\n')).replace(/\n/g,'<br>')+'</p>');
  }

  /* 把藏起来的代码放回去 */
  return out.join('').replace(/\u0000(\d+)\u0000/g,(m,idx)=>stash[idx]||'');
}

