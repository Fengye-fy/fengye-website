'use strict';
/* 作品的线稿字形（作品星环上的「珠子」和专属页的大图标都用它）与两个桌面作品的专属页内容。
   字形统一 64×64、细线、不填色，颜色跟随 currentColor。 */
const GLYPH={
  vocab:'<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M10 16c8-3 15-2 22 3 7-5 14-6 22-3v32c-8-3-15-2-22 3-7-5-14-6-22-3z"/><path d="M32 19v32"/><path d="M45 6l1.6 3.8L50.5 11l-3.9 1.4L45 16l-1.6-3.6L39.5 11l3.9-1.2z"/></svg>',
  game:'<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M50 12 14 30l14 5 5 15z"/><path d="M28 35 50 12"/><path d="M12 48h.01M18 54h.01M8 40h.01M22 58h.01" stroke-width="3"/></svg>',
  board:'<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="9" y="14" width="22" height="32" rx="4" transform="rotate(-12 20 30)"/><path d="M20 24l4 6-4 6-4-6z" transform="rotate(-12 20 30)"/><rect x="33" y="28" width="23" height="23" rx="5"/><path d="M39 34h.01M44.5 39.5h.01M50 45h.01" stroke-width="4"/></svg>',
  bot:'<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M12 14h40a6 6 0 0 1 6 6v20a6 6 0 0 1-6 6H30l-12 9v-9h-6a6 6 0 0 1-6-6V20a6 6 0 0 1 6-6z"/><path d="M24 28v4M40 28v4"/><path d="M26 37c4 3 8 3 12 0"/></svg>',
  coco:'<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="7" y="12" width="50" height="40" rx="6"/><path d="M7 21h50"/><path d="M18 36c4-7 9-10 14-10s10 3 14 10c-4 7-9 10-14 10s-10-3-14-10z"/><circle cx="32" cy="36" r="4.5"/></svg>',
  bench:'<svg viewBox="0 0 64 64" aria-hidden="true"><rect x="6" y="10" width="52" height="44" rx="6"/><path d="M28 10v44M28 32h30"/><path d="M12 22l5 4-5 4M34 20l5 4-5 4M34 42l5 4-5 4"/><path d="M19 30h5M41 28h6M41 50h6"/></svg>',
  star:'<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 8l5 17 17 7-17 7-5 17-5-17-17-7 17-7z"/></svg>'
};
/* 专属页：只放两个桌面作品（背单词、游戏、机器人本身就是网页，点进去直接用） */
const SHOWCASE={
  coco:{
    key:'coco',kind:'coco',name:'coco',cat:'Agent',ver:'v0.5.0',
    tagline:'只在自己工作区里干活的视觉 agent',
    lead:'窗口左边是 coco，右边是它的工作区。网页、桌面应用和安卓应用拼贴在一起，它只看这块地方，也只在这块地方动手。',
    shots:[],
    feats:[
      ['拼贴工作区','网页、开始菜单里的应用、WSA 安卓应用，按列排布在同一个窗口里'],
      ['只看自己的地方','靠截图看拼贴，用鼠标和键盘完成任务，碰不到工作区以外的东西'],
      ['分身','最多 12 个分身，各接一份任务，共享同一组拼贴'],
      ['任务计划','先列步骤、边做边更新；随时暂停，你接手，再让它继续'],
      ['本地文件夹','给工作区绑一个文件夹，读写里面的文件，再去操作拼贴']
    ],
    stack:['Electron','React','TypeScript','Windows 10 / 11'],
    links:[['GitHub','https://github.com/Fengye-fy/coco'],['下载','https://github.com/Fengye-fy/coco/releases'],['读文章','#/posts/coco']]
  },
  'linux-workbench':{
    key:'linux-workbench',kind:'bench',name:'Linux Workbench',cat:'Terminal',ver:'v0.3.1',
    tagline:'在 Windows 上管理各种 Linux 的终端工作台',
    lead:'本机的 WSL、远程的云服务器、Windows 的 PowerShell，都在一个窗口里：左边资源管理器，中间平铺终端，右边 agent CLI。',
    shots:[],
    feats:[
      ['WSL 与服务器','自动列出本机发行版；SSH 服务器可从 ~/.ssh/config 一键填入，多个终端共用一条连接'],
      ['平铺终端','沿长边对半拆分、拖缝隙调大小，新终端继承当前目录'],
      ['资源管理器','双击文件夹让终端 cd 过去，把文件拖进终端插入路径'],
      ['agent CLI','Claude Code、Codex、Gemini 在右侧平铺，可以选它跑在哪台主机上'],
      ['安装版与便携版','setup.exe 或 portable.exe，双击就用']
    ],
    stack:['Electron','React','TypeScript','xterm.js','node-pty','ssh2'],
    links:[['GitHub','https://github.com/Fengye-fy/linux-workbench'],['读文章','#/posts/linux-workbench']]
  }
};
const SHOWCASE_OF={coco:'coco',bench:'linux-workbench'};
