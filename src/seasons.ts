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
  /** How the site relates it to the show: PREQUEL / SEQUEL / SIDE_STORY / SPIN_OFF … (Re:ANIME only) */
  relation?: string | null
  /** true = watchable, false = listed but not out yet, missing = not known. */
  released?: boolean | null
  /** Set once this entry was auto-added to Waiting, so deleting that card doesn't bring it back. */
  auto_added?: boolean
}

const SIDE = /^(SIDE_STORY|SPIN_OFF|ALTERNATIVE|SUMMARY|COMPILATION|CHARACTER|OTHER)$/

/** A real season (not a movie, OVA, special or spin-off short). */
export function isMainSeason(e: SeasonEntry) {
  const text = `${e.label} ${e.title ?? ''}`
  if (e.format === 'TV' || e.format === 'TV_SHORT') return true
  // Web series (common for Chinese anime) count as seasons, unless they're shorts / specials.
  if (e.format === 'ONA') return !SIDE.test(e.relation ?? '') && !/mini|petit|chibi|special|recap|short|break time|picture drama/i.test(text)
  // A finale released as a special but titled as a season (The Disastrous Life of Saiki K. Season 3).
  if (e.format === 'SPECIAL') return e.relation === 'SEQUEL' && /\bseason \d+$/i.test(e.title ?? '')
  if (e.format) return false
  return !/movie|film|ova|oad|special|recap|picture drama|break time|petit|chibi/i.test(text)
}

/**
 * Can it be watched yet? When the site hasn't been asked, go by the date: announced seasons have a future
 * year or none at all (Anikoto gives neither a format nor a year, so its entries count as out).
 */
export function isReleased(e: SeasonEntry, now = new Date()) {
  if (e.released != null) return e.released
  if (e.year) return e.year <= now.getFullYear()
  return !e.format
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
  // When a show has TV seasons, web-only entries are usually shorts/extras (e.g. Apothecary Diaries' "Maomao no
  // Hitorigoto"). Not always: Reincarnated as a Sword is "ONA" for seasons 1 and 2 and "TV" for season 3, so keep
  // the ones the site calls a prequel/sequel, and the season you're on.
  if (mains.some((e) => e.format === 'TV' || e.format === 'TV_SHORT')) mains = mains.filter((e) => e.format !== 'ONA' || e.relation || e.current)
  const nums = mains.map((e) => seasonFromTitle(e.label) ?? (e.title ? seasonFromTitle(e.title) : null) ?? (/^season\s*1$/i.test(e.label) ? 1 : null))
  const missing = nums.filter((n) => n == null).length
  if (missing === 1 && !nums.includes(1)) nums[nums.indexOf(null)] = 1
  if (nums.some((n) => n == null)) return mains
  if (new Set(nums).size !== nums.length) return mains // duplicates like "Season 2" + "Season 2: Part 2": keep site order
  return mains.map((e, i) => [e, nums[i]!] as const).sort((a, b) => a[1] - b[1]).map(([e]) => e)
}

/**
 * What comes after the season at `url`: `next` is the next season you can watch now, `upcoming` one that's
 * announced but not out (only when there's no `next`).
 */
export function whatsNext(list: SeasonEntry[] | null | undefined, key: (url: string) => string | null, url: string) {
  const none: { next: SeasonEntry | null; upcoming: SeasonEntry | null } = { next: null, upcoming: null }
  if (!list?.length) return none
  const k = key(url)
  const mains = orderedMains(list)
  const mi = mains.findIndex((e) => key(e.url) === k)
  let after = mains.slice(mi + 1)
  if (mi < 0) {
    // Currently on a movie/special: the main seasons listed after it.
    const i = currentIndex(list, key, url)
    if (i < 0) return none
    after = list.slice(i + 1).filter(isMainSeason)
  }
  const next = after.find((e) => isReleased(e)) ?? null
  return { next, upcoming: next ? null : (after[0] ?? null) }
}

/** The main seasons that can be watched now, in watch order. */
export function releasedMains(list: SeasonEntry[]) {
  return orderedMains(list).filter((e) => isReleased(e))
}

/** Worth waiting for: a season or a movie, not an OVA, special or spin-off short. */
export function isSeasonOrMovie(e: SeasonEntry) {
  if (isMainSeason(e) || e.format === 'MOVIE') return true
  return !e.format && !/ova|oad|special|recap|picture drama|break time|petit|chibi/i.test(`${e.label} ${e.title ?? ''}`)
}

/** 1-based position of `url` among the main seasons, e.g. Dragon Maid "S" → 2. */
export function seasonPosition(list: SeasonEntry[] | null | undefined, key: (url: string) => string | null, url: string) {
  if (!list?.length) return null
  const k = key(url)
  const mains = orderedMains(list)
  const i = mains.findIndex((e) => key(e.url) === k)
  return i >= 0 ? i + 1 : null
}
