// Runs on Anikoto / Re:ANIME pages. Both sites change the address when you switch episodes
// without reloading the page, so we check the address every couple of seconds.

const DWELL_MS = 10_000 // stay on an episode this long before it counts (skips quick clicks)
const CHECK_MS = 2_000

let lastSeen = ''
let lastReported = ''
let seenAt = 0

function isWatchPage() {
  return /\/watch\//.test(location.pathname)
}

async function check() {
  if (!isWatchPage()) return
  const url = location.href
  if (url !== lastSeen) {
    lastSeen = url
    seenAt = Date.now()
    return
  }
  // Include the title in the key: Re:ANIME "?ep=latest" pages say the episode only in the title.
  const key = `${url}|${document.title}`
  if (key === lastReported || Date.now() - seenAt < DWELL_MS) return
  lastReported = key
  try {
    await chrome.runtime.sendMessage({ type: 'progress', url, title: document.title })
  } catch {
    // Extension was reloaded or updated; this page needs a refresh to reconnect.
  }
}

setInterval(check, CHECK_MS)
check()
