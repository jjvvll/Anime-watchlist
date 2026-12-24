import { useEffect, useRef, useState } from 'react'
import { api, STATUS_LABELS, type AiringStatus, type Anime, type AnimeInput, type Kind, type Status } from './api.ts'
import { animeKey, episodeFromUrl } from './episode.ts'
import { isReleased, type SeasonEntry } from './seasons.ts'
import { fromLocalInput, toLocalInput } from './airing.ts'
import { refill } from './refill.ts'

export function AnimeForm({
  initial,
  defaultKind,
  onSave,
  onCancel,
}: {
  initial: Anime | null
  defaultKind: Kind
  onSave: (a: AnimeInput) => Promise<void>
  onCancel: () => void
}) {
  const [url, setUrl] = useState(initial?.url ?? '')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [thumb, setThumb] = useState(initial?.thumbnail_url ?? '')
  const [fav, setFav] = useState(initial?.is_favorite ?? false)
  const [status, setStatus] = useState<Status>(initial?.status ?? 'plan')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [season, setSeason] = useState(initial?.season?.toString() ?? '')
  const [episode, setEpisode] = useState(initial?.episode?.toString() ?? '')
  const [total, setTotal] = useState(initial?.total_episodes?.toString() ?? '')
  const [kind, setKind] = useState<Kind>(initial?.kind ?? defaultKind)
  const [nextAt, setNextAt] = useState(toLocalInput(initial?.next_episode_at ?? null))
  const [airing, setAiring] = useState<AiringStatus | null>(initial?.airing_status ?? null)
  const [anilistId, setAnilistId] = useState<number | null>(initial?.anilist_id ?? null)
  const [latest, setLatest] = useState<number | null>(initial?.latest_episode ?? null)
  // Every season the site lists for this show, so you can add a specific one (e.g. schedule Season 3).
  const [seasonList, setSeasonList] = useState<SeasonEntry[]>(initial?.seasons ?? [])
  // Release alert: on by default for anything that isn't watchable yet.
  const [notify, setNotify] = useState<boolean | null>(initial ? initial.notify_release : null)
  const notOut = latest === 0
  const notifyOn = notify ?? notOut
  const [fetching, setFetching] = useState(false)
  const [fetchMsg, setFetchMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [thumbBroken, setThumbBroken] = useState(false)
  const lastFetched = useRef(initial?.url ?? '')
  const request = useRef(0)
  // What the last fetch filled in, so another link can replace it without touching what you typed.
  const filled = useRef({ title: '', thumb: '', episode: '', season: '', total: '', nextAt: '' })
  // "Add" clicked while the link is still being read: save as soon as that's done.
  const [queued, setQueued] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (!queued || fetching) return
    setQueued(false)
    formRef.current?.requestSubmit()
  }, [queued, fetching])

  const autofill = async (link: string, force = false) => {
    const l = link.trim()
    if (!/^https?:\/\/\S+\.\S+/i.test(l)) return
    if (!force && l === lastFetched.current) return
    lastFetched.current = l
    const id = ++request.current
    // The episode is in the link itself, so set it instantly without waiting for the page.
    const linkEp = episodeFromUrl(l)
    if (linkEp != null) {
      setEpisode(String(linkEp))
      filled.current = { ...filled.current, episode: String(linkEp) }
    }
    // The old message stays until the new one: removing it here would move the buttons mid-click.
    setFetching(true)
    try {
      const m = await api.metadata(l)
      if (id !== request.current) return // a newer link is being read
      // Only fill empty or auto-filled fields unless the user explicitly asked to refetch.
      const old = filled.current
      const next = {
        title: m.title ?? '',
        thumb: m.thumbnail ?? '',
        // Nothing out yet: links and page titles still say "Episode 1", but there's nothing to have watched.
        episode: m.latest_episode === 0 ? '' : String(linkEp ?? m.episode ?? ''),
        season: String(m.season ?? (initial ? '' : 1)),
        total: String(m.total_episodes ?? ''),
        nextAt: toLocalInput(m.next_episode_at),
      }
      filled.current = next
      setTitle((cur) => refill(cur, old.title, next.title, force))
      setThumb((cur) => refill(cur, old.thumb, next.thumb, force))
      setThumbBroken(false)
      setEpisode((cur) => refill(cur, old.episode, next.episode, force))
      setSeason((cur) => refill(cur, old.season, next.season, force))
      setTotal((cur) => refill(cur, old.total, next.total, force))
      setNextAt((cur) => refill(cur, old.nextAt, next.nextAt, force))
      if (m.kind && (force || !initial)) setKind(m.kind)
      // A new card takes these from this link only, never from one pasted before it.
      if (m.airing_status || !initial) setAiring(m.airing_status)
      if (m.anilist_id || !initial) setAnilistId(m.anilist_id)
      if (m.latest_episode != null || !initial) setLatest(m.latest_episode)
      if (m.seasons.length || (!initial && !force)) setSeasonList(m.seasons)

      const found = [
        m.title && 'title',
        m.thumbnail && 'thumbnail',
        m.episode != null && `episode ${m.episode}`,
        m.season != null && `season ${m.season}`,
        m.airing_status === 'airing' && 'still airing',
        m.airing_status === 'finished' && 'finished airing',
        m.next_episode_at && 'next episode date',
      ].filter(Boolean)
      let msg = found.length ? `Found: ${found.join(', ')}.` : "Couldn't read anything from that page."
      if (!m.thumbnail) msg += ' Paste a thumbnail image link below.'
      if (m.kind === 'weekly' && !m.next_episode_at) msg += ' No air date published yet — add it below if you know it.'
      setFetchMsg(msg)
    } catch (e) {
      if (id === request.current) setFetchMsg(e instanceof Error ? e.message : 'Fetch failed')
    } finally {
      if (id === request.current) setFetching(false)
    }
  }

  return (
    <form
      ref={formRef}
      method="dialog"
      className="form"
      onSubmit={async (e) => {
        e.preventDefault()
        setSaving(true)
        setErr('')
        try {
          await onSave({
            url, title, thumbnail_url: thumb, is_favorite: fav, notes, kind,
            season: season.trim() ? Number(season) : null,
            episode: episode.trim() ? Number(episode) : null,
            total_episodes: total.trim() ? Number(total) : null,
            next_episode_at: kind === 'weekly' ? fromLocalInput(nextAt) : (initial?.next_episode_at ?? null),
            airing_status: airing,
            anilist_id: anilistId,
            latest_episode: latest,
            notify_release: notifyOn,
            // Having an episode recorded means you've started it.
            status: status === 'plan' && episode.trim() && Number(episode) > 0 && !initial ? 'watching' : status,
          })
        } catch (e) {
          setErr(e instanceof Error ? e.message : 'Could not save')
          setSaving(false)
        }
      }}
    >
      <h2>{initial ? 'Edit anime' : 'Add anime'}</h2>

      <label className="field">
        <span>Link</span>
        <div className="row">
          <input
            type="url"
            required
            autoFocus
            placeholder="https://anikototv.bz/watch/…  or  https://reanime.cz/watch/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text')
              setTimeout(() => void autofill(pasted), 0)
            }}
            onBlur={() => void autofill(url)}
          />
          <button
            type="button"
            className="btn ghost"
            disabled={fetching || !url}
            onClick={() => void autofill(url, true)}
            title="Fetch title, thumbnail, episode and airing info from the link"
          >
            {fetching ? 'Fetching…' : 'Fetch'}
          </button>
        </div>
        {fetchMsg && <small className="hint">{fetchMsg}</small>}
      </label>

      {!initial && seasonList.length > 1 && (
        <label className="field">
          <span>Which season?</span>
          <select
            value={seasonList.findIndex((x) => animeKey(x.url) === animeKey(url))}
            onChange={(e) => {
              const pick = seasonList[Number(e.target.value)]
              if (!pick) return
              // Start the chosen season fresh: its own title, poster, episode count and airing info.
              setEpisode('')
              setSeason('')
              setTotal('')
              setNextAt('')
              setUrl(pick.url)
              void autofill(pick.url, true)
            }}
          >
            {seasonList.findIndex((x) => animeKey(x.url) === animeKey(url)) < 0 && <option value={-1}>Choose a season…</option>}
            {seasonList.map((x, i) => (
              <option key={x.url} value={i}>
                {x.label}{x.year ? ` (${x.year})` : ''}{isReleased(x) ? '' : ' — not out yet'}
              </option>
            ))}
          </select>
          <small className="hint">Pick any season to add that one, e.g. set it to Plan to watch to schedule it.</small>
        </label>
      )}

      <div className="field">
        <span className="field-label">Type</span>
        <div className="segmented" role="radiogroup" aria-label="Type">
          <button type="button" role="radio" aria-checked={kind === 'weekly'} className={kind === 'weekly' ? 'on' : ''} onClick={() => setKind('weekly')}>
            📅 Weekly <small>still airing</small>
          </button>
          <button type="button" role="radio" aria-checked={kind === 'series'} className={kind === 'series' ? 'on' : ''} onClick={() => setKind('series')}>
            📺 Finished / older <small>all episodes out</small>
          </button>
        </div>
      </div>

      <label className="field">
        <span>Title</span>
        <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. One Piece" />
      </label>

      <div className="field">
        <label htmlFor="thumb-input">
          <span>Thumbnail link</span>
        </label>
        <div className="thumb-row">
          <div className="thumb-preview">
            {thumb && !thumbBroken ? (
              <img src={thumb} alt="" referrerPolicy="no-referrer" onError={() => setThumbBroken(true)} />
            ) : (
              <span className="muted">{thumbBroken ? "Can't load" : 'No image'}</span>
            )}
          </div>
          <div className="grow">
            <input
              id="thumb-input"
              type="url"
              placeholder="Auto-filled from the link, or paste an image URL"
              value={thumb}
              onChange={(e) => {
                setThumb(e.target.value)
                setThumbBroken(false)
              }}
            />
            <small className="hint">Tip: right-click any poster → “Copy image address”.</small>
          </div>
        </div>
      </div>

      <div className="row three">
        <label className="field">
          <span>Season</span>
          <input type="number" min={1} inputMode="numeric" placeholder="1" value={season} onChange={(e) => setSeason(e.target.value)} />
        </label>
        <label className="field">
          <span>Episode you're on</span>
          <input type="number" min={0} inputMode="numeric" placeholder="—" value={episode} onChange={(e) => setEpisode(e.target.value)} />
        </label>
        <label className="field">
          <span>Total episodes</span>
          <input type="number" min={1} inputMode="numeric" placeholder="?" value={total} onChange={(e) => setTotal(e.target.value)} />
        </label>
      </div>

      {kind === 'weekly' && (
        <label className="field">
          <span>Next episode drops</span>
          <input type="datetime-local" value={nextAt} onChange={(e) => setNextAt(e.target.value)} />
          <small className="hint">
            Auto-filled when the site or AniList publishes it, and kept up to date. After it airs, it repeats weekly until a new date is found.
          </small>
        </label>
      )}

      <div className="row two">
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            {(Object.keys(STATUS_LABELS) as Status[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className={`fav-toggle ${fav ? 'on' : ''}`}>
          <input type="checkbox" checked={fav} onChange={(e) => setFav(e.target.checked)} />
          <span className="star">{fav ? '★' : '☆'}</span> Favorite
        </label>
      </div>

      {(notOut || notifyOn) && (
        <label className={`fav-toggle notify-toggle ${notifyOn ? 'on' : ''}`}>
          <input type="checkbox" checked={notifyOn} onChange={(e) => setNotify(e.target.checked)} />
          <span aria-hidden>{notifyOn ? '🔔' : '🔕'}</span>
          {notOut ? 'Not out yet — notify me when it is' : 'Notify me when it’s out'}
        </label>
      )}

      <label className="field">
        <span>Notes <em className="muted">(optional)</em></span>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Left off at 12:30" />
      </label>

      {err && <p className="error-text">{err}</p>}

      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        {/* Not disabled while fetching: leaving the link field starts a fetch, which used to swallow the click. */}
        <button
          className="btn primary"
          disabled={saving || queued}
          onClick={(e) => {
            if (!fetching) return
            e.preventDefault()
            setQueued(true)
          }}
        >
          {saving || queued ? 'Saving…' : initial ? 'Save changes' : 'Add to watchlist'}
        </button>
      </div>
    </form>
  )
}
