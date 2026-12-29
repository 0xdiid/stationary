import { Net, dist } from './net.js'
import { MAPS, CATS } from './maps.js'
import { Game, prepare, hash, clock, cap, fmtDist, cardInfo, isTime, CARDS, LEVELS, poiName } from './game.js'
import { Zone, CLUES } from './zone.js'
import { botDecide, botStep, zoneStep } from './bot.js'
import { Board, SPLIT, DUSK } from './map.js'
import { TUTORIAL, STEPS, stepOf } from './tutorial.js'
import { dayNumber, minutesLeft, dailyGame, streak } from './daily.js'

const $ = (q) => document.querySelector(q)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const dur = (m) => (m = Math.round(m), m < 60 ? `${m} min` : `${(m / 60) | 0} h ${String(m % 60).padStart(2, '0')}`)
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('stationary:' + k)) ?? d } catch { return d } }, set: (k, v) => { try { localStorage.setItem('stationary:' + k, JSON.stringify(v)) } catch { /* private mode: play on without saves */ } }, del: (k) => { try { localStorage.removeItem('stationary:' + k) } catch { /* same */ } } }

const board = new Board('map')
window.stationary = { board, get g() { return S.g }, get S() { return S } } // console access, handy for bug reports
const S = { screen: 'home', map: store.get('map', 'ch'), level: store.get('level', 'normal'), sel: -1, q: null, target: undefined, future: null, drawer: null, last: {}, memo: new Map(), run: false, speed: 1, g: null, z: null }

// ---------- loading ----------

const worlds = {}, shards = {}
async function getJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error(`${u} returned ${r.status}`); return r.json() }
const loadWorld = (id) => (worlds[id] ||= getJSON(`data/${id}.json`).then((d) => prepare(new Net(d, MAPS[id].change))).catch((e) => { delete worlds[id]; throw e }))
const zoneData = async (id, s) => (await (shards[id + s % 32] ||= getJSON(`data/${id}/${s % 32}.json`).catch((e) => { delete shards[id + s % 32]; throw e })))[s]

async function openWorld(id) {
  S.busy = `Loading ${MAPS[id].name}`
  render()
  try {
    const [w] = await Promise.all([loadWorld(id), board.ready])
    if (board.net !== w.net) board.load(w.net)
    S.w = w
    return w
  } catch (e) {
    toast('That map did not load', `${e.message}. Check your connection and try again.`, 'bad')
    S.screen = 'home'
    return null
  } finally { S.busy = null }
}

// ---------- starting a game ----------

const days = () => store.get('days', {})
const newSeed = () => Math.random().toString(36).slice(2, 8)

const guided = () => !!S.g && !!S.opts?.tutorial
async function tutorial() {
  const w = await openWorld(TUTORIAL.map)
  if (w) start({ ...TUTORIAL, hider: w.net.names.indexOf(TUTORIAL.station) }); else render()
}
async function start({ map, level, seed, hider, spot, daily, par, challenge, tutorial }) {
  const w = await openWorld(map)
  if (!w) return render()
  S.opts = { map, level, seed, hider: hider ?? null, spot: spot ?? null, daily, par, challenge, tutorial }
  enter(new Game(w, S.opts))
  save()
  chime([392, 523, 659])
}
function enter(g, zoneSave = null) {
  resetBoard()
  Object.assign(S, { g, screen: g.human ? 'watch' : 'play', sel: -1, q: null, target: undefined, future: null, drawer: null, clue: null, pick: null, run: g.human, hold: false, z: null, zoneSave, par: null, started: false, shown: null })
  board.dusk(g.cand, null)
  drawAll()
  render()
  board.fitStations(g.list())
  if (g.phase === 'zone') enterZone()
}
function resetBoard() { board.clearMarkers(); board.tint(null); board.hint(null); board.zone(null); board.detail(false); board.set({ trail: [], plan: [] }) }
function goHome(free = false) {
  save()
  if (guided()) store.set('taught', true)
  resetBoard()
  Object.assign(S, { screen: 'home', free, g: null, z: null, run: false, busy: null, q: null, sel: -1, drawer: null, pick: null })
  history.replaceState(null, '', location.pathname)
  render()
  showMap()
}
/** The first screen is the daily game unless the player asks for free play or follows a friend's link. */
const homeMap = () => (S.free || S.invite ? S.map : dailyGame(dayNumber()).map)
/** Light up the chosen map behind the first screen. */
async function showMap() {
  const id = homeMap()
  board.peek(MAPS[id])
  const w = await loadWorld(id).catch(() => null)
  await board.ready
  if (!w || S.screen !== 'home' || S.busy || homeMap() !== id) return
  if (board.net !== w.net) board.load(w.net)
  S.w = w
  hideMarks()
  board.fitStations(w.hideable)
}
/** The daily game has its own slot, so free play cannot overwrite it. */
const slot = (o) => (typeof o.daily === 'number' ? 'dailysave' : 'save')
function save() { if (S.g && !guided() && S.screen !== 'over' && S.g.phase !== 'over') store.set(slot(S.opts), { game: S.g.save(), zone: S.z ? S.z.save() : S.zoneSave, opts: S.opts }) }
const dailySave = (n) => { const s = store.get('dailysave'); return s?.opts.daily === n ? s : null }
async function resume(key = 'save') {
  const s = store.get(key)
  const w = s && await openWorld(s.game.map)
  if (!w) return render()
  if (w.d.date !== s.game.date || w.net.n <= s.game.hider) { store.del(key); toast('Saved game expired', 'The timetable changed.'); return render() }
  S.opts = s.opts
  if (key === 'save') { S.map = s.game.map; S.opts.daily = undefined }
  enter(Game.restore(w, s.game), s.zone)
}

const pack = (seed, hider, spot) => ((hider * 4096 + spot) ^ (hash('link' + seed) >>> 4)).toString(36)
const unpack = (seed, code) => { const v = parseInt(code, 36) ^ (hash('link' + seed) >>> 4); return [v >> 12, v & 4095] }
const link = (o) => `${location.origin}${location.pathname}#${o.map}.${o.level}.${o.seed}.${pack(o.seed, o.hider, o.spot)}`
async function openLink() {
  const [map, level, seed, code] = location.hash.slice(1).split('.')
  if (!code || !MAPS[map] || !LEVELS[level]) return false
  const [hider, spot] = unpack(seed, code), w = await openWorld(map)
  if (!w) return false
  const zd = w.hideable.includes(hider) && await zoneData(map, hider).catch(() => null)
  if (!zd || spot >= zd.n.length / 2) { toast('Broken link', 'Ask for a new one.', 'bad'); return false }
  save()
  S.map = map
  S.screen = 'home'
  S.invite = { map, level, seed, hider, spot, challenge: true }
  render()
  showMap()
  return true
}

// ---------- time ----------

let last = 0
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000)
  last = now
  const g = S.g
  if (S.run && g?.phase === 'seek' && !g.pending) {
    const rate = { nyc: 2.2, ch: 6, ie: 9, gb: 11 }[g.w.d.id] * 60 * S.speed
    if (g.human) { if (g.nextEvent() === null || S.think) botTurn(); if (!g.pending && g.phase === 'seek' && g.nextEvent() !== null) pass(g.t + dt * rate) }
    else if (g.nextEvent() === null) { S.run = false; render() } else pass(g.t + dt * rate)
  }
  requestAnimationFrame(frame)
}
function pass(to) {
  const ev = S.g.advance(to)
  live()
  if (ev.length) onEvents(ev)
}
function onEvents(ev) {
  const g = S.g
  for (const e of ev) {
    if (e.type === 'board' && e.delay) toast(`${e.delay / 60} minutes late`, '', 'bad')
    if (e.type === 'missed') toast('Missed connection', '', 'bad')
    if (e.type === 'ticket') toast('Lost ticket', `No boarding until ${clock(g.curse.ticket)}.`, 'bad')
    if (e.type === 'doors') toast(`Rolled ${e.a} and ${e.b}`, 'Doors stayed shut. You need 6.', 'bad')
    if (e.type === 'over') return over()
  }
  if (g.human) S.think = true
  if (ev.some((e) => e.type === 'arrive') && !g.plan.length) { S.run = g.human; S.sel = -1 }
  if (ev.some((e) => ['missed', 'ticket', 'doors'].includes(e.type)) && !g.human) S.run = false
  drawAll()
  render()
  save()
}
/** Fast-forward to the end of the current leg. */
function skip() {
  const g = S.g
  for (let i = 0; i < 60; i++) {
    const n = g.nextEvent()
    if (n === null || g.pending) break
    const ev = g.advance(Math.max(n, g.t + 1))
    if (ev.some((e) => e.type !== 'call' && !(e.type === 'board' && !e.delay))) { live(); onEvents(ev); return }
  }
  live(); drawAll(); render()
}

// ---------- drawing ----------

