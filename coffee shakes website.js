const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { initDb, all, get, run, sha1, slugify, DB_PATH } = require('./cafe-db');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public-cafe');
const SESSION_COOKIE = 'id_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const ORDER_STATUSES = ['Pending', 'Preparing', 'Ready', 'Out for Delivery', 'Delivered', 'Cancelled'];
const PAYMENT_METHODS = ['cod', 'upi', 'card', 'cash'];
const ORDER_TYPES = ['delivery', 'pickup', 'dine-in'];

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Basic security headers
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
});

// Helper functions
function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getBaseUrl(req) {
    if (process.env.BASE_URL) {
        return process.env.BASE_URL.replace(/\/+$/, '');
    }
    const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = req.headers['x-forwarded-host'] || req.get('host') || `localhost:${PORT}`;
    return `${proto}://${host}`;
}

function validateContact(value) {
    const cleaned = String(value || '').trim();
    if (!/^\d{1,10}$/.test(cleaned)) {
        return { valid: false, error: 'Contact number must contain digits only (maximum 10 digits).' };
    }
    return { valid: true, value: cleaned };
}

function validateEmail(value) {
    const cleaned = String(value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
        return { valid: false, error: 'Please enter a valid email address.' };
    }
    return { valid: true, value: cleaned };
}

function sanitizeUser(u) {
    if (!u) return null;
    return {
        id: u.id,
        name: u.name,
        email: u.email,
        contact: u.contact,
        address: u.address,
        role: u.role,
        created_at: u.created_at
    };
}

function createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    // Prune expired sessions opportunistically
    run('DELETE FROM sessions WHERE expires_at < ?', [Date.now()], { persist: false });
    run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', [token, userId, expiresAt]);
    return { token, expiresAt };
}

function setSessionCookie(res, token) {
    res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: SESSION_TTL_MS,
        path: '/'
    });
}

function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function attachUser(req, res, next) {
    try {
        let token = req.cookies ? req.cookies[SESSION_COOKIE] : null;
        if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
            token = req.headers.authorization.slice(7).trim();
        }
        if (!token) {
            req.user = null;
            return next();
        }
        const session = get(
            `SELECT s.token, s.expires_at, u.id, u.name, u.email, u.contact, u.address, u.role, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`,
            [token]
        );
        if (!session || Number(session.expires_at) < Date.now()) {
            if (session) {
                run('DELETE FROM sessions WHERE token = ?', [token]);
            }
            clearSessionCookie(res);
            req.user = null;
            return next();
        }
        req.sessionToken = token;
        req.user = sanitizeUser(session);
        next();
    } catch (err) {
        console.error('Auth middleware error:', err);
        req.user = null;
        next();
    }
}

function requireAuth(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ error: 'Please sign in to continue.' });
    }
    next();
}

function requireAdmin(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ error: 'Admin authentication required.' });
    }
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin privileges required.' });
    }
    next();
}

function evaluateDiscount(codeInput, subtotal) {
    const code = String(codeInput || '').trim().toUpperCase();
    if (!code) return { valid: false, error: 'Please enter a promo code.' };
    const discount = get('SELECT * FROM discounts WHERE UPPER(code) = ?', [code]);
    if (!discount) return { valid: false, error: 'Promo code not found.' };
    if (!discount.is_active) return { valid: false, error: 'This promo code is currently inactive.' };

    if (discount.expires_at) {
        const today = new Date().toISOString().slice(0, 10);
        if (today > discount.expires_at) {
            return { valid: false, error: 'This promo code has expired.' };
        }
    }
    if (discount.usage_limit !== null && discount.usage_limit !== undefined && Number(discount.usage_limit) > 0) {
        if (Number(discount.used_count) >= Number(discount.usage_limit)) {
            return { valid: false, error: 'This promo code has reached its usage limit.' };
        }
    }
    const minOrder = Number(discount.min_order) || 0;
    if (subtotal < minOrder) {
        return { valid: false, error: `Minimum order of ₹${minOrder.toFixed(0)} required for ${discount.code}.` };
    }

    let amount = 0;
    if (discount.type === 'percent') {
        amount = (subtotal * Number(discount.value)) / 100;
        if (discount.max_discount !== null && discount.max_discount !== undefined && Number(discount.max_discount) > 0) {
            amount = Math.min(amount, Number(discount.max_discount));
        }
    } else {
        amount = Number(discount.value);
    }
    amount = Math.min(Math.round(amount * 100) / 100, subtotal);

    return {
        valid: true,
        discount: {
            id: discount.id,
            code: discount.code,
            title: discount.title,
            type: discount.type,
            value: Number(discount.value),
            min_order: minOrder,
            max_discount: discount.max_discount !== null ? Number(discount.max_discount) : null,
            discount_amount: amount
        }
    };
}

function hydrateOrders(orders) {
    if (!orders.length) return [];
    const ids = orders.map((o) => o.id);
    const placeholders = ids.map(() => '?').join(',');
    const orderItems = all(
        `SELECT * FROM order_items WHERE order_id IN (${placeholders}) ORDER BY id ASC`,
        ids
    );
    const grouped = {};
    for (const oi of orderItems) {
        if (!grouped[oi.order_id]) grouped[oi.order_id] = [];
        grouped[oi.order_id].push(oi);
    }
    return orders.map((o) => ({
        ...o,
        items: grouped[o.id] || []
    }));
}

