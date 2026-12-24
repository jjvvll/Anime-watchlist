import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, siteName, STATUS_LABELS, type Anime, type AnimeInput, type SavedLink, type Status } from './api.ts'
import { AnimeForm } from './AnimeForm.tsx'
import { SetupScreen } from './SetupScreen.tsx'
import { animeKey, progressLabel, urlForEpisode } from './episode.ts'
import { currentIndex, isReleased, releasedMains, whatsNext } from './seasons.ts'
import { describeDrop, nextDrop } from './airing.ts'
import { Links } from './Links.tsx'
import { Discover } from './Discover.tsx'

/** Updates cards that changed and adds new ones (e.g. a movie auto-added to Waiting). */
function mergeRows(xs: Anime[], rows: Anime[]) {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const known = new Set(xs.map((x) => x.id))
  return [...rows.filter((r) => !known.has(r.id)), ...xs.map((x) => byId.get(x.id) ?? x)]
}

/**
 * New episodes out on the site that you haven't watched yet (the card's episode counts as watched).
 * Only for weekly shows; finished / older series are watched at your own pace. A weekly that has finished
 * airing still counts while you're watching it: the site being done doesn't mean you've seen the finale.
 */
function unwatched(a: Anime) {
  if (a.kind !== 'weekly' || a.latest_episode == null || a.archived) return 0
  if (a.airing_status === 'finished' && a.status !== 'watching') return 0
  return Math.max(0, a.latest_episode - (a.episode ?? 0))
}

/** You've seen the whole season, including a last episode the site may not have uploaded yet. */
function watchedAll(a: Anime) {
  return a.status === 'completed' || (a.episode ?? 0) >= Math.max(a.total_episodes ?? 0, a.latest_episode ?? 0)
}

/** Where "Watch" goes: your next unwatched episode when one is out, else the episode you're on. */
function watchUrl(a: Anime) {
  return unwatched(a) > 0 ? urlForEpisode(a.url, (a.episode ?? 0) + 1) : a.url
}

type View = 'anime' | 'links' | 'discover'
type Phase = 'loading' | 'login' | 'setup' | 'update' | 'ready' | 'error'
type Filter = 'all' | 'favorites' | 'weekly' | 'watching' | 'scheduled' | 'waiting' | 'completed' | 'dropped'
const FILTERS: { id: Filter; label: string; title: string }[] = [
  { id: 'all', label: 'All', title: 'Everything, with scheduled seasons and the archive' },
  { id: 'favorites', label: 'Favorites', title: 'Anime you starred' },
  { id: 'weekly', label: 'Weekly', title: 'Shows still airing' },
  { id: 'watching', label: 'Watching', title: 'Finished / older series you are in the middle of' },
  { id: 'scheduled', label: 'Scheduled', title: 'Seasons you plan to watch' },
  { id: 'waiting', label: 'Waiting', title: 'Listed but not out yet (a movie in cinemas, an announced season)' },
  { id: 'completed', label: 'Completed', title: 'Finished, including archived weeklies' },
  { id: 'dropped', label: 'Dropped', title: 'Shows you stopped' },
]
/** Listed on the site but nothing watchable yet. */
function isWaiting(a: Anime) {
  return a.latest_episode === 0 && !a.archived && a.status !== 'dropped'
}

function inFilter(a: Anime, f: Filter) {
  switch (f) {
    case 'all': return true
    case 'favorites': return a.is_favorite
    case 'weekly': return a.kind === 'weekly' && !a.archived && a.status !== 'dropped' && !isWaiting(a)
    case 'watching': return a.kind !== 'weekly' && a.status === 'watching' && !a.archived
    case 'scheduled': return a.status === 'plan' && !a.archived && !isWaiting(a)
    case 'waiting': return isWaiting(a)
    case 'completed': return a.status === 'completed' || a.archived
    case 'dropped': return a.status === 'dropped'
  }
}

export default function App() {
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState('')
  const [items, setItems] = useState<Anime[]>([])
  const [passwordRequired, setPasswordRequired] = useState(false)

  const load = useCallback(async () => {
    try {
      const s = await api.session()
      setPasswordRequired(s.passwordRequired)
      if (!s.configured) {
        setError('SUPABASE_URL and SUPABASE_SECRET_KEY are missing from .env. Add them and restart `npm run dev`.')
        return setPhase('error')
      }
      if (!s.authed) return setPhase('login')
      setItems(await api.list())
      setPhase('ready')
    } catch (e) {
      if (e instanceof ApiError && e.message === 'TABLE_MISSING') return setPhase('setup')
      if (e instanceof ApiError && e.message === 'SCHEMA_OUTDATED') return setPhase('update')
      if (e instanceof ApiError && e.status === 401) return setPhase('login')
      setError(e instanceof Error ? e.message : String(e))
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (phase === 'loading') return <div className="center muted">Loading…</div>
  if (phase === 'login') return <Login onDone={load} />
  if (phase === 'setup' || phase === 'update') return <SetupScreen update={phase === 'update'} onRetry={load} />
  if (phase === 'error')
    return (
      <div className="center">
        <div className="panel narrow">
          <h1>Something's wrong</h1>
          <p className="error-text">{error}</p>
          <button className="btn primary" onClick={() => { setPhase('loading'); void load() }}>
            Try again
          </button>
        </div>
      </div>
    )

  return (
    <Watchlist
      items={items}
      setItems={setItems}
      canLogout={passwordRequired}
      onLogout={async () => {
        await api.logout()
        setPhase('login')
      }}
    />
  )
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="center">
      <form
        className="panel narrow"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setErr('')
          try {
            await api.login(pw)
            onDone()
          } catch (e) {
            setErr(e instanceof Error ? e.message : 'Login failed')
            setBusy(false)
          }
        }}
      >
        <h1 className="brand">
          <img className="brand-mark" src="/favicon.svg" alt="" /> Watchlist
        </h1>
        <label className="field">
          <span>Password</span>
          <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        {err && <p className="error-text">{err}</p>}
        <button className="btn primary wide" disabled={busy || !pw}>
          {busy ? 'Checking…' : 'Open watchlist'}
        </button>
      </form>
    </div>
  )
}

