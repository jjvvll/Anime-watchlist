import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { fetchPreview } from './preview.ts'
import { fetchSeasons, reanimeSeasonList } from './seasons.ts'
import { latestEpisode, reanimeNextAiring } from './episodes.ts'
import { isReanime, mapStatus, newestPlayable, reanimeShow, startedAt, type AiringStatus } from './reanime.ts'
import { findWatchPage, malClient, malIdsFor, seasonOf } from './mal.ts'
import { isSeasonOrMovie, releasedMains, seasonPosition, whatsNext, type SeasonEntry } from '../src/seasons.ts'
import { animeKey, canonicalUrl, episodeFromTitle, episodeFromUrl, seasonFromTitle, urlForEpisode } from '../src/episode.ts'

type Env = Record<string, string | undefined>
type Next = (err?: unknown) => void

const TABLE = 'anime_watchlist'
const LINKS = 'saved_links'
const COOKIE = 'aw_session'
const STATUSES = ['plan', 'watching', 'completed', 'dropped']
const EDITABLE = [
  'title', 'url', 'thumbnail_url', 'is_favorite', 'status', 'notes', 'season', 'episode',
  'kind', 'archived', 'next_episode_at', 'total_episodes', 'anilist_id', 'airing_status', 'seasons', 'latest_episode', 'notify_release',
] as const
const INT_FIELDS: Record<string, [min: number, label: string]> = {
  season: [1, 'Season'],
  episode: [0, 'Episode'],
  total_episodes: [1, 'Total episodes'],
  anilist_id: [1, 'AniList id'],
  latest_episode: [0, 'Latest episode'],
}
// Columns added after the first version; used to detect a database that still needs the SQL update.
const COLUMNS =
  'id,title,url,thumbnail_url,is_favorite,status,notes,created_at,updated_at,season,episode,' +
  'kind,archived,archived_at,next_episode_at,total_episodes,anilist_id,airing_status,airing_checked_at,seasons,latest_episode,position,notify_release,released_at,notified_at'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function createApi(env: Env) {
  const url = env.SUPABASE_URL
  const key = env.SUPABASE_SECRET_KEY
  const password = env.SITE_PASSWORD || env.APP_PASSWORD || ''
  const mal = malClient(env.MAL_CLIENT_ID)
  let db: SupabaseClient | null = null
  if (url && key) {
    db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  }

  // Session token = HMAC of the password, so changing SITE_PASSWORD (or AUTH_SECRET) logs everyone out.
  const secret = env.AUTH_SECRET || key || 'no-key'
  const token = createHmac('sha256', secret).update(`session:${password}`).digest('hex')

  const isAuthed = (req: IncomingMessage) => {
    if (!password) return true
    const cookie = parseCookies(req.headers.cookie)[COOKIE]
    if (cookie && safeEqual(cookie, token)) return true
    // The browser extension sends the site password in a header instead of a cookie.
    const header = req.headers['x-watchlist-password']
    return typeof header === 'string' && safeEqual(header, password)
  }

  // The last card being added, so adds run one after another (see quickAdd).
  let adding: Promise<unknown> = Promise.resolve()

  const requireDb = () => {
    if (!db) throw new HttpError(500, 'SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env')
    return db
  }

  const dbError = (error: { code?: string; message: string }) => {
    if (error.code === 'PGRST205' || error.code === '42P01') {
      return new HttpError(503, 'TABLE_MISSING')
    }
    if (error.code === 'PGRST204' || error.code === '42703') {
      return new HttpError(503, 'SCHEMA_OUTDATED')
    }
    return new HttpError(500, error.message)
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const u = new URL(req.url ?? '/', 'http://local')
    const path = u.pathname.replace(/^\/api/, '') || '/'
    const method = req.method ?? 'GET'

    if (path === '/session' && method === 'GET') {
      return send(res, 200, { authed: isAuthed(req), passwordRequired: !!password, configured: !!db })
    }
    if (path === '/login' && method === 'POST') {
      const body = await readJson(req)
      if (!password || safeEqual(String(body.password ?? ''), password)) {
        res.setHeader(
          'Set-Cookie',
          `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${60 * 60 * 24 * 90}${secure(req)}`,
        )
        return send(res, 200, { ok: true })
      }
      await new Promise((r) => setTimeout(r, 600))
      throw new HttpError(401, 'Wrong password')
    }
    if (path === '/logout' && method === 'POST') {
      res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure(req)}`)
      return send(res, 200, { ok: true })
    }

    if (!isAuthed(req)) throw new HttpError(401, 'Not logged in')

    // Called by the browser extension while you watch: finds the anime by its link and saves the episode.
    if (path === '/progress' && method === 'POST') {
      const body = await readJson(req)
      const pageUrl = String(body.url ?? '')
      const key = animeKey(pageUrl)
      if (!key || !/^https?:\/\//i.test(pageUrl)) throw new HttpError(400, 'Invalid link')
      const { data, error } = await requireDb().from(TABLE).select(COLUMNS)
      if (error) throw dbError(error)
      const rows = (data ?? []) as unknown as AnimeRow[]
      const ep = episodeFromUrl(pageUrl) ?? episodeFromTitle(String(body.title ?? ''))
      const match = rows.find((r) => animeKey(r.url) === key) ?? null

      if (!match) {
        // Another season of a show you already track? Move that card to this season.
        // Only a card you're following moves; a scheduled season (Plan to watch) keeps its own season.
        const sibling = rows.find((r) => r.status !== 'plan' && r.seasons?.some((s) => animeKey(s.url) === key)) ?? null
        if (!sibling) return send(res, 200, { matched: null, episode: ep })
        if (body.dryRun) return send(res, 200, { matched: null, episode: ep, sibling })
        const m = await fetchMetadata(pageUrl, sibling.seasons)
        // Looking at an announced season's page isn't watching it: the card stays on the season you're on.
        if (m.latest_episode === 0) return send(res, 200, { matched: null, episode: null, notOut: true })
        const upd = await requireDb()
          .from(TABLE)
          .update(seasonSwitchChange(sibling, m, pageUrl, ep ?? m.episode))
          .eq('id', sibling.id)
          .select(COLUMNS)
          .single()
        if (upd.error) throw dbError(upd.error)
        return send(res, 200, { matched: upd.data, episode: ep, changed: true, switchedSeason: true })
      }
      if (body.dryRun || ep == null) return send(res, 200, { matched: match, episode: ep, changed: false })

      // A Waiting card: opening its page only counts once there's something to play.
      if (match.latest_episode === 0) {
        const [now] = (await recheck([match], new Date())) as unknown as AnimeRow[]
        if (!now?.latest_episode) return send(res, 200, { matched: now ?? match, episode: null, changed: false, notOut: true })
      }

      const newUrl = episodeFromUrl(pageUrl) != null ? pageUrl : urlForEpisode(pageUrl, ep)
      // Final episode of the season: mark it done, unless more episodes are still airing.
      // A movie (one episode) is often watched over several sittings, so opening it never completes it;
      // the extension's "Mark as finished" button sends `finish: true` instead.
      const movie = match.total_episodes === 1
      const finale = !!match.total_episodes && ep >= match.total_episodes && match.airing_status !== 'airing' && (!movie || body.finish === true)
      const { next, upcoming } = whatsNext(match.seasons, animeKey, match.url)
      const after = { nextSeason: finale ? next : null, upcomingSeason: finale ? upcoming : null }
      // Finishing a season marks the card Completed; opening the next season later switches it back to Watching.
      const doneStatus = finale && match.status !== 'completed' ? 'completed' : null
      if (match.episode === ep && match.url === newUrl && !doneStatus) {
        return send(res, 200, { matched: match, episode: ep, changed: false, finale, movie, ...after })
      }
      const change: Record<string, unknown> = { episode: ep, url: newUrl, updated_at: new Date().toISOString() }
      if (match.status === 'plan' && ep > 0) change.status = 'watching'
      if (doneStatus) change.status = doneStatus
      const upd = await requireDb().from(TABLE).update(change).eq('id', match.id).select(COLUMNS).single()
      if (upd.error) throw dbError(upd.error)
      return send(res, 200, { matched: upd.data, episode: ep, changed: true, finale, movie, ...after })
    }

    // "Completed all seasons": move the card to the latest season that's out, at its last episode, and mark it completed.
    const ca = path.match(/^\/anime\/([0-9a-f-]{36})\/complete-all$/i)
    if (ca && method === 'POST') {
      const cur = await requireDb().from(TABLE).select(COLUMNS).eq('id', ca[1]).single()
      if (cur.error) throw dbError(cur.error)
      const row = cur.data as unknown as AnimeRow
      // The saved list can be a week old, so make sure the season really has episodes; else take the one before.
      const mains = releasedMains(row.seasons ?? [])
      let last = mains.pop()
      let m: Metadata | null = null
      while (last && animeKey(last.url) !== animeKey(row.url)) {
        m = await fetchMetadata(last.url, row.seasons)
        if (m.latest_episode !== 0) break
        last = mains.pop()
      }
      let change: Record<string, unknown>
      if (last && m && animeKey(last.url) !== animeKey(row.url)) {
        change = { ...seasonSwitchChange(row, m, last.url, null), url: last.url }
        change.episode = m.total_episodes ?? m.latest_episode ?? null
        change.total_episodes = m.total_episodes ?? m.latest_episode ?? null
      } else {
        change = {
          episode: row.total_episodes ?? row.latest_episode ?? row.episode,
          updated_at: new Date().toISOString(),
        }
      }
      change.status = 'completed'
      if (typeof change.episode === 'number' && typeof change.url === 'string') change.url = urlForEpisode(change.url, change.episode)
      const upd = await requireDb().from(TABLE).update(change).eq('id', row.id).select(COLUMNS).single()
      if (upd.error) throw dbError(upd.error)
      // Finished everything that's out: anything on the show's list that isn't released yet becomes a Waiting card.
      const upcoming = await findUpcoming(upd.data as unknown as AnimeRow, true).catch(() => [])
      return send(res, 200, { ...(upd.data as unknown as AnimeRow), upcoming })
    }

    // "Check for unreleased" on a card: which seasons / movies of this show are listed but not out yet.
    const up = path.match(/^\/anime\/([0-9a-f-]{36})\/upcoming$/i)
    if (up && method === 'POST') {
      const body = await readJson(req)
      const cur = await requireDb().from(TABLE).select(COLUMNS).eq('id', up[1]).single()
      if (cur.error) throw dbError(cur.error)
      const upcoming = await findUpcoming(cur.data as unknown as AnimeRow, body.add !== false, true)
      return send(res, 200, { upcoming })
    }

    // "Next season" / season picker on a card: move the card to another season of the same show.
    const sw = path.match(/^\/anime\/([0-9a-f-]{36})\/switch-season$/i)
    if (sw && method === 'POST') {
      const body = await readJson(req)
      const target = String(body.url ?? '')
      if (!/^https?:\/\//i.test(target)) throw new HttpError(400, 'Invalid link')
      const cur = await requireDb().from(TABLE).select(COLUMNS).eq('id', sw[1]).single()
      if (cur.error) throw dbError(cur.error)
      const row = cur.data as unknown as AnimeRow
      const m = await fetchMetadata(target, row.seasons)
      if (m.latest_episode === 0) throw new HttpError(409, `${m.title ?? 'That season'} isn't out yet, so your card stays where it is`)
      const upd = await requireDb()
        .from(TABLE)
        .update(seasonSwitchChange(row, m, target, episodeFromUrl(target)))
        .eq('id', row.id)
        .select(COLUMNS)
        .single()
      if (upd.error) throw dbError(upd.error)
      return send(res, 200, upd.data)
    }

    // Called from the extension popup: adds the page you're on, with everything auto-detected.
    // "Rearrange" on the Watching list: saves the order you put the cards in (position 0, 1, 2…).
    if (path === '/anime/reorder' && method === 'POST') {
      const body = await readJson(req)
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : []
      if (!ids.length || ids.length > 500 || ids.some((id: string) => !/^[0-9a-f-]{36}$/i.test(id))) {
        throw new HttpError(400, 'Invalid order')
      }
      const results = await mapLimit(ids, 6, async (id: string) => {
        const { error } = await requireDb().from(TABLE).update({ position: ids.indexOf(id) }).eq('id', id)
        return error
      })
      const failed = results.find(Boolean)
      if (failed) throw dbError(failed)
      return send(res, 200, { ok: true })
    }

    // Season picker on a card → "Plan to watch later": that season as its own card, status Plan to watch.
    if (path === '/anime/schedule' && method === 'POST') {
      const body = await readJson(req)
      const { row, created } = await quickAdd(String(body.url ?? ''), '', 'plan', true)
      return send(res, created ? 201 : 200, { ...row, already: !created })
    }

    if (path === '/quick-add' && method === 'POST') {
      const body = await readJson(req)
      const { row, created } = await quickAdd(String(body.url ?? ''), String(body.title ?? ''))
      return send(res, created ? 201 : 200, row)
    }

    // ---- Discover (MyAnimeList) ----
    if (path.startsWith('/discover/')) {
      if (!mal) throw new HttpError(503, 'MAL_NOT_CONFIGURED')
      const mine = await requireDb().from(TABLE).select('id,url,title,anilist_id,is_favorite,status,archived')
      if (mine.error) throw dbError(mine.error)
      const rows = (mine.data ?? []) as { id: string; url: string; title: string; anilist_id: number | null; is_favorite: boolean; status: string; archived: boolean }[]
      const malIds = await malIdsFor(rows)
      const myMal = new Set(malIds.values())

      if (path === '/discover/season' && method === 'GET') {
        const cur = seasonOf()
        const year = Number(u.searchParams.get('year')) || cur.year
        const season = ['winter', 'spring', 'summer', 'fall'].includes(u.searchParams.get('season') ?? '') ? u.searchParams.get('season')! : cur.season
        const items = await mal.season(year, season)
        return send(res, 200, { year, season, current: cur, items: items.map((a) => ({ ...a, in_list: myMal.has(a.id) })) })
      }

      if (path === '/discover/for-you' && method === 'GET') {
        const weight = (r: (typeof rows)[number]) =>
          r.status === 'dropped' ? 0 : (r.is_favorite ? 2 : 1) * (r.status === 'completed' ? 1.5 : r.status === 'watching' ? 1.2 : 0.8)
        const sources = rows
          .filter((r) => malIds.has(r.id) && weight(r) > 0)
          .map((r) => ({ malId: malIds.get(r.id)!, title: r.title, weight: weight(r) }))
        const items = await mal.forYou(sources, myMal)
        return send(res, 200, { based_on: sources.length, total: rows.length, items })
      }

      if (path === '/discover/add' && method === 'POST') {
        const body = await readJson(req)
        const malId = Number(body.mal_id)
        if (!Number.isInteger(malId) || malId <= 0) throw new HttpError(400, 'Invalid MyAnimeList id')
        if (myMal.has(malId)) throw new HttpError(409, 'Already in your watchlist')
        const titles = [String(body.title_en ?? ''), String(body.title ?? '')]
        const watchUrl = await findWatchPage(malId, titles)
        if (!watchUrl) {
          const q = encodeURIComponent(titles.find(Boolean) ?? '')
          return send(res, 404, {
            error: 'NOT_FOUND',
            search: { reanime: `https://reanime.cz/search?q=${q}`, anikoto: `https://anikototv.bz/filter?keyword=${q}` },
          })
        }
        const { row, created } = await quickAdd(watchUrl, '', 'plan')
        return send(res, created ? 201 : 200, row)
      }
      throw new HttpError(404, 'Not found')
    }

    // ---- Other saved links (anything that isn't an anime) ----
    if (path === '/link-preview' && method === 'GET') {
      const link = u.searchParams.get('url') ?? ''
      if (!/^https?:\/\/\S+/i.test(link)) throw new HttpError(400, 'Invalid link')
      return send(res, 200, await fetchPreview(link).catch(() => ({ title: null, summary: null, image_url: null, site_name: null })))
    }
    if (path === '/links' && method === 'GET') {
      const { data, error } = await requireDb().from(LINKS).select('*').order('created_at', { ascending: false })
      if (error) throw linksError(error)
      return send(res, 200, data)
    }
    if (path === '/links' && method === 'POST') {
      const row = cleanLink(await readJson(req))
      if (!row.url) throw new HttpError(400, 'Link is required')
      // Fill anything left blank from the page itself.
      if (!row.title || !row.summary || !row.image_url) {
        const p = await fetchPreview(String(row.url)).catch(() => null)
        if (p) {
          row.title ||= p.title
          row.summary ||= p.summary
          row.image_url ||= p.image_url
          row.site_name ||= p.site_name
        }
      }
      row.title ||= String(row.url)
      const { data, error } = await requireDb().from(LINKS).insert(row).select().single()
      if (error) throw linksError(error)
      return send(res, 201, data)
    }
    const lm = path.match(/^\/links\/([0-9a-f-]{36})$/i)
    if (lm && method === 'PATCH') {
      const row: Record<string, unknown> = { ...cleanLink(await readJson(req)), updated_at: new Date().toISOString() }
      if ('url' in row && !row.url) throw new HttpError(400, 'Link is required')
      // The title was cleared: show the link itself, like a new link without a title.
      if ('title' in row && !row.title) {
        if (row.url) row.title = row.url
        else delete row.title
      }
      const { data, error } = await requireDb().from(LINKS).update(row).eq('id', lm[1]).select().single()
      if (error) throw linksError(error)
      return send(res, 200, data)
    }
    if (lm && method === 'DELETE') {
      const { error } = await requireDb().from(LINKS).delete().eq('id', lm[1])
      if (error) throw linksError(error)
      return send(res, 200, { ok: true })
    }

    if (path === '/metadata' && method === 'GET') {
      return send(res, 200, await fetchMetadata(u.searchParams.get('url') ?? ''))
    }

    if (path === '/anime' && method === 'GET') {
      const { data, error } = await requireDb()
        .from(TABLE)
        .select(COLUMNS)
        .order('created_at', { ascending: false })
      if (error) throw dbError(error)
      return send(res, 200, data)
    }

    // Re-checks airing weeklies whose next-episode date is unknown or has passed (at most every 6 hours each).
    if (path === '/refresh-airing' && method === 'POST') {
      const now = new Date()
      const cutoff = new Date(now.getTime() - 6 * 3600_000).toISOString()
      // Once an episode's air time has passed, look again every 30 minutes until the site has it.
      const soon = new Date(now.getTime() - 30 * 60_000).toISOString()
      const { data, error } = await requireDb()
        .from(TABLE)
        .select(CHECK_FIELDS)
        .eq('kind', 'weekly')
        .eq('archived', false)
        .or(`airing_checked_at.is.null,airing_checked_at.lt.${soon}`)
        .limit(40)
      if (error) throw dbError(error)
      // Also (re)check season lists: missing ones, ones saved by an older version of the season reader,
      // and anything not checked for a week (new seasons get announced).
      const seasonsCutoff = new Date(Math.max(now.getTime() - 7 * 24 * 3600_000, Date.parse(SEASON_READER_UPDATED))).toISOString()
      // Archived shows too: that's how their card learns that the next season has come out.
      const staleSeasons = await requireDb()
        .from(TABLE)
        .select(CHECK_FIELDS)
        .or(`seasons.is.null,airing_checked_at.is.null,airing_checked_at.lt.${seasonsCutoff}`)
        .neq('status', 'dropped')
        .limit(6)
      const dueAiring = (data ?? []).filter((r) => {
        if (!r.airing_checked_at || r.latest_episode == null) return true
        if (r.next_episode_at && new Date(r.next_episode_at) < now) return true // aired: 30-minute re-checks
        return r.airing_checked_at < cutoff // no date known: every 6 hours
      })
      const waiting = await waitingForRelease(now, 2 * 3600_000)
      const due = [...new Map([...dueAiring, ...(staleSeasons.data ?? []), ...waiting].map((r) => [r.id, r])).values()].slice(0, 40)
      const updated = (await recheck(due, now)) as unknown as AnimeRow[]
      // Shows whose season list was due and that you've finished: add the next season or movie to Waiting when
      // it's announced. Never for a show you're still in the middle of, that only fills the list with extras.
      const scanIds = new Set((staleSeasons.data ?? []).map((r) => r.id))
      const toScan = updated
        .filter((r) => scanIds.has(r.id) && r.status === 'completed' && !r.archived && !whatsNext(r.seasons, animeKey, r.url).next)
      const addedIds = (await mapLimit(toScan, 2, (r) => findUpcoming(r, true).catch(() => []))).flat().map((u) => u.card_id).filter(Boolean)
      let added: unknown[] = []
      if (addedIds.length) {
        const res2 = await requireDb().from(TABLE).select(COLUMNS).in('id', addedIds as string[])
        added = res2.data ?? []
      }
      return send(res, 200, [...updated, ...added])
    }

    // The extension asks hourly: re-check anime waiting for their release, and hand back each newly
    // released one once (it shows a desktop notification for it).
    if (path === '/releases/check' && method === 'POST') {
      const now = new Date()
      await recheck(await waitingForRelease(now, 30 * 60_000), now)
      const { data, error } = await requireDb()
        .from(TABLE)
        .select(COLUMNS)
        .eq('notify_release', true)
        .not('released_at', 'is', null)
        .is('notified_at', null)
      if (error) throw dbError(error)
      const fresh = (data ?? []) as unknown as AnimeRow[]
      if (fresh.length) {
        await requireDb().from(TABLE).update({ notified_at: now.toISOString() }).in('id', fresh.map((x) => x.id))
      }
      return send(res, 200, { released: fresh.map((x) => ({ id: x.id, title: x.title, url: x.url, thumbnail_url: x.thumbnail_url })) })
    }

    if (path === '/anime' && method === 'POST') {
      const row = clean(await readJson(req))
      if (!row.title || !row.url) throw new HttpError(400, 'Title and link are required')
      if (row.archived) row.archived_at = new Date().toISOString()
      if (!('notify_release' in row) && row.latest_episode === 0) row.notify_release = true
      const { data, error } = await requireDb().from(TABLE).insert(row).select(COLUMNS).single()
      if (error) throw dbError(error)
      return send(res, 201, data)
    }

    const m = path.match(/^\/anime\/([0-9a-f-]{36})$/i)
    if (m && method === 'PATCH') {
      const row: Record<string, unknown> = { ...clean(await readJson(req)), updated_at: new Date().toISOString() }
      if ('archived' in row) row.archived_at = row.archived ? new Date().toISOString() : null
      // A new manually-entered date should be trusted until it passes, so reset the auto-check timer.
      if ('next_episode_at' in row) row.airing_checked_at = new Date().toISOString()
      const { data, error } = await requireDb().from(TABLE).update(row).eq('id', m[1]).select(COLUMNS).single()
      if (error) throw dbError(error)
      return send(res, 200, data)
    }
    if (m && method === 'DELETE') {
      const { error } = await requireDb().from(TABLE).delete().eq('id', m[1])
      if (error) throw dbError(error)
      return send(res, 200, { ok: true })
    }

    throw new HttpError(404, 'Not found')
  }

  /**
   * The show's other seasons / movies that the site lists but nothing can be played yet (a movie in cinemas,
   * an announced season). With `add`, each becomes its own Waiting card (Plan to watch, release alert on).
   * OVAs, specials and shorts are only included when you asked for the scan yourself (`manual`).
   */
  async function findUpcoming(row: AnimeRow, add: boolean, manual = false) {
    let seasons = row.seasons
    if (!seasons || manual) {
      const m = await fetchMetadata(row.url).catch(() => null)
      const old = new Set((row.seasons ?? []).filter((e) => e.auto_added).map((e) => animeKey(e.url)))
      seasons = m?.seasons?.length
        ? m.seasons.map((e) => (old.has(animeKey(e.url)) ? { ...e, auto_added: true } : e))
        : (row.seasons ?? [])
    }
    const mine = await requireDb().from(TABLE).select('url,seasons')
    if (mine.error) throw dbError(mine.error)
    const tracked = new Set((mine.data ?? []).map((x) => animeKey(String(x.url))))
    const candidates = seasons
      .filter((e) => e.released !== true && (manual || (!e.auto_added && isSeasonOrMovie(e))) && !tracked.has(animeKey(e.url)))
      .slice(0, 20)
    const checked = await mapLimit(candidates, 4, async (e) => ({ e, info: await releaseInfo(e.url) }))
    const notOut = checked.filter((c) => c.info.latest === 0 && c.info.awaited).map((c) => c.e)
    const out: { label: string; title: string | null; url: string; card_id: string | null }[] = []
    for (const e of notOut) {
      let card_id: string | null = null
      if (add) {
        const { row: card } = await quickAdd(e.url, e.title ?? '', 'plan', true).catch(() => ({ row: null as AnimeRow | null }))
        card_id = card?.id ?? null
      }
      out.push({ label: e.label, title: e.title ?? null, url: canonicalUrl(e.url), card_id })
    }
    if (add && out.some((o) => o.card_id)) {
      const addedKeys = new Set(out.filter((o) => o.card_id).map((o) => animeKey(o.url)))
      const marked = seasons.map((e) => (addedKeys.has(animeKey(e.url)) ? { ...e, auto_added: true } : e))
      await requireDb().from(TABLE).update({ seasons: marked }).eq('id', row.id)
    }
    return out
  }

  /** Cards with "notify me when it's out" on that haven't been released yet, not checked within `everyMs`. */
  async function waitingForRelease(now: Date, everyMs: number): Promise<CheckRow[]> {
    const since = new Date(now.getTime() - everyMs).toISOString()
    const { data, error } = await requireDb()
      .from(TABLE)
      .select(CHECK_FIELDS)
      .eq('notify_release', true)
      .is('released_at', null)
      .or(`airing_checked_at.is.null,airing_checked_at.lt.${since}`)
      .limit(20)
    if (error) throw dbError(error)
    return (data ?? []) as unknown as CheckRow[]
  }

  /** Re-reads each anime's page and saves what changed; marks the release the moment something is watchable. */
  async function recheck(rows: CheckRow[], now: Date) {
    const updated = await mapLimit(rows, 5, async (r) => {
      const m = await fetchMetadata(r.url, r.seasons).catch(() => null)
      const change: Record<string, unknown> = { airing_checked_at: now.toISOString() }
      // An empty list is saved as [] so single-season shows aren't re-checked every time.
      if (m) {
        const added = new Set((r.seasons ?? []).filter((e) => e.auto_added).map((e) => animeKey(e.url)))
        change.seasons = m.seasons.map((e) => (added.has(animeKey(e.url)) ? { ...e, auto_added: true } : e))
      }
      if (m?.airing_status) change.airing_status = m.airing_status
      if (m?.next_episode_at) change.next_episode_at = m.next_episode_at
      if (m?.total_episodes) change.total_episodes = m.total_episodes
      if (m?.anilist_id) change.anilist_id = m.anilist_id
      if (m && m.latest_episode != null) change.latest_episode = m.latest_episode
      if (m?.latest_episode === 0) {
        // Nothing is out, so "Watching, episode 1" can only come from opening its page. Put it back to not
        // started, or episode 1 would count as watched on release day.
        if (r.status === 'watching' && (r.episode ?? 0) <= 1) Object.assign(change, { status: 'plan', episode: null })
        // It was taken for watchable before (placeholder episodes): turn its release alert on after all.
        if (r.latest_episode) change.notify_release = true
      }
      if (r.notify_release && !r.released_at && m?.latest_episode && m.latest_episode > 0) change.released_at = now.toISOString()
      const res = await requireDb().from(TABLE).update(change).eq('id', r.id).select(COLUMNS).single()
      return res.data
    })
    return updated.filter(Boolean)
  }

  /**
   * Adds the anime at a watch link with everything auto-detected; returns the existing card if that exact
   * page is already tracked. With `asSeparateSeason`, another season of a show you already follow gets its
   * own card (scheduling Season 3 while you're on Season 2) instead of being treated as the same card.
   */
  function quickAdd(...args: Parameters<typeof quickAddNow>) {
    // One at a time: two tabs scanning at once would both see "not in the list yet" and add it twice.
    const run = adding.then(() => quickAddNow(...args))
    adding = run.catch(() => {})
    return run
  }

  async function quickAddNow(rawUrl: string, pageTitle: string, forceStatus?: 'plan', asSeparateSeason = false) {
    const pageUrl = canonicalUrl(rawUrl)
    const key = animeKey(pageUrl)
    if (!key || !/^https?:\/\//i.test(pageUrl)) throw new HttpError(400, 'Invalid link')
    const existing = await requireDb().from(TABLE).select(COLUMNS)
    if (existing.error) throw dbError(existing.error)
    const known = existing.data as unknown as AnimeRow[]
    const dup = known.find((r) => animeKey(r.url) === key || (!asSeparateSeason && r.seasons?.some((s) => animeKey(s.url) === key)))
    if (dup) return { row: dup, created: false }

    const m = await fetchMetadata(pageUrl)
    if (!m.title && !cleanTitle(pageTitle)) throw new HttpError(422, "Couldn't read that page — check the link")
    // Page titles say "Episode 1" even for shows that aren't out yet.
    const ep = m.latest_episode === 0 ? null : (m.episode ?? episodeFromTitle(pageTitle))
    const row = {
      title: m.title ?? (cleanTitle(pageTitle) || 'Untitled'),
      url: ep != null && episodeFromUrl(pageUrl) == null ? urlForEpisode(pageUrl, ep) : pageUrl,
      thumbnail_url: m.thumbnail,
      season: m.season ?? 1,
      episode: forceStatus ? null : ep,
      total_episodes: m.total_episodes,
      kind: m.kind ?? 'series',
      next_episode_at: m.next_episode_at,
      airing_status: m.airing_status,
      anilist_id: m.anilist_id,
      seasons: m.seasons.length ? m.seasons : null,
      latest_episode: m.latest_episode,
      notify_release: m.latest_episode === 0,
      status: forceStatus ?? (ep && ep > 0 ? 'watching' : 'plan'),
    }
    const ins = await requireDb().from(TABLE).insert(row).select(COLUMNS).single()
    if (ins.error) throw dbError(ins.error)
    const mine = ins.data as unknown as AnimeRow
    // Online, another server instance may have added the same page in the meantime: keep the first, drop ours.
    const all = await requireDb().from(TABLE).select(COLUMNS)
    const same = ((all.data ?? []) as unknown as (AnimeRow & { created_at: string })[])
      .filter((r) => animeKey(r.url) === key)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id))
    if (same.length > 1 && same[0].id !== mine.id) {
      await requireDb().from(TABLE).delete().eq('id', mine.id)
      return { row: same[0], created: false }
    }
    return { row: mine, created: true }
  }

  // The links table is separate, so a missing one means only that SQL step is pending.
  const linksError = (error: { code?: string; message: string }) => {
    if (error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST204' || error.code === '42703') {
      return new HttpError(503, 'LINKS_TABLE_MISSING')
    }
    return new HttpError(500, error.message)
  }

  return async (req: IncomingMessage, res: ServerResponse, next: Next) => {
    if (!req.url?.startsWith('/api/')) return next()
    try {
      await handle(req, res)
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500
      send(res, status, { error: e instanceof Error ? e.message : 'Server error' })
    }
  }
}

