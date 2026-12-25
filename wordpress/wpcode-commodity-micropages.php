if (!class_exists('SW_Commodity_Micropages', false)) {
final class SW_Commodity_Micropages
{
    public const VERSION = '1.0.0';
    private const REWRITE_VER_OPTION = 'sw_csnap_rewrite_ver';
    private const LAST_TRADE_DATE_OPTION = 'sw_csnap_last_trade_date';
    private const STALE_INDEX_OPTION = 'sw_csnap_stale_index';
    private const STALE_ITEM_PREFIX = 'sw_csnap_stale_item_';
    private const TRANS_INDEX = 'sw_csnap_idx_v1';
    private const TRANS_ITEM_PREFIX = 'sw_csnap_itm_v1_';
    private const INDEX_TTL = 1800; // 30 minutes
    private const ITEM_TTL = 3600;  // 1 hour
    private const FETCH_TIMEOUT = 8;

    private ?array $route = null;
    private ?array $indexCache = null;
    private array $itemCache = [];
    private bool $headBuffering = false;

    public static function hub_slug(): string
    {
        return defined('SW_COMMODITY_HUB_SLUG') ? trim((string) SW_COMMODITY_HUB_SLUG, '/') : 'commodity-market-snapshot';
    }

    public static function data_base(): string
    {
        $base = defined('SW_COMMODITY_DATA_BASE')
            ? (string) SW_COMMODITY_DATA_BASE
            : 'https://pankajsahare.github.io/commodity-signals/public/';
        return rtrim($base, '/') . '/';
    }

    public static function hub_url(): string
    {
        return home_url('/' . self::hub_slug() . '/');
    }

    public static function sitemap_url(): string
    {
        return home_url('/commodity-sitemap.xml');
    }

    public function register(): void
    {
        if (did_action('init')) {
            $this->add_rewrite_rules();
            $this->register_core_sitemap_provider();
            $this->maybe_handle_refresh_query();
            $this->maybe_flush_rewrites();
        } else {
            add_action('init', [$this, 'add_rewrite_rules'], 10);
            add_action('init', [$this, 'maybe_flush_rewrites'], 99);
        }
        add_filter('query_vars', [$this, 'register_query_vars']);
        add_filter('redirect_canonical', [$this, 'prevent_sitemap_redirect'], 10, 2);
        add_action('template_redirect', [$this, 'handle_virtual_routes'], 1);
        add_filter('robots_txt', [$this, 'append_sitemap_to_robots'], 99, 2);
        if (!did_action('init')) {
            add_action('init', [$this, 'register_core_sitemap_provider'], 20);
            add_action('init', [$this, 'maybe_handle_refresh_query'], 15);
        }
        add_shortcode('sw_commodity_snapshot', [$this, 'shortcode_hub']);
        add_action('admin_post_sw_csnap_refresh', [$this, 'handle_manual_refresh']);

        // Hub page SEO overrides (page slug matches hub_slug)
        add_action('wp', [$this, 'setup_seo_hooks'], 1);
        add_action('wp_head', [$this, 'start_head_buffer'], 0);
        add_action('wp_head', [$this, 'finish_head_buffer'], PHP_INT_MAX - 10);
        add_filter('body_class', [$this, 'filter_body_class']);

    }

    public static function activate(): void
    {
        $self = new self();
        $self->add_rewrite_rules();
        flush_rewrite_rules();
        update_option(self::REWRITE_VER_OPTION, self::VERSION, false);
    }

    public static function deactivate(): void
    {
        flush_rewrite_rules();
    }

    public function add_rewrite_rules(): void
    {
        $hub = preg_quote(self::hub_slug(), '#');
        add_rewrite_rule('^commodity-sitemap\.xml$', 'index.php?sw_csnap_sitemap=1', 'top');
        add_rewrite_rule('^' . $hub . '/expiry-calendar\.md$', 'index.php?sw_csnap_view=expiry&sw_csnap_fmt=md', 'top');
        add_rewrite_rule('^' . $hub . '/expiry-calendar/?$', 'index.php?sw_csnap_view=expiry', 'top');
        add_rewrite_rule('^' . $hub . '/([a-z0-9-]+)\.md$', 'index.php?sw_csnap_view=commodity&sw_csnap_slug=$matches[1]&sw_csnap_fmt=md', 'top');
        add_rewrite_rule('^' . $hub . '/([a-z0-9-]+)/?$', 'index.php?sw_csnap_view=commodity&sw_csnap_slug=$matches[1]', 'top');
    }

    public function maybe_flush_rewrites(): void
    {
        if (get_option(self::REWRITE_VER_OPTION) !== self::VERSION) {
            flush_rewrite_rules(false);
            update_option(self::REWRITE_VER_OPTION, self::VERSION, false);
        }
    }

    public function register_query_vars(array $vars): array
    {
        $vars[] = 'sw_csnap_sitemap';
        $vars[] = 'sw_csnap_view';
        $vars[] = 'sw_csnap_slug';
        $vars[] = 'sw_csnap_fmt';
        return $vars;
    }

    public function prevent_sitemap_redirect($redirect_url, $requested_url)
    {
        if ((int) get_query_var('sw_csnap_sitemap') === 1 || get_query_var('sw_csnap_fmt') === 'md') {
            return false;
        }
        return $redirect_url;
    }

    public function maybe_handle_refresh_query(): void
    {
        if (!isset($_GET['sw_csnap_refresh'])) {
            return;
        }
        if (!current_user_can('manage_options')) {
            return;
        }
        $nonce = isset($_GET['_wpnonce']) ? sanitize_text_field(wp_unslash($_GET['_wpnonce'])) : '';
        if (!wp_verify_nonce($nonce, 'sw_csnap_refresh')) {
            return;
        }
        $this->purge_caches();
        wp_safe_redirect(remove_query_arg(['sw_csnap_refresh', '_wpnonce']));
        exit;
    }

    public function handle_manual_refresh(): void
    {
        if (!current_user_can('manage_options') || !check_admin_referer('sw_csnap_refresh')) {
            wp_die('Unauthorized', 403);
        }
        $this->purge_caches();
        wp_safe_redirect(self::hub_url());
        exit;
    }

    private function purge_caches(?array $index = null): void
    {
        $idx = $index ?? $this->get_stale_index();
        delete_transient(self::TRANS_INDEX);
        if (is_array($idx) && !empty($idx['commodities'])) {
            foreach ($idx['commodities'] as $c) {
                $slug = sanitize_title((string) ($c['slug'] ?? ''));
                if ($slug !== '') {
                    delete_transient(self::TRANS_ITEM_PREFIX . $slug);
                }
            }
        }
        if (has_action('litespeed_purge_tag')) {
            do_action('litespeed_purge_tag', 'sw_csnap');
        }
        if (has_action('litespeed_purge_url')) {
            do_action('litespeed_purge_url', self::hub_url());
            do_action('litespeed_purge_url', self::hub_url() . 'expiry-calendar/');
            do_action('litespeed_purge_url', self::hub_url() . 'expiry-calendar.md');
            do_action('litespeed_purge_url', self::sitemap_url());
            if (is_array($idx) && !empty($idx['commodities'])) {
                foreach ($idx['commodities'] as $c) {
                    $slug = sanitize_title((string) ($c['slug'] ?? ''));
                    if ($slug !== '') {
                        do_action('litespeed_purge_url', self::hub_url() . $slug . '/');
                        do_action('litespeed_purge_url', self::hub_url() . $slug . '.md');
                    }
                }
            }
        }
    }

    private function get_stale_index(): ?array
    {
        $raw = get_option(self::STALE_INDEX_OPTION, null);
        return is_array($raw) ? $raw : null;
    }

    private function fetch_json(string $url): ?array
    {
        $res = wp_remote_get($url, [
            'timeout' => self::FETCH_TIMEOUT,
            'redirection' => 2,
            'headers' => ['Accept' => 'application/json'],
        ]);
        if (is_wp_error($res)) {
            return null;
        }
        $code = (int) wp_remote_retrieve_response_code($res);
        if ($code !== 200) {
            return null;
        }
        $body = wp_remote_retrieve_body($res);
        $data = json_decode($body, true);
        return is_array($data) ? $data : null;
    }

    public function get_index(): ?array
    {
        if ($this->indexCache !== null) {
            return $this->indexCache;
        }
        $cached = get_transient(self::TRANS_INDEX);
        if (is_array($cached)) {
            $this->indexCache = $cached;
            return $cached;
        }
        $fresh = $this->fetch_json(self::data_base() . 'index.json');
        if (is_array($fresh) && !empty($fresh['commodities'])) {
            $prev_td = (string) get_option(self::LAST_TRADE_DATE_OPTION, '');
            $new_td = (string) ($fresh['tradeDate'] ?? '');
            set_transient(self::TRANS_INDEX, $fresh, self::INDEX_TTL);
            update_option(self::STALE_INDEX_OPTION, $fresh, false);
            if ($new_td !== '' && $new_td !== $prev_td) {
                update_option(self::LAST_TRADE_DATE_OPTION, $new_td, false);
                $this->purge_caches($fresh);
                set_transient(self::TRANS_INDEX, $fresh, self::INDEX_TTL);
            }
            $this->indexCache = $fresh;
            return $fresh;
        }
        $stale = $this->get_stale_index();
        if ($stale !== null) {
            set_transient(self::TRANS_INDEX, $stale, 300); // retry in 5 min
            $this->indexCache = $stale;
            return $stale;
        }
        return null;
    }

    public function get_commodity(string $slug): ?array
    {
        $slug = sanitize_title($slug);
        if ($slug === '') {
            return null;
        }
        if (isset($this->itemCache[$slug])) {
            return $this->itemCache[$slug];
        }
        $tkey = self::TRANS_ITEM_PREFIX . $slug;
        $cached = get_transient($tkey);
        if (is_array($cached)) {
            $this->itemCache[$slug] = $cached;
            return $cached;
        }
        $fresh = $this->fetch_json(self::data_base() . 'commodities/' . rawurlencode($slug) . '.json');
        if (is_array($fresh) && !empty($fresh['slug'])) {
            set_transient($tkey, $fresh, self::ITEM_TTL);
            update_option(self::STALE_ITEM_PREFIX . $slug, $fresh, false);
            $this->itemCache[$slug] = $fresh;
            return $fresh;
        }
        $stale = get_option(self::STALE_ITEM_PREFIX . $slug, null);
        if (is_array($stale)) {
            set_transient($tkey, $stale, 300);
            $this->itemCache[$slug] = $stale;
            return $stale;
        }
        return null;
    }

    private function find_index_item(array $index, string $slug): ?array
    {
        foreach ($index['commodities'] as $c) {
            if (($c['slug'] ?? '') === $slug) {
                return $c;
            }
        }
        return null;
    }

    public function append_sitemap_to_robots(string $output, bool $public): string
    {
        if (!$public) {
            return $output;
        }
        $line = 'Sitemap: ' . self::sitemap_url();
        if (stripos($output, $line) === false) {
            $output = rtrim($output) . "\n\n" . $line . "\n";
        }
        return $output;
    }

    public function register_core_sitemap_provider(): void
    {
        if (!function_exists('wp_register_sitemap_provider') || !class_exists('WP_Sitemaps_Provider')) {
            return;
        }
        if (!class_exists('SW_Commodity_Sitemap_Provider', false)) {
            return;
        }
        wp_register_sitemap_provider('commodities', new SW_Commodity_Sitemap_Provider($this));
    }

    public function handle_virtual_routes(): void
    {
        if ((int) get_query_var('sw_csnap_sitemap') === 1) {
            $this->serve_sitemap();
            exit;
        }
        $view = (string) get_query_var('sw_csnap_view');
        if ($view === '') {
            return;
        }

        $idx = $this->get_index();
        $fmt = (string) get_query_var('sw_csnap_fmt');

        if ($view === 'expiry') {
            if (!$idx) {
                $this->serve_404();
                return;
            }
            $this->route = ['type' => 'expiry', 'index' => $idx];
            if ($fmt === 'md') {
                $this->serve_markdown_expiry($idx);
                exit;
            }
            $this->render_virtual_page();
            exit;
        }

        if ($view === 'commodity') {
            $slug = sanitize_title((string) get_query_var('sw_csnap_slug'));
            if (!$idx || $slug === '' || $this->find_index_item($idx, $slug) === null) {
                $this->serve_404();
                return;
            }
            $detail = $this->get_commodity($slug);
            if (!$detail) {
                $this->serve_404();
                return;
            }
            $this->route = ['type' => 'commodity', 'slug' => $slug, 'index' => $idx, 'detail' => $detail];
            if ($fmt === 'md') {
                $this->serve_markdown_commodity($detail);
                exit;
            }
            $this->render_virtual_page();
            exit;
        }
    }

    private function serve_404(): void
    {
        global $wp_query;
        $wp_query->set_404();
        status_header(404);
        nocache_headers();
    }

    private function send_cache_headers(string $trade_date): void
    {
        if (!headers_sent()) {
            header('X-LiteSpeed-Tag: sw_csnap');
            header('Cache-Control: public, max-age=1800, s-maxage=3600, stale-while-revalidate=86400');
            if ($trade_date !== '') {
                $ts = strtotime($trade_date . ' 17:00:00 Asia/Kolkata');
                if ($ts) {
                    header('Last-Modified: ' . gmdate('D, d M Y H:i:s', $ts) . ' GMT');
                }
            }
        }
    }

    private function serve_sitemap(): void
    {
        $idx = $this->get_index();
        $this->send_cache_headers((string) ($idx['tradeDate'] ?? ''));
        status_header(200);
        header('Content-Type: application/xml; charset=UTF-8');
        header('X-Robots-Tag: noindex, follow');

        echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
        echo '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' . "\n";
        if ($idx && !empty($idx['urls'])) {
            foreach ($idx['urls'] as $u) {
                $loc = esc_url((string) ($u['loc'] ?? ''));
                if ($loc === '') {
                    continue;
                }
                $lm = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) ($u['lastmod'] ?? '')) ? $u['lastmod'] : '';
                $cf = sanitize_key((string) ($u['changefreq'] ?? 'daily'));
                $pr = is_numeric($u['priority'] ?? null) ? (string) $u['priority'] : '0.8';
                echo "  <url>\n";
                echo "    <loc>{$loc}</loc>\n";
                if ($lm !== '') {
                    echo "    <lastmod>{$lm}</lastmod>\n";
                }
                echo "    <changefreq>{$cf}</changefreq>\n";
                echo "    <priority>{$pr}</priority>\n";
                echo "  </url>\n";
            }
        } else {
            echo "  <url><loc>" . esc_url(self::hub_url()) . "</loc></url>\n";
        }
        echo "</urlset>\n";
    }

    private function serve_markdown_commodity(array $d): void
    {
        $this->send_cache_headers((string) ($d['tradeDate'] ?? ''));
        status_header(200);
        header('Content-Type: text/markdown; charset=utf-8');
        $lines = [
            '---',
            'title: "' . str_replace('"', "'", (string) $d['name']) . ' Futures Price (NCDEX)"',
            'url: "' . $d['url'] . '"',
            'canonical: "' . $d['url'] . '"',
            'trade_date: "' . ($d['tradeDate'] ?? '') . '"',
            'source: "Official NCDEX end-of-day bhavcopy"',
            '---',
            '',
            '# ' . $d['name'] . ' Futures Price Today (NCDEX)',
            '',
            '- **Symbol:** ' . $d['sym'],
            '- **Delivery Centre:** ' . ($d['deliveryCentre'] ?: '—'),
            '- **Settlement / Close:** ' . self::fmt_in($d['price']) . ' ' . $d['unit'],
            '- **Daily Change:** ' . ($d['chgPct'] !== null ? sprintf('%+.2f%%', (float) $d['chgPct']) : '—'),
            '- **Spot Price:** ' . ($d['spotPrice'] !== null ? self::fmt_in($d['spotPrice']) . ' ' . $d['unit'] : '—'),
            '- **Active Expiry:** ' . ($d['activeExp'] ?? '—'),
            '- **52W Range:** ' . self::fmt_in($d['low52w']) . ' – ' . self::fmt_in($d['high52w']),
            '- **Total Open Interest:** ' . self::fmt_in($d['totalOi'], 0),
            '',
            (string) ($d['about'] ?? ''),
            '',
            'For informational purposes only — not investment advice or a recommendation to buy or sell.',
            '',
        ];
        echo implode("\n", $lines);
    }

    private function serve_markdown_expiry(array $idx): void
    {
        $this->send_cache_headers((string) ($idx['tradeDate'] ?? ''));
        status_header(200);
        header('Content-Type: text/markdown; charset=utf-8');
        $lines = [
            '---',
            'title: "NCDEX Agri Commodity Expiry Calendar"',
            'url: "' . self::hub_url() . 'expiry-calendar/"',
            'trade_date: "' . ($idx['tradeDate'] ?? '') . '"',
            '---',
            '',
            '# NCDEX Agri Commodity Expiry Calendar',
            '',
            '| Commodity | Symbol | Delivery Centre | Expiry | Days Left |',
            '| --- | --- | --- | --- | --- |',
        ];
        foreach (($idx['expiries'] ?? []) as $e) {
            $lines[] = '| ' . $e['name'] . ' | ' . ($e['sym'] ?? '') . ' | ' . ($e['deliveryCentre'] ?? '') . ' | ' . $e['exp'] . ' | ' . ($e['daysToExp'] ?? '—') . 'd |';
        }
        echo implode("\n", $lines) . "\n";
    }

    public function setup_seo_hooks(): void
    {
        if (is_page(self::hub_slug()) && $this->route === null) {
            $idx = $this->get_index();
            if ($idx) {
                $this->route = ['type' => 'hub', 'index' => $idx];
                $this->send_cache_headers((string) ($idx['tradeDate'] ?? ''));
            }
        }
        if ($this->route === null) {
            return;
        }
        add_filter('pre_get_document_title', [$this, 'filter_doc_title'], 999);
        remove_action('wp_head', 'rel_canonical');
        add_action('wp_head', [$this, 'output_seo_head'], PHP_INT_MAX - 5);
    }

    public function filter_body_class(array $classes): array
    {
        if ($this->route !== null && $this->route['type'] !== 'hub') {
            $classes[] = 'sw-csnap-virtual';
        }
        return $classes;
    }

    private function route_meta(): array
    {
        $site_name = get_bloginfo('name') ?: 'Sahare Wealth';
        $idx = $this->route['index'] ?? [];
        $td = (string) ($idx['tradeDate'] ?? '');
        $td_fmt = self::fmt_date($td);

        if ($this->route['type'] === 'commodity') {
            $d = $this->route['detail'];
            $price = self::fmt_in($d['price']);
            $chg = $d['chgPct'] !== null ? sprintf(' (%+.2f%%)', (float) $d['chgPct']) : '';
            return [
                'title' => $d['seoTitle'] . ' | ' . $site_name,
                'desc' => sprintf(
                    'Latest %s (%s) NCDEX futures price: %s %s%s as of %s. Check %s spot rate, basis, active contract chain, 52-week range, seasonality & expiries.',
                    $d['name'],
                    $d['sym'],
                    $price,
                    $d['unit'],
                    $chg,
                    $td_fmt,
                    $d['deliveryCentre'] ?: 'NCDEX'
                ),
                'canonical' => $d['url'],
                'md' => rtrim($d['url'], '/') . '.md',
                'lastmod' => $d['tradeDate'] ?? $td,
            ];
        }

        if ($this->route['type'] === 'expiry') {
            return [
                'title' => 'NCDEX Agri Commodity Expiry Calendar | ' . $site_name,
                'desc' => 'Upcoming NCDEX futures contract expiry dates across Jeera, Turmeric, Dhaniya, Black Pepper, Guar Seed, Guar Gum, Castor Seed & Cotton Seed Oilcake as of ' . $td_fmt . '.',
                'canonical' => self::hub_url() . 'expiry-calendar/',
                'md' => self::hub_url() . 'expiry-calendar.md',
                'lastmod' => $td,
            ];
        }

        $count = count($idx['commodities'] ?? []);
        return [
            'title' => 'NCDEX Agri Commodity Market Snapshot — Prices & Expiries | ' . $site_name,
            'desc' => sprintf(
                'Daily end-of-day NCDEX bhavcopy snapshot for %d agri commodities including Jeera, Turmeric, Dhaniya, Guar Seed, Guar Gum, Castor Seed, Cotton Seed Oilcake & Black Pepper (%s).',
                $count,
                $td_fmt
            ),
            'canonical' => self::hub_url(),
            'md' => '',
            'lastmod' => $td,
        ];
    }

    public function start_head_buffer(): void
    {
        if ($this->route === null) {
            return;
        }
        $this->headBuffering = true;
        ob_start();
    }

    public function finish_head_buffer(): void
    {
        if (!$this->headBuffering) {
            return;
        }
        $this->headBuffering = false;
        $buf = (string) ob_get_clean();

        // Strip conflicting SEO plugin tags (e.g. ThinkRank duplicate canonical/description/OG/schema on dynamic routes)
        $patterns = [
            '#<link\b[^>]*rel=["\']canonical["\'][^>]*>\s*#i',
            '#<meta\b[^>]*name=["\']description["\'][^>]*>\s*#i',
            '#<meta\b[^>]*property=["\']og:(?:title|description|url|type)["\'][^>]*>\s*#i',
            '#<meta\b[^>]*name=["\']twitter:(?:title|description|card)["\'][^>]*>\s*#i',
            '#<script\b[^>]*data-thinkrank=["\']schema-graph["\'][^>]*>.*?</script>\s*#is',
        ];
        if ($this->route['type'] !== 'hub') {
            $patterns[] = '#<link\b[^>]*type=["\']text/markdown["\'][^>]*>\s*#i';
        }
        $cleaned = preg_replace($patterns, '', $buf);
        echo is_string($cleaned) ? $cleaned : $buf;
    }

    public function filter_doc_title(string $title): string
    {
        if ($this->route === null) {
            return $title;
        }
        return $this->route_meta()['title'];
    }

    public function output_seo_head(): void
    {
        if ($this->route === null) {
            return;
        }
        $m = $this->route_meta();
        echo '<meta name="description" content="' . esc_attr($m['desc']) . '">' . "\n";
        echo '<meta name="robots" content="index, follow, max-snippet:-1, max-video-preview:-1, max-image-preview:large">' . "\n";
        echo '<link rel="canonical" href="' . esc_url($m['canonical']) . '">' . "\n";
        if ($m['md'] !== '') {
            echo '<link rel="alternate" type="text/markdown" href="' . esc_url($m['md']) . '">' . "\n";
        }
        echo '<meta property="og:title" content="' . esc_attr($m['title']) . '">' . "\n";
        echo '<meta property="og:description" content="' . esc_attr($m['desc']) . '">' . "\n";
        echo '<meta property="og:url" content="' . esc_url($m['canonical']) . '">' . "\n";
        echo '<meta property="og:type" content="website">' . "\n";
        echo '<meta name="twitter:card" content="summary">' . "\n";
        echo '<meta name="twitter:title" content="' . esc_attr($m['title']) . '">' . "\n";
        echo '<meta name="twitter:description" content="' . esc_attr($m['desc']) . '">' . "\n";

        $schema = $this->build_schema($m);
        echo '<script type="application/ld+json">' . wp_json_encode($schema, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG) . "</script>\n";
        echo '<style id="sw-csnap-css">' . $this->styles() . "</style>\n";
    }

    private function build_schema(array $meta): array
    {
        $site_name = get_bloginfo('name') ?: 'Sahare Wealth';
        $org = [
            '@type' => 'Organization',
            'name' => $site_name,
            'url' => home_url('/'),
        ];
        $lastmod = $meta['lastmod'] !== '' ? $meta['lastmod'] : gmdate('Y-m-d');
        $graph = [];

        if ($this->route['type'] === 'commodity') {
            $d = $this->route['detail'];
            $graph[] = [
                '@type' => 'WebPage',
                '@id' => $meta['canonical'] . '#webpage',
                'url' => $meta['canonical'],
                'name' => $meta['title'],
                'description' => $meta['desc'],
                'dateModified' => $lastmod,
                'isPartOf' => ['@type' => 'WebSite', 'name' => $site_name, 'url' => home_url('/')],
                'publisher' => $org,
            ];
            $graph[] = [
                '@type' => 'BreadcrumbList',
                'itemListElement' => [
                    ['@type' => 'ListItem', 'position' => 1, 'name' => 'Home', 'item' => home_url('/')],
                    ['@type' => 'ListItem', 'position' => 2, 'name' => 'Commodity Market Snapshot', 'item' => self::hub_url()],
                    ['@type' => 'ListItem', 'position' => 3, 'name' => $d['name'], 'item' => $meta['canonical']],
                ],
            ];
            $graph[] = [
                '@type' => 'Dataset',
                'name' => $d['name'] . ' (' . $d['sym'] . ') NCDEX End-of-Day Futures Data',
                'description' => $meta['desc'],
                'url' => $meta['canonical'],
                'creator' => $org,
                'dateModified' => $lastmod,
                'isAccessibleForFree' => true,
                'distribution' => [
                    '@type' => 'DataDownload',
                    'encodingFormat' => 'application/json',
                    'contentUrl' => self::data_base() . 'commodities/' . rawurlencode($d['slug']) . '.json',
                ],
            ];
            if (!empty($d['faqs'])) {
                $qas = [];
                foreach ($d['faqs'] as $fq) {
                    $qas[] = [
                        '@type' => 'Question',
                        'name' => $fq['q'],
                        'acceptedAnswer' => ['@type' => 'Answer', 'text' => $fq['a']],
                    ];
                }
                $graph[] = ['@type' => 'FAQPage', 'mainEntity' => $qas];
            }
        } elseif ($this->route['type'] === 'expiry') {
            $graph[] = [
                '@type' => 'WebPage',
                'url' => $meta['canonical'],
                'name' => $meta['title'],
                'description' => $meta['desc'],
                'dateModified' => $lastmod,
                'publisher' => $org,
            ];
            $graph[] = [
                '@type' => 'BreadcrumbList',
                'itemListElement' => [
                    ['@type' => 'ListItem', 'position' => 1, 'name' => 'Home', 'item' => home_url('/')],
                    ['@type' => 'ListItem', 'position' => 2, 'name' => 'Commodity Market Snapshot', 'item' => self::hub_url()],
                    ['@type' => 'ListItem', 'position' => 3, 'name' => 'Expiry Calendar', 'item' => $meta['canonical']],
                ],
            ];
        } else {
            $idx = $this->route['index'];
            $graph[] = [
                '@type' => 'WebPage',
                '@id' => $meta['canonical'] . '#webpage',
                'url' => $meta['canonical'],
                'name' => $meta['title'],
                'description' => $meta['desc'],
                'dateModified' => $lastmod,
                'publisher' => $org,
            ];
            $graph[] = [
                '@type' => 'BreadcrumbList',
                'itemListElement' => [
                    ['@type' => 'ListItem', 'position' => 1, 'name' => 'Home', 'item' => home_url('/')],
                    ['@type' => 'ListItem', 'position' => 2, 'name' => 'Commodity Market Snapshot', 'item' => $meta['canonical']],
                ],
            ];
            $items = [];
            $pos = 1;
            foreach (($idx['commodities'] ?? []) as $c) {
                $items[] = [
                    '@type' => 'ListItem',
                    'position' => $pos++,
                    'name' => $c['name'] . ' Futures Price (NCDEX)',
                    'url' => $c['url'],
                ];
            }
            if ($items) {
                $graph[] = ['@type' => 'ItemList', 'name' => 'NCDEX Agri Commodities', 'itemListElement' => $items];
            }
            $graph[] = [
                '@type' => 'Dataset',
                'name' => 'NCDEX Agri Commodity End-of-Day Bhavcopy Snapshot',
                'description' => $meta['desc'],
                'url' => $meta['canonical'],
                'dateModified' => $lastmod,
                'isAccessibleForFree' => true,
                'creator' => $org,
                'distribution' => [
                    '@type' => 'DataDownload',
                    'encodingFormat' => 'application/json',
                    'contentUrl' => self::data_base() . 'index.json',
                ],
            ];
        }

        return ['@context' => 'https://schema.org', '@graph' => $graph];
    }

    private function render_virtual_page(): void
    {
        global $wp_query;
        $wp_query->is_404 = false;
        $wp_query->is_page = false;
        $wp_query->is_singular = true;
        status_header(200);
        $this->send_cache_headers((string) ($this->route['index']['tradeDate'] ?? ''));

        $this->setup_seo_hooks();
        get_header();
        echo '<div id="primary" class="content-area primary"><main id="main" class="site-main">';
        if ($this->route['type'] === 'commodity') {
            echo $this->render_commodity_html($this->route['detail']);
        } elseif ($this->route['type'] === 'expiry') {
            echo $this->render_expiry_html($this->route['index']);
        }
        echo '</main></div>';
        get_footer();
    }

    public function shortcode_hub(): string
    {
        $idx = $this->get_index();
        if (!$idx) {
            return '<div id="csnap"><h1>NCDEX Agri Commodity Market Snapshot</h1><p class="mut">Official NCDEX bhavcopy data is temporarily unavailable. Please check back shortly.</p></div>';
        }
        return $this->render_hub_html($idx);
    }

    private function render_hub_html(array $idx): string
    {
        $items = $idx['commodities'] ?? [];
        $by_slug = [];
        foreach ($items as $c) {
            $by_slug[$c['slug']] = $c;
        }
        $td = self::fmt_date((string) ($idx['tradeDate'] ?? ''));
        $out = '<div id="csnap">';
        $out .= '<nav class="crumb" aria-label="Breadcrumb"><a href="' . esc_url(home_url('/')) . '">Home</a> › Commodity Market Snapshot</nav>';
        $out .= '<h1>NCDEX Agri Commodity Market Snapshot</h1>';
        $out .= '<p class="mut">Official end-of-day NCDEX bhavcopy prices, spot basis, open interest &amp; expiries · Trade date: <strong>' . esc_html($td) . '</strong> · <a href="' . esc_url(self::hub_url() . 'expiry-calendar/') . '">Expiry Calendar</a></p>';

        // Movers
        $gainers = array_slice($idx['movers']['gainers'] ?? [], 0, 3);
        $losers = array_slice($idx['movers']['losers'] ?? [], 0, 3);
        $active = array_slice($idx['movers']['mostActive'] ?? [], 0, 3);
        if ($gainers || $losers || $active) {
            $out .= '<div class="movers">';
            $out .= $this->mover_box('Top Gainers', $gainers, $by_slug, 'chg');
            $out .= $this->mover_box('Top Decliners', $losers, $by_slug, 'chg');
            $out .= $this->mover_box('Most Active (Turnover)', $active, $by_slug, 'turn');
            $out .= '</div>';
        }

        // Filter bar (progressive enhancement — all cards visible without JS)
        $cats = array_keys($idx['categories'] ?? []);
        $out .= '<div class="toolbar"><input type="search" id="csFilter" placeholder="Search commodity (e.g. Jeera, Haldi, Guar)…" aria-label="Search commodities">';
        $out .= '<div class="pills" role="group" aria-label="Filter by category">';
        $out .= '<button type="button" class="pill on" data-cat="all">All (' . count($items) . ')</button>';
        foreach ($cats as $cat) {
            $cnt = count($idx['categories'][$cat]);
            $out .= '<button type="button" class="pill" data-cat="' . esc_attr($cat) . '">' . esc_html($cat) . ' (' . $cnt . ')</button>';
        }
        $out .= '</div></div>';

        // Category cards (clickable micropage links + SSR SVG sparklines)
        foreach (($idx['categories'] ?? []) as $cat => $slugs) {
            $out .= '<section data-sec="' . esc_attr($cat) . '"><h2>' . esc_html($cat) . '</h2><div class="grid">';
            foreach ($slugs as $slug) {
                if (!isset($by_slug[$slug])) {
                    continue;
                }
                $c = $by_slug[$slug];
                $search_kw = strtolower($c['name'] . ' ' . $c['sym'] . ' ' . implode(' ', $c['aliases'] ?? []) . ' ' . ($c['deliveryCentre'] ?? ''));
                $up = ($c['chgPct'] ?? 0) >= 0;
                $out .= '<a class="c" data-cat="' . esc_attr($cat) . '" data-q="' . esc_attr($search_kw) . '" href="' . esc_url($c['url']) . '">';
                $out .= '<div class="c-top"><div><b>' . esc_html($c['name']) . '</b><span class="mut">' . esc_html($c['sym'] . ' · ' . $c['unit']) . '</span></div>' . self::chg_badge($c['chgPct']) . '</div>';
                $out .= '<div class="p">₹' . esc_html(self::fmt_in($c['price'])) . '</div>';
                $meta_line = $c['spotPrice'] !== null
                    ? 'Spot: ₹' . self::fmt_in($c['spotPrice']) . ' · ' . $c['deliveryCentre']
                    : ($c['deliveryCentre'] ?: 'NCDEX') . ' · Exp ' . self::fmt_date((string) ($c['activeExp'] ?? ''));
                $out .= '<div class="mut">' . esc_html($meta_line) . '</div>';
                $out .= self::svg_sparkline($c['sparkline'] ?? [], $up);
                $out .= '</a>';
            }
            $out .= '</div></section>';
        }

        // Complete comparison table
        $out .= '<h2>All NCDEX Agri Commodities — Summary Table</h2>';
        $out .= '<div class="tw"><table id="csTbl"><thead><tr>';
        $out .= '<th scope="col">Commodity</th><th scope="col">Close</th><th scope="col">1D %</th><th scope="col">Spot</th><th scope="col">Basis %</th><th scope="col">52W Range</th><th scope="col">OI</th><th scope="col">Expiry</th>';
        $out .= '</tr></thead><tbody>';
        foreach ($items as $c) {
            $out .= '<tr>';
            $out .= '<td data-v="' . esc_attr(strtolower($c['name'])) . '"><a href="' . esc_url($c['url']) . '"><strong>' . esc_html($c['name']) . '</strong></a> <span class="mut">' . esc_html($c['unit']) . '</span></td>';
            $out .= '<td data-v="' . esc_attr((string) $c['price']) . '">₹' . esc_html(self::fmt_in($c['price'])) . '</td>';
            $out .= '<td data-v="' . esc_attr((string) ($c['chgPct'] ?? -9999)) . '">' . self::chg_badge($c['chgPct']) . '</td>';
            $out .= '<td data-v="' . esc_attr((string) ($c['spotPrice'] ?? -1)) . '">' . ($c['spotPrice'] !== null ? '₹' . esc_html(self::fmt_in($c['spotPrice'])) : '—') . '</td>';
            $out .= '<td data-v="' . esc_attr((string) ($c['basisPct'] ?? -9999)) . '">' . ($c['basisPct'] !== null ? esc_html(sprintf('%+.2f%%', (float) $c['basisPct'])) : '—') . '</td>';
            $out .= '<td>' . esc_html(self::fmt_in($c['low52w'], 0) . ' – ' . self::fmt_in($c['high52w'], 0)) . '</td>';
            $out .= '<td data-v="' . esc_attr((string) ($c['totalOi'] ?? 0)) . '">' . esc_html(self::fmt_in($c['totalOi'], 0)) . '</td>';
            $out .= '<td data-v="' . esc_attr((string) ($c['activeExp'] ?? '')) . '">' . esc_html(self::fmt_date((string) ($c['activeExp'] ?? ''))) . '</td>';
            $out .= '</tr>';
        }
        $out .= '</tbody></table></div>';

        // Upcoming expiries
        if (!empty($idx['expiries'])) {
            $out .= '<h2>Upcoming Contract Expiries</h2><div class="tw"><table><thead><tr>';
            $out .= '<th scope="col">Commodity</th><th scope="col">Delivery Centre</th><th scope="col">Expiry Date</th><th scope="col">Days Left</th>';
            $out .= '</tr></thead><tbody>';
            foreach (array_slice($idx['expiries'], 0, 12) as $e) {
                $out .= '<tr><td><a href="' . esc_url($e['url']) . '">' . esc_html($e['name']) . '</a></td>';
                $out .= '<td>' . esc_html((string) ($e['deliveryCentre'] ?? '—')) . '</td>';
                $out .= '<td>' . esc_html(self::fmt_date((string) $e['exp'])) . '</td>';
                $out .= '<td>' . esc_html(($e['daysToExp'] ?? '—') . 'd') . '</td></tr>';
            }
            $out .= '</tbody></table></div>';
            $out .= '<p class="mut" style="margin-top:8px"><a href="' . esc_url(self::hub_url() . 'expiry-calendar/') . '">View full NCDEX expiry calendar →</a></p>';
        }

        // Internal cross-links to advisor4u.in hubs
        $out .= '<h2>Explore More Market Tools</h2><div class="pills">';
        $out .= '<a class="pill" href="' . esc_url(home_url('/indices/')) . '">Indian Indices</a>';
        $out .= '<a class="pill" href="' . esc_url(home_url('/global-market/')) . '">Global Markets</a>';
        $out .= '<a class="pill" href="' . esc_url(home_url('/gold/')) . '">World Gold Council Data</a>';
        $out .= '<a class="pill" href="' . esc_url(home_url('/appointment/')) . '">Free Consultation</a>';
        $out .= '</div>';

        $out .= $this->cta_and_disclaimer();
        $out .= $this->hub_script();
        $out .= '</div>';
        return $out;
    }

    private function mover_box(string $title, array $slugs, array $by_slug, string $mode): string
    {
        $h = '<div class="mbox"><div class="sec" style="margin-top:0">' . esc_html($title) . '</div>';
        if (!$slugs) {
            return $h . '<div class="mut">No movers recorded.</div></div>';
        }
        foreach ($slugs as $s) {
            if (!isset($by_slug[$s])) {
                continue;
            }
            $c = $by_slug[$s];
            $right = $mode === 'turn'
                ? esc_html(self::fmt_crore($c['turnoverRs'] ?? null))
                : '₹' . esc_html(self::fmt_in($c['price'])) . ' ' . self::chg_badge($c['chgPct']);
            $h .= '<div class="mrow"><a href="' . esc_url($c['url']) . '">' . esc_html($c['name']) . '</a><span>' . $right . '</span></div>';
        }
        return $h . '</div>';
    }

    private function render_commodity_html(array $d): string
    {
        $td = self::fmt_date((string) ($d['tradeDate'] ?? ''));
        $out = '<div id="csnap">';
        $out .= '<nav class="crumb" aria-label="Breadcrumb"><a href="' . esc_url(home_url('/')) . '">Home</a> › <a href="' . esc_url(self::hub_url()) . '">Commodity Snapshot</a> › ' . esc_html($d['category']) . ' › ' . esc_html($d['name']) . '</nav>';
        $out .= '<h1>' . esc_html($d['name']) . ' Futures Price Today (NCDEX)</h1>';
        $aliases = !empty($d['aliases']) ? 'Also known as: ' . implode(', ', $d['aliases']) . ' · ' : '';
        $out .= '<p class="mut">' . esc_html($aliases . $d['sym'] . ' · Delivery: ' . ($d['deliveryCentre'] ?: 'NCDEX') . ' · ' . $d['unit'] . ' · EOD Bhavcopy: ' . $td) . '</p>';

        $out .= '<div class="kpis">';
        $out .= '<div class="kpi"><span>Close / Settle</span><strong>₹' . esc_html(self::fmt_in($d['price'])) . '</strong>' . self::chg_badge($d['chgPct']) . '</div>';
        if ($d['spotPrice'] !== null) {
            $basis = $d['basisPct'] !== null ? sprintf('Basis %+.2f%%', (float) $d['basisPct']) : '';
            $out .= '<div class="kpi"><span>NCDEX Spot (' . esc_html($d['deliveryCentre']) . ')</span><strong>₹' . esc_html(self::fmt_in($d['spotPrice'])) . '</strong><span class="mut">' . esc_html($basis) . '</span></div>';
        }
        $out .= '<div class="kpi"><span>Day Range (L–H)</span><strong>₹' . esc_html(self::fmt_in($d['low'], 0) . ' – ' . self::fmt_in($d['high'], 0)) . '</strong><span class="mut">Open ₹' . esc_html(self::fmt_in($d['open'])) . '</span></div>';
        $out .= '<div class="kpi"><span>52-Week Range</span><strong>₹' . esc_html(self::fmt_in($d['low52w'], 0) . ' – ' . self::fmt_in($d['high52w'], 0)) . '</strong>' . ($d['pos52wPct'] !== null ? '<div class="rng"><i style="left:' . esc_attr((string) $d['pos52wPct']) . '%"></i></div>' : '') . '</div>';
        $out .= '<div class="kpi"><span>Active Expiry</span><strong>' . esc_html(self::fmt_date((string) $d['activeExp'])) . '</strong><span class="mut">' . esc_html(($d['daysToActiveExp'] ?? '—') . ' days left') . '</span></div>';
        $out .= '<div class="kpi"><span>Total Open Interest</span><strong>' . esc_html(self::fmt_in($d['totalOi'], 0)) . '</strong><span class="mut">' . ($d['oiChgPct'] !== null ? esc_html(sprintf('%+.2f%% d/d', (float) $d['oiChgPct'])) : 'MT') . '</span></div>';
        $out .= '</div>';

        // Returns strip
        $rets = [['1W', $d['ret1w'] ?? null], ['1M', $d['ret1m'] ?? null], ['3M', $d['ret3m'] ?? null], ['YTD', $d['ytdPct'] ?? null], ['1Y', $d['ret1y'] ?? null]];
        $out .= '<div class="kpis">';
        foreach ($rets as [$lbl, $val]) {
            $out .= '<div class="kpi"><span>' . esc_html($lbl) . ' Return</span><strong>' . self::chg_badge($val) . '</strong></div>';
        }
        $out .= '</div>';

        $out .= '<p>' . esc_html((string) $d['about']) . '</p>';

        // SSR SVG Price History Chart (with 1M/3M/6M/1Y progressive range buttons)
        $hist = $d['history'] ?? [];
        if (count($hist) >= 2) {
            $out .= '<div class="chart-box"><div class="c-top"><div class="sec" style="margin:0">Roll-Adjusted Daily Price History</div>';
            $out .= '<div class="pills" style="margin:0"><button type="button" class="pill" data-rng="22">1M</button><button type="button" class="pill" data-rng="66">3M</button><button type="button" class="pill on" data-rng="180">6M</button><button type="button" class="pill" data-rng="365">1Y</button></div></div>';
            $out .= '<div id="csChart">' . self::svg_chart(array_slice($hist, -180)) . '</div></div>';
        }

        // Contract Specifications
        $lot_str = !empty($d['lotQty']) ? rtrim(rtrim(sprintf('%.2f', (float) $d['lotQty']), '0'), '.') . ' ' . ($d['lotUnit'] ?: 'MT') : 'See NCDEX circular';
        $out .= '<h2>Contract Specifications &amp; Session Stats</h2><div class="tw"><table><tbody>';
        $specs = [
            ['Exchange / Symbol', 'NCDEX · ' . $d['sym']],
            ['Category', (string) $d['category']],
            ['Basis Delivery Centre', $d['deliveryCentre'] ?: '—'],
            ['Price Quote Unit', (string) $d['unit']],
            ['Board Lot Size (Bhavcopy)', $lot_str],
            ['Previous Close', $d['prevClose'] !== null ? '₹' . self::fmt_in($d['prevClose']) : '—'],
            ['Settlement Price', '₹' . self::fmt_in($d['settlement'] ?? $d['price'])],
            ['Session Volume', self::fmt_in($d['volume'], 0)],
            ['Session Turnover', self::fmt_crore($d['turnoverRs'] ?? null)],
            ['Number of Trades', $d['trades'] ? self::fmt_in($d['trades'], 0) : '—'],
            ['52W High', '₹' . self::fmt_in($d['high52w']) . ' (' . self::fmt_date((string) ($d['high52wDate'] ?? '')) . ')'],
            ['52W Low', '₹' . self::fmt_in($d['low52w']) . ' (' . self::fmt_date((string) ($d['low52wDate'] ?? '')) . ')'],
        ];
        foreach ($specs as [$k, $v]) {
            $out .= '<tr><th scope="row" style="text-align:left;width:42%">' . esc_html($k) . '</th><td style="text-align:left">' . esc_html($v) . '</td></tr>';
        }
        $out .= '</tbody></table></div>';

        // Active Contracts Chain
        if (!empty($d['contracts'])) {
            $out .= '<h2>Active NCDEX Contract Chain</h2><div class="tw"><table><thead><tr>';
            $out .= '<th scope="col">Expiry</th><th scope="col">Days</th><th scope="col">Open</th><th scope="col">High</th><th scope="col">Low</th><th scope="col">Close</th><th scope="col">OI</th><th scope="col">Volume</th>';
            $out .= '</tr></thead><tbody>';
            foreach ($d['contracts'] as $c) {
                $lbl = self::fmt_date((string) $c['exp']) . (!empty($c['isActive']) ? ' (Active)' : '');
                $out .= '<tr><td><strong>' . esc_html($lbl) . '</strong></td><td>' . esc_html(($c['daysToExp'] ?? '—') . 'd') . '</td>';
                $out .= '<td>' . esc_html(self::fmt_in($c['open'])) . '</td><td>' . esc_html(self::fmt_in($c['high'])) . '</td>';
                $out .= '<td>' . esc_html(self::fmt_in($c['low'])) . '</td><td><strong>' . esc_html(self::fmt_in($c['close'])) . '</strong></td>';
                $out .= '<td>' . esc_html(self::fmt_in($c['oi'], 0)) . '</td><td>' . esc_html(self::fmt_in($c['vol'], 0)) . '</td></tr>';
            }
            $out .= '</tbody></table></div>';
        }

        // Historical Monthly Seasonality (factual average returns)
        if (!empty($d['seasonality'])) {
            $out .= '<h2>Historical Monthly Average Change (%)</h2><div class="season-box">';
            $out .= '<div class="season" role="img" aria-label="Historical average monthly price change bars">';
            foreach ($d['seasonality'] as $m) {
                $avg = $m['avgPct'];
                $h = $avg === null ? 2 : min(56, max(4, (int) round(abs((float) $avg) * 7)));
                $cls = $avg === null ? 'neu' : ($avg >= 0 ? 'u' : 'd');
                $ttl = $avg === null ? $m['label'] . ': n/a' : sprintf('%s: %+.2f%% (%d/%d up yrs)', $m['label'], (float) $avg, (int) $m['upMonths'], (int) $m['years']);
                $out .= '<div title="' . esc_attr($ttl) . '"><i class="' . $cls . '" style="height:' . $h . 'px"></i><span>' . esc_html($m['label']) . '</span><small>' . ($avg === null ? '—' : esc_html(sprintf('%+.1f', (float) $avg))) . '</small></div>';
            }
            $out .= '</div><p class="mut" style="margin:6px 0 0;font-size:12px">Computed from available roll-adjusted NCDEX history. Historical patterns do not predict future prices.</p></div>';
        }

        // FAQs
        if (!empty($d['faqs'])) {
            $out .= '<h2>Frequently Asked Questions</h2><div class="faq">';
            foreach ($d['faqs'] as $fq) {
                $out .= '<details><summary>' . esc_html($fq['q']) . '</summary><p>' . esc_html($fq['a']) . '</p></details>';
            }
            $out .= '</div>';
        }

        // Peers
        if (!empty($d['peers'])) {
            $out .= '<h2>Other NCDEX Agri Commodities</h2><div class="pills">';
            foreach ($d['peers'] as $p) {
                $out .= '<a class="pill" href="' . esc_url($p['url']) . '">' . esc_html($p['name'] . ' · ₹' . self::fmt_in($p['price'])) . '</a>';
            }
            $out .= '<a class="pill" href="' . esc_url(self::hub_url() . 'expiry-calendar/') . '">Expiry Calendar</a>';
            $out .= '<a class="pill" href="' . esc_url(self::hub_url()) . '">← All Commodities</a></div>';
        }

        $out .= $this->cta_and_disclaimer();
        if (count($hist) >= 2) {
            $compact = array_map(static fn ($r) => [$r[0], $r[2], $r[3], $r[4]], array_slice($hist, -365));
            $out .= '<script id="csHist" type="application/json">' . wp_json_encode($compact, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG) . '</script>';
            $out .= $this->detail_script();
        }
        $out .= '</div>';
        return $out;
    }

    private function render_expiry_html(array $idx): string
    {
        $out = '<div id="csnap">';
        $out .= '<nav class="crumb" aria-label="Breadcrumb"><a href="' . esc_url(home_url('/')) . '">Home</a> › <a href="' . esc_url(self::hub_url()) . '">Commodity Snapshot</a> › Expiry Calendar</nav>';
        $out .= '<h1>NCDEX Agri Commodity Expiry Calendar</h1>';
        $out .= '<p class="mut">All unexpired futures contracts from the official NCDEX bhavcopy as of <strong>' . esc_html(self::fmt_date((string) ($idx['tradeDate'] ?? ''))) . '</strong>.</p>';
        $out .= '<div class="tw"><table><thead><tr>';
        $out .= '<th scope="col">Commodity</th><th scope="col">Symbol</th><th scope="col">Delivery Centre</th><th scope="col">Expiry Date</th><th scope="col">Days Left</th><th scope="col">Open Interest</th><th scope="col">Status</th>';
        $out .= '</tr></thead><tbody>';
        foreach (($idx['expiries'] ?? []) as $e) {
            $out .= '<tr><td><a href="' . esc_url($e['url']) . '"><strong>' . esc_html($e['name']) . '</strong></a></td>';
            $out .= '<td>' . esc_html((string) ($e['sym'] ?? '')) . '</td>';
            $out .= '<td>' . esc_html((string) ($e['deliveryCentre'] ?? '—')) . '</td>';
            $out .= '<td>' . esc_html(self::fmt_date((string) $e['exp'])) . '</td>';
            $out .= '<td>' . esc_html(($e['daysToExp'] ?? '—') . 'd') . '</td>';
            $out .= '<td>' . esc_html(self::fmt_in($e['oi'] ?? null, 0)) . '</td>';
            $out .= '<td>' . (!empty($e['isActive']) ? 'Most active' : 'Listed') . '</td></tr>';
        }
        $out .= '</tbody></table></div>';
        $out .= '<p style="margin-top:14px"><a href="' . esc_url(self::hub_url()) . '">← Back to Commodity Market Snapshot</a></p>';
        $out .= $this->cta_and_disclaimer();
        $out .= '</div>';
        return $out;
    }

    private function cta_and_disclaimer(): string
    {
        return '<div class="cta">Want daily market updates? Join our Telegram channel '
            . '<a href="https://t.me/saharewealth" target="_blank" rel="noopener noreferrer">t.me/saharewealth</a> '
            . 'or chat with us on <a href="https://wa.me/917264929001" target="_blank" rel="noopener noreferrer">WhatsApp</a>. '
            . 'For goal-based mutual fund &amp; portfolio guidance, <a href="' . esc_url(home_url('/appointment/')) . '">book a free consultation</a>.</div>'
            . '<p class="disc">Prices are end-of-day settlement data from the official NCDEX bhavcopy and may differ from live quotes. '
            . 'Sahare Wealth is an AMFI-registered Mutual Fund Distributor (ARN-151469). Information only — not investment advice or a recommendation to buy or sell commodity futures.</p>';
    }

    private function hub_script(): string
    {
        return '<script>(function(){'
            . 'if("serviceWorker" in navigator){navigator.serviceWorker.getRegistrations().then(function(rs){rs.forEach(function(r){r.unregister()})}).catch(function(){})}'
            . 'var inp=document.getElementById("csFilter"),btns=document.querySelectorAll("#csnap [data-cat].pill"),cat="all";'
            . 'function apply(){var q=(inp?inp.value:"").trim().toLowerCase();'
            . 'document.querySelectorAll("#csnap a.c").forEach(function(el){'
            . 'var ok=(cat==="all"||el.dataset.cat===cat)&&(!q||(el.dataset.q||"").indexOf(q)>-1);el.style.display=ok?"":"none";});'
            . 'document.querySelectorAll("#csnap section[data-sec]").forEach(function(sec){'
            . 'var vis=[].some.call(sec.querySelectorAll("a.c"),function(a){return a.style.display!=="none";});sec.style.display=vis?"":"none";});}'
            . 'if(inp){inp.addEventListener("input",apply)}'
            . 'btns.forEach(function(b){b.addEventListener("click",function(){cat=b.dataset.cat;btns.forEach(function(x){x.classList.toggle("on",x===b)});apply();});});'
            . 'var tbl=document.getElementById("csTbl");if(tbl){var tb=tbl.querySelector("tbody"),dir={};'
            . 'tbl.querySelectorAll("thead th").forEach(function(th,i){if(i===5)return;th.style.cursor="pointer";th.setAttribute("title","Click to sort");'
            . 'th.addEventListener("click",function(){dir[i]=-(dir[i]||-1);var rows=[].slice.call(tb.rows);'
            . 'rows.sort(function(a,b){var x=a.cells[i].dataset.v||a.cells[i].textContent,y=b.cells[i].dataset.v||b.cells[i].textContent;'
            . 'var nx=parseFloat(x),ny=parseFloat(y);if(!isNaN(nx)&&!isNaN(ny)&&String(x).match(/^-?[\\d.]+$/)&&String(y).match(/^-?[\\d.]+$/))return(nx-ny)*dir[i];'
            . 'return x.localeCompare(y)*dir[i];});rows.forEach(function(r){tb.appendChild(r)});});});}'
            . '})();</script>';
    }

    private function detail_script(): string
    {
        return '<script>(function(){'
            . 'var raw=document.getElementById("csHist"),box=document.getElementById("csChart");if(!raw||!box)return;'
            . 'var all=JSON.parse(raw.textContent||"[]");if(all.length<2)return;'
            . 'function fmtN(v){return Math.round(v).toLocaleString("en-IN")}'
            . 'function fmtD(s){var d=new Date(s+"T00:00:00Z");return d.toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"})}'
            . 'function draw(n){var rows=all.slice(-n);if(rows.length<2)return;'
            . 'var w=760,h=240,pl=62,pr=16,pt=16,pb=28,lo=Infinity,hi=-Infinity;'
            . 'rows.forEach(function(r){if(r[2]<lo)lo=r[2];if(r[1]>hi)hi=r[1]});'
            . 'var pad=(hi-lo)*0.08||1;lo-=pad;hi+=pad;var sp=hi-lo;'
            . 'var px=function(i){return pl+i*(w-pl-pr)/(rows.length-1)},py=function(v){return pt+(hi-v)/sp*(h-pt-pb)};'
            . 'var pts=rows.map(function(r,i){return px(i).toFixed(1)+","+py(r[3]).toFixed(1)});'
            . 'var up=rows[rows.length-1][3]>=rows[0][3],col=up?"#1759c2":"#b84408",fill=up?"rgba(23,89,194,0.10)":"rgba(184,68,8,0.10)";'
            . 'var g="";for(var k=0;k<4;k++){var gv=lo+sp*k/3,gy=py(gv);g+="<line x1=\'"+pl+"\' y1=\'"+gy.toFixed(1)+"\' x2=\'"+(w-pr)+"\' y2=\'"+gy.toFixed(1)+"\' stroke=\'#dce3ec\'/><text x=\'"+(pl-6)+"\' y=\'"+(gy+4).toFixed(1)+"\' text-anchor=\'end\' font-size=\'11\' fill=\'#525f70\'>"+fmtN(gv)+"</text>";}'
            . 'var mid=Math.floor(rows.length/2);'
            . 'var xl="<text x=\'"+pl+"\' y=\'"+(h-6)+"\' font-size=\'11\' fill=\'#525f70\'>"+fmtD(rows[0][0])+"</text><text x=\'"+px(mid).toFixed(1)+"\' y=\'"+(h-6)+"\' text-anchor=\'middle\' font-size=\'11\' fill=\'#525f70\'>"+fmtD(rows[mid][0])+"</text><text x=\'"+(w-pr)+"\' y=\'"+(h-6)+"\' text-anchor=\'end\' font-size=\'11\' fill=\'#525f70\'>"+fmtD(rows[rows.length-1][0])+"</text>";'
            . 'box.innerHTML="<svg viewBox=\'0 0 "+w+" "+h+"\' class=\'chart-svg\' role=\'img\' aria-label=\'Daily closing price chart\'>"+g+"<polygon points=\'"+pl+","+(h-pb)+" "+pts.join(" ")+" "+(w-pr)+","+(h-pb)+"\' fill=\'"+fill+"\'/><polyline fill=\'none\' stroke=\'"+col+"\' stroke-width=\'2\' points=\'"+pts.join(" ")+"\'/>"+xl+"</svg>";}'
            . 'document.querySelectorAll("#csnap [data-rng]").forEach(function(b){b.addEventListener("click",function(){'
            . 'document.querySelectorAll("#csnap [data-rng]").forEach(function(x){x.classList.toggle("on",x===b)});draw(+b.dataset.rng);});});'
            . '})();</script>';
    }

    private static function chg_badge($val): string
    {
        if ($val === null || !is_numeric($val)) {
            return '<span class="mut">—</span>';
        }
        $f = (float) $val;
        $cls = $f >= 0 ? 'up' : 'dn';
        $arrow = $f >= 0 ? '▲ +' : '▼ ';
        return '<span class="' . $cls . '">' . $arrow . number_format($f, 2) . '%</span>';
    }

    private static function svg_sparkline(array $vals, bool $up): string
    {
        $clean = array_values(array_filter($vals, 'is_numeric'));
        if (count($clean) < 2) {
            return '';
        }
        $w = 120;
        $h = 32;
        $p = 3;
        $lo = min($clean);
        $hi = max($clean);
        $span = ($hi - $lo) ?: 1.0;
        $pts = [];
        $n = count($clean) - 1;
        foreach ($clean as $i => $v) {
            $x = $p + $i * ($w - 2 * $p) / $n;
            $y = $h - $p - (((float) $v - $lo) / $span) * ($h - 2 * $p);
            $pts[] = sprintf('%.1f,%.1f', $x, $y);
        }
        $col = $up ? '#1759c2' : '#b84408';
        return '<svg viewBox="0 0 ' . $w . ' ' . $h . '" width="' . $w . '" height="' . $h . '" class="spark" aria-hidden="true" focusable="false"><polyline fill="none" stroke="' . $col . '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="' . implode(' ', $pts) . '"/></svg>';
    }

    private static function svg_chart(array $rows): string
    {
        if (count($rows) < 2) {
            return '';
        }
        $w = 760;
        $h = 240;
        $pl = 62;
        $pr = 16;
        $pt = 16;
        $pb = 28;
        $lo = min(array_column($rows, 3));
        $hi = max(array_column($rows, 2));
        $pad = ($hi - $lo) * 0.08 ?: 1.0;
        $lo -= $pad;
        $hi += $pad;
        $span = $hi - $lo;
        $n = count($rows) - 1;
        $px = static fn (int $i): float => $pl + $i * ($w - $pl - $pr) / $n;
        $py = static fn (float $v): float => $pt + ($hi - $v) / $span * ($h - $pt - $pb);
        $pts = [];
        foreach ($rows as $i => $r) {
            $pts[] = sprintf('%.1f,%.1f', $px($i), $py((float) $r[4]));
        }
        $up = (float) $rows[$n][4] >= (float) $rows[0][4];
        $col = $up ? '#1759c2' : '#b84408';
        $fill = $up ? 'rgba(23,89,194,0.10)' : 'rgba(184,68,8,0.10)';
        $g = '';
        for ($k = 0; $k < 4; $k++) {
            $gv = $lo + $span * $k / 3.0;
            $gy = $py($gv);
            $g .= sprintf('<line x1="%d" y1="%.1f" x2="%d" y2="%.1f" stroke="#dce3ec"/><text x="%d" y="%.1f" text-anchor="end" font-size="11" fill="#525f70">%s</text>', $pl, $gy, $w - $pr, $gy, $pl - 6, $gy + 4, esc_html(self::fmt_in($gv, 0)));
        }
        $mid = (int) floor(count($rows) / 2);
        $xl = sprintf(
            '<text x="%d" y="%d" font-size="11" fill="#525f70">%s</text><text x="%.1f" y="%d" text-anchor="middle" font-size="11" fill="#525f70">%s</text><text x="%d" y="%d" text-anchor="end" font-size="11" fill="#525f70">%s</text>',
            $pl,
            $h - 6,
            esc_html(self::fmt_date((string) $rows[0][0])),
            $px($mid),
            $h - 6,
            esc_html(self::fmt_date((string) $rows[$mid][0])),
            $w - $pr,
            $h - 6,
            esc_html(self::fmt_date((string) $rows[$n][0]))
        );
        return '<svg viewBox="0 0 ' . $w . ' ' . $h . '" class="chart-svg" role="img" aria-label="Roll-adjusted daily closing price chart">'
            . $g
            . '<polygon points="' . $pl . ',' . ($h - $pb) . ' ' . implode(' ', $pts) . ' ' . ($w - $pr) . ',' . ($h - $pb) . '" fill="' . $fill . '"/>'
            . '<polyline fill="none" stroke="' . $col . '" stroke-width="2" points="' . implode(' ', $pts) . '"/>'
            . $xl . '</svg>';
    }

    private static function fmt_in($val, int $decimals = 2): string
    {
        if ($val === null || !is_numeric($val)) {
            return '—';
        }
        $f = (float) $val;
        $neg = $f < 0;
        $parts = explode('.', number_format(abs($f), $decimals, '.', ''));
        $whole = $parts[0];
        if (strlen($whole) > 3) {
            $tail = substr($whole, -3);
            $head = substr($whole, 0, -3);
            $groups = [];
            while (strlen($head) > 2) {
                array_unshift($groups, substr($head, -2));
                $head = substr($head, 0, -2);
            }
            if ($head !== '') {
                array_unshift($groups, $head);
            }
            $whole = implode(',', $groups) . ',' . $tail;
        }
        return ($neg ? '-' : '') . $whole . (isset($parts[1]) ? '.' . $parts[1] : '');
    }

    private static function fmt_crore($val): string
    {
        if ($val === null || !is_numeric($val) || (float) $val <= 0) {
            return '—';
        }
        $f = (float) $val;
        if ($f >= 1e7) {
            return '₹' . self::fmt_in($f / 1e7, 2) . ' Cr';
        }
        return '₹' . self::fmt_in($f / 1e5, 2) . ' L';
    }

    private static function fmt_date(string $iso): string
    {
        if ($iso === '') {
            return '—';
        }
        $dt = \DateTimeImmutable::createFromFormat('Y-m-d', substr($iso, 0, 10));
        return $dt ? $dt->format('d M Y') : $iso;
    }

    private function styles(): string
    {
        return '#csnap{--bg:#ffffff;--card:#f6f8fb;--line:#dce3ec;--text:#14202e;--muted:#525f70;--up:#1759c2;--dn:#b84408;--accent-bg:#eef4ff;--accent-line:#c5dafc;'
            . 'font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:var(--text);max-width:1120px;margin:0 auto;padding:18px 16px 32px}'
            . '#csnap *{box-sizing:border-box}'
            . '#csnap h1{font-size:clamp(22px,3vw,30px);line-height:1.2;margin:4px 0 6px;color:var(--text)}'
            . '#csnap h2{font-size:19px;margin:26px 0 10px;color:var(--text)}'
            . '#csnap .crumb{font-size:13px;color:var(--muted);margin-bottom:8px}#csnap .crumb a{color:var(--muted);text-decoration:none}#csnap .crumb a:hover{color:var(--up);text-decoration:underline}'
            . '#csnap .mut{color:var(--muted);font-size:13px}'
            . '#csnap .sec{margin:18px 0 8px;font-weight:700;font-size:12px;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)}'
            . '#csnap .toolbar{margin:16px 0;display:flex;flex-wrap:wrap;gap:10px;align-items:center}'
            . '#csnap .toolbar input{flex:1;min-width:220px;max-width:340px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;font:inherit;color:var(--text);background:var(--bg)}'
            . '#csnap .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}'
            . '#csnap a.c{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;text-decoration:none;color:inherit;transition:border-color .15s,transform .15s}'
            . '#csnap a.c:hover{border-color:var(--up);transform:translateY(-1px)}'
            . '#csnap .c-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap}'
            . '#csnap .c b{display:block;font-size:15px;color:var(--text)}'
            . '#csnap .p{font-size:22px;font-weight:700;margin:4px 0 2px;font-variant-numeric:tabular-nums}'
            . '#csnap .up{color:var(--up);font-weight:600}#csnap .dn{color:var(--dn);font-weight:600}'
            . '#csnap .spark{display:block;margin-top:6px;width:100%;max-width:120px;height:32px}'
            . '#csnap .movers{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:14px 0}'
            . '#csnap .mbox{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px}'
            . '#csnap .mrow{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px dashed var(--line);font-size:14px}#csnap .mrow:last-child{border-bottom:0}'
            . '#csnap .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin:14px 0}'
            . '#csnap .kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}'
            . '#csnap .kpi span{display:block;font-size:12px;color:var(--muted)}#csnap .kpi strong{display:block;font-size:17px;margin-top:2px;font-variant-numeric:tabular-nums}'
            . '#csnap .rng{position:relative;height:6px;background:var(--line);border-radius:4px;margin-top:8px}#csnap .rng i{position:absolute;top:-3px;width:4px;height:12px;background:var(--up);border-radius:2px;transform:translateX(-50%)}'
            . '#csnap .tw{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--bg)}'
            . '#csnap table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}'
            . '#csnap th,#csnap td{padding:9px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}'
            . '#csnap th:first-child,#csnap td:first-child{text-align:left}'
            . '#csnap th{background:var(--card);color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.35px;font-weight:600}'
            . '#csnap tr:last-child td{border-bottom:0}'
            . '#csnap .chart-box,#csnap .season-box{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:14px 0}'
            . '#csnap .chart-svg{width:100%;height:auto;display:block;margin-top:8px}'
            . '#csnap .season{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:6px;align-items:end;min-height:110px;padding-top:10px}'
            . '#csnap .season div{display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:var(--muted)}'
            . '#csnap .season i{display:block;width:70%;max-width:28px;border-radius:3px}'
            . '#csnap .season i.u{background:var(--up)}#csnap .season i.d{background:var(--dn)}#csnap .season i.neu{background:var(--line)}'
            . '#csnap .season small{font-size:10px;font-variant-numeric:tabular-nums}'
            . '#csnap .pills{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}'
            . '#csnap .pill{display:inline-block;padding:5px 12px;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--text);text-decoration:none;font-size:13px;cursor:pointer;font-family:inherit}'
            . '#csnap .pill:hover,#csnap .pill.on{border-color:var(--up);color:#ffffff;background:var(--up)}'
            . '#csnap .faq details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin-bottom:8px}'
            . '#csnap .faq summary{cursor:pointer;font-weight:600;color:var(--text)}#csnap .faq p{margin:8px 0 0;font-size:14px}'
            . '#csnap .cta{margin-top:22px;padding:14px 16px;border-radius:12px;background:var(--accent-bg);border:1px solid var(--accent-line)}'
            . '#csnap a{color:var(--up)}#csnap .disc{margin-top:14px;font-size:12.5px;color:var(--muted)}'
            . '@media(max-width:640px){#csnap .season{grid-template-columns:repeat(6,minmax(0,1fr));row-gap:14px}}';
    }
}
}

