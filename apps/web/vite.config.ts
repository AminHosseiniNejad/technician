import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const THEME = '#1d3f72';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['icons/icon.svg', 'icons/icon-maskable.svg'],
      manifest: {
        name: 'Tagzon',
        short_name: 'Tagzon',
        description: 'Migration handover record: PLC code, program versions and documents per machine.',
        theme_color: THEME,
        background_color: '#f4f5f7',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: '/icons/icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell and static assets only. PLC code and every /api response must never be
        // cached offline (customers opt in to that explicitly, not by default).
        globPatterns: ['**/*.{js,css,html,svg,webmanifest}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  define: mode === 'mock' ? { 'import.meta.env.VITE_MOCK': JSON.stringify('1') } : {},
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    // No source maps in shipped builds: they would let anyone rebuild our React source in the browser.
    // For local debugging only: TAGZON_SOURCEMAP=1 npm run build --workspace @tagzon/web
    sourcemap: (process.env.TAGZON_SOURCEMAP ?? process.env.TECHNICIAN_SOURCEMAP) === '1',
  },
}));
