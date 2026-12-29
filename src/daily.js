// One shared game a day. days.js lists, for each day, which seed to use and the computer's time on it.
import { DAYS } from './days.js'

export const ROTA = ['nyc', 'ch', 'ie']
const DAY = 864e5, FIRST = Date.UTC(2026, 11, 28)

/** The player's own calendar date, so the game changes at their midnight. */
export const dayNumber = (now = new Date()) => Math.max(1, Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - FIRST) / DAY) + 1)
export const minutesLeft = (now = new Date()) => Math.ceil((new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1) - now) / 6e4)
export const mapOf = (n) => ROTA[(n - 1) % ROTA.length]
export const seedOf = (n, k) => `daily-${n}-${k}`
/** The schedule starts over when it runs out. */
export function dailyGame(n) {
  const i = (n - 1) % DAYS.length, [k, par] = DAYS[i]
  return { map: mapOf(i + 1), level: 'normal', seed: seedOf(i + 1, k), daily: n, par }
}
/** Days in a row with the hider found, up to today, or up to yesterday while today is unplayed. */
export function streak(days, today) {
  let n = days[today] ? today : today - 1, s = 0
  while (days[n]?.found) { s++; n-- }
  return s
}
