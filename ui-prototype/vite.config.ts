import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5174,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          const norm = id.split(path.sep).join('/');
          if (norm.includes('/react/') || norm.includes('/react-dom/') || norm.includes('/scheduler/')) return 'vendor-react';
          if (norm.includes('/katex/')) return 'vendor-katex';
          if (norm.includes('/lucide-react/')) return 'vendor-icons';
          if (norm.includes('/motion/')) return 'vendor-motion';
          return undefined;
        },
      },
    },
  },
});
