// A real game with a fixed hider. Each step names the only control that works until it is done.
export const TUTORIAL = { map: 'nyc', level: 'easy', seed: 'tutorial', station: 'Utica Av', tutorial: true }

const MI = 1609.344, radar = (r) => `radar:${r * MI}`
const asked = (n) => (S) => S.g.stats.questions >= n
const there = (S) => S.g.at === S.g.hider
const pulled = (n) => (S) => S.q?.cat === 'radar' || asked(n)(S)
const ringAt = (r, n) => (S) => S.q?.id === radar(r) || asked(n)(S)
const LEVER = ['[data-act=lever][data-id=radar]'], ASK = ['[data-act=ask]'], notch = (r) => [`[data-act=q][data-id="${radar(r)}"]`]

/** { done, text, aim: selectors in order of preference, map: 'hider' or 'any' when the target is on the map } */
export const STEPS = [
  { done: (S) => S.started || S.g.stats.questions, text: 'Someone is hiding in the light. Find them.', aim: ['[data-act=begin]'] },
  { done: pulled(1), text: 'Pull the radar lever.', aim: LEVER },
  { done: ringAt(2, 1), text: 'Drag the ring to 2 mi.', aim: notch(2) },
  { done: asked(1), text: 'Yellow stays if yes, blue if no. The hider gets the red card. Ask!', aim: ASK },
  { done: (S) => S.sel === S.g.hider || S.g.stats.trains || S.g.plan.length || there(S), text: 'Yes! Now ride closer. Tap the ringed station.', aim: [], map: 'hider' },
  { done: (S) => S.g.stats.trains || S.g.plan.length || there(S), text: 'The hider needs a few minutes before the next question. Travel meanwhile.', aim: ['[data-act=go]'] },
  { done: there, text: 'Real trains, real times. Skip the ride.', aim: ['[data-act=skip]'] },
  { done: pulled(2), text: 'Radar again, closer in.', aim: LEVER },
  { done: ringAt(0.5, 2), text: 'Shrink the ring to 0.5 mi.', aim: notch(0.5) },
  { done: asked(2), text: 'Yes would leave only this station.', aim: ASK },
  { done: (S) => S.z, text: 'Got them. Search here.', aim: ['[data-act=search]'] },
  { done: (S) => S.clue === 'street' || S.z.log.length, text: 'They are on one of these corners. Pull a clue.', aim: ['[data-act=clue][data-id=street]'] },
  { done: (S) => S.z.log.length, text: 'Each colour is a different first letter. Ask.', aim: ['[data-act=askclue]'] },
  { done: (S) => S.z.found, text: 'Tap a lit dot to walk there.', aim: [], map: 'any' },
]
export const stepOf = (S) => STEPS.findIndex((s) => !s.done(S))
