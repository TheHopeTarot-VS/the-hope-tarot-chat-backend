/* ==========================================================================
   The Hope Tarot — Modular About Page JavaScript
   ========================================================================== */

(function() {
  // Prevent duplicate execution
  if (window.THTAboutPageInitialized) return;
  window.THTAboutPageInitialized = true;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function initAnimations(container = document) {
    // 1. Reveal Animations (tht-reveal, tht-stagger)
    const revealElements = container.querySelectorAll('.tht-reveal:not(.tht-visible), .tht-stagger:not(.tht-visible)');
    if (revealElements.length > 0) {
      const revealObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            entry.target.classList.add('tht-visible');
            observer.unobserve(entry.target);
          }
        });
      }, { threshold: 0.15 });
      
      revealElements.forEach(el => revealObserver.observe(el));
    }

    // 2. Frame Corners (tht-card-frame)
    const frames = container.querySelectorAll('.tht-card-frame:not(.tht-in-view)');
    if (frames.length > 0) {
      const frameObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            entry.target.classList.add('tht-in-view');
            observer.unobserve(entry.target);
          }
        });
      }, { threshold: 0.2 });
      
      frames.forEach(el => frameObserver.observe(el));
    }

    // 3. Particles / Stars (tht-stars)
    if (!reduceMotion) {
      const starContainers = container.querySelectorAll('.tht-stars:not(.initialized)');
      starContainers.forEach(starsEl => {
        starsEl.classList.add('initialized');
        const fragment = document.createDocumentFragment();
        for (let i = 0; i < 20; i++) {
          const s = document.createElement('span');
          s.style.left = (Math.random() * 100) + '%';
          s.style.top = (Math.random() * 100) + '%';
          s.style.animationDelay = (Math.random() * 8) + 's';
          fragment.appendChild(s);
        }
        starsEl.appendChild(fragment);
      });
    }

    // 4. Animated Counters
    const counters = container.querySelectorAll('[data-tht-count]:not(.counted)');
    if (counters.length > 0 && !reduceMotion) {
      const countObserver = new IntersectionObserver((entries, observer) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            animateCount(entry.target);
            entry.target.classList.add('counted');
            observer.unobserve(entry.target);
          }
        });
      }, { threshold: 0.5 });
      
      counters.forEach(el => countObserver.observe(el));
    } else if (reduceMotion) {
      // Just set to final value if reduced motion
      counters.forEach(el => {
        const target = parseInt(el.getAttribute('data-tht-count'), 10);
        const suffix = el.getAttribute('data-tht-suffix') || '';
        el.textContent = target.toLocaleString() + suffix;
        el.classList.add('counted');
      });
    }
  }

  function animateCount(el) {
    const target = parseInt(el.getAttribute('data-tht-count'), 10) || 0;
    const suffix = el.getAttribute('data-tht-suffix') || '';
    const duration = 1600;
    let startTime = null;
    
    function step(ts) {
      if (!startTime) startTime = ts;
      const progress = Math.min((ts - startTime) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3); // cubic ease-out
      
      el.textContent = Math.floor(eased * target).toLocaleString() + suffix;
      
      if (progress < 1) {
        requestAnimationFrame(step);
      } else {
        el.textContent = target.toLocaleString() + suffix;
      }
    }
    requestAnimationFrame(step);
  }

  // Initialize on load
  document.addEventListener('DOMContentLoaded', () => initAnimations(document));
  // Fallback if already loaded
  if (document.readyState === 'interactive' || document.readyState === 'complete') {
    initAnimations(document);
  }

  // Support Shopify Theme Editor reloads
  document.addEventListener('shopify:section:load', (event) => {
    initAnimations(event.target);
  });
})();
