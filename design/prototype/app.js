/* SYNODOS clickable prototype (WP2). Hash-routed, no build step, no network access.
   All content is SYNTHETIC (see data.js). This is a design artefact, not production code. */
(function () {
  'use strict';
  const D = window.SYN;
  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
    );

  /* ---------------- Icons (24px stroke set) ---------------- */
  const P = {
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
    signal: 'M3 12h3l3-8 4 16 3-8h5',
    market: 'M4 19V9m5 10V5m5 14v-7m5 7V8',
    paper: 'M4 5h16v14H4zM4 9h16M9 9v10',
    perf: 'M4 19h16M6 15l4-4 3 3 5-6',
    bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
    gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8-3 2-1-1-3-2 .3-1.3-1.6.6-2-2.8-1.4L14 4.6h-4L8.5 3.3 5.7 4.7l.6 2L5 8.3 3 8l-1 3 2 1-2 1 1 3 2-.3 1.3 1.6-.6 2 2.8 1.4L10 19.4h4l1.5 1.3 2.8-1.4-.6-2 1.3-1.6 2 .3 1-3z',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    search: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm10 3-5.2-5.2',
    check: 'M5 12.5 10 17 19 7',
    x: 'M6 6l12 12M18 6 6 18',
    alert: 'M12 3 2 20h20L12 3zm0 6v5m0 3h.01',
    info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-11v6m0-9h.01',
    clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-15v5l3 2',
    eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    target:
      'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-5a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm0-4a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
    play: 'M7 5v14l11-7z',
    stop: 'M6 6h12v12H6z',
    ban: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM5 5l14 14',
    lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7L12 6.3M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    q: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm-2.5-13a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 1-1 1.7v.5M12 17h.01',
    approx: 'M4 9c2-2 4-2 8 0s6 2 8 0M4 15c2-2 4-2 8 0s6 2 8 0',
    back: 'M15 18l-6-6 6-6',
    chev: 'M9 6l6 6-6 6',
    star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
    moon: 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z',
    shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
    file: 'M6 3h9l4 4v14H6zM14 3v5h5',
    flask: 'M9 3h6M10 3v6L4 19a1 1 0 0 0 .9 1.5h14.2A1 1 0 0 0 20 19l-6-10V3',
    pause: 'M8 5v14M16 5v14',
    refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
    wifi: 'M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01',
    download: 'M12 3v12m0 0-5-5m5 5 5-5M4 21h16',
  };
  const ic = (n, size = 18, extra = '') =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}><path d="${P[n]}"/></svg>`;

  /* ---------------- Semantic badges (icon + label, never colour alone) ---------------- */
  const STATE = {
    WATCH: ['b-neutral', 'eye', 'Watch'],
    ENTRY_TRIGGERED: ['b-accent', 'play', 'Entry triggered'],
    ACTIVE_PAPER: ['b-paper', 'paper', 'Active · paper'],
    EXIT_TRIGGERED: ['b-warning', 'target', 'Exit triggered'],
    CLOSED_PAPER: ['b-outline', 'check', 'Closed · paper'],
    INVALIDATED: ['b-serious', 'ban', 'Invalidated'],
    EXPIRED: ['b-neutral', 'clock', 'Expired'],
    CANCELLED: ['b-neutral', 'x', 'Cancelled'],
    NO_TRADE: ['b-critical', 'ban', 'No trade'],
  };
  const GRADE = {
    EXACT: ['b-good', 'check', 'Exact match'],
    EQUIVALENT: ['b-good', 'approx', 'Equivalent (reviewed)'],
    RELATED: ['b-outline', 'link', 'Related · informational'],
    UNVERIFIED: ['b-warning', 'q', 'Unverified'],
  };
  const badge = ([cls, icon, label]) =>
    `<span class="badge ${cls}">${ic(icon, 12)}${esc(label)}</span>`;
  const stateBadge = (s) => badge(STATE[s]);
  const gradeBadge = (g) => badge(GRADE[g]);
  const strat = (s) =>
    s === 'SCALP'
      ? `<span class="badge b-outline">Price scalp</span>`
      : `<span class="badge b-outline">Probability / value</span>`;
  const paperBadge = `<span class="badge b-paper">${ic('paper', 12)}PAPER</span>`;
  const synthBadge = `<span class="badge b-synthetic">${ic('flask', 12)}SYNTHETIC DATA</span>`;

  /* ---------------- Shell ---------------- */
  const NAV = [
    ['home', 'Home', '#/home'],
    ['signal', 'Signals', '#/signals', '3'],
    ['market', 'Markets', '#/markets'],
    ['paper', 'Paper portfolio', '#/paper'],
    ['perf', 'Performance', '#/performance'],
  ];
  const NAV2 = [
    ['bell', 'Alerts', '#/alerts', '2'],
    ['gear', 'Settings', '#/settings'],
  ];
  function shell(section, title, body, opts = {}) {
    const navItem = ([icon, label, href, count]) =>
      `<a class="nav-item" href="${href}" ${section === href.slice(2).split('/')[0] ? 'aria-current="page"' : ''}>${ic(icon)}<span>${label}</span>${count ? `<span class="count">${count}</span>` : ''}</a>`;
    const tab = (icon, label, href, key) =>
      `<a href="${href}" ${key.includes(section) ? 'aria-current="page"' : ''}>${ic(icon)}<span>${label}</span></a>`;
    return `
<a class="skip" href="#main">Skip to content</a>
<div class="shell">
  <nav class="rail" aria-label="Primary">
    <div class="brand"><div class="brand-mark">S</div>SYNODOS</div>
    ${NAV.map(navItem).join('')}
    <div class="nav-sep"></div>
    ${NAV2.map(navItem).join('')}
    <div class="rail-foot">
      <div class="mode-card"><div class="row between"><strong>Mode</strong>${paperBadge}</div>
        <div class="subtle" style="margin-top:4px">Simulated orders only. No venue account is connected and no real order can be placed.</div></div>
      <a class="nav-item" href="#/states">${ic('file')}<span>Design states</span></a>
    </div>
  </nav>
  <div class="main">
    <div class="trust-bar" role="note">${ic('flask', 14)}<strong>SYNTHETIC DATA · PAPER ONLY</strong><span>Markets, venues and prices in this prototype are fictional. No real-money execution exists.</span><span style="margin-left:auto">Data as of ${D.asOf}</span></div>
    <header class="topbar">
      <label class="search">${ic('search', 16)}<span class="sr-only">Search</span><input placeholder="Search signals, markets, reports…" /><span class="kbd">/</span></label>
      <div class="spacer"></div>
      <button class="icon-btn" data-act="theme" aria-label="Toggle dark mode">${ic('moon')}</button>
      <a class="icon-btn" href="#/alerts" aria-label="Alerts, 2 unread">${ic('bell')}<span class="dot"></span></a>
      <a class="avatar" href="#/settings" aria-label="Account settings">${D.user.initials}</a>
    </header>
    <div class="m-top">${opts.back ? `<a class="icon-btn" href="${opts.back}" aria-label="Back">${ic('back')}</a>` : `<div class="brand-mark">S</div>`}
      <div class="title">${esc(title)}</div>${paperBadge}<a class="icon-btn" href="#/alerts" aria-label="Alerts">${ic('bell')}<span class="dot"></span></a></div>
    <main id="main" class="content" tabindex="-1">${body}
      <p class="proto-note">Prototype · SYNTHETIC data · Design package WP2 · Screen: ${esc(title)}</p>
    </main>
  </div>
</div>
<nav class="tabbar" aria-label="Primary">
  ${tab('home', 'Home', '#/home', ['home'])}${tab('signal', 'Signals', '#/signals', ['signals', 'signal'])}${tab('market', 'Markets', '#/markets', ['markets', 'market'])}${tab('paper', 'Paper', '#/paper', ['paper', 'report', 'history'])}${tab('more', 'More', '#/more', ['more', 'performance', 'alerts', 'settings', 'states'])}
