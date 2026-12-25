<?php
declare(strict_types=1);

if (!defined('ABSPATH') || !class_exists('WP_Sitemaps_Provider')) {
    exit;
}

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
