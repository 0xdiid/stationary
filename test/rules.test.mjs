import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Game, bonus, HAND } from '../src/game.js'
import { botStep, playOut } from '../src/bot.js'
import { MAPS } from '../src/maps.js'
import { TUTORIAL, STEPS, stepOf } from '../src/tutorial.js'
import { world, zoneOf } from './world.mjs'
import { DAYS } from '../src/days.js'
import { ROTA, dayNumber, dailyGame, streak } from '../src/daily.js'

for (const id of Object.keys(MAPS).filter((m) => fs.existsSync(new URL(`../data/${m}.json`, import.meta.url)))) {
  const w = world(id), { net, cfg } = w

  test(`${id}: every journey is rideable, in order and on time`, () => {
    const res = net.earliest({ s: w.start, t: cfg.seekAt })
    for (let s = 0; s < net.n; s += 7) {
      if (s === w.start || res.arr[s] > 1e8) continue
      let at = w.start, t = cfg.seekAt
      for (const l of net.journey(res, s)) {
        if (l.walk !== undefined) { assert.equal(l.walk, at); at = l.to; t += l.dur; continue }
        const c = net.stops(l.trip)
        assert.equal(c[l.i].s, at, 'boards where it stands')
        assert.ok(c[l.i].dep >= t, 'train has not left')
        assert.ok(l.j > l.i)
        at = c[l.j].s; t = c[l.j].arr
      }
      assert.equal(at, s)
      assert.equal(t, res.arr[s])
    }
  })

  test(`${id}: the hider is never ruled out by a true answer`, () => {
    for (let i = 0; i < 12; i++) {
      const g = new Game(w, { seed: 'inv' + i, level: ['easy', 'normal', 'hard'][i % 3] })
      let last = g.t
      for (let k = 0; k < 2000 && g.phase === 'seek'; k++) {
        botStep(g)
        assert.ok(g.cand[g.hider] === 1, `hider lost after ${JSON.stringify(g.log.at(-1))}`)
        assert.ok(g.t >= last, 'clock runs forward'); last = g.t
        assert.ok(g.hand.length <= HAND)
        const p = g.pos()
        assert.ok(Number.isFinite(p.lat) && Number.isFinite(p.lon))
      }
      assert.notEqual(g.phase, 'seek')
    }
  })

  test(`${id}: same seed, same game`, () => {
    const play = () => { const g = playOut(new Game(w, { seed: 'twin' }), {}, zoneOf); return [g.hider, g.score, g.log.length] }
    assert.deepEqual(play(), play())
  })

  test(`${id}: every hiding place has an endgame that can be finished`, () => {
    for (let i = 0; i < w.hideable.length; i += Math.ceil(w.hideable.length / 40)) {
      const g = new Game(w, { seed: 'z' + i, hider: w.hideable[i] }), z = zoneOf(g)
      assert.ok(z.pool.length > 0)
      assert.ok(z.routes().D[z.spot] < 1e9, 'spot can be walked to')
    }
  })
}

test('double copies the best time bonus', () => {
  assert.equal(bonus(['time0', 'time3', 'double', 'veto'], { cards: [2, 4, 6, 8, 12] }), 18)
})

test('a human hider answers, draws and keeps', () => {
  const w = world('ie'), g = new Game(w, { seed: 'h', human: true, hider: w.hideable[5] })
  const q = g.menu().find((x) => x.cat === 'radar' && !x.off)
  g.ask(q)
  assert.equal(g.pending.stage, 'answer')
  g.respond('answer')
  assert.equal(g.pending.stage, 'draw')
  assert.equal(g.advance(g.t + 600).length, 0, 'time waits for the hider')
  g.keep([0])
  assert.equal(g.pending, null)
  assert.equal(g.hand.length, 1)
})

test('a saved game carries on exactly where it was', () => {
  const w = world('ie'), g = new Game(w, { seed: 'save' })
  for (let i = 0; i < 9; i++) botStep(g)
  const h = Game.restore(w, JSON.parse(JSON.stringify(g.save())))
  playOut(g); playOut(h)
  assert.deepEqual([h.t, h.score, h.hider, h.log.length], [g.t, g.score, g.hider, g.log.length])
})

test('the tutorial script plays out as written', () => {
  const w = world('nyc'), g = new Game(w, { ...TUTORIAL, hider: w.net.names.indexOf(TUTORIAL.station) }), S = { g, started: true, sel: -1, q: null }
  const at = (n) => assert.match(STEPS[stepOf(S)].text, n)
  const radar = (mi) => g.menu().find((q) => q.id === `radar:${mi * 1609.344}`)
  const ask = () => { const e = g.ask(S.q); S.q = null; return e }
  at(/Pull the radar/); S.q = radar(3)
  at(/2 mi/); S.q = radar(2)
  at(/Ask!/); assert.equal(ask().answer, 'Yes')
  at(/ringed station/)
  const legs = g.net.journey(g.reachNow(), g.hider)
  assert.equal(legs.length, 1, 'one direct train')
  g.go(legs)
  at(/Skip the ride/)
  while (g.nextEvent() !== null) g.advance(g.nextEvent())
  at(/closer in/); S.q = radar(2)
  at(/0.5 mi/); S.q = radar(0.5)
  at(/only this station/)
  const e = ask()
  assert.deepEqual([e?.answer, e?.after], ['Yes', 1], 'the hider is free again and one station is left')
  at(/Search/); assert.ok(g.search())
  S.z = zoneOf(g)
  at(/Pull a clue/); S.clue = 'street'
  at(/first letter/); S.z.clue('street')
  assert.ok(S.z.count() < 15)
  at(/walk there/)
})

test('the daily game changes at local midnight and never runs out', () => {
  assert.equal(dayNumber(new Date(2026, 11, 28, 23, 59)), 1)
  assert.equal(dayNumber(new Date(2026, 11, 29, 0, 0)), 2)
  assert.equal(dayNumber(new Date(2027, 11, 28, 12)), 366, 'clock changes do not skip a day')
  assert.equal(dayNumber(new Date(2020, 0, 1)), 1)
  assert.equal(DAYS.length % ROTA.length, 0)
  assert.equal(dailyGame(DAYS.length + 5).seed, dailyGame(5).seed)
  assert.equal(dailyGame(DAYS.length + 5).daily, DAYS.length + 5)
})

test('the daily schedule matches the rules and data. If not: npm run daily', () => {
  const w = Object.fromEntries(ROTA.map((m) => [m, world(m)]))
  for (let n = 1; n <= DAYS.length; n += 7) {
    const d = dailyGame(n), g = playOut(new Game(w[d.map], d), {}, zoneOf)
    assert.deepEqual([g.found, g.score], [true, d.par], `day ${n}`)
  }
})

test('streaks count found days up to today or yesterday', () => {
  const y = { found: true }, n = { found: false }
  assert.equal(streak({ 3: y, 4: y, 5: y }, 5), 3)
  assert.equal(streak({ 3: y, 4: y }, 5), 2)
  assert.equal(streak({ 3: y }, 5), 0)
  assert.equal(streak({ 4: y, 5: n }, 5), 0)
})

test('a saved street search keeps its clock and clues', () => {
  const g = new Game(world('nyc'), { seed: 'zs' }), a = zoneOf(g)
  a.clue('street'); a.step(a.adj[a.me][0][0])
  const b = zoneOf(g).restore(JSON.parse(JSON.stringify(a.save())))
  assert.deepEqual([b.minutes, b.me, b.count(), b.log], [a.minutes, a.me, a.count(), a.log])
})
