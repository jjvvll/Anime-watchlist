const WEEK = 7 * 24 * 3600_000
const DAY = 24 * 3600_000

/**
 * The next time a new episode drops. If the saved date has passed, assume the usual weekly
 * schedule and roll it forward — the server re-checks the real date in the background.
 */
export function nextDrop(iso: string | null, now = Date.now()): Date | null {
  if (!iso) return null
  let t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  // Keep "today's" episode visible for 3 hours after it airs.
  while (t + 3 * 3600_000 < now) t += WEEK
  return new Date(t)
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' })
const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

export function describeDrop(d: Date, now = new Date()) {
  const days = Math.round((startOfDay(d) - startOfDay(now)) / DAY)
  const at = time.format(d)
  const aired = d.getTime() <= now.getTime()
  let when: string
  if (days < 0) when = `Out yesterday · ${at}` // aired late last night
  else if (days === 0) when = aired ? `Out today · ${at}` : `Today · ${at}`
  else if (days === 1) when = `Tomorrow · ${at}`
  else if (days < 7) when = `${weekday.format(d)} · ${at}`
  else when = `${shortDate.format(d)} · ${at}`
  return {
    when,
    every: `Every ${weekday.format(d)}`,
    soon: days <= 1,
    today: days === 0,
    full: `${shortDate.format(d)}, ${at}`,
  }
}

/** ISO → value for <input type="datetime-local"> in local time. */
export function toLocalInput(iso: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function fromLocalInput(v: string) {
  if (!v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}
