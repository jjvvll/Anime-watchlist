/**
 * The new value of an auto-filled form field once a link has been read. Text you typed stays; an empty
 * field, or one still holding what the previous link filled in, takes the new value.
 */
export function refill(current: string, previous: string, found: string, force: boolean) {
  if (force) return found || current
  return !current.trim() || current === previous ? found : current
}
