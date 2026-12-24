import type { SeasonEntry } from './seasons.ts'

export type Status = 'plan' | 'watching' | 'completed' | 'dropped'
export type Kind = 'weekly' | 'series'
export type AiringStatus = 'airing' | 'finished' | 'upcoming'

export interface Anime {
  id: string
  title: string
  url: string
  thumbnail_url: string | null
  is_favorite: boolean
  status: Status
  notes: string | null
  season: number | null
  episode: number | null
  total_episodes: number | null
  kind: Kind
  archived: boolean
  archived_at: string | null
  next_episode_at: string | null
  airing_status: AiringStatus | null
  anilist_id: number | null
  seasons: SeasonEntry[] | null
  latest_episode: number | null
  position: number | null
  notify_release: boolean
  released_at: string | null
  notified_at: string | null
  created_at: string
  updated_at: string
}

/** A season or movie of a show that's listed but not watchable yet. */
export interface Upcoming {
  label: string
  title: string | null
  url: string
  card_id: string | null
}

export type AnimeInput = Partial<
  Pick<
    Anime,
    | 'title' | 'url' | 'thumbnail_url' | 'is_favorite' | 'status' | 'notes' | 'season' | 'episode'
    | 'total_episodes' | 'kind' | 'archived' | 'next_episode_at' | 'airing_status' | 'anilist_id' | 'latest_episode'
    | 'notify_release'
  >
>

export interface Metadata {
  title: string | null
  thumbnail: string | null
  season: number | null
  episode: number | null
  kind: Kind | null
  airing_status: AiringStatus | null
  next_episode_at: string | null
  total_episodes: number | null
  anilist_id: number | null
  latest_episode: number | null
  seasons: SeasonEntry[]
}

export const STATUS_LABELS: Record<Status, string> = {
  plan: 'Plan to watch',
  watching: 'Watching',
  completed: 'Completed',
  dropped: 'Dropped',
}

export class ApiError extends Error {
  status: number
  data: Record<string, unknown>
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.data = data
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
    credentials: 'same-origin',
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`, body)
  return body as T
}

// The page asks for this when it opens and whenever you return to the tab; overlapping asks share one answer.
let refreshing: Promise<Anime[]> | null = null

export const api = {
  session: () => call<{ authed: boolean; passwordRequired: boolean; configured: boolean }>('/session'),
  login: (password: string) => call('/login', { method: 'POST', body: JSON.stringify({ password }) }),
  logout: () => call('/logout', { method: 'POST' }),
  list: () => call<Anime[]>('/anime'),
  refreshAiring: () =>
    (refreshing ??= call<Anime[]>('/refresh-airing', { method: 'POST' }).finally(() => {
      refreshing = null
    })),
  create: (a: AnimeInput) => call<Anime>('/anime', { method: 'POST', body: JSON.stringify(a) }),
  update: (id: string, a: AnimeInput) =>
    call<Anime>(`/anime/${id}`, { method: 'PATCH', body: JSON.stringify(a) }),
  remove: (id: string) => call(`/anime/${id}`, { method: 'DELETE' }),
  reorder: (ids: string[]) => call<{ ok: true }>('/anime/reorder', { method: 'POST', body: JSON.stringify({ ids }) }),
  schedule: (url: string) => call<Anime & { already?: boolean }>('/anime/schedule', { method: 'POST', body: JSON.stringify({ url }) }),
  completeAll: (id: string) => call<Anime & { upcoming?: Upcoming[] }>(`/anime/${id}/complete-all`, { method: 'POST' }),
  upcoming: (id: string) =>
    call<{ upcoming: Upcoming[] }>(`/anime/${id}/upcoming`, { method: 'POST', body: JSON.stringify({ add: true }) }),
  switchSeason: (id: string, url: string) =>
    call<Anime>(`/anime/${id}/switch-season`, { method: 'POST', body: JSON.stringify({ url }) }),
  metadata: (url: string) => call<Metadata>(`/metadata?url=${encodeURIComponent(url)}`),
}

export function siteName(url: string) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '')
    if (host.includes('anikoto')) return 'Anikoto'
    if (host.includes('reanime')) return 'Re:ANIME'
    return host
  } catch {
    return ''
  }
}

// ---- Other saved links ----
export interface SavedLink {
  id: string
  url: string
  title: string
  summary: string | null
  image_url: string | null
  site_name: string | null
  category: string | null
  notes: string | null
  is_favorite: boolean
  created_at: string
  updated_at: string
}
export type LinkInput = Partial<Pick<SavedLink, 'url' | 'title' | 'summary' | 'image_url' | 'site_name' | 'category' | 'notes' | 'is_favorite'>>
export interface LinkPreview {
  title: string | null
  summary: string | null
  image_url: string | null
  site_name: string | null
}

export const linksApi = {
  list: () => call<SavedLink[]>('/links'),
  create: (l: LinkInput) => call<SavedLink>('/links', { method: 'POST', body: JSON.stringify(l) }),
  update: (id: string, l: LinkInput) => call<SavedLink>(`/links/${id}`, { method: 'PATCH', body: JSON.stringify(l) }),
  remove: (id: string) => call(`/links/${id}`, { method: 'DELETE' }),
  preview: (url: string) => call<LinkPreview>(`/link-preview?url=${encodeURIComponent(url)}`),
}

// ---- Discover (MyAnimeList) ----
export interface MalAnime {
  id: number
  title: string
  title_en: string | null
  picture: string | null
  mean: number | null
  users: number | null
  media_type: string | null
  status: string | null
  episodes: number | null
  season: { year: number; season: string } | null
  genres: string[]
  synopsis: string | null
  rank: number | null
  url: string
  in_list?: boolean
  because?: string[]
  because_count?: number
}
export interface SeasonResult {
  year: number
  season: string
  current: { year: number; season: string }
  items: MalAnime[]
}

export const discoverApi = {
  season: (year?: number, season?: string) =>
    call<SeasonResult>(`/discover/season${year && season ? `?year=${year}&season=${season}` : ''}`),
  forYou: () => call<{ based_on: number; total: number; items: MalAnime[] }>('/discover/for-you'),
  add: (a: MalAnime) =>
    call<Anime>('/discover/add', { method: 'POST', body: JSON.stringify({ mal_id: a.id, title: a.title, title_en: a.title_en }) }),
}
