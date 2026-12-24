// Reads Re:ANIME through the JSON its own pages load: `/watch/<slug>/__data.json` (SvelteKit page data) for
// one show, and `/api/v1/search` for many at once. Much smaller than the page, and it says exactly which
// episodes can be played. The sites don't document this, so callers fall back to reading the page (HTML).
import { seasonFromTitle } from '../src/episode.ts'
import type { SeasonEntry } from '../src/seasons.ts'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

export type AiringStatus = 'airing' | 'finished' | 'upcoming'

export function mapStatus(s: string | null | undefined): AiringStatus | null {
  const v = (s ?? '').toUpperCase().replace(/ /g, '_')
  if (v === 'RELEASING' || v === 'HIATUS') return 'airing'
  if (v === 'NOT_YET_RELEASED') return 'upcoming'
  if (v === 'FINISHED' || v === 'CANCELLED') return 'finished'
  return null
}

interface Title { english?: string; romaji?: string }
interface Cover { large?: string; extra_large?: string }
interface Relation {
  anime_id: string
  title?: Title
  cover_image?: Cover
  format?: string
  relation_type?: string
  season?: string
  season_year?: number
}
interface Episode { number?: number; episode_number?: number; playable?: boolean; subbed?: boolean }
export interface ReShow {
  anime: Relation & {
    anilist_id?: number
    mal_id?: number
    status?: string
    episodes_total?: number
    start_date?: { year?: number; month?: number; day?: number }
    next_airing_episode?: { airing_at?: string } | null
    relations?: Relation[] | null
  }
  episodes: Episode[]
}

export const isReanime = (url: string) => URL.canParse(url) && new URL(url).hostname.includes('reanime')
export const reanimeSlug = (url: string) => new URL(url).pathname.match(/^\/(?:watch|anime)\/([^/]+)/)?.[1] ?? null

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  return r?.ok ? r.json().catch(() => null) : null
}

/** Everything the site knows about one show, or null when it can't be read this way. */
export async function reanimeShow(url: string): Promise<ReShow | null> {
  const slug = reanimeSlug(url)
  if (!slug) return null
  const j = (await getJson(`${new URL(url).origin}/watch/${slug}/__data.json`)) as { nodes?: ({ type?: string; data?: unknown[] } | null)[] } | null
  for (const node of j?.nodes ?? []) {
    if (node?.type !== 'data' || !Array.isArray(node.data)) continue
    const page = unflatten(node.data) as Partial<ReShow> | null
    if (page?.anime?.anime_id) return { anime: page.anime, episodes: Array.isArray(page.episodes) ? page.episodes : [] }
  }
  return null
}

/**
 * Newest episode you can play (subtitled first); 0 when nothing is out yet. Upcoming shows can list
 * placeholder episodes ("Episode 1…8" of Sekiro): those have no `playable` flag, so it must be true.
 */
export function newestPlayable(episodes: Episode[]): number {
  const out = episodes.filter((e) => e.playable === true)
  const max = (xs: Episode[]) => xs.reduce((m, e) => Math.max(m, e.number ?? e.episode_number ?? 0), 0)
  return max(out.filter((e) => e.subbed !== false)) || max(out)
}

export function startedAt(show: ReShow): number | null {
  const { year, month, day } = show.anime.start_date ?? {}
  return year ? Date.UTC(year, (month || 1) - 1, day || 1) : null
}

/** Which search results can be watched already, by slug. One request covers a whole franchise. */
export async function reanimeReleased(origin: string, query: string): Promise<Map<string, boolean>> {
  const j = (await getJson(`${origin}/api/v1/search?limit=50&q=${encodeURIComponent(query)}`)) as
    | { results?: { anime_id: string; subbed?: number; dubbed?: number }[] }
    | null
  return new Map((j?.results ?? []).map((x) => [x.anime_id, (x.subbed ?? 0) > 0 || (x.dubbed ?? 0) > 0]))
}

export async function reanimeSearch(origin: string, query: string): Promise<string[]> {
  return [...(await reanimeReleased(origin, query)).keys()]
}

const SEASON_ORDER: Record<string, number> = { WINTER: 0, SPRING: 1, SUMMER: 2, FALL: 3 }

/**
 * The seasons, movies and extras of this show, in release order. Re:ANIME lists the whole franchise (Railgun
 * also shows A Certain Magical Index), so only entries sharing the show's base name are kept.
 */
