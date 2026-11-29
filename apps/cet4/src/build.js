const fs = require('fs'), path = require('path'), crypto = require('crypto');
const words = JSON.parse(fs.readFileSync(path.join(__dirname, 'cet4_words.json'), 'utf8'));
const wordScript = 'const BUILTIN_WORDS=' + JSON.stringify(words).replace(/</g, '\u003c') + ';';
const syncScript = fs.readFileSync(path.join(__dirname, 'sync.js'), 'utf8');
const template = fs.readFileSync(path.join(__dirname, 'app_template.html'), 'utf8');
const output = path.join(__dirname, '..', 'public');
fs.mkdirSync(output, { recursive: true });
function asset(name, source) {
  const hash = crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);
  const file = name + '.' + hash + '.js';
  fs.writeFileSync(path.join(output, file), source);
  return './' + file;
}
const html = template.replace('__WORDS_URL__', asset('words', wordScript)).replace('__SYNC_URL__', asset('sync', syncScript));
fs.writeFileSync(path.join(output, 'index.html'), html);
if (process.argv.includes('--standalone')) {
  const standalone = template.replace('<script src="__WORDS_URL__"></script>', () => '<script>' + wordScript + '</script>')
    .replace('<script src="__SYNC_URL__"></script>', () => '<script>' + syncScript + '</script>');
  fs.writeFileSync(path.join(__dirname, '..', 'CET4背单词.html'), standalone);
}
console.log('OK words:', words.length, 'HTML bytes:', Buffer.byteLength(html));
