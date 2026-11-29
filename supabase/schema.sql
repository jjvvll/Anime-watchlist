-- Run this in Supabase: Dashboard → SQL Editor → New query → paste → Run.
-- Safe to run again at any time: it only adds what's missing and keeps your data.

create table if not exists public.anime_watchlist (
  id            uuid primary key default gen_random_uuid(),
  title         text not null,
  url           text not null,
  thumbnail_url text,
  is_favorite   boolean not null default false,
  status        text not null default 'plan'
                check (status in ('plan', 'watching', 'completed', 'dropped')),
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Progress: which season / episode you're on, and how many episodes it has.
alter table public.anime_watchlist add column if not exists season         integer check (season is null or season > 0);
alter table public.anime_watchlist add column if not exists episode        integer check (episode is null or episode >= 0);
alter table public.anime_watchlist add column if not exists total_episodes integer check (total_episodes is null or total_episodes > 0);

-- Weekly (still airing) vs series (already finished / older anime you're catching up on).
alter table public.anime_watchlist add column if not exists kind text not null default 'series'
  check (kind in ('weekly', 'series'));

-- Archive: weeklies you've finished go here.
alter table public.anime_watchlist add column if not exists archived    boolean not null default false;
alter table public.anime_watchlist add column if not exists archived_at timestamptz;

-- Airing schedule for weeklies (filled automatically from the site / AniList, or typed in).
alter table public.anime_watchlist add column if not exists next_episode_at   timestamptz;
alter table public.anime_watchlist add column if not exists airing_status     text
  check (airing_status is null or airing_status in ('airing', 'finished', 'upcoming'));
alter table public.anime_watchlist add column if not exists anilist_id        integer;
alter table public.anime_watchlist add column if not exists airing_checked_at timestamptz;

-- Newest episode out on the site (subbed), so the app can show what you haven't watched yet.
alter table public.anime_watchlist add column if not exists latest_episode integer;

-- Your own order for the Watching list (Rearrange); empty = newest first.
alter table public.anime_watchlist add column if not exists position double precision;

-- Release alerts for anime that are listed but not watchable yet (a movie in cinemas, an announced season).
alter table public.anime_watchlist add column if not exists notify_release boolean not null default false;
alter table public.anime_watchlist add column if not exists released_at    timestamptz;  -- when it became watchable
alter table public.anime_watchlist add column if not exists notified_at    timestamptz;  -- when the desktop alert went out

-- All seasons of the show (from the site), so one card can follow the show season by season.
alter table public.anime_watchlist add column if not exists seasons jsonb;

create index if not exists anime_watchlist_created_idx on public.anime_watchlist (created_at desc);
create index if not exists anime_watchlist_kind_idx    on public.anime_watchlist (kind, archived);

-- Row Level Security ON with no policies: the public/anon key can read nothing.
-- The app talks to Supabase only from its local server using the secret key, which bypasses RLS.
alter table public.anime_watchlist enable row level security;

-- Other saved links: anything that isn't an anime (articles, videos, manga, tools…).
create table if not exists public.saved_links (
  id          uuid primary key default gen_random_uuid(),
  url         text not null,
  title       text not null,
  summary     text,          -- auto-filled from the page's description / first paragraph
  image_url   text,
  site_name   text,
  category    text,          -- optional label, e.g. "Manga", "Music", "To read"
  notes       text,
  is_favorite boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists saved_links_created_idx on public.saved_links (created_at desc);
alter table public.saved_links enable row level security;

-- Make the API see the new columns right away.
notify pgrst, 'reload schema';