export function reanimeRelated(show: ReShow, origin: string): SeasonEntry[] {
  const me = show.anime
  const all = [...(me.relations ?? [])]
  // Add the show itself if the list leaves it out (so "next season" knows where you are).
  if (!all.some((r) => r.anime_id === me.anime_id)) all.push(me)
  const order = (r: Relation) => (r.season_year || 9999) * 10 + (SEASON_ORDER[(r.season ?? '').toUpperCase()] ?? 5)
  const bases = (r: Relation) => [r.title?.english, r.title?.romaji].filter(Boolean).map((t) => baseTitle(t!)).filter((b) => b.length >= 4)
  const mine = bases(me)
  const same = all
    .filter((r) => r.anime_id === me.anime_id || !mine.length || bases(r).some((b) => mine.some((m) => b.startsWith(m) || m.startsWith(b))))
    .sort((a, b) => order(a) - order(b)) // ties keep the site's order

  // Labels: the title without the show's name ("The Apothecary Diaries Season 2" → "Season 2").
  const names = same.flatMap((r) => [r.title?.english, r.title?.romaji]).filter((t): t is string => !!t)
  const prefixes = [...new Set([...names, ...names.map((n) => n.replace(/\s*(season\s*\d+|\d+(st|nd|rd|th)\s+season).*$/i, ''))])]
    .filter((p) => p.length >= 4 && names.filter((n) => startsWithName(n, p)).length > 1)
    .sort((a, b) => a.length - b.length)
  return same.map((r) => {
    const title = r.title?.english || r.title?.romaji || null
    return {
      url: `${origin}/watch/${r.anime_id}`,
      label: shortLabel(title ?? r.anime_id, prefixes, r.format),
      title,
      image: r.cover_image?.large || r.cover_image?.extra_large || null,
      format: r.format || null,
      relation: r.relation_type || null,
      year: r.season_year || null,
      current: r.anime_id === me.anime_id,
    }
  })
}

function startsWithName(title: string, name: string) {
  const t = title.toLowerCase()
  const n = name.toLowerCase()
  return t.startsWith(n) && !/^[a-z0-9]/i.test(title.slice(name.length))
}

const FORMATS: Record<string, string> = { MOVIE: 'Movie', OVA: 'OVA', SPECIAL: 'Special', ONA: 'Web series', MUSIC: 'Music video' }

function shortLabel(title: string, prefixes: string[], format?: string) {
  const name = prefixes.find((p) => startsWithName(title, p))
  if (!name) return title
  const rest = title.slice(name.length).replace(/^[\s:,\-–—]+/, '').trim()
  if (!rest) return format === 'TV' || format === 'ONA' || !format ? 'Season 1' : (FORMATS[format] ?? 'Season 1')
  const nth = rest.match(/^(\d+)(?:st|nd|rd|th)\s+season(.*)$/i)
  if (nth) return `Season ${nth[1]}${nth[2]}`
  if (/^\d{1,2}$/.test(rest) && seasonFromTitle(title)) return `Season ${rest}`
  return rest
}

/** "A Certain Scientific Railgun T" → "a certain scientific railgun"; "Dali Si Rizhi 2" → "dali si rizhi" */
export function baseTitle(t: string) {
  return t
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s*[:(\-–—].*$/, '')
    .replace(/\b(\d+(st|nd|rd|th)\s+season|season\s*\d+|part\s*\d+|cour\s*\d+)\b/g, '')
    .replace(/\s+(ii|iii|iv|v|\d+|s|t|r|z|zz)$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * SvelteKit sends page data as one flat list where objects point at other entries by index
 * (the "devalue" format). This puts the original object back together.
 */
export function unflatten(values: unknown[]): unknown {
  const done = new Map<number, unknown>()
  const at = (i: number): unknown => {
    if (i < 0) return i === -3 ? NaN : i === -4 ? Infinity : i === -5 ? -Infinity : i === -6 ? -0 : undefined
    if (done.has(i)) return done.get(i)
    const v = values[i]
    if (Array.isArray(v)) {
      if (typeof v[0] === 'string') {
        const special = v[0] === 'Date' ? v[1] : undefined // the other special types aren't used by these pages
        done.set(i, special)
        return special
      }
      const out: unknown[] = []
      done.set(i, out)
      for (const n of v) out.push(at(n as number))
      return out
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      done.set(i, out)
      for (const [k, n] of Object.entries(v)) out[k] = at(n as number)
      return out
    }
    done.set(i, v)
    return v
  }
  return values.length ? at(0) : null
}
