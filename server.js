require('dotenv').config();

const express = require('express');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  initDb,
  all,
  get,
  run,
  sha1,
  verifySha1,
  slugify,
} = require('./db');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update(`id-luxury-coffee-${__dirname}`).digest('hex');

const USER_COOKIE = 'id_user_session';
const ADMIN_COOKIE = 'id_admin_session';

app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// ---------------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------------
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function setSessionCookie(res, cookieName, payload) {
  const token = signToken({
    ...payload,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  });
  res.cookie(cookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

function getCurrentUser(req) {
  const parsed = verifyToken(req.cookies[USER_COOKIE]);
  if (!parsed || parsed.role !== 'user') return null;
  return get(
    'SELECT id, name, email, contact_no, address, loyalty_points, created_at FROM users WHERE id = ?',
    [parsed.id]
  );
}

function getCurrentAdmin(req) {
  const parsed = verifyToken(req.cookies[ADMIN_COOKIE]);
  if (!parsed || parsed.role !== 'admin') return null;
  return get('SELECT id, email, created_at FROM admins WHERE id = ?', [parsed.id]);
}

function requireUser(req, res, next) {
  const user = getCurrentUser(req);
  if (!user) return res.status(401).json({ error: 'Please sign in to continue.' });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  const admin = getCurrentAdmin(req);
  if (!admin) return res.status(401).json({ error: 'Admin authentication required.' });
  req.admin = admin;
  next();
}

function getBaseUrl(req) {
  if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  return `${proto}://${req.get('host')}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function validateContactNo(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits || digits.length > 10 || digits.length < 7) return null;
  return digits;
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'id-luxury-coffee', timestamp: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// User Auth (SHA1 password hashing)
// ---------------------------------------------------------------------------
app.post('/api/auth/register', (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const contactNo = validateContactNo(req.body.contact_no);
  const address = String(req.body.address || '').trim();
  const password = String(req.body.password || '');

  if (!name || name.length < 2) {
    return res.status(400).json({ error: 'Please enter your full name.' });
  }
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (!contactNo) {
    return res
      .status(400)
      .json({ error: 'Contact No. must be 7 to 10 digits (maximum 10 digits).' });
  }
  if (!address || address.length < 5) {
    return res.status(400).json({ error: 'Please enter your delivery address.' });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }

  const existing = get('SELECT id FROM users WHERE email = ?', [email]);
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  const result = run(
    'INSERT INTO users (name, email, contact_no, address, password_sha1, loyalty_points) VALUES (?, ?, ?, ?, ?, 100)',
    [name, email, contactNo, address, sha1(password)]
  );

  const user = get(
    'SELECT id, name, email, contact_no, address, loyalty_points, created_at FROM users WHERE id = ?',
    [result.lastInsertRowid]
  );
  setSessionCookie(res, USER_COOKIE, { role: 'user', id: user.id });
  res.status(201).json({ user });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const row = get('SELECT * FROM users WHERE email = ?', [email]);
  if (!row || !verifySha1(password, row.password_sha1)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  setSessionCookie(res, USER_COOKIE, { role: 'user', id: row.id });
  res.json({
    user: {
      id: row.id,
      name: row.name,
      email: row.email,
      contact_no: row.contact_no,
      address: row.address,
      loyalty_points: row.loyalty_points,
      created_at: row.created_at,
    },
  });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie(USER_COOKIE);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: getCurrentUser(req) });
});

// ---------------------------------------------------------------------------
// Admin Auth
// ---------------------------------------------------------------------------
app.post('/api/admin/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const admin = get('SELECT * FROM admins WHERE email = ?', [email]);
  if (!admin || !verifySha1(password, admin.password_sha1)) {
    return res.status(401).json({ error: 'Invalid admin credentials.' });
  }
  setSessionCookie(res, ADMIN_COOKIE, { role: 'admin', id: admin.id });
  res.json({ admin: { id: admin.id, email: admin.email } });
});

app.post('/api/admin/logout', (req, res) => {
  res.clearCookie(ADMIN_COOKIE);
  res.json({ ok: true });
});

app.get('/api/admin/me', (req, res) => {
  res.json({ admin: getCurrentAdmin(req) });
});

// ---------------------------------------------------------------------------
// Public Storefront Catalog & Discounts
// ---------------------------------------------------------------------------
app.get('/api/categories', (req, res) => {
  const categories = all('SELECT * FROM categories ORDER BY sort_order ASC, id ASC');
  res.json({ categories });
});

app.get('/api/products', (req, res) => {
  const { category, popular, q } = req.query;
  let sql = `
    SELECT p.*, c.name AS category_name, c.slug AS category_slug
    FROM products p
    LEFT JOIN categories c ON p.category_id = c.id
    WHERE 1=1
  `;
  const params = [];
  if (category && category !== 'all') {
    sql += ' AND c.slug = ?';
    params.push(String(category));
  }
  if (popular === '1' || popular === 'true') {
    sql += ' AND p.is_popular = 1';
  }
  if (q && String(q).trim()) {
    sql += ' AND (LOWER(p.name) LIKE ? OR LOWER(p.tasting_notes) LIKE ? OR LOWER(p.description) LIKE ?)';
    const term = `%${String(q).trim().toLowerCase()}%`;
    params.push(term, term, term);
  }
  sql += ' ORDER BY p.is_popular DESC, p.id ASC';
  res.json({ products: all(sql, params) });
});

app.get('/api/products/:slug', (req, res) => {
  const product = get(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug
     FROM products p LEFT JOIN categories c ON p.category_id = c.id
     WHERE p.slug = ?`,
    [req.params.slug]
  );
  if (!product) return res.status(404).json({ error: 'Product not found.' });
  res.json({ product });
});

