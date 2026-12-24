const DEFAULT_SERVER = 'http://127.0.0.1:5173'
const statusEl = document.getElementById('status')

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

function progressText(anime, episode) {
  const parts = []
  if (anime.season) parts.push(`Season ${anime.season}`)
  const ep = episode ?? anime.episode
  if (ep != null) parts.push(`Episode ${ep}${anime.total_episodes ? ` / ${anime.total_episodes}` : ''}`)
  return parts.join(' · ') || 'No episode yet'
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab
}

function render(state, tab) {
  statusEl.replaceChildren()
  const onSite = tab?.url && /anikoto|reanime/i.test(new URL(tab.url).hostname)

  if (!onSite) {
    statusEl.append(
      el('p', { textContent: 'Open an anime on Anikoto or Re:ANIME and your episode is saved automatically.' }),
    )
    return
  }
  if (!/\/watch\//.test(new URL(tab.url).pathname)) {
    statusEl.append(el('p', { className: 'muted', textContent: 'Open an anime to start tracking.' }))
    return
  }

  if (state?.kind === 'notout') {
    statusEl.append(
      el('p', { textContent: "This one isn't out yet." }),
      el('p', { className: 'muted', textContent: state.anime ? "It's in your watchlist; tracking starts once it's released." : 'Your card stays on the season you were watching.' }),
    )
    return
  }

  if (state?.kind === 'tracked') {
    const a = state.anime
    statusEl.append(
      el('div', { className: 'row' },
        a.thumbnail_url ? el('img', { src: a.thumbnail_url, alt: '', referrerPolicy: 'no-referrer' }) : '',
        el('div', {},
          el('p', { className: 'ok', textContent: state.switchedSeason ? '✓ Moved to this season' : '✓ Tracking' }),
          el('p', { className: 'title', textContent: a.title }),
          el('p', { className: 'muted', textContent: progressText(a, state.episode) }),
        ),
      ),
    )
    if (state.finale && state.nextSeason) {
      statusEl.append(el('p', { className: 'next', textContent: `🎉 Last episode — marked as completed. Next up: ${state.nextSeason.label}; open it and the card follows.` }))
    } else if (state.finale) {
      const soon = state.upcomingSeason ? ` ${state.upcomingSeason.label} isn't out yet.` : ''
      statusEl.append(el('p', { className: 'next', textContent: `🎉 Last episode — marked as completed.${soon}` }))
    } else if (state.movie && a.status !== 'completed') {
      // Movies aren't completed just by opening them; you say when you're done.
      const btn = el('button', { textContent: '✓ Mark as finished', className: 'primary' })
      btn.addEventListener('click', async () => {
        btn.disabled = true
        btn.textContent = 'Saving…'
        const result = await chrome.runtime.sendMessage({ type: 'finish', tabId: tab.id, url: tab.url, title: tab.title })
        render(result, tab)
      })
      statusEl.append(btn)
    }
    return
  }

  if (state?.kind === 'sibling') {
    statusEl.append(
      el('p', { className: 'ok', textContent: '↷ Another season of a show you track' }),
      el('p', { className: 'title', textContent: state.anime.title }),
      el('p', { className: 'muted', textContent: 'Keep watching (about 10 seconds) and that card moves to this season automatically.' }),
    )
    const btn = el('button', { textContent: 'Move card here now', className: 'primary' })
    btn.addEventListener('click', async () => {
      btn.disabled = true
      btn.textContent = 'Moving…'
      const result = await chrome.runtime.sendMessage({ type: 'move', tabId: tab.id, url: tab.url, title: tab.title })
      render(result, tab)
    })
    statusEl.append(btn)
    return
  }

  if (state?.kind === 'missing') {
    const btn = el('button', { textContent: '+ Add to watchlist', className: 'primary' })
    btn.addEventListener('click', async () => {
      btn.disabled = true
      btn.textContent = 'Adding…'
      const result = await chrome.runtime.sendMessage({ type: 'add', tabId: tab.id, url: tab.url, title: tab.title })
      render(result, tab)
    })
    statusEl.append(
      el('p', { textContent: "This anime isn't in your watchlist yet." }),
      el('p', { className: 'muted', textContent: 'Add it to start tracking your episodes.' }),
      btn,
    )
    return
  }

  const reasons = {
    offline: "Can't reach your watchlist. Is `npm run dev` running?",
    password: 'Wrong or missing password — set it in Settings below.',
  }
  statusEl.append(el('p', { className: 'err', textContent: reasons[state?.error] ?? `Error: ${state?.error ?? 'unknown'}` }))
  if (state?.error === 'password') document.getElementById('settings-box').open = true
}

async function refresh() {
  const tab = await activeTab()
  if (!tab?.url || !/anikoto|reanime/i.test(tab.url)) return render(null, tab)
  const state = await chrome.runtime.sendMessage({ type: 'status', tabId: tab.id, url: tab.url, title: tab.title })
  render(state, tab)
}

async function showReleaseStatus() {
  const { lastReleaseCheck: c } = await chrome.storage.local.get('lastReleaseCheck')
  const el = document.getElementById('release-status')
  if (!c) return
  const when = new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  el.textContent = c.error
    ? `Last check at ${when} failed: ${c.error === 'offline' ? "can't reach your watchlist" : c.error === 'password' ? 'wrong password' : c.error}`
    : `Last checked at ${when} · ${c.found ? `${c.found} new release${c.found > 1 ? 's' : ''}` : 'nothing new yet'}`
}

document.getElementById('check-releases').addEventListener('click', async (e) => {
  const btn = e.currentTarget
  btn.disabled = true
  btn.textContent = 'Checking…'
  await chrome.runtime.sendMessage({ type: 'check-releases' })
  await showReleaseStatus()
  btn.disabled = false
  btn.textContent = 'Check now'
})

async function init() {
  const { server = DEFAULT_SERVER, password = '' } = await chrome.storage.local.get(['server', 'password'])
  document.getElementById('server').value = server
  document.getElementById('password').value = password
  if (!password) document.getElementById('settings-box').open = true

  document.getElementById('open').addEventListener('click', async (e) => {
    e.preventDefault()
    const { server: s = DEFAULT_SERVER } = await chrome.storage.local.get('server')
    await chrome.tabs.create({ url: s })
  })

  document.getElementById('settings').addEventListener('submit', async (e) => {
    e.preventDefault()
    await chrome.storage.local.set({
      server: document.getElementById('server').value.trim() || DEFAULT_SERVER,
      password: document.getElementById('password').value,
    })
    document.getElementById('saved').hidden = false
    await refresh()
  })

  await refresh()
}

void showReleaseStatus()
init()
