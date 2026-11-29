'use strict';
const fs = require('fs');
const path = require('path');
module.exports = function pageSource(file) {
  const html = fs.readFileSync(file, 'utf8');
  return html.replace(/<script src="(\.\/(?:words|sync)\.[0-9a-f]{16}\.js)"><\/script>/g,
    (_, url) => '<script>' + fs.readFileSync(path.resolve(path.dirname(file), url), 'utf8') + '</script>');
};
