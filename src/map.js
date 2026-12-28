// Everything drawn on the map. Knows about stations and shapes, not about rules.
import { Map as GLMap, Marker, LngLatBounds } from '../vendor/maplibre-gl.mjs'
import { decode, dist } from './net.js'
import { MAPS } from './maps.js'

export const DUSK = '#2e3b63'
const INK = '#1b2440', LAND = '#eef2e4', SEA = '#b9d6e6', PAPER = '#dfe6ea'
export const SPLIT = ['#ffb81c', '#3f7de0', '#e2527c', '#22a884', '#8b5fd3', '#f07f3c', '#5bb5d6', '#a8a13a']
const FONT = ['Noto Sans Regular'], BOLD = ['Noto Sans Bold']
const name = ['coalesce', ['get', 'name:latin'], ['get', 'name']]
const omt = (id, type, layer, paint, extra = {}) => ({ id, type, source: 'omt', 'source-layer': layer, paint, ...extra })
const by = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops]
const empty = { type: 'FeatureCollection', features: [] }
const fc = (features) => ({ type: 'FeatureCollection', features })
const line = (coordinates, properties = {}) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } })
const point = (lon, lat, properties = {}, id) => ({ type: 'Feature', id, properties, geometry: { type: 'Point', coordinates: [lon, lat] } })
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

