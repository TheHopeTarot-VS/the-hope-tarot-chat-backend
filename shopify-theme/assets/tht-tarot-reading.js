/* ==========================================================================
   The Hope Tarot - One Free Question reading flow
   Runtime values supplied by the section's application/json configuration.
   ========================================================================== */
(function () {
  'use strict';
  if (window.THTTarotReading && typeof window.THTTarotReading.boot === 'function') {
    window.THTTarotReading.boot(document);
    return;
  }
  function readConfig(sectionId) {
    var node = document.getElementById('tarot-reading-config-' + sectionId);
    if (!node) throw new Error('Missing tarot reading configuration for section ' + sectionId);
    return JSON.parse(node.textContent);
  }
  function initParticles(root) {
    var c = root.querySelector('[data-tht-stars]');
    if (!c || c.childElementCount) return;
    for (var i = 0; i < 20; i++) {
      var s = document.createElement('span');
      s.style.cssText = [
        'left:' + (Math.random()*100) + '%',
        'top:' + (Math.random()*100) + '%',
        'animation-delay:' + (Math.random()*6) + 's',
        'animation-duration:' + (5 + Math.random()*4) + 's'
      ].join(';');
      c.appendChild(s);
    }
  }
  function initSection(root) {
    if (!root || root.dataset.thtReadingInitialized === 'true') return;
    var config = readConfig(root.dataset.sectionId);
    initParticles(root);
    /* ── FULL 77-CARD DECK (Death removed) ─────────────────────── */
      var DECK = [
        {n:"The Fool",i:"m00.jpg"},{n:"The Magician",i:"m01.jpg"},{n:"The High Priestess",i:"m02.jpg"},
        {n:"The Empress",i:"m03.jpg"},{n:"The Emperor",i:"m04.jpg"},{n:"The Hierophant",i:"m05.jpg"},
        {n:"The Lovers",i:"m06.jpg"},{n:"The Chariot",i:"m07.jpg"},{n:"Strength",i:"m08.jpg"},
        {n:"The Hermit",i:"m09.jpg"},{n:"Wheel of Fortune",i:"m10.jpg"},{n:"Justice",i:"m11.jpg"},
        {n:"The Hanged Man",i:"m12.jpg"},{n:"Temperance",i:"m14.jpg"},
        {n:"The Devil",i:"m15.jpg"},{n:"The Tower",i:"m16.jpg"},{n:"The Star",i:"m17.jpg"},
        {n:"The Moon",i:"m18.jpg"},{n:"The Sun",i:"m19.jpg"},{n:"Judgement",i:"m20.jpg"},
        {n:"The World",i:"m21.jpg"},
        {n:"Ace of Cups",i:"c01.jpg"},{n:"Two of Cups",i:"c02.jpg"},{n:"Three of Cups",i:"c03.jpg"},
        {n:"Four of Cups",i:"c04.jpg"},{n:"Five of Cups",i:"c05.jpg"},{n:"Six of Cups",i:"c06.jpg"},
        {n:"Seven of Cups",i:"c07.jpg"},{n:"Eight of Cups",i:"c08.jpg"},{n:"Nine of Cups",i:"c09.jpg"},
        {n:"Ten of Cups",i:"c10.jpg"},{n:"Page of Cups",i:"c11.jpg"},{n:"Knight of Cups",i:"c12.jpg"},
        {n:"Queen of Cups",i:"c13.jpg"},{n:"King of Cups",i:"c14.jpg"},
        {n:"Ace of Swords",i:"s01.jpg"},{n:"Two of Swords",i:"s02.jpg"},{n:"Three of Swords",i:"s03.jpg"},
        {n:"Four of Swords",i:"s04.jpg"},{n:"Five of Swords",i:"s05.jpg"},{n:"Six of Swords",i:"s06.jpg"},
        {n:"Seven of Swords",i:"s07.jpg"},{n:"Eight of Swords",i:"s08.jpg"},{n:"Nine of Swords",i:"s09.jpg"},
        {n:"Ten of Swords",i:"s10.jpg"},{n:"Page of Swords",i:"s11.jpg"},{n:"Knight of Swords",i:"s12.jpg"},
        {n:"Queen of Swords",i:"s13.jpg"},{n:"King of Swords",i:"s14.jpg"},
        {n:"Ace of Wands",i:"w01.jpg"},{n:"Two of Wands",i:"w02.jpg"},{n:"Three of Wands",i:"w03.jpg"},
        {n:"Four of Wands",i:"w04.jpg"},{n:"Five of Wands",i:"w05.jpg"},{n:"Six of Wands",i:"w06.jpg"},
        {n:"Seven of Wands",i:"w07.jpg"},{n:"Eight of Wands",i:"w08.jpg"},{n:"Nine of Wands",i:"w09.jpg"},
        {n:"Ten of Wands",i:"w10.jpg"},{n:"Page of Wands",i:"w11.jpg"},{n:"Knight of Wands",i:"w12.jpg"},
        {n:"Queen of Wands",i:"w13.jpg"},{n:"King of Wands",i:"w14.jpg"},
        {n:"Ace of Pentacles",i:"p01.jpg"},{n:"Two of Pentacles",i:"p02.jpg"},{n:"Three of Pentacles",i:"p03.jpg"},
        {n:"Four of Pentacles",i:"p04.jpg"},{n:"Five of Pentacles",i:"p05.jpg"},{n:"Six of Pentacles",i:"p06.jpg"},
        {n:"Seven of Pentacles",i:"p07.jpg"},{n:"Eight of Pentacles",i:"p08.jpg"},{n:"Nine of Pentacles",i:"p09.jpg"},
        {n:"Ten of Pentacles",i:"p10.jpg"},{n:"Page of Pentacles",i:"p11.jpg"},{n:"Knight of Pentacles",i:"p12.jpg"},
        {n:"Queen of Pentacles",i:"p13.jpg"},{n:"King of Pentacles",i:"p14.jpg"}
      ];
      /* Card images are Shopify assets named tarot-{img}. */
      var CARD_IMG_PREFIX = 'tarot-';
      function cardImgUrl(filename) {
        return config.cardAssetBase + CARD_IMG_PREFIX + filename;
      }
      var VISUAL = 21;
      var sid = String(config.sectionId);
      /* Business WhatsApp number the pre-filled form is sent to (digits only). Set
         in the theme editor; if blank, wa.me opens with no recipient pre-selected. */
      var BUSINESS_WA = String(config.businessWhatsApp || '').replace(/\D/g, '');
      /* ── DOM refs ──────────────────────────────────────────────── */
      var screens = document.querySelectorAll('#tht-reading-' + sid + ' .tr-screen');
      var form    = document.getElementById('tr-form-' + sid);
      var deckEl  = document.getElementById('tr-deck-' + sid);
      var dotsEl  = document.getElementById('tr-dots-' + sid);
      var heading = document.getElementById('tr-cards-heading-' + sid);
      var status  = document.getElementById('tr-cards-status-' + sid);
      var modeTog = document.getElementById('tr-mode-toggle-' + sid);
      var numPanel = document.getElementById('tr-number-panel-' + sid);
      var posLabels = document.getElementById('tr-pos-labels-' + sid);
      if (!form || !deckEl || !dotsEl || !heading || !status || !modeTog || !numPanel || !posLabels) {
        throw new Error('Tarot reading markup is incomplete for section ' + sid);
      }
      root.dataset.thtReadingInitialized = 'true';
      /* ── STATE ─────────────────────────────────────────────────── */
      var formData = {};
      var selectedCards = [];
      var selectedDeck = [];
      var isSpread = false;
      var isRevealed = false;
      var mode = 'visual';
      var queueNo = null;
      /* ── SCREEN NAVIGATION ─────────────────────────────────────── */
      function goTo(name) {
        screens.forEach(function(s) {
          s.classList.toggle('tr-screen--active', s.dataset.screen === name);
        });
        var splitLayout = document.getElementById('tr-cards-layout-' + sid);
        if (splitLayout) {
          splitLayout.classList.toggle('tr-split--active', name === 'cards' || name === 'preparing');
        }
        if (name === 'cards' && !isSpread) {
          setTimeout(spreadDeck, 300);
        }
        /* Carry the drawn cards onto the thank-you screen. Hooked here rather than
           at each goTo('final') call site so every path shows them. */
        if (name === 'final') renderFinalCards();
      }
      /* ── FINAL SCREEN: the cards the visitor drew ─────────────── */
      /* Names come from the hardcoded DECK, never from user input. */
      function renderFinalCards() {
        var wrap = document.getElementById('tr-final-cards-' + sid);
        if (!wrap || !selectedDeck.length) return;
        wrap.innerHTML = selectedDeck.map(function(d, i) {
          return '<figure class="tr-fc-item">'
            +      '<img class="tr-fc-img" src="' + cardImgUrl(d.img) + '" alt="' + d.name + '" loading="lazy">'
            +      '<figcaption class="tr-fc-cap">'
            +        '<span class="tr-fc-name">' + d.name + '</span>'
            +      '</figcaption>'
            +    '</figure>';
        }).join('');
        wrap.hidden = false;
      }
      /* ── SCREEN 1: INTAKE FORM ─────────────────────────────────── */
      // Future suggested-question control. Its configuration is retained for the
      // planned implementation; with no rendered control this initializer exits.
      (function initSuggest() {
        var wrap = document.getElementById('tr-suggest-wrap-' + sid);
        if (!wrap) return;
        var trigger = document.getElementById('tr-suggest-trigger-' + sid);
        var menu = document.getElementById('tr-suggest-menu-' + sid);
        var textEl = trigger.querySelector('.tr-select-text');
        var qInput = document.getElementById('tr-question-' + sid);
        var options = Array.prototype.slice.call(menu.querySelectorAll('.tr-suggest-option'));
        function isOpen() { return !menu.hidden; }
        function onDoc(e) { if (!wrap.contains(e.target)) close(); }
        function open() { menu.hidden = false; wrap.classList.add('tr-select--open'); trigger.setAttribute('aria-expanded', 'true'); document.addEventListener('click', onDoc, true); }
        function close() { menu.hidden = true; wrap.classList.remove('tr-select--open'); trigger.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', onDoc, true); }
        trigger.addEventListener('click', function () { isOpen() ? close() : open(); });
        trigger.addEventListener('keydown', function (e) {
          if (e.key === 'Escape') { close(); }
          else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); open(); }
        });
        options.forEach(function (opt) {
          opt.addEventListener('click', function () {
            qInput.value = opt.getAttribute('data-question');
            textEl.textContent = opt.textContent;
            textEl.classList.remove('tr-select-placeholder');
            close();
            qInput.focus();
          });
          opt.addEventListener('mousemove', function () {
            options.forEach(function (o) { o.classList.remove('tr-select-option--active'); });
            opt.classList.add('tr-select-option--active');
          });
        });
      })();
      /* ── Intake navigation + validation ────────────────────── */
      var trPhases = form.querySelectorAll('.tr-phase');
      var trSteps = form.querySelectorAll('#tr-steps-' + sid + ' .tr-step');
      var formStatus = document.getElementById('tr-form-status-' + sid);
      var currentPhase = 1;
      var FIELD_DEFS = [
        { id: 'tr-name',     label: 'Name',          phase: 1 },
        { id: 'tr-concern',  label: 'Concern',       phase: 1, trigger: 'tr-concern-trigger' },
        { id: 'tr-question', label: 'Your Question', phase: 1 },
        { id: 'tr-dob',      label: 'Date of Birth', phase: 1, trigger: 'tr-dobwheels' }
      ];
      function setFormStatus(msg) { if (formStatus) formStatus.textContent = msg || ''; }
      function showPhase(n) {
        n = Math.max(1, Math.min(trPhases.length || 1, n));
        currentPhase = n;
        trPhases.forEach(function (p) {
          var on = String(p.getAttribute('data-phase')) === String(n);
          p.hidden = !on;
          p.classList.toggle('is-active', on);
        });
        trSteps.forEach(function (s) {
          var step = Number(s.getAttribute('data-step'));
          s.classList.toggle('is-active', step === n);
          s.classList.toggle('is-done', step < n);
        });
        setFormStatus('');
        try { form.scrollIntoView({ block: 'nearest' }); } catch (e) {}
        try { form.dispatchEvent(new CustomEvent('tr:phaseshow', { detail: n })); } catch (e) {}
      }
      function flagError(def) {
        var el = document.getElementById(def.id + '-' + sid);
        var target = def.trigger ? document.getElementById(def.trigger + '-' + sid) : el;
        if (!target) return;
        target.classList.add('tr-input--error');
        var watch = el || target;
        watch.addEventListener('input', function h() { target.classList.remove('tr-input--error'); watch.removeEventListener('input', h); });
      }
      function validatePhase(n) {
        var missing = [];
        FIELD_DEFS.forEach(function (def) {
          if (def.phase !== n || def.optional) return;
          var el = document.getElementById(def.id + '-' + sid);
          var val = el ? String(el.value || '').trim() : '';
          if (!val) { missing.push(def.label); flagError(def); }
        });
        if (n === 1 && missing.indexOf('Date of Birth') === -1) {
          /* Guard the hidden ISO date produced by the visible DOB wheels. */
          var dobEl = document.getElementById('tr-dob-' + sid);
          var dv = dobEl ? dobEl.value : '';
          var parts = String(dv).split('-');
          var d = new Date(dv);
          if (parts[0].length !== 4 || isNaN(d.getTime()) || d.getFullYear() < 1920 || d > new Date()) {
            flagError(FIELD_DEFS[3]);
            setFormStatus('Please enter a valid date of birth.');
            return false;
          }
        }
        if (missing.length) { setFormStatus('Please fill in: ' + missing.join(', ')); return false; }
        return true;
      }
      form.querySelectorAll('[data-next]').forEach(function (btn) {
        btn.addEventListener('click', function () { if (validatePhase(currentPhase)) showPhase(currentPhase + 1); });
      });
      form.querySelectorAll('[data-back]').forEach(function (btn) {
        btn.addEventListener('click', function () { showPhase(currentPhase - 1); });
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!validatePhase(1)) return;
        var fd = new FormData(form);
        formData = {};
        fd.forEach(function (v, k) { formData[k] = v; });
        // Straight to the cards. The future review/confirm screen remains in the
        // section source but is intentionally bypassed in the current live flow.
        goTo('cards');
      });
      /* ── SCREEN 1.5: CONFIRM (kept for DOM compat, bypassed in normal flow) ── */
      (function () {
        var editBtn = document.getElementById('tr-edit-' + sid);
        if (editBtn) editBtn.addEventListener('click', function () { goTo('intake'); showPhase(1); });
      })();
      /* Phone: digits only, capped at 10 (the country code is chosen separately). */
      (function () {
        var loc = document.getElementById('tr-phone-' + sid);
        if (!loc) return;
        loc.addEventListener('input', function () {
          var d = loc.value.replace(/\D/g, '').slice(0, 10);
          if (loc.value !== d) loc.value = d;
        });
      })();
      (function () {
        var confirmedBtn = document.getElementById('tr-confirmed-' + sid);
        if (confirmedBtn) confirmedBtn.addEventListener('click', function () { goTo('cards'); });
      })();
      /* ── SCREEN 2-4: CARD DECK ────────────────────────────────── */
      // Build 21 visual cards
      for (var i = 0; i < VISUAL; i++) {
        var card = document.createElement('div');
        card.className = 'tr-card';
        card.style.setProperty('--i', i);
        card.dataset.deckIndex = i;
        var arcana = DECK[i];
        card.innerHTML =
          '<div class="tr-card-inner">' +
            '<div class="tr-card-back"></div>' +
            '<div class="tr-card-front">' +
              '<span class="tr-card-name">' + arcana.n + '</span>' +
            '</div>' +
          '</div>';
        (function(c) {
          c.addEventListener('click', function() { handleVisualClick(c); });
        })(card);
        deckEl.appendChild(card);
      }
      function spreadDeck() {
        isSpread = true;
        /* ── Fisher-Yates shuffle the visual card order ── */
        var cards = Array.from(deckEl.querySelectorAll('.tr-card'));
        for (var j = cards.length - 1; j > 0; j--) {
          var k = Math.floor(Math.random() * (j + 1));
          if (k !== j) deckEl.appendChild(cards[k]);
          cards = Array.from(deckEl.querySelectorAll('.tr-card'));
        }
        /* Re-assign --i for fan positions after shuffle */
        Array.from(deckEl.querySelectorAll('.tr-card')).forEach(function(c, idx) {
          c.style.setProperty('--i', idx);
        });
        deckEl.classList.add('tr-spread');
        heading.textContent = 'Select 3 Cards';
        status.textContent = 'Tap a card or choose by number';
        dotsEl.style.display = 'flex';
        modeTog.style.display = 'flex';
      }
      /* ── MODE TOGGLE ───────────────────────────────────────────── */
      modeTog.querySelectorAll('.tr-mode-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
          if (isRevealed) return;
          mode = this.dataset.mode;
          modeTog.querySelectorAll('.tr-mode-btn').forEach(function(b) {
            b.classList.toggle('tr-mode-btn--active', b.dataset.mode === mode);
          });
          if (mode === 'number') {
            numPanel.style.display = 'flex';
            deckEl.classList.add('tr-dimmed');
            status.textContent = 'Enter card numbers 1–77';
          } else {
            numPanel.style.display = 'none';
            deckEl.classList.remove('tr-dimmed');
            status.textContent = 'Selected: ' + selectedCards.length + ' / 3';
          }
        });
      });
      /* ── VISUAL SELECTION ──────────────────────────────────────── */
      function handleVisualClick(card) {
        if (!isSpread || isRevealed || mode !== 'visual') return;
        if (card.classList.contains('tr-selected')) {
          card.classList.remove('tr-selected');
          selectedCards = selectedCards.filter(function(c) { return c !== card; });
          updateVisual();
        } else if (selectedCards.length < 3) {
          card.classList.add('tr-selected');
          selectedCards.push(card);
          updateVisual();
          if (selectedCards.length === 3) {
            selectedDeck = selectedCards.map(function(c) {
              var idx = parseInt(c.dataset.deckIndex, 10);
              return { deckIndex: idx, name: DECK[idx].n, img: DECK[idx].i };
            });
            setTimeout(triggerReveal, 400);
          }
        }
      }
      function updateVisual() {
        status.textContent = selectedCards.length < 3
          ? 'Selected: ' + selectedCards.length + ' / 3'
          : 'Revealing…';
        updateDots(selectedCards.length);
      }
      function updateDots(n) {
        dotsEl.querySelectorAll('.tr-dot').forEach(function(d, i) {
          d.classList.toggle('tr-dot--filled', i < n);
        });
      }
      /* ── SUBMIT BUTTON (shown after the cards are revealed) ─────── */
      var submitBtn = document.getElementById('tr-submit-btn-' + sid);
      if (submitBtn) submitBtn.addEventListener('click', handleSubmit);
      /* ── NUMBER SELECTION ──────────────────────────────────────── */
      var numInputs = numPanel.querySelectorAll('.tr-num-input');
      var nameSpans = numPanel.querySelectorAll('.tr-num-name');
      var numSubmit = numPanel.querySelector('.tr-num-submit');
      numInputs.forEach(function(inp, i) {
        inp.addEventListener('input', function() {
          var v = parseInt(inp.value, 10);
          inp.classList.remove('tr-num-error');
          /* Don't show card names — keep it a surprise */
          if (v >= 1 && v <= 77) {
            nameSpans[i].textContent = '✓';
            nameSpans[i].classList.add('tr-num-name--active');
          } else {
            nameSpans[i].textContent = '—';
            nameSpans[i].classList.remove('tr-num-name--active');
          }
          validateNums();
        });
        inp.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (i < 2) numInputs[i + 1].focus();
            else if (!numSubmit.disabled) numSubmit.click();
          }
        });
      });
      function validateNums() {
        var vals = []; var allOk = true;
        numInputs.forEach(function(inp) {
          var v = parseInt(inp.value, 10);
          vals.push(v);
          if (isNaN(v) || v < 1 || v > 77) allOk = false;
        });
        var unique = new Set(vals.filter(function(v) { return !isNaN(v); }));
        var noDupes = unique.size === vals.filter(function(v) { return !isNaN(v); }).length;
        numSubmit.disabled = !(allOk && noDupes);
        if (allOk && !noDupes) status.textContent = 'Each card must be different';
      }
      numSubmit.addEventListener('click', function() {
        var vals = [];
        numInputs.forEach(function(inp) { vals.push(parseInt(inp.value, 10)); });
        if (new Set(vals).size !== 3) return;
        selectedDeck = vals.map(function(v) {
          return { deckIndex: v - 1, name: DECK[v - 1].n, img: DECK[v - 1].i };
        });
        numPanel.style.display = 'none';
        modeTog.style.display = 'none';
        deckEl.classList.remove('tr-dimmed');
        var allCards = Array.from(deckEl.querySelectorAll('.tr-card'));
        var shuffled = allCards.sort(function() { return Math.random() - 0.5; }).slice(0, 3);
        selectedCards = shuffled;
        shuffled.forEach(function(c) { c.classList.add('tr-selected'); });
        updateDots(3);
        setTimeout(triggerReveal, 300);
      });
      /* ── ROTATING LOADING MESSAGES ────────────────────────────── */
      var ROTATING_MESSAGES = [
        "Drawing your tarot cards...",
        "Using the Rider–Waite–Smith Tarot—the world's most widely recognized tarot deck.",
        "Interpreting the symbolism unique to your reading...",
        "Looking for the messages most relevant to your question...",
        "Almost ready. Your personalized tarot guidance is being prepared."
      ];
      var rotationTimer = null;
      var currentRotationIndex = 0;
      function startMessageRotation() {
        currentRotationIndex = 0;
        updateRotationUI(0);
        if (rotationTimer) clearInterval(rotationTimer);
        rotationTimer = setInterval(function() {
          currentRotationIndex++;
          if (currentRotationIndex < ROTATING_MESSAGES.length) {
            updateRotationUI(currentRotationIndex);
          } else {
            clearInterval(rotationTimer);
            setTimeout(function() {
              goTo('final');
            }, 600);
          }
        }, 2800);
      }
      function updateRotationUI(idx) {
        var msg = ROTATING_MESSAGES[idx];
        var stepText = 'Step ' + (idx + 1) + ' of ' + ROTATING_MESSAGES.length;
        var progressPct = Math.round(((idx + 1) / ROTATING_MESSAGES.length) * 100) + '%';
    // Right Preparing Screen
        var rightText = document.getElementById('tr-prep-msg-' + sid);
        var rightStep = document.getElementById('tr-prep-step-' + sid);
        var rightProg = document.getElementById('tr-prep-progress-' + sid);
        if (rightText) {
          rightText.style.opacity = '0';
          rightText.style.transform = 'translateY(6px)';
          setTimeout(function() {
            rightText.textContent = msg;
            rightText.style.opacity = '1';
            rightText.style.transform = 'translateY(0)';
          }, 200);
        }
        if (rightStep) rightStep.textContent = stepText;
        if (rightProg) rightProg.style.width = progressPct;
      }
      /* ── REVEAL ────────────────────────────────────────────────── */
      function triggerReveal() {
        isRevealed = true;
        heading.textContent = 'Your Reading';
        status.textContent = 'The cards are revealing…';
        modeTog.style.display = 'none';
        numPanel.style.display = 'none';
        dotsEl.style.display = 'none';
        deckEl.classList.add('tr-reveal-phase');
        selectedCards.forEach(function(card, index) {
          card.style.setProperty('--slot', index - 1);
        });
        setTimeout(function() {
          selectedCards.forEach(function(card, index) {
            var data = selectedDeck[index];
            var front = card.querySelector('.tr-card-front');
            /* Show real card image from Shopify CDN */
            front.innerHTML = '<img class="tr-card-img" src="' + cardImgUrl(data.img) + '" alt="' + data.name + '">';
            card.classList.add('tr-flipped');
          });
          status.textContent = '';
          posLabels.classList.add('tr-pos-visible');
          setTimeout(function() {
            posLabels.querySelectorAll('.tr-pos-lbl').forEach(function(l) { l.classList.add('tr-pos-show'); });
          }, 200);
          setTimeout(function() {
            heading.textContent = config.cardsChosenHeading || 'Cards You Choose';
            var names = selectedDeck.map(function(d) { return d.name; });
            status.innerHTML = names.join(' &nbsp;·&nbsp; ');
            /* Move heading + status BELOW the cards */
            var hdr = document.getElementById('tr-cards-header-' + sid);
            hdr.style.order = '2';
            /* Cards stay revealed on screen. Nothing is submitted yet — the visitor
               reviews their cards, then taps Submit (handleSubmit), which captures
               the lead and opens WhatsApp with their pre-filled question. */
            var sphone = document.getElementById('tr-final-phone-' + sid);
            if (sphone) sphone.hidden = false;
            var shint = document.getElementById('tr-submit-hint-' + sid);
            if (shint) shint.hidden = false;
            var sbtn = document.getElementById('tr-submit-btn-' + sid);
            if (sbtn) sbtn.hidden = false;
          }, 900);
        }, 800);
      }
      /* ── FORM FIELDS ───────────────────────────────────────────── */
      /* One reader used by both the backend POST and the WhatsApp message, so the
         two can never drift apart. Falls back to the live inputs when formData
         (set by the home-intake handoff) is absent. */
      function readForm() {
        function v(id, key) {
          if (formData && formData[key]) return String(formData[key]).trim();
          var el = document.getElementById(id + '-' + sid);
          return el ? el.value.trim() : '';
        }
        return {
          name: v('tr-name', 'name'),
          dob: v('tr-dob', 'dob'),
          phone: (function () {
            if (formData && formData.phone) return String(formData.phone).trim();
            var ccEl = document.getElementById('tr-cc-' + sid);
            var locEl = document.getElementById('tr-phone-' + sid);
            var cc = ccEl ? String(ccEl.value).replace(/\D/g, '') : '91';
            var loc = locEl ? String(locEl.value).replace(/\D/g, '') : '';
            return loc ? (cc + loc) : '';
          })(),
          question: v('tr-question', 'question'),
          concern: v('tr-concern', 'concern')
        };
      }
      /* ── CONCERN custom dropdown (themed, keyboard + touch friendly) ─── */
      function initConcern() {
        var wrap = document.getElementById('tr-concern-wrap-' + sid);
        if (!wrap) return;
        var trigger = document.getElementById('tr-concern-trigger-' + sid);
        var menu = document.getElementById('tr-concern-menu-' + sid);
        var hidden = document.getElementById('tr-concern-' + sid);
        var textEl = trigger.querySelector('.tr-select-text');
        var options = Array.prototype.slice.call(menu.querySelectorAll('.tr-select-option'));
        var activeIdx = -1;
        function isOpen() { return !menu.hidden; }
        function onDocClick(e) { if (!wrap.contains(e.target)) close(); }
        function open() {
          if (isOpen()) return;
          menu.hidden = false;
          wrap.classList.add('tr-select--open');
          trigger.setAttribute('aria-expanded', 'true');
          var sel = -1;
          options.forEach(function(o, i) { if (o.getAttribute('aria-selected') === 'true') sel = i; });
          setActive(sel >= 0 ? sel : 0);
          document.addEventListener('click', onDocClick, true);
        }
        function close() {
          if (!isOpen()) return;
          menu.hidden = true;
          wrap.classList.remove('tr-select--open');
          trigger.setAttribute('aria-expanded', 'false');
          document.removeEventListener('click', onDocClick, true);
        }
        function setActive(i) {
          if (i < 0 || i >= options.length) return;
          options.forEach(function(o) { o.classList.remove('tr-select-option--active'); });
          activeIdx = i;
          options[i].classList.add('tr-select-option--active');
          options[i].scrollIntoView({ block: 'nearest' });
        }
        function choose(opt) {
          hidden.value = opt.getAttribute('data-value');
          textEl.textContent = opt.textContent;
          textEl.classList.remove('tr-select-placeholder');
          options.forEach(function(o) {
            var on = o === opt;
            o.setAttribute('aria-selected', on ? 'true' : 'false');
            o.classList.toggle('tr-select-option--selected', on);
          });
          trigger.classList.remove('tr-input--error');
          close();
          trigger.focus();
        }
        trigger.addEventListener('click', function() { isOpen() ? close() : open(); });
        trigger.addEventListener('keydown', function(e) {
          if (e.key === 'Escape') { close(); return; }
          if (e.key === 'ArrowDown') { e.preventDefault(); if (!isOpen()) open(); else setActive(Math.min(activeIdx + 1, options.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); if (isOpen()) setActive(Math.max(activeIdx - 1, 0)); }
          else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (isOpen() && activeIdx >= 0) choose(options[activeIdx]); else open(); }
        });
        options.forEach(function(opt, i) {
          opt.addEventListener('click', function() { choose(opt); });
          opt.addEventListener('mousemove', function() { setActive(i); });
        });
      }
      initConcern();
      /* ── Date of Birth wheel picker ────────────────────────── */
      (function initWheels() {
        var ROW = 32;
        function makeWheel(wheelEl, onChange) {
          var track = wheelEl.querySelector('.tr-wheel-track');
          var values = [], lastIdx = 0;
          function selIdx() { return Math.max(0, Math.min(values.length - 1, Math.round(wheelEl.scrollTop / ROW))); }
          function highlight(idx) { var cs = track.children; for (var i = 0; i < cs.length; i++) cs[i].classList.toggle('is-selected', i === idx); }
          var cur = -1, t;
          function settle(fire) { var idx = selIdx(); highlight(idx); if (idx !== cur) { cur = idx; if (fire && values[idx]) onChange(values[idx].value, idx); } }
          wheelEl.addEventListener('scroll', function () { highlight(selIdx()); clearTimeout(t); t = setTimeout(function () { settle(true); }, 90); }, { passive: true });
          wheelEl.addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setIndex(selIdx() + 1, true); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex(selIdx() - 1, true); }
          });
          track.addEventListener('click', function (e) {
            var li = e.target && e.target.closest ? e.target.closest('.tr-wheel-cell') : null;
            if (li) setIndex(Array.prototype.indexOf.call(track.children, li), true);
          });
          function setIndex(idx, fire) { idx = Math.max(0, Math.min(values.length - 1, idx)); lastIdx = idx; wheelEl.scrollTop = idx * ROW; cur = -1; settle(fire); }
          function setValues(vals, idx) {
            values = vals; lastIdx = idx || 0;
            var h = '';
            for (var i = 0; i < vals.length; i++) h += '<li class="tr-wheel-cell">' + vals[i].label + '</li>';
            track.innerHTML = h;
            setIndex(lastIdx, false);
          }
          return { setValues: setValues, setIndex: setIndex };
        }
        function pad(n) { return (n < 10 ? '0' : '') + n; }
        // ── Date of Birth ──
        var dobRoot = document.getElementById('tr-dobwheels-' + sid);
        if (dobRoot) {
          var dobHidden = document.getElementById('tr-dob-' + sid);
          var touchedDob = false;
          ['pointerdown', 'touchstart', 'wheel', 'keydown'].forEach(function (ev) {
            dobRoot.addEventListener(ev, function () { touchedDob = true; writeDob(); }, { passive: true });
          });
          var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          // Cap the newest selectable birth year at 18 years ago, so under-18s can't
          // be captured as leads (auto-adjusts each year).
          var nowY = new Date().getFullYear() - 18;
          var yearVals = []; for (var yy = nowY; yy >= 1920; yy--) yearVals.push({ value: yy, label: String(yy) });
          var st = { d: 1, m: 0, y: 2000 };
          function dim(m, y) { return new Date(y, m + 1, 0).getDate(); }
          function writeDob() {
            if (!touchedDob) return;
            dobHidden.value = st.y + '-' + pad(st.m + 1) + '-' + pad(st.d);
            dobRoot.classList.remove('tr-input--error');
            setFormStatus('');
          }
          var dayW = makeWheel(dobRoot.querySelector('[data-wheel="day"]'), function (v) { st.d = v; writeDob(); });
          var monW = makeWheel(dobRoot.querySelector('[data-wheel="month"]'), function (v) { st.m = v; refreshDays(); writeDob(); });
          var yrW = makeWheel(dobRoot.querySelector('[data-wheel="year"]'), function (v) { st.y = v; refreshDays(); writeDob(); });
          function refreshDays() {
            var n = dim(st.m, st.y);
            if (st.d > n) st.d = n;
            var dv = []; for (var i = 1; i <= n; i++) dv.push({ value: i, label: String(i) });
            dayW.setValues(dv, st.d - 1);
          }
          monW.setValues(MONTHS.map(function (mn, i) { return { value: i, label: mn }; }), st.m);
          var yIdx = 0; for (var k = 0; k < yearVals.length; k++) { if (yearVals[k].value === st.y) { yIdx = k; break; } }
          yrW.setValues(yearVals, yIdx);
          refreshDays();
        }
      })();
      /* wa.me deep link carrying the visitor's details as the message THEY send to
         our business number. Sending it themselves opens the 24h WhatsApp window,
         which is what makes the reading reply (15–30 min later) deliver reliably. */
      function buildWhatsAppLink() {
        var f = readForm();
        var cn = selectedDeck.map(function(d) { return d.name; });
        var msg = [
          "Here's my information for the one free question.",
          'Name: ' + (f.name || 'Not provided'),
          'Date of Birth: ' + (f.dob || 'Not provided'),
          'Ph. No: ' + (f.phone || 'Not provided'),
          'Concern: ' + (f.concern || 'Not provided'),
          'Question: ' + (f.question || 'Not provided'),
          'Cards Drew: ',
          'Card 1- ' + (cn[0] || 'Not provided'),
          'Card 2- ' + (cn[1] || 'Not provided'),
          'Card 3- ' + (cn[2] || 'Not provided')
        ].join('\n');
        var num = String(BUSINESS_WA || '').replace(/\D/g, '');
        return 'https://wa.me/' + num + '?text=' + encodeURIComponent(msg);
      }
      /* Cosmetic queue position, 90–150, shown on the thank-you screen. */
      function renderQueue() {
        var qn = queueNo || (90 + Math.floor(Math.random() * 61));
        var box = document.getElementById('tr-queue-info-' + sid);
        var msg = document.getElementById('tr-queue-message-' + sid);
        var eta = document.getElementById('tr-queue-eta-' + sid);
        if (msg) msg.textContent = 'You are number ' + qn + " in today's reading queue.";
        if (eta) eta.textContent = 'Send the WhatsApp message now — your personalised reading from Dr. Sneha Jain arrives within 15–30 minutes.';
        if (box) box.hidden = false;
      }
      /* ── SUBMIT → capture lead + open WhatsApp ─────────────────── */
      var submitted = false;
      function handleSubmit() {
        if (submitted) return;
        /* Phone is collected on this final screen now (after the cards). Validate it
           here before capturing the lead / opening WhatsApp, so a mistyped or empty
           number can't slip through to the reading delivery. */
        var phoneEl = document.getElementById('tr-phone-' + sid);
        var localDigits = phoneEl ? String(phoneEl.value || '').replace(/\D/g, '') : '';
        // The phone must be exactly 10 digits (the country code is picked separately).
        if (localDigits.length !== 10) {
          if (phoneEl) {
            phoneEl.classList.add('tr-input--error');
            try { phoneEl.focus(); } catch (e) {}
            phoneEl.addEventListener('input', function h(){ phoneEl.classList.remove('tr-input--error'); phoneEl.removeEventListener('input', h); });
          }
          var pop = document.getElementById('tr-phone-pop-' + sid);
          if (pop) { pop.hidden = false; clearTimeout(pop._t); pop._t = setTimeout(function () { pop.hidden = true; }, 2600); }
          return;
        }
        submitted = true;
        /* Queue number generated ONCE here so the web thank-you screen and the
           WhatsApp thank-you (thank_you_reply_v1, sent by the backend) show the
           SAME number. Passed to the backend in sendLeadToBackend(). */
        queueNo = 90 + Math.floor(Math.random() * 61);
        var btn = document.getElementById('tr-submit-btn-' + sid);
        if (btn) { btn.disabled = true; btn.textContent = 'Opening WhatsApp…'; }
        var waLink = buildWhatsAppLink();
        /* Capture the lead + kick off reading generation on the backend. NOT the
           first WhatsApp message any more — the visitor sends that themselves. */
        sendLeadToBackend();
        /* Thank-you screen: queue, the drawn cards, and the WhatsApp button. */
        renderQueue();
        var wa = document.getElementById('tr-wa-btn-' + sid);
        if (wa) { wa.href = waLink; wa.hidden = false; }
        goTo('final');
        /* Best-effort auto-open (still inside the click gesture). The visible
           button above is the guaranteed path if a browser blocks this. */
        window.open(waLink, '_blank');
      }
      function sendLeadToBackend() {
        try {
          // Always generate a fresh session ID per submission — each lead gets its own row
          var sessId = 'reading-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
          var f = readForm();
          var nameVal = f.name, dobVal = f.dob,
              phoneVal = f.phone, questionVal = f.question,
              concernVal = f.concern;
          var cardSummary = selectedDeck.map(function(d, i) {
            return (i + 1) + '. ' + d.name;
          }).join(', ');
          var fullMessage = [
            'Free Question Lead Submission:',
            '\u2022 Name: ' + (nameVal || 'Not provided'),
            '\u2022 Date of Birth: ' + (dobVal || 'Not provided'),
            '\u2022 Phone / WhatsApp: ' + (phoneVal || 'Not provided'),
            '\u2022 Concern: ' + (concernVal || 'Not provided'),
            '\u2022 Question: ' + (questionVal || 'General reading'),
            '\u2022 Drawn Cards: ' + cardSummary
          ].join('\n');
          var apiEndpoint = (window.THT_BACKEND_ENDPOINT || 'https://the-hope-tarot-chatbot.vercel.app').replace(/\/$/, '');
          // keepalive: the request must survive the tab losing focus when WhatsApp
          // opens right after this call.
          fetch(apiEndpoint + '/api/chat', {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: sessId,
              message: fullMessage,
              phone: phoneVal || null,
              name: nameVal || null,
              dob: dobVal || null,
              question: questionVal || null,
              concern: concernVal || null,
              queueNumber: queueNo,
              cards: selectedDeck.map(function(d) { return { n: d.name, i: d.img }; }),
              cardSummary: cardSummary,
              consent: true,
              visitCount: 1,
              context: {
                sourcePage: window.location.pathname,
                pageType: 'tarot-reading',
                referrer: document.referrer ? (function(){ try { return new URL(document.referrer).hostname; } catch(e) { return ''; } })() : ''
              }
            })
          }).then(function(res) {
            return res.json();
          }).then(function(data) {
            console.log('[THT Reading] Lead saved:', data);
            // The question was stopped by the safety gate (self-harm, harm to
            // others, child safety, death prediction, sex selection). No reading and
            // no WhatsApp are coming, so the screen must NOT promise one — show the
            // written response instead. Deliberately not marked as "claimed": they
            // did not use up their free question.
            if (data && data.blocked) {
              var bq = document.getElementById('tr-queue-info-' + sid);
              var bc = document.getElementById('tr-claimed-info-' + sid);
              var bh = document.getElementById('tr-final-heading-' + sid);
              var bk = document.getElementById('tr-final-check-' + sid);
              var bwa = document.getElementById('tr-wa-btn-' + sid);
              if (bq) bq.hidden = true;
              if (bwa) bwa.hidden = true;
              // No reading is coming on this path, so the drawn cards would imply
              // something that will not arrive.
              var bfc = document.getElementById('tr-final-cards-' + sid);
              if (bfc) bfc.hidden = true;
              if (bc) {
                bc.hidden = false;
                var bBadge = bc.querySelector('.tr-claimed-badge');
                if (bBadge) bBadge.textContent = 'Important';
                var bSub = bc.querySelector('.tr-claimed-sub');
                if (bSub) bSub.textContent = '';
              }
              if (bk) bk.textContent = '♡';
              if (bh) bh.textContent = 'About your question';
              var bm = document.getElementById('tr-claimed-message-' + sid);
              if (bm) bm.textContent = data.reply || '';
              return;
            }
            // Normal submission (or a repeat number, which the server handles by
            // sending a WhatsApp notice). The thank-you screen is already showing
            // via the card flow — nothing more to do here.
          }).catch(function(err) {
            console.error('[THT Reading] API call failed:', err);
          });
        } catch (e) {
          console.error('[THT Reading] Send lead error:', e);
        }
      }
  }
  function boot(scope) {
    var roots = [];
    if (scope && scope.matches && scope.matches('[data-tht-tarot-reading]')) roots.push(scope);
    if (scope && scope.querySelectorAll) {
      roots = roots.concat(Array.prototype.slice.call(scope.querySelectorAll('[data-tht-tarot-reading]')));
    }
    roots.forEach(function (root) {
      try {
        initSection(root);
      } catch (error) {
        root.removeAttribute('data-tht-reading-initialized');
        console.error('[THT Reading] Initialization failed:', error);
      }
    });
  }
  window.THTTarotReading = { boot: boot };
  boot(document);
  document.addEventListener('shopify:section:load', function (event) { boot(event.target); });
})();
