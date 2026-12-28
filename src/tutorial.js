// A real game with a fixed hider. Each step names the only control that works until it is done.
export const TUTORIAL = { map: 'nyc', level: 'easy', seed: 'tutorial', station: 'Utica Av', tutorial: true }

const MI = 1609.344, ticket = (r) => `[data-id="radar:${r * MI}"]`
const asked = (n) => (S) => S.g.stats.questions >= n
const there = (S) => S.g.at === S.g.hider

/** { done, text, aim: selectors in order of preference, map: 'hider' or 'any' when the target is on the map } */
export const STEPS = [
  { done: (S) => S.started || S.g.stats.questions, text: 'Someone is hiding at a lit station. Find them.', aim: ['[data-act=begin]'] },
  { done: (S) => S.q || S.g.stats.questions, text: 'Ask how close they are.', aim: [ticket(2)] },
  { done: asked(1), text: 'Colours show each possible answer. In return, the hider draws cards that can slow you down.', aim: ['[data-act=ask]'] },
  { done: (S) => S.sel === S.g.hider || S.g.stats.trains || S.g.plan.length || there(S), text: 'Yes! Everywhere else goes dark. Tap the ringed station.', aim: [], map: 'hider' },
  { done: (S) => S.g.stats.trains || S.g.plan.length || there(S), text: 'The hider needs a few minutes between questions, so travel while you wait.', aim: ['[data-act=go]'] },
  { done: there, text: 'Real trains, real times. Skip the ride.', aim: ['[data-act=skip]'] },
  { done: (S) => S.q || S.g.stats.questions > 1, text: 'Now ask from here, closer in.', aim: [ticket(0.5), '[data-act=tab][data-id=ask]'] },
  { done: asked(2), text: 'Yes would leave just one station: this one.', aim: ['[data-act=ask]'] },
  { done: (S) => S.z, text: 'Got them. Search here.', aim: ['[data-act=search]', '[data-act=tab][data-id=travel]'] },
  { done: (S) => S.z.log.length, text: 'They are on one of these corners. Get a clue.', aim: ['[data-act=clue][data-id=street]'] },
  { done: (S) => S.z.found, text: 'Tap a lit dot to walk there.', aim: [], map: 'any' },
]
export const stepOf = (S) => STEPS.findIndex((s) => !s.done(S))
