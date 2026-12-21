import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
const base = process.env.MO_BASE_PATH || '/';
function checkPaths(page) {
  for (const [, url] of page.matchAll(/(?:\b(?:src|href)="|url\(["']?)(\/(?!\/)[^"')\s]*)/g)) {
    assert(url.startsWith(base), '路径没有包含站点前缀 ' + url);
    const path = decodeURIComponent(url.slice(base.length).split(/[?#]/)[0]);
    assert(!path.split('/').includes('..') && existsSync('dist/' + path + (!path || path.endsWith('/') ? 'index.html' : '')), '无效的本地链接 ' + url);
  }
}
function page(path, section) {
  const html = readFileSync('dist/' + path + 'index.html', 'utf8');
  checkPaths(html);
  assert(!/<time\b/i.test(html), '文章日期不应出现在页面 ' + path);
  assert(!/纳米\s*AI|namiai\.tech|NamiDSH|aa1143/i.test(html), '公开页面包含旧课程品牌标识 ' + path);
  assert(html.includes('data-nav="topics" href="' + base + 'topics/"'), '专题必须有独立网址');
  assert(html.includes('data-nav="' + section + '" href="' + base + (section === 'home' ? '' : section + '/') + '" aria-current="page"'), '导航高亮错误 ' + path);
  assert(!/href="[^"]*#(?:home|topics|about|archive)(?:\/|")/.test(html), '发现旧版导航链接 ' + path);
  for (const [, attributes, body] of html.matchAll(/<script([^>]*)>(.*?)<\/script>/gs)) {
    if (!attributes.includes('application/json')) new Script(body);
  }
  return html;
}
const html = page('', 'home');
const catalog = page('topics/', 'topics');
const archive = page('archive/', 'archive');
page('about/', 'about');
assert(!/<(?:canvas|img)\b|id="topics"/.test(html));
assert(!catalog.includes('class="feed"') && catalog.includes('<h1>技术专题</h1>'));
const raw = html.match(/<script id="catalog"[^>]*>(.*?)<\/script>/s);
assert(raw, '找不到搜索索引');
const { index, topics } = JSON.parse(raw[1]);
assert(index.every(n => !Object.hasOwn(n, 'date')), '搜索索引不应包含发布日期');
const lessons = index.filter(n => /^harness-\d{2}$/.test(n.slug)).sort((a,b) => a.lesson - b.lesson);
assert.equal(lessons.length, 12, 'Harness 系列缺课');
const agent = readFileSync('dist/topics/agent/index.html', 'utf8');
let last = -1;
for (let i = 0; i < lessons.length; i++) {
  const n = lessons[i];
  assert.equal(n.lesson, i + 1);
  assert.equal(n.slug, 'harness-' + String(i + 1).padStart(2, '0'));
  const pos = agent.indexOf('href="' + n.href + '"');
  assert(pos > last, '课程目录顺序不正确 ' + n.slug);
  last = pos;
  const lesson = readFileSync('dist/notes/' + n.slug + '/index.html', 'utf8');
  if (i > 0) assert(lesson.includes('rel="prev" href="' + lessons[i - 1].href + '"'));
  if (i < lessons.length - 1) assert(lesson.includes('rel="next" href="' + lessons[i + 1].href + '"'));
}
const quickstart = base + 'notes/cordis-quickstart/';
assert(index.some(n => n.href === quickstart));
assert(agent.indexOf('href="' + quickstart + '"') < agent.indexOf('href="' + lessons[0].href + '"'), '快速入门应放在课程前面');
for (const slug of ['cordis-01', 'cordis-02']) {
  assert(!index.some(n => n.slug === slug), '旧 Cordis 笔记仍然公开索引');
  const redirect = readFileSync('dist/notes/' + slug + '/index.html', 'utf8');
  assert(redirect.includes('url=' + quickstart) && redirect.includes('href="' + quickstart + '"'));
}
for (const t of topics) {
  const path = 'topics/' + t.id + '/';
  const listing = page(path, 'topics');
  const entries = index.filter(n => n.topic === t.id);
  if (entries.length) assert(catalog.includes('href="' + base + path + '"'), '缺少专题入口 ' + t.id);
  for (const n of entries) assert(listing.includes('href="' + n.href + '"'), '缺少专题文章 ' + n.slug);
}
for (const n of index.slice(0, 6)) assert(html.includes('href="' + n.href + '"'));
for (const entry of index) {
  assert.equal(entry.href, base + 'notes/' + entry.slug + '/');
  const detail = page(entry.href.slice(base.length), 'topics');
  assert(detail.includes('href="' + base + 'topics/' + entry.topic + '/"'), '专题返回链接缺失');
  for (const [, id] of detail.matchAll(/href="#([^"]+)"/g))
    assert(detail.includes('id="' + decodeURIComponent(id) + '"'), entry.slug + ' 找不到锚点 ' + id);
  for (const [, href] of detail.matchAll(/href="(\/[^"]+)"/g))
    assert(
      !href.startsWith(base + "notes/") || index.some((note) => note.href === href),
      entry.slug + ' 引用了不存在的文章 ' + href,
    );
  const headings = Array.from(detail.matchAll(/<h[23] id="([^"]+)"/g), (m) => m[1]);
  for (const slug of headings)
    assert(
      detail.split('href="#' + slug + '"').length >= 3,
      entry.slug + ' 缺少移动端或桌面端目录项 ' + slug,
    );
  assert(
    detail.includes('<article') && archive.includes('href="' + entry.href + '"'),
    '笔记链接无效 ' + entry.slug,
  );
}
assert(existsSync('dist/mo.svg'));
console.log('验证通过。专题 ' + topics.length + ' 个，公开笔记 ' + index.length + ' 篇。');
