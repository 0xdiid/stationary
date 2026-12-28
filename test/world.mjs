import fs from 'node:fs'
import { Net } from '../src/net.js'
import { prepare } from '../src/game.js'
import { MAPS } from '../src/maps.js'
import { Zone } from '../src/zone.js'

const read = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}`, import.meta.url)))
export const world = (id) => prepare(new Net(read(`${id}.json`), MAPS[id].change))
const shards = {}
export const zoneOf = (g) => new Zone((shards[g.w.d.id + g.hider % 32] ||= read(`${g.w.d.id}/${g.hider % 32}.json`))[g.hider], { seed: g.seed, spot: g.spot })
