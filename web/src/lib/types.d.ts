// markdown-it-footnote ships no types; the plugin is a plain MarkdownIt plugin function.
declare module 'markdown-it-footnote' {
  import type { MarkdownIt } from 'markdown-it';
  const plugin: (md: MarkdownIt) => void;
  export default plugin;
}
