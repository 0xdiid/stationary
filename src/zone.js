// The endgame: a quarter mile of real streets, and someone standing in them.
import { rng, hash } from './game.js'

const PACE = 80 // metres a minute
export const SIGHT = 35
export const CLUES = {
  warm: ['Hotter or colder?', 1],
  near: ['Within 150 m?', 2],
  place: ['What are you next to?', 3],
  street: ['First letter of your street?', 3],
  photo: ['Photo from above?', 4],
}

export class Zone {
  constructor(data, { seed, spot = null }) {
    this.n = data.n.length / 2
    this.x = data.n.filter((_, i) => i % 2 === 0)
    this.y = data.n.filter((_, i) => i % 2 === 1)
    this.adj = Array.from({ length: this.n }, () => [])
    this.names = data.s
    for (let i = 0; i < data.e.length; i += 3) {
      const [a, b, s] = data.e.slice(i, i + 3), w = Math.hypot(this.x[a] - this.x[b], this.y[a] - this.y[b])
      this.adj[a].push([b, w, s]); this.adj[b].push([a, w, s])
    }
    this.pois = data.p.map(([x, y, kind, name]) => ({ x, y, kind, name }))
    this.me = this.closest(0, 0)
    const far = this.ids().filter((i) => Math.hypot(this.x[i], this.y[i]) <= 402)
    const hidden = far.filter((i) => this.d(i, this.me) > 120)
    this.pool = hidden.length > 3 ? hidden : far.filter((i) => i !== this.me)
    this.spot = spot ?? this.pool[(rng(hash(seed + 'zone'))() * this.pool.length) | 0]
    this.cand = new Uint8Array(this.n)
    for (const i of this.pool) this.cand[i] = 1
    this.cand[this.spot] = 1
    this.mark = this.me
    this.path = [this.me]
    this.minutes = 0
    this.found = false
    this.log = []
    this.look()
  }
  /** What a saved game needs to carry on. The streets are reloaded. */
  save() { const { me, mark, path, minutes, log, found } = this; return { me, mark, path, minutes, log, found, cand: this.ids().filter((i) => this.cand[i]) } }
  restore({ cand, ...rest }) { Object.assign(this, rest); this.cand.fill(0); for (const i of cand) this.cand[i] = 1; return this }

  ids() { return Array.from({ length: this.n }, (_, i) => i) }
  d(a, b) { return Math.hypot(this.x[a] - this.x[b], this.y[a] - this.y[b]) }
  closest(x, y) { let b = 0, bd = 1e9; for (let i = 0; i < this.n; i++) { const q = Math.hypot(this.x[i] - x, this.y[i] - y); if (q < bd) { bd = q; b = i } } return b }
  count() { return this.cand.reduce((a, b) => a + b, 0) }

  routes(from = this.me) {
    const D = new Float64Array(this.n).fill(1e9), prev = new Int32Array(this.n).fill(-1), done = new Uint8Array(this.n)
    D[from] = 0
    for (;;) { // ponytail: O(n^2) Dijkstra, fine for the few hundred corners in a zone
      let u = -1
      for (let i = 0; i < this.n; i++) if (!done[i] && D[i] < 1e9 && (u < 0 || D[i] < D[u])) u = i
      if (u < 0) return { D, prev }
      done[u] = 1
      for (const [v, w] of this.adj[u]) if (D[u] + w < D[v]) { D[v] = D[u] + w; prev[v] = u }
    }
  }
  route(to) { const { prev } = this.routes(), p = [to]; while (p[0] !== this.me && prev[p[0]] >= 0) p.unshift(prev[p[0]]); return p }

  look() {
    for (let i = 0; i < this.n; i++) if (this.cand[i] && this.d(i, this.me) <= SIGHT) { if (i === this.spot) this.found = true; else this.cand[i] = 0 }
    return this.found
  }
  /** Walk one block. Returns true when the hider comes into view. */
  step(to) {
    this.minutes += this.d(this.me, to) / PACE
    this.me = to
    this.path.push(to)
    return this.look()
  }

  letter(i) {
    const c = {}
    for (const [, , s] of this.adj[i]) if (this.names[s]) c[this.names[s]] = (c[this.names[s]] || 0) + 1
    const best = Object.keys(c).sort((a, b) => c[b] - c[a] || (a < b ? -1 : 1))[0]
    return best ? best[0].toUpperCase() : 'No name'
  }
  nextTo(i) {
    let b = null, bd = 1e9
    for (const p of this.pois) { const q = Math.hypot(p.x - this.x[i], p.y - this.y[i]); if (q < bd) { bd = q; b = p } }
    return b ? b.kind.replace(/_/g, ' ') : 'nothing mapped'
  }
  oracle(k) {
    const { me, mark } = this
    return { warm: (i) => this.d(i, me) < this.d(i, mark) ? 'Hotter' : 'Colder', near: (i) => this.d(i, me) <= 150 ? 'Yes' : 'No', place: (i) => this.nextTo(i), street: (i) => this.letter(i) }[k]
  }
  can(k) { return k !== 'warm' || this.d(this.me, this.mark) >= 60 }
  clue(k) {
    if (!this.can(k)) return null
    this.minutes += CLUES[k][1]
    const f = this.oracle(k), a = f ? f(this.spot) : 'Sent'
    if (f) for (let i = 0; i < this.n; i++) if (this.cand[i] && f(i) !== a) this.cand[i] = 0
    if (k === 'warm') this.mark = this.me
    this.log.push({ k, a })
    return a
  }
}
