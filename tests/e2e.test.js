const assert = require('assert');
const fs = require('fs');
const path = require('path');

const TEST_DB = path.join(__dirname, '..', 'data', 'test_coffee_e2e.db');
if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);

process.env.DB_PATH = TEST_DB;
process.env.PORT = '3457';
process.env.ADMIN_EMAIL = 'admin@gmail.com';
process.env.ADMIN_PASSWORD = 'Admin@123';

const { startServer } = require('../server');

async function runTests() {
  const server = await startServer();
  const base = 'http://localhost:3457';

  try {
    // 1. Health
    const healthRes = await fetch(`${base}/api/health`);
    assert.strictEqual(healthRes.status, 200);
    const health = await healthRes.json();
    assert.strictEqual(health.ok, true);
    assert.strictEqual(health.service, 'id-luxury-coffee');

    // 2. SEO: sitemap, robots, SSR product & blog HTML
    const sitemapRes = await fetch(`${base}/sitemap.xml`);
    assert.strictEqual(sitemapRes.status, 200);
    const sitemap = await sitemapRes.text();
    assert.ok(sitemap.includes('/product/id-golden-crema-espresso'));
    assert.ok(sitemap.includes('/blogs/art-of-golden-crema-espresso-extraction'));

    const robotsRes = await fetch(`${base}/robots.txt`);
    assert.strictEqual(robotsRes.status, 200);
    const robots = await robotsRes.text();
    assert.ok(robots.includes('Disallow: /admin'));

    const prodHtml = await (await fetch(`${base}/product/id-golden-crema-espresso`)).text();
    assert.ok(prodHtml.includes('application/ld+json'));
    assert.ok(prodHtml.includes('ID Golden Crema Espresso'));

    const blogHtml = await (await fetch(`${base}/blogs/art-of-golden-crema-espresso-extraction`)).text();
    assert.ok(blogHtml.includes('BlogPosting'));

    // 3. User registration: reject > 10 digit contact no, accept valid 10 digit
    const badReg = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav',
        email: 'aarav@example.com',
        contact_no: '12345678901',
        address: '101 Roast Blvd',
        password: 'Password123',
      }),
    });
    assert.strictEqual(badReg.status, 400);

    const regRes = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Aarav',
        email: 'aarav@example.com',
        contact_no: '9876543210',
        address: '101 Roast Blvd',
        password: 'Password123',
      }),
    });
    assert.strictEqual(regRes.status, 201);
    const userCookie = regRes.headers.get('set-cookie').split(';')[0];

    // 4. Admin login & all 4 controls
    const adminLogin = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@gmail.com', password: 'Admin@123' }),
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    // Add category
    const catRes = await fetch(`${base}/api/admin/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'Pour Over Reserve' }),
    });
    assert.strictEqual(catRes.status, 201);
    const { category } = await catRes.json();

    // Add item & price
    const itemRes = await fetch(`${base}/api/admin/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Geisha Gold Pour Over',
        category_id: category.id,
        price: 12.5,
        is_popular: true,
      }),
    });
    assert.strictEqual(itemRes.status, 201);
    const { product } = await itemRes.json();

    // Add discount
    const discRes = await fetch(`${base}/api/admin/discounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ code: 'GOLD20', type: 'percent', value: 20, min_order: 10 }),
    });
    assert.strictEqual(discRes.status, 201);

    // Customer place order with discount
    const ordRes = await fetch(`${base}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userCookie },
      body: JSON.stringify({
        customer_name: 'Aarav',
        contact_no: '9876543210',
        shipping_address: '101 Roast Blvd',
        discount_code: 'GOLD20',
        items: [{ product_id: product.id, qty: 2 }],
      }),
    });
    assert.strictEqual(ordRes.status, 201);
    const { order } = await ordRes.json();
    assert.strictEqual(order.subtotal, 25);
    assert.strictEqual(order.discount_amount, 5);

    // Admin place order
    const adminOrdRes = await fetch(`${base}/api/admin/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        customer_name: 'Walk-in Guest',
        contact_no: '9988776655',
        shipping_address: 'Table 4',
        items: [{ product_id: product.id, qty: 1 }],
      }),
    });
    assert.strictEqual(adminOrdRes.status, 201);

    // Newsletter & Contact
    const nlRes = await fetch(`${base}/api/newsletter`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'coffee@example.com' }),
    });
    assert.strictEqual(nlRes.status, 201);

    const contactRes = await fetch(`${base}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Maya',
        email: 'maya@example.com',
        message: 'Do you host tastings?',
      }),
    });
    assert.strictEqual(contactRes.status, 201);

    console.log('ALL E2E TESTS PASSED!');
  } finally {
    server.close();
    if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
