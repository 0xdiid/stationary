import { Net, dist } from './net.js'
import { MAPS, CATS } from './maps.js'
import { Game, prepare, hash, clock, cap, fmtDist, cardInfo, isTime, bonus, CARDS, LEVELS, poiName } from './game.js'
import { Zone, CLUES } from './zone.js'
import { botDecide, botStep, zoneStep } from './bot.js'
import { Board, SPLIT } from './map.js'

const $ = (q) => document.querySelector(q)
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const dur = (m) => (m = Math.round(m), m < 60 ? `${m} min` : `${(m / 60) | 0} h ${String(m % 60).padStart(2, '0')}`)
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('stationary:' + k)) ?? d } catch { return d } }, set: (k, v) => { try { localStorage.setItem('stationary:' + k, JSON.stringify(v)) } catch { /* private mode: play on without saves */ } }, del: (k) => { try { localStorage.removeItem('stationary:' + k) } catch { /* same */ } } }

const board = new Board('map')
window.stationary = { board, get g() { return S.g }, get S() { return S } } // console access, handy for bug reports
const S = { screen: 'home', map: store.get('map', 'ch'), level: store.get('level', 'normal'), tab: 'ask', sel: -1, q: null, target: undefined, run: false, speed: 1, g: null, z: null }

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

const today = () => new Date().toLocaleDateString('en-CA')
const newSeed = () => Math.random().toString(36).slice(2, 8)

async function start({ map, level, seed, hider, spot, daily, challenge }) {
  const w = await openWorld(map)
  if (!w) return render()
  S.opts = { map, level, seed, hider: hider ?? null, spot: spot ?? null, daily, challenge }
  enter(new Game(w, S.opts))
  chime([392, 523, 659])
}
function enter(g) {
  resetBoard()
  Object.assign(S, { g, screen: g.human ? 'watch' : 'play', tab: 'ask', sel: -1, q: null, target: undefined, pick: null, run: g.human, z: null, par: null, cat: null })
  board.dusk(g.cand, null)
  drawAll()
  render()
  board.fitStations(g.list())
  if (g.phase === 'zone') enterZone()
}
function resetBoard() { board.clearMarkers(); board.tint(null); board.hint(null); board.zone(null); board.detail(false); board.set({ trail: [], plan: [] }) }
function goHome() {
  save()
  resetBoard()
  Object.assign(S, { screen: 'home', g: null, z: null, run: false, busy: null, q: null, pick: null })
  if (board.net) board.dusk(new Uint8Array(board.net.n).fill(1), null)
  history.replaceState(null, '', location.pathname)
  render()
  board.peek(MAPS[S.map])
}
function save() { if (S.g && S.screen !== 'over' && S.g.phase !== 'over') store.set('save', { game: S.g.save(), opts: S.opts }) }
async function resume() {
  const s = store.get('save')
  const w = s && await openWorld(s.game.map)
  if (!w) return render()
  if (w.d.date !== s.game.date || w.net.n <= s.game.hider) { store.del('save'); toast('That game used an older timetable', 'It cannot be resumed. Start a new one.'); return render() }
  S.opts = s.opts
  S.map = s.game.map
  enter(Game.restore(w, s.game))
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
  if (!zd || spot >= zd.n.length / 2) { toast('That challenge link is damaged', 'Ask for a fresh copy of it.', 'bad'); return false }
  S.map = map
  S.screen = 'home'
  S.invite = { map, level, seed, hider, spot, challenge: true }
  board.dusk(new Uint8Array(w.net.n).fill(1), null)
  board.peek(MAPS[map])
  render()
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
    if (e.type === 'board' && e.delay) toast('Running late', `This train is ${e.delay / 60} minutes behind the timetable.`, 'bad')
    if (e.type === 'missed') toast('Missed connection', 'It left before you got there. Pick another train.', 'bad')
    if (e.type === 'ticket') toast('No ticket', `You can board again from ${clock(g.curse.ticket)}.`, 'bad')
    if (e.type === 'doors') toast(`Rolled ${e.a} and ${e.b}`, 'The doors stayed shut. You need 6 or more to board.', 'bad')
    if (e.type === 'over') return over()
  }
  if (g.human) S.think = true
  if (ev.some((e) => e.type === 'arrive') && !g.plan.length) { S.run = g.human; S.sel = -1; if (!g.human) S.tab = 'travel' }
  if (ev.some((e) => ['missed', 'ticket', 'doors'].includes(e.type)) && !g.human) { S.run = false; S.tab = 'travel' }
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
  if (g.ride) {
    const n = g.ride.calls[p.i + 1], el = $('#next')
    if (el && n) el.textContent = `Next stop ${g.net.names[n.s]}, ${clock(n.arr + g.ride.delay)}`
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
  const g = S.g, q = S.q
  board.tint(null)
  if (!q || S.screen !== 'play') return board.hint(S.sel >= 0 ? { points: [[g.net.names[S.sel], g.net.lat[S.sel], g.net.lon[S.sel]]] } : null)
  board.hint(shapeOf(q, S.target, g.pos(), g))
  if (g.level !== 'hard' && !q.off && q.cat !== 'photo' && (q.cat !== 'whatif' || S.target !== undefined)) board.tint([...ordered(g.split(q, S.target))].map(([a, l], i) => [colourOf(a, i), l]))
}
const colourOf = (a, i) => (a === 'Out of range' ? '#9fb0cc' : SPLIT[i % SPLIT.length])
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
function chime(notes) {
  if (store.get('mute', false)) return
  try {
    audio ||= new AudioContext()
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), v = audio.createGain(), t = audio.currentTime + i * 0.16
      o.frequency.value = f; o.type = 'triangle'
      v.gain.setValueAtTime(0, t); v.gain.linearRampToValueAtTime(0.11, t + 0.02); v.gain.exponentialRampToValueAtTime(0.001, t + 0.7)
      o.connect(v).connect(audio.destination); o.start(t); o.stop(t + 0.75)
    })
  } catch { /* no audio, no problem */ }
}
function toast(title, text = '', kind = '') {
  const el = document.createElement('div')
  el.className = `toast ${kind}`
  el.innerHTML = `<strong>${esc(title)}</strong>${text ? `<span>${esc(text)}</span>` : ''}`
  $('#toasts').append(el)
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove()
  setTimeout(() => el.remove(), 5200)
}
function dialog(html) { const d = $('#dialog'); d.innerHTML = html; if (!d.open) d.showModal() }