function live() {
  const g = S.g, p = g.pos()
  board.marker('me', 'me', p.lat, p.lon)
  const c = $('#clock'), t = S.z ? g.t + S.z.minutes * 60 : g.t
  if (c) c.textContent = clock(t)
  const b = $('#day i')
  if (b) b.style.width = `${Math.min(100, ((t - g.cfg.seekAt) / (g.cfg.deadline - g.cfg.seekAt)) * 100)}%`
  $('#frame').style.setProperty('--wait', S.z ? 0 : Math.max(0, Math.min(1, (g.replyAt - g.t) / (g.cfg.reply * 60))))
  if (S.run && S.screen === 'play') board.follow(p.lon, p.lat)
  if (g.ride) {
    const n = g.ride.calls[p.i + 1], el = $('#next')
    if (el && n) el.textContent = `${clock(n.arr + g.ride.delay)} ${g.net.names[n.s]}`
  }
}
function legLines(legs, g) {
  const out = []
  for (const l of legs) {
    if (l.walk !== undefined) { out.push([[g.net.lon[l.walk], g.net.lat[l.walk]], [g.net.lon[l.to], g.net.lat[l.to]]]); continue }
    const c = l.calls || g.net.stops(l.trip)
    for (let i = l.i; i < l.j; i++) out.push(g.net.path(c[i].s, c[i + 1].s).pts)
  }
  return out
}
function drawAll() {
  const g = S.g
  if (!g) return
  live()
  board.dusk(g.cand, g.pos())
  const legs = S.sel >= 0 && S.legs ? S.legs : [...(g.ride ? [{ ...g.ride, i: g.pos().i }] : []), ...g.plan]
  board.set({ trail: g.route.map(([a, b]) => g.net.path(a, b).pts), plan: legLines(legs, g) })
  if (g.human) board.marker('hider', 'hider', g.net.lat[g.hider], g.net.lon[g.hider])
  preview()
}
function preview() {
  const g = S.g, q = S.q, at = g.pos()
  if (S.screen === 'watch') return foretell()
  if (!q || S.screen !== 'play') { board.tint(null); board.handle(null); return board.hint(S.sel >= 0 ? { points: [[g.net.names[S.sel], g.net.lat[S.sel], g.net.lon[S.sel]]] } : null) }
  board.hint(shapeOf(q, S.target, at, g))
  if (q.cat === 'radar') board.handle({ ...at, r: +q.key }, (ll, end) => { setRadius(ll); if (end) preview() })
  else if (q.cat === 'whatif') board.handle({ lat: g.net.lat[S.target], lon: g.net.lon[S.target] }, (ll, end) => { setTarget(board.nearest(ll)); if (end) preview() })
  else board.handle(null)
  paint()
}
/** Colour the map by answer, or let dusk fall on all but the answer being held. */
function paint() {
  const out = outcomes(S.g)
  board.tint(!out ? null : S.future === null ? out.map((o) => [o.c, o.l]) : [[DUSK, out.flatMap((o, i) => (i === S.future ? [] : o.l))]])
}
/** While hiding: show what the honest answer would give away. */
function foretell() {
  const g = S.g, p = g.pending
  board.hint(p?.stage === 'answer' ? shapeOf(p.q, p.target, g.pos(), g) : null)
  const m = p?.stage === 'answer' && p.q.cat !== 'photo' && g.split(p.q, p.target)
  board.tint(m ? [[DUSK, [...m].flatMap(([a, l]) => (a === p.truth ? [] : l))]] : null)
}
function hold(i) {
  if (S.future === i) return
  S.future = i
  document.querySelectorAll('.balance button').forEach((b, k) => b.setAttribute('aria-pressed', k === i))
  const out = S.z ? clueOutcomes() : outcomes(S.g), n = S.z ? S.z.count() : S.g.count(), el = $('#count')
  S.rolling = null
  if (el) { el.textContent = i === null ? n : out[i].n; el.classList.toggle('maybe', i !== null) }
  S.z ? drawZone() : paint()
}

// ---------- questions on the map ----------

function setQuestion(q, target) {
  if (!q || S.q?.id === q.id && S.target === target) return
  Object.assign(S, { q, target, future: null })
  S.last[q.cat] = q.key
  chime([900], 0.05, 0.05)
  preview()
  render()
}
function setRadius({ lng, lat }) {
  const at = S.g.pos(), d = Math.max(50, dist(at.lat, at.lon, lat, lng)), off = (q) => Math.abs(Math.log(q.key / d))
  setQuestion(variants(S.g, 'radar').reduce((a, b) => (off(b) < off(a) ? b : a)))
}
function setTarget(s) { if (s !== S.g.at) setQuestion(S.q, s) }
/** A tap on open map reshapes the question in hand. */
function tapMap(ll) {
  if (S.screen !== 'play' || !['radar', 'whatif'].includes(S.q?.cat)) return false
  S.q.cat === 'radar' ? setRadius(ll) : setTarget(board.nearest(ll))
  return true
}
function lever(cat) {
  const g = S.g
  if (S.q?.cat === cat) return drop()
  const all = variants(g, cat), most = (x) => Math.max(...(outcomes(g, x) || [{ n: Math.abs(all.indexOf(x) - all.length / 2) }]).map((o) => o.n))
  const q = all.find((x) => x.key === S.last[cat]) || all.reduce((a, b) => (most(b) < most(a) ? b : a)), here = g.list()
  if (!S.q) S.hold = S.run
  Object.assign(S, { run: false, sel: -1, legs: null, drawer: null, future: null, q: null })
  let target
  if (cat === 'whatif') { // start from the station nearest the middle of what is left
    const c = here.reduce((a, s) => [a[0] + g.net.lat[s] / here.length, a[1] + g.net.lon[s] / here.length], [0, 0]), far = (s) => dist(g.net.lat[s], g.net.lon[s], ...c)
    target = g.w.hideable.filter((s) => s !== g.at).reduce((a, b) => (far(b) < far(a) ? b : a))
  }
  setQuestion(q, target)
  drawAll()
  board.reveal([...here, ...(g.at >= 0 ? [g.at] : [])], 13)
  preview()
}
/** Put the question down and carry on with whatever was moving. */
function drop() {
  Object.assign(S, { q: null, target: undefined, future: null, run: S.hold && S.g.nextEvent() !== null, hold: false })
  drawAll()
  render()
}

const ordered = (m) => new Map([...m].sort((a, b) => ['No', 'Colder', 'Further', 'Out of range'].includes(a[0]) - ['No', 'Colder', 'Further', 'Out of range'].includes(b[0]) || b[1].length - a[1].length))
function shapeOf(q, target, at, g) {
  const { net } = g, st = (s) => ({ lat: net.lat[s], lon: net.lon[s] })
  if (q.cat === 'radar') return { circle: { ...at, r: +q.key } }
  if (q.cat === 'thermo' && q.key !== 'none') return { between: [at, st(q.key)], points: [[net.names[q.key], net.lat[q.key], net.lon[q.key]]] }
  if (q.cat === 'whatif' && target !== undefined) return { between: [at, st(target)], points: [[net.names[target], net.lat[target], net.lon[target]]] }
  if (q.cat === 'tentacle') { const r = g.cfg.tentacle.find((x) => x[0] === q.key)[1]; return { circle: { ...at, r }, points: g.around(q.key, r, at).slice(0, 60).map((i) => g.w.d.pois[q.key][i]) } }
  if (q.cat === 'match' && q.key.startsWith('poi:')) return { points: g.w.d.pois[q.key.slice(4)] }
  return null
}

// ---------- small pieces ----------

