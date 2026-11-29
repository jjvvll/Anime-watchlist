// Season lists scraped from the anime sites, shared by the browser and the local server.
import { seasonFromTitle } from './episode.ts'

export interface SeasonEntry {
  url: string
  label: string // "Season 2: Part 2", "S", "The Movie", …
  title?: string | null
  image?: string | null
  format?: string | null // TV / MOVIE / OVA / ONA / SPECIAL (Re:ANIME only)
  year?: number | null
  current?: boolean
  /** Set once this entry was auto-added to Waiting, so deleting that card doesn't bring it back. */
  auto_added?: boolean
}

/** A real season (not a movie, OVA, special or spin-off short). */
export function isMainSeason(e: SeasonEntry) {
  const text = `${e.label} ${e.title ?? ''}`
  if (e.format === 'TV' || e.format === 'TV_SHORT') return true
  // Web series (common for Chinese anime) count as seasons, unless they're shorts / specials.
  if (e.format === 'ONA') return !/mini|petit|chibi|special|recap|short|break time|picture drama/i.test(text)
  if (e.format) return false
  return !/movie|film|ova|oad|special|recap|picture drama|break time|petit|chibi/i.test(text)
}

export function currentIndex(list: SeasonEntry[], key: (url: string) => string | null, url: string) {
  const k = key(url)
  const byKey = list.findIndex((e) => key(e.url) === k)
  return byKey >= 0 ? byKey : list.findIndex((e) => e.current)
}

/**
 * The main seasons in watch order. Sites don't always list them in order (Re:ANIME shows White Cat
 * Legend as "Season 2, ONA, White Cat Legend 3"), so when the season numbers in the labels/titles
 * say otherwise, sort by them. A single unnumbered season is taken to be Season 1.
 */
export function orderedMains(list: SeasonEntry[]) {
  let mains = list.filter(isMainSeason)
  // When a show has TV seasons, its web-only entries are shorts/extras (e.g. Apothecary Diaries' "Maomao no Hitorigoto").
  if (mains.some((e) => e.format === 'TV' || e.format === 'TV_SHORT')) mains = mains.filter((e) => e.format !== 'ONA')
  const nums = mains.map((e) => seasonFromTitle(e.label) ?? (e.title ? seasonFromTitle(e.title) : null) ?? (/^season\s*1$/i.test(e.label) ? 1 : null))
  const missing = nums.filter((n) => n == null).length
  if (missing === 1 && !nums.includes(1)) nums[nums.indexOf(null)] = 1
  if (nums.some((n) => n == null)) return mains
  if (new Set(nums).size !== nums.length) return mains // duplicates like "Season 2" + "Season 2: Part 2": keep site order
  return mains.map((e, i) => [e, nums[i]!] as const).sort((a, b) => a[1] - b[1]).map(([e]) => e)
}

/** The next main season after the one at `url`, or null when it's the latest. */
export function nextSeason(list: SeasonEntry[] | null | undefined, key: (url: string) => string | null, url: string) {
  if (!list?.length) return null
  const k = key(url)
  const mains = orderedMains(list)
  const mi = mains.findIndex((e) => key(e.url) === k)
  if (mi >= 0) return mains[mi + 1] ?? null
  // Currently on a movie/special: the next main season listed after it.
  const i = currentIndex(list, key, url)
  if (i < 0) return null
  return list.slice(i + 1).find(isMainSeason) ?? null
}

/** 1-based position of `url` among the main seasons, e.g. Dragon Maid "S" → 2. */
export function seasonPosition(list: SeasonEntry[] | null | undefined, key: (url: string) => string | null, url: string) {
  if (!list?.length) return null
  const k = key(url)
  const mains = orderedMains(list)
  const i = mains.findIndex((e) => key(e.url) === k)
  return i >= 0 ? i + 1 : null
}