function Watchlist({
  items,
  setItems,
  canLogout,
  onLogout,
}: {
  items: Anime[]
  setItems: React.Dispatch<React.SetStateAction<Anime[]>>
  canLogout: boolean
  onLogout: () => void
}) {
  const [query, setQuery] = useState('')
  // Open on Weekly (what's airing now); the other filters are one click away.
  const [filter, setFilter] = useState<Filter>('weekly')
  const [editing, setEditing] = useState<Anime | 'new' | null>(null)
  const [toast, setToast] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [view, setView] = useState<View>(() => (location.hash === '#links' ? 'links' : location.hash === '#discover' ? 'discover' : 'anime'))
  const [editingLink, setEditingLink] = useState<SavedLink | 'new' | null>(null)
  const [showAllWeekly, setShowAllWeekly] = useState(() => localStorage.getItem('weekly-view-all') === '1')
  // Rearrange mode for the Watching list (only there, and not while searching).
  const [arrangeOn, setArrangeOn] = useState(false)
  const [dragId, setDragId] = useState<string | null>(null)
  useEffect(() => localStorage.setItem('weekly-view-all', showAllWeekly ? '1' : '0'), [showAllWeekly])
  const dialogRef = useRef<HTMLDialogElement>(null)

  const switchView = (v: View) => {
    setView(v)
    history.replaceState(null, '', v === 'anime' ? location.pathname : `#${v}`)
  }

  useEffect(() => {
    if (editing) dialogRef.current?.showModal()
    else dialogRef.current?.close()
  }, [editing])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3500)
    return () => clearTimeout(t)
  }, [toast])

  // Keep "Today / Tomorrow" labels current while the tab stays open.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  // Pick up episode changes the browser extension made while you were watching in another tab.
  useEffect(() => {
    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        setItems(await api.list())
        // Then look for newly released episodes (the server only re-checks shows that are due).
        const rows = await api.refreshAiring()
        if (rows.length) {
          setItems((xs) => mergeRows(xs, rows))
        }
      } catch {
        /* keep what's on screen */
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [setItems])

  // Quietly refresh next-episode dates for weeklies whose date is unknown or has passed.
  // It also scans a few shows at a time for unreleased seasons / movies, so repeat while there's work left.
  useEffect(() => {
    let stop = false
    ;(async () => {
      for (let round = 0; round < 8 && !stop; round++) {
        const rows = await api.refreshAiring().catch(() => [] as Anime[])
        if (!rows.length) break
        setItems((xs) => mergeRows(xs, rows))
      }
    })()
    return () => {
      stop = true
    }
  }, [setItems])

  const counts = useMemo(() => {
    const c = {} as Record<Filter, number>
    for (const f of FILTERS) c[f.id] = items.filter((a) => inFilter(a, f.id) && (f.id !== 'all' || !a.archived)).length
    return c
  }, [items])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((a) => inFilter(a, filter) && (!q || a.title.toLowerCase().includes(q)))
  }, [items, query, filter])

  const sections = useMemo(() => {
    const active = visible.filter((a) => !a.archived)
    const dropTime = (a: Anime) => nextDrop(a.next_episode_at, now)?.getTime() ?? Infinity
    const byDrop = (x: Anime, y: Anime) => dropTime(x) - dropTime(y)
    // When the newest episode came out: the saved air time if it has passed, else a week before the next one.
    const releasedAt = (a: Anime) => {
      if (!a.next_episode_at) return 0
      const t = new Date(a.next_episode_at).getTime()
      return t <= now ? t : t - 7 * 24 * 3600_000
    }
    // Weekly order: new episodes first (the most recent release on top), then whatever drops soonest.
    const weeklyOrder = (x: Anime, y: Anime) => {
      const nx = unwatched(x) > 0, ny = unwatched(y) > 0
      if (nx !== ny) return nx ? -1 : 1
      return nx ? releasedAt(y) - releasedAt(x) : byDrop(x, y)
    }
    // Your own order (Rearrange); cards never arranged sit on top, newest first.
    const byPosition = (x: Anime, y: Anime) => {
      if (x.position == null && y.position == null) return y.created_at.localeCompare(x.created_at)
      if (x.position == null) return -1
      if (y.position == null) return 1
      return x.position - y.position
    }
    // "All" and "Favorites" lift favorites into their own section; the other filters keep them in place.
    const liftFavs = filter === 'all' || filter === 'favorites'
    const isAll = filter === 'all'
    const ownScheduled = isAll || filter === 'scheduled'
    const ownWaiting = isAll || filter === 'waiting'
    const inOwn = (a: Anime) => (ownWaiting && isWaiting(a)) || (ownScheduled && a.status === 'plan')
    const favorites = (liftFavs ? active.filter((a) => a.is_favorite) : []).sort((x, y) => {
      if (x.kind !== y.kind) return x.kind === 'weekly' ? -1 : 1
      return x.kind === 'weekly' ? weeklyOrder(x, y) : byPosition(x, y)
    })
    const dropsToday = (a: Anime) => {
      const d = a.kind === 'weekly' && a.airing_status !== 'finished' ? nextDrop(a.next_episode_at, now) : null
      return d ? describeDrop(d, new Date(now)).today : false
    }
    // New episodes first (most behind first), then whatever drops soonest.
    const allWeekly = active
      .filter((a) => !(liftFavs && a.is_favorite) && a.kind === 'weekly' && !isWaiting(a) && !inOwn(a))
      .sort(weeklyOrder)
    const upNext = allWeekly.filter((a) => unwatched(a) > 0 || dropsToday(a))
    // Only "All" trims Weekly to what's new; the Weekly filter shows every airing show.
    const weekly = showAllWeekly || !isAll ? allWeekly : upNext
    const series = active
      .filter((a) => !(liftFavs && a.is_favorite) && a.kind !== 'weekly' && !inOwn(a))
      .sort(byPosition)
    // Seasons you scheduled (Plan to watch), shown on their own under All.
    const scheduled = ownScheduled ? active.filter((a) => !(liftFavs && a.is_favorite) && a.status === 'plan' && !(ownWaiting && isWaiting(a))) : []
    const waiting = ownWaiting ? active.filter((a) => !(liftFavs && a.is_favorite) && isWaiting(a)) : []
    const archived = visible
      .filter((a) => a.archived)
      .sort((x, y) => (y.archived_at ?? '').localeCompare(x.archived_at ?? ''))
    const today = active.filter(dropsToday).length
    const newCount = active.filter((a) => a.kind === 'weekly' && unwatched(a) > 0).length
    const nextUp = allWeekly.filter((a) => !upNext.includes(a)).sort(byDrop)[0] ?? null
    return { favorites, weekly, allWeekly, upNext, nextUp, series, scheduled, waiting, archived, today, newCount, isAll }
  }, [visible, now, showAllWeekly, filter])

  // Changes to one card are saved in the order you made them, and only the last answer is shown;
  // otherwise quick clicks on "+" would jump back when an earlier save finishes.
  const saves = useRef(new Map<string, { latest: number; confirmed: Anime; tail: Promise<unknown> }>())
  const patch = async (a: Anime, change: AnimeInput, message?: string) => {
    const s = saves.current.get(a.id) ?? { latest: 0, confirmed: a, tail: Promise.resolve() }
    saves.current.set(a.id, s)
    const n = ++s.latest
    setItems((xs) => xs.map((x) => (x.id === a.id ? ({ ...x, ...change } as Anime) : x)))
    const request = s.tail.then(() => api.update(a.id, change))
    s.tail = request.catch(() => {})
    try {
      s.confirmed = await request
      if (message) setToast(message)
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not save')
    }
    if (n !== s.latest) return
    saves.current.delete(a.id)
    setItems((xs) => xs.map((x) => (x.id === a.id ? s.confirmed : x)))
  }

  const remove = async (a: Anime) => {
    if (!confirm(`Remove "${a.title}" from your watchlist?`)) return
    const at = items.findIndex((x) => x.id === a.id)
    setItems((xs) => xs.filter((x) => x.id !== a.id))
    try {
      await api.remove(a.id)
    } catch (e) {
      setItems((xs) => [...xs.slice(0, at), a, ...xs.slice(at)])
      setToast(e instanceof Error ? e.message : 'Could not delete')
    }
  }

  const save = async (input: AnimeInput) => {
    if (editing === 'new') {
      const created = await api.create(input)
      setItems((xs) => [created, ...xs])
      setToast(`Added "${created.title}" to ${created.kind === 'weekly' ? 'Weekly' : 'Finished / older'}`)
    } else if (editing) {
      const saved = await api.update(editing.id, input)
      setItems((xs) => xs.map((x) => (x.id === saved.id ? saved : x)))
    }
    setEditing(null)
  }

  const switchSeason = async (a: Anime, url: string) => {
    setToast('Switching season…')
    try {
      const saved = await api.switchSeason(a.id, url)
      setItems((xs) => xs.map((x) => (x.id === saved.id ? saved : x)))
      setToast(`Now watching ${saved.title}`)
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not switch season')
    }
  }

  const completeAll = async (a: Anime) => {
    setToast('Marking every season as completed…')
    try {
      const { upcoming = [], ...saved } = await api.completeAll(a.id)
      setItems((xs) => xs.map((x) => (x.id === saved.id ? (saved as Anime) : x)))
      if (upcoming.length) {
        setItems(await api.list())
        setToast(`All seasons completed. Still to come: ${upcoming.map((u) => u.title ?? u.label).join(', ')} — added to Waiting`)
      } else {
        setToast(`"${saved.title}" — all seasons completed`)
      }
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not update')
    }
  }

  const scheduleSeason = async (s: { url: string; label: string }) => {
    setToast(`Scheduling ${s.label}…`)
    try {
      const row = await api.schedule(s.url)
      setItems((xs) => (xs.some((x) => x.id === row.id) ? xs : [row, ...xs]))
      setToast(row.already ? `"${row.title}" is already in your list` : `Scheduled "${row.title}" — find it under Scheduled`)
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not schedule')
    }
  }

  // Shows / seasons that have their own card, so another card of the same show doesn't offer to move there.
  const tracked = useMemo(() => new Set(items.map((x) => animeKey(x.url))), [items])

  // Anime you asked to be told about that have just become watchable (until you dismiss them).
  const released = items.filter((a) => a.notify_release && a.released_at)

  const canArrange = filter === 'watching' && !query.trim()
  const arranging = arrangeOn && canArrange

  /** Moves one card to a new place in the Watching list and saves the whole order. */
  const moveTo = async (id: string, to: number) => {
    const ids = sections.series.map((x) => x.id)
    const from = ids.indexOf(id)
    if (from < 0) return
    const target = Math.max(0, Math.min(ids.length - 1, to))
    if (target === from) return
    ids.splice(from, 1)
    ids.splice(target, 0, id)
    const before = new Map(items.map((x) => [x.id, x.position]))
    setItems((xs) => xs.map((x) => (ids.includes(x.id) ? { ...x, position: ids.indexOf(x.id) } : x)))
    try {
      await api.reorder(ids)
    } catch (e) {
      setItems((xs) => xs.map((x) => (ids.includes(x.id) ? { ...x, position: before.get(x.id) ?? null } : x)))
      setToast(e instanceof Error ? e.message : 'Could not save the order')
    }
  }

  const checkUpcoming = async (a: Anime) => {
    setToast(`Checking what's still to come for "${a.title}"…`)
    try {
      const { upcoming } = await api.upcoming(a.id)
      if (!upcoming.length) return setToast(`Nothing unreleased for "${a.title}" — you're up to date`)
      setItems(await api.list())
      setToast(`Still to come: ${upcoming.map((u) => u.title ?? u.label).join(', ')} — added to Waiting`)
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not check')
    }
  }

  const cardProps = {
    tracked,
    onCheckUpcoming: checkUpcoming,
    onSchedule: scheduleSeason,
    onSwitchSeason: switchSeason,
    onCompleteAll: completeAll,
    now,
    onPatch: patch,
    onEdit: (a: Anime) => setEditing(a),
    onDelete: remove,
  }
  const activeCount = sections.favorites.length + sections.allWeekly.length + sections.series.length + sections.scheduled.length + sections.waiting.length

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="brand">
          <img className="brand-mark" src="/favicon.svg" alt="" /> Watchlist
        </h1>
        <nav className="tabs" role="tablist" aria-label="Sections">
          <button role="tab" aria-selected={view === 'anime'} className={view === 'anime' ? 'on' : ''} onClick={() => switchView('anime')}>
            Anime
          </button>
          <button role="tab" aria-selected={view === 'discover'} className={view === 'discover' ? 'on' : ''} onClick={() => switchView('discover')}>
            Discover
          </button>
          <button role="tab" aria-selected={view === 'links'} className={view === 'links' ? 'on' : ''} onClick={() => switchView('links')}>
            Other links
          </button>
        </nav>
        <div className="topbar-actions">
          {view === 'discover' ? null : view === 'anime' ? (
            <button className="btn primary" onClick={() => setEditing('new')}>
              + Add anime
            </button>
          ) : (
            <button className="btn primary" onClick={() => setEditingLink('new')}>
              + Save link
            </button>
          )}
          {canLogout && (
            <button className="btn ghost" onClick={onLogout} title="Log out">
              Log out
            </button>
          )}
        </div>
      </header>

      <div className="toolbar">
        <input
          className="search"
          type="search"
          placeholder={view === 'links' ? 'Search links…' : view === 'discover' ? 'Search titles or genres…' : 'Search titles…'}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="chips" role="tablist" hidden={view !== 'anime'}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              className={`chip ${filter === f.id ? 'on' : ''}`}
              onClick={() => setFilter(f.id)}
              title={f.title}
            >
              {f.id === 'favorites' ? '★ ' : ''}{f.label} <span className="count">{counts[f.id]}</span>
            </button>
          ))}
        </div>
      </div>

      {view === 'anime' && released.length > 0 && (
        <section className="release-banner" aria-label="Newly released">
          {released.map((a) => (
            <div key={a.id} className="release-row">
              {a.thumbnail_url && <img src={a.thumbnail_url} alt="" referrerPolicy="no-referrer" />}
              <p>
                <b>Now available:</b> {a.title}
              </p>
              <a className="btn primary small" href={a.url} target="_blank" rel="noreferrer">
                Watch now
              </a>
              <button className="btn ghost small" onClick={() => patch(a, { notify_release: false })}>
                Dismiss
              </button>
            </div>
          ))}
        </section>
      )}

      {view === 'links' ? (
        <Links query={query} editing={editingLink} setEditing={setEditingLink} />
      ) : view === 'discover' ? (
        <Discover
          query={query}
          onAdded={(a) => {
            setItems((xs) => (xs.some((x) => x.id === a.id) ? xs : [a, ...xs]))
            setToast(`Added "${a.title}" to Plan to watch`)
          }}
        />
      ) : items.length === 0 ? (
        <div className="empty">
          <p className="empty-title">Your watchlist is empty</p>
          <p className="muted">
            Paste a link from Anikoto or Re:ANIME. The title, thumbnail, episode and whether it's still airing are filled in for you.
          </p>
          <button className="btn primary" onClick={() => setEditing('new')}>
            + Add your first anime
          </button>
        </div>
      ) : (
        <>
          {activeCount === 0 && sections.archived.length === 0 && (
            <div className="empty">
              <p className="muted">Nothing matches this filter.</p>
            </div>
          )}

          {sections.favorites.length > 0 && (
            <section className="section favorites">
              <h2 className="section-title fav-title">
                <span className="star">★</span> Favorites <span className="count">{sections.favorites.length}</span>
              </h2>
              <div className="grid">
                {sections.favorites.map((a) => (
                  <Card key={a.id} anime={a} showKind {...cardProps} />
                ))}
              </div>
            </section>
          )}

          {sections.allWeekly.length > 0 && (
            <section className="section weekly">
              <h2 className="section-title">
                Weekly <span className="count">{sections.allWeekly.length}</span>
                <span className="section-sub">
                  {showAllWeekly || !sections.isAll ? 'all airing shows · new episodes first' : 'new episodes you haven’t watched · and what drops today'}
                </span>
                {sections.newCount > 0 && <span className="new-pill">{sections.newCount} with new episodes</span>}
                {sections.today > 0 && <span className="today-pill">{sections.today} dropping today</span>}
                {sections.isAll && (
                  <button className="view-all" onClick={() => setShowAllWeekly((v) => !v)} aria-pressed={showAllWeekly}>
                    {showAllWeekly ? 'Show only new' : `View all (${sections.allWeekly.length})`}
                  </button>
                )}
              </h2>
              {sections.weekly.length > 0 ? (
                <div className="grid">
                  {sections.weekly.map((a) => (
                    <Card key={a.id} anime={a} {...cardProps} />
                  ))}
                </div>
              ) : (
                <div className="caught-up">
                  <span className="caught-up-icon" aria-hidden>🎉</span>
                  <div>
                    <b>You're all caught up.</b>
                    {sections.nextUp && (() => {
                      const d = nextDrop(sections.nextUp.next_episode_at, now)
                      return (
                        <p className="muted">
                          Next new episode: <b>{sections.nextUp.title}</b>
                          {d ? ` · ${describeDrop(d, new Date(now)).when}` : ''}
                        </p>
                      )
                    })()}
                  </div>
                  <button className="btn ghost" onClick={() => setShowAllWeekly(true)}>
                    View all ({sections.allWeekly.length})
                  </button>
                </div>
              )}
            </section>
          )}

          {sections.series.length > 0 && (
            <section className="section">
              <h2 className="section-title">
                {filter === 'watching' ? 'Watching' : 'Finished / older'} <span className="count">{sections.series.length}</span>
                <span className="section-sub">
                  {arranging ? 'drag a card, or use the arrows, to put them in your order' : filter === 'watching' ? 'in your order' : 'all episodes out · watch at your own pace'}
                </span>
                {filter === 'watching' && (
                  <button
                    className="view-all"
                    onClick={() => setArrangeOn((v) => !v)}
                    aria-pressed={arranging}
                    disabled={!canArrange}
                    title={canArrange ? 'Put the Watching list in your own order' : 'Clear the search to rearrange'}
                  >
                    {arranging ? '✓ Done' : '↕ Rearrange'}
                  </button>
                )}
              </h2>
              <div className={`grid ${arranging ? 'is-arranging' : ''}`}>
                {sections.series.map((a, i) => (
                  <Card
                    key={a.id}
                    anime={a}
                    {...cardProps}
                    arrange={
                      arranging
                        ? {
                            index: i,
                            count: sections.series.length,
                            dragging: dragId === a.id,
                            onMove: (to: number) => void moveTo(a.id, to),
                            onDragStart: () => setDragId(a.id),
                            onDragEnd: () => setDragId(null),
                            onDropHere: () => {
                              if (dragId && dragId !== a.id) void moveTo(dragId, i)
                              setDragId(null)
                            },
                          }
                        : undefined
                    }
                  />
                ))}
              </div>
            </section>
          )}

          {sections.scheduled.length > 0 && (
            <section className="section">
              <h2 className="section-title">
                Scheduled <span className="count">{sections.scheduled.length}</span>
                <span className="section-sub">seasons you plan to watch next</span>
              </h2>
              <div className="grid">
                {sections.scheduled.map((a) => (
                  <Card key={a.id} anime={a} showKind {...cardProps} />
                ))}
              </div>
            </section>
          )}

          {sections.waiting.length > 0 && (
            <section className="section">
              <h2 className="section-title">
                Waiting <span className="count">{sections.waiting.length}</span>
                <span className="section-sub">listed but not out yet · you’ll be told when it is</span>
              </h2>
              <div className="grid">
                {sections.waiting.map((a) => (
                  <Card key={a.id} anime={a} showKind {...cardProps} />
                ))}
              </div>
            </section>
          )}

          {sections.archived.length > 0 && (
            <details className="section archive" open={filter === 'completed' || undefined}>
              <summary className="section-title">
                Archive <span className="count">{sections.archived.length}</span>
                <span className="section-sub">weeklies you've finished</span>
              </summary>
              <div className="grid">
                {sections.archived.map((a) => (
                  <Card key={a.id} anime={a} showKind {...cardProps} />
                ))}
              </div>
            </details>
          )}
        </>
      )}

      <dialog ref={dialogRef} className="dialog" onClose={() => setEditing(null)}>
        {editing && (
          <AnimeForm
            key={editing === 'new' ? 'new' : editing.id}
            initial={editing === 'new' ? null : editing}
            defaultKind="series"
            onCancel={() => setEditing(null)}
            onSave={save}
          />
        )}
      </dialog>

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}

