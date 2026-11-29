'use strict';
/* 线条图标：内联 SVG，统一 24×24、1.4 描边、圆头圆角，不依赖外部资源 */
/* 站标视图框 40×44 但只显示到 19px 宽，线宽按比例放大成 2.6 才看得见 */
const MARK_SVG='<svg viewBox="0 0 40 44" fill="none" stroke="currentColor" stroke-width="2.6" '+
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
  '<path pathLength="1" d="M31 8.5c-6.3 0-9.6 3.5-9.6 10.4v14.3c0 3.4-1.7 5.1-4.7 5.3"/>'+
  '<path pathLength="1" d="M12.5 18.9h17.6"/></svg>';
const ICO_SEARCH='<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/><path d="M15.4 15.4 20 20"/></svg>';
const ICO_SUN='<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
  '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2'+
  'M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"/></svg>';
const ICO_MOON='<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
  '<path d="M20.6 14.3A8.6 8.6 0 1 1 9.7 3.4a6.7 6.7 0 0 0 10.9 10.9z"/></svg>';
/* 作品卡片可用的线条图标；在后台「作品入口」的图标位填这里的名字即可 */
const ICO={
  link:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M10.3 13.7a4.3 4.3 0 0 0 6.1 0l2.6-2.6a4.3 4.3 0 0 0-6.1-6.1l-1.3 1.3"/>'+
    '<path d="M13.7 10.3a4.3 4.3 0 0 0-6.1 0l-2.6 2.6a4.3 4.3 0 0 0 6.1 6.1l1.3-1.3"/></svg>',
  book:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M4.2 5.2h1.6c2.6 0 4.6.7 6.2 2 1.6-1.3 3.6-2 6.2-2h1.6v12.1h-1.6c-2.3 0-4.3.7-6.2 2.1-1.9-1.4-3.9-2.1-6.2-2.1H4.2z"/>'+
    '<path d="M12 7.2v12.2"/></svg>',
  robot:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M5.5 9.8h13a2 2 0 0 1 2 2v6.4a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-6.4a2 2 0 0 1 2-2z"/>'+
    '<path d="M12 9.8V6.6M10.2 4.6h3.6M9.3 13.2v2M14.7 13.2v2"/></svg>',
  code:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M9.4 8.4 5 12l4.4 3.6M14.6 8.4 19 12l-4.4 3.6"/></svg>',
  note:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M4.5 19.5l1.1-4.2L16.4 4.5a1.9 1.9 0 0 1 2.7 0l.4.4a1.9 1.9 0 0 1 0 2.7L8.7 18.4z"/>'+
    '<path d="M14.9 6l3.1 3.1"/></svg>',
  game:'<svg class="i" viewBox="0 0 24 24" aria-hidden="true">'+
    '<path d="M12 4.2 4.2 19.4l7.8-3.9 7.8 3.9z"/><path d="M12 11.6v3.9"/></svg>'
};

