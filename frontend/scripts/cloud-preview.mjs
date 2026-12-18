import { createServer } from 'vite';
if (!process.env.VITE_BACKEND_PROXY_TARGET?.startsWith('https://')) {
  throw new Error('Set VITE_BACKEND_PROXY_TARGET to the HTTPS service origin.');
}
process.env.VITE_API_BASE_URL = '';
const server = await createServer({
  server: { host: '127.0.0.1', port: 5180, strictPort: true, cors: false },
  plugins: [{
    name: 'cloud-preview',
    transformIndexHtml(html) {
      return html.replace('<title>PageSail</title>', '<title>PageSail · 真实云端</title>');
    },
  }],
});
await server.listen();
server.printUrls();
