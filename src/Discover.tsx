import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, discoverApi, type Anime, type MalAnime, type SeasonResult } from './api.ts'

const SEASONS = ['winter', 'spring', 'summer', 'fall'] as const
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const TYPE: Record<string, string> = { tv: 'TV', ona: 'ONA', ova: 'OVA', movie: 'Movie', special: 'Special', tv_special: 'Special', music: 'Music', cm: 'CM', pv: 'PV' }

function shiftSeason(year: number, season: string, d: number) {
  let i = SEASONS.indexOf(season as (typeof SEASONS)[number]) + d
  let y = year
  while (i < 0) { i += 4; y-- }
  while (i > 3) { i -= 4; y++ }
  return { year: y, season: SEASONS[i] }
}

type AddState = { kind: 'adding' } | { kind: 'added' } | { kind: 'notfound'; reanime: string; anikoto: string } | { kind: 'error'; msg: string }

export function Discover({ query, onAdded }: { query: string; onAdded: (a: Anime) => void }) {
  const [seasonSel, setSeasonSel] = useState<{ year: number; season: string } | null>(null)
  const [season, setSeason] = useState<SeasonResult | null>(null)
  const [seasonErr, setSeasonErr] = useState('')
  const [newOnly, setNewOnly] = useState(true)
  const [forYou, setForYou] = useState<{ based_on: number; total: number; items: MalAnime[] } | null>(null)
  const [forYouErr, setForYouErr] = useState('')
  const [added, setAdded] = useState<Record<number, AddState>>({})
  const [notConfigured, setNotConfigured] = useState(false)

  const fail = (e: unknown, set: (m: string) => void) => {
    if (e instanceof ApiError && e.message === 'MAL_NOT_CONFIGURED') setNotConfigured(true)
    else if (e instanceof Error && e.message === 'MAL_BAD_CLIENT_ID') set('MyAnimeList rejected the Client ID. Check MAL_CLIENT_ID.')
    else set(e instanceof Error ? e.message : String(e))
  }

  const seasonRequest = useRef(0)
  const loadSeason = useCallback(async (sel: { year: number; season: string } | null) => {
    const id = ++seasonRequest.current
    setSeason(null)
    setSeasonErr('')
    try {
      const s = await discoverApi.season(sel?.year, sel?.season)
      if (id === seasonRequest.current) setSeason(s) // else you've moved on to another season
    } catch (e) {
      if (id === seasonRequest.current) fail(e, setSeasonErr)
    }
  }, [])

  const loadForYou = useCallback(async () => {
    setForYou(null)
    setForYouErr('')
    try {
      setForYou(await discoverApi.forYou())
    } catch (e) {
      fail(e, setForYouErr)
    }
  }, [])

  useEffect(() => {
    void loadSeason(seasonSel)
  }, [seasonSel, loadSeason])
  useEffect(() => {
    void loadForYou()
  }, [loadForYou])

  const add = async (a: MalAnime) => {
    setAdded((s) => ({ ...s, [a.id]: { kind: 'adding' } }))
    try {
      const anime = await discoverApi.add(a)
      onAdded(anime)
      setAdded((s) => ({ ...s, [a.id]: { kind: 'added' } }))
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setAdded((s) => ({ ...s, [a.id]: { kind: 'added' } }))
      else if (e instanceof ApiError && e.message === 'NOT_FOUND') {
        const links = (e.data.search ?? {}) as { reanime: string; anikoto: string }
        setAdded((s) => ({ ...s, [a.id]: { kind: 'notfound', ...links } }))
      } else setAdded((s) => ({ ...s, [a.id]: { kind: 'error', msg: e instanceof Error ? e.message : 'Failed' } }))
    }
  }

  const q = query.trim().toLowerCase()
  const match = useCallback(
    (a: MalAnime) => !q || [a.title, a.title_en, ...a.genres].some((s) => s?.toLowerCase().includes(q)),
    [q],
  )

  const seasonItems = useMemo(() => {
    if (!season) return []
    return season.items
      .filter((a) => !newOnly || (a.season?.year === season.year && a.season?.season === season.season))
      .filter(match)
  }, [season, newOnly, match])

  if (notConfigured)
    return (
      <div className="panel setup-inline">
        <h2>Connect MyAnimeList</h2>
        <p>
          Add <code>MAL_CLIENT_ID=…</code> to <code>.env.local</code> (and to Vercel → Settings → Environment Variables), then restart{' '}
          <code>npm run dev</code> / redeploy.
        </p>
      </div>
    )

  const cur = season ? { year: season.year, season: season.season } : seasonSel
  const isCurrent = season && season.year === season.current.year && season.season === season.current.season

  return (
    <div className="discover">
      <section className="discover-col">
        <header className="discover-head">
          <h2 className="section-title">{isCurrent ? 'This season' : 'Season'}</h2>
          <div className="season-nav">
            <button className="mini-btn" aria-label="Previous season" onClick={() => cur && setSeasonSel(shiftSeason(cur.year, cur.season, -1))}>‹</button>
            <span>{cur ? `${cap(cur.season)} ${cur.year}` : '…'}</span>
            <button className="mini-btn" aria-label="Next season" onClick={() => cur && setSeasonSel(shiftSeason(cur.year, cur.season, 1))}>›</button>
          </div>
          <label className="toggle">
            <input type="checkbox" checked={!newOnly} onChange={(e) => setNewOnly(!e.target.checked)} />
            Include continuing shows
          </label>
        </header>
        <p className="muted discover-sub">Highest rated on MyAnimeList first.</p>
        {seasonErr ? (
          <p className="error-text">{seasonErr}</p>
        ) : !season ? (
          <Skeleton />
        ) : seasonItems.length === 0 ? (
          <p className="muted">Nothing here{q ? ' matches your search' : ' yet'}.</p>
        ) : (
          <ol className="mal-list">
            {seasonItems.map((a, i) => (
              <MalRow key={a.id} a={a} rank={i + 1} state={added[a.id]} onAdd={add} />
            ))}
          </ol>
        )}
      </section>

      <section className="discover-col">
        <header className="discover-head">
          <h2 className="section-title">For you</h2>
          <button className="btn ghost small" onClick={() => void loadForYou()} disabled={!forYou && !forYouErr}>
            ↻ Refresh
          </button>
        </header>
        <p className="muted discover-sub">
          {forYou
            ? `What fans of your ${forYou.based_on} anime also loved, minus what you already have.`
            : 'Reading MyAnimeList recommendations for your watchlist…'}
        </p>
        {forYouErr ? (
          <p className="error-text">{forYouErr}</p>
        ) : !forYou ? (
          <Skeleton />
        ) : forYou.items.length === 0 ? (
          <p className="muted">Add a few anime to your watchlist and suggestions show up here.</p>
        ) : (
          <ol className="mal-list">
            {forYou.items.filter(match).map((a) => (
              <MalRow key={a.id} a={a} state={added[a.id]} onAdd={add} showBecause />
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}

function MalRow({ a, rank, state, onAdd, showBecause }: { a: MalAnime; rank?: number; state?: AddState; onAdd: (a: MalAnime) => void; showBecause?: boolean }) {
  const inList = a.in_list || state?.kind === 'added'
  const meta = [
    a.media_type ? TYPE[a.media_type] ?? a.media_type.toUpperCase() : null,
    a.episodes ? `${a.episodes} eps` : null,
    a.status === 'currently_airing' ? 'Airing' : a.status === 'not_yet_aired' ? 'Upcoming' : null,
    a.genres.slice(0, 3).join(', ') || null,
  ].filter(Boolean)
  return (
    <li className={`mal-row ${rank == null ? 'no-rank' : ''} ${inList ? 'in-list' : ''}`}>
      {rank != null && <span className="mal-rank">{rank}</span>}
      <a className="mal-poster" href={a.url} target="_blank" rel="noreferrer" title="Open on MyAnimeList">
        {a.picture ? <img src={a.picture} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span>{a.title.slice(0, 1)}</span>}
      </a>
      <div className="mal-body">
        <a className="mal-title" href={a.url} target="_blank" rel="noreferrer">
          {a.title_en ?? a.title}
        </a>
        {a.title_en && a.title_en !== a.title && <span className="mal-alt">{a.title}</span>}
        <div className="mal-meta">
          <span className="mal-score" title={a.users ? `${a.users.toLocaleString()} MAL users scored it` : 'Not scored yet'}>
            ★ {a.mean?.toFixed(2) ?? '—'}
          </span>
          {meta.length > 0 && <span className="muted">{meta.join(' · ')}</span>}
        </div>
        {showBecause && a.because?.length ? (
          <p className="mal-because">
            Because you watched{' '}
            {a.because.slice(0, 2).map((t, i) => (
              <span key={t}>
                {i > 0 && ' and '}
                <b>{t}</b>
              </span>
            ))}
            {a.because_count && a.because_count > 2 ? ` +${a.because_count - 2} more` : ''}
          </p>
        ) : a.synopsis ? (
          <p className="mal-synopsis">{a.synopsis}</p>
        ) : null}
        {state?.kind === 'notfound' && (
          <p className="mal-notfound">
            Couldn't find it on your sites automatically. Search{' '}
            <a href={state.reanime} target="_blank" rel="noreferrer">Re:ANIME</a> or{' '}
            <a href={state.anikoto} target="_blank" rel="noreferrer">Anikoto</a> — the extension's “+ Add” works from there.
          </p>
        )}
        {state?.kind === 'error' && <p className="error-text small">{state.msg}</p>}
      </div>
      <div className="mal-action">
        {inList ? (
          <span className="in-list-tag">✓ In list</span>
        ) : (
          <button className="btn primary small" disabled={state?.kind === 'adding'} onClick={() => onAdd(a)} title="Find it on Re:ANIME / Anikoto and add it as Plan to watch">
            {state?.kind === 'adding' ? 'Finding…' : '+ Add'}
          </button>
        )}
      </div>
    </li>
  )
}

function Skeleton() {
  return (
    <ol className="mal-list" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="mal-row skeleton">
          <span className="mal-poster" />
          <div className="mal-body">
            <span className="sk-line" />
            <span className="sk-line short" />
          </div>
        </li>
      ))}
    </ol>
  )
}
