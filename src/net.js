// The transit network: geometry, timetable lookups and earliest-arrival routing. No DOM, no game rules.

const RAD = Math.PI / 180
export function dist(lat1, lon1, lat2, lon2) {
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * RAD) * 111320
  return Math.hypot(x, (lat2 - lat1) * 110574)
}

export function decode(flat, from = 0) {
  const out = []
  let x = 0, y = 0
  for (let i = from; i < flat.length; i += 2) {
    x += flat[i]; y += flat[i + 1]
    out.push([x / 1e5, y / 1e5])
  }
  return out
}

const INF = 1e9

export class Net {
  constructor(d, change) {
    Object.assign(this, { d, change, n: d.names.length, names: d.names, lat: d.lat, lon: d.lon, routes: d.routes, heads: d.heads })
    this.nTrips = d.trips.length / 5
    const pat = (t) => d.patterns[d.trips[t * 5]]
    let m = 0
    for (let t = 0; t < this.nTrips; t++) m += pat(t).length - 1
    const dep = new Int32Array(m), arr = new Int32Array(m), from = new Uint16Array(m), to = new Uint16Array(m), trip = new Int32Array(m), idx = new Uint8Array(m)
    let c = 0
    for (let t = 0; t < this.nTrips; t++) {
      const p = pat(t), f = d.profiles[d.trips[t * 5 + 1]]
      let now = d.trips[t * 5 + 2]
      for (let i = 0; i < p.length - 1; i++) {
        dep[c] = now; from[c] = p[i]; to[c] = p[i + 1]; trip[c] = t; idx[c] = i
        arr[c] = now + f[i * 2]
        now = arr[c++] + f[i * 2 + 1]
      }
    }
    // Two-key sort: a train calling twice in the same minute must keep its own order.
    const order = Uint32Array.from({ length: m }, (_, i) => i).sort((a, b) => dep[a] - dep[b] || arr[a] - arr[b] || a - b)
    const pick = (A) => { const B = new A.constructor(m); for (let i = 0; i < m; i++) B[i] = A[order[i]]; return B }
    Object.assign(this, { m, cDep: pick(dep), cArr: pick(arr), cFrom: pick(from), cTo: pick(to), cTrip: pick(trip), cIdx: pick(idx) })

    this.foot = Array.from({ length: this.n }, () => [])
    for (const [a, b, s] of d.foot) { this.foot[a].push([b, s]); this.foot[b].push([a, s]) }
    this.departures = new Uint16Array(this.n)
    this.lines = Array.from({ length: this.n }, () => new Set())
    for (let t = 0; t < this.nTrips; t++) {
      const p = pat(t), r = d.trips[t * 5 + 3]
      p.forEach((s, i) => { this.lines[s].add(r); if (i < p.length - 1) this.departures[s]++ })
    }
    this.stationsOf = Array.from({ length: d.routes.length }, () => new Set())
    this.lines.forEach((ls, s) => ls.forEach((r) => this.stationsOf[r].add(s)))
    this.segs = new Map(d.segs.map((s) => [s[0] + ',' + s[1], s]))
    this.paths = new Map()
  }

  route(t) { return this.d.routes[this.d.trips[t * 5 + 3]] }
  head(t) { return this.d.heads[this.d.trips[t * 5 + 4]] }

  /** Every call of a trip as {s, arr, dep}. */
  stops(t) {
    const { d } = this, p = d.patterns[d.trips[t * 5]], f = d.profiles[d.trips[t * 5 + 1]]
    let now = d.trips[t * 5 + 2]
    const out = [{ s: p[0], arr: now, dep: now }]
    for (let i = 1; i < p.length; i++) {
      const arr = now + f[(i - 1) * 2]
      now = arr + f[(i - 1) * 2 + 1]
      out.push({ s: p[i], arr, dep: now })
    }
    return out
  }

  /** First connection index departing at or after t. */
  firstConn(t) {
    let lo = 0, hi = this.m
    while (lo < hi) { const k = (lo + hi) >> 1; this.cDep[k] < t ? (lo = k + 1) : (hi = k) }
    return lo
  }

  /** Next departures from a station, soonest first. */
  board(s, t, limit = 12, horizon = 6 * 3600) {
    const out = []
    for (let c = this.firstConn(t); c < this.m && this.cDep[c] <= t + horizon && out.length < limit; c++)
      if (this.cFrom[c] === s) out.push({ trip: this.cTrip[c], i: this.cIdx[c], dep: this.cDep[c] })
    return out
  }