// Bump when the season reader changes, so every saved season list is re-read once.
const SEASON_READER_UPDATED = '2026-12-24T06:19:02Z'

/** Runs `fn` over `items` with at most `limit` running at once (keeps the anime sites happy). */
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

const CHECK_FIELDS = 'id,url,next_episode_at,airing_checked_at,latest_episode,notify_release,released_at,seasons,status,title,episode'
interface CheckRow {
  id: string
  url: string
  next_episode_at: string | null
  airing_checked_at: string | null
  latest_episode: number | null
  notify_release: boolean
  released_at: string | null
  seasons: SeasonEntry[] | null
  status: string
  title: string
  episode: number | null
}

interface AnimeRow {
  id: string
  url: string
  title: string
  season: number | null
  episode: number | null
  total_episodes: number | null
  status: string
  kind: string
  airing_status: string | null
  seasons: SeasonEntry[] | null
  latest_episode: number | null
  thumbnail_url?: string | null
  archived: boolean
  next_episode_at: string | null
  airing_checked_at: string | null
  notify_release: boolean
  released_at: string | null
}

function cleanSeasons(v: unknown): SeasonEntry[] | null {
  if (v == null) return null
  if (!Array.isArray(v)) throw new HttpError(400, 'Invalid season list')
  const str = (x: unknown, max = 500) => (typeof x === 'string' ? x.slice(0, max) : null)
  return v.slice(0, 40).flatMap((e) => {
    const url = str(e?.url)
    if (!url || !/^https?:\/\//i.test(url)) return []
    return [{
      url,
      label: str(e.label, 120) ?? '',
      title: str(e.title, 300),
      image: str(e.image),
      format: str(e.format, 20),
      year: typeof e.year === 'number' ? e.year : null,
      current: !!e.current,
      relation: str(e.relation, 20),
      released: typeof e.released === 'boolean' ? e.released : null,
      ...(e.auto_added ? { auto_added: true } : {}),
    }]
  })
}

function cleanLink(body: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const k of ['url', 'title', 'summary', 'image_url', 'site_name', 'notes', 'category', 'is_favorite'] as const) {
    if (!(k in body)) continue
    const v = body[k]
    if (k === 'is_favorite') {
      out[k] = !!v
      continue
    }
    const s = typeof v === 'string' ? v.trim().slice(0, k === 'summary' || k === 'notes' ? 2000 : 1000) : ''
    if ((k === 'url' || k === 'image_url') && s && !/^https?:\/\//i.test(s)) {
      throw new HttpError(400, `${k === 'url' ? 'Link' : 'Image link'} must start with http:// or https://`)
    }
    out[k] = s || null
  }
  return out
}

