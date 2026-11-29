// Builds a link preview (title, summary, image, site name) from any web page.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'

export interface LinkPreview {
  title: string | null
  summary: string | null
  image_url: string | null
  site_name: string | null
}

export async function fetchPreview(raw: string): Promise<LinkPreview> {
  const target = new URL(raw)
  const empty: LinkPreview = { title: null, summary: null, image_url: null, site_name: target.hostname.replace(/^www\./, '') }

  // YouTube pages are huge and script-rendered; their oEmbed endpoint gives a clean title + thumbnail.
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(target.hostname)) {
    const yt = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(raw)}`, {
      signal: AbortSignal.timeout(8000),
    }).catch(() => null)
    if (yt?.ok) {
      const j = (await yt.json()) as { title?: string; author_name?: string; thumbnail_url?: string }
      return {
        title: j.title ?? null,
        summary: j.author_name ? `YouTube video by ${j.author_name}.` : 'YouTube video.',
        image_url: j.thumbnail_url ?? null,
        site_name: 'YouTube',
      }
    }
  }

  const r = await fetch(target, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en' },
    redirect: 'follow',
    signal: AbortSignal.timeout(12000),
  }).catch(() => null)
  if (!r || !r.ok) return empty
  if (!(r.headers.get('content-type') ?? '').includes('html')) {
    return { ...empty, title: decodeURIComponent(target.pathname.split('/').pop() || target.hostname), summary: `File (${r.headers.get('content-type') ?? 'unknown type'}).` }
  }

  const html = (await r.text()).slice(0, 1_500_000)
  const meta = (...names: string[]) => {
    for (const n of names) {
      const tag =
        html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${n}["'][^>]*>`, 'i'))?.[0] ?? null
      const v = tag?.match(/content=(["'])(.*?)\1/i)?.[2]?.trim()
      if (v) return decode(v)
    }
    return null
  }

  const title = meta('og:title', 'twitter:title') ?? clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '') ?? null
  let summary = meta('og:description', 'description', 'twitter:description')
  // No description tag: use the first real paragraph of the page instead.
  if (!summary || summary.length < 40) {
    const body = html.replace(/<(script|style|noscript|nav|header|footer|svg)[\s\S]*?<\/\1>/gi, ' ')
    for (const m of body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)) {
      const text = clean(m[1])
      if (text && text.length >= 80) {
        summary = text
        break
      }
    }
  }
  if (summary && summary.length > 400) summary = summary.slice(0, 397).replace(/\s+\S*$/, '') + '…'

  let image = meta('og:image', 'twitter:image', 'twitter:image:src')
  if (image) {
    try {
      image = new URL(image, r.url).href
    } catch {
      image = null
    }
  }

  return {
    title: title || empty.title,
    summary: summary || null,
    image_url: image,
    site_name: meta('og:site_name', 'application-name') ?? empty.site_name,
  }
}

function clean(s: string) {
  const t = decode(s.replace(/<sup[\s\S]*?<\/sup>/gi, '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?)\]'’])/g, '$1')
    .replace(/([([])\s+/g, '$1')
    .trim()
  return t || null
}

function decode(s: string) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
}