function generateOrderNumber() {
    const year = new Date().getFullYear();
    const row = get('SELECT COUNT(*) AS count FROM orders');
    const nextSeq = 1001 + (row ? Number(row.count) : 0);
    const candidate = `ID-${year}-${nextSeq}`;
    const exists = get('SELECT id FROM orders WHERE order_number = ?', [candidate]);
    if (!exists) return candidate;
    return `ID-${year}-${nextSeq}-${crypto.randomInt(10, 99)}`;
}

function uniqueSlug(table, baseSlug, excludeId = null) {
    let slug = slugify(baseSlug);
    let counter = 1;
    while (true) {
        const row = excludeId
            ? get(`SELECT id FROM ${table} WHERE slug = ? AND id != ?`, [slug, excludeId])
            : get(`SELECT id FROM ${table} WHERE slug = ?`, [slug]);
        if (!row) return slug;
        counter += 1;
        slug = `${slugify(baseSlug)}-${counter}`;
    }
}

function buildOrderAndInsert(payload, options = { placedBy: 'user', userId: null, initialStatus: 'Pending' }) {
    const {
        customer_name,
        customer_email = '',
        customer_contact,
        delivery_address,
        order_type = 'delivery',
        payment_method = 'cod',
        notes = '',
        discount_code = '',
        items: requestedItems = []
    } = payload || {};

    const name = String(customer_name || '').trim();
    if (name.length < 2) return { error: 'Customer name must be at least 2 characters.', status: 400 };

    const contactCheck = validateContact(customer_contact);
    if (!contactCheck.valid) return { error: contactCheck.error, status: 400 };

    const address = String(delivery_address || '').trim();
    if (address.length < 4) return { error: 'Please provide a delivery/table address (minimum 4 characters).', status: 400 };

    if (customer_email) {
        const emailCheck = validateEmail(customer_email);
        if (!emailCheck.valid) return { error: emailCheck.error, status: 400 };
    }

    const safeOrderType = ORDER_TYPES.includes(order_type) ? order_type : 'delivery';
    const safePayment = PAYMENT_METHODS.includes(payment_method) ? payment_method : 'cod';
    const safeStatus = ORDER_STATUSES.includes(options.initialStatus) ? options.initialStatus : 'Pending';

    if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
        return { error: 'Order must contain at least one item.', status: 400 };
    }

    const normalizedLines = [];
    let subtotal = 0;

    for (const entry of requestedItems) {
        const itemId = Number(entry.item_id || entry.id);
        const qty = Math.floor(Number(entry.quantity || entry.qty || 0));
        if (!itemId || qty < 1 || qty > 50) {
            return { error: 'Invalid item or quantity (must be between 1 and 50).', status: 400 };
        }
        const dbItem = get('SELECT id, name, price, is_available FROM items WHERE id = ?', [itemId]);
        if (!dbItem) {
            return { error: `Menu item #${itemId} not found.`, status: 404 };
        }
        if (!dbItem.is_available && options.placedBy !== 'admin') {
            return { error: `"${dbItem.name}" is currently unavailable.`, status: 400 };
        }
        const unitPrice = Number(dbItem.price);
        const lineTotal = Math.round(unitPrice * qty * 100) / 100;
        subtotal += lineTotal;
        normalizedLines.push({
            item_id: dbItem.id,
            item_name: dbItem.name,
            unit_price: unitPrice,
            quantity: qty,
            line_total: lineTotal
        });
    }

    subtotal = Math.round(subtotal * 100) / 100;

    let appliedCode = null;
    let discountAmount = 0;
    let appliedDiscountId = null;

    if (String(discount_code || '').trim()) {
        const check = evaluateDiscount(discount_code, subtotal);
        if (!check.valid) {
            return { error: check.error, status: 400 };
        }
        appliedCode = check.discount.code;
        discountAmount = check.discount.discount_amount;
        appliedDiscountId = check.discount.id;
    }

    const taxable = Math.max(0, subtotal - discountAmount);
    const taxAmount = Math.round(taxable * 0.05 * 100) / 100; // 5% GST
    const deliveryFee = safeOrderType === 'delivery' && taxable < 499 ? 35 : 0;
    const totalAmount = Math.round((taxable + taxAmount + deliveryFee) * 100) / 100;
    const orderNumber = generateOrderNumber();

    const orderRes = run(
        `INSERT INTO orders
      (order_number, user_id, customer_name, customer_email, customer_contact, delivery_address, order_type, payment_method, notes, subtotal, discount_code, discount_amount, tax_amount, delivery_fee, total_amount, status, placed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            orderNumber,
            options.userId || null,
            name,
            String(customer_email || '').trim().toLowerCase(),
            contactCheck.value,
            address,
            safeOrderType,
            safePayment,
            String(notes || '').trim().slice(0, 400),
            subtotal,
            appliedCode,
            discountAmount,
            taxAmount,
            deliveryFee,
            totalAmount,
            safeStatus,
            options.placedBy
        ],
        { persist: false }
    );

    for (const line of normalizedLines) {
        run(
            `INSERT INTO order_items (order_id, item_id, item_name, unit_price, quantity, line_total)
       VALUES (?, ?, ?, ?, ?, ?)`,
            [orderRes.lastInsertRowid, line.item_id, line.item_name, line.unit_price, line.quantity, line.line_total],
            { persist: false }
        );
    }

    if (appliedDiscountId) {
        run('UPDATE discounts SET used_count = used_count + 1 WHERE id = ?', [appliedDiscountId], { persist: false });
    }

    // Single atomic persist for entire order transaction
    const created = hydrateOrders(all('SELECT * FROM orders WHERE id = ?', [orderRes.lastInsertRowid]))[0];
    // Force persist by running a harmless metadata sync or direct call
    run('UPDATE orders SET updated_at = datetime(\'now\') WHERE id = ?', [orderRes.lastInsertRowid]);
    return { order: created };
}

app.use(attachUser);

// ================= HEALTH CHECK =================
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        service: 'ID Coffee & Shakes',
        database: fs.existsSync(DB_PATH) ? 'sqlite-ready' : 'sqlite-memory',
        timestamp: new Date().toISOString()
    });
});

// ================= AUTH APIs =================
app.post('/api/auth/register', (req, res) => {
    const { name, email, contact, address, password } = req.body || {};

    const cleanName = String(name || '').trim();
    if (cleanName.length < 2) {
        return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    }
    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) return res.status(400).json({ error: emailCheck.error });

    const contactCheck = validateContact(contact);
    if (!contactCheck.valid) return res.status(400).json({ error: contactCheck.error });

    const cleanAddress = String(address || '').trim();
    if (cleanAddress.length < 5) {
        return res.status(400).json({ error: 'Please enter your complete address.' });
    }
    const cleanPass = String(password || '');
    if (cleanPass.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }

    const existing = get('SELECT id FROM users WHERE email = ?', [emailCheck.value]);
    if (existing) {
        return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const passwordHash = sha1(cleanPass);
    const result = run(
        `INSERT INTO users (name, email, contact, address, password_hash, role)
     VALUES (?, ?, ?, ?, ?, 'user')`,
        [cleanName, emailCheck.value, contactCheck.value, cleanAddress, passwordHash]
    );

    const user = sanitizeUser(get('SELECT * FROM users WHERE id = ?', [result.lastInsertRowid]));
    const session = createSession(user.id);
    setSessionCookie(res, session.token);

    res.status(201).json({
        message: 'Account created successfully! Welcome to ID.',
        user,
        token: session.token
    });
});

app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    const emailCheck = validateEmail(email);
    if (!emailCheck.valid) return res.status(400).json({ error: emailCheck.error });
    if (!password) return res.status(400).json({ error: 'Password is required.' });

    const userRow = get('SELECT * FROM users WHERE email = ?', [emailCheck.value]);
    if (!userRow || userRow.password_hash !== sha1(password)) {
        return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const session = createSession(userRow.id);
    setSessionCookie(res, session.token);

    res.json({
        message: `Welcome back, ${userRow.name}!`,
        user: sanitizeUser(userRow),
        token: session.token
    });
});

app.post('/api/auth/logout', (req, res) => {
    if (req.sessionToken) {
        run('DELETE FROM sessions WHERE token = ?', [req.sessionToken]);
    }
    clearSessionCookie(res);
    res.json({ message: 'Signed out successfully.' });
});

app.get('/api/auth/me', (req, res) => {
    if (!req.user) return res.json({ authenticated: false, user: null });
    res.json({ authenticated: true, user: req.user });
});

app.put('/api/auth/profile', requireAuth, (req, res) => {
    const { name, contact, address } = req.body || {};
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2) return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    const contactCheck = validateContact(contact);
    if (!contactCheck.valid) return res.status(400).json({ error: contactCheck.error });
    const cleanAddress = String(address || '').trim();
    if (cleanAddress.length < 5) return res.status(400).json({ error: 'Address must be at least 5 characters.' });

    run('UPDATE users SET name = ?, contact = ?, address = ? WHERE id = ?', [
        cleanName,
        contactCheck.value,
        cleanAddress,
        req.user.id
    ]);
    const updated = sanitizeUser(get('SELECT * FROM users WHERE id = ?', [req.user.id]));
    res.json({ message: 'Profile updated.', user: updated });
});

// ================= PUBLIC CATALOG APIs =================
app.get('/api/categories', (req, res) => {
    const categories = all(
        `SELECT c.*, (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id AND i.is_available = 1) AS item_count
     FROM categories c
     WHERE c.is_active = 1
     ORDER BY c.sort_order ASC, c.name ASC`
    );
    res.json({ categories });
});

app.get('/api/items', (req, res) => {
    const { category, search, featured, sort } = req.query;
    const conditions = ['i.is_available = 1', 'c.is_active = 1'];
    const params = [];

    if (category && category !== 'all') {
        if (/^\d+$/.test(String(category))) {
            conditions.push('i.category_id = ?');
            params.push(Number(category));
        } else {
            conditions.push('c.slug = ?');
            params.push(String(category));
        }
    }
    if (featured === '1' || featured === 'true') {
        conditions.push('i.is_featured = 1');
    }
    if (search) {
        conditions.push('(LOWER(i.name) LIKE ? OR LOWER(i.description) LIKE ? OR LOWER(c.name) LIKE ?)');
        const pattern = `%${String(search).trim().toLowerCase()}%`;
        params.push(pattern, pattern, pattern);
    }

    let orderBy = 'i.is_featured DESC, c.sort_order ASC, i.id ASC';
    if (sort === 'price_asc') orderBy = 'i.price ASC';
    else if (sort === 'price_desc') orderBy = 'i.price DESC';
    else if (sort === 'name_asc') orderBy = 'i.name ASC';

    const items = all(
        `SELECT i.*, c.name AS category_name, c.slug AS category_slug, c.icon AS category_icon
     FROM items i
     JOIN categories c ON c.id = i.category_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}`,
        params
    );
    res.json({ items });
});

app.get('/api/catalog', (req, res) => {
    const categories = all(
        `SELECT c.*, (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id AND i.is_available = 1) AS item_count
     FROM categories c
     WHERE c.is_active = 1
     ORDER BY c.sort_order ASC, c.name ASC`
    );
    const items = all(
        `SELECT i.*, c.name AS category_name, c.slug AS category_slug, c.icon AS category_icon
     FROM items i
     JOIN categories c ON c.id = i.category_id
     WHERE i.is_available = 1 AND c.is_active = 1
     ORDER BY i.is_featured DESC, c.sort_order ASC, i.id ASC`
    );
    const today = new Date().toISOString().slice(0, 10);
    const discounts = all(
        `SELECT id, code, title, description, type, value, min_order, max_discount, expires_at
     FROM discounts
     WHERE is_active = 1 AND (expires_at IS NULL OR expires_at = '' OR expires_at >= ?)
     ORDER BY id DESC`,
        [today]
    );
    res.json({ categories, items, discounts });
});

app.get('/api/discounts/active', (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const discounts = all(
        `SELECT id, code, title, description, type, value, min_order, max_discount, expires_at
     FROM discounts
     WHERE is_active = 1 AND (expires_at IS NULL OR expires_at = '' OR expires_at >= ?)
     ORDER BY value DESC`,
        [today]
    );
    res.json({ discounts });
});

app.post('/api/discounts/validate', (req, res) => {
    const { code, subtotal } = req.body || {};
    const amount = Number(subtotal) || 0;
    if (amount <= 0) {
        return res.status(400).json({ error: 'Add items to your cart before applying a promo code.' });
    }
    const result = evaluateDiscount(code, amount);
    if (!result.valid) {
        return res.status(400).json({ error: result.error });
    }
    res.json(result);
});

// ================= CUSTOMER ORDER APIs =================
app.post('/api/orders', (req, res) => {
    const payload = { ...req.body };
    if (req.user) {
        payload.customer_name = payload.customer_name || req.user.name;
        payload.customer_email = payload.customer_email || req.user.email;
        payload.customer_contact = payload.customer_contact || req.user.contact;
        payload.delivery_address = payload.delivery_address || req.user.address;
    }
    const result = buildOrderAndInsert(payload, {
        placedBy: 'user',
        userId: req.user ? req.user.id : null,
        initialStatus: 'Pending'
    });
    if (result.error) {
        return res.status(result.status || 400).json({ error: result.error });
    }
    res.status(201).json({
        message: `Order ${result.order.order_number} placed successfully!`,
        order: result.order
    });
});

app.get('/api/orders/mine', requireAuth, (req, res) => {
    const orders = all(
        'SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC',
        [req.user.id]
    );
    res.json({ orders: hydrateOrders(orders) });
});

app.get('/api/orders/track', (req, res) => {
    const orderNumber = String(req.query.order_number || '').trim().toUpperCase();
    const contact = String(req.query.contact || '').trim();
    if (!orderNumber || !contact) {
        return res.status(400).json({ error: 'Order number and contact number are required.' });
    }
    const row = get(
        'SELECT * FROM orders WHERE UPPER(order_number) = ? AND customer_contact = ?',
        [orderNumber, contact]
    );
    if (!row) {
        return res.status(404).json({ error: 'No matching order found. Check your order number and contact number.' });
    }
    res.json({ order: hydrateOrders([row])[0] });
});

// ================= BLOG APIs =================
app.get('/api/blogs', (req, res) => {
    const blogs = all(
        `SELECT id, slug, title, excerpt, category, read_time, author, image_url, interactive_widget, published_at
     FROM blogs ORDER BY published_at DESC, id DESC`
    );
    res.json({ blogs });
});

app.get('/api/blogs/:slug', (req, res) => {
    const blog = get('SELECT * FROM blogs WHERE slug = ?', [req.params.slug]);
    if (!blog) return res.status(404).json({ error: 'Article not found.' });
    const related = all(
        `SELECT slug, title, excerpt, category, read_time, image_url, published_at
     FROM blogs WHERE slug != ? ORDER BY published_at DESC LIMIT 2`,
        [blog.slug]
    );
    res.json({ blog, related });
});

// ================= ADMIN APIs =================
app.get('/api/admin/stats', requireAdmin, (req, res) => {
    const totalOrders = get('SELECT COUNT(*) AS count FROM orders').count;
    const pendingOrders = get("SELECT COUNT(*) AS count FROM orders WHERE status IN ('Pending', 'Preparing', 'Ready', 'Out for Delivery')").count;
    const revenueRow = get("SELECT COALESCE(SUM(total_amount), 0) AS revenue FROM orders WHERE status != 'Cancelled'");
    const totalCategories = get('SELECT COUNT(*) AS count FROM categories').count;
    const totalItems = get('SELECT COUNT(*) AS count FROM items').count;
    const activeDiscounts = get('SELECT COUNT(*) AS count FROM discounts WHERE is_active = 1').count;
    const totalUsers = get("SELECT COUNT(*) AS count FROM users WHERE role = 'user'").count;
    const recentOrders = hydrateOrders(all('SELECT * FROM orders ORDER BY id DESC LIMIT 6'));

    res.json({
        stats: {
            totalOrders,
            pendingOrders,
            totalRevenue: Math.round(Number(revenueRow.revenue) * 100) / 100,
            totalCategories,
            totalItems,
            activeDiscounts,
            totalUsers
        },
        recentOrders
    });
});

app.get('/api/admin/users', requireAdmin, (req, res) => {
    const users = all(
        'SELECT id, name, email, contact, address, role, created_at FROM users ORDER BY role DESC, id DESC'
    );
    res.json({ users });
});

// --- Admin Categories ---
app.get('/api/admin/categories', requireAdmin, (req, res) => {
    const categories = all(
        `SELECT c.*, (SELECT COUNT(*) FROM items i WHERE i.category_id = c.id) AS item_count
     FROM categories c ORDER BY c.sort_order ASC, c.id DESC`
    );
    res.json({ categories });
});

app.post('/api/admin/categories', requireAdmin, (req, res) => {
    const { name, description = '', icon = '☕', image_url = '', sort_order = 0, is_active = 1 } = req.body || {};
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2) return res.status(400).json({ error: 'Category name is required.' });
    const existing = get('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)', [cleanName]);
    if (existing) return res.status(409).json({ error: 'Category with this name already exists.' });

    const slug = uniqueSlug('categories', cleanName);
    const result = run(
        `INSERT INTO categories (name, slug, description, icon, image_url, sort_order, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [cleanName, slug, String(description).trim(), String(icon || '☕').trim(), String(image_url).trim(), Number(sort_order) || 0, is_active ? 1 : 0]
    );
    const category = get('SELECT * FROM categories WHERE id = ?', [result.lastInsertRowid]);
    res.status(201).json({ message: 'Category added.', category });
});