function clean(body: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const k of EDITABLE) {
    if (!(k in body)) continue
    const v = body[k]
    if (k === 'is_favorite' || k === 'archived' || k === 'notify_release') out[k] = !!v
    else if (k in INT_FIELDS) {
      const [min, label] = INT_FIELDS[k]
      if (v === null || v === undefined || v === '') out[k] = null
      else {
        const n = Number(v)
        if (!Number.isInteger(n) || n < min || n > 10_000_000) throw new HttpError(400, `${label} must be a whole number`)
        out[k] = n
      }
    } else if (k === 'seasons') {
      out[k] = cleanSeasons(v)
    } else if (k === 'kind') {
      if (v !== 'weekly' && v !== 'series') throw new HttpError(400, 'Invalid type')
      out[k] = v
    } else if (k === 'airing_status') {
      if (v !== null && !['airing', 'finished', 'upcoming'].includes(String(v))) throw new HttpError(400, 'Invalid airing status')
      out[k] = v
    } else if (k === 'next_episode_at') {
      if (!v) out[k] = null
      else {
        const d = new Date(String(v))
        if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Invalid next-episode date')
        out[k] = d.toISOString()
      }
    } else if (k === 'status') {
      if (!STATUSES.includes(String(v))) throw new HttpError(400, 'Invalid status')
      out[k] = v
    } else {
      const s = typeof v === 'string' ? v.trim() : ''
      if ((k === 'url' || k === 'thumbnail_url') && s && !/^https?:\/\//i.test(s)) {
        throw new HttpError(400, `${k === 'url' ? 'Link' : 'Thumbnail'} must start with http:// or https://`)
      }
      out[k] = k === 'url' ? canonicalUrl(s) : s || (k === 'title' ? s : null)
    }
  }
  return out
}

