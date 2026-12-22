import { defineConfig } from 'astro/config';
const base = process.env.MO_BASE_PATH || '/';

// Markdown may refer to other notes and public assets by their root paths.
function prefixMarkdownLinks() {
  return function visit(node) {
    for (const key of ['href', 'src', 'poster']) {
      const value = node.properties?.[key];
      if (typeof value === 'string' && /^\/(?!\/)/.test(value)) {
        node.properties[key] = base + value.slice(1);
      }
    }
    node.children?.forEach(visit);
  };
}

export default defineConfig({
  base,
  output: 'static',
  build: { inlineStylesheets: 'always' },
  devToolbar: { enabled: false },
  markdown: { rehypePlugins: base === '/' ? [] : [prefixMarkdownLinks], shikiConfig: { themes: { light: 'github-light', dark: 'github-dark' } } },
});
