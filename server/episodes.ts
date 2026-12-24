// Finds the newest episode you can actually watch on the site (subtitled), and Re:ANIME's next-episode time.
import { matchBracket, topLevelObjects } from './seasons.ts'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

/** Newest watchable episode; 0 when the site lists the anime but nothing can be played yet; null when unknown. */
export async function latestEpisode(pageUrl: string, html: string): Promise<number | null> {
  const u = new URL(pageUrl)
  if (u.hostname.includes('anikoto')) return anikotoLatest(u, html)
  if (u.hostname.includes('reanime')) return reanimeLatest(html)
  return null
}

// Anikoto loads the episode list from /ajax/episode/list/<id>; each item has data-num and data-sub="1" once subtitled.
async function anikotoLatest(u: URL, html: string): Promise<number | null> {
  const id = html.match(/id="watch-main"[^>]*data-id="(\d+)"/)?.[1] ?? html.match(/data-id="(\d+)"[^>]*data-url=/)?.[1]
  return id ? anikotoLatestById(u, id) : null
}

export async function anikotoLatestById(u: URL, id: string): Promise<number | null> {
  const r = await fetch(`${u.origin}/ajax/episode/list/${id}`, {
    headers: { 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest', Referer: u.href, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!r?.ok) return null
  const j = (await r.json().catch(() => ({}))) as { result?: string }
  if (typeof j.result !== 'string') return null
  let subbed = 0
  let any = 0
  for (const m of j.result.matchAll(/<a[^>]*\bdata-num="(\d+)"[^>]*>/g)) {
    const n = Number(m[1])
    any = Math.max(any, n)
    if (/data-sub="1"/.test(m[0])) subbed = Math.max(subbed, n)
  }
  // The list was read: 0 means nothing is watchable yet (e.g. a movie still in cinemas).
  return subbed || any
}

// Re:ANIME embeds `episodes:[{number:7, playable:true, subbed:true, …}]` in the page data.
function reanimeLatest(html: string): number | null {
  const i = html.indexOf('episodes:[{')
  if (i < 0) return /\bepisodes:\[\]/.test(html) ? 0 : null // announced, nothing listed yet
  const block = matchBracket(html, i + 'episodes:'.length)
  if (!block) return null
  let subbed = 0
  let any = 0
  for (const obj of topLevelObjects(block)) {
    const n = Number(obj.match(/\bnumber:(\d+)/)?.[1] ?? obj.match(/\bepisode_number:(\d+)/)?.[1])
    // Upcoming shows can list placeholder episodes, which have no `playable` flag at all.
    if (!n || !/\bplayable:true/.test(obj)) continue
    any = Math.max(any, n)
    if (!/\bsubbed:false/.test(obj)) subbed = Math.max(subbed, n)
  }
  // The list was read: 0 means nothing is watchable yet (e.g. a movie still in cinemas).
  return subbed || any
}

/** Re:ANIME: `next_airing_episode:{airing_at:"2026-11-29T14:15:00Z",episode:8}` → unix seconds. */
export function reanimeNextAiring(html: string): number | null {
  const iso = html.match(/next_airing_episode:\{[^}]*?airing_at:"([^"]+)"/)?.[1]
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : Math.floor(t / 1000)
}