  /**
   * Earliest arrival everywhere, by connection scan.
   * src: {s, t} standing at a station, or {trip, i, t} aboard and past call i. delay shifts that one trip.
   */
  earliest({ s = -1, trip = -1, i = 0, t, delay = 0, until = INF, holdUntil = 0 }) {
    const { n, cDep, cArr, cFrom, cTo, cTrip, cIdx } = this
    const arr = new Int32Array(n).fill(INF), ready = new Int32Array(n).fill(INF)
    const via = new Array(n).fill(null)
    const on = new Int32Array(this.nTrips).fill(-1)
    const walk = (a, at) => {
      for (const [b, w] of this.foot[a]) if (at + w < arr[b]) {
        arr[b] = at + w; ready[b] = at + w + 30; via[b] = { walk: a, dur: w }
      }
    }
    if (s >= 0) { arr[s] = t; ready[s] = Math.max(t, holdUntil); walk(s, t) }
    if (trip >= 0) {
      on[trip] = i
      this.stops(trip).forEach((c, j) => {
        const at = c.arr + delay
        if (j > i && at < arr[c.s]) {
          arr[c.s] = at; ready[c.s] = at + this.change; via[c.s] = { trip, i, j }
          walk(c.s, at)
        }
      })
    }
    for (let c = this.firstConn(t); c < this.m && cDep[c] <= until; c++) {
      const k = cTrip[c]
      if (k === trip) continue
      if (on[k] < 0) {
        if (ready[cFrom[c]] > cDep[c]) continue
        on[k] = cIdx[c]
      }
      const b = cTo[c]
      if (cArr[c] < arr[b]) {
        arr[b] = cArr[c]; ready[b] = Math.min(ready[b], cArr[c] + this.change)
        via[b] = { trip: k, i: on[k], j: cIdx[c] + 1 }
        walk(b, cArr[c])
      }
    }
    return { arr, via, src: s, aboard: trip }
  }

  /** Unwind an earliest() result into legs: {trip,i,j} rides and {walk,to,dur}. */
  journey(res, dest) {
    if (res.arr[dest] >= INF) return null
    const legs = []
    for (let s = dest, guard = 0; s !== res.src && res.via[s] && guard < 60; guard++) {
      const v = res.via[s]
      if (v.walk !== undefined) { legs.push({ walk: v.walk, to: s, dur: v.dur }); s = v.walk } else {
        legs.push({ trip: v.trip, i: v.i, j: v.j })
        if (v.trip === res.aboard) break
        s = this.d.patterns[this.d.trips[v.trip * 5]][v.i]
      }
    }
    return legs.reverse()
  }

  /** Track geometry between two consecutive calls, with cumulative metres. */
  path(a, b) {
    const key = a + ',' + b
    let p = this.paths.get(key)
    if (p) return p
    const seq = [a, ...(this.d.via[key] || []), b], pts = []
    for (let i = 0; i < seq.length - 1; i++) {
      const f = this.segs.get(seq[i] + ',' + seq[i + 1]), r = f ? null : this.segs.get(seq[i + 1] + ',' + seq[i])
      const g = f ? decode(f, 2) : r ? decode(r, 2).reverse() : [[this.lon[seq[i]], this.lat[seq[i]]], [this.lon[seq[i + 1]], this.lat[seq[i + 1]]]]
      pts.push(...(i ? g.slice(1) : g))
    }
    const cum = [0]
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1][1], pts[i - 1][0], pts[i][1], pts[i][0]))
    p = { pts, cum }
    this.paths.set(key, p)
    return p
  }

  along(a, b, frac) {
    const { pts, cum } = this.path(a, b), want = cum[cum.length - 1] * Math.min(1, Math.max(0, frac))
    let i = 1
    while (i < cum.length - 1 && cum[i] < want) i++
    const f = cum[i] === cum[i - 1] ? 0 : (want - cum[i - 1]) / (cum[i] - cum[i - 1])
    return { lon: pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, lat: pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f }
  }

  nearest(lat, lon) {
    let b = 0, bd = INF
    for (let s = 0; s < this.n; s++) { const d = dist(lat, lon, this.lat[s], this.lon[s]); if (d < bd) { bd = d; b = s } }
    return b
  }
}
