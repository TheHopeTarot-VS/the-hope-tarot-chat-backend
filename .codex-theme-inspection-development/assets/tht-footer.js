(() => {
  'use strict';

  const ROOT_SELECTOR = '[data-tht-footer]';
  const MOBILE_QUERY = '(max-width: 749px)';

  function getFooterRoots(scope) {
    const roots = [];

    if (scope.matches?.(ROOT_SELECTOR)) {
      roots.push(scope);
    }

    scope.querySelectorAll?.(ROOT_SELECTOR).forEach((root) => {
      roots.push(root);
    });

    return roots;
  }

  function setPanelState(toggle, expanded) {
    const contentId = toggle.getAttribute('aria-controls');

    if (!contentId) {
      return;
    }

    const content = document.getElementById(contentId);

    if (!content) {
      return;
    }

    toggle.setAttribute(
      'aria-expanded',
      expanded ? 'true' : 'false'
    );

    content.hidden = !expanded;
  }

  function initialiseAccordions(root) {
    const toggles = Array.from(
      root.querySelectorAll('[data-tht-footer-toggle]')
    );

    if (!toggles.length) {
      return;
    }

    const mobileMedia = window.matchMedia(MOBILE_QUERY);

    function synchronisePanels() {
      const isMobile = mobileMedia.matches;

      toggles.forEach((toggle) => {
        setPanelState(toggle, !isMobile);
      });
    }

    toggles.forEach((toggle) => {
      toggle.addEventListener('click', () => {
        if (!mobileMedia.matches) {
          return;
        }

        const currentlyExpanded =
          toggle.getAttribute('aria-expanded') === 'true';

        setPanelState(toggle, !currentlyExpanded);
      });
    });

    if (typeof mobileMedia.addEventListener === 'function') {
      mobileMedia.addEventListener(
        'change',
        synchronisePanels
      );
    } else if (typeof mobileMedia.addListener === 'function') {
      mobileMedia.addListener(synchronisePanels);
    }

    synchronisePanels();

    root._thtFooterSynchronisePanels = synchronisePanels;
  }

  function initialiseRevealAnimations(root) {
    const elements = Array.from(
      root.querySelectorAll('[data-tht-footer-reveal]')
    );

    if (!elements.length) {
      return;
    }

    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    ).matches;

    if (
      reducedMotion ||
      !('IntersectionObserver' in window)
    ) {
      elements.forEach((element) => {
        element.classList.add('is-visible');
      });

      return;
    }

    root.classList.add('tht-footer--motion');

    const observer = new IntersectionObserver(
      (entries, activeObserver) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) {
            return;
          }

          entry.target.classList.add('is-visible');
          activeObserver.unobserve(entry.target);
        });
      },
      {
        threshold: 0.1,
        rootMargin: '0px 0px -30px'
      }
    );

    elements.forEach((element, index) => {
      element.style.transitionDelay =
        `${Math.min(index * 70, 350)}ms`;

      observer.observe(element);
    });

    root._thtFooterRevealObserver = observer;
  }

  function focusNewsletterSuccess(root) {
    const successMessage = root.querySelector(
      '.tht-footer-newsletter__message--success'
    );

    if (successMessage) {
      successMessage.focus({
        preventScroll: true
      });
    }
  }

  function initialiseFooter(root) {
    if (
      !root ||
      root.dataset.thtFooterInitialised === 'true'
    ) {
      return;
    }

    root.dataset.thtFooterInitialised = 'true';

    initialiseAccordions(root);
    initialiseRevealAnimations(root);
    focusNewsletterSuccess(root);
  }

  function initialiseAll(scope = document) {
    getFooterRoots(scope).forEach(initialiseFooter);
  }

  function openSelectedBlock(block) {
    const root = block.closest(ROOT_SELECTOR);

    if (!root) {
      return;
    }

    const panel = block.closest('[data-tht-footer-panel]');

    if (!panel) {
      return;
    }

    const toggle = panel.querySelector(
      '[data-tht-footer-toggle]'
    );

    if (toggle) {
      setPanelState(toggle, true);
    }

    panel.classList.add('is-visible');
  }

  function boot() {
    initialiseAll(document);

    document.addEventListener(
      'shopify:section:load',
      (event) => {
        initialiseAll(event.target);
      }
    );

    document.addEventListener(
      'shopify:block:select',
      (event) => {
        openSelectedBlock(event.target);
      }
    );
  }

  if (window.THTFooterModule) {
    window.THTFooterModule.initialiseAll(document);
    return;
  }

  window.THTFooterModule = {
    initialiseAll,
    initialiseFooter
  };

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      boot,
      { once: true }
    );
  } else {
    boot();
  }
})();