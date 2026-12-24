// Talks to your local watchlist server. Holds no state in variables: settings live in
// chrome.storage.local and per-tab status in chrome.storage.session.

const DEFAULT_SERVER = 'http://127.0.0.1:5173'

async function settings() {
  const { server = DEFAULT_SERVER, password = '' } = await chrome.storage.local.get(['server', 'password'])
  return { server: server.replace(/\/+$/, ''), password }
}

async function callApi(path, body) {
  const { server, password } = await settings()
  let res
  try {
    res = await fetch(`${server}/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Watchlist-Password': password },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('offline')
  }
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) throw new Error('password')
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

async function setBadge(tabId, state) {
  const styles = {
    tracked: ['#4cc38a', state.episode != null ? String(state.episode).slice(0, 4) : '✓'],
    missing: ['#8b7bff', '+'],
    sibling: ['#f5c04a', '↷'],
    notout: ['#6b7280', '…'],
    error: ['#ff6b7a', '!'],
  }
  const [color, text] = styles[state.kind] ?? ['#000', '']
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color })
    await chrome.action.setBadgeText({ tabId, text })
  } catch {
    // tab closed
  }
}

async function saveTabState(tabId, state) {
  await chrome.storage.session.set({ [`tab:${tabId}`]: state })
  await setBadge(tabId, state)
}

async function report(tabId, url, title, dryRun = false, finish = false) {
  try {
    const r = await callApi('/progress', { url, title, dryRun, finish })
    const at = Date.now()
    const state = r.notOut
      ? { kind: 'notout', anime: r.matched, url, title, at }
      : r.matched
      ? {
          kind: 'tracked', anime: r.matched, episode: r.episode ?? r.matched.episode, changed: r.changed,
          switchedSeason: !!r.switchedSeason, finale: !!r.finale, movie: r.matched.total_episodes === 1,
          nextSeason: r.nextSeason ?? null, upcomingSeason: r.upcomingSeason ?? null, url, title, at,
        }
      : r.sibling
        ? { kind: 'sibling', anime: r.sibling, episode: r.episode, url, title, at }
        : { kind: 'missing', episode: r.episode, url, title, at }
    if (tabId != null) await saveTabState(tabId, state)
    return state
  } catch (e) {
    const state = { kind: 'error', error: e.message, url, title, at: Date.now() }
    if (tabId != null) await saveTabState(tabId, state)
    return state
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  ;(async () => {
    if (msg.type === 'progress') {
      sendResponse(await report(sender.tab?.id, msg.url, msg.title))
    } else if (msg.type === 'check-releases') {
      sendResponse(await checkReleases())
    } else if (msg.type === 'move') {
      // From the popup: save this page now instead of waiting for the 10-second check.
      sendResponse(await report(msg.tabId, msg.url, msg.title))
    } else if (msg.type === 'watched') {
      // From the player frame: you've watched ~90% of the video. The tab holds the anime's page.
      const tab = sender.tab
      sendResponse(tab?.url ? await report(tab.id, tab.url, tab.title, false, true) : null)
    } else if (msg.type === 'finish') {
      // From the popup: you finished the movie.
      sendResponse(await report(msg.tabId, msg.url, msg.title, false, true))
    } else if (msg.type === 'status') {
      // From the popup: re-check without changing anything.
      sendResponse(await report(msg.tabId, msg.url, msg.title, true))
    } else if (msg.type === 'add') {
      try {
        const anime = await callApi('/quick-add', { url: msg.url, title: msg.title })
        const state = { kind: 'tracked', anime, episode: anime.episode, changed: true, url: msg.url, title: msg.title, at: Date.now() }
        await saveTabState(msg.tabId, state)
        sendResponse(state)
      } catch (e) {
        sendResponse({ kind: 'error', error: e.message })
      }
    } else {
      sendResponse(null)
    }
  })()
  return true // keep the channel open for the async response
})

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await chrome.storage.session.remove(`tab:${tabId}`)
})

// ---------- Release alerts ----------
// Every hour the watchlist server re-checks the anime you're waiting for (a movie still in cinemas, an
// announced season). Each one that has become watchable comes back once, and gets a desktop notification.

const RELEASE_ALARM = 'check-releases'

async function ensureAlarm() {
  const existing = await chrome.alarms.get(RELEASE_ALARM)
  if (!existing) await chrome.alarms.create(RELEASE_ALARM, { delayInMinutes: 1, periodInMinutes: 60 })
}
chrome.runtime.onInstalled.addListener(() => { void ensureAlarm() })
chrome.runtime.onStartup.addListener(() => { void ensureAlarm() })

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === RELEASE_ALARM) await checkReleases()
})

async function checkReleases() {
  try {
    const { released = [] } = await callApi('/releases/check', {})
    for (const a of released) {
      // Remember where each notification leads; the worker may sleep before it is clicked.
      await chrome.storage.local.set({ [`release:${a.id}`]: a.url })
      await chrome.notifications.create(`release:${a.id}`, {
        type: 'basic',
        iconUrl: await iconUrl(),
        title: 'Now available',
        message: a.title,
        contextMessage: 'Click to watch',
        priority: 2,
      })
    }
    await chrome.storage.local.set({ lastReleaseCheck: { at: Date.now(), found: released.length } })
    return { ok: true, found: released.length }
  } catch (e) {
    await chrome.storage.local.set({ lastReleaseCheck: { at: Date.now(), error: e.message } })
    return { ok: false, error: e.message }
  }
}

chrome.notifications.onClicked.addListener(async (id) => {
  if (!id.startsWith('release:')) return
  const key = id
  const { [key]: url } = await chrome.storage.local.get(key)
  if (url) await chrome.tabs.create({ url })
  await chrome.notifications.clear(id)
  await chrome.storage.local.remove(key)
})

// The notification icon is drawn at run time (a lime note on the app's dark tile), so no image file is needed.
async function iconUrl() {
  const c = new OffscreenCanvas(128, 128)
  const g = c.getContext('2d')
  g.fillStyle = '#0f0f0f'
  g.beginPath()
  g.roundRect(0, 0, 128, 128, 28)
  g.fill()
  g.fillStyle = '#dafa9c'
  g.font = 'bold 84px sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText('♪', 64, 70)
  const blob = await c.convertToBlob({ type: 'image/png' })
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return `data:image/png;base64,${btoa(bin)}`
}
