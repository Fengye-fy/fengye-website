'use strict';

function wrap(handler) {
  return (req, res) => {
    req.requestError = error => {
      console.error('[request]', req.method, String(req.url).split('?')[0], error);
      if (res.writableEnded || res.destroyed) return;
      if (res.headersSent) { res.destroy(); return; }
      const code = error instanceof URIError || error.code === 'ERR_INVALID_URL' ? 400 : (error.statusCode || 500);
      const message = code === 400 ? '请求格式不正确' : code === 413 ? '请求内容过大' :
        error.code === 'PERSIST_FAILED' ? '保存失败，请稍后重试' : '服务暂时不可用，请稍后重试';
      const body = JSON.stringify({ error: message });
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
    };
    invoke(req, () => handler(req, res));
  };
}

function invoke(req, action) {
  try { Promise.resolve(action()).catch(req.requestError); }
  catch (error) { req.requestError(error); }
}

function readBody(req, callback, limit = 1e6) {
  const chunks = [];
  let size = 0, done = false;
  req.on('data', chunk => {
    if (done) return;
    size += chunk.length;
    if (size > limit) {
      done = true;
      chunks.length = 0;
      const error = new Error('request body too large');
      error.statusCode = 413;
      req.requestError(error);
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    let value;
    try { value = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; }
    catch (_) { value = null; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) value = null;
    invoke(req, () => callback(value));
  });
  req.on('error', error => { if (!done) { done = true; req.requestError(error); } });
  req.on('aborted', () => { done = true; chunks.length = 0; });
}

module.exports = { wrap, invoke, readBody };
