// Vercel serverless function for every /api/* request (see vercel.json).
// The real code is in server/; `npm run build` compiles it to server-dist/vercel.js.
import { handler } from '../server-dist/vercel.js'

export const config = { maxDuration: 60 }

export default handler
