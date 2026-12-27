(() => {
  const CART_KEY = 'id_coffee_cart';
  const THEME_KEY = 'id_coffee_theme';
  const CURRENCY_KEY = 'id_coffee_currency';
  const RATES_CACHE_KEY = 'id_coffee_fx_rates';

  const CURRENCIES = {
    USD: { code: 'USD', symbol: '$', label: 'USD ($)' },
    INR: { code: 'INR', symbol: '₹', label: 'INR (₹)' },
    GBP: { code: 'GBP', symbol: '£', label: 'GBP (£)' },
    EUR: { code: 'EUR', symbol: '€', label: 'EUR (€)' },
    AED: { code: 'AED', symbol: 'د.إ', label: 'AED (د.إ)' },
  };

  let fxRates = { USD: 1 };

  function getCurrency() {
    const saved = localStorage.getItem(CURRENCY_KEY);
    return CURRENCIES[saved] ? saved : 'USD';
  }

  function setCurrency(code) {
    if (!CURRENCIES[code]) return;
    localStorage.setItem(CURRENCY_KEY, code);
    const sel = document.getElementById('currency-selector');
    if (sel) sel.value = code;
    window.dispatchEvent(new CustomEvent('id:currency-changed', { detail: { currency: code } }));
  }

  async function loadExchangeRates() {
    try {
      const cached = JSON.parse(localStorage.getItem(RATES_CACHE_KEY) || 'null');
      if (cached && cached.rates && Date.now() - cached.ts < 6 * 60 * 60 * 1000) {
        fxRates = { USD: 1, ...cached.rates };
        return;
      }
    } catch {}

    try {
      const res = await fetch('https://open.er-api.com/v6/latest/USD');
      if (res.ok) {
        const data = await res.json();
        if (data && data.rates) {
          fxRates = { USD: 1, ...data.rates };
          localStorage.setItem(RATES_CACHE_KEY, JSON.stringify({ ts: Date.now(), rates: data.rates }));
          window.dispatchEvent(new CustomEvent('id:currency-changed', { detail: { currency: getCurrency() } }));
        }
      }
    } catch {
      // Keep original USD prices if exchange rates cannot load
    }
  }

  // -------------------------------------------------------------------------
  // Theme (Default: Light mode with Light/Dark toggle)
  // -------------------------------------------------------------------------
  function getTheme() {
    return localStorage.getItem(THEME_KEY) || 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) {
      btn.innerHTML =
        theme === 'dark'
          ? '<span aria-hidden="true">☀️</span><span class="hidden sm:inline text-xs font-semibold">Light</span>'
          : '<span aria-hidden="true">🌙</span><span class="hidden sm:inline text-xs font-semibold">Dark</span>';
    }
  }

  function toggleTheme() {
    applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
  }

  // Apply immediately
  applyTheme(getTheme());

  // -------------------------------------------------------------------------
  // Cart Helpers
  // -------------------------------------------------------------------------
  function getCart() {
    try {
      return JSON.parse(localStorage.getItem(CART_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function saveCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    updateCartBadge();
  }

  function addToCart(product, qty = 1) {
    const cart = getCart();
    const idx = cart.findIndex((i) => Number(i.id) === Number(product.id));
    if (idx >= 0) {
      cart[idx].qty += qty;
    } else {
      cart.push({
        id: product.id,
        name: product.name,
        slug: product.slug,
        price: Number(product.price),
        image_url: product.image_url,
        size_label: product.size_label || '',
        qty,
      });
    }
    saveCart(cart);
    showToast(`Added "${product.name}" to your order`);
  }

  function updateCartBadge() {
    const count = getCart().reduce((sum, i) => sum + Number(i.qty || 1), 0);
    document.querySelectorAll('.cart-count-badge').forEach((el) => {
      el.textContent = String(count);
    });
  }

  // -------------------------------------------------------------------------
  // Toast
  // -------------------------------------------------------------------------
  function showToast(message, isError = false) {
    let toast = document.getElementById('id-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'id-toast';
      toast.className =
        'fixed bottom-5 right-5 z-50 px-5 py-3 rounded-xl shadow-2xl text-sm font-semibold pointer-events-none opacity-0 translate-y-2';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.backgroundColor = isError ? '#991b1b' : '#1b1009';
    toast.style.color = '#fae3b4';
    toast.style.border = isError ? '1px solid #f87171' : '1px solid #d4a353';
    toast.classList.remove('opacity-0', 'translate-y-2');
    toast.classList.add('opacity-100', 'translate-y-0');
    clearTimeout(window.__idToastTimer);
    window.__idToastTimer = setTimeout(() => {
      toast.classList.add('opacity-0', 'translate-y-2');
      toast.classList.remove('opacity-100', 'translate-y-0');
    }, 2800);
  }

  // -------------------------------------------------------------------------
  // Shared Header & Footer
  // -------------------------------------------------------------------------
  async function renderLayout() {
    const headerHost = document.getElementById('site-header');
    const footerHost = document.getElementById('site-footer');

    let user = null;
    try {
      const res = await fetch('/api/auth/me');
      if (res.ok) {
        const data = await res.json();
        user = data.user;
      }
    } catch {
      // ignore
    }
    window.__idCurrentUser = user;

    if (headerHost) {
      headerHost.innerHTML = `
        <header class="sticky top-0 z-40 backdrop-blur-md theme-header border-b border-[#d4a353]/25">
          <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-18 py-3 flex items-center justify-between gap-4">
            <a href="index.html" class="flex items-center gap-3 group">
              <img src="images/id-logo.svg" alt="ID Luxury Coffee Logo" class="w-10 h-10 rounded-xl shadow-md group-hover:scale-105 transition" />
              <div>
                <span class="font-serif-display text-2xl font-bold tracking-wider gold-gradient-text leading-none block">ID</span>
                <span class="text-[10px] uppercase tracking-[0.25em] text-[#d4a353]/85 block">Luxury Coffee</span>
              </div>
            </a>

            <nav class="hidden md:flex items-center gap-7 text-sm font-medium">
              <a href="index.html" class="hover:text-[#f6d99c] transition">Home</a>
              <a href="menu.html" class="hover:text-[#f6d99c] transition">Menu</a>
              <a href="index.html#about" class="hover:text-[#f6d99c] transition">Our Story</a>
              <a href="index.html#loyalty" class="hover:text-[#f6d99c] transition">Rewards</a>
              <a href="blogs.html" class="hover:text-[#f6d99c] transition">Journal</a>
              <a href="index.html#contact" class="hover:text-[#f6d99c] transition">Contact</a>
            </nav>

            <div class="flex items-center gap-2.5">
              <select id="currency-selector" aria-label="Select Currency" title="Select Currency"
                class="px-2.5 py-1.5 rounded-full border border-[#d4a353]/50 bg-[#140a05]/80 text-[#f6d99c] text-xs font-semibold cursor-pointer focus:outline-none focus:border-[#d4a353]">
                ${Object.values(CURRENCIES)
                  .map(
                    (c) =>
                      `<option value="${c.code}" ${c.code === getCurrency() ? 'selected' : ''}>${c.label}</option>`
                  )
                  .join('')}
              </select>

              <button id="theme-toggle-btn" type="button" title="Toggle Light / Dark Theme"
                class="px-3 py-1.5 rounded-full border border-[#d4a353]/50 bg-[#d4a353]/15 hover:bg-[#d4a353]/25 text-[#9c6a21] dark:text-[#f6d99c] flex items-center gap-1.5 transition cursor-pointer">
              </button>

              <a href="cart.html" class="relative px-3.5 py-1.5 rounded-full border border-[#d4a353]/50 bg-[#d4a353]/10 hover:bg-[#d4a353]/20 text-sm font-semibold flex items-center gap-2 transition">
                <span>🛒</span>
                <span class="hidden sm:inline">Cart</span>
                <span class="cart-count-badge px-1.5 py-0.5 text-[11px] rounded-full bg-[#d4a353] text-[#160c06] font-bold">0</span>
              </a>

              ${
                user
                  ? `<a href="orders.html" class="px-3.5 py-1.5 rounded-full bg-[#d4a353]/20 border border-[#d4a353]/45 text-[#f6d99c] text-xs sm:text-sm font-semibold hover:bg-[#d4a353]/30 transition">${escapeHtml(user.name.split(' ')[0])} (${user.loyalty_points} pts)</a>`
                  : `<a href="login.html" class="px-4 py-1.5 rounded-full btn-gold text-xs sm:text-sm">Sign In</a>`
              }

              <button id="mobile-menu-btn" type="button" aria-label="Open menu"
                class="md:hidden p-2 rounded-lg border border-[#d4a353]/30 text-[#f6d99c]">
                ☰
              </button>
            </div>
          </div>

          <div id="mobile-nav" class="hidden md:hidden px-4 pb-4 pt-2 border-t border-[#d4a353]/20 space-y-2 text-sm theme-header">
            <a href="index.html" class="block py-1.5 hover:text-[#f6d99c]">Home</a>
            <a href="menu.html" class="block py-1.5 hover:text-[#f6d99c]">Explore Menu</a>
            <a href="index.html#about" class="block py-1.5 hover:text-[#f6d99c]">Our Story</a>
            <a href="index.html#loyalty" class="block py-1.5 hover:text-[#f6d99c]">Loyalty Rewards</a>
            <a href="blogs.html" class="block py-1.5 hover:text-[#f6d99c]">Coffee Journal</a>
            <a href="orders.html" class="block py-1.5 hover:text-[#f6d99c]">My Orders</a>
            <a href="admin.html" class="block py-1.5 text-[#d4a353]">Admin Console</a>
          </div>
        </header>
      `;

      document.getElementById('currency-selector')?.addEventListener('change', (e) => {
        setCurrency(e.target.value);
      });
      document.getElementById('theme-toggle-btn')?.addEventListener('click', toggleTheme);
      document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
        document.getElementById('mobile-nav')?.classList.toggle('hidden');
      });
      applyTheme(getTheme());
    }

    if (footerHost) {
      footerHost.innerHTML = `
        <footer class="theme-footer border-t border-[#d4a353]/25 mt-16">
          <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-10">
            <div class="space-y-4">
              <div class="flex items-center gap-3">
                <img src="images/id-logo.svg" alt="ID Coffee" class="w-11 h-11 rounded-xl" />
                <div>
                  <span class="font-serif-display text-2xl font-bold gold-gradient-text block leading-none">ID</span>
                  <span class="text-[10px] uppercase tracking-[0.25em] text-[#b88435]">Luxury Coffee House</span>
                </div>
              </div>
              <p class="text-sm theme-footer-muted leading-relaxed">
                Small-batch single-origin espresso, 18-hour Kyoto cold brew, and warm golden café craftsmanship delivered fresh to your door.
              </p>
              <div class="flex items-center gap-3 pt-1">
                <a href="https://instagram.com" target="_blank" rel="noopener" aria-label="Instagram" class="w-9 h-9 rounded-full border border-[#d4a353]/35 flex items-center justify-center hover:bg-[#d4a353] hover:text-[#140a05] transition text-xs font-bold">IG</a>
                <a href="https://facebook.com" target="_blank" rel="noopener" aria-label="Facebook" class="w-9 h-9 rounded-full border border-[#d4a353]/35 flex items-center justify-center hover:bg-[#d4a353] hover:text-[#140a05] transition text-xs font-bold">FB</a>
                <a href="https://x.com" target="_blank" rel="noopener" aria-label="X" class="w-9 h-9 rounded-full border border-[#d4a353]/35 flex items-center justify-center hover:bg-[#d4a353] hover:text-[#140a05] transition text-xs font-bold">X</a>
                <a href="https://youtube.com" target="_blank" rel="noopener" aria-label="YouTube" class="w-9 h-9 rounded-full border border-[#d4a353]/35 flex items-center justify-center hover:bg-[#d4a353] hover:text-[#140a05] transition text-xs font-bold">YT</a>
              </div>
            </div>

            <div>
              <h3 class="font-serif-display text-xl font-bold text-[#9c6a21] mb-4">Explore ID</h3>
              <ul class="space-y-2.5 text-sm theme-footer-muted">
                <li><a href="index.html" class="hover:text-[#f6d99c] transition">Home</a></li>
                <li><a href="menu.html" class="hover:text-[#f6d99c] transition">Coffee Menu</a></li>
                <li><a href="index.html#about" class="hover:text-[#f6d99c] transition">Our Story</a></li>
                <li><a href="blogs.html" class="hover:text-[#f6d99c] transition">Coffee Journal</a></li>
                <li><a href="index.html#loyalty" class="hover:text-[#f6d99c] transition">Golden Rewards</a></li>
              </ul>
            </div>

            <div>
              <h3 class="font-serif-display text-xl font-bold text-[#9c6a21] mb-4">Account &amp; Care</h3>
              <ul class="space-y-2.5 text-sm theme-footer-muted">
                <li><a href="login.html" class="hover:text-[#f6d99c] transition">Customer Sign In</a></li>
                <li><a href="register.html" class="hover:text-[#f6d99c] transition">Create Account</a></li>
                <li><a href="orders.html" class="hover:text-[#f6d99c] transition">Track My Orders</a></li>
                <li><a href="cart.html" class="hover:text-[#f6d99c] transition">Shopping Cart</a></li>
                <li><a href="admin.html" class="hover:text-[#f6d99c] transition">Admin Console</a></li>
              </ul>
            </div>

            <div>
              <h3 class="font-serif-display text-xl font-bold text-[#9c6a21] mb-4">Golden Reserve Club</h3>
              <p class="text-sm theme-footer-muted mb-3">Subscribe for seasonal micro-lot drops &amp; exclusive member discounts.</p>
              <form id="footer-newsletter-form" class="flex gap-2">
                <input type="email" name="email" required placeholder="Your email address"
                  class="w-full px-3.5 py-2.5 rounded-xl bg-white/60 dark:bg-white/5 border border-[#d4a353]/40 text-sm focus:outline-none focus:border-[#d4a353]" />
                <button type="submit" class="px-4 py-2.5 rounded-xl btn-gold text-xs whitespace-nowrap">Join</button>
              </form>
              <p class="text-xs text-[#8b735b] mt-3">Free delivery on orders \$25+ • Freshly brewed daily</p>
            </div>
          </div>

          <div class="border-t border-[#d4a353]/15 py-5 text-center text-xs text-[#8b735b]">
            &copy; ${new Date().getFullYear()} ID Luxury Coffee. Crafted with warm golden hospitality.
          </div>
        </footer>
      `;

      document.getElementById('footer-newsletter-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = e.target.email.value.trim();
        const res = await fetch('/api/newsletter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        const data = await res.json();
        if (res.ok) {
          showToast(data.message || 'Subscribed!');
          e.target.reset();
        } else {
          showToast(data.error || 'Subscription failed', true);
        }
      });
    }

    updateCartBadge();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMoney(n) {
    const amount = Number(n || 0);
    const code = getCurrency();
    const rate = fxRates[code];
    if (!rate || code === 'USD') {
      return `$${amount.toFixed(2)}`;
    }
    const symbol = CURRENCIES[code].symbol;
    return `${symbol}${(amount * rate).toFixed(2)}`;
  }

  window.IDApp = {
    getCart,
    saveCart,
    addToCart,
    updateCartBadge,
    showToast,
    escapeHtml,
    formatMoney,
    getCurrency,
    setCurrency,
    renderLayout,
  };

  document.addEventListener('DOMContentLoaded', () => {
    loadExchangeRates();
    renderLayout();
  });
})();
