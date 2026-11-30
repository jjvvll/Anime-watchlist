// Runs inside the video player frame (FlixCloud, used by Re:ANIME). When you've watched almost all
// of the video, it tells the extension, which marks a movie as finished. The page around the player
// is the one the watchlist knows about; the extension looks that up from the tab.

const DONE_AT = 0.9 // 90% in: the rest is usually credits
const CHECK_MS = 5_000

let reportedFor = ''

function check() {
  const v = document.querySelector('video')
  if (!v || !Number.isFinite(v.duration) || v.duration < 60) return
  const key = `${v.currentSrc}|${Math.round(v.duration)}`
  if (key === reportedFor) return
  if (v.ended || v.currentTime / v.duration >= DONE_AT) {
    reportedFor = key
    chrome.runtime.sendMessage({ type: 'watched' }).catch(() => {
      // Extension was reloaded; this page needs a refresh to reconnect.
    })
  }
}

setInterval(check, CHECK_MS)
