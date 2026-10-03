/* ==========================================================================
   TheHopeTarot — global.js
   Site-wide behaviour shared by every section:
     • Scroll-reveal animations (IntersectionObserver, respects reduced-motion)
     • Sticky header shrink-on-scroll
     • Mobile navigation drawer + hover/tap dropdowns
   Individual sections (slider, accordion, modal, marquee) ship their own small
   scripts. Everything re-initialises on Shopify's `shopify:section:load` event
   so the Theme Customizer preview stays live.
   ========================================================================== */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---- Scroll reveal --------------------------------------------------- */
  function initReveal(root) {
    var scope = root || document;
    var items = scope.querySelectorAll('.reveal:not(.is-visible)');
    if (!items.length) return;

    if (reduceMotion || !('IntersectionObserver' in window)) {
      items.forEach(function (el) { el.classList.add('is-visible'); });
      return;
    }
    var io = new IntersectionObserver(function (entries, obs) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          obs.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });

    items.forEach(function (el) { io.observe(el); });
  }

  /* ---- Sticky header shrink ------------------------------------------- */
  function initHeader() {
    var header = document.querySelector('[data-sticky-header]');
    if (!header) return;
    var onScroll = function () {
      header.classList.toggle('is-scrolled', window.pageYOffset > 40);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  /* ---- Mobile nav drawer ---------------------------------------------- */
  function initMobileNav() {
    var toggles = document.querySelectorAll('[data-nav-toggle]');
    toggles.forEach(function (toggle) {
      if (toggle.dataset.bound) return;
      toggle.dataset.bound = '1';
      var targetId = toggle.getAttribute('aria-controls');
      var drawer = targetId ? document.getElementById(targetId) : null;
      if (!drawer) return;

      var setState = function (open) {
        toggle.setAttribute('aria-expanded', String(open));
        drawer.classList.toggle('is-open', open);
        document.body.classList.toggle('nav-open', open);
      };
      toggle.addEventListener('click', function () {
        setState(toggle.getAttribute('aria-expanded') !== 'true');
      });
      drawer.addEventListener('click', function (e) {
        if (e.target.closest('a') || e.target.hasAttribute('data-nav-close')) setState(false);
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') setState(false);
      });

      /* Expandable submenus inside the drawer */
      drawer.querySelectorAll('[data-submenu-toggle]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var expanded = btn.getAttribute('aria-expanded') === 'true';
          btn.setAttribute('aria-expanded', String(!expanded));
          var panel = btn.nextElementSibling;
          if (panel) panel.hidden = expanded;
        });
      });
    });
  }

  /* ---- Boot ------------------------------------------------------------ */
  function boot(scope) {
    initReveal(scope);
    initHeader();
    initMobileNav();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { boot(document); });
  } else {
    boot(document);
  }

  /* Re-run for sections re-rendered by the Theme Customizer */
  document.addEventListener('shopify:section:load', function (e) { boot(e.target); });

  /* Expose so section scripts can trigger reveal on freshly injected nodes */
  window.HopeTarot = window.HopeTarot || {};
  window.HopeTarot.initReveal = initReveal;
})();