/**
 * Whether a page has anything to watch (`latest` 0 = listed, but nothing to play), and whether that's still to
 * come (`awaited`): a 2018 special the site never got isn't, a movie that ran in cinemas this year is.
 */
async function releaseInfo(url: string): Promise<{ latest: number | null; awaited: boolean }> {
  const show = isReanime(url) ? await reanimeShow(url) : null
  if (show) {
    const started = startedAt(show)
    const recent = started != null && started > Date.now() - 550 * 24 * 3600_000 // about a year and a half
    return { latest: newestPlayable(show.episodes), awaited: mapStatus(show.anime.status) !== 'finished' || recent }
  }
  const r = await fetch(canonicalUrl(url), {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  }).catch(() => null)
  if (!r?.ok) return { latest: null, awaited: false }
  return { latest: await latestEpisode(r.url, (await r.text()).slice(0, 1_500_000)).catch(() => null), awaited: true }
}

interface Metadata {
  title: string | null
  thumbnail: string | null
  season: number | null
  episode: number | null
  kind: Kind | null
  airing_status: AiringStatus | null
  next_episode_at: string | null
  total_episodes: number | null
  anilist_id: number | null
  seasons: SeasonEntry[]
  /** Newest episode you can watch; 0 = nothing out yet; null = couldn't tell. */
  latest_episode: number | null
}