app.put('/api/admin/categories/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = get('SELECT * FROM categories WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Category not found.' });

    const { name, description, icon, image_url, sort_order, is_active } = req.body || {};
    const cleanName = name !== undefined ? String(name).trim() : existing.name;
    if (cleanName.length < 2) return res.status(400).json({ error: 'Category name is required.' });

    const dup = get('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND id != ?', [cleanName, id]);
    if (dup) return res.status(409).json({ error: 'Another category already uses this name.' });

    const slug = cleanName !== existing.name ? uniqueSlug('categories', cleanName, id) : existing.slug;
    run(
        `UPDATE categories SET name = ?, slug = ?, description = ?, icon = ?, image_url = ?, sort_order = ?, is_active = ? WHERE id = ?`,
        [
            cleanName,
            slug,
            description !== undefined ? String(description).trim() : existing.description,
            icon !== undefined ? String(icon).trim() : existing.icon,
            image_url !== undefined ? String(image_url).trim() : existing.image_url,
            sort_order !== undefined ? Number(sort_order) || 0 : existing.sort_order,
            is_active !== undefined ? (is_active ? 1 : 0) : existing.is_active,
            id
        ]
    );
    res.json({ message: 'Category updated.', category: get('SELECT * FROM categories WHERE id = ?', [id]) });
});

