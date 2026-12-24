import type { MarkdownInstance } from 'astro';
import { series, topics } from './site';

type NoteMeta = {
  title: string;
  shortTitle?: string;
  subtitle?: string;
  series: string;
  topic?: string;
  lesson?: number;
  supplement?: true;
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
      ((m.topic != null || m.lesson != null || m.supplement != null) &&
        (!topics.some(t => t.id === m.topic && t.series === m.series) ||
         (m.supplement === true ? m.lesson != null :
           m.supplement != null || !Number.isInteger(m.lesson) || (m.lesson ?? -1) < 0))) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      isNaN(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      (m.tags != null && (!Array.isArray(m.tags) || m.tags.some(v => typeof v !== 'string')))
    ) throw new Error(path + ' 的文章信息有误，请检查 README 中的格式。');
    return [{ ...m, date, slug, href: import.meta.env.BASE_URL + 'notes/' + slug + '/', file }];
  })
  .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));

export const index = notes.map(({ title, topic, series: id, slug, href, file, tags, lesson, supplement }) => ({
  title, topic, series: id, slug, href, lesson, supplement,
  text: [
    title, file.frontmatter.subtitle, file.frontmatter.shortTitle,
    series.find(s => s.id === id)?.name, topics.find(t => t.id === topic)?.name,
    file.frontmatter.description, ...(tags ?? []), file.rawContent()
      .replace(/<figure class="hx">[\s\S]*?<\/figure>/g, '')
      .replace(/<details><summary>([^<]*)<\/summary>[\s\S]*?<\/details>/g, '$1'),
  ].join(' ').toLowerCase(),
}));

export const courses = topics.map(topic => {
  const topicNotes = notes.filter(n => n.topic === topic.id);
  const supplements = topicNotes.filter(n => n.supplement === true);
  const sequence = topicNotes.filter(n => !n.supplement).sort((a, b) => a.lesson! - b.lesson!);
  const entries = [...sequence, ...supplements];
  if (new Set(sequence.map(n => n.lesson)).size !== sequence.length)
    throw new Error(topic.name + ' 的课程序号重复');
  const intro = sequence.find(n => n.lesson === 0);
  const lessons = sequence.filter(n => n.lesson! > 0);
  if (topic.plan) {
    for (const n of lessons) {
      const expected = topic.plan[n.lesson! - 1];
      if (!expected || n.title !== expected.title)
        throw new Error(topic.name + ' 第 ' + n.lesson + ' 课不符合正式课程计划');
    }
    if (lessons.some((n, i) => n.lesson !== i + 1))
      throw new Error(topic.name + ' 的正式课程必须按计划顺序发布');
  }
  const plannedLessons = topic.plan?.map((item, i) => ({
    ...item, lesson: i + 1, note: lessons.find(n => n.lesson === i + 1),
  }));
  const stages = topic.stages.map((stage, i) => ({
    ...stage,
    items: lessons.filter(n => n.lesson! >= stage.start && n.lesson! < (topic.stages[i + 1]?.start ?? Infinity)),
  })).filter(stage => stage.items.length);
  return { ...topic, entries, sequence, intro, stages, supplements, lessons, plannedLessons };
}).filter(course => course.entries.length);

export const published = series.filter(s => notes.some(n => n.series === s.id));

export function seriesLinks(id: string) {
  return [
    ...courses.filter(c => c.series === id).map(({ name, href }) => ({ name, href })),
    ...notes.filter(n => n.series === id && !n.topic)
      .map(n => ({ name: n.shortTitle ?? n.title, href: n.href })),
  ];
}
