// The rules of Stationary. Pure and seeded: the browser, the bot and the balance simulation all run this file.
import { dist } from './net.js'
import { MAPS, COST } from './maps.js'

export function rng(seed) {
  const r = () => {
    let t = (r.s = (r.s + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), 1 | t)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  r.s = seed | 0
  return r
}
export const hash = (str) => [...String(str)].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0

const POI = { museum: 'museum', zoo: 'zoo', castle: 'castle', stadium: 'stadium', theme_park: 'theme park', university: 'university', hospital: 'hospital', airport: 'airport' }
export const poiName = (k) => POI[k] || k.replace(/_/g, ' ')

const FACT = {
  elev: ['altitude', 'Is your station higher up than mine?', 'Higher', 'Not higher'],
  temp: ['July temperature', 'Is it warmer at your station than at mine?', 'Warmer', 'Not warmer'],
  rain: ['July rainfall', 'Does it rain more at your station than at mine?', 'Wetter', 'Not wetter'],
  coast: ['distance to the sea', 'Are you further from the sea than me?', 'Further', 'Not further'],
  border: ['distance to the border', 'Are you further from the border than me?', 'Further', 'Not further'],
  lake: ['distance to a lake', 'Are you further from a lake than me?', 'Further', 'Not further'],
  busy: ['trains per day', 'Does your station get more trains than mine?', 'Busier', 'Not busier'],
  name: ['length of station name', 'Is your station’s name longer than mine?', 'Longer', 'Not longer'],
  'poi:airport': ['distance to an airport', 'Are you further from an airport than me?', 'Further', 'Not further'],
}

export function fmtDist(m, unit) {
  const v = unit === 'mi' ? m / 1609.344 : m / 1000
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ${unit}`
}

/** Facts and nearest-place tables for a map, shared by every game on it. */
export function prepare(net) {
  const { d } = net, cfg = MAPS[d.id]
  const facts = { ...d.facts, busy: net.departures, name: d.names.map((n) => n.replace(/ \(.*\)$/, '').length) }
  const near = {}
  for (const k in d.pois) {
    near[k] = new Int16Array(net.n).fill(-1)
    const nd = new Float64Array(net.n).fill(1e12)
    d.pois[k].forEach(([, la, lo], i) => {
      for (let s = 0; s < net.n; s++) { const x = dist(net.lat[s], net.lon[s], la, lo); if (x < nd[s]) { nd[s] = x; near[k][s] = i } }
    })
    facts['poi:' + k] = nd
  }
  const start = d.names.indexOf(cfg.start)
  if (start < 0) throw new Error(`${d.id}: no station called ${cfg.start}`)
  const head = net.earliest({ s: start, t: cfg.hideAt, until: cfg.seekAt })
  const onward = new Uint8Array(net.n)
  for (let c = net.firstConn(cfg.seekAt); c < net.m; c++) onward[net.cTo[c]] = 1
  const region = d.adm[Object.keys(d.adm).at(-1)]
  const hideable = []
  for (let s = 0; s < net.n; s++) if (s !== start && head.arr[s] <= cfg.seekAt && onward[s]) hideable.push(s)
  return { net, d, cfg, facts, near, start, hideable, region, headArr: head.arr }
}

// ---------- the hider's deck ----------

export const CARDS = {
  time: { name: 'Time bonus', text: 'Counts if it is still in the hider’s hand at the end.' },
  double: { name: 'Double', text: 'Counts as a copy of the hider’s best time bonus.' },
  veto: { name: 'Veto', text: 'Refuse to answer a question.' },
  swap: { name: 'Swap', text: 'Answer a different random question of the same kind instead.' },
  move: { name: 'Move', text: 'Give up this station and run to a new one. The seeker learns where the hider was.' },
  doors: { name: 'Jammed doors', curse: 1, text: 'Roll two dice at the next 3 boardings. Under 6 and the train leaves without you.' },
  uturn: { name: 'Wrong train', curse: 1, text: 'Get off at the next stop, wherever it is.' },
  blank: { name: 'Mind blank', curse: 1, text: 'One kind of question is unavailable for a while.' },
  greedy: { name: 'Greedy hands', curse: 1, text: 'The hider draws one extra card on each of the next 3 questions.' },
  quiet: { name: 'Quiet carriage', curse: 1, text: 'No questions while riding for a while.' },
  ticket: { name: 'Lost ticket', curse: 1, text: 'You cannot board anything until you find it.' },
  puzzle: { name: 'Scrambled sign', curse: 1, text: 'Unscramble a station name before you can ask again.' },
}
const DECK = [['time0', 25], ['time1', 15], ['time2', 10], ['time3', 3], ['time4', 2], ['double', 3], ['veto', 5], ['swap', 5], ['move', 1],
  ['doors', 4], ['uturn', 4], ['blank', 5], ['greedy', 4], ['quiet', 4], ['ticket', 4], ['puzzle', 5]]
export const isTime = (c) => c.startsWith('time')
export const cardInfo = (c, cfg) => isTime(c) ? { name: `+${cfg.cards[+c[4]]} minutes`, text: CARDS.time.text, time: 1 } : CARDS[c]

function newDeck(r, level) {
  const out = []
  for (const [c, n] of DECK) if (c !== 'move' || level === 'hard') for (let i = 0; i < n; i++) out.push(c)
  for (let i = out.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0;[out[i], out[j]] = [out[j], out[i]] }
  return out
}
export function bonus(hand, cfg) {
  const t = hand.filter(isTime).map((c) => cfg.cards[+c[4]])
  return t.reduce((a, b) => a + b, 0) + hand.filter((c) => c === 'double').length * Math.max(0, ...t)
}

// ---------- the game ----------

export const LEVELS = {
  easy: ['Relaxed', 'The hider picks somewhere easy to get to and never plays curses.'],
  normal: ['Standard', 'The hider can be anywhere and plays the full deck.'],
  hard: ['Ruthless', 'The hider picks awkward stations and can move once.'],
}
export const HAND = 6

export class Game {
  /** opts: seed, level, hider (station, optional), spot (street node, optional), human: the hider is a person */
  constructor(world, { seed = 1, level = 'normal', hider = null, spot = null, human = false } = {}) {
    Object.assign(this, { w: world, net: world.net, cfg: world.cfg, seed, level, human })
    this.r = rng(hash(seed + world.d.id))
    this.t = this.cfg.seekAt
    this.at = world.start
    this.ride = null
    this.walk = null
    this.plan = []
    this.cand = new Uint8Array(this.net.n)
    for (const s of world.hideable) this.cand[s] = 1
    this.hider = hider ?? this.pickHider()
    this.spot = spot
    this.deck = newDeck(this.r, level)
    this.hand = []
    this.log = []
    this.asked = {}
    this.trail = [{ ...this.pos(), t: this.t, name: this.net.names[this.at] }]
    this.curse = { doors: 0, greedy: 0, blank: null, quiet: 0, ticket: 0, puzzle: null }
    this.pending = null
    this.replyAt = 0 // the hider is still busy with the last question until then
    this.phase = 'seek' // seek -> zone -> over
    this.searched = []
    this.route = [] // every hop taken, as [from, to]
    this.moved = false
    this.stats = { questions: 0, cards: 0, trains: 0, searches: 0, metres: 0 }
  }

  pickHider() {
    const { hideable, region, headArr } = this.w
    if (this.level === 'easy') {
      const busy = [...hideable].sort((a, b) => this.net.departures[b] - this.net.departures[a]).slice(0, Math.ceil(hideable.length * 0.4))
      return busy[(this.r() * busy.length) | 0]
    }
    // Regions first, so a capital's dense suburbs do not swallow most games.
    const by = {}
    for (const s of hideable) (by[region[s]] ||= []).push(s)
    const w = Object.values(by).map((l) => [l, Math.sqrt(l.length)]), sum = w.reduce((a, x) => a + x[1], 0)
    const one = () => { let x = this.r() * sum; for (const [l, k] of w) if ((x -= k) <= 0) return l[(this.r() * l.length) | 0]; return hideable[0] }
    if (this.level === 'normal') return one()
    const score = (s) => headArr[s] / 3600 - Math.log(1 + this.net.departures[s]) * 0.6
    return Array.from({ length: 5 }, one).sort((a, b) => score(b) - score(a))[0]
  }

  say(kind, text, extra) { const e = { t: this.t, kind, text, ...extra }; this.log.push(e); return e }
  count() { let n = 0; for (const c of this.cand) n += c; return n }
  list() { const o = []; this.cand.forEach((c, s) => c && o.push(s)); return o }

  // ----- where am I -----

  pos() {
    const { net } = this
    if (this.at >= 0) return { lat: net.lat[this.at], lon: net.lon[this.at], s: this.at }
    if (this.walk) {
      const f = (this.t - this.walk.t0) / (this.walk.t1 - this.walk.t0), a = this.walk.from, b = this.walk.to
      return { lat: net.lat[a] + (net.lat[b] - net.lat[a]) * f, lon: net.lon[a] + (net.lon[b] - net.lon[a]) * f, s: f < 0.5 ? a : b }
    }
    const { calls, delay } = this.ride
    let i = this.ride.i
    while (i < calls.length - 2 && calls[i + 1].dep + delay <= this.t) i++
    const a = calls[i], b = calls[i + 1]
    const f = Math.min(1, Math.max(0, (this.t - delay - a.dep) / Math.max(1, b.arr - a.dep)))
    const p = net.along(a.s, b.s, f)
    return { ...p, s: net.nearest(p.lat, p.lon), i }
  }

  /** Arrival times at every station if I set off this second. */
  reachNow() {
    const { net, t } = this
    if (this.ride) return net.earliest({ trip: this.ride.trip, i: this.pos().i, t, delay: this.ride.delay })
    if (this.walk) return net.earliest({ s: this.walk.to, t: this.walk.t1 })
    return net.earliest({ s: this.at, t, holdUntil: this.curse.ticket })
  }

  // ----- moving -----

  /** legs from Net.journey(). When aboard, the first leg may continue the current ride. */
  go(legs) {
    if (this.pending || this.phase !== 'seek' || !legs?.length) return false
    legs = legs.map((l) => ({ ...l }))
    if (this.ride) {
      if (legs[0].trip !== this.ride.trip) return false
      this.ride.j = legs[0].j
      legs.shift()
    } else if (this.walk) {
      if (legs[0].walk === this.walk.to || legs[0].trip !== undefined) { /* continue after this walk */ } else return false
    }
    this.plan = legs
    return true
  }
  goTo(s) { return this.go(this.net.journey(this.reachNow(), s)) }
  stay() { if (!this.ride && !this.walk) this.plan = [] }

  /** Clock time of the next thing that happens on its own, or null when nothing is planned. */
  nextEvent() {
    if (this.ride) { const { calls, delay, j } = this.ride; for (let k = this.pos().i + 1; k <= j; k++) if (calls[k].arr + delay > this.t || k === j) return Math.max(this.t, calls[k].arr + delay) }
    if (this.walk) return this.walk.t1
    if (!this.plan.length) return null
    const l = this.plan[0]
    return l.walk !== undefined ? this.t : Math.max(this.t, this.callsOf(l)[l.i].dep)
  }
  callsOf(l) { return (l.calls ||= this.net.stops(l.trip)) }

  /** Run the clock forward to `to`, carrying out the plan. Returns what happened; stops early at anything notable. */
  advance(to) {
    const ev = []
    if (this.pending || this.phase === 'over') return ev
    for (let guard = 0; guard < 200; guard++) {
      if (this.phase === 'seek' && this.t >= this.cfg.deadline) { this.finish(false); ev.push({ type: 'over' }); return ev }
      const n = this.phase === 'seek' ? this.nextEvent() : null
      if (n === null || n > to) { this.t = Math.max(this.t, Math.min(to, this.cfg.deadline)); if (this.t >= this.cfg.deadline && this.phase === 'seek') { this.finish(false); ev.push({ type: 'over' }) } return ev }
      this.t = n
      if (this.ride) {
        const { calls, j, delay } = this.ride
        const k = calls.findIndex((c, x) => x > this.ride.i && c.arr + delay >= n)
        for (let x = this.ride.i; x < k; x++) this.route.push([calls[x].s, calls[x + 1].s])
        this.ride.i = k
        ev.push({ type: 'call', s: calls[k].s })
        if (k >= j) {
          this.arrive(calls[k].s)
          ev.push({ type: 'arrive', s: this.at })
          return ev
        }
        // step just past the call so the next event is the following stop
        if (calls[k].dep + delay > this.t) { this.t = Math.min(to, calls[k].dep + delay); if (this.t >= to) return ev }
        continue
      }
      if (this.walk) { const s = this.walk.to; this.route.push([this.walk.from, s]); this.walk = null; this.arrive(s); ev.push({ type: 'arrive', s }); return ev }
      const l = this.plan.shift()
      if (l.walk !== undefined) {
        this.walk = { from: this.at, to: l.to, t0: this.t, t1: this.t + l.dur }
        this.at = -1
        continue
      }
      const r = this.boardTrain(l)
      ev.push(r)
      if (r.type !== 'board') { this.plan = []; return ev }
    }
    return ev
  }

  boardTrain(l) {
    const calls = this.callsOf(l), name = this.net.route(l.trip)[0]
    if (this.at !== calls[l.i].s || calls[l.i].dep < this.t) { this.say('miss', `Missed the ${name} to ${this.net.head(l.trip)}`); return { type: 'missed' } }
    if (this.curse.ticket > this.t) { this.say('curse', 'No ticket, no train'); return { type: 'ticket' } }
    if (this.curse.doors > 0) {
      this.curse.doors--
      const a = 1 + ((this.r() * 6) | 0), b = 1 + ((this.r() * 6) | 0)
      if (a + b < 6) { this.say('curse', `Rolled ${a + b}. The doors stayed shut`); return { type: 'doors', a, b } }
      this.say('info', `Rolled ${a + b}. The doors opened`)
    }
    const delay = this.cfg.quirk.id === 'leaves' && this.r() < 1 / 6 ? 300 + ((this.r() * 16) | 0) * 60 : 0
    this.ride = { trip: l.trip, i: l.i, j: l.j, calls, delay }
    this.at = -1
    this.stats.trains++
    this.say('board', `${name} to ${this.net.head(l.trip)}`, { delay })
    return { type: 'board', trip: l.trip, delay }
  }

  arrive(s) {
    const last = this.trail.at(-1)
    this.at = s
    this.ride = null
    this.stats.metres += dist(last.lat, last.lon, this.net.lat[s], this.net.lon[s])
    this.trail.push({ lat: this.net.lat[s], lon: this.net.lon[s], s, t: this.t, name: this.net.names[s] })
    this.say('arrive', this.net.names[s])
  }

  // ----- questions -----

  /** Every question on the menu right now: {id, cat, title, ask, draw, keep, off?} */
  menu() {
    const { cfg, net } = this, p = this.pos(), out = [], u = cfg.unit
    const add = (cat, key, title, ask, extra = {}) => {
      const id = `${cat}:${key}`, [d, keep] = COST[id] || COST[cat]
      let draw = d * 2 ** (this.asked[id] || 0)
      if (this.discount(cat, p)) draw = Math.max(1, draw - 1)
      if (this.curse.greedy > 0) draw++
      out.push({ id, cat, key, title, ask, draw, keep: Math.min(keep, draw), off: extra.off || this.blocked(cat), ...extra.more })
    }
    for (const r of cfg.radar) add('radar', r, fmtDist(r, u), `Are you within ${fmtDist(r, u)} of me?`)
    const spots = this.trail.filter((x, i) => dist(x.lat, x.lon, p.lat, p.lon) >= cfg.thermo && this.trail.findIndex((y) => y.s === x.s) === i).slice(-6).reverse()
    for (const x of spots) add('thermo', x.s, x.name, `Am I closer to you now than I was at ${x.name}?`)
    if (!spots.length) add('thermo', 'none', `Travel ${fmtDist(cfg.thermo, u)} first`, '', { off: `Get at least ${fmtDist(cfg.thermo, u)} from an earlier stop` })
    add('whatif', 'pick', 'Pick a station', 'If I went there, would I be closer to you?')
    for (const k of cfg.match) {
      const [a, b] = k.split(':')
      if (k === 'direct') add('match', k, 'Direct train', `Does any train stop at both your station and ${net.names[p.s]}?`)
      else if (a === 'adm') { const mine = this.w.d.adm[b][p.s]; add('match', k, cap(b), b === 'language' ? `Is your region ${mine}-speaking, like mine?` : `Is your ${b} ${mine}, like mine?`) }
      else { const i = this.w.near[b][p.s]; if (i >= 0) add('match', k, `Nearest ${poiName(b)}`, `Is your nearest ${poiName(b)} also ${this.w.d.pois[b][i][0]}?`) }
    }
    for (const k of cfg.measure) add('measure', k, cap(FACT[k][0]), FACT[k][1], { more: { mine: this.w.facts[k][p.s] } })
    for (const m of cfg.reach) add('reach', m, `${m} minutes`, `If I set off now, could I reach your station within ${m} minutes?`)
    for (const [k, r] of cfg.tentacle) {
      const n = this.around(k, r, p).length
      add('tentacle', k, `${cap(poiName(k))}s within ${fmtDist(r, u)}`, `Of the ${n} ${poiName(k)}s within ${fmtDist(r, u)} of me, which is closest to you?`, { off: n < 2 && `Fewer than two within ${fmtDist(r, u)}` })
    }
    const ph = { street: ['Photo near your station', 'Send me a photo taken near your station.'], aerial: ['Aerial view', 'Send me your station from above.'], board: ['Departure board', 'Send me your departure board with the destinations hidden.'] }
    for (const k of cfg.photo) add('photo', k, ...ph[k])
    return out
  }

  discount(cat, p) {
    const q = this.cfg.quirk.id
    return (q === 'hub' && this.at >= 0 && this.net.lines[p.s].size >= 4) || (q === 'chat' && !!this.ride) || (q === 'view' && cat === 'radar' && this.w.facts.elev[p.s] >= 1000)
  }
  blocked(cat) {
    const c = this.curse
    if (c.puzzle) return 'Unscramble the sign first'
    if (this.replyAt > this.t) return `The hider can take another question at ${clock(this.replyAt)}`
    if (c.blank && c.blank.cat === cat && c.blank.until > this.t) return `Mind blank until ${clock(c.blank.until)}`
    if (this.ride && c.quiet > this.t) return `Quiet carriage until ${clock(c.quiet)}`
    return false
  }
  around(k, r, p) { return this.w.d.pois[k].map((x, i) => i).filter((i) => dist(this.w.d.pois[k][i][1], this.w.d.pois[k][i][2], p.lat, p.lon) <= r) }

  /**
   * The answer each possible hiding place would give. Everything that deduces (the fog, the preview, the bot)
   * goes through here, so the map can never disagree with the hider.
   */
  oracle(q, target) {
    const { net } = this, { facts, near, d } = this.w, p = this.pos(), key = q.key
    const D = (s, x) => dist(net.lat[s], net.lon[s], x.lat, x.lon)
    if (q.cat === 'radar') return (s) => D(s, p) <= key ? 'Yes' : 'No'
    if (q.cat === 'thermo') { const o = { lat: net.lat[key], lon: net.lon[key] }; return (s) => D(s, p) < D(s, o) ? 'Hotter' : 'Colder' }
    if (q.cat === 'whatif') { const o = { lat: net.lat[target], lon: net.lon[target] }; return (s) => D(s, o) < D(s, p) ? 'Closer' : 'Further' }
    if (q.cat === 'match') {
      if (key === 'direct') {
        const hit = new Uint8Array(net.n)
        for (const pt of d.patterns) if (pt.includes(p.s)) for (const s of pt) hit[s] = 1
        return (s) => hit[s] ? 'Yes' : 'No'
      }
      const [a, b] = key.split(':'), v = a === 'adm' ? d.adm[b] : near[b]
      return (s) => v[s] === v[p.s] ? 'Yes' : 'No'
    }
    if (q.cat === 'measure') { const f = facts[key], [, , hi, lo] = FACT[key]; return (s) => f[s] > f[p.s] ? hi : lo }
    if (q.cat === 'reach') { const { arr } = this.reachNow(), t = this.t + key * 60; return (s) => arr[s] <= t ? 'Yes' : 'No' }
    if (q.cat === 'tentacle') {
      const r = this.cfg.tentacle.find((x) => x[0] === key)[1], ps = this.around(key, r, p)
      return (s) => {
        if (D(s, p) > r) return 'Out of range'
        let b = -1, bd = 1e12
        for (const i of ps) { const x = dist(net.lat[s], net.lon[s], d.pois[key][i][1], d.pois[key][i][2]); if (x < bd) { bd = x; b = i } }
        return d.pois[key][b][0]
      }
    }
    return null
  }

  /** Split the remaining stations by answer: Map(answer -> stations). */
  split(q, target) {
    const f = this.oracle(q, target), m = new Map()
    if (f) for (const s of this.list()) { const a = f(s); m.has(a) ? m.get(a).push(s) : m.set(a, [s]) }
    return m
  }

  ask(q, target) {
    if (this.pending || this.phase !== 'seek' || q.off) return null
    if (q.cat === 'whatif') q = { ...q, id: 'whatif:pick', ask: `If I went to ${this.net.names[target]}, would I be closer to you?` }
    this.pending = { stage: 'answer', q, target, truth: q.cat === 'photo' ? 'Sent' : this.oracle(q, target)(this.hider) }
    this.stats.questions++
    if (!this.human) {
      const act = this.hiderReaction()
      this.respond(act)
      if (this.pending) this.keep(this.hiderChoice(this.pending.cards, this.pending.keep))
    }
    return this.log.findLast((e) => e.kind === 'answer')
  }

  /** The hider's response to the pending question: 'answer', 'veto' or 'swap'. */
  respond(act) {
    let { q, target, truth } = this.pending
    this.asked[q.id] = (this.asked[q.id] || 0) + 1
    let note = null
    if (act !== 'answer') this.hand.splice(this.hand.indexOf(act), 1)
    if (act === 'swap') {
      const alt = this.menu().filter((x) => x.cat === q.cat && x.id !== q.id && !x.off && !this.asked[x.id])
      if (alt.length) {
        note = `The hider swapped “${q.title}” for a different question`
        q = { ...alt[(this.r() * alt.length) | 0], draw: q.draw, keep: q.keep }
        truth = this.oracle(q, target)(this.hider)
        this.asked[q.id] = 1
      }
    }
    const before = this.count()
    if (act === 'veto') truth = 'Vetoed'
    else if (q.cat !== 'photo') { const f = this.oracle(q, target); for (const s of this.list()) if (f(s) !== truth) this.cand[s] = 0 }
    const p = this.pos()
    this.say('answer', q.ask, { q: { id: q.id, cat: q.cat, key: q.key, target }, answer: truth, before, after: this.count(), note, draw: q.draw, at: { lat: p.lat, lon: p.lon } })
    this.replyAt = this.t + this.cfg.reply * 60
    if (this.curse.greedy > 0) this.curse.greedy--
    const cards = []
    for (let i = 0; i < q.draw && this.deck.length; i++) cards.push(this.deck.pop())
    this.stats.cards += cards.length
    this.pending = { stage: 'draw', cards, keep: Math.min(q.keep, cards.length) }
    if (!cards.length) this.pending = null
  }

  /** The hider keeps some of the drawn cards. Anything past six cards pushes the weakest out. */
  keep(idx) {
    const { cards } = this.pending
    this.pending = null
    const kept = idx.map((i) => cards[i])
    this.hand.push(...kept)
    if (!this.human) this.autoPlay()
    while (this.hand.length > HAND) this.hand.splice(this.hand.indexOf([...this.hand].sort((a, b) => this.worth(a) - this.worth(b))[0]), 1)
    return kept
  }

  // ----- the computer hider -----

  /** Rough minutes a card is worth to the hider. Used to pick what to keep. */
  worth(c) {
    const { cfg } = this, best = Math.max(0, ...this.hand.filter(isTime).map((x) => cfg.cards[+x[4]]))
    if (isTime(c)) return cfg.cards[+c[4]]
    return { double: best, veto: cfg.perBit * 0.5, swap: cfg.perBit * 0.25, move: this.moved ? 0 : 999, doors: cfg.stuck * 0.45, uturn: this.ride ? cfg.stuck * 0.7 : 0, blank: cfg.perBit * 0.25,
      greedy: cfg.cards[1] * 0.8, quiet: this.ride ? cfg.perBit * 0.3 : 0.5, ticket: cfg.stuck * 0.5, puzzle: 2 }[c]
  }
  hiderReaction() {
    const { q, truth } = this.pending
    if (this.level === 'easy' || q.cat === 'photo') return 'answer'
    const n = this.count(), left = this.split(q, this.pending.target).get(truth)?.length ?? n
    if (n > 3 && left / n < 0.3 && this.hand.includes('veto')) return 'veto'
    if (n > 3 && left / n < 0.4 && this.hand.includes('swap') && ['radar', 'match', 'measure', 'reach'].includes(q.cat)) return 'swap'
    return 'answer'
  }
  hiderChoice(cards, keep) {
    const w = (c) => (this.level === 'easy' && CARDS[c]?.curse ? -1 : this.worth(c))
    return cards.map((c, i) => [w(c), i]).sort((a, b) => b[0] - a[0]).slice(0, keep).map((x) => x[1])
  }
  autoPlay() {
    for (const c of [...this.hand]) {
      if (CARDS[c]?.curse && this.level !== 'easy' && this.canPlay(c)) this.play(c)
      if (c === 'move' && this.canPlay(c) && this.count() <= 4) this.play(c, this.moveOptions()[0])
    }
  }

  // ----- playing cards -----

  canPlay(c) {
    const k = this.curse
    if (!this.hand.includes(c) || this.phase !== 'seek') return false
    if (c === 'uturn') return !!this.ride && this.ride.j > this.pos().i + 1
    if (c === 'quiet') return k.quiet <= this.t
    if (c === 'ticket') return k.ticket <= this.t
    if (c === 'puzzle') return !k.puzzle
    if (c === 'doors') return !k.doors
    if (c === 'greedy') return !k.greedy
    if (c === 'blank') return !(k.blank?.until > this.t)
    if (c === 'move') return !this.moved && this.moveOptions().length > 0
    return false
  }
  moveOptions() {
    const { net } = this, lim = this.t + this.cfg.stuck * 180, { arr } = net.earliest({ s: this.hider, t: this.t, until: lim })
    const mine = this.pos(), out = []
    for (const s of this.w.hideable) if (arr[s] <= lim && s !== this.hider && s !== this.at) out.push(s)
    return out.sort((a, b) => dist(net.lat[b], net.lon[b], mine.lat, mine.lon) - dist(net.lat[a], net.lon[a], mine.lat, mine.lon))
  }
  play(c, arg) {
    if (!this.canPlay(c)) return false
    this.hand.splice(this.hand.indexOf(c), 1)
    const k = this.curse, { cfg } = this, until = this.t + cfg.stuck * 60
    let text = CARDS[c].text
    if (c === 'doors') k.doors = 3
    if (c === 'greedy') k.greedy = 3
    if (c === 'quiet') { k.quiet = until + cfg.stuck * 60; text = `No questions while riding until ${clock(k.quiet)}.` }
    if (c === 'ticket') { k.ticket = until; text = `You cannot board anything until ${clock(until)}.` }
    if (c === 'blank') {
      const cats = ['radar', 'thermo', 'whatif', 'match', 'measure', 'reach', 'tentacle'], cat = cats[(this.r() * cats.length) | 0]
      k.blank = { cat, until: until + cfg.stuck * 120 }
      text = `One kind of question is unavailable until ${clock(k.blank.until)}.`
    }
    if (c === 'uturn') { this.ride.j = this.pos().i + 1; this.plan = [] }
    if (c === 'puzzle') {
      const ok = this.net.names.filter((n) => /^[\p{L} ]{6,11}$/u.test(n)), name = ok[(this.r() * ok.length) | 0] || 'Station'
      const a = [...name.replace(/ /g, '').toUpperCase()]
      for (let i = a.length - 1; i > 0; i--) { const j = (this.r() * (i + 1)) | 0;[a[i], a[j]] = [a[j], a[i]] }
      k.puzzle = { name, letters: a.join('') }
    }
    if (c === 'move') {
      const old = this.hider, opts = this.moveOptions()
      this.hider = opts.includes(arg) ? arg : opts[0]
      this.spot = null
      this.moved = true
      this.hand = this.hand.filter((x) => !isTime(x)) // the price of running
      this.cand.fill(0)
      for (const s of opts) this.cand[s] = 1
      text = `The hider was at ${this.net.names[old]} and has moved. They are now within ${cfg.stuck * 3} minutes of there.`
      this.say('move', text, { from: old })
      return true
    }
    this.say('curse', text, { card: c })
    return true
  }

  /** Unscramble the sign. A wrong try, or giving up, costs time. */
  solve(guess) {
    const z = this.curse.puzzle, norm = (x) => x.normalize('NFD').replace(/[^a-z]/gi, '').toLowerCase()
    if (!z) return true
    if (guess !== null && norm(guess) === norm(z.name)) { this.curse.puzzle = null; this.say('info', `Unscrambled ${z.name}`); return true }
    if (guess === null) { this.curse.puzzle = null; this.say('info', `Gave up on ${z.name}`) }
    this.spend(guess === null ? this.cfg.stuck / 2 : 1)
    return guess === null
  }
  /** Time passes wherever you are; a ride carries on under you. */
  spend(min) { return this.advance(this.t + min * 60) }

  // ----- catching -----

  search() {
    if (this.at < 0 || this.pending || this.phase !== 'seek') return null
    const { net, at } = this
    this.plan = []
    this.t += this.cfg.search * 60
    this.stats.searches++
    this.searched.push(at)
    // Zones a quarter mile wide overlap, so one search covers any other station inside this one.
    const covers = (s) => s === at || dist(net.lat[s], net.lon[s], net.lat[at], net.lon[at]) <= 400
    if (covers(this.hider)) {
      this.at = this.hider
      this.cand.fill(0)
      this.cand[this.hider] = 1
      this.phase = 'zone'
      this.zoneAt = this.t
      this.say('zone', `The hider is somewhere around ${net.names[this.hider]}`)
      return true
    }
    for (let s = 0; s < net.n; s++) if (this.cand[s] && covers(s)) this.cand[s] = 0
    this.say('search', `Searched ${net.names[at]}. Nobody here`)
    if (this.t >= this.cfg.deadline) this.finish(false)
    return false
  }

  finish(found) {
    this.phase = 'over'
    this.found = found
    this.ended = this.t
    this.bonus = bonus(this.hand, this.cfg)
    this.score = Math.round((this.t - this.cfg.seekAt) / 60) + this.bonus
    this.say('over', found ? 'Found them' : 'The day ran out')
  }

  /** Plain data for localStorage. The world itself is reloaded, not saved. */
  save() {
    const { w, net, cfg, r, cand, ride, plan, ...rest } = this
    const bare = (l) => { const { calls, ...x } = l; return x }
    return { ...rest, map: w.d.id, date: w.d.date, r: r.s, cand: this.list(), ride: ride && bare(ride), plan: plan.map(bare) }
  }
  static restore(world, s) {
    const g = new Game(world, { seed: s.seed, level: s.level, human: s.human, hider: s.hider })
    const { map, date, r, cand, ...rest } = s
    Object.assign(g, rest)
    g.r.s = r
    g.cand.fill(0)
    for (const x of cand) g.cand[x] = 1
    if (g.ride) g.ride.calls = world.net.stops(g.ride.trip)
    return g
  }

  /** The next trains on the hider's board, names withheld. */
  boardEvidence() {
    return this.net.board(this.hider, this.t, 6, 24 * 3600).map((x) => ({ dep: x.dep, line: this.net.route(x.trip)[0] }))
  }
}

export const cap = (s) => s[0].toUpperCase() + s.slice(1)
export const clock = (t) => { t = Math.round(t / 60); return `${String(((t / 60) | 0) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` }
