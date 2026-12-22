import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';

// Content Security Policy for the production build only (the dev server needs inline scripts and websockets).
// Notes are fetched only from api.github.com; images in notes may come from blob: (vault attachments) or https.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https://api.github.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'showote-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
      );
    },
  };
}

export default defineConfig({
  // Relative base so the app works under https://<user>.github.io/<repo>/
  base: './',
  plugins: [cspPlugin()],
  test: {
    environment: 'jsdom',
  },
});
