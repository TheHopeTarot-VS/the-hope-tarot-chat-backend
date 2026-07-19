/**
 * The Hope Tarot — Chatbot frontend engine.
 *
 * One custom element serves both mounts (floating widget + full page).
 * Defined exactly once, so a page carrying both mounts cannot double-bind
 * listeners. No secrets live here: this file only knows the public endpoint.
 *
 * Wrapped in an IIFE because the script tag appears in both
 * tht-chatbot-page.liquid and tht-chatbot-mount.liquid — on the full-page
 * chat view both sections are active, so the browser loads this file twice.
 * Without the guard, the second execution crashes on `const` re-declaration.
 */
(function () {
if (window.__thtChatbotLoaded) return;
window.__thtChatbotLoaded = true;

const SESSION_KEY = 'tht_chat_session_id';
const VISIT_KEY = 'tht_chat_visit_count';
const CONSENT_KEY = 'tht_chat_consent';
const HISTORY_KEY = 'tht_chat_history';
const REQUEST_TIMEOUT_MS = 60000;
const MAX_INPUT = 1000;
const MAX_HISTORY_TURNS = 20;

/** Storage that never throws (Safari private mode, cookies disabled). */
const safeStore = {
  get(store, key) {
    try {
      return window[store].getItem(key);
    } catch {
      return null;
    }
  },
  set(store, key, value) {
    try {
      window[store].setItem(key, value);
    } catch {
      /* non-fatal: chat still works, just without persistence */
    }
  },
};

function uuid() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getSessionId() {
  let id = safeStore.get('sessionStorage', SESSION_KEY);
  if (!id) {
    id = uuid();
    safeStore.set('sessionStorage', SESSION_KEY, id);
  }
  return id;
}

/** Counts distinct visits across sessions — feeds the repeat_session signal. */
function bumpVisitCount() {
  const raw = safeStore.get('localStorage', VISIT_KEY);
  const next = (parseInt(raw || '0', 10) || 0) + 1;
  safeStore.set('localStorage', VISIT_KEY, String(next));
  return next;
}

/** GA4. Never receives message text, names, emails or phone numbers. */
function track(name, params) {
  const payload = Object.assign({ event_category: 'chatbot' }, params || {});
  try {
    if (typeof window.gtag === 'function') {
      window.gtag('event', name, payload);
    } else if (Array.isArray(window.dataLayer)) {
      window.dataLayer.push(Object.assign({ event: name }, payload));
    }
  } catch {
    /* analytics must never break the chat */
  }
}

const URL_RE = /(https?:\/\/[^\s<>()]+)/g;

/**
 * Renders text into an element without ever touching innerHTML.
 * Blank lines become paragraphs; bare URLs become links.
 */
function renderText(target, text) {
  const paragraphs = String(text).split(/\n{2,}/);
  paragraphs.forEach((para) => {
    const p = document.createElement('p');
    const parts = para.split(URL_RE);
    parts.forEach((part, i) => {
      if (i % 2 === 1) {
        const a = document.createElement('a');
        a.href = part;
        a.textContent = part;
        a.target = '_blank';
        a.rel = 'noopener noreferrer nofollow';
        p.appendChild(a);
      } else if (part) {
        String(part)
          .split('\n')
          .forEach((line, j, arr) => {
            p.appendChild(document.createTextNode(line));
            if (j < arr.length - 1) p.appendChild(document.createElement('br'));
          });
      }
    });
    target.appendChild(p);
  });
}

const ICON_MARK =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c.9 2.7 2.4 4.2 5.1 5.1-2.7.9-4.2 2.4-5.1 5.1-.9-2.7-2.4-4.2-5.1-5.1C9.6 6.2 11.1 4.7 12 2zm0 9.8c.7 2.1 1.8 3.2 3.9 3.9-2.1.7-3.2 1.8-3.9 3.9-.7-2.1-1.8-3.2-3.9-3.9 2.1-.7 3.2-1.8 3.9-3.9z"/></svg>';

class ThtChatbot extends HTMLElement {
  connectedCallback() {
    if (this.dataset.ready === 'true') return;
    this.dataset.ready = 'true';

    this.config = this.readConfig();
    this.mode = this.dataset.mode === 'page' ? 'page' : 'float';
    this.sessionId = getSessionId();
    this.history = this.loadHistory();
    this.busy = false;
    this.open = this.mode === 'page';
    this.consented = safeStore.get('localStorage', CONSENT_KEY) === 'true';
    this.openedTracked = false;
    this.lastScore = null;

    this.build();
    this.bind();

    if (this.mode === 'page') {
      this.visitCount = bumpVisitCount();
      this.hydrate();
      this.trackOpen('page');
    }
  }

  readConfig() {
    const node = this.querySelector('script[type="application/json"]');
    if (!node) return {};
    try {
      return JSON.parse(node.textContent || '{}');
    } catch {
      return {};
    }
  }

  loadHistory() {
    const raw = safeStore.get('sessionStorage', HISTORY_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  saveHistory() {
    const trimmed = this.history.slice(-MAX_HISTORY_TURNS * 2);
    safeStore.set('sessionStorage', HISTORY_KEY, JSON.stringify(trimmed));
  }

  build() {
    const c = this.config;
    const side = c.position === 'left' ? 'left' : 'right';
    const offsetBottom = c.offsetBottom || 96;
    const offsetSide = c.offsetSide || 24;

    if (this.mode === 'float') {
      const launcher = document.createElement('button');
      launcher.type = 'button';
      launcher.className = 'tht-chat-launcher';
      launcher.setAttribute('aria-haspopup', 'dialog');
      launcher.setAttribute('aria-expanded', 'false');
      launcher.setAttribute('aria-label', c.launcherLabel || 'Open the tarot assistant');
      launcher.style.insetBlockEnd = offsetBottom + 'px';
      launcher.style[side === 'left' ? 'insetInlineStart' : 'insetInlineEnd'] = offsetSide + 'px';
      launcher.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      this.appendChild(launcher);
      this.launcher = launcher;
    }

    const panel = document.createElement('div');
    panel.className = 'tht-chat-panel';
    panel.dataset.open = this.mode === 'page' ? 'true' : 'false';
    if (this.mode === 'float') {
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'false');
      panel.setAttribute('aria-label', c.botName || 'Tarot assistant');
      panel.style.insetBlockEnd = offsetBottom + 64 + 'px';
      panel.style[side === 'left' ? 'insetInlineStart' : 'insetInlineEnd'] = offsetSide + 'px';
    }

    const avatar = c.avatar
      ? '<img src="' + encodeURI(c.avatar) + '" alt="" loading="lazy" decoding="async">'
      : ICON_MARK;

    panel.innerHTML =
      '<div class="tht-chat-head">' +
      '<div class="tht-chat-head__avatar">' +
      avatar +
      '</div>' +
      '<div class="tht-chat-head__meta">' +
      '<h2 class="tht-chat-head__name"></h2>' +
      '<p class="tht-chat-head__role"></p>' +
      '</div>' +
      '<button type="button" class="tht-chat-head__close" aria-label="Close the assistant">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" stroke-linecap="round"/></svg>' +
      '</button>' +
      '</div>' +
      '<div class="tht-chat-log" role="log" aria-live="polite" aria-relevant="additions"></div>' +
      '<div class="tht-chat-quick" hidden></div>' +
      '<div class="tht-chat-consent" hidden>' +
      '<p class="tht-chat-consent__text"></p>' +
      '<div class="tht-chat-consent__row">' +
      '<button type="button" class="tht-chat-consent__accept"></button>' +
      '<button type="button" class="tht-chat-consent__decline"></button>' +
      '</div>' +
      '</div>' +
      '<form class="tht-chat-form" novalidate>' +
      '<div class="tht-chat-form__field">' +
      '<label class="tht-chat-sr" for="tht-chat-input-' +
      this.sessionId.slice(0, 8) +
      '"></label>' +
      '<textarea class="tht-chat-input" id="tht-chat-input-' +
      this.sessionId.slice(0, 8) +
      '" rows="1" maxlength="' +
      MAX_INPUT +
      '"></textarea>' +
      '</div>' +
      '<button type="submit" class="tht-chat-send">' +
      '<span class="tht-chat-send__label"></span>' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c.9 2.7 2.4 4.2 5.1 5.1-2.7.9-4.2 2.4-5.1 5.1-.9-2.7-2.4-4.2-5.1-5.1C9.6 6.2 11.1 4.7 12 2z"/></svg>' +
      '</button>' +
      '</form>' +
      '<p class="tht-chat-foot"></p>';

    this.appendChild(panel);
    this.panel = panel;
    this.log = panel.querySelector('.tht-chat-log');
    this.quick = panel.querySelector('.tht-chat-quick');
    this.consent = panel.querySelector('.tht-chat-consent');
    this.form = panel.querySelector('.tht-chat-form');
    this.input = panel.querySelector('.tht-chat-input');
    this.send = panel.querySelector('.tht-chat-send');
    this.closeBtn = panel.querySelector('.tht-chat-head__close');

    panel.querySelector('.tht-chat-head__name').textContent = c.botName || 'The Hope Tarot';
    panel.querySelector('.tht-chat-head__role').textContent = c.botRole || 'AI assistant';
    panel.querySelector('.tht-chat-sr').textContent = c.inputLabel || 'Type your message';
    panel.querySelector('.tht-chat-send__label').textContent = c.sendLabel || 'Send';
    panel.querySelector('.tht-chat-foot').textContent =
      c.disclaimer || 'AI assistant — not Dr. Sneha. For guidance only.';
    this.input.placeholder = c.placeholder || 'Ask your question…';
    this.consent.querySelector('.tht-chat-consent__text').textContent =
      c.consentText || 'May we store your contact details so Dr. Sneha can reply?';
    this.consent.querySelector('.tht-chat-consent__accept').textContent = c.consentAccept || 'Yes, that\u2019s fine';
    this.consent.querySelector('.tht-chat-consent__decline').textContent = c.consentDecline || 'No thanks';
  }

  bind() {
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });

    this.input.addEventListener('input', () => {
      this.input.style.height = 'auto';
      this.input.style.height = Math.min(this.input.scrollHeight, 112) + 'px';
    });

    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.submit();
      }
    });

    this.quick.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      track('quick_reply_clicked', { reply_index: btn.dataset.index });
      this.submit(btn.textContent);
    });

    this.consent.querySelector('.tht-chat-consent__accept').addEventListener('click', () => {
      this.consented = true;
      safeStore.set('localStorage', CONSENT_KEY, 'true');
      this.consent.hidden = true;
      this.pushBot(this.config.consentThanks || 'Thank you. What is the best way to reach you?');
    });

    this.consent.querySelector('.tht-chat-consent__decline').addEventListener('click', () => {
      this.consented = false;
      safeStore.set('localStorage', CONSENT_KEY, 'false');
      this.consent.hidden = true;
      this.pushBot(
        this.config.consentDeclined ||
          'No problem — we won\u2019t store anything. You can still ask me anything here.'
      );
    });

    if (this.mode === 'float') {
      this.launcher.addEventListener('click', () => this.toggle());
      this.closeBtn.addEventListener('click', () => this.close());
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && this.open) this.close();
      });
    }

    // Outbound intent clicks anywhere on the page feed the lead score.
    document.addEventListener('click', (e) => {
      const link = e.target.closest('a[href], button[data-tht-intent]');
      if (!link) return;
      const href = link.getAttribute('href') || '';
      let intent = link.dataset.thtIntent || '';
      if (!intent) {
        if (/wa\.me|api\.whatsapp\.com/i.test(href)) intent = 'whatsapp_click';
        else if (/^tel:/i.test(href)) intent = 'consultation_click';
      }
      if (!intent) return;
      const gaName =
        intent === 'whatsapp_click'
          ? 'whatsapp_clicked'
          : intent === 'booking_click'
            ? 'booking_clicked'
            : 'consultation_intent';
      track(gaName, { page_type: this.config.pageType || 'unknown' });
      this.reportEvent(intent);
    });
  }

  hydrate() {
    if (this.history.length) {
      this.history.forEach((m) => {
        if (m.role === 'user') this.pushUser(m.content, true);
        else this.pushBot(m.content, true);
      });
    } else {
      this.pushBot(this.config.greeting || 'Welcome. What is weighing on your mind?', true);
    }
    this.renderQuick();
    this.scroll();
  }

  renderQuick() {
    const replies = Array.isArray(this.config.quickReplies) ? this.config.quickReplies : [];
    this.quick.textContent = '';
    if (!replies.length || this.history.length > 2) {
      this.quick.hidden = true;
      return;
    }
    replies.forEach((label, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.index = String(i);
      b.textContent = label;
      this.quick.appendChild(b);
    });
    this.quick.hidden = false;
  }

  toggle() {
    if (this.open) this.close();
    else this.openPanel();
  }

  openPanel() {
    this.open = true;
    this.panel.dataset.open = 'true';
    this.launcher.setAttribute('aria-expanded', 'true');
    if (!this.hydrated) {
      this.visitCount = bumpVisitCount();
      this.hydrate();
      this.hydrated = true;
    }
    this.trackOpen('widget');
    window.requestAnimationFrame(() => this.input.focus());
  }

  close() {
    this.open = false;
    this.panel.dataset.open = 'false';
    this.launcher.setAttribute('aria-expanded', 'false');
    this.launcher.focus();
  }

  trackOpen(surface) {
    if (this.openedTracked) return;
    this.openedTracked = true;
    track('chatbot_opened', { surface, page_type: this.config.pageType || 'unknown' });
  }

  pushUser(text, silent) {
    const wrap = document.createElement('div');
    wrap.className = 'tht-chat-msg tht-chat-msg--user';
    const bubble = document.createElement('div');
    bubble.className = 'tht-chat-bubble';
    renderText(bubble, text);
    wrap.appendChild(bubble);
    this.log.appendChild(wrap);
    if (!silent) this.scroll();
  }

  pushBot(text, silent, isError) {
    const wrap = document.createElement('div');
    wrap.className = 'tht-chat-msg tht-chat-msg--bot';
    const mark = document.createElement('div');
    mark.className = 'tht-chat-msg__mark';
    mark.innerHTML = ICON_MARK;
    const bubble = document.createElement('div');
    bubble.className = 'tht-chat-bubble' + (isError ? ' tht-chat-bubble--error' : '');
    renderText(bubble, text);
    wrap.appendChild(mark);
    wrap.appendChild(bubble);
    this.log.appendChild(wrap);
    if (!silent) this.scroll();
    return wrap;
  }

  showTyping() {
    const wrap = document.createElement('div');
    wrap.className = 'tht-chat-msg tht-chat-msg--bot';
    const mark = document.createElement('div');
    mark.className = 'tht-chat-msg__mark';
    mark.innerHTML = ICON_MARK;
    const bubble = document.createElement('div');
    bubble.className = 'tht-chat-typing-container';
    bubble.innerHTML = '<div class="tht-chat-typing-dot"></div><div class="tht-chat-typing-dot"></div><div class="tht-chat-typing-dot"></div>';
    const sr = document.createElement('span');
    sr.className = 'tht-chat-sr';
    sr.textContent = 'Assistant is typing';
    bubble.appendChild(sr);
    wrap.appendChild(mark);
    wrap.appendChild(bubble);
    this.log.appendChild(wrap);
    this.scroll();
    return wrap;
  }

  pushCard(card) {
    if (!card || !card.image_url) return;
    const wrap = document.createElement('div');
    wrap.className = 'tht-chat-card-container';
    
    wrap.innerHTML = \`
      <div class="tht-chat-card-front">
        <div class="tht-chat-card-image-wrapper">
          <img src="\${card.image_url}" alt="\${card.name}" loading="lazy" decoding="async">
        </div>
        <div class="tht-chat-card-name">\${card.name}</div>
      </div>
    \`;
    this.log.appendChild(wrap);
    this.scroll();
  }

  scroll() {
    this.log.scrollTop = this.log.scrollHeight;
  }

  setBusy(state) {
    this.busy = state;
    this.send.disabled = state;
    this.input.disabled = state;
  }

  async submit(preset) {
    // Duplicate-submission guard: one request in flight, ever.
    if (this.busy) return;

    const text = String(preset != null ? preset : this.input.value).trim();
    if (!text) return;
    if (text.length > MAX_INPUT) {
      this.pushBot('That message is a little long — could you shorten it?', false, true);
      return;
    }

    if (preset == null) {
      this.input.value = '';
      this.input.style.height = 'auto';
    }
    this.quick.hidden = true;

    this.pushUser(text);
    this.history.push({ role: 'user', content: text });
    this.saveHistory();
    track('chatbot_message_sent', {
      message_length: text.length,
      turn_index: Math.ceil(this.history.length / 2),
      page_type: this.config.pageType || 'unknown',
    });

    this.setBusy(true);
    const typing = this.showTyping();

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(this.config.endpoint + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          sessionId: this.sessionId,
          message: text,
          history: this.history.slice(-MAX_HISTORY_TURNS * 2, -1),
          consent: this.consented,
          visitCount: this.visitCount || 1,
          context: {
            sourcePage: window.location.pathname,
            pageType: this.config.pageType || 'unknown',
            referrer: document.referrer ? new URL(document.referrer).hostname : '',
            campaign: this.readCampaign(),
          },
        }),
      });

      typing.remove();

      if (res.status === 429) {
        this.pushBot(
          this.config.rateLimitMessage ||
            'You\u2019re sending messages faster than I can read them. Give me a moment.',
          false,
          true
        );
        track('chatbot_error', { error_type: 'rate_limited' });
        return;
      }

      if (!res.ok) throw new Error('http_' + res.status);

      const data = await res.json();
      const reply = data && data.reply ? data.reply : '';
      if (!reply) throw new Error('empty_reply');

      if (data.drawnCard) {
        this.pushCard(data.drawnCard);
      }
      this.pushBot(reply);
      this.history.push({ role: 'assistant', content: reply });
      this.saveHistory();
      this.applySignals(data);
    } catch (err) {
      typing.remove();
      const aborted = err && err.name === 'AbortError';
      this.pushBot(
        aborted
          ? this.config.timeoutMessage ||
              'That took longer than expected. Please try again, or message Dr. Sneha on WhatsApp.'
          : this.config.errorMessage ||
              'Something went wrong on our side. Please try again in a moment.',
        false,
        true
      );
      track('chatbot_error', { error_type: aborted ? 'timeout' : 'network' });
    } finally {
      window.clearTimeout(timer);
      this.setBusy(false);
      if (this.open) this.input.focus();
    }
  }

  /** Reads UTM params for attribution. No PII. */
  readCampaign() {
    try {
      const q = new URLSearchParams(window.location.search);
      const out = {};
      ['utm_source', 'utm_medium', 'utm_campaign'].forEach((k) => {
        const v = q.get(k);
        if (v) out[k] = v.slice(0, 100);
      });
      return out;
    } catch {
      return {};
    }
  }

  /** Reacts to server-computed score/status. Sends only non-PII to GA4. */
  applySignals(data) {
    if (typeof data.score === 'number' && data.score !== this.lastScore) {
      this.lastScore = data.score;
      track('lead_score_updated', { lead_score: data.score, lead_status: data.status });
    }
    if (data.leadCaptured) {
      track('lead_captured', { lead_status: data.status, lead_score: data.score });
    }
    if (data.consultationIntent) {
      track('consultation_intent', { lead_status: data.status });
    }
    if (data.askConsent && !this.consented) {
      this.consent.hidden = false;
    }
  }

  /** Fire-and-forget interaction event. Never blocks the UI. */
  reportEvent(type) {
    const body = JSON.stringify({ sessionId: this.sessionId, event: type });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon(
          this.config.endpoint + '/api/event',
          new Blob([body], { type: 'application/json' })
        );
        return;
      }
    } catch {
      /* fall through to fetch */
    }
    fetch(this.config.endpoint + '/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  }
}

if (!window.customElements.get('tht-chatbot')) {
  window.customElements.define('tht-chatbot', ThtChatbot);
}

/**
 * If a full-page mount is present, the floating widget stands down so the
 * visitor never sees two of the same assistant on one page.
 */
function reconcileMounts() {
  const page = document.querySelector('tht-chatbot[data-mode="page"]');
  const float = document.querySelector('tht-chatbot[data-mode="float"]');
  if (page && float) float.hidden = true;
}

document.addEventListener('DOMContentLoaded', reconcileMounts);
document.addEventListener('shopify:section:load', reconcileMounts);
})();