app.delete('/api/admin/categories/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const result = run('DELETE FROM categories WHERE id = ?', [id]);
    if (!result.changes) return res.status(404).json({ error: 'Category not found.' });
    res.json({ message: 'Category deleted.' });
});

// --- Admin Items ---
app.get('/api/admin/items', requireAdmin, (req, res) => {
    const items = all(
        `SELECT i.*, c.name AS category_name
     FROM items i
     JOIN categories c ON c.id = i.category_id
     ORDER BY i.id DESC`
    );
    res.json({ items });
});

app.post('/api/admin/items', requireAdmin, (req, res) => {
    const {
        category_id,
        name,
        description = '',
        price,
        compare_price = null,
        image_url = '/images/prod-espresso.jpg',
        badge = '',
        calories = '',
        size_ml = '',
        is_veg = 1,
        is_featured = 0,
        is_available = 1
    } = req.body || {};

    const catId = Number(category_id);
    if (!catId || !get('SELECT id FROM categories WHERE id = ?', [catId])) {
        return res.status(400).json({ error: 'Please select a valid category.' });
    }
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2) return res.status(400).json({ error: 'Item name is required.' });
    const numericPrice = Number(price);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
        return res.status(400).json({ error: 'Please enter a valid positive price.' });
    }
    const numericCompare = compare_price !== null && compare_price !== '' && Number(compare_price) > 0
        ? Number(compare_price)
        : null;

    const slug = uniqueSlug('items', cleanName);
    const result = run(
        `INSERT INTO items
      (category_id, name, slug, description, price, compare_price, image_url, badge, calories, size_ml, is_veg, is_featured, is_available)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            catId,
            cleanName,
            slug,
            String(description).trim(),
            Math.round(numericPrice * 100) / 100,
            numericCompare,
            String(image_url || '/images/prod-espresso.jpg').trim(),
            String(badge).trim(),
            String(calories).trim(),
            String(size_ml).trim(),
            is_veg ? 1 : 0,
            is_featured ? 1 : 0,
            is_available ? 1 : 0
        ]
    );
    const item = get(
        `SELECT i.*, c.name AS category_name FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?`,
        [result.lastInsertRowid]
    );
    res.status(201).json({ message: 'Menu item added.', item });
});

app.put('/api/admin/items/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = get('SELECT * FROM items WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Item not found.' });

    const b = req.body || {};
    const catId = b.category_id !== undefined ? Number(b.category_id) : existing.category_id;
    if (!get('SELECT id FROM categories WHERE id = ?', [catId])) {
        return res.status(400).json({ error: 'Invalid category selected.' });
    }
    const cleanName = b.name !== undefined ? String(b.name).trim() : existing.name;
    const numericPrice = b.price !== undefined ? Number(b.price) : Number(existing.price);
    if (!cleanName || !Number.isFinite(numericPrice) || numericPrice <= 0) {
        return res.status(400).json({ error: 'Valid name and positive price required.' });
    }
    const numericCompare = b.compare_price !== undefined
        ? (b.compare_price !== null && b.compare_price !== '' && Number(b.compare_price) > 0 ? Number(b.compare_price) : null)
        : existing.compare_price;

    const slug = cleanName !== existing.name ? uniqueSlug('items', cleanName, id) : existing.slug;
    run(
        `UPDATE items
     SET category_id = ?, name = ?, slug = ?, description = ?, price = ?, compare_price = ?, image_url = ?, badge = ?, calories = ?, size_ml = ?, is_veg = ?, is_featured = ?, is_available = ?
     WHERE id = ?`,
        [
            catId,
            cleanName,
            slug,
            b.description !== undefined ? String(b.description).trim() : existing.description,
            Math.round(numericPrice * 100) / 100,
            numericCompare,
            b.image_url !== undefined ? String(b.image_url).trim() : existing.image_url,
            b.badge !== undefined ? String(b.badge).trim() : existing.badge,
            b.calories !== undefined ? String(b.calories).trim() : existing.calories,
            b.size_ml !== undefined ? String(b.size_ml).trim() : existing.size_ml,
            b.is_veg !== undefined ? (b.is_veg ? 1 : 0) : existing.is_veg,
            b.is_featured !== undefined ? (b.is_featured ? 1 : 0) : existing.is_featured,
            b.is_available !== undefined ? (b.is_available ? 1 : 0) : existing.is_available,
            id
        ]
    );
    const item = get(
        `SELECT i.*, c.name AS category_name FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?`,
        [id]
    );
    res.json({ message: 'Menu item updated.', item });
});

app.delete('/api/admin/items/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const result = run('DELETE FROM items WHERE id = ?', [id]);
    if (!result.changes) return res.status(404).json({ error: 'Item not found.' });
    res.json({ message: 'Menu item deleted.' });
});

// --- Admin Discounts ---
app.get('/api/admin/discounts', requireAdmin, (req, res) => {
    const discounts = all('SELECT * FROM discounts ORDER BY id DESC');
    res.json({ discounts });
});

app.post('/api/admin/discounts', requireAdmin, (req, res) => {
    const {
        code,
        title,
        description = '',
        type = 'percent',
        value,
        min_order = 0,
        max_discount = null,
        usage_limit = null,
        expires_at = null,
        is_active = 1
    } = req.body || {};

    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (cleanCode.length < 3) return res.status(400).json({ error: 'Discount code must be at least 3 alphanumeric characters.' });
    if (get('SELECT id FROM discounts WHERE UPPER(code) = ?', [cleanCode])) {
        return res.status(409).json({ error: 'Discount code already exists.' });
    }
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) return res.status(400).json({ error: 'Discount title is required.' });
    const safeType = type === 'fixed' ? 'fixed' : 'percent';
    const numVal = Number(value);
    if (!Number.isFinite(numVal) || numVal <= 0) return res.status(400).json({ error: 'Discount value must be greater than zero.' });
    if (safeType === 'percent' && numVal > 90) return res.status(400).json({ error: 'Percentage discount cannot exceed 90%.' });

    const result = run(
        `INSERT INTO discounts (code, title, description, type, value, min_order, max_discount, usage_limit, used_count, expires_at, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
            cleanCode,
            cleanTitle,
            String(description).trim(),
            safeType,
            numVal,
            Math.max(0, Number(min_order) || 0),
            max_discount !== null && max_discount !== '' && Number(max_discount) > 0 ? Number(max_discount) : null,
            usage_limit !== null && usage_limit !== '' && Number(usage_limit) > 0 ? Math.floor(Number(usage_limit)) : null,
            expires_at ? String(expires_at).trim() : null,
            is_active ? 1 : 0
        ]
    );
    res.status(201).json({ message: 'Discount created.', discount: get('SELECT * FROM discounts WHERE id = ?', [result.lastInsertRowid]) });
});