const kindOf = (s: AiringStatus | null): Kind | null => (s === 'airing' || s === 'upcoming' ? 'weekly' : s ? 'series' : null)

/** Re:ANIME from the JSON its pages load; null when that can't be read (then the page itself is). */
async function reanimeMetadata(url: string, saved: SeasonEntry[]): Promise<Metadata | null> {
  const show = await reanimeShow(url)
  if (!show) return null
  const a = show.anime
  const title = a.title?.english || a.title?.romaji || null
  let airingStatus = mapStatus(a.status)
  const total = a.episodes_total || null
  // AniList fills the gaps (next episode time, episode count); a finished show with a known count has none.
  const [al, seasons] = await Promise.all([
    a.anilist_id && !(airingStatus === 'finished' && total) ? anilistLookup(a.anilist_id, []).catch(() => null) : null,
    reanimeSeasonList(show, url, saved).catch(() => [] as SeasonEntry[]),
  ])
  airingStatus ??= al?.status ?? null
  const latest = newestPlayable(show.episodes)
  const next = [Date.parse(a.next_airing_episode?.airing_at ?? ''), (al?.nextAt ?? 0) * 1000].find((t) => t > Date.now())
  return {
    title,
    thumbnail: a.cover_image?.extra_large || a.cover_image?.large || null,
    season: (title && seasonFromTitle(title)) || seasonPosition(seasons, animeKey, url),
    // A link without an episode opens episode 1; "?ep=latest" the newest one. Nothing out: no episode.
    episode: latest === 0 ? null : (episodeFromUrl(url) ?? (/[?&]ep=latest\b/i.test(url) ? latest : 1)),
    kind: kindOf(airingStatus),
    airing_status: airingStatus,
    next_episode_at: next ? new Date(next).toISOString() : null,
    total_episodes: al?.episodes ?? total,
    anilist_id: a.anilist_id || null,
    seasons,
    latest_episode: latest,
  }
}

