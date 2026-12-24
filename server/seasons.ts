// Reads the list of seasons / related entries from an Anikoto or Re:ANIME page.
import { animeKey } from '../src/episode.ts'
import type { SeasonEntry } from '../src/seasons.ts'
import { anikotoLatestById } from './episodes.ts'
import { baseTitle, newestPlayable, reanimeRelated, reanimeReleased, reanimeShow, type ReShow } from './reanime.ts'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

/** From a page's HTML. `saved` is the list saved earlier: what was out then is still out, so it isn't asked again. */
export async function fetchSeasons(pageUrl: string, html: string, saved: SeasonEntry[] = []): Promise<SeasonEntry[]> {
  const u = new URL(pageUrl)
  let list: SeasonEntry[] = []
  if (u.hostname.includes('anikoto')) list = await anikotoSeasons(u, html, knownReleased(saved))
  else if (u.hostname.includes('reanime')) list = reanimeSeasons(u, html)
  return tidy(list, pageUrl)
}

/** From Re:ANIME's JSON, with each entry marked as out or not. */
export async function reanimeSeasonList(show: ReShow, pageUrl: string, saved: SeasonEntry[] = []): Promise<SeasonEntry[]> {
  const { origin } = new URL(pageUrl)
  const list = tidy(reanimeRelated(show, origin), pageUrl)
  const known = knownReleased(saved)
  for (const e of list) {
    if (e.current) e.released = newestPlayable(show.episodes) > 0
    else if (known.has(animeKey(e.url))) e.released = true
  }
  const slug = (e: SeasonEntry) => e.url.split('/watch/')[1]
  if (list.some((e) => e.released == null)) {
    const found = await reanimeReleased(origin, baseTitle(show.anime.title?.english || show.anime.title?.romaji || ''))
    for (const e of list) e.released ??= found.get(slug(e)) ?? null
  }
  // The few the search didn't return: ask for each one.
  const rest = list.filter((e) => e.released == null)
  for (let i = 0; i < rest.length; i += 4) {
    await Promise.all(rest.slice(i, i + 4).map(async (e) => {
      const s = await reanimeShow(e.url)
      if (s) e.released = newestPlayable(s.episodes) > 0
    }))
  }
  return list
}

function knownReleased(saved: SeasonEntry[]) {
  return new Set(saved.filter((e) => e.released).map((e) => animeKey(e.url)))
}

