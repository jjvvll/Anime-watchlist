# Watchlist

Personal anime watchlist backed by Supabase. Paste a link from Anikoto or Re:ANIME and the title and thumbnail fill in for you.

## Setup (once)

1. Create `.env` in this folder (see `.env.example`):

   ```
   SUPABASE_URL=https://<your-ref>.supabase.co
   SUPABASE_SECRET_KEY=sb_secret_...
   SITE_PASSWORD=<password for the login screen>
   AUTH_SECRET=<optional random string for signing the login cookie>
   ```

2. In Supabase → **SQL Editor**, run `supabase/schema.sql`. (If you skip this, the app shows you the SQL to run.)

3. Run `npm install`, then `npm run dev`, and open http://127.0.0.1:5173

## Features

- **Add anime**: link, title and thumbnail link. Pasting a link fetches the title and poster automatically. If a site has no poster, paste any image URL into the thumbnail field.
- **Favorites**: click ☆ on a card (or tick *Favorite* in the form). Favorites get their own gold section at the top, a gold border and a ★ FAVORITE ribbon.
- **Status**: Plan to watch / Watching / Completed / Dropped, with filter chips and search.
- Click a poster or title to open the anime in a new tab.

## How it works

- The `.env` values are read only by the local Vite server (`server/api.ts`). They are not `VITE_`-prefixed, so they never go into the browser bundle.
- The browser only calls `/api/*`, which is protected by `SITE_PASSWORD` (HttpOnly cookie, 90 days).
- The table has Row Level Security on with no policies, so the public anon key can't read it. Only the secret key, used server-side, can.
- Thumbnail auto-fetch reads the page's `og:image` tag, so it also works on most other sites.

`npm run build && npm run preview` serves an optimised build on http://127.0.0.1:4173, with the same API.

## Auto-tracking extension (Chrome / Edge / Brave)

The `extension/` folder saves the episode you're on while you watch on Anikoto or Re:ANIME.

1. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `extension` folder.
3. Click the extension's icon, open **Settings**, enter your `SITE_PASSWORD`, then click **Save**.

Keep `npm run dev` running. After about 10 seconds on an episode, the extension updates that anime's episode and link. The icon badge shows the episode number, **+** if the anime isn't in your list (the popup can add it), or **!** if the watchlist can't be reached.

## Other saved links

The **Other links** tab saves any link. The title, image and a short summary are read from the page (its description, or its first paragraph). You can add an optional category and mark favorites.

## Seasons

Each card follows the whole show. The app reads the show's season list from Anikoto (its season bar) or Re:ANIME (its page data), and checks which seasons are actually out. Announced seasons are marked *not out yet*: a card is never moved to one, and it isn't offered as the next season until it can be watched.

- **Season picker** on the card: shows every season, and picking one moves the card there.
- **▶ Season done — start …** appears once you reach the last episode or set the status to Completed. Movies, OVAs and specials are skipped when working out the next season.
- **With the extension:** open the next season on the site and keep watching, and the card moves to that season by itself. If you reach the final episode and there's no next season, it's marked Completed.

## Deploying to Vercel

The API runs as one Vercel function (`api/handler.js`, built from `server/` into `server-dist/` by `npm run build`). `vercel.json` sends every `/api/*` request to it.

1. In Vercel, open the project → **Settings → Environment Variables** and add the same values as `.env.local`: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SITE_PASSWORD` and `AUTH_SECRET`.
2. Push to GitHub, or redeploy. Vercel runs `npm run build` and serves `dist/`.
3. To use the extension with the online site, put your `https://…vercel.app` address in its **Settings**.

Local development is unchanged: `npm run dev` still serves the API itself.

## Discover (MyAnimeList)

Needs `MAL_CLIENT_ID` in `.env.local` and in Vercel's Environment Variables. Only the Client ID is used, not the secret.

- **This season:** MAL's ranking for the current season, highest score first. Use ‹ › to change season, and the checkbox to include shows continuing from earlier seasons.
- **For you:** gathers MAL's "fans also liked" recommendations for every anime in your list. Your favorites count double and dropped shows are ignored. Suggestions are ranked by how many of your shows point to them, then by score, and anything you already have is left out.
- **+ Add:** finds the anime's watch page on Re:ANIME (matched by MAL ID) or Anikoto (matched by title), and adds it as *Plan to watch* with everything filled in.

## Release alerts

For anime the sites list but that can't be watched yet, such as a movie still in cinemas or an announced season.

- Add it like any other anime (a Re:ANIME `/anime/…` info-page link works too). If nothing can be played yet, the card shows **Not out yet** and **🔔 Notify me when it's out** is turned on. You can switch it off on the card or in the form.
- The app re-checks waiting cards every couple of hours whenever it's open. When one becomes watchable, a **Now available** banner appears with **Watch now** and **Dismiss**, and the card shows **Just released**.
- The extension also checks every hour in the background and shows a desktop notification. Clicking it opens the episode. This needs Chrome running and your watchlist server reachable (`npm run dev`, or your Vercel address in the extension's Settings). The popup has a **Check now** button.
- **Waiting filter:** everything that's listed but not out yet. When you press **Completed all seasons**, the app checks the show's whole list (seasons and movies) and adds anything unreleased as a Waiting card with its alert on. Shows you've finished are also re-checked about once a week. Nothing is added for a show you're still in the middle of. On any card, the season dropdown has **⏳ Find seasons / movies not out yet**, and Completed cards also show a **⏳ Check for unreleased** button.
