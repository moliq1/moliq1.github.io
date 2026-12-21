import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
const base = process.env.MO_PAGES === '1' ? '/mo-notes-web/' : '/';
function checkPaths(page) {
  for (const [, url] of page.matchAll(/(?:\b(?:src|href)="|url\(["']?)(\/(?!\/)[^"')\s]*)/g)) {
    assert(url.startsWith(base), '路径没有包含站点前缀 ' + url);
    const path = decodeURIComponent(url.slice(base.length).split(/[?#]/)[0]);
    assert(!path.split('/').includes('..') && existsSync('dist/' + path), '无效的本地链接 ' + url);
  }
}
const html = readFileSync('dist/index.html', 'utf8');
checkPaths(html);
const raw = html.match(/<script id="catalog"[^>]*>(.*?)<\/script>/s);
assert(raw, '找不到搜索索引');
const { index, topics } = JSON.parse(raw[1]);
for (const t of topics) {
  assert(html.includes('href="#archive/' + t.id + '"'), '缺少专题入口 ' + t.id);
  assert(html.includes('data-filter="' + t.id + '"'), '缺少专题筛选 ' + t.id);
}
for (const entry of index) {
  assert.equal(entry.href, base + 'notes/' + entry.slug + '/');
  const detail = readFileSync('dist/' + entry.href.slice(base.length) + 'index.html', 'utf8');
  checkPaths(detail);
  for (const [, id] of detail.matchAll(/href="#([^"]+)"/g))
    assert(detail.includes('id="' + decodeURIComponent(id) + '"'), entry.slug + ' 找不到锚点 ' + id);
  for (const [, href] of detail.matchAll(/href="(\/(?:mo-notes-web\/)?notes\/[^"]+)"/g))
    assert(
      index.some((note) => note.href === href),
      entry.slug + ' 引用了不存在的文章 ' + href,
    );
  const headings = Array.from(detail.matchAll(/<h[23] id="([^"]+)"/g), (m) => m[1]);
  for (const slug of headings)
    assert(
      detail.split('href="#' + slug + '"').length >= 3,
      entry.slug + ' 缺少移动端或桌面端目录项 ' + slug,
    );
  assert(
    detail.includes('<article') && html.includes('href="' + entry.href + '"'),
    '笔记链接无效 ' + entry.slug,
  );
}
for (const path of ['dist/title.otf', 'dist/mo.svg', 'dist/font-license.txt'])
  assert(existsSync(path), path);
for (const [, attributes, body] of html.matchAll(/<script([^>]*)>(.*?)<\/script>/gs)) {
  if (!attributes.includes('application/json')) new Script(body);
}
console.log('验证通过。专题 ' + topics.length + ' 个，公开笔记 ' + index.length + ' 篇。');
