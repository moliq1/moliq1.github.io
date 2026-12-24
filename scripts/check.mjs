import { readFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import './check-lobster-demos.cjs';
import './check-harness-demos.cjs';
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
  assert(!/纳米\s*AI|nami(?:ai\.tech|dsh)|aa1143/i.test(html), '公开页面包含旧课程品牌标识 ' + path);
  assert(!/mo[ -]notes|mo\.svg|class="brand"/i.test(html), '旧站名或图标仍在页面 ' + path);
  assert(html.includes('href="' + base + 'topics/"'), '缺少系列总览');
  assert(!html.includes('data-nav="archive"'), '顶部仍有笔记归档');
  if (section) {
    const active = html.match(/data-nav="([^"]+)" href="[^"]+" aria-current="page"/);
    assert.equal(active?.[1], section, '导航高亮错误 ' + path);
  }
  assert(!/href="[^"]*#(?:home|topics|about|archive)(?:\/|")/.test(html), '发现旧版导航链接 ' + path);
  for (const [, attributes, body] of html.matchAll(/<script([^>]*)>(.*?)<\/script>/gs)) {
    if (!attributes.includes('application/json')) new Script(body);
  }
  return html;
}
const html = page('', 'home');
const catalog = page('topics/');
const archive = page('archive/');
page('about/', 'about');
const home = html.match(/<main[^>]*>(.*?)<\/main>/s)[1];
assert(home.includes('<h1>学习系列</h1>'));
assert(!home.includes('class="chapters"') && !home.includes('href="' + base + 'notes/'));
assert(catalog.includes('<h1>全部系列</h1>'));
const raw = html.match(/<script id="catalog"[^>]*>(.*?)<\/script>/s);
assert(raw, '找不到搜索索引');
const { index, series, topics } = JSON.parse(raw[1]);
assert(index.every(n => !Object.hasOwn(n, 'date')), '搜索索引不应包含发布日期');
const lessons = index.filter(n => /^harness-\d{2}$/.test(n.slug)).sort((a,b) => a.lesson - b.lesson);
assert.equal(lessons.length, 12, 'Harness 系列缺课');
const agent = page('topics/agent/', 'agent');
const directory = page('deepseek-harness/', 'agent');
assert(directory.includes('class="parent-link" href="' + base + 'topics/agent/"'));
assert(directory.includes('返回系列目录'));
assert(lessons.every(n => n.series === 'agent' && n.topic === 'deepseek-harness'));
let lastInTopic = -1;
let last = -1;
for (let i = 0; i < lessons.length; i++) {
  const n = lessons[i];
  assert.equal(n.lesson, i + 1);
  assert.equal(n.slug, 'harness-' + String(i + 1).padStart(2, '0'));
  const pos = agent.indexOf('href="' + n.href + '"');
  assert(pos > last, '课程目录顺序不正确 ' + n.slug);
  last = pos;
  const inTopic = directory.indexOf('href="' + n.href + '"');
  assert(inTopic > lastInTopic, '专题目录顺序不正确 ' + n.slug);
  lastInTopic = inTopic;
  const lesson = readFileSync('dist/notes/' + n.slug + '/index.html', 'utf8');
  if (i > 0) assert(lesson.includes('rel="prev" href="' + lessons[i - 1].href + '"'));
  if (i < lessons.length - 1) assert(lesson.includes('rel="next" href="' + lessons[i + 1].href + '"'));
}
const quickstart = base + 'notes/cordis-quickstart/';
assert(index.some(n => n.href === quickstart && n.topic === 'deepseek-harness' && n.lesson === 0));
assert(directory.includes('href="' + quickstart + '"'));
assert(directory.includes('<h1>DeepSeek Harness - Cordis 入门</h1>'));
assert(!agent.includes('class="course standalone"'));
const menu = html.match(/id="menu-agent"[^>]*>(.*?)<\/div>/s)?.[1];
assert(menu?.includes('href="' + base + 'deepseek-harness/">DeepSeek Harness - Cordis 入门</a>'));
assert(!menu.includes(quickstart));
const lobsterTopic = base + 'lobsterai-practice/';
const lobsterIntro = base + 'notes/lobsterai-01/';
assert(menu.includes('href="' + lobsterTopic + '">DeepSeek Harness - LobsterAI 实战</a>'), '缺少 LobsterAI 专题导航');
assert(index.some(n => n.href === lobsterIntro && n.series === 'agent' && n.topic === 'lobsterai-practice' && n.lesson === 0), '缺少 LobsterAI 导读索引');
assert(agent.includes('href="' + lobsterIntro + '"'));
const lobsterDirectory = page('lobsterai-practice/', 'agent');
assert(lobsterDirectory.includes('<h1>DeepSeek Harness - LobsterAI 实战</h1>'));
assert(lobsterDirectory.includes('href="' + lobsterIntro + '"'));
const lobsterArticle = page('notes/lobsterai-01/', 'agent');
assert(lobsterArticle.includes('<h1>初识 LobsterAI</h1>'));
assert(lobsterArticle.includes('href="' + lobsterTopic + '"'));
assert((lobsterArticle.match(/<figure class="hx">/g) || []).length >= 7, '缺少 LobsterAI 架构图');
assert(lobsterArticle.includes('data-scenarios=') && lobsterArticle.includes('data-forward') && lobsterArticle.includes('figure.hx'), '缺少 LobsterAI 交互演示');
const lobsterLesson = base + 'notes/lobsterai-02/';
assert(index.some(n => n.href === lobsterLesson && n.series === 'agent' && n.topic === 'lobsterai-practice' && n.lesson === 1), '缺少 LobsterAI 第一课索引');
assert(lobsterDirectory.indexOf('href="' + lobsterLesson + '"') > lobsterDirectory.indexOf('href="' + lobsterIntro + '"'), 'LobsterAI 目录顺序错误');
assert(agent.includes('href="' + lobsterLesson + '"'));
const lobsterFirstLesson = page('notes/lobsterai-02/', 'agent');
assert(lobsterArticle.includes('rel="next" href="' + lobsterLesson + '"'));
assert(lobsterFirstLesson.includes('rel="prev" href="' + lobsterIntro + '"'));
assert(lobsterFirstLesson.includes('<h1>DSH 嵌入与 Cordis Bundle</h1>'));
assert((lobsterFirstLesson.match(/<figure class="hx/g) || []).length >= 17, 'LobsterAI 第一课缺少原文图示或演示');
for (const marker of ['hx-lobster-os', 'hx-lobster-compaction', 'hx-lobster-patch', 'data-os', 'data-window', 'data-headroom', 'data-patch="extend"', 'data-yaml']) assert(lobsterFirstLesson.includes(marker), 'LobsterAI 第一课缺少交互演示 ' + marker);
assert(lobsterFirstLesson.includes('查看参考答案'), 'LobsterAI 第一课缺少动手练习');
const lobsterSupplement = base + 'notes/lobsterai-03/';
const lobsterSecond = base + 'notes/lobsterai-04/';
const lobsterPlan = topics.find(t => t.id === 'lobsterai-practice')?.plan;
assert.deepEqual(lobsterPlan?.map(p => p.title), [
  'DSH 嵌入与 Cordis Bundle', 'Model Bridge 与 Host Tools',
  'Tool Disclosure 与 Approval Guard', 'Multi-Agent 与 Persona Scope',
  'Memory、Session、Compaction', 'Scheduler、IM 与 Remote Control',
], 'LobsterAI 正式六课计划不可偏离');
const lobsterLessons = index.filter(n => n.topic === 'lobsterai-practice' && n.lesson > 0).sort((a,b) => a.lesson - b.lesson);
assert(lobsterLessons.length === 6, 'LobsterAI 已发布课次有误');
assert.equal(lobsterLessons[0].href, lobsterLesson);
assert.equal(lobsterLessons[1].href, lobsterSecond);
for (let i = 0; i < lobsterPlan.length; i++) {
  assert(lobsterDirectory.includes(lobsterPlan[i].title), '目录缺少计划课次 ' + (i + 1));
  assert(lobsterDirectory.includes(lobsterPlan[i].question), '目录缺少核心问题 ' + (i + 1));
  const match = lobsterDirectory.match(new RegExp('<li data-lesson="' + (i + 1) + '" data-status="([^"]+)">([\\s\\S]*?)</li>'));
  assert(match, '目录缺少课程状态 ' + (i + 1));
  const n = lobsterLessons[i];
  if (n) {
    assert.equal(n.lesson, i + 1);
    assert.equal(n.title, lobsterPlan[i].title);
    assert.equal(match[1], 'published');
    assert(match[2].includes('href="' + n.href + '"'));
    assert(agent.includes('href="' + n.href + '"'));
    const detail = page(n.href.slice(base.length), 'agent');
    const prev = i === 0 ? lobsterIntro : lobsterLessons[i - 1].href;
    assert(detail.includes('rel="prev" href="' + prev + '"'));
    if (lobsterLessons[i + 1]) assert(detail.includes('rel="next" href="' + lobsterLessons[i + 1].href + '"'));
    else assert(!detail.includes('rel="next"'), '末课不应跳到补充阅读或未发布课程');
  } else {
    assert.equal(match[1], 'planned');
    assert(match[2].includes('待学习') && !match[2].includes('<a '), '未发布课次不应有空链接');
  }
}
const supplementEntry = index.find(n => n.href === lobsterSupplement);
assert(supplementEntry?.supplement === true && !Object.hasOwn(supplementEntry, 'lesson'), '补充阅读不能占用正式课次');
assert(lobsterDirectory.includes('aria-label="补充阅读"') && lobsterDirectory.includes('href="' + lobsterSupplement + '"'));
assert(lobsterDirectory.indexOf('href="' + lobsterSupplement + '"') > lobsterDirectory.indexOf('href="' + lobsterSecond + '"'));
assert(agent.includes('href="' + lobsterSupplement + '"'));
const supplementArticle = page('notes/lobsterai-03/', 'agent');
assert(supplementArticle.includes('<h1>Electron Host 与 DeepSeek Harness 通信机制</h1>'));
assert(supplementArticle.includes('补充阅读') && !supplementArticle.includes('rel="prev"') && !supplementArticle.includes('rel="next"'));
assert((supplementArticle.match(/<figure class="hx/g) || []).length >= 19, '通信机制补充阅读缺少原文图示或演示');
assert((supplementArticle.match(/<pre\b/g) || []).length >= 75, '通信机制补充阅读缺少原文代码块');
for (const marker of ['hx-lobster-approval','hx-lobster-mux','data-allow','data-deny','data-stages','data-frames','data-agent="A"','data-agent="B"','87c83fba5bd7ee2711b323f5580934651270f7dc','MiniTypertClient','AsyncFrameQueue','followDshTurn']) assert(supplementArticle.includes(marker), '补充阅读缺少内容 ' + marker);
const lobsterSecondLesson = page('notes/lobsterai-04/', 'agent');
assert(lobsterSecondLesson.includes('<h1>Model Bridge 与 Host Tools</h1>'));
assert(lobsterSecondLesson.includes('第 02 课'));
assert((lobsterSecondLesson.match(/<figure class="hx/g) || []).length >= 29, '第二课缺少模型和工具图示');
for (const marker of ['PiAiAdapter','syncProviders','resolveSessionModelWindow','mini-model-bridge.mjs','mini-host-tools.mjs','createBridgeTool','createDshOfficeToolProvider','syncHostTools','tool-execute','AbortController','Tool Disclosure 与 Approval Guard']) assert(lobsterSecondLesson.includes(marker), '第二课缺少内容 ' + marker);

const lobsterThird = base + 'notes/lobsterai-05/';
assert.equal(lobsterLessons[2].href, lobsterThird);
assert(lobsterDirectory.indexOf('href="' + lobsterThird + '"') > lobsterDirectory.indexOf('href="' + lobsterSecond + '"'), '第三课目录顺序错误');
assert(lobsterDirectory.indexOf('href="' + lobsterSupplement + '"') > lobsterDirectory.indexOf('href="' + lobsterThird + '"'), '补充阅读应在正式第三课之后');
const lobsterThirdLesson = page('notes/lobsterai-05/', 'agent');
assert(lobsterThirdLesson.includes('<h1>Tool Disclosure 与 Approval Guard</h1>'));
assert(lobsterThirdLesson.includes('第 03 课'));
assert((lobsterThirdLesson.match(/<figure class="hx/g) || []).length >= 23, '第三课缺少架构图或交互演示');
assert((lobsterThirdLesson.match(/<pre\b/g) || []).length >= 40, '第三课缺少真实源码片段或实战代码');
for (const marker of ['names(agent).restrictable', 'lobster_enable_tools', 'PROGRESSIVE_TOOL_GROUPS', 'reconcileAgent', 'ctx.tools.restrict', 'isPublicMcpToolAllowed', 'tools/pre-execute', 'ctx.tools.guard', 'evaluateDshToolApproval', 'approval/request', 'approval-evaluate', 'pendingInteractions', 'mini-tool-governance.mjs', 'All 13 governance checks passed.', 'Multi-Agent 与 Persona Scope']) assert(lobsterThirdLesson.includes(marker), '第三课缺少内容 ' + marker);

const lobsterFourth = base + 'notes/lobsterai-06/';
assert.equal(lobsterLessons[3].href, lobsterFourth);
assert(lobsterDirectory.indexOf('href="' + lobsterFourth + '"') > lobsterDirectory.indexOf('href="' + lobsterThird + '"'), '第四课目录顺序错误');
assert(lobsterDirectory.indexOf('href="' + lobsterSupplement + '"') > lobsterDirectory.indexOf('href="' + lobsterFourth + '"'), '补充阅读应在正式第四课之后');
const lobsterFourthLesson = page('notes/lobsterai-06/', 'agent');
assert(lobsterFourthLesson.includes('<h1>Multi-Agent 与 Persona Scope</h1>'));
assert(lobsterFourthLesson.includes('第 04 课'));
assert((lobsterFourthLesson.match(/<figure class="hx/g) || []).length >= 29, '第四课缺少架构图或交互演示');
assert((lobsterFourthLesson.match(/<pre\b/g) || []).length >= 60, '第四课缺少真实源码片段或实战代码');
for (const marker of ['DshHostAgentSpec', 'buildDshHostAgentSpecs', 'resolveSessionContext', 'assembleWorkspacePersona', 'allowedSkillIds', 'resolveCollaborators', 'executeSpecialistDelegation', 'executeSelfSubagent', 'startActivation', 'list_collaborator_agents', 'send_message', 'delegatedChildAgents', 'subagent-binding', 'pendingSubagentResults', 'subagentCatalog', 'mini-multi-agent.mjs', 'All 15 multi-agent checks passed.', 'Memory、Session、Compaction']) assert(lobsterFourthLesson.includes(marker), '第四课缺少内容 ' + marker);

const lobsterFifth = base + 'notes/lobsterai-07/';
assert.equal(lobsterLessons[4].href, lobsterFifth);
assert(lobsterDirectory.indexOf('href="' + lobsterSupplement + '"') > lobsterDirectory.indexOf('href="' + lobsterFifth + '"'));
const lobsterFifthLesson = page('notes/lobsterai-07/', 'agent');
assert(lobsterFifthLesson.includes('<h1>Memory、Session、Compaction</h1>'));
assert(lobsterFifthLesson.includes('第 05 课'));
assert((lobsterFifthLesson.match(/<figure class="hx/g) || []).length >= 31);
assert((lobsterFifthLesson.match(/<pre\b/g) || []).length >= 90);
for (const marker of ['dshRuntimeAdapter', 'dshExternalSessionSync', 'projectMemoryScope', 'lobsterMemoryService', 'standing-rules-anchor', 'resolveCompactionBudgets', 'selectOpenTurnHistory', 'shouldRetryAfterOverflowCompaction', 'isAgentSafeToReap', 'mini-session-memory.mjs', 'All 23 session checks passed.', 'Scheduler、IM 与 Remote Control']) assert(lobsterFifthLesson.includes(marker), '第五课缺少内容 ' + marker);

const lobsterSixth = base + 'notes/lobsterai-08/';
assert.equal(lobsterLessons[5].href, lobsterSixth);
assert(lobsterDirectory.indexOf('href="' + lobsterSixth + '"') > lobsterDirectory.indexOf('href="' + lobsterFifth + '"'));
assert(lobsterDirectory.indexOf('href="' + lobsterSupplement + '"') > lobsterDirectory.indexOf('href="' + lobsterSixth + '"'));
const lobsterSixthLesson = page('notes/lobsterai-08/', 'agent');
assert(lobsterSixthLesson.includes('<h1>Scheduler、IM 与 Remote Control</h1>'));
assert(lobsterSixthLesson.includes('第 06 课'));
assert((lobsterSixthLesson.match(/<figure class="hx/g) || []).length >= 32);
assert((lobsterSixthLesson.match(/<pre\b/g) || []).length >= 90);
for (const marker of ['LobsterScheduler', 'dshScheduledTurn.ts', 'DshImInboundHandler', 'imApprovalRelay.ts', 'RemoteBridge', 'remote-tool-scope.mjs', 'mini-always-on.mjs', 'All 35 assistant checks passed.']) assert(lobsterSixthLesson.includes(marker), '第六课缺少内容 ' + marker);

for (const slug of ['cordis-01', 'cordis-02']) {
  assert(!index.some(n => n.slug === slug), '旧 Cordis 笔记仍然公开索引');
  const redirect = readFileSync('dist/notes/' + slug + '/index.html', 'utf8');
  assert(redirect.includes('url=' + quickstart) && redirect.includes('href="' + quickstart + '"'));
}
for (const group of series) {
  const entries = index.filter(n => n.series === group.id);
  const listing = page(group.href.slice(base.length), entries.length ? group.id : undefined);
  assert(home.includes('>' + group.name + '<'), '首页未展示系列 ' + group.name);
  assert.equal(home.includes('class="series-item" href="' + group.href + '"'), entries.length > 0);
  if (entries.length) {
    assert(catalog.includes('href="' + group.href + '"'));
    assert(html.includes('data-nav="' + group.id + '" href="' + group.href + '"'));
  }
  for (const n of entries) assert(listing.includes('href="' + n.href + '"'), '缺少系列文章 ' + n.slug);
}
for (const t of topics) {
  const listing = page(t.href.slice(base.length), t.series);
  assert(html.includes('href="' + t.href + '"'), '缺少专题入口 ' + t.id);
  for (const n of index.filter(n => n.topic === t.id))
    assert(listing.includes('href="' + n.href + '"'), '缺少专题文章 ' + n.slug);
}
for (const entry of index) {
  assert.equal(entry.href, base + 'notes/' + entry.slug + '/');
  const detail = page(entry.href.slice(base.length), entry.series);
  const parent = topics.find(t => t.id === entry.topic) ?? series.find(s => s.id === entry.series);
  const reader = detail.match(/<details class="reader-menu">(.*?)<\/details>/s)?.[1];
  const back = detail.match(/<a class="parent-link" href="([^"]+)">(.*?)<\/a>/s);
  assert.equal(back?.[1], parent.href, '上级目录链接错误 ' + entry.slug);
  assert(back[2].includes(parent.name) && back[2].includes(entry.topic ? '返回专题目录' : '返回系列目录'));
  assert(!back[2].includes('导读') && !/第 \d+ 课/.test(back[2]), '返回链接不应包含当前课次');
  assert(reader?.includes('aria-label="本页大纲"') && !/阅读设置|data-size|mo-size|约 [0-9]+ 分钟/.test(detail));
  if (entry.slug === 'cordis-quickstart') assert(detail.includes('rel="next" href="' + lessons[0].href + '"'));
  if (entry.slug === 'harness-01') assert(detail.includes('rel="prev" href="' + quickstart + '"'));
  const pager = detail.match(/<nav class="end-nav"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
  assert(!pager.includes('目录'), '连续阅读不应包含目录');
  if (pager.includes('rel="prev"')) assert(pager.includes('← 上一篇'));
  if (pager.includes('rel="next"')) assert(pager.includes('下一篇 →'));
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
      detail.includes('href="#' + slug + '"'),
      entry.slug + ' 缺少文章目录项 ' + slug,
    );
  assert(
    detail.includes('<article') && archive.includes('href="' + entry.href + '"'),
    '笔记链接无效 ' + entry.slug,
  );
}
assert(!existsSync('dist/mo.svg'));
console.log('验证通过。专题 ' + topics.length + ' 个，公开笔记 ' + index.length + ' 篇。');
