/* ==========================================================================
   TheHopeTarot — calculators.js (frontend)
   Renders the same form → loader → result in an inline container
   [data-calc-inline="<id>"] or an overlay opened from a [data-calc] tile.
   Calculation is separate from UI: numerology tools compute locally via
   window.HopeNumerology (numerology.js); Vedic tools call the serverless
   /api/calc. Both return the shared result contract and render identically.
   ========================================================================== */
(function () {
  'use strict';

  var API_BASE = 'https://thehopetarot-calc-api-the-hope-tarot.vercel.app/api/calc';

  /* ---------------- config ---------------- */
  var CALCS = {
    flames: { name: 'FLAMES Calculator', local: true, extra: ['partner'], loader: 'Cancelling your letters…', partnerLabel: "Your crush's name", noDob: false },
    love: { name: 'Love Calculator', local: true, extra: ['partner'], loader: 'Reading the sparks…', partnerLabel: "Partner's name" },
    numerology: { name: 'Numerology Calculator', local: true, extra: [], loader: 'Placing your numbers…' },
    destiny: { name: 'Destiny Number Calculator', local: true, extra: [], loader: 'Summing your destiny…' },
    personalYear: { name: 'Personal Year Number', local: true, extra: ['year'], loader: 'Turning the year wheel…' },
    loShu: { name: 'Lo Shu Grid Calculator', local: true, extra: [], loader: 'Filling your grid…' },
    nameNumerology: { name: 'Name Numerology Calculator', local: true, extra: [], loader: 'Decoding your name…' },
    favAlphabet: { name: 'Favorable Alphabet & Number', local: true, extra: [], loader: 'Finding your letters…' },
    luckyColor: { name: 'Lucky Color Calculator', local: true, extra: [], loader: 'Mixing your colour…' },
    unluckyColor: { name: 'Unlucky Color Calculator', local: true, extra: [], loader: 'Checking your palette…' },
    luckyDates: { name: 'Lucky Dates Calculator', local: true, extra: [], loader: 'Marking your calendar…' },
    unluckyDates: { name: 'Unlucky Dates Calculator', local: true, extra: [], loader: 'Marking your calendar…' },
    vehicle: { name: 'Lucky Vehicle Number', local: true, extra: ['vehicle'], loader: 'Reading your plate…' },
    rudraksha: { name: 'Lucky Rudraksha Calculator', local: true, extra: [], loader: 'Choosing your bead…' },
    kundli: { name: 'Kundli Calculator', local: false, extra: ['time', 'place', 'gender'], loader: 'Mapping your planets…' },
    nakshatra: { name: 'Nakshatra Calculator', local: false, extra: ['time', 'place'], loader: 'Locating your star…' },
    moonSign: { name: 'MoonSign Calculator', local: false, extra: ['time', 'place'], loader: 'Finding your Rashi…' },
    lagnaNavamsa: { name: 'Lagna Navamsa Calculator', local: false, extra: ['time', 'place'], loader: 'Dividing your chart…' },
    predictive: { name: 'Predictive Personality', local: false, extra: ['time', 'place'], loader: 'Reading your nature…' },
    babyName: { name: 'Baby Name Generator', local: false, extra: ['time', 'place', 'gender'], loader: 'Matching auspicious names…', dobLabel: "Baby's date of birth" },
    rahuKetu: { name: 'Rahu Ketu Calculator', local: false, extra: ['time', 'place'], loader: 'Plotting the nodes…' },
    sadeSati: { name: 'Sade Sati Calculator', local: false, extra: ['time', 'place'], loader: 'Tracking Saturn…' },
    lalKitab: { name: 'Lal Kitab Calculator', local: false, extra: ['time', 'place', 'gender'], loader: 'Reading your debts…' },
    memorablePeriod: { name: 'Memorable Period of Life', local: false, extra: ['time', 'place'], loader: 'Building your timeline…' },
    matchMaking: { name: 'Match Making Calculator', local: false, extra: ['partner_name', 'partner_dob', 'partner_tob', 'partner_place'], loader: 'Scoring your kootas…' }
  };

  var FIELD_HTML = {
    time: '<label class="calc-field"><span>Time of birth</span><input type="time" name="tob"><small>Don\'t know it? Leave blank — we\'ll use a noon chart (approximate).</small></label>',
    place: '<label class="calc-field"><span>Place of birth</span><input type="text" name="place" placeholder="City (e.g. Delhi)" autocomplete="off"></label>',
    gender: '<label class="calc-field"><span>Gender</span><select name="gender"><option value="">Select</option><option>Female</option><option>Male</option><option>Other</option></select></label>',
    partner: '<label class="calc-field"><span>Partner\'s name</span><input type="text" name="partner" placeholder="Their name"></label>',
    vehicle: '<label class="calc-field"><span>Vehicle number</span><input type="text" name="vehicle" placeholder="e.g. MH 12 AB 3456"></label>',
    year: '<label class="calc-field"><span>Year to check</span><input type="number" name="year" placeholder="' + new Date().getFullYear() + '" min="1900" max="2100"><small>Optional — defaults to this year.</small></label>',
    partner_name: '<label class="calc-field"><span>Partner\'s name</span><input type="text" name="partner_name" placeholder="Their full name"></label>',
    partner_dob: '<label class="calc-field"><span>Partner\'s date of birth</span><input type="date" name="partner_dob"></label>',
    partner_tob: '<label class="calc-field"><span>Partner\'s time of birth</span><input type="time" name="partner_tob"><small>Optional.</small></label>',
    partner_place: '<label class="calc-field"><span>Partner\'s place of birth</span><input type="text" name="partner_place" placeholder="City"></label>'
  };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* ---------------- form ---------------- */
  function formHTML(cfg) {
    var dobLabel = cfg.dobLabel || 'Date of birth';
    var extra = (cfg.extra || []).map(function (f) { var h = FIELD_HTML[f] || ''; if (f === 'partner' && cfg.partnerLabel) h = h.replace('Partner\'s name', cfg.partnerLabel); return h; }).join('');
    return '<form class="calc-form" novalidate>' +
      '<div class="calc-fields">' +
        '<label class="calc-field"><span>Full name</span><input type="text" name="name" placeholder="Your name" required></label>' +
        '<label class="calc-field"><span>' + dobLabel + '</span><input type="date" name="dob" required></label>' + extra +
        '<label class="calc-field"><span>Phone number</span><input type="tel" name="phone" placeholder="Your WhatsApp number" required><small>Only used to send your result. 100% private.</small></label>' +
      '</div>' +
      '<button class="btn btn--primary calc-form__submit" type="submit">Get My Result</button>' +
      '<p class="calc-disclaimer">For guidance &amp; self-reflection — not a substitute for professional advice.</p>' +
    '</form>';
  }

  function renderForm(id, cfg, mount, mode) {
    mount.innerHTML = formHTML(cfg);
    var form = mount.querySelector('.calc-form');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = {}; new FormData(e.target).forEach(function (v, k) { data[k] = String(v).trim(); });
      var missing = form.querySelectorAll('[required]');
      var bad = false;
      missing.forEach(function (inp) { if (!inp.value) { bad = true; inp.classList.add('is-invalid'); inp.addEventListener('input', function () { inp.classList.remove('is-invalid'); }, { once: true }); } });
      if (bad) return;
      runCalc(id, cfg, data, mount, mode);
    });
  }

  /* ---------------- run (local numerology OR API) ---------------- */
  function runCalc(id, cfg, data, mount, mode) {
    mount.innerHTML = '<div class="calc-loader"><span class="calc-loader__spin"></span><p class="calc-loader__cap">' + esc(cfg.loader || 'Working…') + '</p></div>';
    var t0 = Date.now();
    function finish(out) {
      var wait = Math.max(0, 900 - (Date.now() - t0));
      setTimeout(function () {
        if (out && out.ok) renderResult(id, cfg, out.result, data, mount, mode);
        else renderError(id, cfg, out && out.error, data, mount, mode);
      }, wait);
    }
    if (cfg.local && window.HopeNumerology && window.HopeNumerology.TOOLS[id]) {
      try {
        if (!data.dob && id !== 'flames' && id !== 'love') { finish({ ok: false, error: 'Please enter a valid date of birth.' }); return; }
        if ((id === 'flames' || id === 'love') && !data.partner) { finish({ ok: false, error: "Please enter the other person's name." }); return; }
        if (id === 'vehicle' && !/\d/.test(data.vehicle || '')) { finish({ ok: false, error: 'Please enter your vehicle number.' }); return; }
        finish({ ok: true, result: window.HopeNumerology.TOOLS[id](data) });
      } catch (err) { finish({ ok: false, error: 'Could not compute — please check your inputs.' }); }
      captureLead(id, cfg, data);
      return;
    }
    // Vedic → API
    fetch(API_BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: id, inputs: data }) })
      .then(function (r) { return r.json(); })
      .then(function (out) { finish(out); })
      .catch(function () { finish({ ok: false, error: 'network', lead: true }); });
  }

  /* ---------------- result ---------------- */
  function metricsHTML(metrics) {
    if (!metrics || !metrics.length) return '';
    return '<div class="calc-metrics">' + metrics.map(function (m) {
      return '<div class="calc-metric"><span class="calc-metric__lbl">' + esc(m.label) + '</span><span class="calc-metric__val">' + esc(m.value) + '</span></div>';
    }).join('') + '</div>';
  }

  var RASHIS = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
  function visualHTML(v) {
    if (!v) return '';
    var d = v.data || {};
    switch (v.type) {
      case 'badges': return '<div class="calc-row' + (d.length > 2 ? ' calc-row--3' : '') + '">' + d.map(function (x) { return '<div class="calc-badge"><span class="calc-badge__num">' + x.n + '</span><span class="calc-badge__lbl">' + esc(x.label) + '</span></div>'; }).join('') + '</div>';
      case 'wheel': return '<div class="calc-year-wheel">' + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<span class="calc-year-seg' + (n === d.current ? ' is-on' : '') + '">' + n + '</span>'; }).join('') + '</div>';
      case 'loshu': var pos = [4, 9, 2, 3, 5, 7, 8, 1, 6]; return '<div class="calc-loshu">' + pos.map(function (n) { var c = (d.count || {})[n] || 0; return '<span class="calc-loshu__cell' + (c ? ' is-filled' : ' is-empty') + '">' + (c ? String(n).repeat(c) : '·') + '</span>'; }).join('') + '</div>';
      case 'letters': return '<div class="calc-letters">' + (d.letters || []).map(function (l) { return '<span class="calc-letter">' + esc(l) + '</span>'; }).join('') + '</div>';
      case 'swatch': return '<div class="calc-swatch-big" style="background:' + esc(d.hex) + '"></div>';
      case 'dates': var arr = d.good || d.bad || []; var cls = d.good ? 'is-good' : 'is-bad'; return '<div class="calc-cal">' + arr.map(function (x) { return '<span class="calc-cal__d ' + cls + '">' + x + '</span>'; }).join('') + '</div>';
      case 'verdict': var tone = d.tone === 'good' ? 'is-good' : d.tone === 'bad' ? 'is-bad' : d.tone === 'mid' ? 'is-mid' : (d.verdict === 'Friendly' ? 'is-good' : d.verdict === 'Avoid' ? 'is-bad' : 'is-mid'); return '<div class="calc-verdict ' + tone + '">' + esc(d.verdict) + '</div>';
      case 'bead': return '<div class="calc-bead"><span class="calc-bead__ct">' + d.mukhi + '</span><span class="calc-bead__lbl">Mukhi</span></div>';
      case 'flames': return '<div class="calc-flames">' + 'FLAMES'.split('').map(function (c) { return '<span class="calc-flames__l' + (d.word && d.word[0] === c ? ' is-on' : '') + '">' + c + '</span>'; }).join('') + '</div>';
      case 'meter': return '<div class="calc-meter"><div class="calc-meter__track"><div class="calc-meter__fill" style="width:' + d.pct + '%"></div></div><span class="calc-meter__val">' + d.pct + '%</span></div>';
      case 'timeline': return '<div class="calc-tl">' + (d.periods || []).map(function (p) { return '<span class="calc-tl__seg' + (p.current ? ' is-on' : '') + '"><b>' + esc(p.lord) + '</b><small>' + p.from + '</small></span>'; }).join('') + '</div>';
      case 'score': var pctv = Math.round((d.score / d.max) * 100); return '<div class="calc-score"><div class="calc-score__dial" style="--p:' + pctv + '"><span>' + d.score + '<small>/' + d.max + '</small></span></div></div>';
      case 'chart': return chartHTML(d);
      default: return '';
    }
  }
  function chartHTML(d) {
    var byHouse = {}; var lag = d.lagna || 0;
    var ABBR = { Sun: 'Su', Moon: 'Mo', Mars: 'Ma', Mercury: 'Me', Jupiter: 'Ju', Venus: 'Ve', Saturn: 'Sa', Rahu: 'Ra', Ketu: 'Ke' };
    Object.keys(d.planets || {}).forEach(function (k) { if (ABBR[k]) { var h = ((d.planets[k] - lag) + 12) % 12; (byHouse[h] = byHouse[h] || []).push(ABBR[k]); } });
    var cells = '';
    for (var h = 0; h < 12; h++) { cells += '<div class="calc-chart__cell"><span class="calc-chart__h">' + (h + 1) + '</span><span class="calc-chart__p">' + ((byHouse[h] || []).join(' ')) + '</span></div>'; }
    return '<div class="calc-chart"><div class="calc-chart__lagna">Lagna: ' + esc(RASHIS[lag]) + '</div><div class="calc-chart__grid">' + cells + '</div></div>';
  }

  function actionsHTML(mode) {
    return '<div class="calc-actions">' +
      '<button class="calc-action" type="button" data-calc-restart>Calculate Again</button>' +
      (mode === 'overlay' ? '<button class="calc-action" type="button" data-calc-close2>Close</button>' : '') +
      '<a class="calc-action calc-action--primary" href="/pages/reports">Get full report</a>' +
    '</div>';
  }

  function renderResult(id, cfg, res, data, mount, mode) {
    var html = '<div class="calc-result">' +
      '<span class="calc-result__eyebrow">Your result</span>' +
      '<h3 class="calc-result__headline">' + esc(res.headline) + '</h3>' +
      (res.visual ? '<div class="calc-result__visual">' + visualHTML(res.visual) + '</div>' : '') +
      (res.overview ? '<p class="calc-result__text">' + esc(res.overview) + '</p>' : '') +
      metricsHTML(res.metrics) +
      (res.meta && res.meta.approx ? '<p class="calc-approx">Approximate — add your exact birth time for a sharper result.</p>' : '') +
      (res.disclaimer ? '<p class="calc-disclaimer">' + esc(res.disclaimer) + '</p>' : '') +
      actionsHTML(mode) + '</div>';
    mount.innerHTML = html;
    bindActions(id, cfg, mount, mode);
  }

  function renderError(id, cfg, error, data, mount, mode) {
    // network/blocked → graceful lead-capture fallback
    if (error === 'network' || !error) {
      mount.innerHTML = '<div class="calc-result calc-result--lead">' +
        '<span class="calc-result__check">✓</span>' +
        '<h3 class="calc-result__headline">Your reading is being prepared</h3>' +
        '<p class="calc-result__text">Thanks! ' + esc(cfg.name) + ' needs a precise chart calculation. We\'ll send your personalised result to your WhatsApp &amp; email shortly.</p>' +
        actionsHTML(mode) + '</div>';
      captureLead(id, cfg, data);
    } else {
      mount.innerHTML = '<div class="calc-result">' +
        '<h3 class="calc-result__headline" style="font-size:1.3rem">' + esc(error) + '</h3>' +
        '<div class="calc-actions"><button class="calc-action calc-action--primary" type="button" data-calc-restart>Try Again</button></div></div>';
    }
    bindActions(id, cfg, mount, mode);
  }

  function bindActions(id, cfg, mount, mode) {
    var r = mount.querySelector('[data-calc-restart]');
    if (r) r.addEventListener('click', function () { renderForm(id, cfg, mount, mode); if (mode === 'inline') mount.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    var c = mount.querySelector('[data-calc-close2]');
    if (c) c.addEventListener('click', closeOverlay);
  }

  /* best-effort lead capture to Shopify contact form */
  function captureLead(id, cfg, data) {
    try {
      var body = new URLSearchParams();
      body.set('form_type', 'contact'); body.set('utf8', '✓');
      body.set('contact[name]', data.name || ''); body.set('contact[phone]', data.phone || '');
      body.set('contact[body]', 'Calculator: ' + cfg.name + ' | DOB: ' + (data.dob || '') + (data.tob ? ' ' + data.tob : '') + (data.place ? ' | ' + data.place : ''));
      body.set('contact[tags]', 'calculator-lead,' + id);
      fetch('/contact', { method: 'POST', body: body, headers: { Accept: 'text/html' } }).catch(function () {});
    } catch (e) {}
  }

  /* ---------------- inline mount ---------------- */
  function initInline(scope) {
    (scope || document).querySelectorAll('[data-calc-inline]').forEach(function (el) {
      if (el.dataset.calcBound) return; el.dataset.calcBound = '1';
      var id = el.getAttribute('data-calc-inline'); var cfg = CALCS[id]; if (!cfg) return;
      renderForm(id, cfg, el, 'inline');
    });
  }

  /* ---------------- overlay ---------------- */
  var overlay, lastFocus;
  function buildOverlay() {
    if (overlay) return overlay;
    overlay = document.createElement('div'); overlay.className = 'calc-overlay'; overlay.setAttribute('hidden', '');
    overlay.innerHTML = '<div class="calc-overlay__backdrop" data-calc-close></div>' +
      '<div class="calc-modal" role="dialog" aria-modal="true" aria-labelledby="calc-title">' +
        '<button class="calc-modal__close" type="button" data-calc-close aria-label="Close">&times;</button>' +
        '<div class="calc-modal__head"><div><h2 class="calc-modal__title" id="calc-title" data-calc-name></h2><p class="calc-modal__sub" data-calc-sub></p></div></div>' +
        '<div class="calc-modal__body" data-calc-body></div></div>';
    document.body.appendChild(overlay);
    overlay.querySelectorAll('[data-calc-close]').forEach(function (el) { el.addEventListener('click', closeOverlay); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !overlay.hasAttribute('hidden')) closeOverlay(); });
    return overlay;
  }
  function closeOverlay() { if (!overlay) return; overlay.setAttribute('hidden', ''); document.body.classList.remove('calc-open'); if (lastFocus && lastFocus.focus) lastFocus.focus(); }
  function openCalc(id, meta) {
    var cfg = CALCS[id]; if (!cfg) return; lastFocus = document.activeElement; buildOverlay();
    overlay.querySelector('[data-calc-name]').textContent = (meta && meta.title) || cfg.name;
    overlay.querySelector('[data-calc-sub]').textContent = (meta && meta.desc) || '';
    overlay.querySelector('.calc-modal').style.setProperty('--calc-accent', (meta && meta.accent) || '#86220f');
    renderForm(id, cfg, overlay.querySelector('[data-calc-body]'), 'overlay');
    overlay.removeAttribute('hidden'); document.body.classList.add('calc-open');
    var f = overlay.querySelector('input'); if (f) setTimeout(function () { f.focus(); }, 60);
  }
  function initTiles(scope) {
    (scope || document).querySelectorAll('[data-calc]').forEach(function (tile) {
      if (tile.dataset.calcBound) return; tile.dataset.calcBound = '1';
      tile.addEventListener('click', function (e) { e.preventDefault(); openCalc(tile.getAttribute('data-calc'), { title: tile.getAttribute('data-calc-title'), desc: tile.getAttribute('data-calc-desc'), accent: tile.getAttribute('data-calc-accent') }); });
    });
  }

  function boot(scope) { initInline(scope); initTiles(scope); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot(document); });
  else boot(document);
  document.addEventListener('shopify:section:load', function (e) { boot(e.target); });
  window.HopeCalc = { open: openCalc, init: boot };
})();