function Card({
  anime: a,
  now,
  tracked,
  showKind = false,
  onPatch,
  onEdit,
  onDelete,
  onSwitchSeason,
  onCompleteAll,
  onSchedule,
  onCheckUpcoming,
  arrange,
}: {
  anime: Anime
  now: number
  tracked: Set<string | null>
  showKind?: boolean
  onPatch: (a: Anime, c: AnimeInput, message?: string) => void
  onEdit: (a: Anime) => void
  onDelete: (a: Anime) => void
  onSwitchSeason: (a: Anime, url: string) => void
  onCompleteAll: (a: Anime) => void
  onSchedule: (s: { url: string; label: string }) => void
  onCheckUpcoming: (a: Anime) => void
  arrange?: {
    index: number
    count: number
    dragging: boolean
    onMove: (to: number) => void
    onDragStart: () => void
    onDragEnd: () => void
    onDropHere: () => void
  }
}) {
  const [dropTarget, setDropTarget] = useState(false)
  // Remember which URL failed, so editing the thumbnail link automatically retries.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const showImg = a.thumbnail_url && brokenUrl !== a.thumbnail_url
  const progress = progressLabel(a.season, a.episode)
  const isWeekly = a.kind === 'weekly'
  const drop = isWeekly && !a.archived ? nextDrop(a.next_episode_at, now) : null
  const fresh = unwatched(a)
  const notOut = a.latest_episode === 0 && !a.archived
  const justReleased = a.notify_release && !!a.released_at
  const nextEp = (a.episode ?? 0) + 1
  const link = watchUrl(a)
  const dropInfo = drop ? describeDrop(drop, new Date(now)) : null
  const finishedAiring = isWeekly && a.airing_status === 'finished'
  const allWatched = watchedAll(a)
  const seasons = a.seasons ?? []
  const seasonIdx = currentIndex(seasons, animeKey, a.url)
  const { next, upcoming } = whatsNext(seasons, animeKey, a.url)
  const mains = releasedMains(seasons) // only what's out: an announced season can't be completed
  const latestMain = mains[mains.length - 1]
  const onLatest = !latestMain || animeKey(latestMain.url) === animeKey(a.url)
  // Finished / older shows: one click to say "I've watched all of it".
  const canCompleteAll = a.kind !== 'weekly' && !a.archived && (a.status !== 'completed' || !onLatest)
  const seasonDone =
    a.status === 'completed' || (!!a.total_episodes && a.episode != null && a.episode >= a.total_episodes && a.airing_status !== 'airing')

  const stepEpisode = (d: number) => {
    const ep = Math.max(a.episode == null ? (d > 0 ? 1 : 0) : a.episode + d, 0)
    const finished = d > 0 && !!a.total_episodes && ep >= a.total_episodes && a.airing_status !== 'airing'
    const status: Status | undefined = finished
      ? 'completed'
      : a.status === 'plan' && ep > 0
        ? 'watching'
        : a.status === 'completed' && d < 0 && a.total_episodes && ep < a.total_episodes
          ? 'watching' // stepped back from the finale: not finished after all
          : undefined
    onPatch(
      a,
      { episode: ep, url: ep > 0 ? urlForEpisode(a.url, ep) : a.url, ...(status ? { status } : {}) },
      finished && a.status !== 'completed' ? `"${a.title}" finished — moved to Completed` : undefined,
    )
  }

  const archive = () =>
    onPatch(a, { archived: true, ...(a.status !== 'dropped' ? { status: 'completed' as Status } : {}) }, `Archived "${a.title}"`)

  return (
    <article
      className={`card ${a.is_favorite ? 'is-fav' : ''} status-${a.status} ${a.archived ? 'is-archived' : ''} ${arrange ? 'arranging' : ''} ${arrange?.dragging ? 'dragging' : ''} ${dropTarget ? 'drop-target' : ''}`}
      draggable={!!arrange}
      onDragStart={arrange ? (e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.id); arrange.onDragStart() } : undefined}
      onDragEnd={arrange ? () => { setDropTarget(false); arrange.onDragEnd() } : undefined}
      onDragOver={arrange ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (!dropTarget) setDropTarget(true) } : undefined}
      onDragLeave={arrange ? () => setDropTarget(false) : undefined}
      onDrop={arrange ? (e) => { e.preventDefault(); setDropTarget(false); arrange.onDropHere() } : undefined}
    >
      {arrange && (
        <div className="arrange-bar" aria-label={`Position ${arrange.index + 1} of ${arrange.count}`}>
          <span className="arrange-grip" aria-hidden>⠿</span>
          <span className="arrange-pos">#{arrange.index + 1}</span>
          <button className="mini-btn" onClick={() => arrange.onMove(0)} disabled={arrange.index === 0} title="Move to the top" aria-label="Move to the top">⤒</button>
          <button className="mini-btn" onClick={() => arrange.onMove(arrange.index - 1)} disabled={arrange.index === 0} title="Move earlier" aria-label="Move earlier">◀</button>
          <button className="mini-btn" onClick={() => arrange.onMove(arrange.index + 1)} disabled={arrange.index === arrange.count - 1} title="Move later" aria-label="Move later">▶</button>
          <button className="mini-btn" onClick={() => arrange.onMove(arrange.count - 1)} disabled={arrange.index === arrange.count - 1} title="Move to the end" aria-label="Move to the end">⤓</button>
        </div>
      )}
      <a className="thumb" href={link} target="_blank" rel="noreferrer" title={fresh ? `Watch episode ${nextEp} on ${siteName(a.url)}` : `Open on ${siteName(a.url)}`}>
        {showImg ? (
          <img src={a.thumbnail_url!} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBrokenUrl(a.thumbnail_url)} />
        ) : (
          <div className="thumb-empty">
            <span>{a.title.slice(0, 1).toUpperCase()}</span>
          </div>
        )}
        {a.is_favorite && <span className="fav-ribbon">★ Favorite</span>}
        <span className="site-tag">{siteName(a.url)}</span>
        {showKind && <span className={`kind-tag ${a.kind}`}>{isWeekly ? 'Weekly' : 'Finished'}</span>}
        {fresh > 0 && <span className="new-tag">{fresh === 1 ? 'New episode' : `${fresh} new episodes`}</span>}
        {justReleased && <span className="new-tag">Just released</span>}
        {notOut && <span className="soon-tag">{a.notify_release ? '🔔 ' : ''}Not out yet</span>}
        {progress && <span className="progress-tag">{progress}</span>}
      </a>
      {!showImg && (
        <button className="add-thumb" onClick={() => onEdit(a)}>
          {a.thumbnail_url ? 'Thumbnail broken — fix link' : '+ Add thumbnail link'}
        </button>
      )}
      <div className="card-body">
        {/* Fixed-height slots on top (title, progress) so every card in a row lines up. */}
        <a className="card-title" href={link} target="_blank" rel="noreferrer" title={a.title}>
          {a.title}
        </a>

        <div className="ep-row">
          <span className="ep-label">
            {a.season ? <>S<b>{a.season}</b> · </> : null}
            Ep <b>{a.episode ?? '–'}</b>
            {a.total_episodes ? <span className="muted"> / {a.total_episodes}</span> : null}
          </span>
          <div className="ep-btns">
            <button className="mini-btn" onClick={() => stepEpisode(-1)} disabled={!a.episode} title="Previous episode" aria-label="Previous episode">−</button>
            <button className="mini-btn" onClick={() => stepEpisode(1)} title="Next episode — also updates the link" aria-label="Next episode">+</button>
          </div>
        </div>

        {/* Optional extras: their number varies per anime, so they sit in the middle. */}
        <div className="card-middle">
          {fresh > 0 && (
            <a className="new-ep" href={link} target="_blank" rel="noreferrer">
              🔥 {fresh === 1 ? `Ep ${nextEp} is out` : `Eps ${nextEp}–${a.latest_episode} are out`} · <b>Watch Ep {nextEp} →</b>
            </a>
          )}

          {isWeekly && !a.archived && (
            finishedAiring ? (
              <div className="drop done">
                {allWatched ? '✓ Finished airing' : a.latest_episode != null && a.latest_episode <= (a.episode ?? 0) ? `Finished airing · Ep ${nextEp} isn’t on the site yet` : 'Finished airing · not watched to the end yet'}
              </div>
            ) : dropInfo ? (
              <div className={`drop ${dropInfo.soon ? 'soon' : ''} ${dropInfo.today ? 'today' : ''}`} title={`${dropInfo.every} — next: ${dropInfo.full}`}>
                <span className="drop-icon" aria-hidden>🕒</span>
                <span>
                  <b>{dropInfo.when}</b>
                  <small>{dropInfo.every}</small>
                </span>
              </div>
            ) : (
              <button className="drop unknown" onClick={() => onEdit(a)}>
                🕒 Air date unknown — set it
              </button>
            )
          )}

          {seasons.length > 1 && (
            <select
              className="season-select"
              aria-label="Season"
              value={seasonIdx >= 0 ? `move:${seasonIdx}` : ''}
              onChange={(e) => {
                const [action, idx] = e.target.value.split(':')
                if (action === 'upcoming') {
                  e.target.value = seasonIdx >= 0 ? `move:${seasonIdx}` : ''
                  return onCheckUpcoming(a)
                }
                const target = seasons[Number(idx)]
                if (!target) return
                if (action === 'plan') onSchedule(target)
                else if (confirm(`Move this card to "${target.label}"?\nYour episode will reset to that season's.`)) onSwitchSeason(a, target.url)
              }}
              title="Move this card to another season, or schedule one for later"
            >
              {seasonIdx < 0 && <option value="">Seasons…</option>}
              <optgroup label="Move this card to">
                {seasons.map((s, i) => (
                  <option key={s.url} value={`move:${i}`} disabled={i !== seasonIdx && !isReleased(s)}>
                    {s.label}{s.year ? ` (${s.year})` : ''}{i === seasonIdx ? ' — current' : isReleased(s) ? '' : ' — not out yet'}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Plan to watch later (adds a card)">
                {seasons.map((s, i) =>
                  i === seasonIdx ? null : (
                    <option key={`p${s.url}`} value={`plan:${i}`}>
                      ＋ {s.label}{s.year ? ` (${s.year})` : ''}{isReleased(s) ? '' : ' — not out yet'}
                    </option>
                  ),
                )}
              </optgroup>
            </select>
          )}
          {seasonDone && next && tracked.has(animeKey(next.url)) && (
            <div className="drop done">✓ Season done · {next.label} has its own card</div>
          )}
          {seasonDone && next && !tracked.has(animeKey(next.url)) && (
            <button className="next-season-btn" onClick={() => onSwitchSeason(a, next.url)} title={next.title ?? next.label}>
              ▶ Season done — start {next.label}
            </button>
          )}
          {seasonDone && !next && seasons.length > 1 && (
            <div className="drop done">✓ {upcoming ? `All caught up · ${upcoming.label} isn’t out yet` : 'Latest season finished'}</div>
          )}
          {(notOut || justReleased) && (
            <button
              className={`notify-btn ${a.notify_release ? 'on' : ''}`}
              onClick={() => onPatch(a, { notify_release: !a.notify_release }, a.notify_release ? 'Release alert off' : "We'll tell you when it's out")}
              aria-pressed={a.notify_release}
              title={a.notify_release ? 'Turn the release alert off' : 'Get told when this becomes watchable'}
            >
              {justReleased ? '🎉 Out now — dismiss' : a.notify_release ? '🔔 Notifying when it’s out' : '🔕 Notify me when it’s out'}
            </button>
          )}
          {a.notes && <p className="notes" title={a.notes}>{a.notes}</p>}
        </div>

        {/* Footer pinned to the bottom of the card, so buttons line up across a row. */}
        <div className="card-footer">
          {isWeekly && !a.archived && (
            <button className={`archive-btn ${finishedAiring && allWatched ? 'suggest' : ''}`} onClick={archive} title="Done with this weekly — move it to the archive">
              ✓ Done · Archive
            </button>
          )}
          {a.archived && (
            <button className="archive-btn" onClick={() => onPatch(a, { archived: false }, `Restored "${a.title}"`)}>
              ↩ Restore
            </button>
          )}
          {canCompleteAll && (
            <button
              className="complete-all-btn"
              onClick={() => {
                const what = mains.length > 1 ? `all ${mains.length} seasons of "${a.title}"` : `"${a.title}"`
                if (confirm(`Mark ${what} as completed?${!onLatest && latestMain ? `\nThe card moves to ${latestMain.label}, last episode.` : ''}`)) onCompleteAll(a)
              }}
              title="Mark the whole anime (every season) as watched"
            >
              ✓ {mains.length > 1 ? 'Completed all seasons' : 'Mark as completed'}
            </button>
          )}

          {!a.archived && !notOut && (
            <button className="notify-btn" onClick={() => onCheckUpcoming(a)} title="Look for sequels / movies that are announced but not out yet, and add them to Waiting">
              ⏳ Scan for sequels
            </button>
          )}
          <div className="card-actions">
            <select
              className={`status-select s-${a.status}`}
              value={a.status}
              aria-label="Status"
              title={STATUS_LABELS[a.status]}
              onChange={(e) => onPatch(a, { status: e.target.value as Status })}
            >
              {(Object.keys(STATUS_LABELS) as Status[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
            <button
              className={`icon-btn star-btn ${a.is_favorite ? 'on' : ''}`}
              onClick={() => onPatch(a, { is_favorite: !a.is_favorite })}
              title={a.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
              aria-pressed={a.is_favorite}
            >
              {a.is_favorite ? '★' : '☆'}
            </button>
            <button className="icon-btn" onClick={() => onEdit(a)} title="Edit" aria-label="Edit">
              ✎
            </button>
            <button className="icon-btn danger" onClick={() => onDelete(a)} title="Delete" aria-label="Delete">
              🗑
            </button>
          </div>
        </div>
      </div>
    </article>
  )
}
