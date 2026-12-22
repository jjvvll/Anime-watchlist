import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, linksApi, type LinkInput, type SavedLink } from './api.ts'
import { refill } from './refill.ts'

const LINKS_SQL = `create table if not exists public.saved_links (
  id          uuid primary key default gen_random_uuid(),
  url         text not null,
  title       text not null,
  summary     text,
  image_url   text,
  site_name   text,
  category    text,
  notes       text,
  is_favorite boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists saved_links_created_idx on public.saved_links (created_at desc);
alter table public.saved_links enable row level security;
notify pgrst, 'reload schema';`

function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

export function Links({
  query,
  editing,
  setEditing,
}: {
  query: string
  /** Owned by the page, whose header has the "+ Save link" button. */
  editing: SavedLink | 'new' | null
  setEditing: (l: SavedLink | 'new' | null) => void
}) {
  const [links, setLinks] = useState<SavedLink[] | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState('')
  const [pickedCategory, setCategory] = useState<string>('all')
  const dialogRef = useRef<HTMLDialogElement>(null)

  const load = async () => {
    try {
      setLinks(await linksApi.list())
      setMissing(false)
      setError('')
    } catch (e) {
      if (e instanceof ApiError && e.message === 'LINKS_TABLE_MISSING') setMissing(true)
      else setError(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => {
    void load()
  }, [])

  useEffect(() => {
    if (editing) dialogRef.current?.showModal()
    else dialogRef.current?.close()
  }, [editing])

  const categories = useMemo(() => {
    const set = new Set<string>()
    for (const l of links ?? []) if (l.category) set.add(l.category)
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [links])
  // The last link of a category can be deleted or moved: fall back to all links.
  const category = categories.includes(pickedCategory) ? pickedCategory : 'all'

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (links ?? [])
      .filter((l) => category === 'all' || l.category === category)
      .filter((l) => !q || [l.title, l.summary, l.url, l.notes, l.category].some((s) => s?.toLowerCase().includes(q)))
  }, [links, query, category])

  const favorites = visible.filter((l) => l.is_favorite)
  const others = visible.filter((l) => !l.is_favorite)

  const patch = async (l: SavedLink, change: LinkInput) => {
    setLinks((xs) => xs?.map((x) => (x.id === l.id ? { ...x, ...change } : x)) ?? null)
    try {
      const saved = await linksApi.update(l.id, change)
      setLinks((xs) => xs?.map((x) => (x.id === l.id ? saved : x)) ?? null)
    } catch {
      void load()
    }
  }

  const remove = async (l: SavedLink) => {
    if (!confirm(`Remove "${l.title}"?`)) return
    setLinks((xs) => xs?.filter((x) => x.id !== l.id) ?? null)
    await linksApi.remove(l.id).catch(() => load())
  }

  const content = () => {
    if (missing)
      return (
        <div className="panel setup-inline">
          <h2>One more table needed</h2>
          <p>
            To save other links, run this once in Supabase → <strong>SQL Editor</strong>:
          </p>
          <pre className="sql">{LINKS_SQL}</pre>
          <div className="form-actions">
            <button className="btn ghost" onClick={() => navigator.clipboard.writeText(LINKS_SQL)}>
              Copy SQL
            </button>
            <button className="btn primary" onClick={() => void load()}>
              I ran it — continue
            </button>
          </div>
        </div>
      )
    if (error)
      return (
        <div className="empty">
          <p className="error-text">{error}</p>
          <button className="btn ghost" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )
    if (!links) return <p className="muted">Loading…</p>

    return (
      <>
        {categories.length > 0 && (
          <div className="chips link-cats">
            {['all', ...categories].map((c) => (
              <button key={c} className={`chip ${category === c ? 'on' : ''}`} onClick={() => setCategory(c)}>
                {c === 'all' ? 'All links' : c}{' '}
                <span className="count">{c === 'all' ? links.length : links.filter((l) => l.category === c).length}</span>
              </button>
            ))}
          </div>
        )}

        {links.length === 0 ? (
          <div className="empty">
            <p className="empty-title">No saved links yet</p>
            <p className="muted">Paste any link — a summary of what it is gets filled in automatically.</p>
            <button className="btn primary" onClick={() => setEditing('new')}>
              + Save your first link
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="empty">
            <p className="muted">Nothing matches.</p>
          </div>
        ) : (
          <>
            {favorites.length > 0 && (
              <section className="section favorites">
                <h2 className="section-title fav-title">
                  <span className="star">★</span> Favorite links <span className="count">{favorites.length}</span>
                </h2>
                <div className="link-list">
                  {favorites.map((l) => (
                    <LinkCard key={l.id} link={l} onPatch={patch} onEdit={setEditing} onDelete={remove} />
                  ))}
                </div>
              </section>
            )}
            {others.length > 0 && (
              <section className="section">
                <h2 className="section-title">
                  Saved links <span className="count">{others.length}</span>
                </h2>
                <div className="link-list">
                  {others.map((l) => (
                    <LinkCard key={l.id} link={l} onPatch={patch} onEdit={setEditing} onDelete={remove} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </>
    )
  }

  return (
    <>
      {content()}

      {/* Always on the page, also while links load or fail to load, so "+ Save link" can always open it. */}
      <dialog ref={dialogRef} className="dialog" onClose={() => setEditing(null)}>
        {editing && (
          <LinkForm
            key={editing === 'new' ? 'new' : editing.id}
            initial={editing === 'new' ? null : editing}
            categories={categories}
            onCancel={() => setEditing(null)}
            onSave={async (input) => {
              if (editing === 'new') {
                const created = await linksApi.create(input).catch((e) => {
                  if (e instanceof ApiError && e.message === 'LINKS_TABLE_MISSING') {
                    throw new Error('The links table is missing. Run the SQL shown on this page first.')
                  }
                  throw e
                })
                if (links && !error) setLinks((xs) => [created, ...(xs ?? [])])
                else void load()
              } else {
                const saved = await linksApi.update(editing.id, input)
                setLinks((xs) => xs?.map((x) => (x.id === saved.id ? saved : x)) ?? null)
              }
              setEditing(null)
            }}
          />
        )}
      </dialog>
    </>
  )
}

function LinkCard({
  link: l,
  onPatch,
  onEdit,
  onDelete,
}: {
  link: SavedLink
  onPatch: (l: SavedLink, c: LinkInput) => void
  onEdit: (l: SavedLink) => void
  onDelete: (l: SavedLink) => void
}) {
  const [brokenImg, setBrokenImg] = useState<string | null>(null)
  const showImg = l.image_url && brokenImg !== l.image_url
  return (
    <article className={`link-card ${l.is_favorite ? 'is-fav' : ''}`}>
      <a className="link-thumb" href={l.url} target="_blank" rel="noreferrer">
        {showImg ? (
          <img src={l.image_url!} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBrokenImg(l.image_url)} />
        ) : (
          <span className="link-letter">{(l.site_name || host(l.url) || '?').slice(0, 1).toUpperCase()}</span>
        )}
      </a>
      <div className="link-body">
        <div className="link-meta">
          <span>{l.site_name || host(l.url)}</span>
          {l.category && <span className="cat-tag">{l.category}</span>}
          {l.is_favorite && <span className="fav-mini">★ Favorite</span>}
        </div>
        <a className="link-title" href={l.url} target="_blank" rel="noreferrer" title={l.url}>
          {l.title}
        </a>
        {l.summary ? <p className="link-summary">{l.summary}</p> : <p className="link-summary muted">No summary found — add one with ✎.</p>}
        {l.notes && <p className="notes">📝 {l.notes}</p>}
      </div>
      <div className="link-actions">
        <button
          className={`icon-btn star-btn ${l.is_favorite ? 'on' : ''}`}
          onClick={() => onPatch(l, { is_favorite: !l.is_favorite })}
          title={l.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
          aria-pressed={l.is_favorite}
        >
          {l.is_favorite ? '★' : '☆'}
        </button>
        <button className="icon-btn" onClick={() => onEdit(l)} title="Edit">
          ✎
        </button>
        <button className="icon-btn danger" onClick={() => onDelete(l)} title="Delete">
          🗑
        </button>
      </div>
    </article>
  )
}

function LinkForm({
  initial,
  categories,
  onSave,
  onCancel,
}: {
  initial: SavedLink | null
  categories: string[]
  onSave: (l: LinkInput) => Promise<void>
  onCancel: () => void
}) {
  const [url, setUrl] = useState(initial?.url ?? '')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [summary, setSummary] = useState(initial?.summary ?? '')
  const [image, setImage] = useState(initial?.image_url ?? '')
  const [siteName, setSiteName] = useState(initial?.site_name ?? '')
  const [category, setCategory] = useState(initial?.category ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [fav, setFav] = useState(initial?.is_favorite ?? false)
  const [fetching, setFetching] = useState(false)
  const [msg, setMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const last = useRef(initial?.url ?? '')
  const request = useRef(0)
  // What the last fetch filled in, so another link can replace it without touching what you typed.
  const filled = useRef({ title: '', summary: '', image: '', site: initial?.site_name ?? '' })

  const autofill = async (link: string, force = false) => {
    const l = link.trim()
    if (!/^https?:\/\/\S+\.\S+/i.test(l) || (!force && l === last.current)) return
    last.current = l
    const id = ++request.current
    // The old message stays until the new one: removing it here would move the buttons mid-click.
    setFetching(true)
    try {
      const p = await linksApi.preview(l)
      if (id !== request.current) return // a newer link is being read
      const old = filled.current
      const next = { title: p.title ?? '', summary: p.summary ?? '', image: p.image_url ?? '', site: p.site_name ?? '' }
      filled.current = next
      setTitle((cur) => refill(cur, old.title, next.title, force))
      setSummary((cur) => refill(cur, old.summary, next.summary, force))
      setImage((cur) => refill(cur, old.image, next.image, force))
      setSiteName(next.site)
      setMsg(p.summary ? 'Summary fetched from the page — edit it if you like.' : "That page didn't describe itself — write a short summary below.")
    } catch (e) {
      if (id === request.current) setMsg(e instanceof Error ? e.message : 'Could not read that page')
    } finally {
      if (id === request.current) setFetching(false)
    }
  }

  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault()
        setSaving(true)
        setErr('')
        try {
          await onSave({ url, title, summary, image_url: image, site_name: siteName, category, notes, is_favorite: fav })
        } catch (e) {
          setErr(e instanceof Error ? e.message : 'Could not save')
          setSaving(false)
        }
      }}
    >
      <h2>{initial ? 'Edit link' : 'Save a link'}</h2>
      <label className="field">
        <span>Link</span>
        <div className="row">
          <input
            type="url"
            required
            autoFocus
            placeholder="https://…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text')
              setTimeout(() => void autofill(pasted), 0)
            }}
            onBlur={() => void autofill(url)}
          />
          <button type="button" className="btn ghost" disabled={fetching || !url} onClick={() => void autofill(url, true)}>
            {fetching ? 'Reading…' : 'Fetch'}
          </button>
        </div>
        {msg && <small className="hint">{msg}</small>}
      </label>
      <label className="field">
        <span>Title</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Filled in from the page" />
      </label>
      <label className="field">
        <span>Summary — what this link is for</span>
        <textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Filled in from the page" />
      </label>
      <div className="row two">
        <label className="field">
          <span>Category <em className="muted">(optional)</em></span>
          <input list="link-cats" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="e.g. Manga, Music, To read" />
          <datalist id="link-cats">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <label className={`fav-toggle ${fav ? 'on' : ''}`}>
          <input type="checkbox" checked={fav} onChange={(e) => setFav(e.target.checked)} />
          <span className="star">{fav ? '★' : '☆'}</span> Favorite
        </label>
      </div>
      <label className="field">
        <span>Image link <em className="muted">(optional)</em></span>
        <input type="url" value={image} onChange={(e) => setImage(e.target.value)} placeholder="Filled in from the page" />
      </label>
      <label className="field">
        <span>Notes <em className="muted">(optional)</em></span>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {err && <p className="error-text">{err}</p>}
      <div className="form-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        {/* Not disabled while the page is being read: leaving the link field starts that, which used to
            swallow the click. The server fills in whatever is still blank. */}
        <button className="btn primary" disabled={saving}>
          {saving ? 'Saving…' : initial ? 'Save changes' : 'Save link'}
        </button>
      </div>
    </form>
  )
}
