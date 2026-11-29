import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, siteName, STATUS_LABELS, type Anime, type AnimeInput, type Status } from './api.ts'
import { AnimeForm } from './AnimeForm.tsx'
import { SetupScreen } from './SetupScreen.tsx'
import { animeKey, progressLabel, urlForEpisode } from './episode.ts'
import { currentIndex, nextSeason, orderedMains } from './seasons.ts'
import { describeDrop, nextDrop } from './airing.ts'
import { Links } from './Links.tsx'
import { Discover } from './Discover.tsx'

/**
 * New episodes out on the site that you haven't watched yet (the card's episode counts as watched).
 * Only for weekly shows that are still airing; finished / older series are watched at your own pace.
 */
function unwatched(a: Anime) {
  if (a.kind !== 'weekly' || a.airing_status === 'finished') return 0
  if (a.latest_episode == null || a.archived) return 0
  return Math.max(0, a.latest_episode - (a.episode ?? 0))
}

/** Where "Watch" goes: your next unwatched episode when one is out, else the episode you're on. */
function watchUrl(a: Anime) {
  return unwatched(a) > 0 ? urlForEpisode(a.url, (a.episode ?? 0) + 1) : a.url
}

type View = 'anime' | 'links' | 'discover'
type Phase = 'loading' | 'login' | 'setup' | 'update' | 'ready' | 'error'
type Filter = 'all' | Status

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
          <span className="brand-mark">★</span> Watchlist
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
  // Open on what you're currently watching; the other statuses are one click away.
  const [filter, setFilter] = useState<Filter>('watching')
  const [editing, setEditing] = useState<Anime | 'new' | null>(null)
  const [toast, setToast] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [view, setView] = useState<View>(() => (location.hash === '#links' ? 'links' : location.hash === '#discover' ? 'discover' : 'anime'))
  const [linkAddSignal, setLinkAddSignal] = useState(0)
  const [showAllWeekly, setShowAllWeekly] = useState(() => localStorage.getItem('weekly-view-all') === '1')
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
          const byId = new Map(rows.map((r) => [r.id, r]))
          setItems((xs) => xs.map((x) => byId.get(x.id) ?? x))
        }
      } catch {
        /* keep what's on screen */
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [setItems])

  // Quietly refresh next-episode dates for weeklies whose date is unknown or has passed.
  useEffect(() => {
    api
      .refreshAiring()
      .then((rows) => {
        if (!rows.length) return
        const byId = new Map(rows.map((r) => [r.id, r]))
        setItems((xs) => xs.map((x) => byId.get(x.id) ?? x))
      })
      .catch(() => {})
  }, [setItems])

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, plan: 0, watching: 0, completed: 0, dropped: 0 }
    for (const a of items) {
      if (a.archived) continue
      c.all++
      c[a.status]++
    }
    return c
  }, [items])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((a) => (filter === 'all' || a.status === filter) && (!q || a.title.toLowerCase().includes(q)))
  }, [items, query, filter])

  const sections = useMemo(() => {
    const active = visible.filter((a) => !a.archived)
    const dropTime = (a: Anime) => nextDrop(a.next_episode_at, now)?.getTime() ?? Infinity
    const byDrop = (x: Anime, y: Anime) => dropTime(x) - dropTime(y)
    const favorites = active.filter((a) => a.is_favorite).sort((x, y) => {
      if (x.kind !== y.kind) return x.kind === 'weekly' ? -1 : 1
      return x.kind === 'weekly' ? byDrop(x, y) : 0
    })
    const dropsToday = (a: Anime) => {
      const d = a.kind === 'weekly' && a.airing_status !== 'finished' ? nextDrop(a.next_episode_at, now) : null
      return d ? describeDrop(d, new Date(now)).today : false
    }
    // New episodes first (most behind first), then whatever drops soonest.
    const allWeekly = active
      .filter((a) => !a.is_favorite && a.kind === 'weekly')
      .sort((x, y) => (unwatched(y) > 0 ? 1 : 0) - (unwatched(x) > 0 ? 1 : 0) || byDrop(x, y))
    const upNext = allWeekly.filter((a) => unwatched(a) > 0 || dropsToday(a))
    const weekly = showAllWeekly ? allWeekly : upNext
    const series = active.filter((a) => !a.is_favorite && a.kind !== 'weekly')
    const archived = visible
      .filter((a) => a.archived)
      .sort((x, y) => (y.archived_at ?? '').localeCompare(x.archived_at ?? ''))
    const today = active.filter(dropsToday).length
    const newCount = active.filter((a) => a.kind === 'weekly' && unwatched(a) > 0).length
    const nextUp = allWeekly.filter((a) => !upNext.includes(a)).sort(byDrop)[0] ?? null
    return { favorites, weekly, allWeekly, upNext, nextUp, series, archived, today, newCount }
  }, [visible, now, showAllWeekly])

  const patch = async (a: Anime, change: AnimeInput, message?: string) => {
    const before = items
    setItems((xs) => xs.map((x) => (x.id === a.id ? ({ ...x, ...change } as Anime) : x)))
    try {
      const saved = await api.update(a.id, change)
      setItems((xs) => xs.map((x) => (x.id === a.id ? saved : x)))
      if (message) setToast(message)
    } catch (e) {
      setItems(before)
      setToast(e instanceof Error ? e.message : 'Could not save')
    }
  }

  const remove = async (a: Anime) => {
    if (!confirm(`Remove "${a.title}" from your watchlist?`)) return
    const before = items
    setItems((xs) => xs.filter((x) => x.id !== a.id))
    try {
      await api.remove(a.id)
    } catch (e) {
      setItems(before)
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
      const saved = await api.completeAll(a.id)
      setItems((xs) => xs.map((x) => (x.id === saved.id ? saved : x)))
      setToast(`"${saved.title}" — all seasons completed`)
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Could not update')
    }
  }

  const cardProps = {
    onSwitchSeason: switchSeason,
    onCompleteAll: completeAll,
    now,
    onPatch: patch,
    onEdit: (a: Anime) => setEditing(a),
    onDelete: remove,
  }
  const activeCount = sections.favorites.length + sections.weekly.length + sections.series.length

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="brand">
          <span className="brand-mark">★</span> Watchlist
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
            <button className="btn primary" onClick={() => setLinkAddSignal((n) => n + 1)}>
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
          {(['all', 'plan', 'watching', 'completed', 'dropped'] as Filter[]).map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={filter === f}
              className={`chip ${filter === f ? 'on' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? 'All' : STATUS_LABELS[f]} <span className="count">{counts[f]}</span>
            </button>
          ))}
        </div>
      </div>

      {view === 'links' ? (
        <Links addSignal={linkAddSignal} query={query} />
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
                📅 Weekly <span className="count">{sections.allWeekly.length}</span>
                <span className="section-sub">
                  {showAllWeekly ? 'all airing shows · new episodes first' : 'new episodes you haven’t watched · and what drops today'}
                </span>
                {sections.newCount > 0 && <span className="new-pill">{sections.newCount} with new episodes</span>}
                {sections.today > 0 && <span className="today-pill">{sections.today} dropping today</span>}
                <button className="view-all" onClick={() => setShowAllWeekly((v) => !v)} aria-pressed={showAllWeekly}>
                  {showAllWeekly ? 'Show only new' : `View all (${sections.allWeekly.length})`}
                </button>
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
                📺 Finished / older <span className="count">{sections.series.length}</span>
                <span className="section-sub">all episodes out · watch at your own pace</span>
              </h2>
              <div className="grid">
                {sections.series.map((a) => (
                  <Card key={a.id} anime={a} {...cardProps} />
                ))}
              </div>
            </section>
          )}

          {sections.archived.length > 0 && (
            <details className="section archive">
              <summary className="section-title">
                🗄 Archive <span className="count">{sections.archived.length}</span>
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
  showKind = false,
  onPatch,
  onEdit,
  onDelete,
  onSwitchSeason,
  onCompleteAll,
}: {
  anime: Anime
  now: number
  showKind?: boolean
  onPatch: (a: Anime, c: AnimeInput, message?: string) => void
  onEdit: (a: Anime) => void
  onDelete: (a: Anime) => void
  onSwitchSeason: (a: Anime, url: string) => void
  onCompleteAll: (a: Anime) => void
}) {
  // Remember which URL failed, so editing the thumbnail link automatically retries.
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null)
  const showImg = a.thumbnail_url && brokenUrl !== a.thumbnail_url
  const progress = progressLabel(a.season, a.episode)
  const isWeekly = a.kind === 'weekly'
  const drop = isWeekly && !a.archived ? nextDrop(a.next_episode_at, now) : null
  const fresh = unwatched(a)
  const nextEp = (a.episode ?? 0) + 1
  const link = watchUrl(a)
  const dropInfo = drop ? describeDrop(drop, new Date(now)) : null
  const finishedAiring = isWeekly && a.airing_status === 'finished'
  const seasons = a.seasons ?? []
  const seasonIdx = currentIndex(seasons, animeKey, a.url)
  const next = nextSeason(seasons, animeKey, a.url)
  const mains = orderedMains(seasons)
  const latestMain = mains[mains.length - 1]
  const onLatest = !latestMain || animeKey(latestMain.url) === animeKey(a.url)
  // Finished / older shows: one click to say "I've watched all of it".
  const canCompleteAll = a.kind !== 'weekly' && !a.archived && (a.status !== 'completed' || !onLatest)
  const seasonDone =
    a.status === 'completed' || (!!a.total_episodes && a.episode != null && a.episode >= a.total_episodes && a.airing_status !== 'airing')

  const stepEpisode = (d: number) => {
    const ep = Math.max(a.episode == null ? (d > 0 ? 1 : 0) : a.episode + d, 0)
    onPatch(a, {
      episode: ep,
      url: ep > 0 ? urlForEpisode(a.url, ep) : a.url,
      ...(a.status === 'plan' && ep > 0 ? { status: 'watching' as Status } : {}),
    })
  }

  const archive = () =>
    onPatch(a, { archived: true, ...(a.status !== 'dropped' ? { status: 'completed' as Status } : {}) }, `Archived "${a.title}"`)

  return (
    <article className={`card ${a.is_favorite ? 'is-fav' : ''} status-${a.status} ${a.archived ? 'is-archived' : ''}`}>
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
        {fresh > 0 && <span className="new-tag">{fresh === 1 ? 'NEW EPISODE' : `${fresh} NEW`}</span>}
        {progress && <span className="progress-tag">{progress}</span>}
        <span className="play">▶ {fresh ? `Watch Ep ${nextEp}` : 'Watch'}</span>
      </a>
      {!showImg && (
        <button className="add-thumb" onClick={() => onEdit(a)}>
          {a.thumbnail_url ? 'Thumbnail broken — fix link' : '+ Add thumbnail link'}
        </button>
      )}
      <div className="card-body">
        <a className="card-title" href={link} target="_blank" rel="noreferrer" title={a.title}>
          {a.title}
        </a>

        {fresh > 0 && (
          <a className="new-ep" href={link} target="_blank" rel="noreferrer">
            🔥 {fresh === 1 ? `Ep ${nextEp} is out` : `Eps ${nextEp}–${a.latest_episode} are out`} · <b>Watch Ep {nextEp} →</b>
          </a>
        )}

        {isWeekly && !a.archived && (
          finishedAiring ? (
            <div className="drop done">✓ Finished airing</div>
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
        {seasons.length > 1 && (
          <select
            className="season-select"
            aria-label="Season"
            value={seasonIdx >= 0 ? String(seasonIdx) : ''}
            onChange={(e) => {
              const target = seasons[Number(e.target.value)]
              if (target && confirm(`Move this card to "${target.label}"?
Your episode will reset to that season's.`)) onSwitchSeason(a, target.url)
            }}
            title="All seasons of this anime — pick one to move this card there"
          >
            {seasonIdx < 0 && <option value="">Seasons…</option>}
            {seasons.map((s, i) => (
              <option key={s.url} value={i}>
                {s.label}{s.year ? ` (${s.year})` : ''}{i === seasonIdx ? ' — current' : ''}
              </option>
            ))}
          </select>
        )}
        {seasonDone && next && (
          <button className="next-season-btn" onClick={() => onSwitchSeason(a, next.url)} title={next.title ?? next.label}>
            ▶ Season done — start {next.label}
          </button>
        )}
        {seasonDone && !next && seasons.length > 1 && <div className="drop done">✓ Latest season finished</div>}
        {canCompleteAll && (
          <button
            className="complete-all-btn"
            onClick={() => {
              const what = mains.length > 1 ? `all ${mains.length} seasons of "${a.title}"` : `"${a.title}"`
              if (confirm(`Mark ${what} as completed?${!onLatest && latestMain ? `
The card moves to ${latestMain.label}, last episode.` : ''}`)) onCompleteAll(a)
            }}
            title="Mark the whole anime (every season) as watched"
          >
            ✓ {mains.length > 1 ? 'Completed all seasons' : 'Mark as completed'}
          </button>
        )}
        {a.notes && <p className="notes">{a.notes}</p>}

        {isWeekly && !a.archived && (
          <button className={`archive-btn ${finishedAiring ? 'suggest' : ''}`} onClick={archive} title="Done with this weekly — move it to the archive">
            ✓ Done · Archive
          </button>
        )}
        {a.archived && (
          <button className="archive-btn" onClick={() => onPatch(a, { archived: false }, `Restored "${a.title}"`)}>
            ↩ Restore
          </button>
        )}

        <div className="card-actions">
          <select
            className={`status-select s-${a.status}`}
            value={a.status}
            aria-label="Status"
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
          <button className="icon-btn" onClick={() => onEdit(a)} title="Edit">
            ✎
          </button>
          <button className="icon-btn danger" onClick={() => onDelete(a)} title="Delete">
            🗑
          </button>
        </div>
      </div>
    </article>
  )
}
