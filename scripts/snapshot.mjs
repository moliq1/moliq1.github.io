import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Script } from 'node:vm';
const read = file => readFileSync(file, 'utf8');
const base = process.env.MO_BASE_PATH || '/';
const html = read('dist/index.html');
const { index, topics } = JSON.parse(html.match(/<script id="catalog"[^>]*>(.*?)<\/script>/s)[1]);
const paths = [
  '', 'topics', 'archive', 'about',
  ...topics.map(t => 'topics/' + t.id),
  ...index.map(n => 'notes/' + n.slug),
];
const pages = paths.map(path => {
  const page = read('dist/' + (path ? path + '/' : '') + 'index.html');
  const title = page.match(/<title>(.*?)<\/title>/s)[1].replaceAll('"', '&quot;');
  const body = page.match(/<main[^>]*>(.*?)<\/main>/s)[1].replaceAll('href="#', 'href="#' + path + '/');
  return '<template data-path="' + (path || 'home') + '" data-title="' + title + '">' + body + '</template>';
}).join('');
const code = [read('scripts/offline.js'), read('src/lib/reader.js')].join('\n');
new Script(code);
const out = html
  .replace('<body ', '<body data-offline ')
  .replace(/(<main[^>]*>).*?<\/main>/s, (_, tag) => tag + '</main>' + pages)
  .replace('</body>', () => '<script>' + code + '</script></body>')
  .replaceAll(base + 'mo.svg', 'data:image/svg+xml;base64,' + readFileSync('dist/mo.svg').toString('base64'))
  .replace(/href="(\/[^"]*)"/g, (value, href) => {
    const path = href.slice(base.length).replace(/\/$/, '');
    return href.startsWith(base) && paths.includes(path) ? 'href="#' + (path || 'home') + '"' : value;
  });
if (/ (?:href|src)="\/|url\(\//.test(out))
  throw Error('发现尚未内嵌的资源，请用本地服务预览，或扩展快照脚本。');
mkdirSync('.preview', { recursive: true });
writeFileSync('.preview/Mo-Notes.html', out);
console.log('已生成 .preview/Mo-Notes.html');