const btn = (act, label, cls = '', extra = '') => `<button type="button" data-act="${act}" class="${cls}" ${extra}>${label}</button>`
const holes = (n) => `<span class="holes" aria-hidden="true">${'<i></i>'.repeat(Math.min(n, 8))}</span>`
const ticket = (q) => `<button type="button" class="ticket cat-${q.cat} ${S.q?.id === q.id ? 'on' : ''}" data-act="q" data-id="${esc(q.id)}" ${q.off ? `aria-disabled="true" title="${esc(q.off)}"` : ''} aria-label="${esc(q.title)}, gives the hider ${plural(q.draw, 'card')}"><span>${esc(q.title)}</span>${holes(q.draw)}</button>`
const chip = (label, cls = '') => `<span class="chip ${cls}">${esc(label)}</span>`

function lineTag(net, t) {
  const [label, color, kind] = net.route(t)
  return `<b class="line k${kind}" ${/^[0-9a-f]{6}$/i.test(color) ? `style="--c:#${color}"` : ''}>${esc(label)}</b>`
}
function factRows(g, s) {
  const { w, net } = g, f = w.facts, u = g.cfg.unit, r = []
  for (const k in w.d.adm) r.push([cap(k), w.d.adm[k][s]])
  if (f.elev) r.push(['Altitude', `${f.elev[s]} m`])
  if (f.temp) r.push(['July high', `${f.temp[s]}°C`], ['July rain', `${f.rain[s]} mm`])
  for (const k of ['coast', 'lake', 'border']) if (f[k]) r.push([{ coast: 'To the sea', lake: 'To a lake', border: 'To the border' }[k], fmtDist(f[k][s], u)])
  r.push(['Trains a day', net.departures[s]])
  return `<dl class="facts">${r.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>`
}

// ---------- screens ----------

function render() {
  const focus = document.activeElement?.dataset?.act ? [document.activeElement.dataset.act, document.activeElement.dataset.id] : null
  const scroll = $('#scroll')?.scrollTop || 0, view = S.screen + S.tab
  document.body.dataset.screen = S.screen
  const html = S.busy ? `<div class="pad"><h2>${esc(S.busy)}</h2><p>Reading a full day of real departures.</p><div class="load"></div></div>`
    : { home, play, watch, over: overView, spot: spotView, hide: hideView, zone: zoneView }[S.screen]()
  $('#panel').innerHTML = html
  hud()
  if (S.view === view && $('#scroll')) $('#scroll').scrollTop = scroll
  S.view = view
  if (focus) $(`[data-act="${focus[0]}"]${focus[1] ? `[data-id="${CSS.escape(focus[1])}"]` : ''}`)?.focus({ preventScroll: true })
}

function hud() {
  const h = $('#hud'), g = S.g
  h.hidden = !g || !['play', 'watch', 'zone'].includes(S.screen)
  if (h.hidden) return
  const n = S.z ? S.z.count() : g.count()
  h.innerHTML = `<div class="time"><b id="clock">${clock(g.t + (S.z?.minutes || 0) * 60)}</b><div id="day" title="The hider wins at ${clock(g.cfg.deadline)}"><i></i></div><small>until ${clock(g.cfg.deadline)}</small></div>
    <div class="left"><b>${n}</b><small>${S.z ? 'spots' : n === 1 ? 'place' : 'places'} left</small></div>
    <div class="tools">${btn('mute', store.get('mute', false) ? 'Sound on' : 'Mute')}${btn('help', 'Rules')}${btn('home', 'Leave')}</div>`
  live()
}

function home() {
  const m = MAPS[S.map], saved = store.get('save'), best = store.get('best', {})[S.map + S.level], daily = store.get('daily', {})[today() + S.map]
  if (S.invite) {
    const i = S.invite
    return `<div class="pad"><h1>Stationary</h1><h2>Somebody is hiding from you in ${esc(MAPS[i.map].name)}</h2><p>A friend picked a station and a street corner. Find them on the real timetable before ${clock(MAPS[i.map].deadline)}.</p><div class="row">${btn('invite', 'Start looking', 'primary')}${btn('noinvite', 'Not now')}</div></div>`
  }
  return `<div class="pad" id="scroll">
    <h1>Stationary</h1>
    <p class="lede">Someone is hiding at a station. Ask questions, catch real trains, and find them before the day runs out.</p>
    ${saved ? `<button type="button" class="resume" data-act="resume"><span><b>Carry on in ${esc(MAPS[saved.game.map].name)}</b><small>${clock(saved.game.t)}, ${plural(saved.game.cand.length, 'place')} left</small></span></button>` : ''}
    <div class="maps" role="radiogroup" aria-label="Map">${Object.entries(MAPS).map(([k, x]) => `<button type="button" role="radio" aria-checked="${k === S.map}" data-act="map" data-id="${k}" class="mapcard"><b>${x.name}</b><small>${x.size}</small></button>`).join('')}</div>
    <p>${m.blurb}</p>
    <p class="quirk"><b>${m.quirk.name}.</b> ${m.quirk.text}</p>
    <div class="seg" role="radiogroup" aria-label="Difficulty">${Object.entries(LEVELS).map(([k, x]) => `<button type="button" role="radio" aria-checked="${k === S.level}" data-act="level" data-id="${k}">${x[0]}</button>`).join('')}</div>
    <p class="note">${LEVELS[S.level][1]}${S.level === 'hard' ? ' No answer previews on the map.' : ''}${best ? ` Your best: ${dur(best)}.` : ''}</p>
    <div class="row">${btn('seek', 'Seek', 'primary big')}${btn('hide', 'Hide', 'big')}</div>
    <div class="row links">${btn('daily', daily ? `Today’s game: ${dur(daily)}` : 'Play today’s game', 'link')}${btn('help', 'How to play', 'link')}</div>
  </div>`
}