let audio
function chime(notes, len = 0.7, vol = 0.11) {
  if (store.get('mute', false)) return
  try {
    audio ||= new AudioContext()
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), v = audio.createGain(), t = audio.currentTime + i * 0.16
      o.frequency.value = f; o.type = 'triangle'
      v.gain.setValueAtTime(0, t); v.gain.linearRampToValueAtTime(vol, t + Math.min(0.02, len / 3)); v.gain.exponentialRampToValueAtTime(0.001, t + len)
      o.connect(v).connect(audio.destination); o.start(t); o.stop(t + len + 0.05)
    })
  } catch { /* no audio, no problem */ }
}
function toast(title, text = '', kind = '') {
  if (guided() && kind !== 'bad') return // the tutorial tip says it instead
  const el = document.createElement('div')
  el.className = `toast ${kind}`
  el.innerHTML = `<strong>${esc(title)}</strong>${text ? `<span>${esc(text)}</span>` : ''}`
  $('#toasts').append(el)
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove()
  setTimeout(() => el.remove(), 5200)
}
/** The answer, big enough to feel. */
function reveal(word, sub, colour = '#ffb81c') {
  const el = $('#reveal')
  el.innerHTML = `<div style="--c:${colour}"><b>${esc(word)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>`
  clearTimeout(S.revealing)
  S.revealing = setTimeout(() => { el.innerHTML = '' }, 1700)
}
/** Cards fly from the button that paid them to the hider's hand. */
function deal(n, from) {
  const to = $('#hand')?.getBoundingClientRect()
  if (!from || !to || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  for (let i = 0; i < n; i++) {
    const c = document.createElement('i')
    c.className = 'card-back'
    document.body.append(c)
    c.animate([{ transform: `translate(${from.x + from.width / 2}px, ${from.y}px) rotate(0)` }, { transform: `translate(${to.x + to.width / 2}px, ${to.y + 8}px) rotate(${340 + i * 40}deg) scale(.5)` }], { duration: 650, delay: i * 90, easing: 'cubic-bezier(.5,-.2,.4,1)', fill: 'both' }).onfinish = () => c.remove()
  }
}
function dialog(html) { const d = $('#dialog'); d.innerHTML = html; if (!d.open) d.showModal() }

const btn = (act, label, cls = '', extra = '') => `<button type="button" data-act="${act}" class="${cls}" ${extra}>${label}</button>`
function lineTag(net, t) {
  const [label, color, kind] = net.route(t)
  return `<b class="line k${kind}" ${/^[0-9a-f]{6}$/i.test(color) ? `style="--c:#${color}"` : ''}>${esc(label)}</b>`
}
function facts(g, s) {
  const { w, net } = g, f = w.facts, u = g.cfg.unit, r = []
  for (const k in w.d.adm) r.push([cap(k), w.d.adm[k][s]])
  if (f.elev) r.push(['Altitude', `${f.elev[s]} m`])
  if (f.temp) r.push(['July high', `${f.temp[s]}°C`], ['July rain', `${f.rain[s]} mm`])
  for (const k of ['coast', 'lake', 'border']) if (f[k]) r.push([{ coast: 'To the sea', lake: 'To a lake', border: 'To the border' }[k], fmtDist(f[k][s], u)])
  r.push(['Trains a day', net.departures[s]])
  return `<details class="more" ${S.facts ? 'open' : ''}><summary>Facts</summary><dl class="facts">${r.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl></details>`
}

// ---------- screens ----------

const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`
const ICON = {
  help: icon('M8.500 9a3.500 3.500 0 1 1 5 3.200c-1 .5-1.500 1.100-1.500 2.300M12 18.500v.01'), close: icon('M6 6l12 12M18 6L6 18'), log: icon('M5 6h14M5 12h14M5 18h9'),
  board: icon('M4 5h16v14H4zM4 10h16M4 14.500h16'), pause: icon('M8.500 6v12M15.500 6v12'), play: icon('M8 5.500l10 6.500-10 6.500z'), skip: icon('M5 6l7 6-7 6zM13 6l7 6-7 6z'),
  radar: icon('M12 12h.01M8.500 15.500a5 5 0 1 1 7 0M5.300 18.700a9.500 9.500 0 1 1 13.400 0'), thermo: icon('M10 13.500V5a2 2 0 1 1 4 0v8.500a4 4 0 1 1-4 0zM12 9v7'),
  whatif: icon('M6 21V4M6 4.500h12l-3 4 3 4H6'), match: icon('M9 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10zM15 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10z'), measure: icon('M4 20l5-9 3.500 5L16 8l4.500 12zM16 4v.01'),
  reach: icon('M12 21a8 8 0 1 1 0-16 8 8 0 0 1 0 16zM12 9v4l2.500 2M9.500 2.500h5'), tentacle: icon('M12 12L5 5M12 12l8-4M12 12l5 8M12 12l-7 5M12 12h.01'), photo: icon('M4 8h4l1.500-2.500h5L16 8h4v11H4zM12 16.500a3.200 3.200 0 1 1 0-6.400 3.200 3.200 0 0 1 0 6.400z'),
  street: icon('M6 19l6-14 6 14M8.200 14h7.600'), place: icon('M12 21s6.500-6 6.500-11a6.500 6.500 0 1 0-13 0c0 5 6.500 11 6.500 11zM12 10h.01'),
}
ICON.warm = ICON.thermo; ICON.near = ICON.radar
const tool = (act, label, svg, id = '') => btn(act, svg, 'icon', `aria-label="${label}" title="${label}" ${id && `data-id="${id}"`}`)

function render() {
  const at = document.activeElement?.dataset, focus = at?.act && [at.act, at.id], scroll = $('#drawer .scroll')?.scrollTop || 0
  document.body.dataset.screen = S.screen
  const T = S.busy ? { key: 'busy', html: `<p class="ask">${esc(S.busy)}</p><div class="load"></div>` } : { home: homeTray, play: playTray, watch: watchTray, over: overTray, spot: spotTray, hide: hideTray, zone: zoneTray }[S.screen]()
  const tray = $('#tray'), key = T.html ? S.screen + T.key : ''
  tray.className = `${T.cls || ''} ${key && key !== S.trayKey ? 'in' : ''}`
  tray.innerHTML = T.html
  S.trayKey = key
  const track = tray.querySelector('.track'), set = track?.querySelector('[aria-checked=true]')
  if (set) track.scrollLeft = set.offsetLeft - track.offsetLeft - (track.clientWidth - set.offsetWidth) / 2
  $('#plate').innerHTML = S.busy ? '<h1>Stationary</h1>' : plate()
  levers(); hud(); pins(); drawer(scroll)
  if (focus) $(`[data-act="${focus[0]}"]${focus[1] ? `[data-id="${CSS.escape(focus[1])}"]` : ''}`)?.focus({ preventScroll: true })
  tip()
}

function tip() {
  const el = $('#tip'), n = guided() && ['play', 'zone'].includes(S.screen) ? stepOf(S) : -1, s = STEPS[n]
  board.marker('aim')
  document.querySelectorAll('.aim').forEach((x) => x.classList.remove('aim'))
  el.hidden = !s
  if (!s) return
  el.innerHTML = `<p>${s.text}</p><div class="row"><progress max="${STEPS.length}" value="${n + 1}" aria-label="Tutorial progress"></progress>${n ? '' : btn('begin', 'Start', 'primary')}${btn('home', 'Skip tutorial', 'link')}</div>`
  aimed(s)?.classList.add('aim')
  if (s.map === 'hider') board.marker('aim', 'aim', S.g.net.lat[S.g.hider], S.g.net.lon[S.g.hider])
}
const aimed = (s) => s.aim.map($).find(Boolean)
/** In the tutorial only the control being taught responds. */
const allowed = (b) => { const s = guided() && !$('#dialog').open && STEPS[stepOf(S)]; return !s || b === aimed(s) || ['home', 'mute', 'help', 'future'].includes(b.dataset.act) }

// The lever frame keeps its elements between renders so that levers slide instead of jumping.
function levers() {
  const g = S.g, el = $('#frame'), key = !g || S.busy ? '' : S.screen === 'play' && !g.curse.puzzle ? 'play' : S.screen === 'zone' && !g.human ? 'zone' : ''
  el.hidden = !key
  if (!key) return
  const menu = key === 'play' && g.menu()
  const list = key === 'play'
    ? Object.keys(CATS).map((c) => ({ act: 'lever', id: c, name: CATS[c], cls: 'cat-' + c, on: S.q?.cat === c, off: menu.some((q) => q.cat === c && !q.na) ? '' : c === 'thermo' ? `Travel ${fmtDist(g.cfg.thermo, g.cfg.unit)} first` : 'Nothing near enough' }))
    : Object.entries(CLUES).filter(([k]) => k !== 'photo' || g.cfg.aerial.close !== undefined).map(([k, [, m]], i) => ({ act: 'clue', id: k, name: `${{ warm: 'Warmer', near: '150 m', place: 'Next to', street: 'Letter', photo: 'Photo' }[k]}`, cls: 'cat-' + ['thermo', 'radar', 'match', 'measure', 'photo'][i], on: S.clue === k, off: S.z.can(k) ? '' : 'Walk 60 m first' }))
  if (el.dataset.key !== key + list.length) {
    el.dataset.key = key + list.length
    el.innerHTML = '<i id="busy"></i>' + list.map((x, i) => `<button type="button" class="lever ${x.cls}" data-act="${x.act}" data-id="${x.id}" style="--i:${i}"><span class="slot"><span class="grip-handle">${ICON[x.id]}</span></span><b>${x.name}</b></button>`).join('')
  }
  for (const x of list) {
    const b = el.querySelector(`[data-id=${x.id}]`)
    b.classList.toggle('on', !!x.on)
    b.setAttribute('aria-pressed', !!x.on)
    b.setAttribute('aria-disabled', !!x.off)
    b.title = x.off
  }
}

function hud() {
  const h = $('#hud'), g = S.g
  h.hidden = !g || !['play', 'watch', 'zone'].includes(S.screen)
  if (h.hidden) { S.shown = null; return }
  const n = S.z ? S.z.count() : g.count(), hand = g.hand.length
  h.innerHTML = `<div class="time"><b id="clock">${clock(g.t + (S.z?.minutes || 0) * 60)}</b><div id="day" title="The hider wins at ${clock(g.cfg.deadline)}"><i></i></div></div>
    <div class="left" title="${S.z ? 'Corners' : 'Stations'} left"><b id="count">${S.shown ?? n}</b><small>left</small></div>
    <div id="hand" title="${plural(hand, 'card')} in the hider’s hand" aria-label="${plural(hand, 'card')} in the hider’s hand">${'<i></i>'.repeat(hand)}</div>
    <div class="tools">${tool('drawer', 'Notes', ICON.log, 'log')}${tool('help', 'Rules', ICON.help)}${tool('home', 'Leave', ICON.close)}</div>`
  roll(n)
  live()
}
/** Run the counter down to n instead of snapping. */
function roll(n) {
  const from = S.shown ?? n, t0 = performance.now(), token = (S.rolling = {})
  S.shown = n
  if (from === n) return
  const step = (now) => {
    const k = Math.min(1, Math.max(0, (now - t0) / 800)), el = $('#count')
    if (S.rolling !== token || !el) return
    el.textContent = Math.round(from + (n - from) * (1 - (1 - k) ** 3))
    if (k < 1) requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
}

function plate() {
  const g = S.g, w = S.w
  if (S.screen === 'home') return `<h1>Stationary</h1><p>${S.invite ? `A friend is hiding in ${esc(MAPS[S.invite.map].name)}.` : S.free ? esc(MAPS[S.map].quirk.text) : 'A new hider every day. Find them by train.'}</p>`
  if (S.screen === 'hide') return '<h1>Pick a lit station</h1>'
  if (S.screen === 'spot') return `<h1>Pick a corner</h1><p>${esc(w.net.names[S.sel])}, ${spotName(S.z)}</p>`
  if (S.screen === 'over') return overPlate()
  const name = (s) => esc(g.net.names[s])
  const go = g.nextEvent() === null ? '' : `${tool('run', S.run ? 'Pause' : 'Go', S.run ? ICON.pause : ICON.play)}${btn('speed', `${S.speed}×`, 'icon', 'aria-label="Change speed"')}`
  if (g.human) return `<h1>${name(g.hider)}</h1><p>${g.ride ? `Seeker on ${lineTag(g.net, g.ride.trip)} ${esc(g.net.head(g.ride.trip))}` : g.at >= 0 ? `Seeker at ${name(g.at)}` : 'Seeker on foot'}</p>${curses(g, 'good')}${g.pending || S.z ? '' : `<div class="row">${go}</div>`}`
  if (S.z) return `<h1>${name(g.hider)}</h1>`
  if (g.ride) return `<h1>${lineTag(g.net, g.ride.trip)} ${esc(g.net.head(g.ride.trip))}</h1><p id="next"></p>${curses(g)}<div class="row">${go}${tool('skip', 'Skip', ICON.skip)}${tool('drawer', 'Stops', ICON.board, 'trains')}</div>`
  if (g.walk) return `<h1>Walking</h1><p>${clock(g.walk.t1)} ${name(g.walk.to)}</p><div class="row">${go}${tool('skip', 'Skip', ICON.skip)}</div>`
  return `<h1>${name(g.at)}</h1>${curses(g)}<div class="row">${go}${go && tool('skip', 'Skip', ICON.skip)}${btn('drawer', `${ICON.board} Trains`, 'icon', 'data-id="trains"')}</div>`
}
function curses(g, cls = 'bad') {
  const k = g.curse, o = []
  if (k.doors) o.push(`${CARDS.doors.name}: ${plural(k.doors, 'train')}`)
  if (k.greedy) o.push(`${CARDS.greedy.name}: ${plural(k.greedy, 'question')}`)
  if (k.quiet > g.t) o.push(`${CARDS.quiet.name} to ${clock(k.quiet)}`)
  if (k.ticket > g.t) o.push(`${CARDS.ticket.name} to ${clock(k.ticket)}`)
  if (k.blank?.until > g.t) o.push(`No ${CATS[k.blank.cat]} to ${clock(k.blank.until)}`)
  return o.length ? `<div class="curses">${o.map((x) => `<span class="chip ${cls}">${esc(x)}</span>`).join('')}</div>` : ''
}

// ---------- the tray ----------

function homeTray() {
  if (S.invite) return { key: 'invite', html: `<div class="row">${btn('invite', 'Find them', 'primary big')}${btn('noinvite', 'Not now', 'big')}</div>${btn('tutorial', 'Tutorial', 'link')}` }
  if (!S.free) return dailyTray()
  const saved = store.get('save'), best = store.get('best', {})
  return { key: 'free', html: `
    <div class="maps" role="radiogroup" aria-label="Map">${Object.entries(MAPS).map(([k, x]) => `<button type="button" role="radio" aria-checked="${k === S.map}" data-act="map" data-id="${k}"><b>${x.name}</b><small>${best[k + S.level] ? `Best ${dur(best[k + S.level])}` : x.size}</small></button>`).join('')}</div>
    <div class="row start"><div class="seg" role="radiogroup" aria-label="Difficulty">${Object.entries(LEVELS).map(([k, x]) => `<button type="button" role="radio" aria-checked="${k === S.level}" title="${x[1]}" data-act="level" data-id="${k}">${x[0]}</button>`).join('')}</div>
    ${btn('seek', 'Seek', 'primary big')}${btn('hide', 'Hide', 'big')}</div>
    <div class="row links">${saved ? btn('resume', `Resume ${esc(MAPS[saved.game.map]?.name || '')}`, 'link') : ''}${btn('today', 'Daily game', 'link')}${btn('tutorial', 'Tutorial', 'link')}</div>` }
}
const nextUp = (n) => (n === dayNumber() ? `<small>Next game in ${dur(minutesLeft())}</small>` : '')
function dailyTray() {
  const n = dayNumber(), d = days(), done = d[n], run = streak(d, n), taught = store.get('taught', false)
  const head = `<div class="row"><h2>${MAPS[homeMap()].name}</h2><small>Daily game ${n}${run > 1 ? `, ${run} days in a row` : ''}</small></div>`
  if (done) return { key: 'done', html: `${head}<div class="row"><p class="ask">${done.found ? `Found in ${dur(done.score)}` : 'The hider got away'}</p>${nextUp(n)}</div><div class="row">${btn('share', 'Share', 'primary big')}${btn('free', 'Free play', 'big')}</div>` }
  return { key: 'daily', html: `${head}<div class="row">${btn('daily', dailySave(n) ? 'Continue' : 'Play', 'primary big')}${taught ? '' : btn('tutorial', 'Learn in 1 minute', 'big')}</div><div class="row links">${btn('free', 'Free play', 'link')}${taught ? btn('tutorial', 'Tutorial', 'link') : ''}</div>` }
}

function playTray() {
  const g = S.g
  if (g.curse.puzzle) return { key: 'puzzle', html: `<form class="puzzle" data-act="solve"><div class="letters" aria-label="Scrambled station name">${[...g.curse.puzzle.letters].map((c) => `<i>${esc(c)}</i>`).join('')}</div><div class="row"><input name="guess" aria-label="Station name" autocomplete="off" placeholder="Which station?"><button class="primary">Try</button>${btn('giveup', `Give up, ${g.cfg.stuck / 2} min`)}</div></form>` }
  if (S.sel >= 0) return { key: 'go' + S.sel, html: journey(g) }
  if (S.q) { const html = question(g); if (html) return { key: S.q.cat, html, cls: 'cat-' + S.q.cat } }
  const here = g.at >= 0 && g.cand[g.at] && !g.searched.includes(g.at) && !g.plan.length
  return { key: 'bare', cls: 'bare', html: here ? btn('search', `Search here, ${g.cfg.search} min`, 'primary big') : '' }
}

const variants = (g, cat) => g.menu().filter((q) => q.cat === cat && !q.na)
/** Every answer the hider could give, with the stations each would leave and its colour. Null when the map must not tell. */
function outcomes(g, q = S.q, target = S.target) {
  if (!q || q.cat === 'photo' || g.level === 'hard' || q.cat === 'whatif' && target === undefined) return null
  const key = [q.id, target, g.t, g.count(), g.at].join()
  if (S.memoGame !== g || S.memo.size > 200) { S.memoGame = g; S.memo = new Map() }
  if (!S.memo.has(key)) S.memo.set(key, [...ordered(g.split(q, target))].map(([a, l], i) => ({ a, l, n: l.length, c: a === 'Out of range' ? '#9fb0cc' : SPLIT[i % SPLIT.length] })))
  return S.memo.get(key)
}
const balance = (out) => out ? `<div class="balance" role="group" aria-label="What each answer would leave">${out.map((o, i) => `<button type="button" class="${o.a.length < 3 ? 'brief' : ''}" data-act="future" data-id="${i}" aria-pressed="${S.future === i}" style="--n:${o.n};--c:${o.c}" title="${esc(o.a)}: ${o.n} left" aria-label="${esc(o.a)}: ${o.n} left"><b>${esc(cap(o.a))}</b><span>${o.n}</span></button>`).join('')}</div>` : ''
const pull = (n) => `Ask <span class="holes" aria-hidden="true">${'<i></i>'.repeat(Math.min(n, 8))}</span>`

function question(g) {
  const all = variants(g, S.q.cat), q = all.find((x) => x.id === S.q.id) || all[0]
  if (!q) { S.q = null; return '' }
  S.q = q
  const text = q.cat === 'whatif' ? `If I went to ${g.net.names[S.target]}, would I be closer to you?` : q.ask
  const mine = q.mine === undefined ? '' : `<small>You: ${esc(fmtFact(q.key, q.mine, g.cfg.unit))}</small>`
  const track = all.length > 1 ? `<div class="track ${['radar', 'reach'].includes(q.cat) ? 'ruler' : ''}" role="radiogroup" aria-label="${CATS[q.cat]}">${all.map((v) => { const o = outcomes(g, v); return `<button type="button" role="radio" aria-checked="${v.id === q.id}" data-act="q" data-id="${esc(v.id)}">${esc(v.title)}${o ? `<i class="mini">${o.map((x) => `<i style="flex:${x.n};background:${x.c}"></i>`).join('')}</i>` : ''}</button>` }).join('')}</div>` : ''
  const waiting = g.replyAt > g.t
  const ask = q.off ? waiting && g.at >= 0 && !g.plan.length ? btn('wait', `Wait to ${clock(g.replyAt)}`) : btn('ask', waiting ? clock(g.replyAt) : esc(q.off), '', 'disabled')
    : btn('ask', pull(q.draw), 'act', `aria-label="Ask, gives the hider ${plural(q.draw, 'card')}"`)
  return `${track}<div class="row"><p class="ask">${esc(text)} ${mine}</p>${ask}</div>${balance(outcomes(g, q))}`
}
const fmtFact = (k, v, u) => k === 'elev' ? `${v} m` : k === 'temp' ? `${v}°C` : k === 'rain' ? `${v} mm` : k === 'busy' ? plural(v, 'train') : k === 'name' ? plural(v, 'character') : fmtDist(v, u)

function journey(g) {
  const s = S.sel, legs = S.legs, n = g.net
  const mark = btn('mark', g.cand[s] ? 'Rule out' : 'Put back', 'link'), close = tool('unsel', 'Close', ICON.close)
  const strip = (legs || []).map((l, i) => {
    if (l.walk !== undefined) return `<li><b class="line walk">Walk</b><span>${dur(l.dur / 60)}</span></li>`
    const c = n.stops(l.trip), d = g.ride?.trip === l.trip ? g.ride.delay : 0
    return `<li>${lineTag(n, l.trip)}<span><time>${i === 0 && g.ride ? 'Stay on' : clock(c[l.i].dep)}</time> to ${esc(n.names[c[l.j].s])} <time>${clock(c[l.j].arr + d)}</time></span></li>`
  }).join('')
  return `<div class="row"><h2>${esc(n.names[s])}</h2>${s === g.at ? '' : legs ? btn('go', `Go, ${dur((S.eta - g.t) / 60)}`, 'primary') : '<small>No way there today</small>'}${close}</div>
    ${strip ? `<ol class="legs">${strip}</ol>` : ''}<div class="row links">${mark}${facts(g, s)}</div>`
}

// ---------- the drawer ----------

function drawer(scroll) {
  const el = $('#drawer'), g = S.g, open = S.drawer && g && ['play', 'watch', 'zone', 'over'].includes(S.screen) && !(S.drawer === 'trains' && (S.screen !== 'play' || g.at < 0 && !g.ride))
  el.hidden = !open
  if (!open) { S.drawer = null; return }
  el.innerHTML = `<div class="row"><h2>${S.drawer === 'log' ? 'Notes' : g.ride ? 'Stops' : 'Trains'}</h2>${tool('drawer', 'Close', ICON.close)}</div><div class="scroll">${S.drawer === 'log' ? logList(g) : trains(g)}</div>`
  el.querySelector('.scroll').scrollTop = scroll
}
const FIND = '<input id="find" autocomplete="off" aria-label="Find a station" placeholder="Find a station"><div id="found"></div>'
function trains(g) {
  const n = g.net
  if (g.ride) {
    const i = g.pos().i, r = g.ride
    return `<ol class="calls">${r.calls.slice(i + 1, i + 25).map((c, x) => { const j = i + 1 + x; return `<li class="${j === r.j ? 'off' : ''} ${g.cand[c.s] ? '' : 'dim'}"><time>${clock(c.arr + r.delay)}</time><span>${esc(n.names[c.s])}</span>${j === r.j ? '<em>Getting off</em>' : btn('alight', 'Get off', 'link', `data-id="${j}"`)}</li>` }).join('')}</ol>`
  }
  const d = n.board(g.at, Math.max(g.t, g.curse.ticket), 14)
  return `${FIND}<div class="board">${d.length ? d.map((x) => { const id = `${x.trip}:${x.i}`, on = S.dep === id; return `<button type="button" data-act="dep" data-id="${id}" aria-expanded="${on}" class="${on ? 'on' : ''}"><time>${clock(x.dep)}</time>${lineTag(n, x.trip)}<span>${esc(n.head(x.trip))}</span></button>${on ? depStops(g, x) : ''}` }).join('') : '<p>No more trains for 6 hours.</p>'}</div>`
}
function depStops(g, x) {
  const c = g.net.stops(x.trip)
  return `<ol class="calls">${c.slice(x.i + 1).map((y, k) => `<li class="${g.cand[y.s] ? '' : 'dim'}"><time>${clock(y.arr)}</time><span>${esc(g.net.names[y.s])}</span>${btn('ride', 'Ride', 'link', `data-id="${x.trip}:${x.i}:${x.i + 1 + k}"`)}</li>`).join('')}</ol>`
}
function logList(g) {
  const clues = S.z?.log.slice().reverse().map((l) => `<li class="ans"><div><p>${CLUES[l.k][0]}</p><b>${esc(cap(l.a))}</b></div></li>`).join('') || ''
  const items = g.log.filter((e) => e.kind !== 'info').slice().reverse()
  if (!items.length && !clues) return '<p>Nothing yet.</p>'
  return `<ol class="log">${clues}${items.map((e) => e.kind === 'answer'
    ? `<li class="ans cat-${e.q.cat}"><time>${clock(e.t)}</time><div><p>${esc(e.ask || e.text)}</p>${e.q.cat === 'photo' && e.answer !== 'Vetoed' ? evidence(e, g.log.indexOf(e), g) : `<b>${esc(e.answer)}</b>`}${e.note ? `<small>${esc(e.note)}</small> ` : ''}${e.before !== e.after ? `<small>${e.before} → ${e.after}</small>` : ''}</div></li>`
    : `<li class="k-${e.kind}"><time>${clock(e.t)}</time><div>${e.card ? `<b>${esc(CARDS[e.card].name)}</b> ` : ''}${esc({ board: 'Took ' }[e.kind] || '')}${esc(e.text)}</div></li>`).join('')}</ol>`
}

// ---------- evidence ----------

function evidence(e, i, g) {
  if (e.q.key === 'board') return `<table class="hidden-board"><tbody>${e.data.map((r) => `<tr><td>${clock(r.dep)}</td><td>${esc(r.line)}</td></tr>`).join('')}</tbody></table>`
  if (e.q.key === 'aerial') return `<button type="button" class="shot" data-act="shot" data-id="${i}" aria-label="Enlarge aerial view">${aerial(e.data.lat, e.data.lon, g.cfg.aerial, e.data.z)}</button><small>Imagery: ${esc(g.cfg.aerial.credit)}</small>`
  if (!e.data) return '<small>Waiting for the photo</small>'
  if (!e.data.url) return '<b>No photo exists</b>'
  return `<button type="button" class="shot" data-act="shot" data-id="${i}" aria-label="Enlarge photo"><img src="${esc(e.data.url)}" alt="A photo taken near the hider’s station"></button><small>${S.screen === 'over' ? esc(e.data.title) + '. ' : ''}Photo: ${esc(e.data.by)}, ${esc(e.data.licence)}, Wikimedia Commons</small>`
}
function pins() {
  const g = S.g, el = $('#pins'), show = g && !g.human && ['play', 'zone'].includes(S.screen)
  const got = show ? g.log.map((e, i) => [e, i]).filter(([e]) => e.kind === 'answer' && e.q.cat === 'photo' && e.answer !== 'Vetoed' && (e.q.key !== 'street' || e.data?.url)).slice(-3) : []
  const pic = (e) => (e.q.key === 'board' ? `<span class="mini-board">${e.data.slice(0, 4).map((r) => `<b>${clock(r.dep)}</b>`).join('')}</span>` : e.q.key === 'aerial' ? aerial(e.data.lat, e.data.lon, g.cfg.aerial) : `<img src="${esc(e.data.url)}" alt="">`)
  el.innerHTML = got.map(([e, i]) => btn('shot', pic(e), 'pin-shot', `data-id="${i}" aria-label="${esc({ board: 'Departure board', aerial: 'Aerial view', street: 'Street photo' }[e.q.key])}"`)).join('')
    + (show && S.z?.log.some((l) => l.k === 'photo') ? btn('spotshot', spotPhoto(g, S.z), 'pin-shot', 'aria-label="Photo of the spot"') : '')
}
function aerial(lat, lon, a, z = a.z, scale = 1) {
  const n = 2 ** z, x = ((lon + 180) / 360) * n, y = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n
  const x0 = Math.floor(x - 0.5) , y0 = Math.floor(y - 0.5), dx = 50 - (x - x0) * 50, dy = 50 - (y - y0) * 50
  let t = ''
  for (let i = -1; i <= 2; i++) for (let j = -1; j <= 2; j++) t += `<img alt="" src="${a.url.replace('{z}', z).replace('{x}', x0 + i).replace('{y}', y0 + j)}" style="left:${dx + i * 50}%;top:${dy + j * 50}%">`
  return `<span class="aerial"><span style="transform:scale(${scale})">${t}</span><i></i></span>`
}
async function gather(e, g) {
  const s = g.hider, { lat, lon } = { lat: g.net.lat[s], lon: g.net.lon[s] }
  if (e.q.key === 'board') e.data = g.boardEvidence()
  if (e.q.key === 'aerial') e.data = { lat, lon }
  if (e.q.key !== 'street') return
  try {
    const u = 'https://commons.wikimedia.org/w/api.php?' + new URLSearchParams({ action: 'query', format: 'json', origin: '*', generator: 'geosearch', ggscoord: `${lat}|${lon}`, ggsradius: 700, ggslimit: 60, ggsnamespace: 6, prop: 'imageinfo', iiprop: 'url|extmetadata|size|mime', iiurlwidth: 960, iiextmetadatafilter: 'Artist|LicenseShortName' })
    const pages = Object.values((await getJSON(u)).query?.pages || {}).filter((p) => p.imageinfo?.[0]?.mime === 'image/jpeg' && p.imageinfo[0].width > 900)
    // Platform photos show the station's name, so they go to the back of the queue.
    const dull = (t) => /station|bahnhof|gare|stazione|platform|subway|railway|train|sign|map|plan|luas|dart/i.test(t) ? 1 : 0
    const good = pages.sort((a, b) => dull(a.title) - dull(b.title) || hash(g.seed + a.title) - hash(g.seed + b.title))[0]
    const strip = (h) => new DOMParser().parseFromString(h || '', 'text/html').body.textContent.trim().slice(0, 60)
    e.data = good ? { url: good.imageinfo[0].thumburl, title: good.title.replace(/^File:|\.jpe?g$/gi, ''), by: strip(good.imageinfo[0].extmetadata?.Artist?.value) || 'unknown', licence: strip(good.imageinfo[0].extmetadata?.LicenseShortName?.value) || 'see Commons' } : {}
  } catch { e.data = {} }
  if (!e.data.url) g.asked[e.q.id] = 0
}

// ---------- asking ----------

async function ask() {
  const g = S.g, q = S.q, was = g.log.length, out = outcomes(g), from = $('[data-act=ask]')?.getBoundingClientRect()
  const e = g.ask(q, S.target)
  if (!e) return
  const veto = e.answer === 'Vetoed', photo = e.q.cat === 'photo'
  Object.assign(S, { q: null, target: undefined, future: null, pick: null, run: S.hold && g.nextEvent() !== null, hold: false })
  if (veto) { reveal('Vetoed', '', '#e0263f'); chime([330, 262]) }
  else if (photo) chime([523, 659])
  else {
    reveal(cap(e.answer), e.note || '', out?.find((o) => o.a === e.answer)?.c)
    chime(['Yes', 'Hotter', 'Closer'].includes(e.answer) ? [523, 659, 784] : [523, 440])
  }
  for (const x of g.log.slice(was).filter((x) => x.kind === 'curse' || x.kind === 'move')) toast(x.card ? CARDS[x.card].name : 'The hider moved', x.text, 'bad')
  if (g.curse.puzzle) S.run = false
  if (photo && !veto) await gather(e, g)
  if (S.g !== g) return
  if (photo && !veto && e.q.key === 'street' && !e.data.url) toast('No photo exists there')
  drawAll()
  render()
  deal(q.draw, from)
  save()
  const left = g.list()
  if (e.after < e.before * 0.6 && left.length) setTimeout(() => { if (S.g === g && S.screen === 'play' && !S.q) board.fitStations([...left, ...(g.at >= 0 ? [g.at] : [])], 13) }, 900)
}

function select(s) {
  const g = S.g
  if (S.screen === 'hide') { if (S.w.hideable.includes(s)) { S.sel = s; hideMarks(); render() } else toast('Out of reach'); return }
  if (S.screen === 'watch' && S.pick === 'move') { if (g.moveOptions().includes(s)) { S.pick = null; g.play('move', s); toast('Moved'); drawAll(); render() } else toast('Out of reach'); return }
  if (S.screen !== 'play' || g.phase !== 'seek') return
  if (guided() && !(STEPS[stepOf(S)]?.map === 'hider' && s === g.hider)) return
  if (S.q?.cat === 'reach') { const { arr } = g.reachNow(), all = variants(g, 'reach'); return setQuestion(all.find((q) => arr[s] <= g.t + q.key * 60) || all.at(-1)) }
  Object.assign(S, { sel: s, drawer: null, q: null, target: undefined, future: null, run: false, hold: false })
  const r = g.reachNow()
  S.legs = s === g.at ? null : g.net.journey(r, s)
  S.eta = r.arr[s]
  drawAll()
  render()
}
function travel(legs) {
  const g = S.g
  if (!g.go(legs)) return toast('That train has gone', '', 'bad')
  Object.assign(S, { sel: -1, legs: null, dep: null, drawer: null, q: null, future: null, run: true, hold: false })
  drawAll()
  render()
}

function search() {
  const g = S.g, found = g.search()
  if (g.phase === 'over') return over()
  if (found) { chime([392, 494, 587, 784]); reveal('They are here'); enterZone(); return }
  reveal('Nobody here', '', '#e0263f')
  chime([330, 262])
  drawAll(); render(); save()
}

// ---------- the endgame ----------

async function enterZone() {
  const g = S.g
  Object.assign(S, { run: false, clue: null, future: null, drawer: null, q: null, sel: -1 })
  board.handle(null)
  save()
  let d
  try { d = await zoneData(g.w.d.id, g.hider) } catch { toast('The streets did not load', 'Check your connection, then resume.', 'bad'); return goHome(S.free) }
  S.z = new Zone(d, { seed: g.seed, spot: g.spot })
  if (S.zoneSave) S.z.restore(S.zoneSave)
  S.screen = 'zone'
  board.detail(true)
  board.tint(null); board.hint(null)
  if (!g.human) board.marker('hider')
  drawZone()
  const ll = board.zoneLL(g.hider)
  board.onPoint = g.human ? () => {} : walkTo
  render()
  board.fit([ll(-410, -410), ll(410, 410)], 17)
  if (S.z.found) return caught()
  save()
  if (g.human) botZone()
}
function drawZone() {
  const g = S.g, z = S.z, ll = board.zoneLL(g.hider)
  const out = clueOutcomes(), colours = []
  out?.forEach((o, i) => o.l.forEach((n) => (colours[n] = S.future === null ? o.c : i === S.future ? '#ffb81c' : DUSK)))
  board.zone(z, g.hider, colours)
  const [lo, la] = ll(z.x[z.me], z.y[z.me]), [mo, ma] = ll(z.x[z.mark], z.y[z.mark])
  board.hint(S.clue === 'near' ? { circle: { lat: la, lon: lo, r: 150 } } : S.clue === 'warm' ? { between: [{ lat: la, lon: lo }, { lat: ma, lon: mo }] } : null)
  board.marker('me', 'me', la, lo)
  if (g.human || z.found) { const [a, b] = ll(z.x[z.spot], z.y[z.spot]); board.marker('hider', 'hider', b, a) }
  const c = $('#clock'); if (c) c.textContent = clock(g.t + z.minutes * 60)
}
async function walkTo(lngLat) {
  const z = S.z, g = S.g
  if (S.walking || z.found || guided() && STEPS[stepOf(S)]?.map !== 'any') return
  const [x, y] = board.zoneXY(g.hider, lngLat), to = z.closest(x, y)
  if (Math.hypot(z.x[to] - x, z.y[to] - y) > 90 || to === z.me) return
  S.walking = true
  for (const i of z.route(to).slice(1)) {
    const hit = z.step(i)
    drawZone()
    await new Promise((r) => setTimeout(r, 70))
    if (S.z !== z) { S.walking = false; return }
    if (hit) break
  }
  S.walking = false
  if (z.found) return caught()
  save()
  render()
}
function caught() {
  const g = S.g
  g.t += Math.round(S.z.minutes * 60)
  g.finish(true)
  drawZone()
  over()
}
async function botZone() {
  const z = S.z
  while (S.z === z && !z.found) { const r = zoneStep(z); if (r.clue) toast(CLUES[r.clue][0], z.log.at(-1).a); drawZone(); render(); await new Promise((r) => setTimeout(r, r.clue ? 1300 : 550)) }
  if (S.z === z) caught()
}
function clueOutcomes() {
  const z = S.z, f = S.clue && S.g.level !== 'hard' && z.can(S.clue) && z.oracle(S.clue), m = new Map()
  if (!f) return null
  for (const i of z.ids()) if (z.cand[i]) { const a = f(i); m.has(a) ? m.get(a).push(i) : m.set(a, [i]) }
  return [...ordered(m)].map(([a, l], i) => ({ a, l, n: l.length, c: SPLIT[i % SPLIT.length] }))
}
function zoneTray() {
  const k = S.clue, z = S.z
  if (!k || S.g.human) return { key: 'bare', cls: 'bare', html: '' }
  return { key: k, cls: 'cat-' + { warm: 'thermo', near: 'radar', place: 'match', street: 'measure', photo: 'photo' }[k], html: `<div class="row"><p class="ask">${CLUES[k][0]}</p>${btn('askclue', z.can(k) ? `Ask, ${CLUES[k][1]} min` : 'Walk 60 m first', 'act', z.can(k) ? '' : 'disabled')}</div>${balance(clueOutcomes())}` }
}
function askClue() {
  const z = S.z, k = S.clue, c = clueOutcomes(), a = z.clue(k)
  if (a === null) return
  Object.assign(S, { clue: null, future: null })
  if (k !== 'photo') reveal(cap(a), '', c?.find((o) => o.a === a)?.c)
  chime([523, 659])
  drawZone()
  render()
  save()
}
function spotPhoto(g, z) { const [lo, la] = board.zoneLL(g.hider)(z.x[z.spot], z.y[z.spot]), a = g.cfg.aerial; return aerial(la, lo, a, a.z + a.close, a.close ? 1 : 3) }

// ---------- the end ----------

function verdict(score, par) {
  const r = score / par
  return r <= 0.8 ? 'Gold' : r <= 1.1 ? 'Silver' : r <= 1.6 ? 'Bronze' : 'Found, eventually'
}
async function over() {
  const g = S.g
  S.run = false
  if (guided()) store.set('taught', true); else store.del(slot(S.opts))
  board.onPoint = null
  Object.assign(S, { screen: 'over', q: null, clue: null, future: null, sel: -1, drawer: null })
  board.handle(null); board.hint(null); board.tint(null)
  if (!S.z) { drawAll(); board.marker('hider', 'hider', g.net.lat[g.hider], g.net.lon[g.hider]) }
  const n = !guided() && S.opts.daily
  if (n) { // the first finish is the one that counts
    S.par = { found: true, score: S.opts.par }
    const d = days()
    d[n] ??= { map: g.w.d.id, found: g.found, score: g.score, text: shareText(g) }
    store.set('days', d)
  }
  chime(g.found !== g.human ? [523, 659, 784, 1047] : [392, 330, 262])
  render()
  if (!S.z) board.fitStations([g.hider, ...g.trail.map((t) => t.s).filter((s) => s >= 0)])
  if (guided()) return
  if (g.human) { const b = store.get('besthide', {}); if (!(b[g.w.d.id] >= g.score)) { b[g.w.d.id] = g.score; store.set('besthide', b) } return }
  if (g.found) {
    const b = store.get('best', {}), k = g.w.d.id + g.level
    if (!S.opts.challenge && !(b[k] <= g.score)) { b[k] = g.score; store.set('best', b) }
  }
  if (n) return
  // Par: the computer seeker plays the same hider with the same deck.
  await new Promise((r) => setTimeout(r, 60))
  const p = new Game(g.w, S.opts)
  for (let i = 0; i < 3000 && p.phase === 'seek'; i++) botStep(p)
  if (p.phase === 'zone') {
    const d = await zoneData(g.w.d.id, p.hider).catch(() => null)
    if (d) { const z = new Zone(d, { seed: p.seed, spot: p.spot }); for (let i = 0; i < 400 && !z.found; i++) zoneStep(z); p.t += Math.round(z.minutes * 60) }
    p.finish(true)
  }
  if (S.g !== g) return
  S.par = p
  render()
}
function overPlate() {
  const g = S.g
  if (guided()) return '<h1>Found them!</h1>'
  return `<h1>${g.human ? (g.found ? `You lasted ${dur(g.score)}` : 'They never found you') : g.found ? `Found in ${dur(g.score)}` : 'The hider got away'}</h1><p>${esc(g.net.names[g.hider])}${S.z ? `, ${spotName(S.z)}` : ''}</p>`
}
function overTray() {
  if (guided()) return { key: 'taught', html: `<p class="ask">Your time is the clock plus the hider’s bonus cards. Lowest wins.</p>${btn('home', 'Play', 'primary big')}` }
  const g = S.g, p = S.par, cell = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`
  const n = S.opts.daily
  return { key: '', html: `<dl class="sum">${cell('Clock', dur((g.ended - g.cfg.seekAt) / 60))}${cell('Cards', `+${dur(g.bonus)}`)}${g.human ? '' : cell('Computer', p ? (p.found ? dur(p.score) : 'Never') : '…')}${!g.human && g.found && p ? `<div class="medal">${p.found ? verdict(g.score, p.score) : 'Gold'}</div>` : ''}</dl>
    <div class="row">${n ? `${btn('share', 'Share', 'primary big')}${btn('free', 'Free play', 'big')}` : `${btn('again', g.human ? 'Hide again' : 'New hider', 'primary big')}${btn('home', 'Maps', 'big')}`}</div>
    <div class="row links">${n ? nextUp(n) : btn('share', 'Share', 'link')}${n || g.human || S.opts.challenge || !S.z || g.moved ? '' : btn('dare', 'Challenge a friend', 'link')}${btn('drawer', 'Replay', 'link', 'data-id="log"')}</div>` }
}
const spotName = (z) => { const c = z.adj[z.spot].map((e) => z.names[e[2]]).filter(Boolean)[0]; return c ? `on ${esc(c)}` : `next to: ${esc(z.nextTo(z.spot))}` }
function shareText(g) {
  const w = 12, a = g.log.filter((e) => e.kind === 'answer' && e.after < e.before), bar = a.slice(0, w).map((e) => (e.after / e.before < 0.3 ? '🟨' : e.after / e.before < 0.65 ? '🟦' : '⬛')).join('')
  const medal = g.found && !g.human && S.par?.found ? { Gold: '🥇 ', Silver: '🥈 ', Bronze: '🥉 ' }[verdict(g.score, S.par.score)] || '' : ''
  return [`Stationary${S.opts.daily ? ` #${S.opts.daily}` : ''}, ${g.cfg.name}`, `${medal}${g.found ? `Found in ${dur(g.score)}` : 'The hider got away'}${S.par?.found ? ` (computer: ${dur(S.par.score)})` : ''}`, bar, location.origin + location.pathname].filter(Boolean).join('\n')
}
/** The phone's own share sheet where there is one, otherwise the clipboard. */
async function share(text) {
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { return await navigator.share({ text }) } catch (e) { if (e.name === 'AbortError') return }
  }
  copy(text, 'Result copied')
}
async function copy(text, ok) { try { await navigator.clipboard.writeText(text); toast(ok) } catch { dialog(`<h2>Copy this</h2><textarea readonly rows="4">${esc(text)}</textarea><div class="row">${btn('close', 'Close', 'primary')}</div>`) } }