</nav>${opts.overlay || ''}`;
  }
  const head = (kicker, title, actions = '', sub = '') =>
    `<div class="page-head"><div><div class="kicker">${kicker}</div><h1>${title}</h1>${sub ? `<p class="muted" style="margin:4px 0 0">${sub}</p>` : ''}</div><div class="actions">${actions}</div></div>`;

  /* ---------------- Charts (SVG, one axis, recessive grid, hover tooltips) ---------------- */
  function priceChart(
    w = window.innerWidth < 760 ? 380 : 760,
    h = window.innerWidth < 760 ? 240 : 220,
  ) {
    const pts = [
      0.31, 0.305, 0.312, 0.318, 0.322, 0.315, 0.309, 0.316, 0.324, 0.33, 0.327, 0.335, 0.332,
      0.338, 0.341, 0.336, 0.339, 0.34,
    ];
    const pad = { l: 44, r: 96, t: 14, b: 26 };
    const lo = 0.27,
      hi = 0.46;
    const x = (i) => pad.l + (i / (pts.length - 1)) * (w - pad.l - pad.r);
    const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (h - pad.t - pad.b);
    const path = pts
      .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
      .join('');
    const lvl = (v, label, dash) =>
      `<line x1="${pad.l}" x2="${w - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--text-3)" stroke-width="1" ${dash ? 'stroke-dasharray="4 4"' : ''}/><text x="${w - pad.r + 6}" y="${y(v) + 4}">${label}</text>`;
    const ticks = [0.3, 0.35, 0.4, 0.45]
      .map(
        (v) =>
          `<line class="grid-line" x1="${pad.l}" x2="${w - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(2)}</text>`,
      )
      .join('');
    return `<div style="position:relative"><svg class="viz" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="YES ask on Synthetic Venue Alpha over 7 days, currently 0.340, with entry ceiling 0.350, target 0.440 and stop 0.290" data-chart="price" data-pts="${pts.join(',')}" data-lo="${lo}" data-hi="${hi}" data-pad="${pad.l},${pad.r},${pad.t},${pad.b}">
      ${ticks}
      <rect x="${pad.l}" width="${w - pad.l - pad.r}" y="${y(0.35)}" height="${y(0.27) - y(0.35)}" fill="var(--series-1)" opacity="0.06"/>
      ${lvl(0.44, 'Target 0.440', true)}${lvl(0.35, 'Entry ≤ 0.350', false)}${lvl(0.29, 'Stop 0.290', true)}
      <path d="${path}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round"/>
      <circle cx="${x(pts.length - 1)}" cy="${y(pts[pts.length - 1])}" r="4" fill="var(--series-1)" stroke="var(--viz-surface)" stroke-width="2"/>
      <text x="${pad.l}" y="${h - 6}">15 Nov</text><text x="${w - pad.r}" y="${h - 6}" text-anchor="end">22 Nov 14:05</text>
      <line class="hover-x" x1="0" x2="0" y1="${pad.t}" y2="${h - pad.b}" stroke="var(--text-3)" stroke-width="1" visibility="hidden"/>
    </svg></div>`;
  }
  function reliability(b, w = 420, h = 300) {
    const pad = { l: 40, r: 12, t: 12, b: 34 };
    const X = (v) => pad.l + v * (w - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - v) * (h - pad.t - pad.b);
    const grid = [0, 0.25, 0.5, 0.75, 1]
      .map(
        (v) =>
          `<line class="grid-line" x1="${pad.l}" x2="${w - pad.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${pad.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v}</text><text x="${X(v)}" y="${h - 18}" text-anchor="middle">${v}</text>`,
      )
      .join('');
    const pts = b
      .map(
        (k) =>
          `<circle cx="${X(k.f)}" cy="${Y(k.o)}" r="${k.n < 10 ? 4 : 5}" fill="${k.n < 10 ? 'var(--viz-surface)' : 'var(--series-1)'}" stroke="var(--series-1)" stroke-width="2"><title>Forecast ${k.lo.toFixed(1)}–${k.hi.toFixed(1)}: mean ${k.f}, observed ${k.o}, n = ${k.n}${k.n < 10 ? ' (small sample)' : ''}</title></circle>`,
      )
      .join('');
    const line = b.map((k, i) => `${i ? 'L' : 'M'}${X(k.f)},${Y(k.o)}`).join('');
    return `<svg class="viz" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Reliability diagram: observed frequency against forecast probability for 333 scored forecasts">
      ${grid}<line x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(1)}" stroke="var(--viz-ref)" stroke-width="1.5" stroke-dasharray="5 4"/>
      <path d="${line}" fill="none" stroke="var(--series-1)" stroke-width="2"/>${pts}
      <text x="${(pad.l + w - pad.r) / 2}" y="${h - 2}" text-anchor="middle">Forecast probability (bucket mean)</text>
      <text transform="translate(11 ${(pad.t + h - pad.b) / 2}) rotate(-90)" text-anchor="middle">Observed frequency</text></svg>`;
  }
  function countBars(b, w = 420, h = 90) {
    const pad = { l: 40, r: 12, t: 8, b: 20 };
    const max = Math.max(...b.map((k) => k.n));
    const bw = (w - pad.l - pad.r) / b.length;
    return `<svg class="viz" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Forecasts per probability bucket">${b
      .map((k, i) => {
        const bh = ((h - pad.t - pad.b) * k.n) / max;
        return `<rect x="${pad.l + i * bw + 1}" y="${h - pad.b - bh}" width="${bw - 2}" height="${bh}" rx="2" fill="var(--viz-ref)" opacity="${k.n < 10 ? 0.45 : 0.8}"><title>${k.lo.toFixed(1)}–${k.hi.toFixed(1)}: n = ${k.n}</title></rect>${k.n < 10 ? `<text x="${pad.l + i * bw + bw / 2}" y="${h - pad.b - bh - 3}" text-anchor="middle">n=${k.n}</text>` : ''}`;
      })
      .join(
        '',
      )}<line class="axis" x1="${pad.l}" x2="${w - pad.r}" y1="${h - pad.b}" y2="${h - pad.b}"/><text x="${pad.l}" y="${h - 4}">0</text><text x="${w - pad.r}" y="${h - 4}" text-anchor="end">1</text><text x="${pad.l - 6}" y="${pad.t + 8}" text-anchor="end">${max}</text></svg>`;
  }
  function underlying(w = window.innerWidth < 760 ? 380 : 760) {
    const spot = [
      81.2, 81.9, 81.4, 82.6, 83.1, 82.4, 83.8, 84.5, 84.1, 85.2, 84.9, 85.6, 86.2, 85.8, 86.9,
      87.4, 86.8, 87.1, 88.0, 87.6, 88.4, 88.9, 88.2, 89.1,
    ];
    const vol = [
      12, 14, 11, 19, 22, 15, 24, 28, 17, 26, 18, 21, 27, 16, 25, 30, 19, 18, 26, 17, 23, 29, 15,
      22,
    ];
    const h1 = 170,
      h2 = 80,
      pad = { l: 44, r: 14, t: 10, b: 20 };
    const x = (i) => pad.l + (i / (spot.length - 1)) * (w - pad.l - pad.r);
    const lo = 80,
      hi = 101;
    const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (h1 - pad.t - pad.b);
    const path = spot.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join('');
    const grid = [80, 85, 90, 95, 100]
      .map(
        (v) =>
          `<line class="grid-line" x1="${pad.l}" x2="${w - pad.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}k</text>`,
      )
      .join('');
    const bw = (w - pad.l - pad.r) / vol.length;
    const vmax = 30;
    return `<div class="stack" style="gap:4px">
      <div class="legend"><span><i style="background:var(--series-1)"></i>MCK spot close · MCKUSD · Synthetic Exchange 1 · 1d bars</span><span>Threshold 100,000 (dashed)</span></div>
      <svg class="viz" viewBox="0 0 ${w} ${h1}" width="100%" role="img" aria-label="MockCoin spot price, 24 daily bars, latest 89,100">${grid}
        <line x1="${pad.l}" x2="${w - pad.r}" y1="${y(100)}" y2="${y(100)}" stroke="var(--text-2)" stroke-dasharray="5 4"/><text x="${w - pad.r}" y="${y(100) - 5}" text-anchor="end">Threshold 100,000</text>
        <path d="${path}" fill="none" stroke="var(--series-1)" stroke-width="2"/></svg>
      <div class="legend"><span><i style="background:var(--viz-ref)"></i>Spot quote turnover · USD m · same venue and bars (separate chart — never a second axis)</span></div>
      <svg class="viz" viewBox="0 0 ${w} ${h2}" width="100%" role="img" aria-label="Spot quote turnover per day">${vol
        .map(
          (v, i) =>
            `<rect x="${pad.l + i * bw + 1}" y="${h2 - pad.b - ((h2 - pad.t - pad.b) * v) / vmax}" width="${bw - 2}" height="${((h2 - pad.t - pad.b) * v) / vmax}" rx="2" fill="var(--viz-ref)"><title>Day ${i + 1}: ${v}m USD</title></rect>`,
        )
        .join(
          '',
        )}<line class="axis" x1="${pad.l}" x2="${w - pad.r}" y1="${h2 - pad.b}" y2="${h2 - pad.b}"/><text x="${pad.l - 6}" y="${pad.t + 8}" text-anchor="end">30m</text><text x="${pad.l}" y="${h2 - 4}">30 Oct</text><text x="${w - pad.r}" y="${h2 - 4}" text-anchor="end">22 Nov</text></svg></div>`;
  }

  /* ---------------- Reusable blocks ---------------- */
  const sig = (id) => D.signals.find((s) => s.id === id) || D.signals[0];
  function signalCard(s) {
    const actionable = ['ENTRY_TRIGGERED', 'ACTIVE_PAPER', 'EXIT_TRIGGERED'].includes(s.state);
    return `<a class="signal-card" href="#/signal/${s.id}">
      <div class="row between"><div class="row">${stateBadge(s.state)}${strat(s.strategy)}</div><span class="subtle mono">${s.id} · v${s.version}</span></div>
      <div class="q">${esc(s.q)}</div>
      <div class="metric-row">
        <div class="metric"><div class="l">${s.modelP ? 'Model P(YES)' : 'Signal'}</div><div class="v">${s.modelP ? `${s.modelP} <span class="subtle">(${s.band})</span>` : esc(s.scalpType || s.side)}</div></div>
        <div class="metric"><div class="l">YES ask · best venue</div><div class="v">${s.implied ?? '<span class="subtle">unavailable</span>'}</div></div>
        <div class="metric"><div class="l">Net edge after costs</div><div class="v ${String(s.edge).startsWith('+') ? 'pos' : ''}">${esc(s.edge)}</div></div>
        <div class="metric"><div class="l">Venues</div><div class="v">${s.actionable}/${s.venues} <span class="subtle">actionable</span></div></div>
      </div>
      <div class="meta">${ic('clock', 13)}<span>${actionable ? 'Valid until' : 'Status'} ${esc(s.validUntil)}</span><span>·</span><span>${esc(s.category)}</span><span>·</span><span>Updated ${esc(s.updated)}</span>${s.rights === 'NOT_CLEARED' ? `<span class="badge b-warning">${ic('lock', 12)}Rights not cleared</span>` : ''}</div>
    </a>`;
  }
  const check = (ok, t, d, warn) =>
    `<div class="check"><span style="color:${ok ? 'var(--good)' : warn ? 'var(--warning-ink)' : 'var(--critical)'}">${ic(ok ? 'check' : warn ? 'alert' : 'x')}</span><div><div>${t}</div>${d ? `<div class="d">${d}</div>` : ''}</div><span class="badge ${ok ? 'b-good' : warn ? 'b-warning' : 'b-critical'}">${ok ? 'Pass' : warn ? 'Review' : 'Fail'}</span></div>`;
  const tri = (v) => `<div class="tri">
      <div class="tri-item" style="color:${v.listing === 'OPEN' ? 'var(--good)' : 'var(--text-3)'}">${ic(v.listing === 'OPEN' ? 'check' : 'q', 14)}Listing ${v.listing === 'OPEN' ? 'found · open' : 'unknown'}</div>
      <div class="tri-item">${ic('q', 14)}Your eligibility: not verified</div>
      <div class="tri-item">${ic('ban', 14)}Order executability: not tested (no live orders)</div></div>`;

  /* ---------------- Views ---------------- */
  const V = {};

  V.signin =
    () => `<div class="auth"><aside class="auth-side"><div class="brand" style="color:#fff"><div class="brand-mark" style="background:#fff;color:#0f1424">S</div>SYNODOS</div>
      <div><h2>Explainable prediction-market signals. Validated in paper before anything else.</h2>
      <ul><li>Every signal states its entry, exit, invalidation and expiry.</li><li>Every venue listing shows its own match quality and costs.</li><li>Every paper trade has an immutable Trade Decision Report.</li></ul></div>
      <p style="font-size:12px;color:#8e98b4">Observe and Paper modes only. SYNODOS never asks for venue passwords, seed phrases or private keys.</p></aside>
    <main class="auth-main" id="main"><form class="auth-card" onsubmit="location.hash='#/home';return false">
      <div><h1>Sign in to SYNODOS</h1><p class="muted">Your SYNODOS account only — not a prediction-market venue login.</p></div>
      <div class="field"><label for="e">Email</label><input id="e" class="input" type="email" autocomplete="email" value="ada@example.com"/></div>
      <div class="field"><label for="p">Password</label><input id="p" class="input" type="password" autocomplete="current-password" value="••••••••••••"/><a class="hint" href="#/states">Forgot password?</a></div>
      <button class="btn btn-primary btn-lg btn-block" type="submit">Sign in</button>
      <p class="subtle">New here? <a href="#/register">Create an account</a></p>
      <div class="callout neutral">${ic('shield')}<div>Sessions are server-side and expire after 12 h idle. MFA: planned before private beta (not available yet).</div></div>
    </form></main></div>`;

  V.register =
    () => `<div class="auth"><aside class="auth-side"><div class="brand" style="color:#fff"><div class="brand-mark" style="background:#fff;color:#0f1424">S</div>SYNODOS</div><div><h2>Create your SYNODOS account</h2><ul><li>Paper trading uses a virtual balance. No deposits, no real orders.</li><li>Synthetic data is always labelled as synthetic.</li></ul></div><p></p></aside>
    <main class="auth-main" id="main"><form class="auth-card" onsubmit="location.hash='#/verify';return false">
      <div><h1>Create account</h1><p class="muted">Step 1 of 4 · Account</p></div><div class="steps"><span class="on"></span><span></span><span></span><span></span></div>
      <div class="field"><label for="e2">Email</label><input id="e2" class="input" type="email" value="ada@example.com"/></div>
      <div class="field"><label for="p2">Password</label><input id="p2" class="input" type="password" value="••••••••••••••"/><span class="hint">At least 12 characters. Passphrases welcome.</span></div>
      <div class="field"><label for="p3">Confirm password</label><input id="p3" class="input err" type="password" value="•••••••••••"/><span class="error" role="alert">${ic('alert', 12)} Passwords do not match.</span></div>
      <label class="row" style="font-size:13px"><input type="checkbox" checked/> I understand SYNODOS provides research signals and paper simulation only, not financial advice or real-money trading.</label>
      <button class="btn btn-primary btn-lg btn-block">Continue</button></form></main></div>`;

  V.verify =
    () => `<div class="auth"><aside class="auth-side"><div class="brand" style="color:#fff"><div class="brand-mark" style="background:#fff;color:#0f1424">S</div>SYNODOS</div><div><h2>Check your inbox</h2></div><p></p></aside>
    <main class="auth-main" id="main"><div class="auth-card">
      <div><h1>Verify your email</h1><p class="muted">Step 2 of 4 · We sent a single-use link to <strong>ada@example.com</strong>. It expires in 30 minutes.</p></div><div class="steps"><span class="on"></span><span class="on"></span><span></span><span></span></div>
      <div class="callout info">${ic('info')}<div>Until you verify, you can browse in <strong>Observe</strong> mode, but paper trading and alerts stay locked.</div></div>
      <a class="btn btn-primary btn-lg btn-block" href="#/onboarding">I've verified — continue</a>
      <button class="btn btn-block">Resend link (available in 0:42)</button>
      <p class="subtle">Wrong address? <a href="#/register">Change email</a></p></div></main></div>`;

  V.onboarding =
    () => `<div class="auth"><aside class="auth-side"><div class="brand" style="color:#fff"><div class="brand-mark" style="background:#fff;color:#0f1424">S</div>SYNODOS</div><div><h2>Set up how you use SYNODOS</h2><ul><li>You can change every choice later in Settings.</li></ul></div><p></p></aside>
    <main class="auth-main" id="main"><div class="auth-card" style="width:min(480px,100%)">
      <div><h1>Choose your mode</h1><p class="muted">Step 3 of 4 · Mode & region</p></div><div class="steps"><span class="on"></span><span class="on"></span><span class="on"></span><span></span></div>
      <div role="radiogroup" class="stack">
        <div class="choice" role="radio" aria-checked="false" tabindex="0"><span class="radio"></span><div><strong>Observe</strong><div class="subtle">Signals, markets, research and performance. No simulated positions.</div></div></div>
        <div class="choice" role="radio" aria-checked="true" tabindex="0"><span class="radio"></span><div><strong>Paper</strong> ${paperBadge}<div class="subtle">Everything in Observe, plus simulated entries and exits with a virtual balance of 10,000.00 USD. No real orders, ever.</div></div></div>
      </div>
      <div class="field"><label for="reg">Region of residence</label><select id="reg" class="input"><option>Nigeria</option></select><span class="hint">Used for the signal-distribution allowlist. Signal availability may be restricted by region.</span></div>
      <div class="field"><label for="tz">Time zone</label><select id="tz" class="input"><option>Africa/Lagos (WAT, GMT+1)</option></select></div>
      <div class="row between"><a class="btn btn-ghost" href="#/verify">Back</a><a class="btn btn-primary" href="#/home">Continue to preferences</a></div></div></main></div>`;

  V.home = () =>
    shell(
      'home',
      'Home',
      `
    ${head('Workspace', 'Good afternoon, Ada', `<a class="btn" href="#/signals">${ic('signal', 16)}Signal feed</a><a class="btn btn-primary" href="#/signal/SIG-1042">Review triggered signal</a>`, 'Two signals need attention. Your paper portfolio is within all risk limits.')}
    <div class="stats" style="margin-bottom:16px">
      <div class="stat"><div class="label">Paper equity ${paperBadge}</div><div class="value num">10,149.54</div><div class="foot">Start 10,000.00 · <span class="pos">+1.50%</span></div></div>
      <div class="stat"><div class="label">Unrealized (executable bid)</div><div class="value num neg">−34.66</div><div class="foot">2 open positions · marks 8 s old</div></div>
      <div class="stat"><div class="label">Actionable signals</div><div class="value num">2</div><div class="foot">1 entry triggered · 1 active</div></div>
      <div class="stat"><div class="label">Forecast skill (BSS)</div><div class="value num">+0.221</div><div class="foot">vs base rate · n = 333 synthetic</div></div>
    </div>
    <div class="grid g-12">
      <section class="span-8 stack" aria-labelledby="h-att"><div class="row between"><h2 id="h-att" style="margin:0">Needs attention</h2><a href="#/signals">All signals ${ic('chev', 14)}</a></div>
        ${signalCard(sig('SIG-1042'))}${signalCard(sig('SIG-1051'))}
        <div class="callout warning">${ic('alert')}<div><strong>Data degraded on 19 Nov.</strong> Synthetic Venue Beta quotes were delayed &gt; 30 s for 14 minutes; affected signals were downgraded to WATCH automatically. <a href="#/alerts">View incident alert</a></div></div>
      </section>
      <aside class="span-4 stack">
        <div class="card"><div class="card-head"><h2>Open paper positions</h2><a href="#/paper" class="subtle">Portfolio</a></div>
          <div class="card-body stack">${D.positions.map((p) => `<a href="#/report/${p.report}" class="row between" style="color:inherit"><div><div style="font-weight:600">${esc(p.q)}</div><div class="subtle">${p.qty} ${p.side} · ${esc(p.venue)}</div></div><div class="num ${p.upnl.startsWith('+') ? 'pos' : 'neg'}" style="font-weight:600">${p.upnl}</div></a>`).join('<div class="hr" style="margin:0"></div>')}</div></div>
        <div class="card"><div class="card-head"><h2>Risk budget</h2><a href="#/settings" class="subtle">Policy v2</a></div><div class="card-body stack">${D.portfolio.limits.slice(0, 3).map(limitBar).join('')}</div></div>
        <div class="card"><div class="card-head"><h2>Recent alerts</h2><a href="#/alerts" class="subtle">All</a></div><div class="card-body stack">${D.alerts
          .slice(0, 3)
          .map(
            (a) =>
              `<div class="subtle"><strong style="color:var(--text)">${esc(a.sig)}</strong> · ${esc(a.text)} <span>· ${a.at}</span></div>`,
          )
          .join('')}</div></div>
      </aside>
    </div>`,
    );

  const fmt2 = (n) =>
    n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); // display only
  function limitBar(l) {
    const pct = Math.min(100, (l.used / l.limit) * 100);
    const tone = pct >= 90 ? 'var(--critical)' : pct >= 70 ? 'var(--warning-ink)' : 'var(--accent)';
    return `<div><div class="row between" style="font-size:13px"><span>${l.label}</span><span class="num">${fmt2(l.used)} / ${fmt2(l.limit)} ${l.unit}</span></div>
      <div style="height:6px;border-radius:3px;background:var(--surface-3);margin-top:4px" role="meter" aria-valuenow="${pct.toFixed(0)}" aria-valuemin="0" aria-valuemax="100" aria-label="${l.label}"><div style="height:100%;width:${pct}%;background:${tone};border-radius:3px"></div></div></div>`;
  }

  V.signals = () => {
    const chips = (items, on) =>
      items.map((t) => `<button class="chip" aria-pressed="${t === on}">${t}</button>`).join('');
    return shell(
      'signals',
      'Signals',
      `
    ${head('Signal intelligence', 'Signals', `<button class="btn">${ic('star', 16)}Watchlist (4)</button><button class="btn">${ic('download', 16)}Export CSV</button>`, 'Versioned, explainable entry and exit signals. A signal is guidance for the paper workflow, never an order.')}
    <div class="card card-pad" style="margin-bottom:16px"><div class="stack">
      <div class="row">${chips(['All', 'Actionable', 'Watching', 'My watchlist', 'Closed & expired'], 'All')}</div>
      <div class="row" style="gap:12px"><div class="row"><span class="subtle">Strategy</span>${chips(['Any', 'Probability', 'Price scalp'], 'Any')}</div>
        <div class="row"><span class="subtle">Category</span><select class="input" style="width:180px;height:32px"><option>All categories</option></select></div>
        <div class="row"><span class="subtle">Sort</span><select class="input" style="width:200px;height:32px"><option>Priority (state, edge, expiry)</option><option>Net edge after costs</option><option>Expiring soonest</option></select></div></div>
    </div></div>
    <div class="row between" style="margin-bottom:8px"><span class="subtle">7 signals · 2 actionable · updated 14:05 WAT ${synthBadge}</span><span class="subtle">Priority = state, then net edge, then time to expiry</span></div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(min(100%,460px),1fr))">${D.signals.map(signalCard).join('')}</div>`,
    );
  };

  function venueTable(s) {
    const rows = D.venueActions.map((v) => {
      if (v.status === 'UNAVAILABLE')
        return `<div class="venue-row"><div class="venue-name"><span class="venue-logo">${ic('lock', 14)}</span><div>${esc(v.venue)}<div class="subtle">${gradeBadge(v.grade)}</div></div></div><div class="hide-sm" style="grid-column:span 3"><span class="subtle">${esc(v.note)}</span></div><span class="badge b-warning">${ic('lock', 12)}Data unavailable</span></div>`;
      return `<div class="venue-row"><div class="venue-name"><span class="venue-logo">${v.code}</span><div>${esc(v.venue)}<div class="row" style="margin-top:2px">${gradeBadge(v.grade)}</div><div class="subtle mono">${esc(v.market)}</div></div></div>
        <div class="hide-sm"><div class="num">${v.ask} / ${v.bid}</div><div class="subtle">ask / bid · ${v.quote}</div></div>
        <div class="hide-sm hide-md"><div class="num">${esc(v.depth)}</div><div class="subtle">spread ${v.spread}</div></div>
        <div class="hide-sm"><div class="num ${v.netEv ? 'pos' : ''}">${v.netEv || '—'}</div><div class="subtle">${esc(v.fee)}</div></div>
        <div>${v.status === 'ACTIONABLE' ? `<a class="btn btn-primary btn-sm" href="#/signal/${s.id}/paper/${v.code}">Paper trade</a>` : `<span class="badge b-outline">${ic('info', 12)}Informational</span>`}</div>${tri(v)}${v.note ? `<div class="subtle" style="grid-column:1/-1;padding-left:38px">${esc(v.note)}</div>` : ''}</div>`;
    });
    return `<div class="card"><div class="card-head"><h2>Venue listings & action plans</h2><span class="subtle">Each listing has its own plan; prices are never copied between venues</span></div>
      <div class="venue-row head"><div>Listing</div><div class="hide-sm">YES ask / bid</div><div class="hide-sm hide-md">Depth</div><div class="hide-sm">Net EV / fees</div><div></div></div>${rows.join('')}</div>`;
  }

  V.signal = (id, tabName, sheetVenue) => {
    const s = sig(id);
    const scalp = s.strategy === 'SCALP';
    const t = tabName || 'plan';
    const tabs = [
      ['plan', 'Plan & venues'],
      ['evidence', 'Evidence'],
      ['underlying', 'Underlying market'],
      ['versions', 'Versions & audit'],
    ]
      .map(
        ([k, l]) =>
          `<a class="tab" role="tab" aria-selected="${k === t}" href="#/signal/${s.id}/${k}">${l}</a>`,
      )
      .join('');
    const ladder = scalp
      ? `<div class="ladder"><div><div class="l">Entry range</div><div class="v">0.180–0.190</div><div class="s">YES ask, IOC</div></div><div><div class="l">Take-profit</div><div class="v">0.220</div><div class="s">bid ≥ target</div></div><div><div class="l">Stop / invalidation</div><div class="v">0.165</div><div class="s">or imbalance flips</div></div><div><div class="l">Max hold</div><div class="v">45 min</div><div class="s">never held to resolution</div></div></div>`
      : `<div class="ladder"><div><div class="l">Entry (best venue)</div><div class="v">≤ 0.350</div><div class="s">YES ask · Synthetic Venue Alpha</div></div><div><div class="l">Target / exit</div><div class="v">0.440</div><div class="s">or edge &lt; floor</div></div><div><div class="l">Stop / invalidation</div><div class="v">0.290</div><div class="s">or evidence invalidates</div></div><div><div class="l">Valid until</div><div class="v" style="font-size:15px">23 Nov 14:00</div><div class="s">max hold to 28 Mar 2027</div></div></div>`;
    let body = '';
    if (t === 'plan')
      body = `<div class="grid g-12"><div class="span-8 stack">
          <div class="card"><div class="card-head"><h2>Price vs plan · Synthetic Venue Alpha YES</h2><div class="legend"><span><i style="background:var(--series-1)"></i>YES ask</span><span>Shaded: entry zone</span></div></div><div class="card-body">${priceChart()}<details style="margin-top:8px"><summary class="subtle">Table view</summary><div class="subtle">15 Nov 0.310 … 22 Nov 0.340 (18 points, 9-hour bars)</div></details></div></div>
          ${venueTable(s)}</div>
        <aside class="span-4 stack">
          <div class="card"><div class="card-head"><h2>Publication gates</h2><span class="badge b-good">${ic('check', 12)}Published</span></div><div class="card-body check-list">
            ${check(true, 'Resolution terms parsed and unambiguous', 'Close = 00:00 UTC MCKUSD index print')}${check(true, 'Quotes fresh', 'max age 8 s ≤ 30 s policy')}${check(true, 'Data rights', 'SYNTHETIC fixture policy rights-mock@2026-11-22.1')}${check(true, 'Net EV after fees ≥ floor', '+0.055 ≥ +0.010 per contract')}${check(true, 'Exit plan complete', 'target, stop, invalidation, expiry')}${check(false, 'Calibration cohort sample ≥ 100', 'n = 64 — confidence shown as Moderate', true)}</div></div>
          <div class="card"><div class="card-head"><h2>Confidence</h2></div><div class="card-body"><dl class="kv"><dt>Model P(YES)</dt><dd>0.400 (0.34–0.46)</dd><dt>Market-implied</dt><dd>YES ask 0.340 · NO ask 0.665</dd><dt>Calibration</dt><dd>${esc(s.cohort)}</dd><dt>Model</dt><dd class="mono">${esc(s.model)}</dd></dl></div></div>
        </aside></div>`;
    if (t === 'evidence')
      body = `<div class="grid g-12"><div class="span-8 card"><div class="card-head"><h2>Supporting and contradicting evidence</h2><span class="subtle">2 for · 2 against</span></div><div class="card-body evidence">${D.evidence.map((e) => `<div class="ev"><span class="dir ${e.dir}" aria-label="${e.dir === 'for' ? 'Supports' : 'Contradicts'}">${e.dir === 'for' ? '+' : '−'}</span><div><div style="font-weight:560">${esc(e.title)}</div><div class="subtle">${esc(e.src)} · ${e.at}</div></div><span class="badge b-neutral">${e.weight}</span></div>`).join('')}
          <div class="callout neutral">${ic('info')}<div>Evidence is deterministic feature output and cited sources. Narrative text, if any, is generated separately and can never change numbers, fees or probabilities.</div></div></div></div>
        <aside class="span-4 card"><div class="card-head"><h2>Resolution terms</h2></div><div class="card-body"><dl class="kv"><dt>Underlying</dt><dd>MCK / MCKUSD index</dd><dt>Threshold</dt><dd>&gt; 100,000.00 (strict)</dd><dt>Observation</dt><dd>31 Mar 2027 00:00:00 UTC print</dd><dt>Source</dt><dd>Synthetic Index Provider, 1-min close</dd><dt>Precision</dt><dd>2 dp, no rounding up</dd><dt>Missing data</dt><dd>Venue fallback: previous valid print</dd></dl></div></aside></div>`;
    if (t === 'underlying')
      body = `<div class="card"><div class="card-head"><h2>Underlying market context · MockCoin</h2><span class="badge b-synthetic">${ic('flask', 12)}Synthetic feed</span></div><div class="card-body stack">${underlying()}
        <div class="callout neutral">${ic('info')}<div>Spot and perpetual series are never merged. Volume is evidence, not a directional signal by itself. Units: base MCK, quote USD.</div></div>
        <div class="table-wrap"><table><thead><tr><th>Feature</th><th>Product</th><th class="num">Value</th><th>Window</th><th>Source · as of</th></tr></thead><tbody>
          <tr><td>Realized volatility</td><td>Spot</td><td class="num">61.0%</td><td>30d</td><td>Synthetic Exchange 1 · 14:00</td></tr>
          <tr><td>Taker-buy share</td><td>Spot</td><td class="num">47.0%</td><td>72h</td><td>Synthetic Exchange 1 · 14:00</td></tr>
          <tr><td>Open interest change</td><td>Perpetual</td><td class="num">+18.0%</td><td>7d</td><td>Synthetic Perp Venue · 13:55</td></tr>
          <tr><td>Funding (annualized)</td><td>Perpetual</td><td class="num">+4.1%</td><td>8h</td><td>Synthetic Perp Venue · 13:55</td></tr></tbody></table></div></div></div>`;
    if (t === 'versions')
      body = `<div class="grid g-12"><div class="span-7 card"><div class="card-head"><h2>Version history</h2><span class="subtle">Versions are immutable; revisions never rewrite what users saw</span></div><div class="card-body"><ol class="timeline">
          <li><span class="tl-dot on"></span><div class="tl-body"><div class="t">v3 · Entry triggered · 13:49</div><div class="subtle">Model 0.41 → 0.40 · stop unchanged · 1 paper entry linked (TDR-7781)</div></div></li>
          <li><span class="tl-dot done"></span><div class="tl-body"><div class="t">v2 · Published · 21 Nov 09:10</div><div class="subtle">Added Synthetic Venue Beta after equivalence review EQ-17</div></div></li>
          <li><span class="tl-dot done"></span><div class="tl-body"><div class="t">v1 · Watch · 19 Nov 16:02</div><div class="subtle">Candidate created; entry blocked: degraded quotes</div></div></li></ol></div></div>
        <aside class="span-5 card"><div class="card-head"><h2>Reproducibility</h2></div><div class="card-body"><dl class="kv"><dt>Signal hash</dt><dd class="mono">9f2c…b81e</dd><dt>Market snapshot</dt><dd class="mono">snap-sva-2026112213490</dd><dt>Feature set</dt><dd class="mono">features v2.3 @ 13:49:02</dd><dt>Reason codes</dt><dd class="mono">${s.reasons.join(', ')}</dd></dl></div></aside></div>`;
    const overlay = sheetVenue ? entrySheet(s, sheetVenue) : '';
    return shell(
      'signals',
      s.id,
      `
      ${head(`<a href="#/signals">Signals</a> / ${s.id} · v${s.version}`, esc(s.q), `<button class="btn">${ic('star', 16)}Watch</button><button class="btn">${ic('bell', 16)}Alert me</button>${['ENTRY_TRIGGERED', 'ACTIVE_PAPER'].includes(s.state) ? `<a class="btn btn-primary" href="#/signal/${s.id}/paper/SVA">Paper trade best plan</a>` : ''}`)}
      <div class="row" style="margin:-6px 0 14px">${stateBadge(s.state)}${strat(s.strategy)}<span class="badge b-neutral">${esc(s.side)}</span><span class="badge b-neutral">${ic('clock', 12)}${esc(s.horizon)}</span>${synthBadge}</div>
      <div style="margin-bottom:16px">${ladder}</div>
      ${scalp ? `<div class="callout info" style="margin-bottom:16px">${ic('info')}<div><strong>Price scalp, not an outcome forecast.</strong> This signal predicts a short-term price move in the YES contract. It says nothing about whether the election will be called, and it exits before resolution.</div></div>` : ''}
      <div class="tabs" role="tablist">${tabs}</div>${body}`,
      { back: '#/signals', overlay },
    );
  };

  function entrySheet(s, code) {
    const v = D.venueActions.find((x) => x.code === code) || D.venueActions[0];
    return `<div class="scrim" role="dialog" aria-modal="true" aria-labelledby="sheet-t"><div class="sheet">
      <div class="sheet-head"><div><div class="kicker subtle">Paper entry · ${s.id} v${s.version} · ${esc(v.venue)}</div><h2 id="sheet-t" style="margin:2px 0 0">Simulate entry: BUY YES</h2></div><a class="icon-btn" href="#/signal/${s.id}" aria-label="Close">${ic('x')}</a></div>
      <div class="sheet-body">
        <div class="callout neutral">${ic('lock')}<div><strong>Frozen to signal v${s.version}.</strong> Entry, exit and invalidation rules, fees, risk policy v2 and the market snapshot are frozen into your Trade Decision Report before the simulated order is created.</div></div>
        <div class="grid" style="grid-template-columns:1fr 1fr"><div class="field"><label for="q">Quantity (contracts)</label><input id="q" class="input num" value="1,850"/><span class="hint">Max within limits: 2,894 (position notional)</span></div>
          <div class="field"><label for="lp">Limit price (YES ask ≤)</label><input id="lp" class="input num" value="0.350"/><span class="hint">Signal ceiling 0.350 · tick 0.001</span></div></div>
        <div class="field"><label>Time in force</label><div class="seg" role="group"><button aria-pressed="true">IOC</button><button aria-pressed="false">FOK</button></div></div>
        <div class="card"><div class="card-head"><h2>Simulated outcome (pre-trade estimate)</h2><span class="subtle">book ${v.quote}</span></div><div class="card-body"><dl class="kv">
          <dt>Expected fill</dt><dd>${v.expFill} · avg 0.3420 (walks 2 levels)</dd><dt>Notional</dt><dd>632.75</dd><dt>Fees</dt><dd>6.33 (1.0% taker)</dd><dt>Price impact vs best ask</dt><dd>+0.0020 / contract (included above)</dd><dt>Total cost</dt><dd><strong>${v.cost}</strong> (reserved from cash)</dd><dt>Max loss</dt><dd>${v.cost} if YES resolves false</dd><dt>Net EV</dt><dd class="pos">+100.92 (+0.0546 / contract at P = 0.400)</dd></dl>
          <div class="subtle" style="margin-top:8px">Assumptions: walk of the displayed ask book, 85% depth haircut, 250 ms simulated latency, no queue priority. Paper results are not a promise of live execution.</div></div></div>
        <div class="card"><div class="card-head"><h2>Risk decision</h2><span class="badge b-good">${ic('check', 12)}ALLOW</span></div><div class="card-body check-list">
          ${check(true, 'Capital available after reservations', '639.08 ≤ 9,810.50')}${check(true, 'Position notional ≤ 1,000.00', '639.08')}${check(true, 'Market exposure after entry ≤ 1,500.00', '0.00 + 639.08')}${check(true, 'Spread ≤ 0.04', '0.020')}${check(true, 'Net edge ≥ 0.010 / contract', '0.0546')}${check(true, 'Quote fresh', '8 s ≤ 30 s')}${check(true, 'Mode: PAPER')}</div></div>
        <div class="field"><label for="note">Your note (optional, stored in the report)</label><textarea id="note" class="input" placeholder="Why are you following this signal?"></textarea></div>
      </div>
      <div class="sheet-foot"><button class="btn btn-primary btn-lg btn-block" onclick="location.hash='#/report/TDR-7781'">${ic('paper', 16)}Submit paper entry</button><div class="subtle" style="text-align:center">Creates a simulated order only. No venue is contacted.</div></div>
    </div></div>`;
  }

  V.markets = () =>
    shell(
      'markets',
      'Markets',
      `
    ${head('Observe', 'Markets', `<button class="btn">${ic('download', 16)}Export</button>`, 'Venue listings SYNODOS may display. Listings without cleared data rights show no prices.')}
    <div class="card"><div class="table-wrap"><table class="responsive" aria-label="Markets"><thead><tr><th>Market</th><th>Venue</th><th class="num">YES bid / ask</th><th class="num">Spread</th><th>Closes</th><th>Signals</th><th>Data</th></tr></thead><tbody>
      <tr class="clickable" onclick="location.hash='#/market/sva-mck'"><td><strong>MCK above 100,000 at 31 Mar 2027 00:00 UTC</strong><div class="subtle">Crypto threshold · binary</div></td><td>Synthetic Venue Alpha</td><td class="num">0.320 / 0.340</td><td class="num">0.020</td><td>31 Mar 2027</td><td>${stateBadge('ENTRY_TRIGGERED')}</td><td><span class="badge b-synthetic">Synthetic · 8 s</span></td></tr>
      <tr class="clickable"><td><strong>Arvenia snap election before 30 Jun 2027</strong><div class="subtle">Politics · binary</div></td><td>Synthetic Venue Alpha</td><td class="num">0.184 / 0.186</td><td class="num">0.002</td><td>30 Jun 2027</td><td>${stateBadge('ACTIVE_PAPER')}</td><td><span class="badge b-synthetic">Synthetic · 3 s</span></td></tr>
      <tr class="clickable"><td><strong>SCB cuts rate at March 2027 meeting</strong><div class="subtle">Macro · binary</div></td><td>Synthetic Venue Beta</td><td class="num">0.570 / 0.580</td><td class="num">0.010</td><td>18 Mar 2027</td><td>${stateBadge('WATCH')}</td><td><span class="badge b-synthetic">Synthetic · 40 s</span></td></tr>
      <tr><td><strong>Real venue catalogue</strong><div class="subtle">Polymarket, Kalshi, Opinion, Predict.fun, SX Bet</div></td><td>—</td><td class="num subtle">—</td><td class="num subtle">—</td><td>—</td><td>—</td><td><span class="badge b-warning">${ic('lock', 12)}Rights not cleared</span></td></tr>
    </tbody></table></div></div>`,
    );

  V.market = () =>
    shell(
      'markets',
      'Market',
      `
    ${head('<a href="#/markets">Markets</a> / Synthetic Venue Alpha', 'MCK above 100,000 at 31 Mar 2027 00:00 UTC', `<a class="btn btn-primary" href="#/signal/SIG-1042">Open signal SIG-1042</a>`)}
    <div class="row" style="margin:-6px 0 14px"><span class="badge b-good">${ic('check', 12)}Open</span><span class="badge b-neutral">Binary event contract</span>${synthBadge}</div>
    <div class="grid g-12"><div class="span-7 card"><div class="card-head"><h2>Order book · YES</h2><span class="subtle">Executable book · 8 s</span></div><div class="card-body"><table aria-label="YES order book"><thead><tr><th class="num">Bid size</th><th class="num">Bid</th><th class="num">Ask</th><th class="num">Ask size</th></tr></thead><tbody>
      <tr><td class="num">1,200</td><td class="num">0.320</td><td class="num">0.340</td><td class="num">1,100</td></tr><tr><td class="num">2,400</td><td class="num">0.315</td><td class="num">0.345</td><td class="num">750</td></tr><tr><td class="num">3,100</td><td class="num">0.310</td><td class="num">0.350</td><td class="num">1,600</td></tr></tbody></table>
      <p class="subtle" style="margin-top:8px">YES and NO books are measured independently; NO prices are never inferred as 1 − YES.</p></div></div>
      <aside class="span-5 card"><div class="card-head"><h2>Contract & resolution</h2></div><div class="card-body"><dl class="kv"><dt>Proposition</dt><dd>MCKUSD index close &gt; 100,000.00</dd><dt>Observation</dt><dd>31 Mar 2027 00:00 UTC</dd><dt>Oracle</dt><dd>Synthetic Index Provider</dd><dt>Tick / min size</dt><dd>0.001 / 1 contract</dd><dt>Fees</dt><dd>1.0% taker, 0% maker</dd><dt>Data rights</dt><dd>rights-mock@2026-11-22.1 (synthetic)</dd></dl></div></aside></div>`,
      { back: '#/markets' },
    );

  V.paper = () =>
    shell(
      'paper',
      'Paper portfolio',
      `
    ${head('Paper · simulated', 'Portfolio', `<a class="btn" href="#/history">${ic('file', 16)}Trade history</a>`, 'Virtual balance. Marks use the executable bid net of exit fees, never the midpoint.')}
    <div class="stats" style="margin-bottom:16px">
      <div class="stat"><div class="label">Equity</div><div class="value num">10,149.54</div><div class="foot">Cash 9,171.42 + liquidation value 978.12</div></div>
      <div class="stat"><div class="label">Realized P&amp;L</div><div class="value num pos">+184.20</div><div class="foot">net of 23.85 fees</div></div>
      <div class="stat"><div class="label">Unrealized</div><div class="value num neg">−34.66</div><div class="foot">net of exit fees · fully liquidatable at displayed bids</div></div>
      <div class="stat"><div class="label">Drawdown</div><div class="value num">−2.1%</div><div class="foot">max −4.8% · since 1 Oct</div></div>
    </div>
    <div class="grid g-12"><div class="span-8 card"><div class="card-head"><h2>Open positions</h2><span class="subtle">2</span></div><div class="table-wrap"><table class="responsive" aria-label="Open positions"><thead><tr><th>Position</th><th>Strategy</th><th class="num">Qty</th><th class="num">Avg / mark</th><th class="num">Cost</th><th class="num">Unrealized</th><th></th></tr></thead><tbody>
      ${D.positions.map((p) => `<tr class="clickable" onclick="location.hash='#/report/${p.report}'"><td><strong>${esc(p.q)}</strong><div class="subtle">${p.side} · ${esc(p.venue)} · ${p.sig}</div></td><td class="m-hide">${strat(p.strategy)}</td><td class="num m-hide">${p.qty}</td><td class="num m-hide">${p.avg} / ${p.mark}</td><td class="num m-hide">${p.cost}</td><td class="num ${p.upnl.startsWith('+') ? 'pos' : 'neg'}"><strong>${p.upnl}</strong></td><td class="m-hide"><a class="btn btn-sm" href="#/report/${p.report}">Report</a></td></tr>`).join('')}</tbody></table></div></div>
      <aside class="span-4 card"><div class="card-head"><h2>Risk limits · policy v2</h2><a href="#/settings" class="subtle">Edit</a></div><div class="card-body stack">${D.portfolio.limits.map(limitBar).join('')}<div class="subtle">Probability and scalp budgets are separate (FR-044).</div></div></aside></div>`,
    );

  V.history = () =>
    shell(
      'paper',
      'Trade history',
      `
    ${head('Paper · simulated', 'Trade history & reports', `<button class="btn">${ic('download', 16)}Export CSV</button>`)}
    <div class="row" style="margin-bottom:12px"><button class="chip" aria-pressed="true">All</button><button class="chip" aria-pressed="false">Open</button><button class="chip" aria-pressed="false">Closed / settled</button><button class="chip" aria-pressed="false">Unfilled / failed</button></div>
    <div class="card"><div class="table-wrap"><table class="responsive" aria-label="Trade reports"><thead><tr><th>Report</th><th>Market</th><th>Strategy</th><th>Status</th><th class="num">Realized</th><th>Opened</th><th>Integrity</th></tr></thead><tbody>
      ${D.history.map((h) => `<tr class="clickable" onclick="location.hash='#/report/${h.report}'"><td class="mono">${h.report}<div class="subtle">${h.sig}</div></td><td>${esc(h.q)}</td><td class="m-hide">${strat(h.strategy)}</td><td><span class="badge ${h.status === 'OPEN' ? 'b-paper' : h.status === 'UNFILLED' ? 'b-neutral' : 'b-outline'}">${h.status}</span></td><td class="num ${h.pnl.startsWith('+') ? 'pos' : ''}">${h.pnl}</td><td class="m-hide">${h.opened}</td><td class="m-hide"><span class="badge b-good">${ic('shield', 12)}${h.integrity}</span></td></tr>`).join('')}</tbody></table></div></div>`,
      { back: '#/paper' },
    );

  V.report = () =>
    shell(
      'paper',
      'TDR-7781',
      `
    ${head('<a href="#/history">Reports</a> / TDR-7781', 'MCK above 100,000 on 31 Mar 2027 — BUY YES', `<button class="btn">${ic('download', 16)}JSON</button><button class="btn">${ic('download', 16)}CSV</button><button class="btn" disabled title="PDF export not yet available">PDF</button>`)}
    <div class="row" style="margin:-6px 0 14px"><span class="badge b-paper">OPEN</span>${paperBadge}<span class="badge b-good">${ic('shield', 12)}Snapshot integrity: VERIFIED</span><span class="badge b-neutral">Signal SIG-1042 v3</span>${synthBadge}</div>
    <div class="grid g-12"><div class="span-8 stack">
      <div class="card"><div class="card-head"><h2>Frozen pre-trade decision</h2><span class="subtle mono">sha256 4be1…09ad</span></div><div class="card-body"><div class="grid" style="grid-template-columns:1fr 1fr;gap:24px"><dl class="kv"><dt>Strategy</dt><dd>Probability / value</dd><dt>Venue</dt><dd>Synthetic Venue Alpha · Exact match</dd><dt>Model P(YES)</dt><dd>0.400 (0.34–0.46)</dd><dt>YES ask at entry</dt><dd>0.340 (avg fill 0.3420)</dd><dt>Net EV</dt><dd class="pos">+0.0546 / contract</dd></dl>
        <dl class="kv"><dt>Entry</dt><dd>≤ 0.350 IOC</dd><dt>Target</dt><dd>0.440</dd><dt>Stop</dt><dd>0.290 or invalidation</dd><dt>Max hold</dt><dd>28 Mar 2027 18:00 UTC</dd><dt>Risk policy</dt><dd>v2 · ALLOW (all checks)</dd></dl></div></div></div>
      <div class="card"><div class="card-head"><h2>Lifecycle</h2><span class="subtle">append-only</span></div><div class="card-body"><ol class="timeline">
        <li><span class="tl-dot done"></span><div class="tl-body"><div class="t">TradeReportEntrySnapshotFrozen · 13:52:10</div><div class="subtle">Report and snapshot committed before the simulated order</div></div></li>
        <li><span class="tl-dot done"></span><div class="tl-body"><div class="t">Order AUTHORIZED → SUBMITTING → FILLED · 1,850 / 1,850 IOC</div><div class="subtle">fill model paper-v1 · book snap-sva-2026112213490</div></div></li>
        <li><span class="tl-dot done"></span><div class="tl-body"><div class="t">TradeReportFirstFill · 1,100 @ 0.3400 · then PartialFill · 750 @ 0.3450 · fees 6.33</div></div></li>
        <li><span class="tl-dot on"></span><div class="tl-body"><div class="t">Monitoring · mark 0.320 (bid, net of exit fee) · unrealized −53.00</div><div class="subtle">Exit triggers: target 0.440 · stop 0.290 · signal invalidation · max hold</div></div></li>
        <li><span class="tl-dot"></span><div class="tl-body"><div class="t">Exit or settlement (pending)</div><div class="subtle">Synthetic resolution settles at 1.00 or 0.00 per contract; VOID refunds cost</div></div></li></ol></div></div>
      <div class="card"><div class="card-head"><h2>Fills & ledger</h2></div><div class="table-wrap"><table><thead><tr><th>#</th><th>Side</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Fee</th><th class="num">Cash Δ</th></tr></thead><tbody><tr><td>1</td><td>BUY</td><td class="num">1,100</td><td class="num">0.3400</td><td class="num">3.74</td><td class="num neg">−377.74</td></tr><tr><td>2</td><td>BUY</td><td class="num">750</td><td class="num">0.3450</td><td class="num">2.59</td><td class="num neg">−261.34</td></tr><tr><td></td><td><strong>Total</strong></td><td class="num">1,850</td><td class="num">0.3420</td><td class="num">6.33</td><td class="num neg"><strong>−639.08</strong></td></tr></tbody></table></div></div>
    </div>
    <aside class="span-4 stack"><div class="card"><div class="card-head"><h2>Exit position</h2>${paperBadge}</div><div class="card-body stack"><div class="field"><label for="xq">Quantity</label><input id="xq" class="input num" value="1,850"/></div><div class="field"><label for="xp">Minimum price (YES bid ≥)</label><input id="xp" class="input num" value="0.315"/></div><div class="field"><label for="xr">Reason</label><select id="xr" class="input"><option>Manual — thesis changed</option><option>Target reached</option><option>Stop hit</option></select></div><button class="btn btn-block">Simulate exit</button></div></div>
      <div class="card"><div class="card-head"><h2>Rationale</h2></div><div class="card-body"><p class="subtle">Signal thesis (v3, frozen): model probability 0.400 exceeds the executable YES ask by more than costs; realized volatility supports the move. Contradictions: weak spot taker flow.</p><p class="subtle"><strong>Your note:</strong> Following the Exact listing only.</p></div></div></aside></div>`,
      { back: '#/history' },
    );

  V.performance = () => {
    const c = D.calibration;
    return shell(
      'performance',
      'Performance',
      `
    ${head('Analytics', 'Forecast & signal performance', `<select class="input" style="width:200px"><option>All published forecasts</option><option>Only paper-traded</option></select><button class="btn">${ic('download', 16)}Export</button>`, 'Every eligible forecast is scored, not only traded ones. Outcomes below are SYNTHETIC resolutions — they validate the pipeline, not a model’s real-world skill.')}
    <div class="callout warning" style="margin-bottom:16px">${ic('flask')}<div><strong>Synthetic outcomes.</strong> All 333 resolutions come from the synthetic resolution generator. Do not read these figures as evidence of predictive skill.</div></div>
    <div class="stats" style="margin-bottom:16px">
      <div class="stat"><div class="label">Brier score</div><div class="value num">${c.summary.brier}</div><div class="foot">lower is better · base-rate ${c.summary.climatology}</div></div>
      <div class="stat"><div class="label">Brier skill vs base rate</div><div class="value num">${c.summary.bss}</div><div class="foot">0 = no better than base rate</div></div>
      <div class="stat"><div class="label">Log loss</div><div class="value num">${c.summary.logLoss}</div><div class="foot">probabilities clamped at 1e-6</div></div>
      <div class="stat"><div class="label">Scored forecasts</div><div class="value num">${c.summary.n}</div><div class="foot">${c.summary.voided} VOID excluded · base rate ${c.summary.baseRate}</div></div>
    </div>
    <div class="grid g-12"><div class="span-6 card"><div class="card-head"><h2>Reliability</h2><div class="legend"><span><i style="background:var(--series-1)"></i>Forecasts</span><span><i style="background:var(--viz-ref)"></i>Perfect calibration (dashed)</span></div></div><div class="card-body">${reliability(c.buckets)}<h3 style="margin-top:8px">Forecasts per bucket</h3>${countBars(c.buckets)}<p class="subtle">Hollow points: fewer than 10 forecasts — treat as unreliable.</p>
        <details><summary class="subtle">Table view</summary><table aria-label="Reliability table"><thead><tr><th>Bucket</th><th class="num">Mean forecast</th><th class="num">Observed</th><th class="num">n</th></tr></thead><tbody>${c.buckets.map((k) => `<tr><td>${k.lo.toFixed(1)}–${k.hi.toFixed(1)}</td><td class="num">${k.f.toFixed(2)}</td><td class="num">${k.o.toFixed(2)}</td><td class="num">${k.n}${k.n < 10 ? ' (small)' : ''}</td></tr>`).join('')}</tbody></table></details></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Cohorts & baselines</h2><span class="subtle">segment by strategy · category · model</span></div><div class="table-wrap"><table aria-label="Calibration cohorts"><thead><tr><th>Cohort</th><th class="num">n</th><th class="num">Brier</th><th class="num">BSS</th></tr></thead><tbody>${c.cohorts.map((k) => `<tr><td><strong>${esc(k.name)}</strong><div class="subtle mono">${esc(k.model)}</div></td><td class="num">${k.n}${k.warn ? ` <span class="badge b-warning">${ic('alert', 12)}small</span>` : ''}</td><td class="num">${k.brier}</td><td class="num">${k.bss}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="span-12 card"><div class="card-head"><h2>Signal outcomes (forward, all published signals)</h2><span class="subtle">includes signals nobody traded — prevents selection bias</span></div><div class="table-wrap"><table><thead><tr><th>Strategy</th><th class="num">Published</th><th class="num">Entry triggered</th><th class="num">Paper-traded</th><th class="num">Hit rate</th><th class="num">Avg net / contract</th><th class="num">Expired</th><th class="num">Invalidated</th></tr></thead><tbody>${c.signalOutcomes.map((o) => `<tr><td><strong>${o.strategy}</strong></td><td class="num">${o.published}</td><td class="num">${o.triggered}</td><td class="num">${o.paper}</td><td class="num">${o.hit}</td><td class="num">${o.avgNet}</td><td class="num">${o.expired}</td><td class="num">${o.invalidated}</td></tr>`).join('')}</tbody></table></div></div></div>`,
    );
  };

  V.alerts = () =>
    shell(
      'alerts',
      'Alerts',
      `
    ${head('Notifications', 'Alerts', `<button class="btn">Mark all read</button><a class="btn" href="#/settings/notifications">${ic('gear', 16)}Preferences</a>`, 'Alerts are version-aware and expire with the signal. They never place or authorize an order.')}
    <div class="card">${D.alerts.map((a) => `<div class="row" style="padding:14px 16px;border-bottom:1px solid var(--border);align-items:flex-start;gap:12px;${a.unread ? 'background:var(--accent-soft)' : ''}"><span class="venue-logo">${ic(a.kind === 'DATA' ? 'wifi' : a.kind === 'INVALIDATED' ? 'ban' : a.kind === 'TARGET' ? 'target' : a.kind === 'REVISION' ? 'refresh' : 'play', 16)}</span><div style="flex:1"><div style="font-weight:${a.unread ? 650 : 520}">${esc(a.text)}</div><div class="subtle">${esc(a.sig)} · ${a.at}</div></div>${a.unread ? '<span class="badge b-accent">New</span>' : ''}</div>`).join('')}</div>`,
    );

  V.settings = (tab) => {
    const t = tab || 'account';
    const tabs = [
      ['account', 'Account & security'],
      ['mode', 'Mode & region'],
      ['risk', 'Risk policy'],
      ['notifications', 'Notifications'],
      ['data', 'Data & venues'],
    ]
      .map(
        ([k, l]) =>
          `<a class="tab" role="tab" aria-selected="${k === t}" href="#/settings/${k}">${l}</a>`,
      )
      .join('');
    const sw = (on, l, d) =>
      `<div class="row between" style="padding:10px 0;border-bottom:1px solid var(--border)"><div><div>${l}</div><div class="subtle">${d}</div></div><span class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="${l}"></span></div>`;
    let body = '';
    if (t === 'account')
      body = `<div class="grid g-12"><div class="span-6 card card-pad stack"><h2>Account</h2><div class="field"><label>Email</label><input class="input" value="ada@example.com" disabled/><span class="hint">${ic('check', 12)} Verified 20 Nov 2026</span></div><div class="field"><label>Display name</label><input class="input" value="Ada Okafor"/></div><button class="btn" style="justify-self:start">Save</button></div>
      <div class="span-6 card card-pad stack"><h2>Security</h2><button class="btn" style="justify-self:start">Change password</button><div class="callout neutral">${ic('shield')}<div><strong>Multi-factor authentication</strong> — not yet available. Planned before private beta.</div></div><h3>Active sessions</h3><div class="row between"><span>This browser · Lagos · now</span><span class="badge b-good">Current</span></div><div class="row between"><span>Mobile Safari · 2 h ago</span><button class="btn btn-sm btn-danger">Sign out</button></div></div></div>`;
    if (t === 'mode')
      body = `<div class="card card-pad stack" style="max-width:640px"><h2>Mode</h2><div class="seg" role="group"><button aria-pressed="false">Observe</button><button aria-pressed="true">Paper</button></div><p class="subtle">Observe hides paper actions. Switching never affects existing reports.</p><div class="field"><label>Region</label><select class="input"><option>Nigeria</option></select><span class="hint">Signal distribution follows the approved jurisdiction allowlist.</span></div><div class="field"><label>Time zone</label><select class="input"><option>Africa/Lagos (WAT)</option></select></div></div>`;
    if (t === 'risk')
      body = `<div class="card card-pad stack" style="max-width:720px"><div class="row between"><h2 style="margin:0">Risk policy</h2><span class="badge b-neutral">version 2 · saved 21 Nov</span></div><div class="grid" style="grid-template-columns:1fr 1fr"><div class="field"><label>Max position notional (USD)</label><input class="input num" value="1,000.00"/></div><div class="field"><label>Max loss per trade (USD)</label><input class="input num" value="400.00"/></div><div class="field"><label>Daily loss limit (USD)</label><input class="input num" value="300.00"/></div><div class="field"><label>Max spread</label><input class="input num" value="0.04"/></div><div class="field"><label>Min net edge / contract</label><input class="input num" value="0.010"/></div><div class="field"><label>Max quote age (s)</label><input class="input num" value="30"/></div></div>${sw(false, 'Scalp entries', 'Off by default until simulation shows adequate exit behaviour (DEC-012)')}<button class="btn btn-primary" style="justify-self:start">Save as version 3</button><p class="subtle">Saving creates a new immutable version; past reports keep the version they used.</p></div>`;
    if (t === 'notifications')
      body = `<div class="card card-pad" style="max-width:720px"><h2>Signal alerts</h2>${sw(true, 'Entry triggered', 'For signals on your watchlist')}${sw(true, 'Target / stop / invalidation', 'For signals with an open paper position')}${sw(true, 'Signal revised', 'A new version was published')}${sw(false, 'Signal expired', '')}${sw(true, 'Data quality incidents', 'Stale or unavailable data affecting your signals')}<h3 style="margin-top:16px">Channels</h3>${sw(true, 'In-app', 'Always on')}${sw(false, 'Browser / PWA push', 'Requires your browser permission — asked only when you turn this on')}${sw(false, 'Email', 'Operational emails only; available once the mail provider is approved')}</div>`;
    if (t === 'data')
      body = `<div class="card" style="max-width:900px"><div class="card-head"><h2>Data sources & venue permissions</h2></div><div class="table-wrap"><table><thead><tr><th>Source</th><th>Role</th><th>Commercial data rights</th><th>Shown in app</th></tr></thead><tbody><tr><td>Synthetic venues & index</td><td>Development fixtures</td><td><span class="badge b-synthetic">Synthetic — granted in-repo</span></td><td>Yes, labelled</td></tr><tr><td>Polymarket</td><td>Target venue</td><td><span class="badge b-warning">Written agreement required</span></td><td>No</td></tr><tr><td>Kalshi</td><td>Target venue</td><td><span class="badge b-warning">Written agreement required</span></td><td>No</td></tr><tr><td>Opinion · Predict.fun · SX Bet</td><td>Target venues</td><td><span class="badge b-warning">Review required</span></td><td>No</td></tr><tr><td>Robinhood</td><td>Research monitoring only</td><td><span class="badge b-neutral">Not a data source</span></td><td>No</td></tr></tbody></table></div><div class="card-body subtle">Data rights and account connection are separate permissions. A venue licence for data never authorizes account connection or orders.</div></div>
      <div class="card" style="max-width:900px;margin-top:16px"><div class="card-head"><h2>Venue account connections</h2><span class="badge b-neutral">${ic('lock', 12)}Not available in this release</span></div><div class="card-body stack">
        <div class="callout neutral">${ic('shield')}<div><strong>SYNODOS never asks for your venue username or password</strong> and never logs in to a venue website for you. Your SYNODOS login is only for SYNODOS.</div></div>
        <p class="subtle">A future release may let you connect an existing venue account through that venue's own approved authorization (OAuth, a scoped API credential or your wallet's signing flow). Any such connection will show its exact scopes, can be revoked at any time, and can never include withdrawal, deposit or transfer permissions — venues that cannot enforce that limit will not be supported. Connecting an account will never by itself allow automatic trading.</p>
        <button class="btn" disabled aria-disabled="true" style="justify-self:start">Connect a venue account — unavailable</button></div></div>`;
    return shell(
      'settings',
      'Settings',
      `${head('Account', 'Settings')}<div class="tabs" role="tablist">${tabs}</div>${body}`,
      { back: '#/more' },
    );
  };

  V.more = () =>
    shell(
      'more',
      'More',
      `${head('Menu', 'More')}<div class="card">${[
        ['perf', 'Performance', '#/performance'],
        ['bell', 'Alerts', '#/alerts'],
        ['file', 'Trade history', '#/history'],
        ['gear', 'Settings', '#/settings'],
        ['flask', 'Design states gallery', '#/states'],
        ['shield', 'Disclosures & data sources', '#/settings/data'],
      ]
        .map(
          ([i, l, h]) =>
            `<a class="row between" href="${h}" style="padding:14px 16px;border-bottom:1px solid var(--border);color:inherit"><span class="row">${ic(i)}${l}</span>${ic('chev', 16)}</a>`,
        )
        .join('')}</div>`,
    );

  V.states = () =>
    shell(
      'states',
      'States',
      `
    ${head('Design system', 'System states', '', 'Every data surface implements these states. Copy is part of the specification.')}
    <div class="grid g-12">
      <div class="span-6 card"><div class="card-head"><h2>Loading</h2></div><div class="card-body stack"><div class="skel" style="height:18px;width:60%"></div><div class="skel" style="height:64px"></div><div class="skel" style="height:64px"></div><span class="sr-only" role="status">Loading signals…</span></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Empty</h2></div><div class="empty"><div class="ico">${ic('signal', 22)}</div><strong>No signals match these filters</strong><span class="subtle">Try “All” or widen the category. New signals appear as soon as their gates pass.</span><button class="btn btn-sm">Clear filters</button></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Stale data</h2></div><div class="card-body"><div class="callout warning">${ic('clock')}<div><strong>Quotes are 74 s old (limit 30 s).</strong> Entry is blocked and the signal shows WATCH until fresh data arrives. Last good quote 14:03:51.</div></div></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Unavailable / rights not cleared</h2></div><div class="card-body"><div class="callout neutral">${ic('lock')}<div><strong>Listing data unavailable.</strong> SYNODOS does not have commercial rights to display this venue’s prices. Nothing is estimated or inferred in its place.</div></div></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Rejected action (risk)</h2></div><div class="card-body stack"><div class="callout critical">${ic('ban')}<div><strong>Paper entry rejected — no order was created.</strong> 2 checks failed. The decision is recorded in your decision log.</div></div>${check(false, 'Market exposure after entry ≤ 1,500.00', '742.00 + 980.10 = 1,722.10')}${check(false, 'Spread ≤ 0.04', 'spread 0.061')}</div></div>
      <div class="span-6 card"><div class="card-head"><h2>Permission denied / locked</h2></div><div class="card-body stack"><div class="callout info">${ic('lock')}<div><strong>Verify your email to paper trade.</strong> Observe mode stays available. <a href="#/verify">Resend verification</a></div></div><div class="callout neutral">${ic('eye')}<div><strong>You’re in Observe mode.</strong> Switch to Paper in Settings to simulate this signal.</div></div></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Error (recoverable)</h2></div><div class="card-body"><div class="callout critical">${ic('alert')}<div><strong>We couldn’t load the portfolio.</strong> Your data is safe; nothing was changed. <button class="btn btn-sm" style="margin-left:6px">Retry</button><div class="subtle">Reference: req_7f21c9</div></div></div></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Integrity failure (incident)</h2></div><div class="card-body"><div class="callout critical">${ic('shield')}<div><strong>Snapshot integrity: MISMATCH.</strong> The stored pre-trade snapshot does not match its hash. This report is quarantined and support has been notified.</div></div></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Kill switch / paused</h2></div><div class="card-body"><div class="callout warning">${ic('pause')}<div><strong>Signal publication paused by operations.</strong> Existing paper positions keep their exit rules; new entries are disabled. Started 14:10 WAT.</div></div></div></div>
      <div class="span-6 card"><div class="card-head"><h2>Offline (PWA)</h2></div><div class="card-body"><div class="callout neutral">${ic('wifi')}<div><strong>You’re offline.</strong> Showing data from 14:05. Paper actions are disabled until you reconnect — prices may have moved.</div></div></div></div>
    </div>`,
    );

  /* ---------------- Router ---------------- */
  function render() {
    const parts = (location.hash.replace(/^#\/?/, '') || 'signin').split('/');
    const [r, a, b, c] = parts; // route, id, sub-route, venue
    let html;
    if (r === 'signal') html = b === 'paper' ? V.signal(a, 'plan', c || 'SVA') : V.signal(a, b);
    else if (r === 'settings') html = V.settings(a);
    else html = (V[r] || V.signin)(a, b);
    document.getElementById('app').innerHTML = html;
    document.title = `SYNODOS prototype — ${r}`;
    wireCharts();
    window.scrollTo(0, 0);
  }
  function wireCharts() {
    document.querySelectorAll('svg[data-chart="price"]').forEach((svg) => {
      const pts = svg.dataset.pts.split(',').map(Number);
      const [l, r, t] = svg.dataset.pad.split(',').map(Number);
      const vb = svg.viewBox.baseVal;
      const tip = document.createElement('div');
      tip.className = 'tooltip';
      tip.style.display = 'none';
      svg.parentElement.appendChild(tip);
      const line = svg.querySelector('.hover-x');
      svg.addEventListener('mousemove', (ev) => {
        const box = svg.getBoundingClientRect();
        const xv = ((ev.clientX - box.left) / box.width) * vb.width;
        const i = Math.max(
          0,
          Math.min(pts.length - 1, Math.round(((xv - l) / (vb.width - l - r)) * (pts.length - 1))),
        );
        const x = l + (i / (pts.length - 1)) * (vb.width - l - r);
        line.setAttribute('x1', x);
        line.setAttribute('x2', x);
        line.setAttribute('visibility', 'visible');
        tip.style.display = 'block';
        tip.style.left = `${(x / vb.width) * box.width + 8}px`;
        tip.style.top = `${t}px`;
        tip.textContent = `YES ask ${pts[i].toFixed(3)} · bar ${i + 1}/${pts.length}`;
      });
      svg.addEventListener('mouseleave', () => {
        tip.style.display = 'none';
        line.setAttribute('visibility', 'hidden');
      });
    });
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act="theme"]');
    if (t) {
      const root = document.documentElement;
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    }
    const ch = e.target.closest('.choice');
    if (ch)
      ch.parentElement
        .querySelectorAll('.choice')
        .forEach((c) => c.setAttribute('aria-checked', String(c === ch)));
  });
  window.addEventListener('hashchange', render);
  const params = new URLSearchParams(location.search);
  if (params.get('theme') === 'dark') document.documentElement.dataset.theme = 'dark';
  render();
})();
