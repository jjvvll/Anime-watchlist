import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { createApi } from './server/api.ts'

// Serves /api/* from the local dev/preview server. Secrets from .env stay on the server:
// they are not VITE_-prefixed, so Vite never bundles them into the browser code.
function watchlistApi(env: Record<string, string>): Plugin {
  const api = createApi(env)
  return {
    name: 'watchlist-api',
    configureServer(server) {
      server.middlewares.use(api)
    },
    configurePreviewServer(server) {
      server.middlewares.use(api)
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    devtools: {
      // Remove this `apply` property to enable devtools for build as well
      apply: 'serve',
    },
    plugins: [react(), watchlistApi(env)],
    server: { host: '127.0.0.1', port: 5173 },
    preview: { host: '127.0.0.1', port: 4173 },
  }
})
