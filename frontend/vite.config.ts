import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_'],
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:7331',
        changeOrigin: true,
      },
      '/mcp': {
        target: 'http://127.0.0.1:7331',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:7331',
        ws: true,
      },
    },
  },
  build: {
    target: ['es2022', 'chrome105', 'safari15'],
    assetsInlineLimit: 0,
    rollupOptions: { output: { manualChunks: { motion: ['motion/react'], docking:['dockview'] } } },
    outDir: 'dist',
    emptyOutDir: true,
  },
});