app.get('/api/discounts/active', (req, res) => {
  const discounts = all(
    'SELECT id, code, type, value, min_order, description FROM discounts WHERE active = 1 ORDER BY id DESC'
  );
  res.json({ discounts });
});

function computeDiscount(code, subtotal) {
  if (!code || !String(code).trim()) return { discountAmount: 0, discount: null };
  const cleanCode = String(code).trim().toUpperCase();
  const disc = get('SELECT * FROM discounts WHERE UPPER(code) = ? AND active = 1', [cleanCode]);
  if (!disc) return { error: 'Invalid or inactive discount code.' };
  if (subtotal < Number(disc.min_order || 0)) {
    return { error: `Minimum order of $${Number(disc.min_order).toFixed(2)} required for ${disc.code}.` };
  }
  let amount =
    disc.type === 'percent'
      ? (subtotal * Number(disc.value)) / 100
      : Number(disc.value);
  amount = Math.min(subtotal, Math.round(amount * 100) / 100);
  return { discountAmount: amount, discount: disc };
}

app.post('/api/discounts/validate', (req, res) => {
  const subtotal = Number(req.body.subtotal || 0);
  const { error, discountAmount, discount } = computeDiscount(req.body.code, subtotal);
  if (error) return res.status(400).json({ error });
  res.json({ valid: true, discountAmount, discount });
});

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------
function createOrderRecord({
  userId = null,
  customerName,
  customerEmail,
  contactNo,
  shippingAddress,
  rawItems,
  discountCode,
  paymentMethod,
  placedBy = 'customer',
  notes = '',
}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { error: 'Cart is empty.' };
  }
  const cleanContact = validateContactNo(contactNo);
  if (!cleanContact) {
    return { error: 'Contact No. must be 7 to 10 digits (maximum 10 digits).' };
  }
  if (!customerName || !shippingAddress) {
    return { error: 'Customer name and delivery address are required.' };
  }

  const verifiedItems = [];
  let subtotal = 0;

  for (const item of rawItems) {
    const qty = Math.max(1, Math.min(50, Number(item.qty || item.quantity || 1)));
    const prod = get('SELECT * FROM products WHERE id = ?', [Number(item.product_id || item.id)]);
    if (!prod) {
      return { error: `Product ID ${item.product_id || item.id} not found.` };
    }
    const lineTotal = Math.round(Number(prod.price) * qty * 100) / 100;
    subtotal += lineTotal;
    verifiedItems.push({
      product_id: prod.id,
      name: prod.name,
      slug: prod.slug,
      price: Number(prod.price),
      qty,
      line_total: lineTotal,
      image_url: prod.image_url,
    });
  }

  subtotal = Math.round(subtotal * 100) / 100;
  let discountAmount = 0;
  let appliedCode = '';
  if (discountCode && String(discountCode).trim()) {
    const resDisc = computeDiscount(discountCode, subtotal);
    if (resDisc.error) return { error: resDisc.error };
    discountAmount = resDisc.discountAmount;
    appliedCode = resDisc.discount.code;
  }

  const afterDiscount = Math.max(0, subtotal - discountAmount);
  const deliveryFee = afterDiscount >= 25 ? 0 : 3.5;
  const total = Math.round((afterDiscount + deliveryFee) * 100) / 100;
  const orderNumber = `ID-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

  const insertRes = run(
    `INSERT INTO orders (
      order_number, user_id, customer_name, customer_email, contact_no,
      shipping_address, items_json, subtotal, discount_code, discount_amount,
      delivery_fee, total, payment_method, status, placed_by, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?)`,
    [
      orderNumber,
      userId,
      customerName,
      customerEmail || '',
      cleanContact,
      shippingAddress,
      JSON.stringify(verifiedItems),
      subtotal,
      appliedCode,
      discountAmount,
      deliveryFee,
      total,
      paymentMethod || 'Card / Online',
      placedBy,
      notes || '',
    ]
  );

  if (userId) {
    const earnedPoints = Math.max(10, Math.floor(total * 10));
    run('UPDATE users SET loyalty_points = loyalty_points + ? WHERE id = ?', [earnedPoints, userId]);
  }

  const order = get('SELECT * FROM orders WHERE id = ?', [insertRes.lastInsertRowid]);
  return { order };
}

app.post('/api/orders', (req, res) => {
  const user = getCurrentUser(req);
  const result = createOrderRecord({
    userId: user ? user.id : null,
    customerName: String(req.body.customer_name || (user ? user.name : '')).trim(),
    customerEmail: String(req.body.customer_email || (user ? user.email : '')).trim(),
    contactNo: req.body.contact_no || (user ? user.contact_no : ''),
    shippingAddress: String(req.body.shipping_address || (user ? user.address : '')).trim(),
    rawItems: req.body.items,
    discountCode: req.body.discount_code,
    paymentMethod: req.body.payment_method,
    placedBy: 'customer',
    notes: String(req.body.notes || '').trim(),
  });

  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json({ order: result.order });
});

app.get('/api/orders/my', requireUser, (req, res) => {
  const orders = all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC', [req.user.id]);
  res.json({ orders, loyalty_points: req.user.loyalty_points });
});

// ---------------------------------------------------------------------------
// Blogs, Newsletter, Contact
// ---------------------------------------------------------------------------
app.get('/api/blogs', (req, res) => {
  const blogs = all('SELECT * FROM blogs WHERE published = 1 ORDER BY id DESC');
  res.json({ blogs });
});

app.get('/api/blogs/:slug', (req, res) => {
  const blog = get('SELECT * FROM blogs WHERE slug = ? AND published = 1', [req.params.slug]);
  if (!blog) return res.status(404).json({ error: 'Article not found.' });
  res.json({ blog });
});

app.post('/api/newsletter', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }
  const existing = get('SELECT id FROM newsletter_subscribers WHERE email = ?', [email]);
  if (!existing) {
    run('INSERT INTO newsletter_subscribers (email) VALUES (?)', [email]);
  }
  res.status(201).json({ ok: true, message: 'Welcome to ID Golden Reserve Club!' });
});

app.post('/api/contact', (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim();
  const subject = String(req.body.subject || '').trim();
  const message = String(req.body.message || '').trim();
  if (!name || !email || !message) {
    return res.status(400).json({ error: 'Name, email, and message are required.' });
  }
  run('INSERT INTO contact_messages (name, email, subject, message) VALUES (?, ?, ?, ?)', [
    name,
    email,
    subject,
    message,
  ]);
  res.status(201).json({ ok: true, message: 'Thank you! Our concierge will reply shortly.' });
});

// ---------------------------------------------------------------------------
// Admin Controls (Categories, Items/Prices, Discounts, View/Place Orders)
// ---------------------------------------------------------------------------
app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const stats = {
    categories: get('SELECT COUNT(*) AS cnt FROM categories').cnt,
    products: get('SELECT COUNT(*) AS cnt FROM products').cnt,
    orders: get('SELECT COUNT(*) AS cnt FROM orders').cnt,
    revenue: get("SELECT COALESCE(SUM(total), 0) AS total FROM orders WHERE status != 'Cancelled'")
      .total,
    discounts: get('SELECT COUNT(*) AS cnt FROM discounts WHERE active = 1').cnt,
    users: get('SELECT COUNT(*) AS cnt FROM users').cnt,
    subscribers: get('SELECT COUNT(*) AS cnt FROM newsletter_subscribers').cnt,
  };
  res.json({ stats });
});

app.get('/api/admin/categories', requireAdmin, (req, res) => {
  res.json({ categories: all('SELECT * FROM categories ORDER BY sort_order ASC, id ASC') });
});

app.post('/api/admin/categories', requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim();
  const description = String(req.body.description || '').trim();
  const imageUrl = String(req.body.image_url || '/images/prod-espresso.jpg').trim();
  if (!name) return res.status(400).json({ error: 'Category name is required.' });
  const slug = slugify(name);
  const existing = get('SELECT id FROM categories WHERE slug = ? OR LOWER(name) = ?', [
    slug,
    name.toLowerCase(),
  ]);
  if (existing) return res.status(409).json({ error: 'Category already exists.' });
  const r = run(
    'INSERT INTO categories (name, slug, description, image_url) VALUES (?, ?, ?, ?)',
    [name, slug, description, imageUrl]
  );
  res.status(201).json({ category: get('SELECT * FROM categories WHERE id = ?', [r.lastInsertRowid]) });
});

app.delete('/api/admin/categories/:id', requireAdmin, (req, res) => {
  run('DELETE FROM categories WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

app.get('/api/admin/products', requireAdmin, (req, res) => {
  const products = all(
    `SELECT p.*, c.name AS category_name FROM products p
     LEFT JOIN categories c ON p.category_id = c.id ORDER BY p.id DESC`
  );
  res.json({ products });
});

app.post('/api/admin/products', requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim();
  const price = Number(req.body.price);
  if (!name || Number.isNaN(price) || price <= 0) {
    return res.status(400).json({ error: 'Valid product name and positive price are required.' });
  }
  let slug = slugify(name);
  if (get('SELECT id FROM products WHERE slug = ?', [slug])) {
    slug = `${slug}-${Date.now().toString().slice(-4)}`;
  }
  const r = run(
    `INSERT INTO products (
      category_id, name, slug, subtitle, description, roast_level, origin,
      tasting_notes, size_label, price, compare_at_price, image_url, is_popular, in_stock, stock_qty
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      req.body.category_id ? Number(req.body.category_id) : null,
      name,
      slug,
      String(req.body.subtitle || 'Artisanal Craft Brew').trim(),
      String(req.body.description || 'Handcrafted luxury coffee by ID.').trim(),
      String(req.body.roast_level || 'Medium-Dark').trim(),
      String(req.body.origin || 'Single Origin').trim(),
      String(req.body.tasting_notes || 'Cocoa, Caramel, Roasted Almond').trim(),
      String(req.body.size_label || '300ml').trim(),
      price,
      req.body.compare_at_price ? Number(req.body.compare_at_price) : null,
      String(req.body.image_url || '/images/prod-espresso-gold.jpg').trim(),
      req.body.is_popular ? 1 : 0,
      Number(req.body.stock_qty || 50),
    ]
  );
  res.status(201).json({ product: get('SELECT * FROM products WHERE id = ?', [r.lastInsertRowid]) });
});

