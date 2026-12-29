// Random clicker. In the browser console: (await import('/test/monkey.js')).default().then(console.log)
export default async () => {
  const w = (ms) => new Promise((r) => setTimeout(r, ms)), errs = [], seen = {}, done = []
  addEventListener('error', (e) => errs.push(e.message + ' @' + e.filename.split('/').pop() + ':' + e.lineno)); addEventListener('unhandledrejection', (e) => errs.push('rej ' + (e.reason?.stack || e.reason).toString().slice(0, 200)))
  const st = window.stationary, S = st.S, c = (q) => document.querySelector(q)?.click()
  navigator.clipboard.writeText = async () => {}
  const t0 = performance.now(); let k = 0
  c('[data-act=home]'); await w(300); c('[data-act=free]'); await w(300)
  const maps = [...document.querySelectorAll('[data-act=map]')].map((e) => e.dataset.id)
  while (performance.now() - t0 < 85000) {
    if (S.screen === 'home' || S.screen === 'over') {
      if (S.screen === 'over') { done.push(`${S.g.w.d.id} ${S.g.human ? 'hide' : 'seek'} ${S.g.found} ${S.g.score}`); await w(300) }
      c('[data-act=home]'); await w(50); c('[data-act=free]'); await w(50); c(`[data-act=map][data-id=${maps[k % maps.length]}]`); c(`[data-act=level][data-id=${['normal', 'hard'][(k >> 2) % 2]}]`); await w(30)
      if (k % 2) { c('[data-act=hide]'); for (let i = 0; i < 60 && S.screen !== 'hide'; i++) await w(50); const h = S.w.hideable; st.board.onStation(h[(Math.random() * h.length) | 0]); await w(30); c('[data-act=spot]'); await w(400); c('[data-act=hidebot]') } else c('[data-act=seek]')
      k++; for (let i = 0; i < 60 && !S.g; i++) await w(50); if (!S.g) errs.push('no game started ' + S.screen); S.speed = 8; await w(50); continue
    }
    if (S.screen === 'zone' && !S.g.human) { const z = S.z, l = z.ids().filter((i) => z.cand[i]), i = l[(Math.random() * l.length) | 0]; if (Math.random() < 0.3) { const k = [...document.querySelectorAll('.lever:not([aria-disabled=true])')]; k[(Math.random() * k.length) | 0]?.click(); c('.balance button'); c('[data-act=askclue]:not(:disabled)') } const q = st.board.zoneLL(S.g.hider)(z.x[i], z.y[i]); st.board.onPoint?.({ lng: q[0], lat: q[1] }); await w(250); continue }
    if (S.screen === 'play' && Math.random() < 0.35 && S.g.phase === 'seek') { const l = S.g.list(); if (l.length) st.board.onStation(Math.random() < 0.4 ? S.g.hider : l[(Math.random() * l.length) | 0]) }
    if (S.screen === 'play' && S.g.phase === 'seek' && !S.g.curse.puzzle && Math.random() < 0.3) { const any = (q) => { const l = [...document.querySelectorAll(q)]; l[(Math.random() * l.length) | 0]?.click() }; any('.lever:not([aria-disabled=true]):not(.on)'); if (S.q) { if (['radar', 'whatif'].includes(S.q.cat)) { const h = S.g.w.hideable, s = h[(Math.random() * h.length) | 0]; st.board.onTap({ lng: S.g.net.lon[s], lat: S.g.net.lat[s] }) } any('.track button'); any('.balance button'); c('[data-act=ask]:not(:disabled)'); seen.ask = (seen.ask || 0) + 1 } for (const e of S.g.log) if (e.card) seen['curse ' + e.card] = 1; await w(20); continue }
    if (S.pick === 'move') st.board.onStation(S.g.moveOptions()[0])
    const b = [...document.querySelectorAll('#plate button, #tray button, #frame button, #drawer button, #pins button, #hud button')].filter((x) => x.checkVisibility() && !['home', 'share', 'mark', 'help'].includes(x.dataset.act) && !x.disabled && x.getAttribute('aria-disabled') !== 'true')
    const hot = b.filter((x) => ['ask', 'go', 'search', 'skip', 'giveup', 'wait', 'respond', 'keep', 'play'].includes(x.dataset.act))
    const x = Math.random() < 0.6 && hot.length ? hot[(Math.random() * hot.length) | 0] : b[(Math.random() * b.length) | 0]
    if (x) { seen[x.dataset.act] = (seen[x.dataset.act] || 0) + 1; x.click() }
    if (document.querySelector('#dialog').open) document.querySelector('#dialog').close()
    S.speed = 8
    const g = S.g; if (g) { if (!g.cand[g.hider] && g.phase === 'seek') { errs.push('hider ruled out: ' + JSON.stringify(g.log.at(-1)).slice(0, 200)); g.cand[g.hider] = 1 } if (!Number.isFinite(g.t)) errs.push('NaN clock') }
    await w(25)
  }
  return { errs: [...new Set(errs)].slice(0, 12), done, seen, k, screen: S.screen }
}