// ---------- hiding ----------

async function setupHide() {
  const w = await openWorld(S.map)
  if (!w) return render()
  resetBoard()
  Object.assign(S, { screen: 'hide', sel: -1, g: null })
  hideMarks()
  render()
  board.fitStations(w.hideable)
}
function hideMarks() {
  const c = new Uint8Array(S.w.net.n)
  S.w.hideable.forEach((s) => (c[s] = 1))
  board.dusk(c, null)
  S.sel >= 0 ? board.marker('hider', 'hider', S.w.net.lat[S.sel], S.w.net.lon[S.sel]) : board.marker('hider')
}
function hideTray() {
  const w = S.w, s = S.sel
  return { key: s >= 0 ? 'pick' : '', html: s >= 0 ? `<div class="row"><h2>${esc(w.net.names[s])}</h2>${btn('spot', 'Hide here', 'primary')}</div><div class="row links">${facts({ w, net: w.net, cfg: w.cfg }, s)}${btn('home', 'Back', 'link')}</div>` : `${FIND}${btn('home', 'Back', 'link')}` }
}
async function setupSpot() {
  try { S.z = new Zone(await zoneData(S.map, S.sel), { seed: 'pick' }) } catch { return toast('The streets did not load', 'Check your connection and try again.', 'bad') }
  S.screen = 'spot'
  S.spot = S.z.spot
  board.detail(true)
  const ll = board.zoneLL(S.sel)
  const draw = () => { const z = S.z; z.path = []; z.cand.fill(0); z.pool.forEach((i) => (z.cand[i] = 1)); board.zone(z, S.sel); const [lo, la] = ll(z.x[S.spot], z.y[S.spot]); board.marker('hider', 'hider', la, lo) }
  board.onPoint = (p) => { const [x, y] = board.zoneXY(S.sel, p); let b = -1, bd = 1e9; for (const i of S.z.pool) { const q = Math.hypot(S.z.x[i] - x, S.z.y[i] - y); if (q < bd) { bd = q; b = i } } S.spot = b; S.z.spot = b; draw(); render() }
  draw()
  render()
  board.fit([ll(-410, -410), ll(410, 410)], 17)
}
const spotTray = () => ({ key: '', html: `<div class="row">${btn('hidebot', 'Play the computer', 'primary big')}${btn('hidefriend', 'Send to a friend', 'big')}</div>${btn('hide', 'Back', 'link')}` })
async function hideFromBot() {
  const seed = newSeed(), hider = S.sel, spot = S.spot
  board.onPoint = null
  S.opts = { map: S.map, level: S.level === 'easy' ? 'normal' : S.level, seed, hider, spot, human: true }
  enter(new Game(S.w, S.opts))
}
function botTurn() {
  const g = S.g, was = g.log.length
  S.think = false
  for (let i = 0; i < 6 && !g.pending && g.phase === 'seek'; i++) if (botDecide(g) === 'move') break
  if (g.log.slice(was).some((e) => e.kind === 'search')) toast('Wrong station')
  if (g.phase === 'zone') { reveal('They are here', '', '#e0263f'); enterZone(); return }
  if (g.phase === 'over') return over()
  if (g.pending) chime([659, 523])
  drawAll(); render(); save()
}
const cardFace = (c, g, act = '', id = '', on = false) => { const i = cardInfo(c, g.cfg); return `<${act ? 'button type="button"' : 'div'} class="play ${isTime(c) ? 'time' : i.curse ? 'curse' : 'power'} ${on ? 'on' : ''}" ${act ? `data-act="${act}" data-id="${id}"` : ''}><b>${esc(i.name)}</b><small>${esc(i.text)}</small></${act ? 'button' : 'div'}>` }
function watchTray() {
  const g = S.g, p = g.pending, n = g.count()
  if (S.pick === 'move') return { key: 'move', html: '<p class="ask">Tap a lit station.</p>' }
  const hand = g.hand.length ? `<div class="hand" aria-label="Your cards">${g.hand.map((c, i) => { const can = CARDS[c]?.curse || c === 'move'; return `<div>${cardFace(c, g)}${can ? btn('play', 'Play', 'primary', `data-id="${i}" ${!p && g.canPlay(c) ? '' : 'disabled'}`) : ''}</div>` }).join('')}</div>` : ''
  if (p?.stage === 'answer') return { key: 'answer', cls: 'cat-' + p.q.cat, html: `<p class="ask">${esc(p.q.ask)}</p><div class="row">${btn('respond', `${esc(p.q.cat === 'photo' ? 'Send it' : cap(p.truth))} <small>${n} → ${p.q.cat === 'photo' ? n : g.split(p.q, p.target).get(p.truth)?.length ?? n}</small>`, 'primary big', 'data-id="answer"')}${g.hand.includes('veto') ? btn('respond', 'Veto', 'big', 'data-id="veto"') : ''}${g.hand.includes('swap') && ['radar', 'match', 'measure', 'reach'].includes(p.q.cat) ? btn('respond', 'Swap', 'big', 'data-id="swap"') : ''}</div>${hand}` }
  if (p) { S.keep ||= []; return { key: 'keep', html: `<p class="ask">Keep ${p.keep}</p><div class="hand">${p.cards.map((c, i) => cardFace(c, g, 'keep', i, S.keep.includes(i))).join('')}</div>` } }
  return { key: 'hand', cls: hand ? '' : 'bare', html: hand }
}

