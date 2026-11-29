'use strict';
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

function writeJSON(file, value) {
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + randomBytes(8).toString('hex') + '.tmp');
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, JSON.stringify(value, null, 2));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (cause) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
    try { fs.unlinkSync(tmp); } catch (_) {}
    const error = new Error('保存失败，请稍后重试', { cause });
    error.code = 'PERSIST_FAILED';
    error.statusCode = 503;
    throw error;
  }
}

module.exports = { writeJSON };
