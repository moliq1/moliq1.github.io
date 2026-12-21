import type { MarkdownInstance } from 'astro';
import { topics } from './site';
type NoteMeta = {
  title: string;
  topic: string;
  lesson?: number;
  series?: string;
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
      !topics.some((t) => t.id === m.topic) ||
      !m.title?.trim() ||
      ((m.series != null || m.lesson != null) &&
        (!m.series?.trim() || !Number.isInteger(m.lesson) || (m.lesson ?? 0) < 1)) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      isNaN(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      (m.tags != null && (!Array.isArray(m.tags) || m.tags.some((v) => typeof v !== 'string')))
    )
      throw new Error(
        path + ' 的文件名、标题、日期、连载信息、标签或专题有误，请检查 README 中的格式。',
      );
    return [{ ...m, date, slug, href: import.meta.env.BASE_URL + 'notes/' + slug + '/', file }];
  })
  .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
export const index = notes.map(({ title, topic, slug, href, description, file, tags, series, lesson }) => ({
  title,
  topic,
  slug,
  href,
  series,
  lesson,
  description,
  text: [
    title,
    file.frontmatter.series,
    topics.find((t) => t.id === topic)?.name,
    description,
    ...(tags ?? []),
    file.rawContent(),
  ]
    .join(' ')
    .toLowerCase(),
}));
