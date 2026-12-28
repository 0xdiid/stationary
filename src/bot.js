// The computer seeker. Sets par, plays against you when you hide, and tests the balance.
import { dist } from './net.js'
import { CLUES } from './zone.js'

const H = (sizes, n) => { let h = 0; for (const x of sizes) if (x) h -= (x / n) * Math.log2(x / n); return h }

/** What one extra question costs the seeker in minutes: a better best-of-n for the hider. */
function drawCost(g, draw, keep) {
  const [a, b, c] = g.cfg.cards
  return keep * (draw <= 1 ? a * 1.3 : draw === 2 ? (a + b) * 0.75 : draw === 3 ? (b + c) * 0.55 : (b + c) * 0.5 + draw * 0.4)
}

/** The most useful question right now, or null when moving is better. nerve: minutes a bit of information is worth. */
export function bestQuestion(g, nerve = g.cfg.perBit, only = null) {
  const cand = g.list()
  if (cand.length < 2) return null
  let best = null
  const p = g.pos()
  for (const q of g.menu()) {
    if (q.off || q.cat === 'photo' || (only && !only(q))) continue
    const targets = q.cat === 'whatif' ? whatifTargets(g, cand, p) : [undefined]
    for (const target of targets) {
      const bits = H([...g.split(q, target).values()].map((l) => l.length), cand.length)
      const net = bits * nerve - drawCost(g, q.draw, q.keep)
      if (net > 0 && (!best || net > best.net)) best = { q, target, bits, net }
    }
  }
  return best
}
function whatifTargets(g, cand, p) {
  const step = Math.max(1, (cand.length / 10) | 0)
  return cand.filter((s, i) => i % step === 0 && dist(g.net.lat[s], g.net.lon[s], p.lat, p.lon) > 500)
}

/** Where to head: reachable soon, and close to what is left. */
export function bestTarget(g, skip = -1) {
  const { net } = g, cand = g.list()
  if (!cand.length) return -1
  const { arr } = g.reachNow(), step = Math.max(1, (cand.length / 40) | 0), some = cand.filter((_, i) => i % step === 0)
  const speed = { nyc: 5, ch: 13, ie: 14, gb: 20 }[g.w.d.id] // m/s of typical progress, waits included
  let b = -1, bv = Infinity
  for (const s of cand) {
    if (arr[s] >= 1e9 || s === skip) continue
    let sum = 0
    for (const c of some) sum += dist(net.lat[s], net.lon[s], net.lat[c], net.lon[c])
    const v = (arr[s] - g.t) / 60 + (cand.length > 1 ? (sum / some.length / speed / 60) * 0.9 : 0)
    if (v < bv) { bv = v; b = s }
  }
  return b
}

/** One decision, without letting any time pass for travel. 'move' means: run the clock to the next event. */
export function botDecide(g, opts = {}) {
  if (g.curse.puzzle) { g.solve(null); return 'puzzle' }
  const n = g.count()
  const q = opts.noAsk ? null : bestQuestion(g, opts.nerve, opts.only)
  if (q) { g.ask(q.q, q.target); return 'ask' }
  if (opts.camp && g.at >= 0 && !g.plan.length && n > opts.camp && g.replyAt > g.t) { g.advance(g.replyAt); return 'wait' }
  if (g.at >= 0 && !g.plan.length && g.cand[g.at] && n <= (opts.hunt ?? 12)) { g.search(); return 'search' }
  if (!g.ride && !g.walk && !g.plan.length || (g.ride && !g.plan.length)) {
    const s = bestTarget(g, g.at)
    if (s >= 0) g.goTo(s)
    else if (g.at >= 0 && g.cand[g.at]) { g.search(); return 'search' }
  }
  if (g.nextEvent() === null) { g.advance(g.t + 600); return 'wait' }
  return 'move'
}
export function botStep(g, opts) {
  const r = botDecide(g, opts)
  if (r === 'move') g.advance(Math.max(g.nextEvent(), g.t + 1))
  return r
}

/** The bot on foot. Returns the clue it bought, or the corner it walked to. */
export function zoneStep(z) {
  const left = z.ids().filter((i) => z.cand[i]), n = left.length
  if (n > 3) {
    let best = null
    for (const k of ['warm', 'near', 'place', 'street']) {
      if (!z.can(k) || (k !== 'warm' && k !== 'near' && z.log.some((l) => l.k === k))) continue
      const f = z.oracle(k), c = {}
      for (const i of left) { const a = f(i); c[a] = (c[a] || 0) + 1 }
      const v = H(Object.values(c), n) * 3 - CLUES[k][1]
      if (v > 0 && (!best || v > best.v)) best = { k, v }
    }
    if (best) { z.clue(best.k); return { clue: best.k } }
  }
  const { D } = z.routes()
  let b = left[0], bv = 1e9
  for (const i of left) { let near = 0; for (const j of left) if (z.d(i, j) < 100) near++; const v = D[i] - near * 6; if (v < bv) { bv = v; b = i } }
  const path = z.route(b)
  let walked = 0
  for (const i of path.slice(1)) { walked += z.d(z.me, i); if (z.step(i) || walked > 140) break }
  if (path.length === 1) z.cand[b] = b === z.spot ? 1 : 0
  return { walk: b }
}

/** Play a whole game. zone: a Zone for the endgame, or null to stop at the station. */
export function playOut(g, opts = {}, makeZone = null) {
  for (let i = 0; i < 3000 && g.phase === 'seek'; i++) botStep(g, opts)
  if (g.phase === 'zone' && makeZone) {
    const z = makeZone(g)
    for (let i = 0; i < 400 && !z.found; i++) zoneStep(z)
    g.t += Math.round(z.minutes * 60)
  }
  if (g.phase !== 'over') g.finish(g.phase === 'zone')
  return g
}