const COACH = [
  [(g) => g.stats.questions === 0, 'Pick a question to see how it would split the map. The closer to half and half, the more you learn.'],
  [(g) => g.stats.questions >= 1 && g.stats.trains === 0, 'The hider needs a few minutes before the next question. Ride while you wait: tap a lit station on the map.'],
  [(g) => g.ride && g.stats.trains === 1, 'You can ask from a moving train. A radar from the right bit of track is worth two from the platform.'],
  [(g) => g.stats.trains >= 1 && !g.ride && g.count() <= 6 && !g.stats.searches, 'Few places left. Go to one and search it.'],
]
const coach = (g) => { if (store.get('coached', false)) return ''; const c = COACH.find(([f]) => f(g)); return c ? `<p class="coach">${c[1]}</p>` : '' }

function whereSign(g) {
  if (g.ride) return `<div class="sign aboard"><small>Aboard ${lineTag(g.net, g.ride.trip)}</small><h2>${esc(g.net.head(g.ride.trip))}</h2><p id="next"></p></div>`
  if (g.walk) return `<div class="sign aboard"><small>Walking to</small><h2>${esc(g.net.names[g.walk.to])}</h2><p>There at ${clock(g.walk.t1)}</p></div>`
  return `<div class="sign"><h2>${esc(g.net.names[g.at])}</h2><p>${esc(Object.values(g.w.d.adm).map((v) => v[g.at]).filter((v, i, a) => a.indexOf(v) === i).join(', '))}</p></div>`
}
function curses(g) {
  const k = g.curse, o = []
  if (k.doors) o.push(`${CARDS.doors.name}: ${plural(k.doors, 'boarding')} left`)
  if (k.greedy) o.push(`${CARDS.greedy.name}: ${plural(k.greedy, 'question')} left`)
  if (k.quiet > g.t) o.push(`${CARDS.quiet.name} until ${clock(k.quiet)}`)
  if (k.ticket > g.t) o.push(`${CARDS.ticket.name} until ${clock(k.ticket)}`)
  if (k.blank?.until > g.t) o.push(`No ${CATS[k.blank.cat][0]} until ${clock(k.blank.until)}`)
  if (k.puzzle) o.push(CARDS.puzzle.name)
  return o.length ? `<div class="curses">${o.map((x) => chip(x, 'bad')).join('')}</div>` : ''
}
function transport(g) {
  if (g.nextEvent() === null) return ''
  return `<div class="transport">${btn('run', S.run ? 'Pause' : g.ride || g.walk ? 'Ride on' : 'Go', 'primary')}${btn('speed', `${S.speed}× speed`)}${btn('skip', g.ride ? 'Skip to arrival' : 'Skip ahead')}</div>`
}

