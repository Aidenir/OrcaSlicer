import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The dev server forwards the API to a running orca-server; ORCA_SERVER overrides where it is.
const server = process.env.ORCA_SERVER ?? 'http://127.0.0.1:8080';

// Where the client is served from. ORCA_BASE=/sub/ builds it for a sub-path, for a reverse proxy that serves it there.
const base = process.env.ORCA_BASE ?? '/';

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    proxy: { '/api': { target: server, ws: true } },
  },
  preview: {
    proxy: { '/api': { target: server, ws: true } },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
