const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, 'data', 'id_coffee.db');

let db = null;
let SQL = null;

/**
 * SHA-1 password hashing as specified in project requirements.
 */
function sha1(value) {
  return crypto.createHash('sha1').update(String(value || '')).digest('hex');
}

function verifySha1(password, hash) {
  if (!password || !hash) return false;
  const candidate = sha1(password);
  const a = Buffer.from(candidate);
  const b = Buffer.from(String(hash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function slugify(value) {
  return (
    String(value || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `item-${Date.now()}`
  );
}

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function persist() {
  if (!db) return;
  ensureDir(DB_PATH);
  const data = db.export();
  const buffer = Buffer.from(data);
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, DB_PATH);
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function get(sql, params = []) {
  const rows = all(sql, params);
  return rows.length ? rows[0] : null;
}

function run(sql, params = [], autoPersist = true) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    stmt.step();
  } finally {
    stmt.free();
  }
  const row = get('SELECT last_insert_rowid() AS id');
  const changesRow = get('SELECT changes() AS changes');
  if (autoPersist) persist();
  return {
    lastInsertRowid: row ? Number(row.id) : 0,
    changes: changesRow ? Number(changesRow.changes) : 0,
  };
}

function createSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      contact_no TEXT NOT NULL,
      address TEXT NOT NULL,
      password_sha1 TEXT NOT NULL,
      loyalty_points INTEGER NOT NULL DEFAULT 100,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_sha1 TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      subtitle TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      roast_level TEXT NOT NULL DEFAULT 'Medium-Dark',
      origin TEXT NOT NULL DEFAULT 'Single Origin',
      tasting_notes TEXT NOT NULL DEFAULT '',
      size_label TEXT NOT NULL DEFAULT '250ml / 12oz',
      price REAL NOT NULL,
      compare_at_price REAL,
      image_url TEXT NOT NULL DEFAULT '',
      is_popular INTEGER NOT NULL DEFAULT 0,
      in_stock INTEGER NOT NULL DEFAULT 1,
      stock_qty INTEGER NOT NULL DEFAULT 50,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS discounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('percent', 'fixed')),
      value REAL NOT NULL,
      min_order REAL NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL DEFAULT '',
      contact_no TEXT NOT NULL,
      shipping_address TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal REAL NOT NULL,
      discount_code TEXT NOT NULL DEFAULT '',
      discount_amount REAL NOT NULL DEFAULT 0,
      delivery_fee REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'Card / Online',
      status TEXT NOT NULL DEFAULT 'Pending',
      placed_by TEXT NOT NULL DEFAULT 'customer',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS blogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      excerpt TEXT NOT NULL,
      content_html TEXT NOT NULL,
      image_url TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT 'ID Master Roaster',
      read_time TEXT NOT NULL DEFAULT '5 min read',
      meta_title TEXT NOT NULL DEFAULT '',
      meta_description TEXT NOT NULL DEFAULT '',
      meta_keywords TEXT NOT NULL DEFAULT '',
      published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS newsletter_subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contact_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

function seedDefaults() {
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@gmail.com').trim().toLowerCase();
  const adminPass = process.env.ADMIN_PASSWORD || 'Admin@123';
  const existingAdmin = get('SELECT id FROM admins WHERE email = ?', [adminEmail]);
  if (!existingAdmin) {
    run(
      'INSERT INTO admins (email, password_sha1) VALUES (?, ?)',
      [adminEmail, sha1(adminPass)],
      false
    );
  }

  const catCount = get('SELECT COUNT(*) AS cnt FROM categories');
  if (!catCount || catCount.cnt === 0) {
    const categories = [
      {
        name: 'Signature Espresso',
        slug: 'signature-espresso',
        description: '9-bar precision extractions with velvety golden crema and deep cocoa resonance.',
        image_url: '/images/prod-nitro-stout.jpg',
        sort_order: 1,
      },
      {
        name: 'Artisan Lattes',
        slug: 'artisan-lattes',
        description: 'Silky microfoam, Madagascar vanilla, salted caramel, and ceremonial pours.',
        image_url: '/images/prod-iced-breve.jpg',
        sort_order: 2,
      },
      {
        name: 'Cold Brew & Nitro',
        slug: 'cold-brew-nitro',
        description: '18-hour Kyoto slow-drip and nitrogen-infused velvet cold brews.',
        image_url: '/images/blog-cold-brew.jpg',
        sort_order: 3,
      },
      {
        name: 'Reserve Beans',
        slug: 'reserve-beans',
        description: 'Small-batch, high-altitude single-origin whole beans roasted weekly.',
        image_url: '/images/prod-sovereign-beans.jpg',
        sort_order: 4,
      },
    ];
    for (const c of categories) {
      run(
        'INSERT INTO categories (name, slug, description, image_url, sort_order) VALUES (?, ?, ?, ?, ?)',
        [c.name, c.slug, c.description, c.image_url, c.sort_order],
        false
      );
    }
  }

  const prodCount = get('SELECT COUNT(*) AS cnt FROM products');
  if (!prodCount || prodCount.cnt === 0) {
    const cats = all('SELECT id, slug FROM categories');
    const catMap = Object.fromEntries(cats.map((c) => [c.slug, c.id]));

    const products = [
      {
        category_id: catMap['signature-espresso'] || 1,
        name: 'ID Golden Crema Espresso',
        slug: 'id-golden-crema-espresso',
        subtitle: 'Double Ristretto • 9-Bar Extraction',
        description:
          'Our flagship double-shot ristretto pulled from Ethiopian Yirgacheffe and Brazilian Cerrado beans. Expect thick tiger-striped golden crema, roasted hazelnut warmth, and a dark chocolate finish.',
        roast_level: 'Medium-Dark',
        origin: 'Ethiopia & Brazil',
        tasting_notes: 'Dark Chocolate, Roasted Hazelnut, Golden Caramel',
        size_label: '60ml Double Shot',
        price: 5.5,
        compare_at_price: 6.5,
        image_url: '/images/prod-espresso-gold.jpg',
        is_popular: 1,
        stock_qty: 120,
      },
      {
        category_id: catMap['artisan-lattes'] || 2,
        name: 'Velvet Salted Caramel Latte',
        slug: 'velvet-salted-caramel-latte',
        subtitle: 'House Caramel • Silky Microfoam',
        description:
          'Velvety steamed organic milk folded into our signature espresso and finished with slow-simmered sea-salt amber caramel and a delicate gold-brown foam swirl.',
        roast_level: 'Medium',
        origin: 'Colombia Huila',
        tasting_notes: 'Amber Caramel, Toasted Almond, Sweet Cream',
        size_label: '350ml / 12oz',
        price: 7.25,
        compare_at_price: 8.5,
        image_url: '/images/prod-caramel-latte.jpg',
        is_popular: 1,
        stock_qty: 95,
      },
      {
        category_id: catMap['cold-brew-nitro'] || 3,
        name: 'Kyoto 18-Hour Reserve Cold Brew',
        slug: 'kyoto-18-hour-reserve-cold-brew',
        subtitle: 'Slow Drip • Crystal Ice Sphere',
        description:
          'Steeped drop by drop for 18 hours in chilled mountain-filtered water for zero bitterness, wine-like clarity, and a lingering cacao-nib sweetness.',
        roast_level: 'Light-Medium',
        origin: 'Kenya Nyeri AA',
        tasting_notes: 'Blackcurrant, Cacao Nib, Molasses',
        size_label: '300ml / 10oz',
        price: 6.75,
        compare_at_price: 7.75,
        image_url: '/images/prod-cold-brew.jpg',
        is_popular: 1,
        stock_qty: 80,
      },
      {
        category_id: catMap['artisan-lattes'] || 2,
        name: 'Noir Truffle Reserve Mocha',
        slug: 'noir-truffle-reserve-mocha',
        subtitle: '72% Belgian Ganache • Espresso',
        description:
          'Single-origin espresso whisked with melted 72% Belgian dark chocolate ganache, steamed oat-milk silk, and a dusting of roasted cocoa.',
        roast_level: 'Dark',
        origin: 'Sumatra & Peru',
        tasting_notes: 'Belgian Cacao, Espresso, Spiced Vanilla',
        size_label: '350ml / 12oz',
        price: 7.95,
        compare_at_price: 9.0,
        image_url: '/images/prod-mocha-reserve.jpg',
        is_popular: 1,
        stock_qty: 75,
      },
      {
        category_id: catMap['cold-brew-nitro'] || 3,
        name: 'Cascading Gold Nitro Stout',
        slug: 'cascading-gold-nitro-stout',
        subtitle: 'Nitrogen Infused • Creamy Head',
        description:
          'Chilled cold brew charged with pure food-grade nitrogen for a cascading crema crown and velvety stout-like mouthfeel without any dairy.',
        roast_level: 'Medium',
        origin: 'Guatemala Antigua',
        tasting_notes: 'Toffee, Roasted Walnut, Milk Chocolate',
        size_label: '330ml / 11oz',
        price: 7.0,
        compare_at_price: null,
        image_url: '/images/prod-nitro-stout.jpg',
        is_popular: 1,
        stock_qty: 60,
      },
      {
        category_id: catMap['artisan-lattes'] || 2,
        name: 'Almond Praline Iced Breve',
        slug: 'almond-praline-iced-breve',
        subtitle: 'Whipped Cream • Toasted Almonds',
        description:
          'Double espresso poured over chilled half-and-half, topped with whipped cream, dark chocolate drizzle, and toasted almond flakes.',
        roast_level: 'Medium-Dark',
        origin: 'Brazil & Colombia',
        tasting_notes: 'Toasted Almond, Dark Fudge, Vanilla',
        size_label: '400ml / 14oz',
        price: 8.25,
        compare_at_price: 9.5,
        image_url: '/images/prod-iced-breve.jpg',
        is_popular: 1,
        stock_qty: 65,
      },
      {
        category_id: catMap['reserve-beans'] || 4,
        name: 'ID Sovereign Roast Whole Beans',
        slug: 'id-sovereign-roast-whole-beans',
        subtitle: '250g Bag • Small-Batch Roasted',
        description:
          'Our signature house roast in whole-bean form, sealed in a nitrogen-flushed gold-valve pouch within 24 hours of roasting.',
        roast_level: 'Medium-Dark',
        origin: 'Ethiopia, Colombia & Brazil',
        tasting_notes: 'Caramelized Sugar, Cocoa, Bergamot',
        size_label: '250g Whole Bean',
        price: 22.0,
        compare_at_price: 26.0,
        image_url: '/images/prod-sovereign-beans.jpg',
        is_popular: 0,
        stock_qty: 45,
      },
      {
        category_id: catMap['signature-espresso'] || 1,
        name: 'Amber Honey Cortado',
        slug: 'amber-honey-cortado',
        subtitle: 'Equal Parts Espresso & Warm Milk',
        description:
          'Balanced 1:1 espresso and textured milk kissed with wildflower raw honey and a hint of Ceylon cinnamon.',
        roast_level: 'Medium',
        origin: 'Costa Rica Tarrazú',
        tasting_notes: 'Wildflower Honey, Citrus Zest, Cinnamon',
        size_label: '130ml / 4.5oz',
        price: 5.95,
        compare_at_price: null,
        image_url: '/images/prod-honey-cortado.jpg',
        is_popular: 0,
        stock_qty: 90,
      },
    ];

    for (const p of products) {
      run(
        `INSERT INTO products (
          category_id, name, slug, subtitle, description, roast_level, origin,
          tasting_notes, size_label, price, compare_at_price, image_url, is_popular, in_stock, stock_qty
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          p.category_id,
          p.name,
          p.slug,
          p.subtitle,
          p.description,
          p.roast_level,
          p.origin,
          p.tasting_notes,
          p.size_label,
          p.price,
          p.compare_at_price,
          p.image_url,
          p.is_popular,
          p.stock_qty,
        ],
        false
      );
    }
  }

  const discCount = get('SELECT COUNT(*) AS cnt FROM discounts');
  if (!discCount || discCount.cnt === 0) {
    run(
      `INSERT INTO discounts (code, type, value, min_order, description, active) VALUES
       ('IDGOLD15', 'percent', 15, 20, '15% off luxury coffee orders over $20', 1),
       ('WELCOME5', 'fixed', 5, 15, '$5 off your first ID café order ($15+)', 1)`,
      [],
      false
    );
  }

  const blogCount = get('SELECT COUNT(*) AS cnt FROM blogs');
  if (!blogCount || blogCount.cnt === 0) {
    const blogs = [
      {
        title: 'The Art of Golden Crema & 9-Bar Espresso Extraction',
        slug: 'art-of-golden-crema-espresso-extraction',
        excerpt:
          'Discover how water temperature, 9-bar pressure, and fresh roast degassing unite to create tiger-striped golden crema in every ID espresso shot.',
        image_url: '/images/prod-honey-cortado.jpg',
        author: 'ID Head Roaster',
        read_time: '4 min read',
        meta_title: 'The Art of Golden Crema & 9-Bar Espresso | ID Luxury Coffee',
        meta_description:
          'Learn the science and craft behind rich golden espresso crema, optimal 9-bar extraction pressure, and freshly roasted specialty coffee beans.',
        meta_keywords:
          'golden crema, 9-bar espresso, luxury coffee, espresso extraction, specialty coffee beans, ID coffee',
        content_html: `
          <p>Every memorable espresso begins long before the portafilter locks into the group head. At <strong>ID Luxury Coffee</strong>, our golden crema is the visual signature of precision roasting, controlled resting, and calibrated 9-bar extraction.</p>
          <h2>Why Crema Turns Warm Amber &amp; Gold</h2>
          <p>During roasting, Maillard reactions and caramelization transform natural sugars and amino acids inside the green coffee seed while trapping carbon dioxide. When 93°C filtered water meets finely ground coffee at 9 bars of pressure, emulsified coffee oils bind with microscopic CO₂ bubbles to form a velvety, hazelnut-gold crown.</p>
          <h2>Three Pillars of an ID Shot</h2>
          <ul>
            <li><strong>Precision Grind Distribution:</strong> Uniform particle size ensures even resistance and sweet extraction without channeling.</li>
            <li><strong>Temperature Stability:</strong> Within ±0.5°C, floral aromatics shine while bitter compounds remain restrained.</li>
            <li><strong>Freshness Window:</strong> We rest our beans 7–14 days post-roast so aromatics peak and crema stays dense.</li>
          </ul>
          <p>Taste the difference in our <a href="/menu">Signature Espresso collection</a> or order whole beans roasted to order.</p>
        `,
      },
      {
        title: 'Single-Origin Pour-Over vs. 18-Hour Kyoto Cold Brew',
        slug: 'single-origin-pour-over-vs-kyoto-cold-brew',
        excerpt:
          'Compare bright, floral hand-poured filter coffee with the silky, low-acid depth of 18-hour slow-drip cold extraction.',
        image_url: '/images/blog-cold-brew.jpg',
        author: 'ID Sensory Lab',
        read_time: '5 min read',
        meta_title: 'Pour-Over vs. 18-Hour Cold Brew Coffee | ID Coffee Journal',
        meta_description:
          'Explore the flavor chemistry difference between hot single-origin pour-over coffee and 18-hour Kyoto cold brew extraction.',
        meta_keywords:
          'cold brew coffee, pour over coffee, Kyoto slow drip, single origin coffee, low acid coffee',
        content_html: `
          <p>Temperature is one of the most powerful variables in coffee brewing. The exact same single-origin harvest can taste like sparkling bergamot when brewed hot, or dark cacao and velvety molasses when steeped cold over 18 hours.</p>
          <h2>Hot Pour-Over: Clarity &amp; Brightness</h2>
          <p>Hot water (92–96°C) rapidly dissolves organic acids and volatile floral esters. In a pour-over carafe, paper filtration removes heavy oils, yielding a tea-like, crystal-clear cup that celebrates high-altitude Ethiopian and Kenyan terroir.</p>
          <h2>18-Hour Kyoto Cold Brew: Velvet &amp; Zero Bitterness</h2>
          <p>Cold water extracts sweetness and body slowly while leaving behind up to 60% of the sharper bitter compounds. The result is a naturally sweet, chocolate-forward elixir that shines over a crystal ice sphere or charged with nitrogen.</p>
          <p>Experience both styles freshly crafted at <strong>ID</strong> and delivered straight to your door.</p>
        `,
      },
      {
        title: 'From Cherry to Cup: How Roast Profiles Shape Flavor & Aroma',
        slug: 'from-cherry-to-cup-roast-profiles-flavor',
        excerpt:
          'Trace our high-altitude coffee cherries from harvest and honey processing to small-batch drum roasting under warm golden supervision.',
        image_url: '/images/prod-sovereign-beans.jpg',
        author: 'ID Sourcing Team',
        read_time: '6 min read',
        meta_title: 'From Cherry to Cup: Coffee Roast Profiles Explained | ID Coffee',
        meta_description:
          'Understand light, medium, and dark roast profiles and how small-batch roasting unlocks caramel, chocolate, and floral tasting notes.',
        meta_keywords:
          'coffee roast profiles, small batch coffee, specialty coffee sourcing, medium dark roast, ID coffee store',
        content_html: `
          <p>Specialty coffee is an agricultural craft before it is a culinary one. At ID, every lot is cupped and scored above 86 points before entering our roastery.</p>
          <h2>Light vs. Medium-Dark Luxury Roasts</h2>
          <p><strong>Light Roasts</strong> preserve origin character — jasmine, stone fruit, and vibrant acidity. <strong>Medium-Dark Roasts</strong> develop deeper caramelized sugars, toasted almond, and dark cocoa notes that pair effortlessly with steamed milk and espresso crema.</p>
          <h2>Small-Batch Freshness Guarantee</h2>
          <p>Unlike mass-market coffee that sits in warehouses for months, ID roasts in micro-batches every week and ships in valve-sealed bags so your morning ritual smells like a warm artisan café.</p>
        `,
      },
    ];

    for (const b of blogs) {
      run(
        `INSERT INTO blogs (
          title, slug, excerpt, content_html, image_url, author, read_time,
          meta_title, meta_description, meta_keywords, published
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          b.title,
          b.slug,
          b.excerpt,
          b.content_html,
          b.image_url,
          b.author,
          b.read_time,
          b.meta_title,
          b.meta_description,
          b.meta_keywords,
        ],
        false
      );
    }
  }

  persist();
}

async function initDb() {
  if (db) return db;
  SQL = await initSqlJs();
  ensureDir(DB_PATH);

  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  createSchema();
  seedDefaults();
  return db;
}

module.exports = {
  initDb,
  all,
  get,
  run,
  persist,
  sha1,
  verifySha1,
  slugify,
};
