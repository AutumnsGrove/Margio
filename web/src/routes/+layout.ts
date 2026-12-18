// Single-page app: nothing is prerendered into pages, the build is one shell (index.html) and the app runs
// client-side over the API. The Go binary embeds the build (docs/STANDARDS.md).
export const ssr = false;
export const prerender = false;
