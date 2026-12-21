import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const data = (file, type) =>
  'data:' + type + ';base64,' + readFileSync('dist/' + file).toString('base64');
const html = readFileSync('dist/index.html', 'utf8');
const { index } = JSON.parse(html.match(/<script id="catalog"[^>]*>(.*?)<\/script>/s)[1]);
const pages = index
  .map((n) => {
    const markup = readFileSync('dist' + n.href + 'index.html', 'utf8').match(
      /<main[^>]*>(.*?)<\/main>/s,
    )[1];
    const body = markup
      .replaceAll('href="#', 'href="#notes/' + n.slug + '/')
      .replaceAll('href="/#', 'href="#');
    return '<template data-entry="' + n.slug + '">' + body + '</template>';
  })
  .join('');
const start = index.find((n) => n.slug === 'cordis-01');
const out = html
  .replace('<body ', start ? '<body data-start="notes/' + start.slug + '" ' : '<body ')
  .replace('</main>', () => '<div id="offline-reader" hidden></div>' + pages + '</main>')
  .replace(/href="\/notes\/([a-z0-9-]+)\/"/g, 'href="#notes/$1"')
  .replaceAll('/title.otf', data('title.otf', 'font/otf'))
  .replaceAll('/mo.svg', data('mo.svg', 'image/svg+xml'))
  .replace(
    '</head>',
    '<!-- ' + readFileSync('dist/font-license.txt', 'utf8').replaceAll('--', '  ') + ' -->\n</head>',
  );
if (/ (?:href|src)="\/|url\(\//.test(out))
  throw Error('发现尚未内嵌的资源，请用本地服务预览，或扩展快照脚本。');
mkdirSync('.preview', { recursive: true });
writeFileSync('.preview/Mo-Notes.html', out);
console.log('已生成 .preview/Mo-Notes.html');