app.put('/api/admin/discounts/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = get('SELECT * FROM discounts WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'Discount not found.' });

    const b = req.body || {};
    const cleanCode = b.code !== undefined
        ? String(b.code).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
        : existing.code;
    const dup = get('SELECT id FROM discounts WHERE UPPER(code) = ? AND id != ?', [cleanCode, id]);
    if (dup) return res.status(409).json({ error: 'Another discount already uses this code.' });

    const safeType = b.type !== undefined ? (b.type === 'fixed' ? 'fixed' : 'percent') : existing.type;
    const numVal = b.value !== undefined ? Number(b.value) : Number(existing.value);
    if (!Number.isFinite(numVal) || numVal <= 0) return res.status(400).json({ error: 'Invalid discount value.' });
    if (safeType === 'percent' && numVal > 90) return res.status(400).json({ error: 'Percentage cannot exceed 90%.' });

    run(
        `UPDATE discounts
     SET code = ?, title = ?, description = ?, type = ?, value = ?, min_order = ?, max_discount = ?, usage_limit = ?, expires_at = ?, is_active = ?
     WHERE id = ?`,
        [
            cleanCode,
            b.title !== undefined ? String(b.title).trim() : existing.title,
            b.description !== undefined ? String(b.description).trim() : existing.description,
            safeType,
            numVal,
            b.min_order !== undefined ? Math.max(0, Number(b.min_order) || 0) : existing.min_order,
            b.max_discount !== undefined ? (b.max_discount ? Number(b.max_discount) : null) : existing.max_discount,
            b.usage_limit !== undefined ? (b.usage_limit ? Math.floor(Number(b.usage_limit)) : null) : existing.usage_limit,
            b.expires_at !== undefined ? (b.expires_at ? String(b.expires_at).trim() : null) : existing.expires_at,
            b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active,
            id
        ]
    );
    res.json({ message: 'Discount updated.', discount: get('SELECT * FROM discounts WHERE id = ?', [id]) });
});

