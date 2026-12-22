import type { MarkdownInstance } from 'astro';
import { series, topics } from './site';

type NoteMeta = {
  title: string;
  shortTitle?: string;
  subtitle?: string;
  series: string;
  topic?: string;
  lesson?: number;
  date: string;
  description?: string;
  tags?: string[];
  draft?: boolean;
};
const files = import.meta.glob<MarkdownInstance<NoteMeta>>('../notes/*.md', { eager: true });
export const notes = Object.entries(files)
  .flatMap(([path, file]) => {
    const m = file.frontmatter;
    if (m.draft !== false) return [];
    const slug = path.split('/').pop()!.slice(0, -3);
    const date = String(m.date);
    if (
      !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ||
      !series.some(s => s.id === m.series) ||
      !m.title?.trim() ||
      ((m.topic != null || m.lesson != null) &&
        (!topics.some(t => t.id === m.topic && t.series === m.series) ||
         !Number.isInteger(m.lesson) || (m.lesson ?? -1) < 0)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      isNaN(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      (m.tags != null && (!Array.isArray(m.tags) || m.tags.some(v => typeof v !== 'string')))
    ) throw new Error(path + ' 的文章信息有误，请检查 README 中的格式。');
    return [{ ...m, date, slug, href: import.meta.env.BASE_URL + 'notes/' + slug + '/', file }];
  })
  .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));

export const index = notes.map(({ title, topic, series: id, slug, href, file, tags, lesson }) => ({
  title, topic, series: id, slug, href, lesson,
  text: [
    title, file.frontmatter.subtitle, file.frontmatter.shortTitle,
    series.find(s => s.id === id)?.name, topics.find(t => t.id === topic)?.name,
    file.frontmatter.description, ...(tags ?? []), file.rawContent()
      .replace(/<figure class="hx">[\s\S]*?<\/figure>/g, '')
      .replace(/<details><summary>([^<]*)<\/summary>[\s\S]*?<\/details>/g, '$1'),
  ].join(' ').toLowerCase(),
}));

export const courses = topics.map(topic => {
  const entries = notes.filter(n => n.topic === topic.id).sort((a, b) => a.lesson! - b.lesson!);
  if (new Set(entries.map(n => n.lesson)).size !== entries.length)
    throw new Error(topic.name + ' 的课程序号重复');
  const intro = entries.find(n => n.lesson === 0);
  const lessons = entries.filter(n => n.lesson! > 0);
  const stages = topic.stages.map((stage, i) => ({
    ...stage,
    items: lessons.filter(n => n.lesson! >= stage.start && n.lesson! < (topic.stages[i + 1]?.start ?? Infinity)),
  })).filter(stage => stage.items.length);
  return { ...topic, entries, intro, stages };
}).filter(course => course.entries.length);

export const published = series.filter(s => notes.some(n => n.series === s.id));

export function seriesLinks(id: string) {
  return [
    ...courses.filter(c => c.series === id).map(({ name, href }) => ({ name, href })),
    ...notes.filter(n => n.series === id && !n.topic)
      .map(n => ({ name: n.shortTitle ?? n.title, href: n.href })),
  ];
}
