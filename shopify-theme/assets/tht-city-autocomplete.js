/* tht-city-autocomplete.js
 * Lightweight, dependency-free city type-ahead for The Hope Tarot intake forms.
 *
 * Wires every <input data-city-autocomplete>: after MIN_CHARS typed characters it
 * shows matching cities from a bundled list (India-first + major world cities),
 * fully keyboard- and touch-navigable. Free typing is ALWAYS allowed — the list
 * only suggests, it never restricts, so a city that isn't listed can still be
 * typed and submitted. No network calls, no API key, works offline.
 *
 * Usage: add `data-city-autocomplete` to the city <input> and load this file once.
 */
(function () {
  if (window.__thtCityAC) return; // idempotent — safe to include from two sections
  window.__thtCityAC = true;

  var MIN_CHARS = 3;
  var MAX_RESULTS = 8;

  // India-first (the funnel is India-heavy) + major world cities. Stored as
  // "City, Country" so the value matches the "City, Country" placeholder.
  var CITIES = [
    'Mumbai, India','Delhi, India','New Delhi, India','Bengaluru, India','Bangalore, India',
    'Hyderabad, India','Ahmedabad, India','Chennai, India','Kolkata, India','Surat, India',
    'Pune, India','Jaipur, India','Lucknow, India','Kanpur, India','Nagpur, India',
    'Indore, India','Thane, India','Bhopal, India','Visakhapatnam, India','Patna, India',
    'Vadodara, India','Ghaziabad, India','Ludhiana, India','Agra, India','Nashik, India',
    'Faridabad, India','Meerut, India','Rajkot, India','Varanasi, India','Srinagar, India',
    'Amritsar, India','Prayagraj, India','Allahabad, India','Ranchi, India','Coimbatore, India',
    'Jabalpur, India','Gwalior, India','Vijayawada, India','Jodhpur, India','Madurai, India',
    'Raipur, India','Kota, India','Chandigarh, India','Guwahati, India','Mysuru, India',
    'Mysore, India','Tiruchirappalli, India','Bareilly, India','Aligarh, India','Moradabad, India',
    'Gurugram, India','Gurgaon, India','Noida, India','Jalandhar, India','Bhubaneswar, India',
    'Salem, India','Warangal, India','Guntur, India','Saharanpur, India','Gorakhpur, India',
    'Bikaner, India','Amravati, India','Jamshedpur, India','Bhilai, India','Cuttack, India',
    'Kochi, India','Cochin, India','Bhavnagar, India','Dehradun, India','Durgapur, India',
    'Asansol, India','Nanded, India','Kolhapur, India','Ajmer, India','Jamnagar, India',
    'Ujjain, India','Siliguri, India','Jhansi, India','Jammu, India','Mangaluru, India',
    'Mangalore, India','Erode, India','Belgaum, India','Tirunelveli, India','Gaya, India',
    'Jalgaon, India','Udaipur, India','Tirupur, India','Kozhikode, India','Calicut, India',
    'Kurnool, India','Rajahmundry, India','Bilaspur, India','Shahjahanpur, India','Thrissur, India',
    'Alwar, India','Kakinada, India','Nizamabad, India','Tumkur, India','Hisar, India',
    'Rohtak, India','Panipat, India','Darbhanga, India','Tirupati, India','Karnal, India',
    'Bathinda, India','Shimla, India','Ratlam, India','Durg, India','Shillong, India',
    'Imphal, India','Aizawl, India','Puducherry, India','Pondicherry, India','Haridwar, India',
    'Rishikesh, India','Thanjavur, India','Vellore, India','Anand, India','Bhiwani, India',
    'Ambala, India','Sonipat, India','Sikar, India','Bhilwara, India','Pali, India',
    'Sri Ganganagar, India','Secunderabad, India','Navi Mumbai, India','Kalyan, India','Vasai, India',
    'Panaji, India','Goa, India','Nellore, India','Ongole, India','Kadapa, India',
    'Anantapur, India','Karimnagar, India','Khammam, India','Dhanbad, India','Bokaro, India',
    'Muzaffarpur, India','Bhagalpur, India','Purnia, India','Katihar, India','Rewa, India',
    'Satna, India','Sagar, India','Ratnagiri, India','Solapur, India','Sangli, India',
    'London, UK','Manchester, UK','Birmingham, UK','Leicester, UK','Leeds, UK',
    'Glasgow, UK','Edinburgh, UK','Dublin, Ireland','New York, USA','Los Angeles, USA',
    'Chicago, USA','Houston, USA','Dallas, USA','San Francisco, USA','San Jose, USA',
    'Seattle, USA','Boston, USA','Atlanta, USA','Washington, USA','Philadelphia, USA',
    'Phoenix, USA','Austin, USA','New Jersey, USA','Toronto, Canada','Vancouver, Canada',
    'Calgary, Canada','Edmonton, Canada','Ottawa, Canada','Montreal, Canada','Mississauga, Canada',
    'Brampton, Canada','Dubai, UAE','Abu Dhabi, UAE','Sharjah, UAE','Doha, Qatar',
    'Riyadh, Saudi Arabia','Jeddah, Saudi Arabia','Dammam, Saudi Arabia','Kuwait City, Kuwait','Muscat, Oman',
    'Manama, Bahrain','Singapore','Kuala Lumpur, Malaysia','Bangkok, Thailand','Jakarta, Indonesia',
    'Manila, Philippines','Hong Kong','Tokyo, Japan','Seoul, South Korea','Shanghai, China',
    'Sydney, Australia','Melbourne, Australia','Brisbane, Australia','Perth, Australia','Auckland, New Zealand',
    'Wellington, New Zealand','Paris, France','Berlin, Germany','Frankfurt, Germany','Amsterdam, Netherlands',
    'Rome, Italy','Madrid, Spain','Barcelona, Spain','Lisbon, Portugal','Zurich, Switzerland',
    'Geneva, Switzerland','Vienna, Austria','Brussels, Belgium','Stockholm, Sweden','Oslo, Norway',
    'Copenhagen, Denmark','Moscow, Russia','Istanbul, Turkey','Cape Town, South Africa','Johannesburg, South Africa',
    'Nairobi, Kenya','Lagos, Nigeria','Cairo, Egypt','Colombo, Sri Lanka','Kathmandu, Nepal',
    'Dhaka, Bangladesh','Karachi, Pakistan','Lahore, Pakistan','Islamabad, Pakistan'
  ];

  function injectStyles() {
    if (document.getElementById('tht-ac-styles')) return;
    var css =
      '.tht-ac{position:relative;display:block;}' +
      '.tht-ac-menu{position:absolute;left:0;right:0;top:calc(100% + 6px);margin:0;padding:6px;' +
        'list-style:none;background:#fff;border:1px solid rgba(158,66,89,0.18);border-radius:12px;' +
        'box-shadow:0 18px 40px -16px rgba(43,24,29,0.35);z-index:60;max-height:264px;overflow-y:auto;-webkit-overflow-scrolling:touch;}' +
      '.tht-ac-item{padding:11px 12px;border-radius:8px;font-size:0.95rem;color:#3a2a2e;cursor:pointer;line-height:1.3;}' +
      '.tht-ac-item:hover,.tht-ac-item.is-active{background:rgba(158,66,89,0.10);color:#7d2f45;}' +
      '.tht-ac-empty{padding:10px 12px;font-size:0.85rem;color:#8a6b72;}';
    var el = document.createElement('style');
    el.id = 'tht-ac-styles';
    el.textContent = css;
    document.head.appendChild(el);
  }

  function match(q) {
    q = String(q || '').trim().toLowerCase();
    if (q.length < MIN_CHARS) return [];
    var starts = [], contains = [];
    for (var i = 0; i < CITIES.length; i++) {
      var c = CITIES[i], idx = c.toLowerCase().indexOf(q);
      if (idx === 0) starts.push(c);
      else if (idx > 0) contains.push(c);
    }
    return starts.concat(contains).slice(0, MAX_RESULTS);
  }

  function wire(input) {
    if (input.__acWired) return;
    input.__acWired = true;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');

    var wrap = document.createElement('div');
    wrap.className = 'tht-ac';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    var menu = document.createElement('ul');
    menu.className = 'tht-ac-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    wrap.appendChild(menu);

    var items = [], active = -1;

    function close() { menu.hidden = true; menu.innerHTML = ''; items = []; active = -1; input.setAttribute('aria-expanded', 'false'); }
    function choose(val) {
      input.value = val;
      close();
      // Let the theme's validation clear its error state and pick up the value.
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function setActive(i) {
      if (!items.length) return;
      active = (i + items.length) % items.length;
      for (var k = 0; k < items.length; k++) items[k].classList.toggle('is-active', k === active);
      items[active].scrollIntoView({ block: 'nearest' });
    }
    function render(list) {
      menu.innerHTML = '';
      items = [];
      active = -1;
      if (!list.length) { close(); return; }
      list.forEach(function (c) {
        var li = document.createElement('li');
        li.className = 'tht-ac-item';
        li.setAttribute('role', 'option');
        li.textContent = c;
        // mousedown (not click) so it fires before the input's blur closes the menu.
        li.addEventListener('mousedown', function (e) { e.preventDefault(); choose(c); });
        menu.appendChild(li);
        items.push(li);
      });
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    }

    input.addEventListener('input', function () { render(match(input.value)); });
    input.addEventListener('focus', function () { if (input.value.trim().length >= MIN_CHARS) render(match(input.value)); });
    input.addEventListener('keydown', function (e) {
      if (menu.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
      else if (e.key === 'Enter') { if (active >= 0) { e.preventDefault(); choose(items[active].textContent); } }
      else if (e.key === 'Escape') { close(); }
    });
    // Delay so a tap on a suggestion (mousedown) registers before the menu closes.
    input.addEventListener('blur', function () { setTimeout(close, 150); });
  }

  function init() {
    injectStyles();
    var inputs = document.querySelectorAll('input[data-city-autocomplete]');
    for (var i = 0; i < inputs.length; i++) wire(inputs[i]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