app.delete('/api/admin/discounts/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const result = run('DELETE FROM discounts WHERE id = ?', [id]);
    if (!result.changes) return res.status(404).json({ error: 'Discount not found.' });
    res.json({ message: 'Discount deleted.' });
});

// --- Admin Orders (view, update status, place new orders, delete) ---
app.get('/api/admin/orders', requireAdmin, (req, res) => {
    const { status, search } = req.query;
    const conditions = ['1=1'];
    const params = [];
    if (status && status !== 'all') {
        conditions.push('status = ?');
        params.push(String(status));
    }
    if (search) {
        conditions.push('(LOWER(order_number) LIKE ? OR LOWER(customer_name) LIKE ? OR customer_contact LIKE ?)');
        const p = `%${String(search).trim().toLowerCase()}%`;
        params.push(p, p, p);
    }
    const orders = all(`SELECT * FROM orders WHERE ${conditions.join(' AND ')} ORDER BY id DESC`, params);
    res.json({ orders: hydrateOrders(orders) });
});

app.post('/api/admin/orders', requireAdmin, (req, res) => {
    const payload = { ...req.body };
    const linkedUserId = payload.user_id ? Number(payload.user_id) : null;
    if (linkedUserId) {
        const u = get('SELECT id, name, email, contact, address FROM users WHERE id = ?', [linkedUserId]);
        if (u) {
            payload.customer_name = payload.customer_name || u.name;
            payload.customer_email = payload.customer_email || u.email;
            payload.customer_contact = payload.customer_contact || u.contact;
            payload.delivery_address = payload.delivery_address || u.address;
        }
    }
    const initialStatus = ORDER_STATUSES.includes(payload.status) ? payload.status : 'Preparing';
    const result = buildOrderAndInsert(payload, {
        placedBy: 'admin',
        userId: linkedUserId,
        initialStatus
    });
    if (result.error) {
        return res.status(result.status || 400).json({ error: result.error });
    }
    res.status(201).json({
        message: `Admin order ${result.order.order_number} created!`,
        order: result.order
    });
});