const style = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {
    omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
    mask: { type: 'geojson', data: empty }, cells: { type: 'geojson', data: empty, tolerance: 0.05 }, track: { type: 'geojson', data: empty },
    stations: { type: 'geojson', data: empty }, trail: { type: 'geojson', data: empty }, plan: { type: 'geojson', data: empty },
    hint: { type: 'geojson', data: empty }, zone: { type: 'geojson', data: empty },
  },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': LAND } },
    omt('wood', 'fill', 'landcover', { 'fill-color': ['match', ['get', 'class'], 'wood', '#dbe8cf', 'ice', '#ffffff', '#e8efdb'], 'fill-opacity': 0.8 }),
    omt('park', 'fill', 'park', { 'fill-color': '#d6e8c8', 'fill-opacity': 0.6 }, { minzoom: 9 }),
    omt('urban', 'fill', 'landuse', { 'fill-color': '#e6e4dc', 'fill-opacity': by(8, 0.9, 13, 0.5) }, { filter: ['==', ['get', 'class'], 'residential'] }),
    omt('water', 'fill', 'water', { 'fill-color': SEA }),
    omt('river', 'line', 'waterway', { 'line-color': SEA, 'line-width': by(8, 0.6, 14, 2.5) }, { minzoom: 8 }),
    omt('building', 'fill', 'building', { 'fill-color': '#d9d6cc', 'fill-opacity': by(14, 0, 15, 0.9) }, { minzoom: 14 }),
    omt('road-small', 'line', 'transportation', { 'line-color': '#ffffff', 'line-width': by(12, 0.5, 16, 6, 18, 16) }, { minzoom: 12, filter: ['match', ['get', 'class'], ['minor', 'service', 'path', 'tertiary'], true, false] }),
    omt('road', 'line', 'transportation', { 'line-color': '#ffffff', 'line-width': by(7, 0.4, 12, 1.8, 16, 10, 18, 22) }, { minzoom: 7, filter: ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary'], true, false] }),
    omt('rail', 'line', 'transportation', { 'line-color': '#8f97a8', 'line-width': by(11, 0.6, 16, 2) }, { minzoom: 11, filter: ['==', ['get', 'class'], 'rail'] }),
    { id: 'mask', type: 'fill', source: 'mask', paint: { 'fill-color': PAPER, 'fill-opacity': by(7, 0.82, 13, 0.6) } },
    omt('border', 'line', 'boundary', { 'line-color': '#7c88a3', 'line-width': by(4, 0.7, 10, 1.4), 'line-dasharray': [3, 2] }, { filter: ['all', ['<=', ['coalesce', ['get', 'admin_level'], 99], 4], ['!=', ['get', 'maritime'], 1]] }),
    { id: 'dusk', type: 'fill', source: 'cells', paint: { 'fill-color': DUSK, 'fill-opacity': by(12, ['*', ['coalesce', ['feature-state', 'dark'], 0], 0.66], 15, ['*', ['coalesce', ['feature-state', 'dark'], 0], 0.25]), 'fill-antialias': false } },
    { id: 'tint', type: 'fill', source: 'cells', paint: { 'fill-color': ['coalesce', ['feature-state', 'tint'], INK], 'fill-opacity': ['case', ['==', ['typeof', ['feature-state', 'tint']], 'string'], ['case', ['==', ['feature-state', 'tint'], DUSK], 0.72, 0.55], 0] } },
    { id: 'track-case', type: 'line', source: 'track', paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': by(5, 1.4, 9, 3, 13, 6) } },
    { id: 'track', type: 'line', source: 'track', paint: { 'line-color': ['get', 'c'], 'line-opacity': 0.85, 'line-width': by(5, 0.6, 9, 1.5, 13, 3.2) } },
    { id: 'trail', type: 'line', source: 'trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': INK, 'line-width': by(5, 2.5, 12, 5), 'line-opacity': 0.75 } },
    { id: 'plan-case', type: 'line', source: 'plan', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': by(5, 6, 12, 10) } },
    { id: 'plan', type: 'line', source: 'plan', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#e0263f', 'line-width': by(5, 3, 12, 5.5) } },
    { id: 'stations', type: 'circle', source: 'stations', paint: {
      'circle-color': ['coalesce', ['feature-state', 'tint'], ['case', ['==', ['feature-state', 'out'], true], '#8d97b3', '#ffffff']],
      'circle-radius': by(5, ['case', ['==', ['feature-state', 'out'], true], 0.4, 1.5], 8, ['case', ['==', ['feature-state', 'out'], true], 1, 2.8], 10, ['case', ['==', ['feature-state', 'out'], true], 2.2, 4.8], 14, 8),
      'circle-stroke-color': INK, 'circle-stroke-width': by(5, ['case', ['==', ['feature-state', 'out'], true], 0, 0.7], 10, ['case', ['==', ['feature-state', 'out'], true], 0, 1.8]),
    } },
    { id: 'hint-fill', type: 'fill', source: 'hint', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#ffb81c', 'fill-opacity': 0.08 } },
    { id: 'hint', type: 'line', source: 'hint', filter: ['!=', ['geometry-type'], 'Point'], paint: { 'line-color': INK, 'line-width': 3.5 } },
    { id: 'hint-point', type: 'circle', source: 'hint', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 5, 'circle-color': INK, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } },
    { id: 'hint-label', type: 'symbol', source: 'hint', filter: ['==', ['geometry-type'], 'Point'], layout: { 'text-field': ['get', 'name'], 'text-font': BOLD, 'text-size': 11.5, 'text-offset': [0, 1.1], 'text-anchor': 'top' }, paint: { 'text-color': INK, 'text-halo-color': '#fff', 'text-halo-width': 1.6 } },
    { id: 'zone-edge', type: 'line', source: 'zone', filter: ['==', ['get', 'k'], 'edge'], paint: { 'line-color': '#7c88a3', 'line-width': 2, 'line-opacity': 0.5 } },
    { id: 'zone-ring', type: 'line', source: 'zone', filter: ['==', ['get', 'k'], 'ring'], paint: { 'line-color': INK, 'line-width': 2.5, 'line-dasharray': [2, 1.6] } },
    { id: 'zone-walked', type: 'line', source: 'zone', filter: ['==', ['get', 'k'], 'walked'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': INK, 'line-width': 5, 'line-opacity': 0.7 } },
    omt('road-name', 'symbol', 'transportation_name', { 'text-color': '#4b566f', 'text-halo-color': '#fff', 'text-halo-width': 1.5 }, { minzoom: 13.5, layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': FONT, 'text-size': 11.5 } }),
    omt('poi', 'symbol', 'poi', { 'text-color': '#6a5a34', 'text-halo-color': '#fff', 'text-halo-width': 1.4 }, { minzoom: 15.4, layout: { 'text-field': name, 'text-font': FONT, 'text-size': 10.5, 'text-max-width': 7 } }),
    omt('sea-name', 'symbol', 'water_name', { 'text-color': '#4f7f9c' }, { layout: { 'text-field': name, 'text-font': ['Noto Sans Italic'], 'text-size': 12 } }),
    omt('place', 'symbol', 'place', { 'text-color': '#3b4662', 'text-halo-color': 'rgba(255,255,255,.85)', 'text-halo-width': 1.5 }, { maxzoom: 12, filter: ['match', ['get', 'class'], ['city', 'town'], true, false], layout: { 'text-field': name, 'text-font': FONT, 'text-size': by(5, 11, 10, 14), 'symbol-sort-key': ['get', 'rank'] } }),
    { id: 'station-name', type: 'symbol', source: 'stations', minzoom: 9.5, layout: { 'text-field': ['get', 'name'], 'text-font': BOLD, 'text-size': by(9, 10.5, 14, 13), 'text-anchor': 'top', 'text-offset': [0, 0.7], 'text-optional': true, 'symbol-sort-key': ['-', 0, ['get', 'busy']] }, paint: { 'text-color': INK, 'text-halo-color': '#fff', 'text-halo-width': 1.7 } },
    { id: 'zone-node', type: 'circle', source: 'zone', filter: ['==', ['get', 'k'], 'node'], paint: { 'circle-color': ['case', ['get', 'on'], ['get', 'c'], '#8d97b3'], 'circle-radius': ['case', ['get', 'on'], 7, 2.5], 'circle-stroke-color': INK, 'circle-stroke-width': ['case', ['get', 'on'], 1.4, 0], 'circle-opacity': ['case', ['get', 'on'], 1, 0.6] } },
  ],
}

const ringFix = (r) => (r.push(r[0]), r)

export class Board {
  constructor(el) {
    this.map = new GLMap({ container: el, style, center: [4, 50], zoom: 3.6, attributionControl: { compact: true, customAttribution: `Timetables: MTA, NYC Ferry, NYC DOT, geOps, TFI${MAPS.gb ? ', Rail Delivery Group' : ''}` }, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: 18.5 })
    this.map.touchZoomRotate.disableRotation()
    this.map.keyboard.disableRotation()
    this.ready = new Promise((r) => this.map.once('load', r))
    this.shade = new Map()
    this.onStation = this.onPoint = this.onTap = null
    this.map.on('click', (e) => {
      if (this.onPoint) return this.onPoint(e.lngLat)
      if (this.onTap?.(e.lngLat)) return
      const s = this.pick(e.point)
      if (s >= 0) this.onStation?.(s)
    })
    this.map.on('mousemove', (e) => { this.map.getCanvas().style.cursor = this.onPoint || this.pick(e.point) >= 0 ? 'pointer' : '' })
  }

  pick(p) {
    if (!this.net) return -1
    const R = 16, hits = this.map.queryRenderedFeatures([[p.x - R, p.y - R], [p.x + R, p.y + R]], { layers: ['stations'] })
    let b = -1, bd = 1e9
    for (const f of hits) {
      const q = this.map.project([this.net.lon[f.id], this.net.lat[f.id]]), d = Math.hypot(q.x - p.x, q.y - p.y) + (this.shade.get(f.id) ? 6 : 0)
      if (d < bd) { bd = d; b = f.id }
    }
    return b
  }

  /** The part of the screen no plate covers. */
  pad() {
    const box = (id) => { const e = document.getElementById(id), b = e && !e.hidden && e.getBoundingClientRect(); return b && b.height ? b : null }
    const small = innerWidth < 760, bench = box('bench'), top = Math.max(box('plate')?.bottom ?? 0, box('hud')?.bottom ?? 0), d = box('drawer')
    const bottom = bench ? innerHeight - bench.top : 0
    return { top: Math.min(top + 24, innerHeight * 0.3), bottom: Math.min(bottom + 24, innerHeight * 0.55), left: d && !small ? d.right + 30 : small ? 26 : 70, right: small ? 26 : 70 }
  }
  inside(lon, lat, m = 0) { const p = this.pad(), q = this.map.project([lon, lat]); return q.x > p.left - m && q.x < innerWidth - p.right + m && q.y > p.top - m && q.y < innerHeight - p.bottom + m }
  /** Bring stations into view, unless most of them already are. */
  reveal(list, max) { if (list.filter((s) => this.inside(this.net.lon[s], this.net.lat[s], 20)).length < list.length * 0.85) this.fitStations(list, max) }
  follow(lon, lat) { if (!this.map.isMoving() && !this.inside(lon, lat)) this.map.easeTo({ center: [lon, lat], padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: reduced ? 0 : 700 }) }
  nearest({ lng, lat }) { let b = 0, bd = 1e12; for (let s = 0; s < this.net.n; s++) { const q = dist(this.net.lat[s], this.net.lon[s], lat, lng); if (q < bd) { bd = q; b = s } } return b }

  fit(points, max = 13) {
    if (!points.length) return
    const b = new LngLatBounds()
    points.forEach((p) => b.extend(p))
    this.map.fitBounds(b, { padding: this.pad(), maxZoom: max, duration: reduced ? 0 : 900 })
  }
  fitStations(list, max) { this.fit(list.map((s) => [this.net.lon[s], this.net.lat[s]]), max) }
  peek(cfg) {
    const p = this.pad(), offset = [((p.left ?? 0) - (p.right ?? 0)) / 2, ((p.top ?? 0) - (p.bottom ?? 0)) / 2]
    this.map.flyTo({ center: cfg.center, zoom: innerWidth < 760 ? cfg.zoom - 0.9 : cfg.zoom, offset, duration: reduced ? 0 : 1400 })
  }

  load(net) {
    this.net = net
    const { d } = net, src = (n) => this.map.getSource(n)
    src('cells').setData(fc(d.cells.map((polys, s) => ({ type: 'Feature', id: s, properties: {}, geometry: { type: 'MultiPolygon', coordinates: polys.map((p) => p.map((r) => decode(r))) } }))))
    src('mask').setData(fc([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ringFix([[-179, -85], [179, -85], [179, 85], [-179, 85]]), ...d.outline.map((r) => decode(r))] } }]))
    const colour = {}
    if (d.id === 'nyc') for (let t = 0; t < d.trips.length; t += 5) { const p = d.patterns[d.trips[t]], c = d.routes[d.trips[t + 3]][1]; for (let i = 1; i < p.length; i++) colour[p[i - 1] + ',' + p[i]] ||= '#' + c }
    // A long two-point piece means no mapped track was found; leave it off rather than draw a fake line.
    const real = d.segs.filter((g) => g.length > 6 || dist(net.lat[g[0]], net.lon[g[0]], net.lat[g[1]], net.lon[g[1]]) < 15e3)
    src('track').setData(fc(real.map((g) => line(decode(g, 2), { c: colour[g[0] + ',' + g[1]] || colour[g[1] + ',' + g[0]] || '#55617f' }))))
    src('stations').setData(fc(net.names.map((n, s) => point(net.lon[s], net.lat[s], { name: n, busy: net.departures[s] }, s))))
    this.map.removeFeatureState({ source: 'cells' })
    this.map.removeFeatureState({ source: 'stations' })
    this.shade = new Map()
    this.set({ trail: [], plan: [] })
    this.hint(null)
    this.zone(null)
  }

  /** Let dusk fall on ruled-out stations, spreading outwards from the seeker. */
  dusk(cand, from) {
    const { net, map } = this, changed = []
    for (let s = 0; s < net.n; s++) {
      const out = !cand[s]
      if (out !== !!this.shade.get(s)) {
        changed.push([s, out ? 1 : 0, from ? dist(net.lat[s], net.lon[s], from.lat, from.lon) : 0])
        this.shade.set(s, out)
        map.setFeatureState({ source: 'stations', id: s }, { out })
      }
    }
    if (!changed.length) return
    const far = Math.max(1, ...changed.map((c) => c[2])), t0 = performance.now(), token = (this.duskToken = {})
    let left = changed
    const tick = () => {
      if (token !== this.duskToken) { for (const [s, to] of left) map.setFeatureState({ source: 'cells', id: s }, { dark: to }); return }
      const t = reduced || !from ? 1e9 : performance.now() - t0
      left = left.filter(([s, to, d]) => {
        const k = Math.min(1, Math.max(0, (t - (d / far) * 700) / 350))
        if (k > 0) map.setFeatureState({ source: 'cells', id: s }, { dark: to ? k : 1 - k })
        return k < 1
      })
      if (left.length) requestAnimationFrame(tick)
    }
    tick()
  }

  /** Colour stations by the answer they would give. groups: [[colour, stations], ...] or null to clear. */
  tint(groups) {
    const { map } = this
    for (const s of this.tinted || []) for (const source of ['cells', 'stations']) map.setFeatureState({ source, id: s }, { tint: null })
    this.tinted = []
    groups?.forEach(([tint, g]) => g.forEach((s) => { for (const source of ['cells', 'stations']) map.setFeatureState({ source, id: s }, { tint }); this.tinted.push(s) }))
  }

  set({ trail, plan }) {
    if (trail) this.map.getSource('trail').setData(fc(trail.map((c) => line(c))))
    if (plan) this.map.getSource('plan').setData(fc(plan.map((c) => line(c))))
  }

  /** Guide shapes for a question: {circle:{lat,lon,r}} | {between:[a,b]} | {points:[[name,lat,lon]]}. */
  hint(h) {
    const f = []
    if (h?.circle) {
      const { lat, lon, r } = h.circle, ring = []
      for (let i = 0; i <= 90; i++) { const a = (i / 45) * Math.PI, la = lat + (Math.sin(a) * r) / 110574; ring.push([lon + (Math.cos(a) * r) / (111320 * Math.cos((lat + la) / 2 * Math.PI / 180)), la]) }
      f.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } })
    }
    if (h?.between) {
      const [a, b] = h.between, m = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 }, k = Math.cos(m.lat * Math.PI / 180)
      const dx = (b.lon - a.lon) * k, dy = b.lat - a.lat, L = Math.hypot(dx, dy) || 1, R = 9
      // Many short pieces: one long one would miss the midpoint, because the projection stretches with latitude.
      f.push(line(Array.from({ length: 121 }, (_, i) => { const t = ((i - 60) / 60) * R; return [m.lon - (dy / L) * t / k, m.lat + (dx / L) * t] })))
    }
    for (const [n, lat, lon] of h?.points || []) f.push(point(lon, lat, { name: n }))
    this.map.getSource('hint').setData(fc(f))
  }

  marker(key, kind, lat, lon) {
    this.markers ||= {}
    if (lat == null) { this.markers[key]?.remove(); delete this.markers[key]; return }
    if (!this.markers[key]) {
      const el = document.createElement('div')
      el.className = `pin pin-${kind}`
      this.markers[key] = new Marker({ element: el, anchor: kind === 'me' || kind === 'aim' ? 'center' : 'bottom' }).setLngLat([lon, lat]).addTo(this.map)
    }
    this.markers[key].setLngLat([lon, lat])
  }
  clearMarkers() { for (const k in this.markers) this.marker(k); this.handle(null) }

  /** The grip that reshapes a question on the map. at: {lat, lon} or {lat, lon, r} for a ring. */
  handle(at, onDrag) {
    if (!at) { this.grip?.remove(); this.grip = null; return }
    if (this.dragging) return
    if (!this.grip) {
      const el = document.createElement('div')
      el.className = 'pin grip'
      this.grip = new Marker({ element: el, anchor: 'center', draggable: true }).setLngLat([at.lon, at.lat]).addTo(this.map)
      this.grip.on('dragstart', () => { this.dragging = true })
      this.grip.on('drag', () => this.onGrip(this.grip.getLngLat()))
      this.grip.on('dragend', () => { this.dragging = false; this.onGrip(this.grip.getLngLat(), true) })
    }
    this.onGrip = onDrag
    this.grip.getElement().classList.toggle('ring', !!at.r)
    this.grip.setLngLat(at.r ? this.onRing(at) : [at.lon, at.lat])
  }
  /** A point on the ring that is on screen, if there is one. */
  onRing({ lat, lon, r }) {
    const at = (deg) => { const a = (deg * Math.PI) / 180, la = lat + (Math.sin(a) * r) / 110574; return [lon + (Math.cos(a) * r) / (111320 * Math.cos((((lat + la) / 2) * Math.PI) / 180)), la] }
    const spots = [0, 180, 30, 150, -30, 210, 60, 120, 90, -60, 240, -90].map(at)
    return spots.find((p) => this.inside(...p)) || spots[0]
  }

  // ----- the endgame -----

  /** colours: node -> colour, for previewing a clue. */
  zone(z, s, colours) {
    if (!z) { this.map.getSource('zone').setData(empty); return }
    const ll = this.zoneLL(s), f = [], ring = []
    for (let i = 0; i <= 72; i++) ring.push(ll(402 * Math.cos((i / 36) * Math.PI), 402 * Math.sin((i / 36) * Math.PI)))
    f.push(line(ring, { k: 'ring' }))
    z.adj.forEach((es, a) => es.forEach(([b]) => a < b && f.push(line([ll(z.x[a], z.y[a]), ll(z.x[b], z.y[b])], { k: 'edge' }))))
    if (z.path.length > 1) f.push(line(z.path.map((i) => ll(z.x[i], z.y[i])), { k: 'walked' }))
    for (let i = 0; i < z.n; i++) f.push(point(...ll(z.x[i], z.y[i]), { k: 'node', on: !!z.cand[i], c: colours?.[i] || '#ffb81c' }))
    this.map.getSource('zone').setData(fc(f))
  }
  zoneLL(s) { const la = this.net.lat[s], lo = this.net.lon[s], k = 111320 * Math.cos((la * Math.PI) / 180); return (x, y) => [lo + x / k, la + y / 110570] }
  zoneXY(s, { lng, lat }) { const la = this.net.lat[s], lo = this.net.lon[s]; return [(lng - lo) * 111320 * Math.cos((la * Math.PI) / 180), (lat - la) * 110570] }
  detail(on) { for (const l of ['dusk', 'tint', 'track', 'track-case', 'trail', 'plan', 'plan-case', 'mask', 'stations', 'station-name']) this.map.setLayoutProperty(l, 'visibility', on ? 'none' : 'visible') }
}
