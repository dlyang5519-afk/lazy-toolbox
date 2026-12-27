import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const isAndroid = mode === 'android';
  return {
    base: isAndroid ? './' : '/',
    plugins: [react(), tailwindcss()],
    server: {
      host: '0.0.0.0',
      port: 5173,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:3838',
          changeOrigin: true,
        },
        '/uploads': {
          target: 'http://127.0.0.1:3838',
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: isAndroid ? 'android-app/www' : 'dist',
      emptyOutDir: true,
    },
  };
});