app.patch('/api/admin/orders/:id/status', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const { status } = req.body || {};
    if (!ORDER_STATUSES.includes(status)) {
        return res.status(400).json({ error: `Invalid status. Allowed: ${ORDER_STATUSES.join(', ')}` });
    }
    const result = run("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?", [status, id]);
    if (!result.changes) return res.status(404).json({ error: 'Order not found.' });
    const updated = hydrateOrders(all('SELECT * FROM orders WHERE id = ?', [id]))[0];
    res.json({ message: `Order status updated to ${status}.`, order: updated });
});

app.delete('/api/admin/orders/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const result = run('DELETE FROM orders WHERE id = ?', [id]);
    if (!result.changes) return res.status(404).json({ error: 'Order not found.' });
    res.json({ message: 'Order deleted.' });
});

// ================= SEO: SITEMAP & ROBOTS =================
app.get('/robots.txt', (req, res) => {
    const base = getBaseUrl(req);
    res.type('text/plain').send(
        `User-agent: *
Allow: /
Allow: /menu
Allow: /blogs
Allow: /blogs/
Disallow: /admin
Disallow: /api/
Disallow: /cart
Disallow: /orders

Sitemap: ${base}/sitemap.xml
`
    );
});

app.get('/sitemap.xml', (req, res) => {
    const base = getBaseUrl(req);
    const today = new Date().toISOString().slice(0, 10);
    const staticPages = [
        { loc: '/', changefreq: 'daily', priority: '1.0', lastmod: today },
        { loc: '/menu', changefreq: 'daily', priority: '0.9', lastmod: today },
        { loc: '/blogs', changefreq: 'weekly', priority: '0.9', lastmod: today },
        { loc: '/login', changefreq: 'monthly', priority: '0.3', lastmod: today },
        { loc: '/register', changefreq: 'monthly', priority: '0.4', lastmod: today }
    ];
    const blogRows = all('SELECT slug, published_at FROM blogs ORDER BY published_at DESC');
    const urls = [
        ...staticPages.map(
            (p) => `  <url>
    <loc>${escapeHtml(base + p.loc)}</loc>
    <lastmod>${escapeHtml(p.lastmod)}</lastmod>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`
        ),
        ...blogRows.map(
            (b) => `  <url>
    <loc>${escapeHtml(base + '/blogs/' + b.slug)}</loc>
    <lastmod>${escapeHtml(b.published_at || today)}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>`
        )
    ];
    res.type('application/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>`
    );
});

