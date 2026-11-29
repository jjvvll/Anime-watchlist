// MyAnimeList (official API v2, public data only — needs just MAL_CLIENT_ID) and the "For you" ranking.

const MAL = 'https://api.myanimelist.net/v2'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const DETAIL_FIELDS =
  'mean,num_scoring_users,media_type,status,num_episodes,start_season,genres,alternative_titles,main_picture,synopsis,rank,popularity'

export interface MalAnime {
  id: number
  title: string
  title_en: string | null
  picture: string | null
  mean: number | null
  users: number | null
  media_type: string | null
  status: string | null
  episodes: number | null
  season: { year: number; season: string } | null
  genres: string[]
  synopsis: string | null
  rank: number | null
  url: string
}

interface MalNode {
  id: number
  title: string
  main_picture?: { medium?: string; large?: string }
  alternative_titles?: { en?: string }
  mean?: number
  num_scoring_users?: number
  media_type?: string
  status?: string
  num_episodes?: number
  start_season?: { year: number; season: string }
  genres?: { name: string }[]
  synopsis?: string
  rank?: number
  recommendations?: { node: { id: number; title: string }; num_recommendations: number }[]
}

// Small in-memory cache (per server process) so the Discover tab doesn't re-ask MAL on every visit.
const cache = new Map<string, { at: number; value: unknown }>()
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T
  const value = await fn()
  cache.set(key, { at: Date.now(), value })
  if (cache.size > 2000) cache.delete(cache.keys().next().value!)
  return value
}

export function malClient(clientId: string | undefined) {
  if (!clientId) return null
  const get = async <T>(path: string): Promise<T> => {
    const r = await fetch(`${MAL}${path}`, { headers: { 'X-MAL-CLIENT-ID': clientId }, signal: AbortSignal.timeout(10000) })
    if (r.status === 401 || r.status === 403) throw new Error('MAL_BAD_CLIENT_ID')
    if (!r.ok) throw new Error(`MyAnimeList answered ${r.status}`)
    return (await r.json()) as T
  }

  const toAnime = (n: MalNode): MalAnime => ({
    id: n.id,
    title: n.title,
    title_en: n.alternative_titles?.en || null,
    picture: n.main_picture?.large ?? n.main_picture?.medium ?? null,
    mean: n.mean ?? null,
    users: n.num_scoring_users ?? null,
    media_type: n.media_type ?? null,
    status: n.status ?? null,
    episodes: n.num_episodes || null,
    season: n.start_season ?? null,
    genres: (n.genres ?? []).map((g) => g.name),
    synopsis: n.synopsis ? (n.synopsis.length > 320 ? n.synopsis.slice(0, 317).replace(/\s+\S*$/, '') + '…' : n.synopsis) : null,
    rank: n.rank ?? null,
    url: `https://myanimelist.net/anime/${n.id}`,
  })

  const details = (id: number) =>
    cached(`d:${id}`, 12 * 3600_000, async () => toAnime(await get<MalNode>(`/anime/${id}?fields=${DETAIL_FIELDS}`)))

  const recommendations = (id: number) =>
    cached(`r:${id}`, 24 * 3600_000, async () => (await get<MalNode>(`/anime/${id}?fields=recommendations`)).recommendations ?? [])

  return {
    /** Everything MAL lists for a season, highest score first. */
    season: (year: number, season: string) =>
      cached(`s:${year}:${season}`, 3 * 3600_000, async () => {
        const j = await get<{ data: { node: MalNode }[] }>(
          `/anime/season/${year}/${season}?sort=anime_score&limit=200&fields=${DETAIL_FIELDS}`,
        )
        return j.data.map((d) => toAnime(d.node))
      }),

    /**
     * Suggestions from your watchlist: each of your anime's MAL recommendations ("fans of X also liked Y"),
     * weighted by how many fans voted and how much the source anime matters to you, minus what you already have.
     */
    async forYou(sources: { malId: number; title: string; weight: number }[], exclude: Set<number>) {
      const score = new Map<number, number>()
      const because = new Map<number, Map<string, number>>()
      await mapLimit(sources, 5, async (s) => {
        const recs = await recommendations(s.malId).catch(() => [])
        for (const r of recs) {
          if (exclude.has(r.node.id)) continue
          const w = s.weight * Math.log2(1 + r.num_recommendations)
          score.set(r.node.id, (score.get(r.node.id) ?? 0) + w)
          const b = because.get(r.node.id) ?? new Map<string, number>()
          b.set(s.title, (b.get(s.title) ?? 0) + w)
          because.set(r.node.id, b)
        }
      })
      const top = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, 36)
      const items = await mapLimit(top, 6, async ([id, sc]) => {
        const d = await details(id).catch(() => null)
        if (!d) return null
        const reasons = [...(because.get(id) ?? new Map()).entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t)
        // Shows several of your anime point to rank highest; MAL score breaks ties.
        return { ...d, match: sc * (d.mean ? d.mean / 7.5 : 0.85), because: reasons.slice(0, 3), because_count: reasons.length }
      })
      return items
        .filter((x): x is NonNullable<typeof x> => !!x)
        .sort((a, b) => b.match - a.match)
        .slice(0, 30)
    },

    details,
  }
}