// ---------- rules ----------

const RULES = `<h2>Rules</h2><ol class="rules">
<li>Dark areas are ruled out.</li>
<li>Red cards on Ask go to the hider. Repeats cost double.</li>
<li>Questions need a few minutes between them. Ride while you wait.</li>
<li>Search a station, then find the hider on foot.</li>
<li>Your time is the clock plus the hider’s bonus cards. Lowest wins.</li></ol>`

// ---------- input ----------

const actions = {
  map(id) { S.map = id; store.set('map', id); render(); showMap() },
  level(id) { S.level = id; store.set('level', id); render() },
  seek() { start({ map: S.map, level: S.level, seed: newSeed() }) },
  daily() { const n = dayNumber(); if (days()[n]) return render(); dailySave(n) ? resume('dailysave') : start(dailyGame(n)) },
  free() { goHome(true) }, today() { goHome() },
  invite() { const i = S.invite; S.invite = null; start(i) },
  noinvite() { S.invite = null; goHome() },
  resume() { resume() }, tutorial, begin() { S.started = true; render() }, home() { goHome(S.free) }, hide() { board.onPoint = null; setupHide() }, spot: setupSpot, hidebot: hideFromBot,
  hidefriend() { copy(link({ map: S.map, level: S.level, seed: newSeed(), hider: S.sel, spot: S.spot }), 'Link copied') },
  again() { S.g.human ? setupHide() : start({ map: S.map, level: S.g.level, seed: newSeed() }) },
  share() { share(S.g ? days()[S.opts.daily]?.text ?? shareText(S.g) : days()[dayNumber()].text) },
  dare() { copy(link({ map: S.g.w.d.id, level: S.g.level, seed: S.g.seed, hider: S.g.hider, spot: S.z.spot }), 'Link copied') },
  help() { S.wasRunning = S.run; S.run = false; dialog(`${RULES}<div class="row">${btn('close', 'Close', 'primary')}${btn('mute', store.get('mute', false) ? 'Sound on' : 'Sound off')}</div>`) },
  close() { $('#dialog').close() },
  mute() { store.set('mute', !store.get('mute', false)); actions.help() },
  lever, unq: drop, future(id) { hold(S.future === +id ? null : +id) },
  drawer(id) { S.drawer = S.drawer === id ? null : id || null; S.dep = null; if (S.drawer) { S.q = null; S.sel = -1; S.legs = null } drawAll(); render() },
  q(id) { setQuestion(variants(S.g, S.q.cat).find((q) => q.id === id), S.target) },
  ask,
  wait() { const g = S.g; const ev = g.advance(g.replyAt); live(); ev.length ? onEvents(ev) : (drawAll(), render(), save()) },
  giveup() { S.g.solve(null); S.g.phase === 'over' ? over() : (drawAll(), render()) },
  unsel() { S.sel = -1; S.legs = null; drawAll(); render() },
  mark() { S.g.cand[S.sel] ^= 1; drawAll(); render(); save() },
  go() { travel(S.legs) },
  dep(id) { S.dep = S.dep === id ? null : id; const [t, i] = id.split(':').map(Number); board.set({ plan: S.dep ? legLines([{ trip: t, i, j: S.g.net.stops(t).length - 1 }], S.g) : [] }); render() },
  ride(id) { const [trip, i, j] = id.split(':').map(Number); travel([{ trip, i, j }]) },
  alight(id) { const g = S.g; g.go([{ trip: g.ride.trip, i: g.pos().i, j: +id }]); drawAll(); render() },
  run() { S.run = !S.run; S.hold = false; if (S.run) { S.q = null; S.future = null; S.sel = -1; S.legs = null; drawAll() } render() },
  speed() { S.speed = { 1: 3, 3: 8, 8: 1 }[S.speed]; render() },
  skip, search,
  clue(id) { S.clue = S.clue === id ? null : id; S.future = null; drawZone(); render() },
  askclue: askClue,
  shot(id) {
    const g = S.g, e = g.log[+id], a = g.cfg.aerial
    const [pic, credit] = e.q.key === 'board' ? [evidence(e, +id, g), ''] : e.q.key === 'aerial' ? [`<div class="shot full">${aerial(e.data.lat, e.data.lon, a)}</div>`, `Imagery: ${a.credit}`]
      : [`<img class="full" src="${esc(e.data.url)}" alt="A photo taken near the hider’s station">`, `Photo: ${e.data.by}, ${e.data.licence}, Wikimedia Commons`]
    dialog(`${pic}<div class="row"><small>${esc(credit)}</small>${btn('close', 'Close', 'primary')}</div>`)
  },
  spotshot() { dialog(`<div class="shot full">${spotPhoto(S.g, S.z)}</div><div class="row"><small>Imagery: ${esc(S.g.cfg.aerial.credit)}</small>${btn('close', 'Close', 'primary')}</div>`) },
  pick(id) { select(+id) },
  respond(id) { S.keep = []; S.g.respond(id); drawAll(); render() },
  keep(id) { const p = S.g.pending, i = +id; S.keep = S.keep.includes(i) ? S.keep.filter((x) => x !== i) : [...S.keep, i]; if (S.keep.length >= p.keep) { S.g.keep(S.keep); S.keep = []; S.run = true; S.think = true } drawAll(); render(); save() },
  play(id) { const g = S.g, c = g.hand[+id]; if (c === 'move') { S.pick = 'move'; S.run = false; const o = new Uint8Array(g.net.n); g.moveOptions().forEach((s) => (o[s] = 1)); board.dusk(o, null); return render() } if (g.play(c)) toast(CARDS[c].name, g.log.at(-1).text); S.think = true; drawAll(); render(); save() },
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]')
  if (b && !allowed(b)) return
  if (b && b.getAttribute('aria-disabled') !== 'true') actions[b.dataset.act]?.(b.dataset.id); else if (b) toast(b.title)
})
document.addEventListener('toggle', (e) => { if (e.target.querySelector?.('.facts')) S.facts = e.target.open }, true)
document.addEventListener('submit', (e) => { if (e.target.dataset.act !== 'solve') return; e.preventDefault(); const v = e.target.guess.value; if (!v.trim()) return; const ok = S.g.solve(v); if (S.g.phase === 'over') return over(); toast(ok ? 'That’s it' : 'Not that one', ok ? '' : '1 minute lost', ok ? '' : 'bad'); drawAll(); render(); $('[name=guess]')?.focus() })
document.addEventListener('input', (e) => {
  if (e.target.id !== 'find') return
  const plain = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), v = plain(e.target.value.trim()), net = S.w.net
  const hit = v.length < 2 ? [] : net.names.map((n, s) => [plain(n), s]).filter(([n]) => n.includes(v)).sort((a, b) => b[0].startsWith(v) - a[0].startsWith(v) || net.departures[b[1]] - net.departures[a[1]]).slice(0, 6)
  $('#found').innerHTML = hit.map(([, s]) => btn('pick', esc(net.names[s]), 'hit', `data-id="${s}"`)).join('') || (v.length > 1 ? '<p class="note">No station by that name.</p>' : '')
})
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input,textarea') || $('#dialog').open || guided()) return
  if (e.key === ' ' && S.g && ['play', 'watch'].includes(S.screen) && !e.target.matches('button')) { e.preventDefault(); actions.run() }
  if (S.screen !== 'play' || S.g.curse.puzzle) return
  const cat = Object.keys(CATS)[e.key - 1], all = S.q && variants(S.g, S.q.cat), step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
  if (cat) document.querySelector(`.lever[data-id=${cat}]`)?.click()
  if (step && all) { e.preventDefault(); actions.q(all[(all.findIndex((q) => q.id === S.q.id) + step + all.length) % all.length].id) }
  if (e.key === 'Enter' && S.q && !e.target.matches('button')) ask()
  if (e.key === 'Escape') { S.q ? drop() : S.sel >= 0 ? actions.unsel() : S.drawer && actions.drawer() }
})
// Resting a mouse on an answer previews it; a tap or key press latches it.
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse' || !S.g || !S.q && !S.clue) return
  const b = e.target.closest?.('.balance button')
  if (b || S.hovering) hold(b ? +b.dataset.id : null)
  S.hovering = !!b
})
$('#dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close() })
$('#dialog').addEventListener('close', () => { if (S.wasRunning) S.run = true; S.wasRunning = false })
addEventListener('pagehide', save)
document.addEventListener('visibilitychange', () => { if (document.hidden) save() })
// Keep the countdown honest, and turn the page at midnight.
let shownDay = dayNumber()
setInterval(() => {
  if (S.screen !== 'home' || S.free || S.invite || S.busy) return
  render()
  if (shownDay !== dayNumber()) { shownDay = dayNumber(); showMap() }
}, 20000)
addEventListener('hashchange', openLink)
board.onStation = select
board.onTap = tapMap
board.map.on('error', (e) => console.warn('map:', e.error?.message))

render()
requestAnimationFrame(frame)
board.ready.then(async () => {
  $('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show')
  if (await openLink()) return
  showMap()
})