/** Everything a card needs from its page. `saved` is the card's season list, so known seasons aren't re-checked. */
async function fetchMetadata(rawUrl: string, saved?: SeasonEntry[] | null): Promise<Metadata> {
  // Re:ANIME info pages carry no episode list; read the watch page instead.
  const raw = canonicalUrl(rawUrl)
  let target: URL
  try {
    target = new URL(raw)
  } catch {
    throw new HttpError(400, 'Invalid link')
  }
  if (!/^https?:$/.test(target.protocol)) throw new HttpError(400, 'Invalid link')

  const re = isReanime(raw) ? await reanimeMetadata(raw, saved ?? []) : null
  if (re) return re

  const r = await fetch(target, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  }).catch(() => null)
  if (!r || !r.ok) {
    return {
      title: null, thumbnail: null, season: null, episode: episodeFromUrl(raw),
      kind: null, airing_status: null, next_episode_at: null, total_episodes: null, anilist_id: null,
      seasons: [],
      latest_episode: null,
    }
  }

  const html = (await r.text()).slice(0, 600_000)
  const meta = (prop: string) => {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`,
      'i',
    )
    const tag = html.match(re)?.[0]
    return tag?.match(/content=(["'])(.*?)\1/i)?.[2] ?? null
  }

  let thumbnail = meta('og:image') ?? meta('twitter:image')
  // Generic site-wide share images aren't useful as anime posters.
  if (thumbnail && /share\.jpg|\/og\.png|logo/i.test(thumbnail)) thumbnail = null
  if (thumbnail) {
    const image = decodeEntities(thumbnail)
    thumbnail = URL.canParse(image, r.url) ? new URL(image, r.url).href : null
  }

  // Site-specific clean title elements first (Anikoto: <h1 itemprop="name">, Re:ANIME: <h2 data-anime-title title="…">).
  const exact =
    html.match(/<h1[^>]*itemprop=["']name["'][^>]*>([^<]+)/i)?.[1] ??
    html.match(/<[^>]+data-anime-title[^>]*\stitle=(["'])(.+?)\1/i)?.[2]
  const rawTitle = decodeEntities(meta('og:title') ?? html.match(/<title[^>]*>([^<]*)/i)?.[1] ?? '')
  const title = exact?.trim() ? decodeEntities(exact.trim()) : rawTitle ? cleanTitle(rawTitle) : null

  // Episode: from the link itself, else from the page title ("… Episode 7 …", used by ?ep=latest).
  const pageEp = rawTitle.match(/\bEpisode\s*(\d+)/i)?.[1]
  const episode = episodeFromUrl(raw) ?? episodeFromUrl(r.url) ?? (pageEp ? Number(pageEp) : null)

  // Season: from the clean title, then the full page title, then Anikoto's Japanese title (data-jp="… 2nd Season").
  const jp = decodeEntities(html.match(/itemprop=["']name["'][^>]*data-jp=(["'])(.+?)\1/i)?.[2] ??
    html.match(/data-jp=(["'])(.+?)\1[^>]*itemprop=["']name["']/i)?.[2] ?? '')
  const season = (title && seasonFromTitle(title)) || seasonFromTitle(rawTitle) || (jp && seasonFromTitle(jp)) || null

  // Airing info: what the page says first, then AniList fills the gaps (next episode time, episode count).
  const page = parseAiring(html)
  let { airingStatus, nextAt, anilistId } = page
  let total: number | null = null
  // Re:ANIME writes `anilist_id:0` when the show isn't on AniList — don't guess by name then.
  const notOnAniList = !anilistId && /\banilist_id:0\b/.test(html)
  const [alFound, seasons, latest] = await Promise.all([
    notOnAniList ? null : anilistLookup(anilistId, [jp, title ?? ''].filter(Boolean)).catch(() => null),
    fetchSeasons(r.url, html, saved ?? []).catch(() => [] as SeasonEntry[]),
    latestEpisode(r.url, html).catch(() => null),
  ])
  let al = alFound
  // A name match that disagrees with the page (airing vs finished) is a different show with the same name.
  if (al && !anilistId && airingStatus && al.status && (al.status === 'finished') !== (airingStatus === 'finished')) al = null
  if (al) {
    anilistId = al.id
    airingStatus ??= al.status
    nextAt ??= al.nextAt
    total ??= al.episodes
  }

  // Newest episode you can watch on the site. If the site's list couldn't be read, AniList's count of aired episodes.
  let newest = latest ?? (al?.nextEpisode ? al.nextEpisode - 1 || null : airingStatus === 'finished' ? total : null)
  // Anikoto numbers the odd extra strangely (Rock Is a Lady's Modesty lists 1-13 and 89).
  if (newest && total && airingStatus === 'finished') newest = Math.min(newest, total)

  return {
    title,
    thumbnail,
    // No number in the title (e.g. Dragon Maid "S")? Use its position in the site's season list.
    season: season ?? seasonPosition(seasons, animeKey, r.url),
    episode: newest === 0 ? null : episode,
    kind: kindOf(airingStatus),
    airing_status: airingStatus,
    next_episode_at: nextAt ? new Date(nextAt * 1000).toISOString() : null,
    total_episodes: total,
    anilist_id: anilistId,
    seasons,
    latest_episode: newest,
  }
}

type Kind = 'weekly' | 'series'

/** The fields to write when a card moves to another season of the same show. */
function seasonSwitchChange(row: { season: number | null; kind: string; seasons: SeasonEntry[] | null }, m: Metadata, pageUrl: string, ep: number | null) {
  const now = new Date().toISOString()
  return {
    url: ep != null && episodeFromUrl(pageUrl) == null ? urlForEpisode(pageUrl, ep) : pageUrl,
    ...(m.title ? { title: m.title } : {}),
    ...(m.thumbnail ? { thumbnail_url: m.thumbnail } : {}),
    season: m.season ?? (row.season ? row.season + 1 : null),
    episode: ep,
    total_episodes: m.total_episodes,
    kind: m.kind ?? row.kind,
    airing_status: m.airing_status,
    next_episode_at: m.next_episode_at,
    anilist_id: m.anilist_id,
    seasons: m.seasons.length ? m.seasons : row.seasons,
    latest_episode: m.latest_episode,
    notify_release: m.latest_episode === 0,
    released_at: null,
    notified_at: null,
    status: 'watching',
    archived: false,
    archived_at: null,
    airing_checked_at: now,
    updated_at: now,
  }
}

function parseAiring(html: string) {
  let airingStatus: AiringStatus | null = null
  let nextAt: number | null = null
  let anilistId: number | null = null

  // Anikoto: `Status: <span><a href="…/status/currently-airing">` and a countdown `data-target="<unix>"`.
  const ak = html.match(/Status:\s*<span>\s*<a[^>]+\/status\/([a-z-]+)/i)?.[1]
  if (ak) airingStatus = ak.includes('currently') ? 'airing' : ak.includes('not-yet') ? 'upcoming' : 'finished'
  const akNext = html.match(/predicted to arrive on[\s\S]{0,300}?data-target=["'](\d{9,11})["']/i)?.[1]
  if (akNext) nextAt = Number(akNext)

  // Re:ANIME: embedded page data like `status:"Releasing"`, `anilist_id:168085`, `next_airing_episode:{…}`.
  if (!airingStatus) {
    const ra = html.match(/format:"[A-Z_]+",status:"([A-Za-z_ ]+)"/)?.[1] ?? html.match(/\bstatus:"(Releasing|Finished|Not[_ ]yet[_ ]released|Cancelled|Hiatus)"/i)?.[1]
    if (ra) airingStatus = mapStatus(ra)
  }
  const raId = html.match(/\banilist_id:(\d+)/)?.[1]
  if (raId && raId !== '0') anilistId = Number(raId)
  const raNext = html.match(/next_airing_episode:\{[^}]*?(?:airing_?at|airingAt):(\d{9,11})/i)?.[1]
  if (!nextAt && raNext) nextAt = Number(raNext)
  if (!nextAt) nextAt = reanimeNextAiring(html)

  // Only trust a countdown that's in the future.
  if (nextAt && nextAt * 1000 < Date.now()) nextAt = null
  return { airingStatus, nextAt, anilistId }
}

interface AniListMedia {
  id: number
  status: string
  episodes: number | null
  nextAiringEpisode: { airingAt: number; episode: number } | null
  title: { romaji: string | null; english: string | null }
}

/** Looks the anime up on AniList's public API — by exact id when the page gave one, else by exact title match. */
async function anilistLookup(id: number | null, names: string[]) {
  if (!id && !names.length) return null
  const fields = 'id status episodes nextAiringEpisode { airingAt episode } title { romaji english }'
  const body = id
    ? { query: `query($id:Int){ Media(id:$id, type:ANIME){ ${fields} } }`, variables: { id } }
    : { query: `query($s:String){ Page(perPage:6){ media(search:$s, type:ANIME, sort:SEARCH_MATCH){ ${fields} } } }`, variables: { s: names[0] } }
  const r = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  })
  if (!r.ok) return null
  const json = (await r.json()) as { data?: { Media?: AniListMedia; Page?: { media: AniListMedia[] } } }
  let media = json.data?.Media ?? null
  if (!id) {
    // Searching by name can return look-alikes (e.g. a movie with the same name), so require an exact title match.
    const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
    const wanted = new Set(names.map(norm))
    media = json.data?.Page?.media.find((m) => wanted.has(norm(m.title.romaji)) || wanted.has(norm(m.title.english))) ?? null
  }
  if (!media) return null
  return {
    id: media.id,
    status: mapStatus(media.status),
    episodes: media.episodes,
    nextAt: media.nextAiringEpisode?.airingAt ?? null,
    nextEpisode: media.nextAiringEpisode?.episode ?? null,
  }
}

function cleanTitle(t: string) {
  return t
    .replace(/\s*[|\-–—]\s*(Anikoto|Re:ANIME|ReAnime)\b.*$/i, '')
    .replace(/^(Anime|Watch)\s+/i, '')
    .replace(/^Free!?\s+/i, '')
    .replace(/\s+Watch Online.*$/i, '')
    .replace(/\s+Online\s+(in\s+HD|Free).*$/i, '')
    .replace(/\s+(Episode|Ep\.?)\s*\d+.*$/i, '')
    .replace(/\s+Online Free.*$/i, '')
    .replace(/\s+[-–—]\s*$/, '')
    .trim()
}

function decodeEntities(s: string) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

/** Online (HTTPS, e.g. Vercel) the login cookie is marked Secure; locally (plain http) it can't be. */
function secure(req: IncomingMessage) {
  return req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
}

function parseCookies(header?: string) {
  const out: Record<string, string> = {}
  for (const part of header?.split(';') ?? []) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    const value = part.slice(i + 1).trim()
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(value)
    } catch {
      out[part.slice(0, i).trim()] = value // another local app's cookie, not URL-encoded
    }
  }
  return out
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  // On Vercel the body may already have been read (see server/vercel.ts).
  const pre = (req as IncomingMessage & { preParsedBody?: unknown }).preParsedBody
  if (pre !== undefined) {
    if (pre && typeof pre === 'object' && !Buffer.isBuffer(pre)) return pre as Record<string, unknown>
    const text = Buffer.isBuffer(pre) ? pre.toString('utf8') : String(pre ?? '')
    if (!text) return {}
    try {
      const v = JSON.parse(text)
      return v && typeof v === 'object' ? v : {}
    } catch {
      throw new HttpError(400, 'Invalid JSON')
    }
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 100_000) throw new HttpError(413, 'Body too large')
    chunks.push(c as Buffer)
  }
  if (!chunks.length) return {}
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return v && typeof v === 'object' ? v : {}
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}
