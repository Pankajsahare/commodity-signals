# Sahare Wealth Commodity Micropages (WordPress)

Dynamically renders SEO-ready, server-side HTML (SSR) micropages, expiry calendar, Markdown alternates (`.md`), JSON-LD schema, and XML sitemap from `commodity-signals` public NCDEX bhavcopy data.

## Routes created automatically

- `/commodity-market-snapshot/` — SSR Hub (via `[sw_commodity_snapshot]` shortcode on existing page ID `4574`)
- `/commodity-market-snapshot/{slug}/` — Dynamic micropage per NCDEX commodity in `config/commodities.json`
- `/commodity-market-snapshot/expiry-calendar/` — Full unexpired NCDEX contract expiry calendar
- `/commodity-market-snapshot/{slug}.md` and `/commodity-market-snapshot/expiry-calendar.md` — Clean Markdown alternates
- `/commodity-sitemap.xml` — Dynamic XML sitemap (no trailing-slash 301 redirect, real `<lastmod>` from NCDEX `tradeDate`)

Adding a new NCDEX commodity to `config/commodities.json` automatically creates its page, internal links, schema, and sitemap entry on the next build.

## Install

1. Upload the `sw-commodity-micropages/` folder into `wp-content/plugins/sw-commodity-micropages/` and activate **Sahare Wealth Commodity Micropages**.
2. On page `/commodity-market-snapshot/` (ID `4574`), replace the Custom HTML block with a Shortcode block containing:
   ```
   [sw_commodity_snapshot]
   ```
3. Visit **Settings → Permalinks** and click **Save Changes** once (the plugin also auto-flushes rewrite rules once on activation/version change).
4. **ThinkRank SEO / robots.txt**:
   - The plugin hooks `robots_txt` to append `Sitemap: https://www.advisor4u.in/commodity-sitemap.xml` and registers a WordPress Core Sitemaps provider (`commodities`).
   - Because ThinkRank SEO currently generates a custom static `robots.txt` and `sitemap_index.xml`, also add `https://www.advisor4u.in/commodity-sitemap.xml` in ThinkRank SEO's robots.txt / custom sitemap settings and submit it in Google Search Console.
5. **LiteSpeed Cache**:
   - Pages emit `X-LiteSpeed-Tag: sw_csnap` and auto-purge whenever a new NCDEX `tradeDate` is detected.
   - Admins can force an immediate refresh at `/commodity-market-snapshot/` using `?sw_csnap_refresh=1&_wpnonce=<nonce>`.

## Data policy

Only official public **NCDEX end-of-day bhavcopy** data is exposed (`public/index.json` and `public/commodities/<slug>.json`). No MCX broker data, no Yahoo intraday estimates, and no BUY/SELL trading signals are ever exposed publicly.