if (!class_exists('SW_Commodity_Sitemap_Provider', false) && class_exists('WP_Sitemaps_Provider')) {
final class SW_Commodity_Sitemap_Provider extends WP_Sitemaps_Provider
{
    private SW_Commodity_Micropages $plugin;

    public function __construct(SW_Commodity_Micropages $plugin)
    {
        $this->name = 'commodities';
        $this->object_type = 'commodity';
        $this->plugin = $plugin;
    }

    public function get_url_list($page_num, $object_subtype = ''): array
    {
        if ($page_num > 1) {
            return [];
        }
        $idx = $this->plugin->get_index();
        if (!$idx || empty($idx['urls'])) {
            return [];
        }
        $list = [];
        foreach ($idx['urls'] as $u) {
            $loc = (string) ($u['loc'] ?? '');
            if ($loc === '') {
                continue;
            }
            $entry = ['loc' => $loc];
            if (!empty($u['lastmod'])) {
                $entry['lastmod'] = (string) $u['lastmod'];
            }
            $list[] = $entry;
        }
        return $list;
    }

    public function get_max_num_pages($object_subtype = ''): int
    {
        return 1;
    }
}
}

if (class_exists('SW_Commodity_Micropages', false)) {
    (new SW_Commodity_Micropages())->register();
}
