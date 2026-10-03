/* =====================================================================
   numerology.js — pure numerology (isomorphic: Node require + browser global).
   Exports math helpers + a TOOLS map of shapers that each return the shared
   result contract: { headline, overview, metrics[], visual?, disclaimer? }.
   No UI, no I/O. Reused by the server API and the browser overlay.
   Source: classical Vedic/Chaldean numerology (Cheiro), Lo Shu magic square.
   ===================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HopeNumerology = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---- helpers ---- */
  function red(n, master) {
    n = Math.abs(parseInt(n, 10)) || 0;
    while (n > 9) { if (master && (n === 11 || n === 22 || n === 33)) break; n = String(n).split('').reduce(function (a, d) { return a + (+d); }, 0); }
    return n;
  }
  function digitsSum(s) { return String(s).replace(/\D/g, '').split('').reduce(function (a, d) { return a + (+d); }, 0); }
  function dayOf(dob) { return parseInt(String(dob).slice(8, 10), 10) || 0; }
  function monthOf(dob) { return parseInt(String(dob).slice(5, 7), 10) || 0; }
  function moolank(dob) { return red(dayOf(dob)); }
  function bhagyank(dob) { return red(digitsSum(dob)); }
  function firstName(s) { return String(s || '').trim().split(/\s+/)[0] || 'friend'; }

  var PLANET = { 1: 'Sun', 2: 'Moon', 3: 'Jupiter', 4: 'Rahu', 5: 'Mercury', 6: 'Venus', 7: 'Ketu', 8: 'Saturn', 9: 'Mars' };
  var COLOR = { 1: ['Orange', '#d98324'], 2: ['Pearl White', '#f3ede6'], 3: ['Yellow', '#e3b53a'], 4: ['Smoky Grey', '#8a8078'], 5: ['Green', '#3f7d5c'], 6: ['Soft Pink', '#e6a4b4'], 7: ['Sea Green', '#5aa9a3'], 8: ['Deep Blue', '#2f3b6b'], 9: ['Red', '#b0342b'] };
  var UNLUCKY = { 1: ['Black', '#222'], 2: ['Dark Red', '#5b1a1a'], 3: ['Black', '#222'], 4: ['Bright Red', '#c0392b'], 5: ['Deep Brown', '#4a352b'], 6: ['Black', '#222'], 7: ['Dark Blue', '#1c2540'], 8: ['Yellow', '#e3b53a'], 9: ['Black', '#222'] };
  var DAY = { 1: 'Sunday', 2: 'Monday', 3: 'Thursday', 4: 'Sunday', 5: 'Wednesday', 6: 'Friday', 7: 'Monday', 8: 'Saturday', 9: 'Tuesday' };
  var FRIEND = { 1: [1, 3, 5, 9], 2: [2, 7, 1, 5], 3: [3, 6, 9, 1], 4: [4, 1, 8, 5], 5: [5, 1, 6, 9], 6: [6, 3, 9, 5], 7: [7, 2, 1, 4], 8: [8, 4, 6, 1], 9: [9, 3, 6, 1] };
  var TRAIT = { 1: 'leadership, drive and independence', 2: 'sensitivity, intuition and harmony', 3: 'creativity, optimism and expression', 4: 'discipline, structure and reliability', 5: 'adaptability, freedom and quick thinking', 6: 'warmth, responsibility and care', 7: 'depth, analysis and a spiritual streak', 8: 'ambition, resilience and mastery', 9: 'courage, compassion and energy' };
  var CHALD = { A: 1, I: 1, J: 1, Q: 1, Y: 1, B: 2, K: 2, R: 2, C: 3, G: 3, L: 3, S: 3, D: 4, M: 4, T: 4, E: 5, H: 5, N: 5, X: 5, U: 6, V: 6, W: 6, O: 7, Z: 7, F: 8, P: 8 };
  var VOWELS = 'AEIOU';

  function nameNumber(name, mode) {
    var sum = 0;
    String(name || '').toUpperCase().replace(/[A-Z]/g, function (c) {
      var isV = VOWELS.indexOf(c) !== -1;
      if (mode === 'vowels' && !isV) return c;
      if (mode === 'consonants' && isV) return c;
      sum += CHALD[c] || 0; return c;
    });
    return red(sum, true);
  }
  function favLetters(num) { var out = [], want = num === 9 ? [3, 6, 1] : [num]; for (var L in CHALD) { if (want.indexOf(CHALD[L]) !== -1) out.push(L); } return out.sort(); }

  /* ---- tool shapers: data -> result contract ---- */
  var TOOLS = {
    numerology: function (d) {
      var m = moolank(d.dob), b = bhagyank(d.dob);
      return { headline: 'Moolank ' + m + ' · Bhagyank ' + b,
        overview: firstName(d.name) + ', your nature runs on ' + TRAIT[m] + '; your life direction is shaped by ' + TRAIT[b] + '.',
        metrics: [{ label: 'Psychic (Moolank)', value: m + ' · ' + PLANET[m] }, { label: 'Destiny (Bhagyank)', value: b + ' · ' + PLANET[b] }, { label: 'Lucky colour', value: COLOR[m][0] }, { label: 'Lucky day', value: DAY[m] }],
        visual: { type: 'badges', data: [{ n: m, label: 'Moolank' }, { n: b, label: 'Bhagyank' }] } };
    },
    destiny: function (d) { var b = bhagyank(d.dob);
      return { headline: 'Destiny Number ' + b, overview: 'Ruled by ' + PLANET[b] + '. Your life purpose is coloured by ' + TRAIT[b] + '.',
        metrics: [{ label: 'Ruling planet', value: PLANET[b] }, { label: 'Lucky day', value: DAY[b] }], visual: { type: 'badges', data: [{ n: b, label: 'Destiny' }] } }; },
    personalYear: function (d) {
      var y = d.year ? parseInt(d.year, 10) : new Date().getFullYear();
      var py = red(red(dayOf(d.dob)) + red(monthOf(d.dob)) + red(digitsSum(String(y))));
      var TH = { 1: 'fresh starts and bold moves', 2: 'patience and partnership', 3: 'creativity and self-expression', 4: 'building foundations', 5: 'change, travel and freedom', 6: 'home, love and responsibility', 7: 'reflection and inner growth', 8: 'ambition, money and recognition', 9: 'completion and release' };
      return { headline: y + ' · Personal Year ' + py, overview: 'A year of ' + TH[py] + '. Plan with this energy, not against it.',
        metrics: [{ label: 'Year', value: String(y) }, { label: 'Cycle position', value: py + ' of 9' }], visual: { type: 'wheel', data: { current: py } } };
    },
    loShu: function (d) {
      var digs = String(d.dob).replace(/\D/g, '').split('').filter(function (x) { return x !== '0'; });
      var count = {}; digs.forEach(function (x) { count[x] = (count[x] || 0) + 1; });
      var present = [], missing = []; for (var i = 1; i <= 9; i++) { (count[i] ? present : missing).push(i); }
      return { headline: 'Your Lo Shu Grid', overview: 'Present numbers are natural strengths; missing ones are qualities worth developing.',
        metrics: [{ label: 'Present', value: present.join(', ') || 'none' }, { label: 'Missing', value: missing.join(', ') || 'none' }],
        visual: { type: 'loshu', data: { count: count } } };
    },
    nameNumerology: function (d) {
      var dst = nameNumber(d.name, 'all'), soul = nameNumber(d.name, 'vowels'), per = nameNumber(d.name, 'consonants'), m = moolank(d.dob);
      var harmon = FRIEND[m].indexOf(red(dst)) !== -1;
      return { headline: 'Destiny ' + dst + ' · Soul ' + soul + ' · Personality ' + per,
        overview: harmon ? 'Your name harmonises well with your birth number ' + m + '.' : 'Your name and birth number ' + m + ' pull differently — a small spelling tweak could balance them.',
        metrics: [{ label: 'Destiny', value: String(dst) }, { label: 'Soul Urge', value: String(soul) }, { label: 'Personality', value: String(per) }],
        visual: { type: 'badges', data: [{ n: dst, label: 'Destiny' }, { n: soul, label: 'Soul' }, { n: per, label: 'Persona' }] } };
    },
    favAlphabet: function (d) {
      var m = moolank(d.dob);
      return { headline: 'Your Favourable Letters', overview: 'Names and choices starting with these letters vibrate in harmony with your Moolank ' + m + ' (' + PLANET[m] + ').',
        metrics: [{ label: 'Numbers', value: FRIEND[m].join(', ') }, { label: 'Day', value: DAY[m] }, { label: 'Colour', value: COLOR[m][0] }],
        visual: { type: 'letters', data: { letters: favLetters(m) } } };
    },
    luckyColor: function (d) { var m = moolank(d.dob), c = COLOR[m];
      return { headline: 'Lucky Colour: ' + c[0], overview: 'Ruled by ' + PLANET[m] + '. Wear it on important days to feel more aligned.',
        metrics: [{ label: 'Ruling planet', value: PLANET[m] }], visual: { type: 'swatch', data: { name: c[0], hex: c[1] } } }; },
    unluckyColor: function (d) { var m = moolank(d.dob), c = UNLUCKY[m];
      return { headline: 'Go Easy On: ' + c[0], overview: 'Sits out of tune with your Moolank ' + m + '. Lean on ' + COLOR[m][0] + ' instead on big days.',
        metrics: [{ label: 'Lucky instead', value: COLOR[m][0] }], visual: { type: 'swatch', data: { name: c[0], hex: c[1] } } }; },
    luckyDates: function (d) { var m = moolank(d.dob), b = bhagyank(d.dob), set = {}; FRIEND[m].concat(FRIEND[b]).forEach(function (x) { set[x] = 1; });
      var dates = []; for (var i = 1; i <= 31; i++) { if (set[red(i)]) dates.push(i); }
      return { headline: 'Your Favourable Dates', overview: 'These dates each month favour launches, signings and big conversations.',
        metrics: [{ label: 'Best dates', value: dates.slice(0, 8).join(', ') + '…' }], visual: { type: 'dates', data: { good: dates } } }; },
    unluckyDates: function (d) { var m = moolank(d.dob), b = bhagyank(d.dob), fr = {}; FRIEND[m].concat(FRIEND[b]).forEach(function (x) { fr[x] = 1; });
      var dates = []; for (var i = 1; i <= 31; i++) { if (!fr[red(i)]) dates.push(i); }
      return { headline: 'Dates to Take It Slow', overview: 'Go easy on big decisions on these dates; shift the important stuff to your lucky dates.',
        metrics: [{ label: 'Caution dates', value: dates.slice(0, 8).join(', ') + '…' }], visual: { type: 'dates', data: { bad: dates } } }; },
    vehicle: function (d) { var n = red(digitsSum(d.vehicle)), m = moolank(d.dob), b = bhagyank(d.dob);
      var friendly = FRIEND[m].indexOf(n) !== -1 || FRIEND[b].indexOf(n) !== -1, neutral = !friendly && (n === m || n === b);
      var v = friendly ? 'Friendly' : neutral ? 'Neutral' : 'Avoid';
      return { headline: 'Vehicle Number ' + n + ' — ' + v, overview: friendly ? 'A supportive number for smooth journeys.' : neutral ? 'Workable — no strong pull.' : 'Consider a plate reducing to ' + FRIEND[m].slice(0, 3).join(', ') + '.',
        metrics: [{ label: 'Plate reduces to', value: String(n) }], visual: { type: 'verdict', data: { verdict: v } } }; },
    rudraksha: function (d) { var n = red(dayOf(d.dob)) || 1;
      var MUKHI = { 1: ['1 Mukhi', 'Sun', 'clarity & leadership'], 2: ['2 Mukhi', 'Moon', 'calm & relationships'], 3: ['3 Mukhi', 'Mars', 'confidence'], 4: ['4 Mukhi', 'Mercury', 'communication & learning'], 5: ['5 Mukhi', 'Jupiter', 'health & wisdom'], 6: ['6 Mukhi', 'Venus', 'love & charisma'], 7: ['7 Mukhi', 'Saturn', 'prosperity'], 8: ['8 Mukhi', 'Ketu', 'removing obstacles'], 9: ['9 Mukhi', 'Durga', 'courage & protection'] };
      var mk = MUKHI[n];
      return { headline: mk[0] + ' Rudraksha', overview: 'Ruled by ' + mk[1] + ', traditionally worn for ' + mk[2] + '. Start on ' + DAY[n] + ' after a simple cleansing.',
        metrics: [{ label: 'Ruling', value: mk[1] }, { label: 'Start day', value: DAY[n] }], visual: { type: 'bead', data: { mukhi: n } }, disclaimer: 'Buy genuine, tested beads from a trusted source.' }; },
    flames: function (d) {
      var a = String(d.name || '').toLowerCase().replace(/[^a-z]/g, ''), b = String(d.partner || '').toLowerCase().replace(/[^a-z]/g, '');
      var A = a.split(''), B = b.split('');
      for (var i = 0; i < A.length; i++) { var j = B.indexOf(A[i]); if (j !== -1 && A[i]) { B[j] = ''; A[i] = ''; } }
      var count = (A.join('') + B.join('')).replace(/[^a-z]/g, '').length || 1;
      var arr = ['Friends', 'Lovers', 'Affection', 'Marriage', 'Enemies', 'Siblings'], idx = 0;
      while (arr.length > 1) { idx = (idx + count - 1) % arr.length; arr.splice(idx, 1); }
      var DESC = { Friends: 'a warm, easy friendship', Lovers: 'a spark of romance', Affection: 'genuine fondness', Marriage: 'long-term potential', Enemies: 'friendly rivalry', Siblings: 'a protective bond' };
      return { headline: arr[0] + '!', overview: firstName(d.name) + ' & ' + firstName(d.partner) + ' → ' + DESC[arr[0]] + '.',
        metrics: [], visual: { type: 'flames', data: { word: arr[0] } }, disclaimer: 'A fun name game — not a real compatibility reading.' };
    },
    love: function (d) {
      var combo = (String(d.name || '') + String(d.partner || '')).toLowerCase().replace(/[^a-z]/g, '');
      var counts = 'loves'.split('').map(function (ch) { return (combo.match(new RegExp(ch, 'g')) || []).length; });
      var s = counts.join(''); while (s.length > 2) { var next = ''; for (var i = 0; i < s.length - 1; i++) { next += ((+s[i]) + (+s[i + 1])); } s = next; }
      var pct = Math.max(35, Math.min(99, parseInt(s, 10) || 72));
      var band = pct >= 80 ? 'a beautifully strong connection' : pct >= 60 ? 'a warm, promising match' : pct >= 45 ? 'real potential worth nurturing' : 'a gentle spark that needs patience';
      return { headline: pct + '% Match', overview: firstName(d.name) + ' & ' + firstName(d.partner) + ' share ' + band + '. The rest is what you build together.',
        metrics: [], visual: { type: 'meter', data: { pct: pct } }, disclaimer: 'For fun — compatibility is a starting point, not a verdict.' };
    }
  };

  return { red: red, moolank: moolank, bhagyank: bhagyank, nameNumber: nameNumber, TOOLS: TOOLS, PLANET: PLANET, COLOR: COLOR };
}));
