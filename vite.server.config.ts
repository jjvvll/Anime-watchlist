import { defineConfig } from 'vite'

// Compiles the API (server/*.ts) into one plain JavaScript file for Vercel: server-dist/vercel.js.
// npm packages (like @supabase/supabase-js) stay as imports and are loaded from node_modules.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'server/vercel.ts',
    outDir: 'server-dist',
    emptyOutDir: true,
    target: 'node20',
    rollupOptions: { output: { entryFileNames: 'vercel.js', format: 'es' } },
  },
})