app.patch('/api/admin/products/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const existing = get('SELECT * FROM products WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Product not found.' });
  run(
    `UPDATE products SET
      name = ?, price = ?, is_popular = ?, in_stock = ?, category_id = ?
     WHERE id = ?`,
    [
      req.body.name !== undefined ? String(req.body.name).trim() : existing.name,
      req.body.price !== undefined ? Number(req.body.price) : existing.price,
      req.body.is_popular !== undefined ? (req.body.is_popular ? 1 : 0) : existing.is_popular,
      req.body.in_stock !== undefined ? (req.body.in_stock ? 1 : 0) : existing.in_stock,
      req.body.category_id !== undefined ? Number(req.body.category_id) : existing.category_id,
      id,
    ]
  );
  res.json({ product: get('SELECT * FROM products WHERE id = ?', [id]) });
});

app.delete('/api/admin/products/:id', requireAdmin, (req, res) => {
  run('DELETE FROM products WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

app.get('/api/admin/discounts', requireAdmin, (req, res) => {
  res.json({ discounts: all('SELECT * FROM discounts ORDER BY id DESC') });
});

app.post('/api/admin/discounts', requireAdmin, (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const type = req.body.type === 'fixed' ? 'fixed' : 'percent';
  const value = Number(req.body.value);
  const minOrder = Number(req.body.min_order || 0);
  const description = String(req.body.description || '').trim();

  if (!code || Number.isNaN(value) || value <= 0) {
    return res.status(400).json({ error: 'Valid code and positive discount value are required.' });
  }
  if (get('SELECT id FROM discounts WHERE UPPER(code) = ?', [code])) {
    return res.status(409).json({ error: 'Discount code already exists.' });
  }
  const r = run(
    'INSERT INTO discounts (code, type, value, min_order, description, active) VALUES (?, ?, ?, ?, ?, 1)',
    [code, type, value, minOrder, description]
  );
  res.status(201).json({ discount: get('SELECT * FROM discounts WHERE id = ?', [r.lastInsertRowid]) });
});

app.patch('/api/admin/discounts/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const existing = get('SELECT * FROM discounts WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Discount not found.' });
  const active = req.body.active !== undefined ? (req.body.active ? 1 : 0) : existing.active;
  run('UPDATE discounts SET active = ? WHERE id = ?', [active, id]);
  res.json({ discount: get('SELECT * FROM discounts WHERE id = ?', [id]) });
});

app.delete('/api/admin/discounts/:id', requireAdmin, (req, res) => {
  run('DELETE FROM discounts WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

app.get('/api/admin/orders', requireAdmin, (req, res) => {
  res.json({ orders: all('SELECT * FROM orders ORDER BY id DESC') });
});

app.post('/api/admin/orders', requireAdmin, (req, res) => {
  const result = createOrderRecord({
    userId: req.body.user_id ? Number(req.body.user_id) : null,
    customerName: String(req.body.customer_name || '').trim(),
    customerEmail: String(req.body.customer_email || '').trim(),
    contactNo: req.body.contact_no,
    shippingAddress: String(req.body.shipping_address || '').trim(),
    rawItems: req.body.items,
    discountCode: req.body.discount_code,
    paymentMethod: req.body.payment_method || 'In-Store / Admin POS',
    placedBy: 'admin',
    notes: String(req.body.notes || 'Placed by Admin').trim(),
  });
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json({ order: result.order });
});

app.patch('/api/admin/orders/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const allowed = ['Pending', 'Brewing', 'Out for Delivery', 'Delivered', 'Cancelled'];
  const status = String(req.body.status || '');
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: 'Invalid order status.' });
  }
  run('UPDATE orders SET status = ? WHERE id = ?', [status, id]);
  res.json({ order: get('SELECT * FROM orders WHERE id = ?', [id]) });
});

app.get('/api/admin/users', requireAdmin, (req, res) => {
  res.json({
    users: all(
      'SELECT id, name, email, contact_no, address, loyalty_points, created_at FROM users ORDER BY id DESC'
    ),
  });
});

// ---------------------------------------------------------------------------
// SEO: robots.txt & sitemap.xml
// ---------------------------------------------------------------------------
app.get('/robots.txt', (req, res) => {
  const base = getBaseUrl(req);
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${base}/sitemap.xml\n`
  );
});

app.get('/sitemap.xml', (req, res) => {
  const base = getBaseUrl(req);
  const products = all('SELECT slug, created_at FROM products');
  const blogs = all('SELECT slug, created_at FROM blogs WHERE published = 1');

  const urls = [
    { loc: `${base}/`, priority: '1.0', changefreq: 'daily' },
    { loc: `${base}/menu`, priority: '0.9', changefreq: 'daily' },
    { loc: `${base}/blogs`, priority: '0.8', changefreq: 'weekly' },
    { loc: `${base}/login`, priority: '0.5', changefreq: 'monthly' },
    { loc: `${base}/register`, priority: '0.5', changefreq: 'monthly' },
  ];

  for (const p of products) {
    urls.push({ loc: `${base}/product/${p.slug}`, priority: '0.8', changefreq: 'weekly' });
  }
  for (const b of blogs) {
    urls.push({ loc: `${base}/blogs/${b.slug}`, priority: '0.7', changefreq: 'monthly' });
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escapeHtml(u.loc)}</loc>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n')}\n</urlset>`;

  res.type('application/xml').send(xml);
});

// ---------------------------------------------------------------------------
// Static & SSR SEO Pages
// ---------------------------------------------------------------------------
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

app.get('/product/:slug', (req, res) => {
  const product = get(
    `SELECT p.*, c.name AS category_name FROM products p
     LEFT JOIN categories c ON p.category_id = c.id WHERE p.slug = ?`,
    [req.params.slug]
  );
  const filePath = path.join(PUBLIC_DIR, 'product.html');
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  let html = fs.readFileSync(filePath, 'utf8');
  if (product) {
    const base = getBaseUrl(req);
    const title = `${product.name} | ID Luxury Coffee`;
    const desc = product.description || product.subtitle;
    const ld = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.name,
      description: desc,
      image: `${base}${product.image_url}`,
      brand: { '@type': 'Brand', name: 'ID' },
      offers: {
        '@type': 'Offer',
        priceCurrency: 'USD',
        price: Number(product.price).toFixed(2),
        availability: product.in_stock
          ? 'https://schema.org/InStock'
          : 'https://schema.org/OutOfStock',
        url: `${base}/product/${product.slug}`,
      },
    });
    html = html
      .replace(/<title>.*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(
        /<meta name="description" content="[^"]*"\s*\/?>/,
        `<meta name="description" content="${escapeHtml(desc)}" />`
      )
      .replace(
        '<!--SEO_JSON_LD-->',
        `<script type="application/ld+json">${ld}</script>`
      );
  }
  res.type('html').send(html);
});

