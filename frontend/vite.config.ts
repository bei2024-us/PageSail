import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';

const PDFJS_STATIC_DIRS = ['cmaps', 'standard_fonts'] as const;

const MIME_TYPES: Record<string, string> = {
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
};

function pdfjsStaticAssetsPlugin(): Plugin {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
  let outDir = path.resolve(__dirname, 'dist');

  return {
    name: 'pagesail-pdfjs-static-assets',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || '').split('?')[0];
        if (!urlPath.startsWith('/pdfjs/')) {
          return next();
        }
        const relPath = urlPath.slice('/pdfjs/'.length);
        const [dirName, ...rest] = relPath.split('/');
        if (!PDFJS_STATIC_DIRS.includes(dirName as (typeof PDFJS_STATIC_DIRS)[number]) || rest.length === 0) {
          return next();
        }
        const baseDir = path.resolve(pdfjsRoot, dirName);
        const filePath = path.resolve(baseDir, rest.join('/'));
        if (!filePath.startsWith(`${baseDir}${path.sep}`)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
          return next();
        }
        const ext = path.extname(filePath).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      for (const dirName of PDFJS_STATIC_DIRS) {
        const src = path.join(pdfjsRoot, dirName);
        const dest = path.join(outDir, 'pdfjs', dirName);
        if (!fs.existsSync(src)) continue;
        fs.rmSync(dest, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.cpSync(src, dest, { recursive: true });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  const backendTarget = env.VITE_BACKEND_PROXY_TARGET?.trim() || 'http://localhost:8000';

  return {
    plugins: [react(), tailwindcss(), pdfjsStaticAssetsPlugin()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      proxy: {
        '/api': {
          target: backendTarget,
          changeOrigin: true,
        },
        '/health': {
          target: backendTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      // The on-device embedding runtime is intentionally lazy-loaded and currently
      // lands at ~558 kB minified. Keep warnings focused on accidental app/page bloat.
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) {
              return undefined;
            }
            const normalized = id.split(path.sep).join('/');
            if (
              normalized.includes('/react/') ||
              normalized.includes('/react-dom/') ||
              normalized.includes('/scheduler/')
            ) {
              return 'vendor-react';
            }
            if (normalized.includes('/motion/')) {
              return 'vendor-motion';
            }
            if (
              normalized.includes('/antd/') ||
              normalized.includes('/@ant-design/') ||
              normalized.includes('/rc-')
            ) {
              return 'vendor-antd';
            }
            if (normalized.includes('/lucide-react/')) {
              return 'vendor-icons';
            }
            if (normalized.includes('/katex/')) {
              return 'vendor-katex';
            }
            if (normalized.includes('/react-markdown/')) {
              return 'vendor-react-markdown';
            }
            if (
              normalized.includes('/remark-') ||
              normalized.includes('/rehype-') ||
              normalized.includes('/unified/') ||
              normalized.includes('/micromark') ||
              normalized.includes('/mdast-') ||
              normalized.includes('/hast-') ||
              normalized.includes('/unist-') ||
              normalized.includes('/vfile')
            ) {
              return 'vendor-markdown-core';
            }
            if (normalized.includes('/@xyflow/')) {
              return 'vendor-flow';
            }
            if (
              normalized.includes('/@huggingface/transformers/') ||
              normalized.includes('/onnxruntime-web/')
            ) {
              return 'vendor-transformers';
            }
            if (normalized.includes('/@capacitor/')) {
              return 'vendor-capacitor';
            }
            if (normalized.includes('/pdfjs-dist/')) {
              return 'vendor-pdfjs';
            }
            return undefined;
          },
        },
      },
    },
  };
});
