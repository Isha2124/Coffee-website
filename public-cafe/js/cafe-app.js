window.CafeApp = (() => {
  const CART_KEY = 'id_cafe_cart_v1';

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatINR(amount) {
    return `₹${Number(amount || 0).toFixed(0)}`;
  }

  function fallbackSvg(label = 'ID Café') {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360" viewBox="0 0 480 360">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#3b2314"/>
          <stop offset="100%" stop-color="#8b5a2b"/>
        </linearGradient>
      </defs>
      <rect width="480" height="360" fill="url(#g)"/>
      <circle cx="240" cy="155" r="56" fill="rgba(255,248,238,0.14)"/>
      <text x="240" y="170" text-anchor="middle" font-size="52">☕</text>
      <text x="240" y="245" text-anchor="middle" fill="#f7ead9" font-family="Georgia, serif" font-size="22" font-weight="bold">${escapeHtml(label.slice(0, 26))}</text>
    </svg>`;
    return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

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

  function addToCart(item, qty = 1) {
    const cart = getCart();
    const existing = cart.find((c) => Number(c.id) === Number(item.id));
    if (existing) {
      existing.quantity = Math.min(50, existing.quantity + qty);
    } else {
      cart.push({
        id: item.id,
        name: item.name,
        price: Number(item.price),
        image_url: item.image_url || '',
        size_ml: item.size_ml || '',
        quantity: qty
      });
    }
    saveCart(cart);
    toast(`Added "${item.name}" to cart`);
  }

  function updateCartBadge() {
    const count = getCart().reduce((sum, i) => sum + Number(i.quantity || 0), 0);
    document.querySelectorAll('[data-cart-count]').forEach((el) => {
      el.textContent = count;
    });
  }

  function toast(message, type = 'success') {
    let container = document.getElementById('cafe-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'cafe-toast-container';
      container.className = 'fixed bottom-5 right-5 z-50 flex flex-col gap-2';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `px-4 py-3 rounded-xl shadow-lg text-sm font-medium text-white transition-all ${
      type === 'error' ? 'bg-red-700' : 'bg-[#2c1a10] border border-[#c88a4b]'
    }`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  async function renderHeader(activePage = '') {
    let user = null;
    try {
      const me = await api('/api/auth/me');
      user = me.user || null;
    } catch {}

    const navLinks = [
      { href: '/', label: 'Home', id: 'home' },
      { href: '/menu', label: 'Menu', id: 'menu' },
      { href: '/blogs', label: 'Brew Journal', id: 'blogs' },
      { href: '/orders', label: 'Orders', id: 'orders' }
    ];
    if (user && user.role === 'admin') {
      navLinks.push({ href: '/admin', label: 'Admin', id: 'admin' });
    }

    const header = document.getElementById('site-header');
    if (header) {
      header.innerHTML = `
        <header class="sticky top-0 z-40 bg-[#faf5ee]/95 backdrop-blur border-b border-[#e5d5c3]">
          <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
            <a href="/" class="flex items-center gap-2.5 font-serif text-xl font-bold text-[#2c1a10]">
              <span class="w-9 h-9 rounded-full bg-[#2c1a10] text-[#f5d5a8] flex items-center justify-center text-sm font-bold">ID</span>
              <span>ID Coffee &amp; Shakes</span>
            </a>
            <nav class="hidden md:flex items-center gap-6 text-sm font-medium">
              ${navLinks
                .map(
                  (l) =>
                    `<a href="${l.href}" class="${
                      activePage === l.id ? 'text-[#9c5a25] font-semibold' : 'text-[#5b4434] hover:text-[#2c1a10]'
                    }">${l.label}</a>`
                )
                .join('')}
            </nav>
            <div class="flex items-center gap-3">
              <a href="/cart" class="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#2c1a10] text-[#faf5ee] text-sm font-medium hover:bg-[#43291a]">
                <span>Cart</span>
                <span data-cart-count class="px-2 py-0.5 rounded-full bg-[#c88a4b] text-[#2c1a10] text-xs font-bold">0</span>
              </a>
              ${
                user
                  ? `<span class="hidden sm:inline text-xs text-[#5b4434]">Hi, <strong>${escapeHtml(user.name)}</strong></span>
                     <button id="logout-btn" class="px-3 py-1.5 rounded-full border border-[#d6bfa7] text-xs font-semibold text-[#2c1a10] hover:bg-[#efe3d3]">Sign Out</button>`
                  : `<a href="/login" class="px-3.5 py-2 rounded-full border border-[#d6bfa7] text-sm font-medium text-[#2c1a10] hover:bg-[#efe3d3]">Sign In</a>`
              }
            </div>
          </div>
        </header>
      `;

      document.getElementById('logout-btn')?.addEventListener('click', async () => {
        await api('/api/auth/logout', { method: 'POST' });
        location.href = '/';
      });
    }
    updateCartBadge();
    return user;
  }

  function itemCardHtml(item) {
    const fb = fallbackSvg(item.name);
    return `
      <article class="cafe-card bg-white rounded-2xl border border-[#eadbc9] overflow-hidden shadow-sm flex flex-col">
        <div class="relative h-48 bg-[#f3e8da] overflow-hidden">
          <img src="${escapeHtml(item.image_url || fb)}" onerror="this.onerror=null;this.src='${fb}'" alt="${escapeHtml(item.name)}" class="w-full h-full object-cover" />
          ${item.badge ? `<span class="absolute top-3 left-3 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#2c1a10] text-[#f5d5a8]">${escapeHtml(item.badge)}</span>` : ''}
          ${item.size_ml ? `<span class="absolute bottom-3 right-3 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white/90 text-[#2c1a10]">${escapeHtml(item.size_ml)}</span>` : ''}
        </div>
        <div class="p-5 flex-1 flex flex-col justify-between gap-4">
          <div>
            <div class="text-xs font-semibold uppercase tracking-wider text-[#9c5a25]">${escapeHtml(item.category_icon || '☕')} ${escapeHtml(item.category_name || '')}</div>
            <h3 class="font-serif text-xl font-bold text-[#2c1a10] mt-1">${escapeHtml(item.name)}</h3>
            <p class="text-sm text-[#6b5344] mt-1.5 line-clamp-2">${escapeHtml(item.description || '')}</p>
          </div>
          <div class="flex items-center justify-between pt-3 border-t border-[#f2e6d8]">
            <div>
              <span class="text-lg font-bold text-[#2c1a10]">${formatINR(item.price)}</span>
              ${item.compare_price ? `<span class="text-xs line-through text-[#9b8576] ml-1.5">${formatINR(item.compare_price)}</span>` : ''}
            </div>
            <button type="button" data-add-item='${escapeHtml(JSON.stringify({ id: item.id, name: item.name, price: item.price, image_url: item.image_url, size_ml: item.size_ml }))}' class="px-4 py-2 rounded-full bg-[#2c1a10] text-[#faf5ee] text-xs font-semibold hover:bg-[#492c1b]">
              + Add to Cart
            </button>
          </div>
        </div>
      </article>
    `;
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add-item]');
    if (!btn) return;
    try {
      const item = JSON.parse(btn.dataset.addItem);
      addToCart(item, 1);
    } catch {}
  });

  return {
    escapeHtml,
    formatINR,
    fallbackSvg,
    api,
    getCart,
    saveCart,
    addToCart,
    updateCartBadge,
    toast,
    renderHeader,
    itemCardHtml
  };
})();