app.get('/blogs/:slug', (req, res) => {
  const blog = get('SELECT * FROM blogs WHERE slug = ? AND published = 1', [req.params.slug]);
  const filePath = path.join(PUBLIC_DIR, 'blog-post.html');
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  let html = fs.readFileSync(filePath, 'utf8');
  if (blog) {
    const base = getBaseUrl(req);
    const title = blog.meta_title || `${blog.title} | ID Coffee Journal`;
    const desc = blog.meta_description || blog.excerpt;
    const kw = blog.meta_keywords || 'ID coffee, luxury coffee, specialty espresso';
    const ld = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'BlogPosting',
      headline: blog.title,
      description: desc,
      image: `${base}${blog.image_url}`,
      author: { '@type': 'Organization', name: blog.author || 'ID Luxury Coffee' },
      publisher: { '@type': 'Organization', name: 'ID Luxury Coffee' },
      url: `${base}/blogs/${blog.slug}`,
    });
    html = html
      .replace(/<title>.*?<\/title>/, `<title>${escapeHtml(title)}</title>`)
      .replace(
        /<meta name="description" content="[^"]*"\s*\/?>/,
        `<meta name="description" content="${escapeHtml(desc)}" />`
      )
      .replace(
        /<meta name="keywords" content="[^"]*"\s*\/?>/,
        `<meta name="keywords" content="${escapeHtml(kw)}" />`
      )
      .replace(
        '<!--SEO_JSON_LD-->',
        `<script type="application/ld+json">${ld}</script>`
      );
  }
  res.type('html').send(html);
});

const pageMap = {
  '/': 'index.html',
  '/menu': 'menu.html',
  '/cart': 'cart.html',
  '/orders': 'orders.html',
  '/blogs': 'blogs.html',
  '/login': 'login.html',
  '/register': 'register.html',
  '/admin': 'admin.html',
};

for (const [route, file] of Object.entries(pageMap)) {
  app.get(route, (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, file));
  });
}

async function startServer() {
  await initDb();
  return new Promise((resolve) => {
    const server = app.listen(PORT, () => {
      console.log(`ID Luxury Coffee server listening on http://localhost:${PORT}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { app, startServer };
