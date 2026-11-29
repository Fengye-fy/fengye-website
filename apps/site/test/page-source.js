'use strict';
const fs = require('fs');
const path = require('path');

// 现有 DOM 桩仍执行同一份页面代码；将外部文件读入，不启动浏览器或服务器。
module.exports = function pageSource(file) {
  const root = path.dirname(file);
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace('<link rel="stylesheet" href="/css/site.css">', () => '<style>' + fs.readFileSync(path.join(root, 'css/site.css'), 'utf8') + '</style>');
  const scripts = [];
  html = html.replace(/<script src="(\/js\/[^"?]+)(?:\?[^"<>]*)?"><\/script>/g, (_, url) => {
    if (url === '/js/main.js') scripts.push(fs.readFileSync(path.join(root, 'js/admin.js'), 'utf8'));
    scripts.push(fs.readFileSync(path.join(root, url.slice(1)), 'utf8'));
    return '';
  });
  return html.replace('</body>', () => '<script>' + scripts.join('\n') + '</script>\n</body>');
};
