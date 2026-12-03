// Token Launch Radar — dashboard logic.
//
// Renders window.RADAR (written by main.ts into ../data.js from the sealed snapshot): the ranked
// board with search, category/chain filters, tier chips and sortable columns; a detail view per
// protocol with its value build-up, traded comparables and farm plan; category-multiple and
// TVL-vs-value charts; the methodology table; and the already-trading calibration set, kept apart
// from the ranked board. Everything is computed from the dataset in the page — no fetch, no network.

(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) return;

  // ---------------------------------------------------------------- formatting
  function fmtUSD(n) {
    if (n === null || n === undefined) return '—';
    var abs = Math.abs(n);
    if (abs >= 1e9) return '$' + trim(n / 1e9) + 'B';
    if (abs >= 1e6) return '$' + trim(n / 1e6) + 'M';
    if (abs >= 1e3) return '$' + trim(n / 1e3) + 'k';
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function trim(x) {
    var s = x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2);
    return s.replace(/\.0+$|(\.\d*[1-9])0+$/, '$1');
  }
  function fmtFull(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function fmtPct(n) {
    if (n === null || n === undefined) return '—';
    var sign = n > 0 ? '+' : '';
    return sign + n.toFixed(1) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return '—';
    if (days >= 730) return (days / 365).toFixed(1) + ' yrs';
    if (days >= 60) return Math.round(days / 30.4) + ' mo';
    return days + ' d';
  }
  function fmtMult(n) { return n === null || n === undefined ? '—' : n.toFixed(2) + '×'; }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function el(id) { return document.getElementById(id); }

  var TIER_COLORS = {
    'Launch-grade': '#f5b544',
    'Established': '#2dd4bf',
    'Emerging': '#60a5fa',
    'Early': '#a78bfa',
  };

  // ---------------------------------------------------------------- state
  var state = { q: '', category: 'all', chain: 'all', tier: 'all', sortKey: 'rank', sortDir: 1, selected: null };
  var bySlug = {};
  R.rows.forEach(function (r) { bySlug[r.slug] = r; });

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return R.rows.filter(function (r) {
      if (state.tier === 'watchlist' && !r.watchlist) return false;
      if (state.tier !== 'all' && state.tier !== 'watchlist' && r.tier !== state.tier) return false;
      if (state.category !== 'all' && (r.category || 'Uncategorised') !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) === -1) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function sortedRows(rows) {
    var key = state.sortKey;
    var dir = state.sortDir;
    return rows.slice().sort(function (a, b) {
      var va = a[key];
      var vb = b[key];
      if (va === null || va === undefined) va = key === 'name' || key === 'category' ? '' : -Infinity;
      if (vb === null || vb === undefined) vb = key === 'name' || key === 'category' ? '' : -Infinity;
      if (typeof va === 'string') return dir * va.localeCompare(vb) || a.rank - b.rank;
      return dir * (va - vb) || a.rank - b.rank;
    });
  }

  // ---------------------------------------------------------------- header + stats
  function renderHeader() {
    el('mastheadMeta').innerHTML =
      '<strong>Snapshot ' + esc(R.as_of) + '</strong>' +
      '<span class="meta-line">' + esc(R.source) + '</span>' +
      '<span class="meta-line">Model ' + esc(R.model_version) + ' · watchlist floor ' + fmtUSD(R.floor_usd) + ' TVL</span>';
    var s = R.stats;
    var top = R.rows[0];
    el('stats').innerHTML = [
      [s.protocols_scanned.toLocaleString('en-US'), 'protocols scanned in the snapshot', ''],
      [s.board_size.toLocaleString('en-US'), 'pre-token protocols ranked (' + s.watchlist_size + ' watchlist + ' + s.early_size + ' early)', ''],
      [fmtUSD(s.total_implied_usd), 'combined implied launch value', 'amber'],
      [fmtUSD(top.implied_value_usd), 'rank 1: ' + top.name, 'amber'],
      [fmtMult(R.global_median_multiple), 'global median mcap/TVL across ' + s.traded_comps + ' traded comparables', ''],
    ].map(function (c) {
      return '<div class="stat"><div class="stat-value ' + c[2] + '">' + esc(c[0]) + '</div><div class="stat-label">' + esc(c[1]) + '</div></div>';
    }).join('');
    el('footerNote').textContent =
      'Data: sealed DefiLlama snapshot of ' + R.as_of + ' (' + R.source + '). ' +
      s.protocols_scanned + ' protocols scanned; ' + s.board_size + ' record no token and are ranked; ' +
      s.traded_comps + ' traded-token protocols calibrate the multiples.';
  }

  // ---------------------------------------------------------------- board
  function chainTags(chains) {
    var shown = chains.slice(0, 3).map(function (c) { return '<span class="tag">' + esc(c) + '</span>'; }).join('');
    if (chains.length > 3) shown += '<span class="tag">+' + (chains.length - 3) + '</span>';
    return '<div class="chain-tags">' + shown + '</div>';
  }

  function renderBoard() {
    var rows = sortedRows(filteredRows());
    var body = el('boardBody');
    if (rows.length === 0) {
      body.innerHTML = '<tr class="empty-row"><td colspan="9">No protocol matches these filters. Loosen the search or pick another category.</td></tr>';
    } else {
      body.innerHTML = rows.map(function (r) {
        var pct = r.change_7d === null ? '<span class="muted-cell">—</span>' :
          '<span class="' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + fmtPct(r.change_7d) + '</span>';
        return '<tr data-slug="' + esc(r.slug) + '"' + (state.selected === r.slug ? ' class="is-selected"' : '') + '>' +
          '<td class="num rank-cell' + (r.rank <= 3 ? ' top' : '') + '">' + r.rank + '</td>' +
          '<td><span class="proto-name">' + esc(r.name) + '</span>' +
          (r.watchlist ? ' <span class="badge badge-watchlist">watchlist</span>' : '') +
          '<span class="proto-slug">' + esc(r.slug) + ' · ' + esc(r.tier) + '</span></td>' +
          '<td class="muted-cell">' + esc(r.category || 'Uncategorised') + '</td>' +
          '<td>' + chainTags(r.chains) + '</td>' +
          '<td class="num">' + fmtUSD(r.tvl_usd) + '</td>' +
          '<td class="num">' + pct + '</td>' +
          '<td class="num muted-cell">' + fmtAge(r.age_days) + '</td>' +
          '<td class="num value-cell">' + fmtUSD(r.implied_value_usd) + '</td>' +
          '<td><div class="readiness"><div class="readiness-bar"><div class="readiness-fill" style="width:' + r.readiness + '%"></div></div><span class="readiness-num">' + r.readiness + '</span></div></td>' +
          '</tr>';
      }).join('');
    }
    el('resultCount').innerHTML = 'Showing <strong>' + rows.length + '</strong> of ' + R.rows.length + ' protocols';
    var heads = document.querySelectorAll('#boardTable th.sortable');
    heads.forEach(function (th) {
      var arrow = th.querySelector('.arrow');
      if (arrow) arrow.remove();
      if (th.getAttribute('data-sort') === state.sortKey) {
        var span = document.createElement('span');
        span.className = 'arrow';
        span.textContent = state.sortDir === 1 ? '▲' : '▼';
        th.appendChild(span);
      }
    });
  }

  // ---------------------------------------------------------------- detail
  function splitStep(step) {
    var m = step.match(/^(.*?)\s*Cost:\s*(.*?)\.\s*Time:\s*(.*?)\.?$/);
    if (!m) return { text: step, cost: null, time: null };
    return { text: m[1], cost: m[2], time: m[3] };
  }

  function whyText(r) {
    var m = r.model;
    var drivers = [
      ['its ' + fmtUSD(r.tvl_usd) + ' deposit base', r.tvl_usd],
      ['a ' + fmtMult(m.category_multiple) + ' ' + (r.category || 'category') + ' multiple measured from ' + m.category_comps + ' traded comparable' + (m.category_comps === 1 ? '' : 's'), m.category_multiple],
      ['growth of ' + fmtPct(r.change_7d) + ' in the last seven days', m.growth_multiplier],
      [fmtAge(r.age_days) + ' run without a token', m.age_multiplier],
      [r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ' of distribution', m.breadth_multiplier],
    ];
    return 'Rank <strong>#' + r.rank + '</strong> at <strong>' + fmtFull(r.implied_value_usd) + '</strong> implied. The value is carried by ' +
      drivers[0][0] + ' at ' + drivers[1][0] + ', adjusted for ' + drivers[2][0] + ', ' + drivers[3][0] +
      ' and ' + drivers[4][0] + '. Readiness reads <strong>' + r.readiness + '/100</strong> (' + esc(r.tier) + ', ' +
      esc(r.confidence.toLowerCase()) + ' confidence in the record).';
  }

  function buildupRows(r) {
    var m = r.model;
    var max = r.implied_value_usd;
    function row(label, value, display, cls, final) {
      var w = Math.max(2, Math.min(100, (value / max) * 100));
      return '<div class="buildup-row' + (final ? ' final' : '') + '"><span class="b-label">' + label + '</span>' +
        '<div class="buildup-track"><div class="buildup-fill ' + cls + '" style="width:' + w.toFixed(1) + '%"></div></div>' +
        '<span class="b-value">' + display + '</span></div>';
    }
    return '<div class="buildup">' +
      row('TVL × ' + fmtMult(m.category_multiple) + ' multiple', m.base_value_usd, fmtUSD(m.base_value_usd), 'fill-base') +
      row('× growth ' + m.growth_multiplier.toFixed(2), m.base_value_usd * m.growth_multiplier, fmtPct(r.change_7d), 'fill-adj') +
      row('× age ' + m.age_multiplier.toFixed(2), m.base_value_usd * m.growth_multiplier * m.age_multiplier, fmtAge(r.age_days), 'fill-adj') +
      row('× breadth ' + m.breadth_multiplier.toFixed(2), r.implied_value_usd, r.chains.length + ' chains', 'fill-adj') +
      row('Implied launch value', r.implied_value_usd, fmtUSD(r.implied_value_usd), 'fill-final', true) +
      '</div>';
  }

  function sensitivity(r) {
    var m = r.model;
    var adj = m.growth_multiplier * m.age_multiplier * m.breadth_multiplier;
    var atGlobal = Math.round(r.tvl_usd * R.global_median_multiple * adj);
    var atMedian = m.category_median === null ? null : Math.round(r.tvl_usd * m.category_median * adj);
    var cells = [
      [fmtUSD(atGlobal), 'at the global median multiple ' + fmtMult(R.global_median_multiple)],
      [fmtUSD(Math.round(r.implied_value_usd * 1.25)), 'if TVL grows 25% with the record otherwise unchanged'],
    ];
    if (atMedian !== null) cells.push([fmtUSD(atMedian), 'at the unshrunk ' + esc(r.category || 'category') + ' median ' + fmtMult(m.category_median)]);
    cells.push([fmtUSD(Math.round(r.implied_value_usd / m.growth_multiplier)), 'with last week’s growth set to neutral']);
    return '<div class="sensitivity">' + cells.map(function (c) {
      return '<div class="metric"><div class="m-value">' + c[0] + '</div><div class="m-label">' + c[1] + '</div></div>';
    }).join('') + '</div>';
  }

  function comparables(r) {
    var comps = (R.category_comps && R.category_comps[r.category || 'Uncategorised']) || [];
    var head = '<p class="why">The ' + esc(r.category || 'category') + ' multiple of <strong>' + fmtMult(r.model.category_multiple) +
      '</strong> comes from ' + r.model.category_comps + ' traded comparable' + (r.model.category_comps === 1 ? '' : 's') +
      (r.model.category_median !== null ? ' (median ' + fmtMult(r.model.category_median) + ', shrunk toward the global ' + fmtMult(R.global_median_multiple) + ')' : ' — none trade yet, so the global median applies') + '.</p>';
    if (comps.length === 0) return head + '<p class="why">No protocol in this category trades a token yet, so the multiple rests on the global shrinkage above.</p>';
    return head + '<div class="comp-list">' + comps.map(function (l) {
      return '<div class="comp-row"><span>' + esc(l.name) + ' <span class="muted-cell">· ' + fmtUSD(l.mcap_usd) + ' mcap on ' + fmtUSD(l.tvl_usd) + ' TVL</span></span><span class="c-mult">' + fmtMult(l.multiple) + '</span></div>';
    }).join('') + '</div>';
  }

  function renderDetail(slug) {
    var r = bySlug[slug];
    if (!r) return;
    state.selected = slug;
    el('detailPanel').hidden = false;
    el('detailTitle').textContent = '#' + r.rank + ' · ' + r.name;
    var steps = r.farm_steps.map(function (s) {
      var p = splitStep(s);
      var meta = '';
      if (p.cost) meta += '<span class="tag">Cost: ' + esc(p.cost) + '</span>';
      if (p.time) meta += '<span class="tag">Time: ' + esc(p.time) + '</span>';
      return '<li>' + esc(p.text) + (meta ? '<div class="step-meta">' + meta + '</div>' : '') + '</li>';
    }).join('');
    el('detailBody').innerHTML =
      '<div class="detail-badges">' +
      '<span class="badge badge-' + esc(r.tier) + '">' + esc(r.tier) + '</span>' +
      (r.watchlist ? '<span class="badge badge-watchlist">house watchlist</span>' : '<span class="badge badge-conf">beyond the watchlist</span>') +
      '<span class="badge badge-conf">' + esc(r.confidence) + ' confidence</span>' +
      '<span class="badge badge-conf">records no token</span></div>' +
      '<div class="detail-grid"><div>' +
      '<h3>Why it ranks here</h3><p class="why">' + whyText(r) + '</p>' +
      '<div class="metric-grid">' +
      '<div class="metric"><div class="m-value">' + fmtUSD(r.tvl_usd) + '</div><div class="m-label">TVL</div></div>' +
      '<div class="metric"><div class="m-value">' + fmtPct(r.change_7d) + '</div><div class="m-label">TVL change, 7d</div></div>' +
      '<div class="metric"><div class="m-value">' + fmtAge(r.age_days) + '</div><div class="m-label">Tracked since ' + esc(r.listed_at || '—') + '</div></div>' +
      '<div class="metric"><div class="m-value">' + fmtUSD(r.implied_value_usd) + '</div><div class="m-label">Implied launch value</div></div>' +
      '<div class="metric"><div class="m-value">' + r.readiness + '/100</div><div class="m-label">Readiness</div></div>' +
      '<div class="metric"><div class="m-value">' + r.chains.length + '</div><div class="m-label">Chains: ' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? '…' : '') + '</div></div>' +
      '</div>' +
      '<h3>Value build-up</h3>' + buildupRows(r) +
      '<h3>What would move it</h3>' + sensitivity(r) +
      '<h3>Traded comparables</h3>' + comparables(r) +
      '</div><div>' +
      '<h3>Farm plan — ' + r.farm_steps.length + ' steps</h3>' +
      '<ol class="farm-steps">' + steps + '</ol>' +
      '<p class="table-note">Position sizes scale with the protocol’s deposit base; gas figures follow its main chain (' + esc(r.chains[0] || '—') + '). Hold windows lengthen for younger protocols so activity spans more than one snapshot.</p>' +
      '</div></div>';
    renderBoard();
  }

  function closeDetail() {
    state.selected = null;
    el('detailPanel').hidden = true;
    renderBoard();
  }

  // ---------------------------------------------------------------- charts
  function renderMultChart() {
    var data = R.multiples.slice(0, 14);
    var W = 520, rowH = 24, labelW = 150, barMax = W - labelW - 86;
    var H = data.length * rowH + 26;
    var maxV = Math.max.apply(null, data.map(function (d) { return d.multiple; }).concat([R.global_median_multiple]));
    var globalX = labelW + (R.global_median_multiple / maxV) * barMax;
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Category multiples chart">';
    svg += '<line x1="' + globalX + '" y1="4" x2="' + globalX + '" y2="' + (H - 18) + '" stroke="#f5b544" stroke-dasharray="3 3" stroke-width="1"/>';
    svg += '<text x="' + (globalX + 4) + '" y="12" fill="#f5b544">global ' + fmtMult(R.global_median_multiple) + '</text>';
    data.forEach(function (d, i) {
      var y = 18 + i * rowH;
      var w = Math.max(2, (d.multiple / maxV) * barMax);
      svg += '<text x="' + (labelW - 8) + '" y="' + (y + 11) + '" text-anchor="end">' + esc(d.category) + '</text>';
      svg += '<rect x="' + labelW + '" y="' + y + '" width="' + w + '" height="13" rx="3" fill="#2dd4bf" opacity="0.85"/>';
      svg += '<text x="' + (labelW + w + 6) + '" y="' + (y + 11) + '">' + fmtMult(d.multiple) + ' · n=' + d.comps + '</text>';
    });
    svg += '</svg>';
    el('multChart').innerHTML = svg;
  }

  function renderScatter() {
    var W = 520, H = 360, padL = 58, padR = 14, padT = 14, padB = 34;
    var xMin = 6.6, xMax = 9.55, yMin = 5.7, yMax = 9.35;
    function X(tvl) { return padL + ((Math.log10(tvl) - xMin) / (xMax - xMin)) * (W - padL - padR); }
    function Y(v) { return H - padB - ((Math.log10(v) - yMin) / (yMax - yMin)) * (H - padT - padB); }
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="TVL versus implied value scatter">';
    [1e7, 1e8, 1e9].forEach(function (t) {
      svg += '<line x1="' + X(t) + '" y1="' + padT + '" x2="' + X(t) + '" y2="' + (H - padB) + '" stroke="#22303f" stroke-width="1"/>';
      svg += '<text x="' + X(t) + '" y="' + (H - padB + 16) + '" text-anchor="middle" class="axis-label">' + fmtUSD(t) + '</text>';
    });
    [1e6, 1e7, 1e8, 1e9].forEach(function (t) {
      svg += '<line x1="' + padL + '" y1="' + Y(t) + '" x2="' + (W - padR) + '" y2="' + Y(t) + '" stroke="#22303f" stroke-width="1"/>';
      svg += '<text x="' + (padL - 6) + '" y="' + (Y(t) + 3) + '" text-anchor="end" class="axis-label">' + fmtUSD(t) + '</text>';
    });
    svg += '<text x="' + (W / 2) + '" y="' + (H - 4) + '" text-anchor="middle" class="axis-label">TVL (log)</text>';
    R.rows.forEach(function (r) {
      var cx = X(r.tvl_usd), cy = Y(r.implied_value_usd);
      var color = TIER_COLORS[r.tier] || '#93a5b8';
      if (r.watchlist) svg += '<circle cx="' + cx + '" cy="' + cy + '" r="6.5" fill="none" stroke="#f5b544" stroke-width="1.2" opacity="0.75"/>';
      svg += '<circle cx="' + cx + '" cy="' + cy + '" r="3.4" fill="' + color + '" opacity="0.85"><title>' + esc(r.name) + ' — ' + fmtUSD(r.implied_value_usd) + ' implied on ' + fmtUSD(r.tvl_usd) + ' TVL</title></circle>';
    });
    var top = R.rows[0];
    svg += '<text x="' + (X(top.tvl_usd) - 8) + '" y="' + (Y(top.implied_value_usd) - 10) + '" text-anchor="end" fill="#f5b544">' + esc(top.name) + '</text>';
    svg += '</svg>';
    el('scatter').innerHTML = svg;
  }

  // ---------------------------------------------------------------- method + live
  function renderMultiples() {
    el('multTable').querySelector('tbody').innerHTML = R.multiples.map(function (m) {
      return '<tr><td>' + esc(m.category) + '</td><td class="num mult-cell">' + fmtMult(m.multiple) + '</td><td class="num">' +
        (m.median === null ? '—' : fmtMult(m.median)) + '</td><td class="num">' + m.comps + '</td></tr>';
    }).join('');
    el('multNote').textContent = 'Measured from ' + R.stats.traded_comps + ' traded-token protocols in the snapshot; global median ' +
      fmtMult(R.global_median_multiple) + '. Categories with no traded comparable use the global median.';
  }

  function renderLive() {
    el('liveBody').innerHTML = R.live.map(function (l) {
      var pct = l.change_7d === null ? '<span class="muted-cell">—</span>' :
        '<span class="' + (l.change_7d >= 0 ? 'pos' : 'neg') + '">' + fmtPct(l.change_7d) + '</span>';
      return '<tr><td><span class="proto-name">' + esc(l.name) + '</span><span class="proto-slug">' + esc(l.slug) + '</span></td>' +
        '<td class="muted-cell">' + esc(l.category || 'Uncategorised') + '</td>' +
        '<td class="num">' + fmtUSD(l.tvl_usd) + '</td><td class="num">' + fmtUSD(l.mcap_usd) + '</td>' +
        '<td class="num">' + fmtMult(l.multiple) + '</td><td class="num">' + pct + '</td></tr>';
    }).join('');
  }

  // ---------------------------------------------------------------- wiring
  function fillFilters() {
    var cats = [];
    var chains = [];
    R.rows.forEach(function (r) {
      var c = r.category || 'Uncategorised';
      if (cats.indexOf(c) === -1) cats.push(c);
      r.chains.forEach(function (ch) { if (chains.indexOf(ch) === -1) chains.push(ch); });
    });
    cats.sort();
    chains.sort();
    el('categoryFilter').innerHTML = '<option value="all">All categories</option>' +
      cats.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');
    el('chainFilter').innerHTML = '<option value="all">All chains</option>' +
      chains.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');
  }

  function setTier(tier) {
    state.tier = tier;
    document.querySelectorAll('#tierChips .chip').forEach(function (chip) {
      chip.classList.toggle('is-on', chip.getAttribute('data-tier') === tier);
    });
    renderBoard();
  }

  function applyHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = {};
    hash.split('&').forEach(function (kv) {
      var parts = kv.split('=');
      if (parts.length === 2) params[parts[0]] = decodeURIComponent(parts[1]);
    });
    if (params.cat) { state.category = params.cat; el('categoryFilter').value = params.cat; }
    if (params.chain) { state.chain = params.chain; el('chainFilter').value = params.chain; }
    if (params.q) { state.q = params.q; el('search').value = params.q; }
    if (params.tier) setTier(params.tier);
    renderBoard();
    if (params.detail && bySlug[params.detail]) {
      renderDetail(params.detail);
      // Instant, not smooth: a deep link should land on the detail view, not animate toward it.
      el('detailPanel').scrollIntoView({ behavior: 'instant', block: 'start' });
    }
  }

  function init() {
    renderHeader();
    fillFilters();
    renderBoard();
    renderMultChart();
    renderScatter();
    renderMultiples();
    renderLive();

    el('search').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
    el('categoryFilter').addEventListener('change', function (e) { state.category = e.target.value; renderBoard(); });
    el('chainFilter').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
    document.querySelectorAll('#tierChips .chip').forEach(function (chip) {
      chip.addEventListener('click', function () { setTier(chip.getAttribute('data-tier')); });
    });
    document.querySelectorAll('#boardTable th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir = -state.sortDir;
        else { state.sortKey = key; state.sortDir = key === 'name' || key === 'category' ? 1 : -1; }
        renderBoard();
      });
    });
    el('boardBody').addEventListener('click', function (e) {
      var tr = e.target.closest('tr[data-slug]');
      if (!tr) return;
      renderDetail(tr.getAttribute('data-slug'));
      el('detailPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    el('detailClose').addEventListener('click', function () {
      closeDetail();
      el('boardPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    window.addEventListener('hashchange', applyHash);
    applyHash();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
