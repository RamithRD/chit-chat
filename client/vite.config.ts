import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const server = 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    // Proxying keeps the API on the page's own origin in development, so the
    // SameSite session cookie is sent exactly as it is in production.
    proxy: {
      '/api': server,
      // The login screen reads the demo-account hint from here.
      '/health': server,
      '/ws': { target: server, ws: true },
    },
  },
});
