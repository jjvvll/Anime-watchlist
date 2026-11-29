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

async function report(tabId, url, title, dryRun = false) {
  try {
    const r = await callApi('/progress', { url, title, dryRun })
    const at = Date.now()
    const state = r.matched
      ? {
          kind: 'tracked', anime: r.matched, episode: r.episode ?? r.matched.episode, changed: r.changed,
          switchedSeason: !!r.switchedSeason, finale: !!r.finale, nextSeason: r.nextSeason ?? null, url, title, at,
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
    } else if (msg.type === 'move') {
      // From the popup: save this page now instead of waiting for the 10-second check.
      sendResponse(await report(msg.tabId, msg.url, msg.title))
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