/** MAL ids for your saved anime: via AniList (most cards have an AniList id), else read from the anime page. */
export async function malIdsFor(rows: { id: string; url: string; anilist_id: number | null }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const anilistIds = [...new Set(rows.map((r) => r.anilist_id).filter((x): x is number => !!x))]
  const alToMal = new Map<number, number>()
  const unknown = anilistIds.filter((id) => !cache.has(`al:${id}`))
  for (let i = 0; i < unknown.length; i += 50) {
    const chunk = unknown.slice(i, i + 50)
    const r = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: 'query($ids:[Int]){ Page(perPage:50){ media(id_in:$ids, type:ANIME){ id idMal } } }', variables: { ids: chunk } }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null)
    const j = (await r?.json().catch(() => null)) as { data?: { Page?: { media: { id: number; idMal: number | null }[] } } } | null
    for (const m of j?.data?.Page?.media ?? []) cache.set(`al:${m.id}`, { at: Date.now(), value: m.idMal })
  }
  for (const id of anilistIds) {
    const v = cache.get(`al:${id}`)?.value as number | null | undefined
    if (v) alToMal.set(id, v)
  }
  const missing: typeof rows = []
  for (const r of rows) {
    const mal = r.anilist_id ? alToMal.get(r.anilist_id) : undefined
    if (mal) out.set(r.id, mal)
    else missing.push(r)
  }
  // No AniList id: the pages themselves carry it (Re:ANIME `mal_id:123`, Anikoto `data-mal="123"`).
  await mapLimit(missing.slice(0, 20), 4, async (r) => {
    const mal = await cached(`page:${r.url}`, 7 * 24 * 3600_000, async () => {
      const html = await fetchText(r.url)
      const m = html?.match(/\bmal_id:(\d+)/)?.[1] ?? html?.match(/data-mal="(\d+)"/)?.[1]
      if (m && m !== '0') return Number(m)
      const id = html?.match(/id="watch-main"[^>]*data-id="(\d+)"/)?.[1]
      if (!id || !r.url.includes('anikoto')) return null
      const list = await fetchText(`${new URL(r.url).origin}/ajax/episode/list/${id}`, true)
      const dm = list?.match(/data-mal=\\?"(\d+)/)?.[1]
      return dm ? Number(dm) : null
    }).catch(() => null)
    if (mal) out.set(r.id, mal)
  })
  return out
}

/**
 * Finds where to watch a MAL anime: Re:ANIME search, then the result whose page has the same mal_id;
 * otherwise Anikoto's search, matched by title.
 */
export async function findWatchPage(malId: number, titles: string[]): Promise<string | null> {
  const names = [...new Set(titles.filter(Boolean))]
  for (const q of names.slice(0, 2)) {
    const html = await fetchText(`https://reanime.cz/search?q=${encodeURIComponent(q)}`)
    const slugs = [...new Set([...(html ?? '').matchAll(/href="\/anime\/([^"?#]+)"/g)].map((m) => m[1]))].slice(0, 5)
    for (const slug of slugs) {
      const page = await fetchText(`https://reanime.cz/watch/${slug}`)
      if (page?.match(/\bmal_id:(\d+)/)?.[1] === String(malId)) return `https://reanime.cz/watch/${slug}`
    }
  }
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const wanted = new Set(names.map(norm))
  for (const q of names.slice(0, 2)) {
    const html = await fetchText(`https://anikototv.bz/filter?keyword=${encodeURIComponent(q)}`)
    for (const m of (html ?? '').matchAll(/<a[^>]+href="(https:\/\/anikototv\.bz\/watch\/[^"]+)"[^>]*data-jp="([^"]*)"[^>]*>\s*([^<]*)</g)) {
      if (wanted.has(norm(m[2])) || wanted.has(norm(m[3]))) return m[1]
    }
  }
  return null
}

async function fetchText(url: string, xhr = false) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: xhr ? 'application/json' : 'text/html', ...(xhr ? { 'X-Requested-With': 'XMLHttpRequest' } : {}) },
    signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  return r?.ok ? (await r.text()).slice(0, 1_500_000) : null
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

/** The anime season a date falls in (MAL: winter = Jan–Mar, spring, summer, fall = Oct–Dec). */
export function seasonOf(d = new Date()) {
  const m = d.getUTCMonth()
  return { year: d.getUTCFullYear(), season: ['winter', 'spring', 'summer', 'fall'][Math.floor(m / 3)] }
}
