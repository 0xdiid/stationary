// Plays full games bot against hider and prints how the rules hold up.
// usage: node test/balance.mjs [games per setting] [map ...]     one process per map
import { fork } from 'node:child_process'
import os from 'node:os'
import { existsSync } from 'node:fs'
import { Game } from '../src/game.js'
import { playOut } from '../src/bot.js'
import { MAPS } from '../src/maps.js'
import { world, zoneOf } from './world.mjs'

const N = +process.argv[2] || 40, only = process.argv.slice(3), PARTS = 4
if (process.env.PART === undefined) {
  // One process per slice of settings, never more at once than there are cores to spare.
  const jobs = (only.length ? only : Object.keys(MAPS).filter((m) => existsSync(new URL(`../data/${m}.json`, import.meta.url)))).flatMap((m) => Array.from({ length: PARTS }, (_, i) => [m, i]))
  const text = {}
  const next = () => {
    const j = jobs.shift()
    if (!j) return
    const [m, i] = j, c = fork(new URL(import.meta.url), [N, m], { env: { ...process.env, PART: i } })
    c.on('message', (o) => { (text[m] ||= [])[i] = o; if (text[m].filter(Boolean).length === PARTS) console.log(text[m].flat().join('\n')) })
    c.on('exit', next)
  }
  for (let i = 0; i < Math.max(2, os.availableParallelism() - 4); i++) next()
} else {
  const id = only[0], w = world(id), cfg = w.cfg, q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)]
  const part = +process.env.PART, out = part ? [] : [`\n== ${id}: ${w.hideable.length} hiding places of ${w.net.n}, window ${(cfg.deadline - cfg.seekAt) / 60} min`]
  const run = (label, opts, level = 'normal') => {
    const S = [], Q = [], B = [], T = [], Z = []; let won = 0, ms = Date.now(); const use = {}
    for (let i = 0; i < N; i++) {
      const g = playOut(new Game(w, { seed: 'bal' + i, level }), opts, zoneOf)
      if (g.found) { won++; Z.push((g.t - g.zoneAt) / 60) }
      S.push(g.found ? g.score : (cfg.deadline - cfg.seekAt) / 60 + g.bonus); Q.push(g.stats.questions); B.push(g.bonus); T.push(g.stats.trains)
      for (const l of g.log) if (l.kind === 'answer') { const u = (use[l.q.cat] ||= [0, 0]); u[0]++; if (l.after) u[1] += Math.log2(l.before / l.after) }
    }
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length
    out.push(`${label.padEnd(22)} found ${String(Math.round((won / N) * 100)).padStart(3)}%  score med ${Math.round(q(S, 0.5))} (p10 ${Math.round(q(S, 0.1))}, p90 ${Math.round(q(S, 0.9))}, mean ${Math.round(avg(S))})  Q ${avg(Q).toFixed(1)}  bonus ${avg(B).toFixed(0)}  trains ${avg(T).toFixed(1)}  zone ${avg(Z).toFixed(0)}m  ${((Date.now() - ms) / N).toFixed(0)}ms`)
    return use
  }
  const sets = [
    ['no questions', { noAsk: true }], ['stingy (x0.4)', { nerve: cfg.perBit * 0.4 }], ['balanced (x1)', {}], ['asks everything (x20)', { nerve: cfg.perBit * 20 }],
    ...[4, 25].map((h) => [`searches at ${h} left`, { hunt: h }]),
    ['camps to 30 left', { camp: 30 }], ['camps to 5 left', { camp: 5 }], ['relaxed hider', {}, 'easy'], ['ruthless hider', {}, 'hard'],
    ...['radar', 'thermo', 'whatif', 'match', 'measure', 'reach', 'tentacle'].map((c) => [`without ${c}`, { only: (x) => x.cat !== c }]),
  ]
  const per = Math.ceil(sets.length / PARTS)
  for (const [label, opts, level] of sets.slice(part * per, (part + 1) * per)) {
    const use = run(label, opts, level)
    if (label.startsWith('balanced')) out.push('     ' + Object.entries(use).map(([k, [n, b]]) => `${k} ${(n / N).toFixed(1)}/game ${(b / n).toFixed(1)}bits`).join(', '))
  }
  process.send(out)
}
