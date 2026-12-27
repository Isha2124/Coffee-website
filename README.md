# ID — Luxury Perfume E-Commerce Storefront

A complete, white-label **luxury perfume store** built with **Node.js, Express, SQLite (`sql.js`), Tailwind CSS, and Vanilla JavaScript**. Designed to be customized and sold to real fragrance boutiques.

## Key Features

- **Luxury Storefront**: Original **ID** monogram logo & favicon, default Light theme (Ivory `#FAF7F2`, Champagne Gold `#C5A059`, Deep Brown `#2C1E16`) with persistent Dark mode toggle, cinematic hero with floating perfume flacons, golden mist canvas, mouse-responsive parallax (plus automatic fallback for reduced-motion/no-canvas), and a featured fragrance carousel.
- **Product Discovery & Shopping**: Search and filters (fragrance family, bottle size `30ml/50ml/100ml`, max price, in-stock only), dedicated product pages (`/perfumes/:slug`) with multi-image galleries, olfactory notes, concentration, size-specific pricing & stock, wishlist, cart with promo codes, shipping rules, guest & account checkout, and order tracking.
- **Transparent Payment Handling**: When `STRIPE_SECRET_KEY` is not configured, checkout clearly displays **Cash on Delivery (Demo / Test Checkout)**—never a fake card payment success.
- **Admin Console (`/admin`)**: Separate `admins` table & session cookie, **bcrypt** password hashing, initial credentials via `ADMIN_EMAIL` / `ADMIN_PASSWORD`, **mandatory password change on first login**, full CRUD for products/variants/categories/discounts/blogs, order status & tracking updates, manual order creation, CSV export, customer management, analytics, and white-label **Store Settings**.
- **SEO & Journal**: Server-side HTML injection for `/`, `/shop`, `/category/:slug`, `/perfumes/:slug`, `/blogs`, and `/blogs/:slug`; `Product` & `BlogPosting` JSON-LD structured data with real prices and availability; dynamic `/sitemap.xml` and `/robots.txt`; 3 illustrated beginner-friendly technical blog posts.

---

## Local Setup

1. **Install dependencies** (requires Node.js 18+):
   ```bash
   npm install
   ```
2. **Configure environment variables**:
   Copy `.env.example` to `.env` and set your `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `SESSION_SECRET`.
3. **Start the store**:
   ```bash
   npm start
   ```
   Open `http://localhost:3000`.
4. **Run automated end-to-end tests**:
   ```bash
   npm test
   ```

---

## Render Deployment Guide (with Persistent SQLite Storage)

This repository includes `render.yaml` pre-configured with a **Render Persistent Disk** mounted at `/var/data` so your SQLite database (`DB_PATH=/var/data/id_perfume.db`) survives restarts and redeployments.

> **Note**: Render Persistent Disks require a paid Render plan (e.g., `starter`).

1. Push this repository to GitHub.
2. In the [Render Dashboard](https://dashboard.render.com), click **New → Blueprint** and select your repository.
3. Set the prompted environment variables:
   - `BASE_URL`: Your live HTTPS URL (e.g., `https://your-perfume-store.onrender.com`)
   - `ADMIN_EMAIL`: Your store owner's admin email
   - `ADMIN_PASSWORD`: A strong initial password (the owner will be required to change it on first login at `/admin`)
4. Deploy. Verify health at `https://your-domain/api/health`.

---

## Database Backup Instructions

Because all products, orders, settings, and users live in a single SQLite file (`DB_PATH`):

- **Local**: Copy `./data/id_perfume.db` while the server is idle or use `cp data/id_perfume.db backups/id_perfume-$(date +%F).db`.
- **Render**: Open the Render **Shell** for your web service and copy `/var/data/id_perfume.db` to an external backup bucket (e.g., S3/R2) or download via `scp`/Render disk snapshots.
- **Orders CSV**: Download anytime from **Admin → Orders → Export Orders CSV** (`/api/admin/orders/export`).

---

## Google Search Console & Bing Webmaster Tools Setup

1. Deploy your store with `BASE_URL` set to your custom domain.
2. **Google Search Console**:
   - Visit [Google Search Console](https://search.google.com/search-console) → **Add Property** (Domain or URL prefix).
   - Verify ownership via DNS TXT record (recommended) or HTML tag.
   - Open **Sitemaps** and submit `https://yourdomain.com/sitemap.xml`.
3. **Bing Webmaster Tools**:
   - Visit [Bing Webmaster Tools](https://www.bing.com/webmasters) → Add your site (or import directly from Google Search Console).
   - Submit `https://yourdomain.com/sitemap.xml`.

### Launch Checklist for Indexing & Search Traffic

> **Important**: Search rankings depend on domain authority, competition, content quality, and user engagement—no store can guarantee a specific ranking within one month. Use this checklist to ensure clean indexing and measurement:

- [ ] Set `BASE_URL` in production so canonical URLs, `sitemap.xml`, and `robots.txt` use your live domain.
- [ ] Review and customize all `[OWNER REVIEW REQUIRED]` sections on `/about`, `/contact`, `/shipping`, `/returns`, `/privacy`, and `/terms`.
- [ ] Replace demo products or uncheck **Demo Label** in Admin → Products.
- [ ] Submit `/sitemap.xml` in Google Search Console and Bing Webmaster Tools.
- [ ] Use **URL Inspection** in Search Console to request indexing for `/`, `/shop`, your top `/perfumes/:slug` pages, and your 3 `/blogs/:slug` guides.
- [ ] Monitor Search Console **Coverage / Indexing** and **Performance** reports weekly to refine meta titles and descriptions.