function tidy(list: SeasonEntry[], pageUrl: string): SeasonEntry[] {
  // Drop duplicates (same show listed twice) and make sure the page we're on is marked as current.
  const k = animeKey(pageUrl)
  const seen = new Set<string | null>()
  list = list.filter((e) => {
    const key = animeKey(e.url)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (list.length < 2) return [] // a single entry means there are no other seasons
  if (list.some((e) => animeKey(e.url) === k)) for (const e of list) e.current = animeKey(e.url) === k
  return list.slice(0, 60)
}

// ---------------------------------------------------------------- Anikoto

async function anikotoApi(u: URL, path: string): Promise<string | null> {
  const r = await fetch(`${u.origin}/api/${path}`, {
    headers: { 'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest', Referer: u.href, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!r?.ok) return null
  const j = (await r.json().catch(() => ({}))) as { result?: string | false }
  return typeof j.result === 'string' ? j.result : null
}

/**
 * Anikoto loads two lists after the page opens:
 *  - /api/seasons/<id>     the season bar ("Season 1 · The Movie · Season 2 …"), when the show has one
 *  - /api/watch-order/<id> the "Related" sidebar (all seasons, movies and spin-offs, incl. "View all")
 * The season bar is preferred; many shows (e.g. The Elusive Samurai) only list their sequel under Related.
 */
async function anikotoSeasons(u: URL, html: string, known: Set<string | null>): Promise<SeasonEntry[]> {
  const id = html.match(/api\/(?:seasons|watch-order)\/(\d+)/)?.[1]
  if (!id) return []
  const [bar, related] = await Promise.all([anikotoApi(u, `seasons/${id}`), anikotoApi(u, `watch-order/${id}`)])

  // The Related list also carries each show's id (data-tip), which is all its episode list needs.
  const ids = new Map([...(related ?? '').matchAll(/data-tip="(\d+)"[\s\S]*?<a href="([^"]+)"/g)].map((m) => [animeKey(decode(m[2])), m[1]]))
  const markReleased = async (list: SeasonEntry[]) => {
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(list.slice(i, i + 4).map(async (e) => {
        const k = animeKey(e.url)
        if (known.has(k)) e.released = true
        else if (ids.has(k)) {
          const n = await anikotoLatestById(u, ids.get(k)!).catch(() => null)
          if (n != null) e.released = n > 0
        }
      }))
    }
    return list
  }

  if (bar) {
    const out: SeasonEntry[] = []
    const re = /<div class="swiper-slide season([^"]*)">\s*<a href="([^"]+)"(?:\s+style="[^"]*url\(([^)]+)\)[^"]*")?[^>]*>\s*<div class="name"[^>]*>([^<]*)<\/div>/gi
    for (const m of bar.matchAll(re)) {
      out.push({
        url: decode(m[2]),
        label: decode(m[4]).trim(),
        image: m[3] ? decode(m[3]).replace(/^['"]|['"]$/g, '') : null,
        current: /\bactive\b/.test(m[1]),
      })
    }
    if (out.length >= 2) return markReleased(out)
  }
  if (!related) return []

  // Related list: keep entries of the same show (same Japanese base name) that have a watch page here.
  const myJp = decode(
    html.match(/itemprop=["']name["'][^>]*data-jp=(["'])(.+?)\1/i)?.[2] ??
      html.match(/data-jp=(["'])(.+?)\1[^>]*itemprop=["']name["']/i)?.[2] ??
      '',
  )
  const base = baseName(myJp)
  const out: SeasonEntry[] = []
  const re = /<div class="item[^"]*"[^>]*>[\s\S]*?(?:<img src="([^"]+)")?[\s\S]*?<a class="name d-title" href="([^"]+)" data-jp="([^"]*)"[^>]*>\s*([\s\S]*?)\s*<\/a>/g
  for (const m of related.matchAll(re)) {
    const url = decode(m[2])
    if (!/\/watch\//.test(url)) continue // "search" links: not available on the site
    const jp = decode(m[3])
    if (base && !baseName(jp).startsWith(base) && !base.startsWith(baseName(jp))) continue
    out.push({ url, label: decode(m[4]).trim(), title: jp || null, image: m[1] ? decode(m[1]) : null })
  }
  return out.length >= 2 ? markReleased(out) : out
}

/** "Nige Jouzu no Wakagimi 2nd Season" → "nige jouzu no wakagimi" */
function baseName(jp: string) {
  return jp
    .toLowerCase()
    .replace(/\s*[-:(].*$/, '')
    .replace(/\b(\d+(st|nd|rd|th)\s+season|season\s*\d+|part\s*\d+|\d+)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------- Re:ANIME

const SEASON_ORDER: Record<string, number> = { WINTER: 0, SPRING: 1, SUMMER: 2, FALL: 3 }

/**
 * Re:ANIME embeds the full "Related Anime" list in its page data (`relations:[{anime_id:…}]`), including
 * the entries hidden behind "Show N More". The visible list only adds nicer labels ("SEASON 1", "S").
 */
function reanimeSeasons(u: URL, html: string): SeasonEntry[] {
  const labels = visibleLabels(html)
  const slug = u.pathname.match(/^\/watch\/([^/]+)/)?.[1] ?? ''

  // There can be several relations blocks (one per anime in the page data); use the one about this show.
  const blocks: string[] = []
  for (let i = html.indexOf('relations:['); i >= 0; i = html.indexOf('relations:[', i + 1)) {
    const block = matchBracket(html, i + 'relations:'.length)
    if (block) blocks.push(block)
  }
  const block =
    blocks.find((b) => b.includes(`anime_id:"${slug}"`)) ??
    blocks.sort((a, b) => b.length - a.length)[0]

  const out: (SeasonEntry & { order: number })[] = []
  if (block) {
    for (const obj of topLevelObjects(block)) {
      const id = str(obj, 'anime_id')
      if (!id) continue
      const year = Number(obj.match(/season_year:(\d{4})/)?.[1]) || null
      const season = obj.match(/\bseason:"([A-Z]+)"/)?.[1] ?? ''
      const english = str(obj, 'english')
      const romaji = str(obj, 'romaji')
      const format = obj.match(/\bformat:"([A-Z_]+)"/)?.[1] ?? null
      out.push({
        url: `${u.origin}/watch/${id}`,
        label: labels.get(id) ?? english ?? romaji ?? id,
        title: english ?? romaji,
        image: str(obj, 'large') ?? str(obj, 'extra_large'),
        format,
        year,
        order: (year ?? 9999) * 10 + (SEASON_ORDER[season] ?? 5),
      })
    }
  }
  // Fall back to the visible list if the page data couldn't be read.
  if (out.length === 0) return visibleList(u, html)

  // Add the current show if the list doesn't include it (so "next season" knows where you are).
  if (!out.some((e) => e.url.endsWith(`/watch/${slug}`))) {
    const year = Number(html.match(/season_year:(\d{4})/)?.[1]) || null
    const season = html.match(/\bseason:"(WINTER|SPRING|SUMMER|FALL)"/)?.[1] ?? ''
    out.push({
      url: `${u.origin}/watch/${slug}`,
      label: labels.get(slug) ?? decode(html.match(/data-anime-title[^>]*\stitle=(["'])(.+?)\1/)?.[2] ?? slug),
      format: html.match(/format:"([A-Z_]+)",status:/)?.[1] ?? null,
      year,
      order: (year ?? 9999) * 10 + (SEASON_ORDER[season] ?? 5),
      current: true,
    })
  }
  out.sort((a, b) => a.order - b.order) // release order; ties keep the site's order

  // Re:ANIME lists the whole franchise (Railgun also shows A Certain Magical Index, Accelerator…).
  // Keep only entries of the same show: their English or romaji title shares the current show's base name.
  const me = out.find((e) => e.url.endsWith(`/watch/${slug}`))
  const myTitles = [me?.title, me?.label, ...block?.match(new RegExp(`anime_id:"${slug}"[\\s\\S]{0,1500}?romaji:"([^"]*)"`))?.slice(1) ?? [],
    html.match(/data-anime-title[^>]*\stitle=(["'])(.+?)\1/)?.[2]]
  const myBases = [...new Set(myTitles.filter(Boolean).map((t) => baseTitle(decode(t!))).filter((b) => b.length >= 4))]
  const related = myBases.length
    ? out.filter((e) => {
        if (e.url.endsWith(`/watch/${slug}`)) return true
        const theirs = [e.title, e.label, block?.match(new RegExp(`anime_id:"${e.url.split('/watch/')[1]}"[\\s\\S]{0,1500}?romaji:"([^"]*)"`))?.[1]]
          .filter(Boolean)
          .map((t) => baseTitle(t!))
        return theirs.some((b) => b.length >= 4 && myBases.some((m) => b.startsWith(m) || m.startsWith(b)))
      })
    : out
  return related.map(({ order: _order, ...e }) => e)
}

/** Labels from the visible list ("SEASON 1", "S", "OVA"), keyed by slug. */
function visibleLabels(html: string) {
  const map = new Map<string, string>()
  for (const e of visibleList(new URL('https://x'), html)) map.set(e.url.replace('https://x/watch/', ''), e.label)
  return map
}

function visibleList(u: URL, html: string): SeasonEntry[] {
  const start = html.indexOf('>Related Anime<')
  if (start < 0) return []
  const seg = html.slice(start, start + 80_000)
  const out: SeasonEntry[] = []
  for (const m of seg.matchAll(/<a href="\/anime\/([^"]+)" class="([^"]*)">([\s\S]*?)<\/a>/g)) {
    const label = m[3].match(/uppercase[^"]*">([^<]*)<\/span>/)?.[1]?.trim()
    if (!label) continue
    out.push({
      url: `${u.origin}/watch/${m[1]}`,
      label: titleCase(label),
      title: decode(m[3].match(/alt="([^"]*)"/)?.[1] ?? '') || null,
      image: m[3].match(/src="([^"]+)"/)?.[1] ?? null,
      format: m[3].match(/class="shrink-0[^"]*">\s*([A-Z_]+)/)?.[1] ?? null,
      year: Number(m[3].match(/•\s*(\d{4})/)?.[1]) || null,
      current: m[2].includes('pointer-events-none'),
    })
  }
  return out
}

// ---------------------------------------------------------------- helpers

/** Returns the `[…]` or `{…}` starting at `start`, skipping brackets inside strings. */
export function matchBracket(s: string, start: number): string | null {
  const open = s[start]
  const close = open === '[' ? ']' : '}'
  let depth = 0
  let inStr: string | null = null
  for (let i = start; i < s.length && i < start + 400_000; i++) {
    const c = s[i]
    if (inStr) {
      if (c === '\\') i++
      else if (c === inStr) inStr = null
      continue
    }
    if (c === '"' || c === "'") inStr = c
    else if (c === open) depth++
    else if (c === close && --depth === 0) return s.slice(start, i + 1)
  }
  return null
}

/** Splits `[{…},{…}]` into its top-level objects. */
export function topLevelObjects(arr: string): string[] {
  const out: string[] = []
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] !== '{') continue
    const obj = matchBracket(arr, i)
    if (!obj) break
    out.push(obj)
    i += obj.length - 1
  }
  return out
}

function str(obj: string, key: string): string | null {
  const v = obj.match(new RegExp(`\\b${key}:"((?:[^"\\\\]|\\\\.)*)"`))?.[1]
  if (!v) return null
  try {
    return JSON.parse(`"${v}"`) as string
  } catch {
    return v
  }
}

function titleCase(s: string) {
  return s.length <= 3 ? s : s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
}

function decode(s: string) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}
