// Episode/season helpers shared by the browser and the local server.

/** Episode number from a watch link: Anikoto `/ep-5`, Re:ANIME `?ep=5`, generic `-episode-5`. */
export function episodeFromUrl(url: string): number | null {
  const m =
    url.match(/\/ep-(\d+)(?:[/?#]|$)/i) ??
    url.match(/[?&#]ep(?:isode)?=(\d+)/i) ??
    url.match(/[-/]episode-(\d+)(?:[/?#]|$)/i)
  return m ? Number(m[1]) : null
}

/** Season number from a title like "Black Clover Season 2", "2nd Season", "S3", "White Cat Legend 3". */
export function seasonFromTitle(title: string): number | null {
  const m =
    title.match(/\bseason\s*(\d{1,2})\b/i) ??
    title.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i) ??
    title.match(/\bS(\d{1,2})\b/) ??
    // Trailing sequel number ("White Cat Legend 3"), but not "Kaiju No. 8" or "Mob Psycho 100".
    title.match(/(?<!\bno\.?)\s([2-9])$/i)
  return m ? Number(m[1]) : null
}

/** Rewrite a watch link so it points at a given episode (keeps unknown sites untouched). */
export function urlForEpisode(url: string, ep: number): string {
  if (/\/ep-\d+/i.test(url)) return url.replace(/\/ep-\d+/i, `/ep-${ep}`)
  if (/[?&]ep=[^&#]*/i.test(url)) return url.replace(/([?&]ep=)[^&#]*/i, `$1${ep}`)
  try {
    const u = new URL(url)
    if (u.hostname.includes('anikoto') && /^\/watch\/[^/]+\/?$/.test(u.pathname)) {
      u.pathname = u.pathname.replace(/\/?$/, `/ep-${ep}`)
      return u.href
    }
    if (u.hostname.includes('reanime') && u.pathname.startsWith('/watch/')) {
      u.searchParams.set('ep', String(ep))
      return u.href
    }
  } catch {
    /* not a URL */
  }
  return url
}

export function progressLabel(season: number | null, episode: number | null) {
  const parts = []
  if (season) parts.push(`S${season}`)
  if (episode != null) parts.push(`Ep ${episode}`)
  return parts.join(' · ')
}

/**
 * Identifies an anime regardless of which episode a link points at, e.g.
 * `anikototv.bz/watch/black-clover-season-2/ep-5` and `…/black-clover-season-2` → "anikoto:black-clover-season-2".
 */
export function animeKey(url: string): string | null {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./, '')
    const site = host.includes('anikoto') ? 'anikoto' : host.includes('reanime') ? 'reanime' : host
    // Re:ANIME's /anime/<slug> info page is the same anime as /watch/<slug>.
    const watch = u.pathname.match(/^\/(?:watch|anime)\/([^/]+)/)?.[1]
    const path = watch ?? u.pathname.replace(/\/(ep-\d+|episode-\d+)\/?$/i, '').replace(/\/$/, '')
    return `${site}:${decodeURIComponent(path).toLowerCase()}`
  } catch {
    return null
  }
}

/** Episode number from a page title like "Dreamland - Episode 7 | Re:ANIME". */
export function episodeFromTitle(title: string): number | null {
  const m = title.match(/\bEp(?:isode)?\.?\s*(\d+)/i)
  return m ? Number(m[1]) : null
}

/** Re:ANIME's info page (/anime/<slug>) and watch page (/watch/<slug>) are the same anime; keep the watch page. */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url)
    if (u.hostname.includes('reanime') && u.pathname.startsWith('/anime/')) {
      u.pathname = u.pathname.replace(/^\/anime\//, '/watch/')
      return u.href
    }
  } catch {
    /* not a URL */
  }
  return url
}
