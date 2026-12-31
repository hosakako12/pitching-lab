import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** GLTFLoader turns the textures inside the .glb files into blob: URLs and fetches them. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' blob: wss:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ')

/** Production only: the dev server needs inline scripts and a websocket for hot reload. */
const contentSecurityPolicy = (): Plugin => ({
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    // first in <head>: a policy only covers what comes after it
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
})

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), contentSecurityPolicy()],
  // one page that needs three.js from the first frame: splitting it would only add a request (about 1 MB minified)
  build: { chunkSizeWarningLimit: 1900 },
})