function play() {
  const g = S.g
  const tabs = [['ask', 'Ask'], ['travel', 'Travel'], ['log', 'Notes']]
  return `${whereSign(g)}${curses(g)}${transport(g)}
    <nav class="tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${S.tab === k}" data-act="tab" data-id="${k}">${l}</button>`).join('')}</nav>
    <div id="scroll" class="body">${coach(g)}${{ ask: askTab, travel: travelTab, log: logTab }[S.tab](g)}</div>${S.tab === 'ask' && S.q ? askBar(g) : ''}`
}

function askTab(g) {
  if (g.curse.puzzle) return `<form class="puzzle" data-act="solve"><h3>Scrambled sign</h3><p>Unscramble this station name before you ask anything else. A wrong try costs a minute.</p><div class="letters">${[...g.curse.puzzle.letters].map((c) => `<i>${esc(c)}</i>`).join('')}</div><input name="guess" aria-label="Station name" autocomplete="off" placeholder="Station name"><div class="row"><button class="primary">Try it</button>${btn('giveup', `Give up (${g.cfg.stuck / 2} min)`)}</div></form>`
  const menu = g.menu(), wait = g.replyAt > g.t && !g.curse.puzzle
  return `${wait ? `<p class="wait"><span>The hider takes the next question at <b>${clock(g.replyAt)}</b>.</span>${g.at >= 0 && !g.plan.length ? btn('wait', 'Wait here') : ''}</p>` : ''}
    ${Object.keys(CATS).map((c) => { const qs = menu.filter((q) => q.cat === c); return qs.length ? `<section class="cat"><h3>${CATS[c][0]}</h3><p>${CATS[c][1]}</p><div class="tickets">${qs.map(ticket).join('')}</div></section>` : '' }).join('')}
    <p class="note">Each punched hole is a card for the hider, who keeps the best one. Asking the same thing twice doubles the price.</p>`
}
function askBar(g) {
  const q = g.menu().find((x) => x.id === S.q.id)
  if (!q) return ''
  S.q = q
  const need = q.cat === 'whatif' && S.target === undefined
  let split = ''
  if (!need && !q.off && q.cat !== 'photo' && g.level !== 'hard') {
    const m = [...ordered(g.split(q, S.target))]
    const row = ([a, l], i) => `<li><i style="background:${colourOf(a, i)}"></i><span>${esc(a)}</span><b>${l.length}</b></li>`, out = m.find(([a]) => a === 'Out of range'), named = m.filter((x) => x !== out)
    split = `<ul class="split">${named.slice(0, 4).map(row).join('')}${named.length > 4 ? `<li><span>${plural(named.length - 4, 'other')}</span><b>${named.slice(4).reduce((n, x) => n + x[1].length, 0)}</b></li>` : ''}${out ? row(out, 0) : ''}</ul>`
  }
  const text = need ? 'Tap a station on the map to compare it with where you are.' : q.cat === 'whatif' ? `If I went to ${g.net.names[S.target]}, would I be closer to you?` : q.ask || q.off
  const mine = q.mine === undefined ? '' : ` <small>You: ${esc(fmtFact(q.key, q.mine, g.cfg.unit))}</small>`
  return `<div class="askbar cat-${q.cat}"><p>${esc(text)}${mine}</p>${split}<div class="row">${btn('ask', `Ask for ${plural(q.draw, 'card')}`, 'primary', need || q.off ? 'disabled' : '')}${btn('unq', 'Cancel')}</div>${q.off && q.ask ? `<small>${esc(q.off)}</small>` : ''}</div>`
}
const fmtFact = (k, v, u) => k === 'elev' ? `${v} m` : k === 'temp' ? `${v}°C` : k === 'rain' ? `${v} mm` : k === 'busy' ? plural(v, 'train') : k === 'name' ? plural(v, 'character') : fmtDist(v, u)

function journeyCard(g) {
  const s = S.sel, legs = S.legs, n = g.net
  const head = `<div class="dest"><h3>${esc(n.names[s])}</h3>${btn('unsel', 'Close', 'link')}</div>`
  if (s === g.at) return `<div class="card">${head}${factRows(g, s)}</div>`
  const mark = g.phase === 'seek' ? btn('mark', g.cand[s] ? 'Rule out' : 'Put back', 'link') : ''
  if (!legs) return `<div class="card">${head}<p>No way there before the timetable ends.</p>${factRows(g, s)}${mark}</div>`
  let end = 0
  const rows = legs.map((l, i) => {
    if (l.walk !== undefined) { end += 0; return `<li><b class="line walk">Walk</b><span>${esc(n.names[l.to])}<small>${dur(l.dur / 60)}</small></span></li>` }
    const c = n.stops(l.trip), d = g.ride?.trip === l.trip ? g.ride.delay : 0
    return `<li>${lineTag(n, l.trip)}<span>${i === 0 && g.ride ? 'Stay on to' : `${clock(c[l.i].dep)} from ${esc(n.names[c[l.i].s])} to`} ${esc(n.names[c[l.j].s])}<small>arrives ${clock(c[l.j].arr + d)}, ${plural(l.j - l.i, 'stop')}</small></span></li>`
  }).join('')
  return `<div class="card">${head}<p><b>There at ${clock(S.eta)}</b>, ${dur((S.eta - g.t) / 60)} from now</p><ol class="legs">${rows}</ol><div class="row">${btn('go', 'Travel there', 'primary')}${mark}</div>${factRows(g, s)}</div>`
}
function travelTab(g) {
  const n = g.net
  let h = S.sel >= 0 ? journeyCard(g) : ''
  if (g.at >= 0 && S.sel < 0) {
    const done = g.searched.includes(g.at)
    h += `<div class="card search ${g.cand[g.at] ? 'lit' : ''}"><p>${done ? 'You have searched here.' : g.cand[g.at] ? 'The hider could be here.' : 'You have ruled this station out.'}</p>${done ? '' : btn('search', `Search the area (${g.cfg.search} min)`, g.cand[g.at] ? 'primary' : '')}</div>`
  }
  if (S.sel < 0) h += `<label class="find"><span>Find a station</span><input id="find" autocomplete="off" placeholder="Type a name, or tap the map"></label><div id="found"></div>`
  if (g.ride && S.sel < 0) {
    const i = g.pos().i, r = g.ride
    h += `<h3>Calling at</h3><ol class="calls">${r.calls.slice(i + 1, i + 25).map((c, x) => { const j = i + 1 + x; return `<li class="${j === r.j ? 'off' : ''} ${g.cand[c.s] ? '' : 'dim'}"><time>${clock(c.arr + r.delay)}</time><span>${esc(n.names[c.s])}</span>${j === r.j ? '<em>Getting off</em>' : btn('alight', 'Get off here', 'link', `data-id="${j}"`)}</li>` }).join('')}</ol>`
  } else if (g.at >= 0 && S.sel < 0) {
    const d = n.board(g.at, Math.max(g.t, g.curse.ticket), 14)
    h += `<h3>Departures</h3><div class="board">${d.length ? d.map((x) => `<button type="button" data-act="dep" data-id="${x.trip}:${x.i}" class="${S.dep === `${x.trip}:${x.i}` ? 'on' : ''}"><time>${clock(x.dep)}</time>${lineTag(n, x.trip)}<span>${esc(n.head(x.trip))}</span></button>${S.dep === `${x.trip}:${x.i}` ? depStops(g, x) : ''}`).join('') : '<p>Nothing else leaves in the next 6 hours.</p>'}</div>`
  }
  return h
}
function depStops(g, x) {
  const c = g.net.stops(x.trip)
  return `<ol class="calls">${c.slice(x.i + 1).map((y, k) => `<li class="${g.cand[y.s] ? '' : 'dim'}"><time>${clock(y.arr)}</time><span>${esc(g.net.names[y.s])}</span>${btn('ride', 'Ride to here', 'link', `data-id="${x.trip}:${x.i}:${x.i + 1 + k}"`)}</li>`).join('')}</ol>`
}

function logTab(g, all = false) {
  const items = g.log.filter((e) => all || e.kind !== 'info').slice().reverse()
  if (!items.length) return '<p class="note">Your questions, trains and the hider’s curses are listed here as you go.</p>'
  return `<ol class="log">${items.map((e) => {
    const i = g.log.indexOf(e)
    if (e.kind === 'answer') {
      const ev = e.q.cat === 'photo' && e.answer !== 'Vetoed' ? evidence(e, i, g) : ''
      return `<li class="ans cat-${e.q.cat}"><time>${clock(e.t)}</time><div><p>${esc(e.ask || e.text)}</p>${ev || `<b>${esc(e.answer)}</b>`}${e.note ? `<small>${esc(e.note)}</small>` : ''}${e.before !== e.after ? `<small>${e.before} down to ${e.after}</small>` : ''}</div></li>`
    }
    return `<li class="k-${e.kind}"><time>${clock(e.t)}</time><div>${e.card ? `<b>${esc(CARDS[e.card].name)}</b> ` : ''}${esc({ board: 'Boarded ', arrive: 'Arrived at ' }[e.kind] || '')}${esc(e.text)}</div></li>`
  }).join('')}</ol>`
}

// ---------- evidence ----------

function evidence(e, i, g) {
  if (e.q.key === 'board') return `<table class="hidden-board"><tbody>${e.data.map((r) => `<tr><td>${clock(r.dep)}</td><td>${esc(r.line)}</td></tr>`).join('')}</tbody></table>`
  if (e.q.key === 'aerial') return `<button type="button" class="shot" data-act="shot" data-id="${i}" aria-label="Enlarge aerial view">${aerial(e.data.lat, e.data.lon, g.cfg.aerial, e.data.z)}</button><small>Imagery: ${esc(g.cfg.aerial.credit)}</small>`
  if (!e.data) return '<small>Waiting for the photo</small>'
  if (!e.data.url) return '<b>The hider has no photo to send</b><small>Nobody has published one near that station. You were not charged a repeat price.</small>'
  return `<button type="button" class="shot" data-act="shot" data-id="${i}" aria-label="Enlarge photo"><img src="${esc(e.data.url)}" alt="A photo taken near the hider’s station"></button><small>${S.screen === 'over' ? esc(e.data.title) + '. ' : ''}Photo: ${esc(e.data.by)}, ${esc(e.data.licence)}, Wikimedia Commons</small>`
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
  const g = S.g, q = S.q, was = g.log.length
  const e = g.ask(q, S.target)
  if (!e) return
  Object.assign(S, { q: null, target: undefined, pick: null })
  const after = g.log.slice(was).filter((x) => x.kind === 'curse' || x.kind === 'move')
  if (e.answer === 'Vetoed') { toast('Vetoed', 'The hider refused to answer. They still drew their cards.', 'bad'); chime([330, 262]) }
  else if (e.q.cat === 'photo') { S.tab = 'log'; toast('Evidence received', 'Work out what it tells you. Nothing is ruled out for you.'); chime([523, 659]) }
  else {
    toast(e.answer, `${e.note ? e.note + '. ' : ''}${e.before} places down to ${e.after}.`, 'answer')
    chime(['Yes', 'Hotter', 'Closer'].includes(e.answer) ? [523, 659, 784] : [523, 440])
  }
  for (const x of after) toast(x.card ? CARDS[x.card].name : 'The hider moved', x.text, 'bad')
  if (g.curse.puzzle) S.tab = 'ask'
  if (e.q.cat === 'photo' && e.answer !== 'Vetoed') { const p = gather(e, g); drawAll(); render(); await p }
  if (S.g !== g) return
  drawAll()
  render()
  save()
  const left = g.list()
  if (e.after < e.before * 0.6 && left.length) board.fitStations([...left, ...(g.at >= 0 ? [g.at] : [])], 12)
}

function select(s) {
  const g = S.g
  if (S.screen === 'hide') { if (S.w.hideable.includes(s)) { S.sel = s; hideMarks(); render() } else toast('Out of reach', `You cannot get to ${S.w.net.names[s]} before ${clock(S.w.cfg.seekAt)}.`); return }
  if (S.screen === 'watch' && S.pick === 'move') { if (g.moveOptions().includes(s)) { S.pick = null; g.play('move', s); toast('You moved', `Now at ${g.net.names[s]}.`); drawAll(); render() } else toast('Too far', 'Pick one of the lit stations.'); return }
  if (S.screen !== 'play' || g.phase !== 'seek') return
  if (S.q?.cat === 'whatif') { if (s === g.at) return; S.target = s; preview(); render(); return }
  Object.assign(S, { sel: s, tab: 'travel', q: null, run: false })
  const r = g.reachNow()
  S.legs = s === g.at ? null : g.net.journey(r, s)
  S.eta = r.arr[s]
  drawAll()
  render()
  const sc = $('#scroll'); if (sc) sc.scrollTop = 0
}
function travel(legs) {
  const g = S.g
  if (!g.go(legs)) return toast('That train has gone', 'Pick another one.', 'bad')
  Object.assign(S, { sel: -1, legs: null, dep: null, run: true, tab: g.stats.trains || !g.stats.questions ? S.tab : 'ask' })
  drawAll()
  render()
}

function search() {
  const g = S.g, found = g.search()
  if (g.phase === 'over') return over()
  if (found) { chime([392, 494, 587, 784]); toast('They are here', 'The hider is within a quarter mile. Finish it on foot.', 'answer'); enterZone(); return }
  toast('Nobody here', `${plural(g.cfg.search, 'minute')} gone.`, 'bad')
  chime([330, 262])
  drawAll(); render(); save()
}

// ---------- the endgame ----------

async function enterZone() {
  const g = S.g
  S.run = false
  save()
  let d
  try { d = await zoneData(g.w.d.id, g.hider) } catch { toast('The streets did not load', 'Check your connection, then press Resume from the first screen.', 'bad'); return goHome() }
  S.z = new Zone(d, { seed: g.seed, spot: g.spot })
  S.screen = 'zone'
  board.detail(true)
  board.tint(null); board.hint(null)
  if (!g.human) board.marker('hider')
  drawZone()
  const ll = board.zoneLL(g.hider)
  board.fit([ll(-410, -410), ll(410, 410)], 17)
  board.onPoint = g.human ? () => {} : walkTo
  render()
  if (g.human) botZone()
}
function drawZone() {
  const g = S.g, z = S.z, ll = board.zoneLL(g.hider)
  board.zone(z, g.hider)
  const [lo, la] = ll(z.x[z.me], z.y[z.me])
  board.marker('me', 'me', la, lo)
  if (g.human || z.found) { const [a, b] = ll(z.x[z.spot], z.y[z.spot]); board.marker('hider', 'hider', b, a) }
  const c = $('#clock'); if (c) c.textContent = clock(g.t + z.minutes * 60)
}
async function walkTo(lngLat) {
  const z = S.z, g = S.g
  if (S.walking || z.found) return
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
  while (S.z === z && !z.found) { const r = zoneStep(z); if (r.clue) toast(`The seeker asked: ${CLUES[r.clue][0]}`, z.log.at(-1).a); drawZone(); render(); await new Promise((r) => setTimeout(r, r.clue ? 1300 : 550)) }
  if (S.z === z) caught()
}
function zoneView() {
  const g = S.g, z = S.z
  return `<div class="sign"><h2>${esc(g.net.names[g.hider])}</h2><p>${g.human ? 'The seeker is in your streets' : 'The hider is inside the dashed circle'}</p></div>
  <div class="body" id="scroll">${g.human ? `<p>They have ${plural(z.count(), 'spot')} left to check.</p>` : `<p>Tap a corner to walk there. You spot the hider from 35 metres. Lit dots are places they could still be.</p>
    <div class="clues">${Object.entries(CLUES).filter(([k]) => k !== 'photo' || g.cfg.aerial.close !== undefined).map(([k, [t, m, d]]) => `<button type="button" data-act="clue" data-id="${k}" ${z.can(k) ? '' : 'disabled'}><b>${t}</b><small>${m} min. ${d}</small></button>`).join('')}</div>`}
    <ol class="log">${z.log.slice().reverse().map((l) => `<li class="ans"><div><p>${CLUES[l.k][0]}</p>${l.k === 'photo' ? spotPhoto(g, z) : `<b>${esc(cap(l.a))}</b>`}</div></li>`).join('')}</ol></div>`
}
function spotPhoto(g, z) { const [lo, la] = board.zoneLL(g.hider)(z.x[z.spot], z.y[z.spot]), a = g.cfg.aerial; return `<span class="shot">${aerial(la, lo, a, a.z + a.close, a.close ? 1 : 3)}</span><small>Imagery: ${esc(a.credit)}</small>` }

// ---------- the end ----------

function verdict(score, par) {
  const r = score / par
  return r <= 0.8 ? 'Gold. You out-thought the computer.' : r <= 1.1 ? 'Silver. Level with the computer.' : r <= 1.6 ? 'Bronze. The computer was quicker.' : 'Found, eventually.'
}
async function over() {
  const g = S.g
  S.run = false
  store.del('save')
  if (!g.human) store.set('coached', true)
  board.onPoint = null
  S.screen = 'over'
  if (!S.z) { drawAll(); board.marker('hider', 'hider', g.net.lat[g.hider], g.net.lon[g.hider]); board.fitStations([g.hider, ...g.trail.map((t) => t.s)]) }
  chime(g.found !== g.human ? [523, 659, 784, 1047] : [392, 330, 262])
  render()
  if (g.human) { const b = store.get('besthide', {}); if (!(b[g.w.d.id] >= g.score)) { b[g.w.d.id] = g.score; store.set('besthide', b) } return }
  if (g.found) {
    const b = store.get('best', {}), k = g.w.d.id + g.level
    if (!S.opts.challenge && !(b[k] <= g.score)) { b[k] = g.score; store.set('best', b) }
    if (S.opts.daily) { const d = store.get('daily', {}); d[today() + g.w.d.id] ??= g.score; store.set('daily', d) }
  }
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
function overView() {
  const g = S.g, p = S.par, n = g.net, m = Math.round((g.ended - g.cfg.seekAt) / 60)
  const title = g.human ? (g.found ? `You lasted ${dur(g.score)}` : 'They never found you') : g.found ? `Found in ${dur(g.score)}` : 'The hider got away'
  const sum = `<dl class="sum"><div><dt>On the clock</dt><dd>${dur(m)}</dd></div><div><dt>${g.human ? 'Your' : 'The hider’s'} time bonuses</dt><dd>+${dur(g.bonus)}</dd></div><div class="tot"><dt>${g.human ? 'Hiding time' : 'Your time'}</dt><dd>${dur(g.score)}</dd></div>${!g.human && p ? `<div><dt>Computer on the same game</dt><dd>${p.found ? dur(p.score) : 'Never found them'}</dd></div>` : ''}</dl>`
  return `<div class="pad" id="scroll"><h1>${title}</h1>
    <p>${g.human ? 'You were' : 'They were'} at <b>${esc(n.names[g.hider])}</b>${S.z ? `, ${spotName(S.z)}` : ''}.</p>
    ${!g.human && g.found ? `<p class="medal">${p ? (p.found ? verdict(g.score, p.score) : 'Gold. The computer never found them.') : 'Checking how the computer did'}</p>` : ''}
    ${sum}
    <p class="note">${[plural(g.stats.questions, 'question'), plural(g.stats.trains, 'train'), plural(g.stats.searches, 'search').replace('searchs', 'searches'), plural(g.stats.cards, 'card') + ' drawn'].join(', ')}.</p>
    <div class="row">${btn('again', g.human ? 'Hide again' : 'New hider', 'primary')}${btn('home', 'Maps')}</div>
    <div class="row links">${btn('share', 'Copy result', 'link')}${g.human || S.opts.challenge || !S.z || g.moved ? '' : btn('dare', 'Send a friend this exact hider', 'link')}</div>
    <h3>What happened</h3>${logTab(g)}</div>`
}
const spotName = (z) => { const c = z.adj[z.spot].map((e) => z.names[e[2]]).filter(Boolean)[0]; return c ? `on ${esc(c)}` : `next to: ${esc(z.nextTo(z.spot))}` }
function shareText(g) {
  const w = 12, a = g.log.filter((e) => e.kind === 'answer' && e.after < e.before), bar = a.slice(0, w).map((e) => (e.after / e.before < 0.3 ? '🟨' : e.after / e.before < 0.65 ? '🟦' : '⬛')).join('')
  return `Stationary, ${g.cfg.name}${S.opts.daily ? ` ${today()}` : ''}\n${g.found ? `Found in ${dur(g.score)}` : 'The hider got away'}${S.par?.found ? ` (computer: ${dur(S.par.score)})` : ''}\n${bar}`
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
function hideView() {
  const w = S.w, s = S.sel, fake = { w, net: w.net, cfg: w.cfg }
  return `<div class="pad" id="scroll"><h1>Pick a hiding place</h1><p>You leave ${esc(w.cfg.start)} at ${clock(w.cfg.hideAt)} and must be hidden by ${clock(w.cfg.seekAt)}. Lit stations are within reach.</p>
    <label class="find"><span>Find a station</span><input id="find" autocomplete="off" placeholder="Type a name, or tap the map"></label><div id="found"></div>
    ${s >= 0 ? `<div class="card"><h3>${esc(w.net.names[s])}</h3><p>You could be there by ${clock(w.headArr[s])}.</p>${factRows(fake, s)}<div class="row">${btn('spot', 'Choose a corner', 'primary')}</div></div>` : '<p class="note">Quiet stations with few trains are slow to reach. Stations that look like every other station are hard to pin down.</p>'}
    <div class="row">${btn('home', 'Back')}</div></div>`
}
async function setupSpot() {
  try { S.z = new Zone(await zoneData(S.map, S.sel), { seed: 'pick' }) } catch { return toast('The streets did not load', 'Check your connection and try again.', 'bad') }
  S.screen = 'spot'
  S.spot = S.z.spot
  board.detail(true)
  const ll = board.zoneLL(S.sel)
  const draw = () => { const z = S.z; z.path = []; z.cand.fill(0); z.pool.forEach((i) => (z.cand[i] = 1)); board.zone(z, S.sel); const [lo, la] = ll(z.x[S.spot], z.y[S.spot]); board.marker('hider', 'hider', la, lo) }
  board.fit([ll(-410, -410), ll(410, 410)], 17)
  board.onPoint = (p) => { const [x, y] = board.zoneXY(S.sel, p); let b = -1, bd = 1e9; for (const i of S.z.pool) { const q = Math.hypot(S.z.x[i] - x, S.z.y[i] - y); if (q < bd) { bd = q; b = i } } S.spot = b; S.z.spot = b; draw(); render() }
  draw()
  render()
}
function spotView() {
  return `<div class="pad"><h1>Choose your corner</h1><p>Tap any lit dot. The seeker has to come within 35 metres of it.</p><p>You are <b>${spotName(S.z)}</b>, and the closest place on the map is: ${esc(S.z.nextTo(S.spot))}.</p>
    <div class="row">${btn('hidebot', 'Hide from the computer', 'primary')}</div><div class="row">${btn('hidefriend', 'Copy a link for a friend to seek you')}</div><div class="row">${btn('hide', 'Back')}</div></div>`
}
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
  if (g.log.slice(was).some((e) => e.kind === 'search')) toast('The seeker searched the wrong station', g.log.findLast((e) => e.kind === 'search').text)
  if (g.phase === 'zone') { toast('They are here', 'The seeker has reached your station.', 'bad'); enterZone(); return }
  if (g.phase === 'over') return over()
  if (g.pending) chime([659, 523])
  drawAll(); render(); save()
}
const cardFace = (c, g, act = '', id = '', on = false) => { const i = cardInfo(c, g.cfg); return `<${act ? 'button type="button"' : 'div'} class="play ${isTime(c) ? 'time' : i.curse ? 'curse' : 'power'} ${on ? 'on' : ''}" ${act ? `data-act="${act}" data-id="${id}"` : ''}><b>${esc(i.name)}</b><small>${esc(i.text)}</small></${act ? 'button' : 'div'}>` }
function watch() {
  const g = S.g, p = g.pending, n = g.count()
  let main
  if (p?.stage === 'answer') {
    main = `<div class="askbar cat-${p.q.cat}"><small>The seeker asks</small><p class="big">${esc(p.q.ask)}</p><p>The honest answer is <b>${esc(p.truth)}</b>. They would go from ${n} places to ${p.q.cat === 'photo' ? n : g.split(p.q, p.target).get(p.truth)?.length ?? n}.</p><div class="row">${btn('respond', 'Answer', 'primary', 'data-id="answer"')}${g.hand.includes('veto') ? btn('respond', 'Veto', '', 'data-id="veto"') : ''}${g.hand.includes('swap') && ['radar', 'match', 'measure', 'reach'].includes(p.q.cat) ? btn('respond', 'Swap', '', 'data-id="swap"') : ''}</div></div>`
  } else if (p) {
    S.keep ||= []
    main = `<div class="card"><h3>Keep ${p.keep === 1 ? 'one card' : `${p.keep} cards`}</h3><div class="hand">${p.cards.map((c, i) => cardFace(c, g, 'keep', i, S.keep.includes(i))).join('')}</div></div>`
  } else main = `<p>${g.count() === 1 ? 'They know where you are.' : `They have ${n} places left, and yours is one of them.`}</p>${S.pick === 'move' ? '<p class="coach">Tap a lit station on the map to run there.</p>' : ''}`
  const hand = g.hand.map((c, i) => `<div>${cardFace(c, g)}${CARDS[c]?.curse || c === 'move' ? btn('play', 'Play', 'primary', `data-id="${i}" ${!p && g.canPlay(c) ? '' : 'disabled'}`) : ''}</div>`).join('')
  return `<div class="sign"><small>You are hiding at</small><h2>${esc(g.net.names[g.hider])}</h2><p>${g.ride ? `Seeker aboard the ${esc(g.net.route(g.ride.trip)[0])} to ${esc(g.net.head(g.ride.trip))}` : g.at >= 0 ? `Seeker at ${esc(g.net.names[g.at])}` : 'Seeker on foot'}</p></div>${curses(g).replace('class="curses"', 'class="curses good"')}
    ${p ? '' : `<div class="transport">${btn('run', S.run ? 'Pause' : 'Play on', 'primary')}${btn('speed', `${S.speed}× speed`)}</div>`}
    <div id="scroll" class="body">${main}<h3>Your hand, worth +${dur(bonus(g.hand, g.cfg))}</h3><div class="hand">${hand || '<p class="note">Every question the seeker asks earns you a card.</p>'}</div><h3>So far</h3>${logTab(g)}</div>`
}

// ---------- rules ----------

const RULES = `<h2>How to play</h2><ol class="rules">
<li><b>Find the hider.</b> They took a train from the start and are waiting at a station you can reach. Lit land is still possible, dark land is ruled out.</li>
<li><b>Ask.</b> The hider must answer truthfully. Every question lets them draw cards and keep the best: extra minutes on your time, or curses that slow you down.</li>
<li><b>Travel.</b> Tap a station, or pick a train off the departure board. Every train runs to a real timetable, so a missed connection is a real missed connection.</li>
<li><b>Do both at once.</b> After a question the hider needs a while before the next one. Standing around for it wastes time. Riding does not.</li>
<li><b>Search.</b> At the right station, search the area, then track them down on foot through the actual streets within a quarter mile.</li></ol>
<p>Your time is the clock plus the time bonuses still in the hider’s hand. Lowest wins.</p>`

// ---------- input ----------

const actions = {
  map(id) { S.map = id; store.set('map', id); render(); board.peek(MAPS[id]) },
  level(id) { S.level = id; store.set('level', id); render() },
  seek() { start({ map: S.map, level: S.level, seed: newSeed() }) },
  daily() { start({ map: S.map, level: 'normal', seed: 'daily' + today(), daily: true }) },
  invite() { const i = S.invite; S.invite = null; start(i) },
  noinvite() { S.invite = null; goHome() },
  resume, home: goHome, hide() { board.onPoint = null; setupHide() }, spot: setupSpot, hidebot: hideFromBot,
  hidefriend() { copy(link({ map: S.map, level: S.level, seed: newSeed(), hider: S.sel, spot: S.spot }), 'Challenge link copied') },
  again() { S.g.human ? setupHide() : start({ map: S.map, level: S.g.level, seed: newSeed() }) },
  share() { copy(shareText(S.g), 'Result copied') },
  dare() { copy(link({ map: S.g.w.d.id, level: S.g.level, seed: S.g.seed, hider: S.g.hider, spot: S.z.spot }), 'Challenge link copied') },
  help() { S.wasRunning = S.run; S.run = false; dialog(`${RULES}<div class="row">${btn('close', 'Got it', 'primary')}</div>`) },
  close() { $('#dialog').close() },
  mute() { store.set('mute', !store.get('mute', false)); hud() },
  tab(id) { S.tab = id; if (id !== 'ask') { S.q = null; S.target = undefined } if (id === 'ask') S.run = false; S.sel = -1; drawAll(); render() },
  q(id) { S.run = false; S.q = S.q?.id === id ? null : S.g.menu().find((q) => q.id === id); S.target = undefined; preview(); render() },
  unq() { S.q = null; S.target = undefined; preview(); render() },
  ask,
  wait() { const g = S.g; const ev = g.advance(g.replyAt); live(); ev.length ? onEvents(ev) : (drawAll(), render(), save()) },
  giveup() { S.g.solve(null); S.g.phase === 'over' ? over() : (drawAll(), render()) },
  unsel() { S.sel = -1; S.legs = null; drawAll(); render() },
  mark() { S.g.cand[S.sel] ^= 1; drawAll(); render(); save() },
  go() { travel(S.legs) },
  dep(id) { S.dep = S.dep === id ? null : id; const [t, i] = id.split(':').map(Number); board.set({ plan: S.dep ? legLines([{ trip: t, i, j: S.g.net.stops(t).length - 1 }], S.g) : [] }); render() },
  ride(id) { const [trip, i, j] = id.split(':').map(Number); travel([{ trip, i, j }]) },
  alight(id) { const g = S.g; g.go([{ trip: g.ride.trip, i: g.pos().i, j: +id }]); drawAll(); render() },
  run() { S.run = !S.run; if (S.run) { S.q = null; S.sel = -1; S.legs = null; drawAll() } render() },
  speed() { S.speed = { 1: 3, 3: 8, 8: 1 }[S.speed]; render() },
  skip, search,
  clue(id) { const z = S.z, a = z.clue(id); if (a === null) return; if (id !== 'photo') toast(cap(a), `${plural(z.count(), 'spot')} left.`, 'answer'); chime([523, 659]); drawZone(); render() },
  shot(id) { const e = S.g.log[+id]; dialog(`${e.q.key === 'aerial' ? `<div class="shot full">${aerial(e.data.lat, e.data.lon, S.g.cfg.aerial)}</div>` : `<img class="full" src="${esc(e.data.url)}" alt="A photo taken near the hider’s station">`}<div class="row">${btn('close', 'Close', 'primary')}</div>`) },
  pick(id) { select(+id) },
  respond(id) { S.keep = []; S.g.respond(id); drawAll(); render() },
  keep(id) { const p = S.g.pending, i = +id; S.keep = S.keep.includes(i) ? S.keep.filter((x) => x !== i) : [...S.keep, i]; if (S.keep.length >= p.keep) { S.g.keep(S.keep); S.keep = []; S.run = true; S.think = true } drawAll(); render(); save() },
  play(id) { const g = S.g, c = g.hand[+id]; if (c === 'move') { S.pick = 'move'; S.run = false; const o = new Uint8Array(g.net.n); g.moveOptions().forEach((s) => (o[s] = 1)); board.dusk(o, null); return render() } if (g.play(c)) toast(`You played ${CARDS[c].name}`, g.log.at(-1).text); S.think = true; drawAll(); render(); save() },
}
document.addEventListener('click', (e) => { const b = e.target.closest('button[data-act]'); if (b && b.getAttribute('aria-disabled') !== 'true') actions[b.dataset.act]?.(b.dataset.id); else if (b) toast('Not yet', b.title) })
document.addEventListener('submit', (e) => { if (e.target.dataset.act !== 'solve') return; e.preventDefault(); const v = e.target.guess.value; if (!v.trim()) return; const ok = S.g.solve(v); if (S.g.phase === 'over') return over(); toast(ok ? 'That’s it' : 'Not that one', ok ? '' : 'One minute gone.', ok ? '' : 'bad'); drawAll(); render(); $('[name=guess]')?.focus() })
document.addEventListener('input', (e) => {
  if (e.target.id !== 'find') return
  const plain = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), v = plain(e.target.value.trim()), net = S.w.net
  const hit = v.length < 2 ? [] : net.names.map((n, s) => [plain(n), s]).filter(([n]) => n.includes(v)).sort((a, b) => b[0].startsWith(v) - a[0].startsWith(v) || net.departures[b[1]] - net.departures[a[1]]).slice(0, 6)
  $('#found').innerHTML = hit.map(([, s]) => btn('pick', esc(net.names[s]), 'hit', `data-id="${s}"`)).join('') || (v.length > 1 ? '<p class="note">No station by that name.</p>' : '')
})
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input,textarea') || $('#dialog').open) return
  if (e.key === ' ' && S.g && ['play', 'watch'].includes(S.screen) && !e.target.matches('button')) { e.preventDefault(); actions.run() }
  if (S.screen === 'play' && '123'.includes(e.key)) actions.tab(['ask', 'travel', 'log'][e.key - 1])
  if (e.key === 'Escape' && S.screen === 'play') { S.q ? actions.unq() : S.sel >= 0 && actions.unsel() }
})
$('#dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close() })
$('#dialog').addEventListener('close', () => { if (S.wasRunning) S.run = true; S.wasRunning = false })
addEventListener('pagehide', save)
addEventListener('hashchange', openLink)
board.onStation = select
board.map.on('error', (e) => console.warn('map:', e.error?.message))

render()
requestAnimationFrame(frame)
board.ready.then(async () => {
  $('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show')
  if (await openLink()) return
  board.peek(MAPS[S.map])
  if (!store.get('seen', false)) { store.set('seen', true); actions.help() }
})
