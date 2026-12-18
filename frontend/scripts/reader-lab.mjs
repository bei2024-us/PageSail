import { studyDocs } from '../src/practice/lessons.mjs';
import { samples } from '../src/lib/experience.mjs';
import { createServer } from 'vite';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

const practice = process.argv.includes('--practice');
const port = practice ? 5182 : 5181;
process.env.VITE_PRACTICE = String(practice);
const folder = new URL('../artifacts/recall/', import.meta.url);
async function library(device_uuid) {
  const files = await readdir(folder, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const texts = (practice ? [...studyDocs, ...samples] : samples).map(doc => [doc.title, doc.raw_content]);
  for (const file of files) {
    if (file.isFile() && /\.(md|txt)$/i.test(file.name)) {
      texts.push([file.name, await readFile(new URL(encodeURIComponent(file.name), folder), 'utf8')]);
    }
  }
  return texts.map(([title, raw_content], index) => ({
    id: createHash('sha256').update(title).digest('hex').slice(0, 32),
    title, raw_content, device_uuid, document_type: 'markdown', parse_status: 'ready',
    created_at: new Date(Date.UTC(2026, 0, 10 - index)).toISOString(),
  }));
}

process.env.VITE_READER_LAB = 'true';
process.env.VITE_API_BASE_URL = '';
process.env.VITE_DEVICE_UUID = '';
const server = await createServer({
  server: {
    host: '127.0.0.1', port, strictPort: true, cors: false,
    headers: { 'Content-Security-Policy': "connect-src 'self' ws://127.0.0.1:" + port + "; img-src 'self' data: blob:; media-src 'self' blob:" },
  },
  plugins: [{
    name: 'local-reader-lab',
    transformIndexHtml(html) {
      return html.replace(/<title>.*?<\/title>/, '<title>PageSail · 联想体验</title>');
    },
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (!url.pathname.startsWith('/api') && !url.pathname.startsWith('/health')) return next();
        res.setHeader('Content-Type', 'application/json');
        const base = '/api/v1/documents/';
        if (req.method === 'GET' && url.pathname.startsWith(base)) {
          try {
            const docs = await library(req.headers['x-device-uuid']);
            const id = url.pathname.slice(base.length);
            const start = Number(url.searchParams.get('offset'));
            const data = id ? docs.find(doc => doc.id === id)
              : docs.slice(start, start + Number(url.searchParams.get('limit') || 100));
            if (data) return res.end(JSON.stringify(data));
          } catch (error) {
            return next(error);
          }
        }
        res.statusCode = 503;
        res.end(JSON.stringify({ detail: '联想体验未连接云服务' }));
      });
    },
  }],
});
await server.listen();
server.printUrls();
