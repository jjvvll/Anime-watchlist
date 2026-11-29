// Vercel entry: runs the same API as the local dev server, as one serverless function.
// vercel.json rewrites /api/<anything> → /api/handler?__path=<anything>, so we restore the original path here.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createApi } from './api.ts'

const api = createApi(process.env)

export async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse) {
  const u = new URL(req.url ?? '/', 'http://local')
  const path = u.searchParams.get('__path')
  if (path != null) {
    u.searchParams.delete('__path')
    req.url = `/api/${path}${u.search}`
  }
  // Vercel may already have read the request body; hand it over so the API doesn't wait for it again.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      const b = req.body
      if (b !== undefined) (req as IncomingMessage & { preParsedBody?: unknown }).preParsedBody = b
    } catch {
      // body wasn't JSON; the API will report it
    }
  }
  await api(req, res, () => {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Not found' }))
  })
}