// ================= DYNAMIC SEO BLOG DETAIL ROUTE =================
app.get('/blogs/:slug', (req, res) => {
    const blog = get('SELECT * FROM blogs WHERE slug = ?', [req.params.slug]);
    const templatePath = path.join(PUBLIC_DIR, 'blog-detail.html');
    if (!blog) {
        return res.status(404).sendFile(templatePath);
    }
    const base = getBaseUrl(req);
    const canonicalUrl = `${base}/blogs/${blog.slug}`;
    const imageUrl = blog.image_url.startsWith('http') ? blog.image_url : `${base}${blog.image_url}`;

    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: blog.title,
        description: blog.meta_description,
        image: imageUrl,
        author: { '@type': 'Organization', name: blog.author },
        publisher: {
            '@type': 'Organization',
            name: 'ID Coffee & Shakes',
            logo: { '@type': 'ImageObject', url: `${base}/images/id-logo.svg` }
        },
        datePublished: blog.published_at,
        dateModified: blog.published_at,
        mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
        keywords: blog.meta_keywords
    };

    let html = fs.readFileSync(templatePath, 'utf8');
    html = html
        .replace(/__META_TITLE__/g, escapeHtml(blog.meta_title))
        .replace(/__META_DESCRIPTION__/g, escapeHtml(blog.meta_description))
        .replace(/__META_KEYWORDS__/g, escapeHtml(blog.meta_keywords))
        .replace(/__CANONICAL_URL__/g, escapeHtml(canonicalUrl))
        .replace(/__OG_IMAGE__/g, escapeHtml(imageUrl))
        .replace(/__BLOG_JSON_LD__/g, JSON.stringify(jsonLd))
        .replace(/__SSR_BLOG_TITLE__/g, escapeHtml(blog.title))
        .replace(/__SSR_BLOG_CATEGORY__/g, escapeHtml(blog.category))
        .replace(/__SSR_BLOG_EXCERPT__/g, escapeHtml(blog.excerpt))
        .replace(/__SSR_BLOG_AUTHOR__/g, escapeHtml(blog.author))
        .replace(/__SSR_BLOG_DATE__/g, escapeHtml(blog.published_at))
        .replace(/__SSR_BLOG_READ_TIME__/g, escapeHtml(blog.read_time))
        .replace(/__SSR_BLOG_IMAGE__/g, escapeHtml(blog.image_url))
        .replace(/__SSR_BLOG_WIDGET__/g, escapeHtml(blog.interactive_widget || ''))
        .replace(/__SSR_BLOG_SLUG__/g, escapeHtml(blog.slug))
        .replace('<!--__SSR_BLOG_CONTENT__-->', blog.content_html);

    res.type('text/html').send(html);
});

// ================= CLEAN PAGE ROUTES =================
const pageRoutes = {
    '/': 'index.html',
    '/menu': 'menu.html',
    '/cart': 'cart.html',
    '/orders': 'orders.html',
    '/login': 'login.html',
    '/register': 'register.html',
    '/blogs': 'blogs.html',
    '/admin': 'admin.html'
};

for (const [routePath, fileName] of Object.entries(pageRoutes)) {
    app.get(routePath, (req, res) => {
        res.sendFile(path.join(PUBLIC_DIR, fileName));
    });
}

// Fallback /images/*.jpg -> *.svg when only vector illustration exists
app.get('/images/:file', (req, res, next) => {
    const requested = path.basename(req.params.file);
    const exactPath = path.join(PUBLIC_DIR, 'images', requested);
    if (fs.existsSync(exactPath)) return res.sendFile(exactPath);
    const svgPath = path.join(PUBLIC_DIR, 'images', requested.replace(/\.(jpg|jpeg|png|webp)$/i, '.svg'));
    if (fs.existsSync(svgPath)) {
        res.type('image/svg+xml');
        return res.sendFile(svgPath);
    }
    next();
});

// Static assets
app.use(express.static(PUBLIC_DIR, { maxAge: process.env.NODE_ENV === 'production' ? '1d' : 0 }));

// API 404 handler
app.use('/api/*', (req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
});

// Fallback for unknown HTML routes
app.use((req, res) => {
    res.status(404).sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error.' });
});

// Start server after DB initialization
async function start() {
    try {
        await initDb();
        const server = app.listen(PORT, '0.0.0.0', () => {
            console.log(`☕ ID Coffee & Shakes running at http://localhost:${PORT}`);
            console.log(`📦 SQLite DB ready at ${DB_PATH}`);
            console.log(`🔐 Admin login: admin@gmail.com / Admin@123 (SHA-1)`);
        });

        const shutdown = () => {
            console.log('Shutting down gracefully...');
            server.close(() => process.exit(0));
        };
        process.on('SIGTERM', shutdown);
        process.on('SIGINT', shutdown);
    } catch (err) {
        console.error('Failed to start server:', err);
        process.exit(1);
    }
}

start();
