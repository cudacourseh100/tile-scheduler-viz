import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  // Use relative asset URLs in production so the site works on GitHub Pages
  // project sites without hard-coding a repository name.
  base: command === 'serve' ? '/' : './',
}));
