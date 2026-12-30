# -*- coding: utf-8 -*-
"""Public NCDEX agri commodity data API + static preview HTML generator.

Strictly public official NCDEX bhavcopy data only — no MCX broker data,
no Yahoo intraday estimates, no BUY/SELL trading signals or recommendations.

Outputs (written under `site_dir`):
  - snapshot.json                 (backwards-compatible + additive fields)
  - public/index.json             (hub manifest, movers, expiries, sitemap URLs)
  - public/commodities/<slug>.json (per-commodity history, contracts, spot, seasonality, FAQs)
  - index.html                    (SSR preview; noindex + canonical -> advisor4u.in)
  - commodities/<slug>/index.html (SSR preview; noindex + canonical -> advisor4u.in)
  - expiry-calendar/index.html    (SSR preview; noindex + canonical -> advisor4u.in)
"""

import csv
import datetime
import html
import json
import os
import re
import statistics
import urllib.request
from collections import defaultdict

PUBLIC_HUB_URL = "https://www.advisor4u.in/commodity-market-snapshot/"
NCDEX_INDICES_URL = "https://www.ncdex.com/index/latest"
MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def _fetch_ncdex_indices():
    """Fetch official NCDEX NDEX / FINNDEX snapshot; fail gracefully to None."""
    try:
        req = urllib.request.Request(
            NCDEX_INDICES_URL,
            headers={"User-Agent": "Mozilla/5.0 (compatible; SahareWealthPublicHub/1.0)", "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = json.loads(resp.read().decode("utf-8", errors="replace"))
        if not isinstance(raw, dict) or not raw.get("success"):
            return None
        out = {}
        for key in ("NDEX", "FINNDEX"):
            blk = raw.get(key)
            if not isinstance(blk, dict):
                continue
            out[key] = {
                "name": key,
                "value": _r2(_fnum(blk.get("value"))),
                "open": _r2(_fnum(blk.get("open"))),
                "high": _r2(_fnum(blk.get("high"))),
                "low": _r2(_fnum(blk.get("low"))),
                "close": _r2(_fnum(blk.get("close"))),
                "chgAbs": _r2(_fnum(blk.get("absolute_change"))),
                "chgPct": _r2(_fnum(blk.get("percentage_change"))),
                "status": str(blk.get("streaming_status") or "").strip(),
                "timestamp": str(blk.get("timestamp") or "").strip(),
            }
        return out or None
    except Exception:
        return None


def _slugify(text):
    s = re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-")
    return s or "commodity"


def _fnum(val, default=None):
    try:
        if val in (None, ""):
            return default
        return float(val)
    except (TypeError, ValueError):
        return default


def _r2(val):
    return None if val is None else round(float(val), 2)


def _fmt_in(val, decimals=2):
    if val is None:
        return "—"
    neg = val < 0
    s = f"{abs(float(val)):.{decimals}f}"
    parts = s.split(".")
    whole = parts[0]
    if len(whole) > 3:
        tail = whole[-3:]
        head = whole[:-3]
        groups = []
        while len(head) > 2:
            groups.append(head[-2:])
            head = head[:-2]
        if head:
            groups.append(head)
        whole = ",".join(reversed(groups)) + "," + tail
    out = whole + ("." + parts[1] if len(parts) > 1 else "")
    return ("-" if neg else "") + out


def _fmt_date(iso_date):
    if not iso_date:
        return "—"
    try:
        d = datetime.date.fromisoformat(iso_date[:10])
        return d.strftime("%d %b %Y")
    except ValueError:
        return iso_date


def _fmt_crore(val):
    if not val or val <= 0:
        return "—"
    cr = val / 1e7
    if cr >= 1:
        return f"₹{_fmt_in(cr, 2)} Cr"
    lakh = val / 1e5
    return f"₹{_fmt_in(lakh, 2)} L"


def _load_meta(hist_dir, cid):
    p = os.path.join(hist_dir, "_ncdex_meta", cid + ".csv")
    if not os.path.exists(p):
        return {}
    out = {}
    with open(p, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            d = (r.get("date") or "").strip()
            e = (r.get("exp") or "").strip()
            if not d or not e:
                continue
            out.setdefault(d, {})[e] = {
                "stl": _fnum(r.get("stl")),
                "prev": _fnum(r.get("prev")),
                "spot": _fnum(r.get("spot")),
                "doi": _fnum(r.get("doi")),
                "val": _fnum(r.get("val")),
                "tx": int(_fnum(r.get("tx"), 0) or 0),
                "lot": _fnum(r.get("lot")),
                "centre": (r.get("centre") or "").strip(),
            }
    return out


def _period_return(adj_rows, days_back):
    if len(adj_rows) < 2:
        return None
    last_d = datetime.date.fromisoformat(adj_rows[-1][0])
    last_c = adj_rows[-1][4]
    target = last_d - datetime.timedelta(days=days_back)
    base = None
    for r in reversed(adj_rows[:-1]):
        rd = datetime.date.fromisoformat(r[0])
        if rd <= target:
            base = r[4]
            break
    if not base:
        return None
    return round((last_c / base - 1.0) * 100.0, 2)


def _ytd_return(adj_rows):
    if len(adj_rows) < 2:
        return None
    yr = adj_rows[-1][0][:4]
    prev_yr = [r for r in adj_rows if r[0][:4] < yr]
    base = prev_yr[-1][4] if prev_yr else adj_rows[0][4]
    if not base:
        return None
    return round((adj_rows[-1][4] / base - 1.0) * 100.0, 2)


def _month_seasonality(adj_rows):
    last_by_ym = {}
    for r in adj_rows:
        ym = (int(r[0][:4]), int(r[0][5:7]))
        last_by_ym[ym] = r[4]
    keys = sorted(last_by_ym)
    rets = defaultdict(list)
    for i in range(1, len(keys)):
        prev_v = last_by_ym[keys[i - 1]]
        cur_v = last_by_ym[keys[i]]
        if prev_v:
            rets[keys[i][1]].append((cur_v / prev_v - 1.0) * 100.0)
    out = []
    for m in range(1, 13):
        vals = rets[m]
        out.append({
            "month": m,
            "label": MONTH_NAMES[m - 1],
            "avgPct": round(statistics.mean(vals), 2) if vals else None,
            "upMonths": sum(1 for v in vals if v > 0),
            "years": len(vals),
        })
    return out


def _range_52w(adj_rows):
    if not adj_rows:
        return None, None, None, None, None
    last_d = datetime.date.fromisoformat(adj_rows[-1][0])
    cutoff = (last_d - datetime.timedelta(days=365)).isoformat()
    win = [r for r in adj_rows if r[0] >= cutoff] or adj_rows
    hi_row = max(win, key=lambda r: r[2])
    lo_row = min(win, key=lambda r: r[3])
    hi, lo = round(hi_row[2], 2), round(lo_row[3], 2)
    cur = adj_rows[-1][4]
    pos = None
    if hi > lo:
        pos = round(max(0.0, min(100.0, (cur - lo) / (hi - lo) * 100.0)), 1)
    return hi, lo, hi_row[0], lo_row[0], pos


def _oi_change(raw_rows):
    if len(raw_rows) < 2:
        return None, None
    prev_oi, cur_oi = raw_rows[-2][5], raw_rows[-1][5]
    if not prev_oi or prev_oi <= 0:
        return None, None
    diff = round(cur_oi - prev_oi, 2)
    pct = round(diff / prev_oi * 100.0, 2)
    return diff, pct


def _build_faqs(item):
    name = item["name"]
    sym = item["sym"]
    unit = item["unit"]
    price_s = _fmt_in(item["price"])
    td_s = _fmt_date(item["tradeDate"])
    centre = item["deliveryCentre"] or "NCDEX designated centre"
    faqs = [
        {
            "q": f"What is the latest {name} NCDEX futures price?",
            "a": (
                f"As of the NCDEX end-of-day bhavcopy for {td_s}, the active {name} ({sym}) "
                f"futures contract ({_fmt_date(item['activeExp'])}) settled at {price_s} {unit}"
                + (f", {'up' if item['chgPct'] >= 0 else 'down'} {abs(item['chgPct']):.2f}% from the previous session." if item["chgPct"] is not None else ".")
            ),
        },
        {
            "q": f"What is the basis delivery centre for {name} on NCDEX?",
            "a": f"The basis delivery centre listed in the NCDEX bhavcopy for {name} ({sym}) is {centre}. Futures prices are quoted in {unit}.",
        },
    ]
    if item["spotPrice"] is not None:
        diff_dir = "premium" if (item["basisPct"] or 0) >= 0 else "discount"
        faqs.append({
            "q": f"How does {name} futures compare to the NCDEX spot price?",
            "a": (
                f"The underlying spot price reported in the {td_s} NCDEX bhavcopy is "
                f"{_fmt_in(item['spotPrice'])} {unit}, placing the active futures contract at a "
                f"{abs(item['basisPct'] or 0):.2f}% {diff_dir} to spot."
            ),
        })
    if item["high52w"] is not None and item["low52w"] is not None:
        faqs.append({
            "q": f"What is the 52-week high and low for {name} futures?",
            "a": (
                f"On a roll-adjusted basis, {name} futures traded between "
                f"{_fmt_in(item['low52w'])} {unit} (on {_fmt_date(item['low52wDate'])}) and "
                f"{_fmt_in(item['high52w'])} {unit} (on {_fmt_date(item['high52wDate'])})."
            ),
        })
    lot_txt = f"{item['lotQty']:g} {item['lotUnit']}" if item.get("lotQty") else "the exchange-specified board lot"
    faqs.append({
        "q": f"When does the active {name} futures contract expire and what is the lot size?",
        "a": (
            f"The most active {name} contract by open interest expires on {_fmt_date(item['activeExp'])} "
            f"(nearest unexpired contract: {_fmt_date(item['nextExp'])}). "
            f"The official board lot reported in the latest NCDEX file is {lot_txt}."
        ),
    })
    return faqs


def _svg_sparkline(closes, up=True):
    vals = [float(v) for v in closes if v is not None]
    if len(vals) < 2:
        return ""
    w, h, p = 120, 32, 3
    lo, hi = min(vals), max(vals)
    span = (hi - lo) or 1.0
    pts = []
    for i, v in enumerate(vals):
        x = p + i * (w - 2 * p) / (len(vals) - 1)
        y = h - p - (v - lo) / span * (h - 2 * p)
        pts.append(f"{x:.1f},{y:.1f}")
    col = "#1759c2" if up else "#b84408"
    return (
        f'<svg viewBox="0 0 {w} {h}" width="{w}" height="{h}" class="spark" '
        f'aria-hidden="true" focusable="false">'
        f'<polyline fill="none" stroke="{col}" stroke-width="1.8" '
        f'stroke-linecap="round" stroke-linejoin="round" points="{" ".join(pts)}"/></svg>'
    )


def _svg_chart(history):
    if len(history) < 2:
        return ""
    rows = history[-180:]
    w, h = 760, 240
    pl, pr, pt, pb = 62, 16, 16, 28
    vals = [r[4] for r in rows]
    lo, hi = min(r[3] for r in rows), max(r[2] for r in rows)
    if hi <= lo:
        lo, hi = min(vals), max(vals)
    pad = (hi - lo) * 0.08 or 1.0
    lo -= pad
    hi += pad
    span = hi - lo

    def px(i):
        return pl + i * (w - pl - pr) / (len(rows) - 1)

    def py(v):
        return pt + (hi - v) / span * (h - pt - pb)

    pts = [f"{px(i):.1f},{py(r[4]):.1f}" for i, r in enumerate(rows)]
    area = f"{pl:.1f},{h - pb:.1f} " + " ".join(pts) + f" {w - pr:.1f},{h - pb:.1f}"
    up = rows[-1][4] >= rows[0][4]
    col = "#1759c2" if up else "#b84408"
    fill = "rgba(23,89,194,0.10)" if up else "rgba(184,68,8,0.10)"
    grid = []
    for k in range(4):
        gv = lo + span * k / 3.0
        gy = py(gv)
        grid.append(
            f'<line x1="{pl}" y1="{gy:.1f}" x2="{w - pr}" y2="{gy:.1f}" stroke="#e3e8ef" stroke-width="1"/>'
            f'<text x="{pl - 6}" y="{gy + 4:.1f}" text-anchor="end" font-size="11" fill="#525f70">{_fmt_in(gv, 0)}</text>'
        )
    mid = len(rows) // 2
    xlabels = [
        (pl, rows[0][0], "start"),
        (px(mid), rows[mid][0], "middle"),
        (w - pr, rows[-1][0], "end"),
    ]
    xl = "".join(
        f'<text x="{x:.1f}" y="{h - 6}" text-anchor="{anch}" font-size="11" fill="#525f70">{_fmt_date(dt)}</text>'
        for x, dt, anch in xlabels
    )
    return (
        f'<svg viewBox="0 0 {w} {h}" class="chart-svg" role="img" '
        f'aria-label="Roll-adjusted daily closing price chart from {_fmt_date(rows[0][0])} to {_fmt_date(rows[-1][0])}">'
        + "".join(grid)
        + f'<polygon points="{area}" fill="{fill}"/>'
        + f'<polyline fill="none" stroke="{col}" stroke-width="2" points="{" ".join(pts)}"/>'
        + xl
        + "</svg>"
    )


_CSS = """
#csnap{--bg:#ffffff;--card:#f6f8fb;--line:#dce3ec;--text:#14202e;--muted:#525f70;--up:#1759c2;--dn:#b84408;--accent-bg:#eef4ff;--accent-line:#c5dafc;
  font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:var(--text);max-width:1120px;margin:0 auto;padding:16px}
#csnap *{box-sizing:border-box}
#csnap h1{font-size:clamp(22px,3vw,30px);line-height:1.2;margin:4px 0 6px;color:var(--text)}
#csnap h2{font-size:19px;margin:26px 0 10px;color:var(--text)}
#csnap .mut{color:var(--muted);font-size:13px}
#csnap .crumb{font-size:13px;color:var(--muted);margin-bottom:8px}
#csnap .crumb a{color:var(--muted);text-decoration:none}
#csnap .crumb a:hover{text-decoration:underline;color:var(--up)}
#csnap .sec{margin:20px 0 8px;font-weight:700;font-size:12px;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)}
#csnap .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}
#csnap a.c{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;text-decoration:none;color:inherit;transition:border-color .15s,transform .15s}
#csnap a.c:hover{border-color:var(--up);transform:translateY(-1px)}
#csnap .c-top{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}
#csnap .c b{display:block;font-size:15px;color:var(--text)}
#csnap .p{font-size:22px;font-weight:700;margin:4px 0 2px;font-variant-numeric:tabular-nums}
#csnap .up{color:var(--up);font-weight:600}
#csnap .dn{color:var(--dn);font-weight:600}
#csnap .spark{display:block;margin-top:6px;width:100%;max-width:120px;height:32px}
#csnap .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin:14px 0}
#csnap .kpi{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
#csnap .kpi span{display:block;font-size:12px;color:var(--muted)}
#csnap .kpi strong{display:block;font-size:17px;margin-top:2px;font-variant-numeric:tabular-nums}
#csnap .tw{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
#csnap table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
#csnap th,#csnap td{padding:9px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
#csnap th:first-child,#csnap td:first-child{text-align:left}
#csnap th{background:var(--card);color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.35px;font-weight:600}
#csnap tr:last-child td{border-bottom:0}
#csnap .chart-box{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px;margin:14px 0}
#csnap .chart-svg{width:100%;height:auto;display:block}
#csnap .movers{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:12px 0}
#csnap .mbox{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px}
#csnap .mrow{display:flex;justify-content:space-between;align-items:center;padding:5px 0;border-bottom:1px dashed var(--line);font-size:14px}
#csnap .mrow:last-child{border-bottom:0}
#csnap .cta{margin-top:22px;padding:14px 16px;border-radius:12px;background:var(--accent-bg);border:1px solid var(--accent-line)}
#csnap a{color:var(--up)}
#csnap .faq details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin-bottom:8px}
#csnap .faq summary{cursor:pointer;font-weight:600;color:var(--text)}
#csnap .faq p{margin:8px 0 0;color:var(--text);font-size:14px}
#csnap .pills{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}
#csnap .pill{display:inline-block;padding:5px 11px;border-radius:999px;background:var(--card);border:1px solid var(--line);text-decoration:none;color:var(--text);font-size:13px}
#csnap .pill:hover{border-color:var(--up);color:var(--up)}
#csnap .disc{margin-top:16px;font-size:12.5px;color:var(--muted)}
"""

_SW_CLEANUP = (
    '<script>if("serviceWorker" in navigator){'
    'navigator.serviceWorker.getRegistrations().then(function(rs){'
    'rs.forEach(function(r){r.unregister()})}).catch(function(){})}</script>'
)


def _page_shell(title, desc, canonical, body_html, updated_iso):
    esc = html.escape
    return (
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n"
        "<meta charset=\"UTF-8\">\n"
        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n"
        f"<title>{esc(title)}</title>\n"
        f"<meta name=\"description\" content=\"{esc(desc)}\">\n"
        "<meta name=\"robots\" content=\"noindex,follow\">\n"
        f"<link rel=\"canonical\" href=\"{esc(canonical)}\">\n"
        "<link rel=\"icon\" href=\"/commodity-signals/icon.svg\" type=\"image/svg+xml\">\n"
        f"<meta property=\"og:title\" content=\"{esc(title)}\">\n"
        f"<meta property=\"og:description\" content=\"{esc(desc)}\">\n"
        f"<meta property=\"og:url\" content=\"{esc(canonical)}\">\n"
        "<meta property=\"og:type\" content=\"website\">\n"
        f"<style>{_CSS}</style>\n</head>\n<body>\n"
        f"<main id=\"csnap\" data-updated=\"{esc(updated_iso)}\">{body_html}</main>\n"
        f"{_SW_CLEANUP}\n</body>\n</html>\n"
    )


def _chg_html(val):
    if val is None:
        return '<span class="mut">—</span>'
    cls = "up" if val >= 0 else "dn"
    arrow = "▲ +" if val >= 0 else "▼ "
    return f'<span class="{cls}">{arrow}{val:.2f}%</span>'


def _cta_and_disc():
    return (
        '<div class="cta">Want daily agri market updates? Join our Telegram channel '
        '<a href="https://t.me/saharewealth" target="_blank" rel="noopener">t.me/saharewealth</a> '
        'or message us on <a href="https://wa.me/917264929001" target="_blank" rel="noopener">WhatsApp</a>.</div>'
        '<p class="disc">Prices are end-of-day settlement data from the official NCDEX bhavcopy and may differ from live quotes. '
        'For educational and informational purposes only — not investment advice or a recommendation to buy or sell.</p>'
    )


def _render_hub_html(index_data):
    esc = html.escape
    td_s = _fmt_date(index_data["tradeDate"])
    items = index_data["commodities"]
    by_slug = {c["slug"]: c for c in items}
    parts = [
        f"<h1>NCDEX Agri Commodity Market Snapshot</h1>",
        f'<p class="mut">Official end-of-day bhavcopy data · Trade date: {esc(td_s)} · '
        f'<a href="expiry-calendar/">Expiry Calendar</a> · '
        f'<a href="{esc(PUBLIC_HUB_URL)}">Live version on Advisor4u.in</a></p>',
    ]
    gainers = [by_slug[s] for s in index_data["movers"]["gainers"][:3] if s in by_slug]
    losers = [by_slug[s] for s in index_data["movers"]["losers"][:3] if s in by_slug]
    if gainers or losers:
        parts.append('<div class="movers">')
        parts.append('<div class="mbox"><div class="sec" style="margin-top:0">Top Gainers</div>')
        for g in gainers:
            parts.append(
                f'<div class="mrow"><a href="commodities/{esc(g["slug"])}/">{esc(g["name"])}</a>'
                f'<span>{_fmt_in(g["price"])} {_chg_html(g["chgPct"])}</span></div>'
            )
        parts.append("</div>")
        parts.append('<div class="mbox"><div class="sec" style="margin-top:0">Top Decliners</div>')
        for lo in losers:
            parts.append(
                f'<div class="mrow"><a href="commodities/{esc(lo["slug"])}/">{esc(lo["name"])}</a>'
                f'<span>{_fmt_in(lo["price"])} {_chg_html(lo["chgPct"])}</span></div>'
            )
        parts.append("</div></div>")

    for cat, slugs in index_data["categories"].items():
        parts.append(f'<h2>{esc(cat)}</h2><div class="grid">')
        for s in slugs:
            c = by_slug[s]
            up = (c["chgPct"] or 0) >= 0
            parts.append(
                f'<a class="c" href="commodities/{esc(c["slug"])}/">'
                f'<div class="c-top"><div><b>{esc(c["name"])}</b>'
                f'<span class="mut">{esc(c["sym"])} · {esc(c["unit"])}</span></div>'
                f'{_chg_html(c["chgPct"])}</div>'
                f'<div class="p">{_fmt_in(c["price"])}</div>'
                + (f'<div class="mut">Spot: {_fmt_in(c["spotPrice"])} · {esc(c["deliveryCentre"])}</div>' if c["spotPrice"] else f'<div class="mut">{esc(c["deliveryCentre"])} · Exp {_fmt_date(c["activeExp"])}</div>')
                + _svg_sparkline(c["sparkline"], up=up)
                + "</a>"
            )
        parts.append("</div>")

    if index_data["expiries"]:
        parts.append('<h2>Upcoming Contract Expiries</h2><div class="tw"><table><thead><tr>'
                     '<th>Commodity</th><th>Exchange</th><th>Contract Expiry</th><th>Days Left</th></tr></thead><tbody>')
        for e in index_data["expiries"][:12]:
            parts.append(
                f'<tr><td><a href="commodities/{esc(e["slug"])}/">{esc(e["name"])}</a></td>'
                f'<td>{esc(e["exch"])}</td><td>{_fmt_date(e["exp"])}</td><td>{e["daysToExp"]}d</td></tr>'
            )
        parts.append("</tbody></table></div>")

    parts.append(_cta_and_disc())
    return "".join(parts)


def _render_detail_html(d):
    esc = html.escape
    td_s = _fmt_date(d["tradeDate"])
    parts = [
        f'<nav class="crumb" aria-label="Breadcrumb"><a href="../../">Commodity Snapshot</a> › '
        f'{esc(d["category"])} › {esc(d["name"])}</nav>',
        f'<h1>{esc(d["name"])} Futures Price Today (NCDEX)</h1>',
        f'<p class="mut">{esc(d["sym"])} · {esc(d["deliveryCentre"])} · {esc(d["unit"])} · '
        f'NCDEX EOD bhavcopy ({esc(td_s)})</p>',
        '<div class="kpis">',
        f'<div class="kpi"><span>Close / Settle</span><strong>{_fmt_in(d["price"])}</strong>{_chg_html(d["chgPct"])}</div>',
    ]
    if d["spotPrice"] is not None:
        parts.append(f'<div class="kpi"><span>NCDEX Spot ({esc(d["deliveryCentre"])})</span><strong>{_fmt_in(d["spotPrice"])}</strong>'
                     f'<span class="mut">Basis {d["basisPct"]:+.2f}%</span></div>')
    parts.extend([
        f'<div class="kpi"><span>Day Range (L–H)</span><strong>{_fmt_in(d["low"])} – {_fmt_in(d["high"])}</strong></div>',
        f'<div class="kpi"><span>52W Range</span><strong>{_fmt_in(d["low52w"], 0)} – {_fmt_in(d["high52w"], 0)}</strong></div>',
        f'<div class="kpi"><span>Active Expiry</span><strong>{_fmt_date(d["activeExp"])}</strong>'
        f'<span class="mut">{d["daysToActiveExp"]} days left</span></div>',
        f'<div class="kpi"><span>Total Open Interest</span><strong>{_fmt_in(d["totalOi"], 0)}</strong>'
        + (f'<span class="mut">{d["oiChgPct"]:+.2f}% d/d</span>' if d["oiChgPct"] is not None else "") + '</div>',
        "</div>",
        f'<p>{esc(d["about"])}</p>',
    ])
    chart = _svg_chart(d["history"])
    if chart:
        parts.append(f'<div class="chart-box"><div class="sec" style="margin-top:0">Roll-Adjusted Daily Price Trend</div>{chart}</div>')

    if d["contracts"]:
        parts.append('<h2>Active Contract Chain</h2><div class="tw"><table><thead><tr>'
                     '<th>Expiry</th><th>Days</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>OI</th><th>Volume</th></tr></thead><tbody>')
        for c in d["contracts"]:
            parts.append(
                f'<tr><td>{_fmt_date(c["exp"])}{" (Active)" if c["isActive"] else ""}</td>'
                f'<td>{c["daysToExp"]}d</td><td>{_fmt_in(c["open"])}</td><td>{_fmt_in(c["high"])}</td>'
                f'<td>{_fmt_in(c["low"])}</td><td><strong>{_fmt_in(c["close"])}</strong></td>'
                f'<td>{_fmt_in(c["oi"], 0)}</td><td>{_fmt_in(c["vol"], 0)}</td></tr>'
            )
        parts.append("</tbody></table></div>")

    if d["faqs"]:
        parts.append('<h2 class="faq">Frequently Asked Questions</h2><div class="faq">')
        for fq in d["faqs"]:
            parts.append(f'<details><summary>{esc(fq["q"])}</summary><p>{esc(fq["a"])}</p></details>')
        parts.append("</div>")

    if d["peers"]:
        parts.append('<h2>Related Commodities</h2><div class="pills">')
        for p in d["peers"]:
            parts.append(f'<a class="pill" href="../{esc(p["slug"])}/">{esc(p["name"])} · {_fmt_in(p["price"])}</a>')
        parts.append('<a class="pill" href="../../expiry-calendar/">NCDEX Expiry Calendar</a></div>')

    parts.append(_cta_and_disc())
    return "".join(parts)


def _render_expiry_html(index_data):
    esc = html.escape
    parts = [
        '<nav class="crumb" aria-label="Breadcrumb"><a href="../">Commodity Snapshot</a> › Expiry Calendar</nav>',
        '<h1>NCDEX Agri Commodity Expiry Calendar</h1>',
        f'<p class="mut">Upcoming futures contract expiries from NCDEX bhavcopy ({_fmt_date(index_data["tradeDate"])}).</p>',
        '<div class="tw"><table><thead><tr><th>Commodity</th><th>Symbol</th><th>Delivery Centre</th><th>Expiry Date</th><th>Days Left</th><th>Type</th></tr></thead><tbody>',
    ]
    for e in index_data["expiries"]:
        parts.append(
            f'<tr><td><a href="../commodities/{esc(e["slug"])}/">{esc(e["name"])}</a></td>'
            f'<td>{esc(e.get("sym", ""))}</td><td>{esc(e.get("deliveryCentre", ""))}</td>'
            f'<td>{_fmt_date(e["exp"])}</td><td>{e["daysToExp"]}d</td>'
            f'<td>{"Most active" if e.get("isActive") else "Near month"}</td></tr>'
        )
    parts.append("</tbody></table></div>")
    parts.append(_cta_and_disc())
    return "".join(parts)


def _write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def _write_text(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def build_public(cfg, hist_dir, site_dir, now, usdinr, load_hist_fn, day_ts_fn):
    """Build enriched public NCDEX JSON API + static SEO-safe fallback pages."""
    today = now.date()
    ncdex_cfgs = [c for c in cfg["commodities"] if c.get("exch") == "NCDEX"]
    summaries = []
    details_by_slug = {}
    expiries = []

    for c in ncdex_cfgs:
        cid = c["id"]
        slug = c.get("slug") or _slugify(c["name"])
        h = load_hist_fn(cid)
        if not h or not h["rows"]:
            continue
        adj = h["rows"]
        raw = h["raw"]
        last = raw[-1]
        trade_date = last[0]
        active_exp = last[7]
        meta_all = _load_meta(hist_dir, cid)
        last_meta_map = meta_all.get(trade_date, {})
        active_meta = last_meta_map.get(active_exp, {})

        # Previous close: prefer official UDiFF PrvsClsgPric, else same-contract prior row
        prev_close = active_meta.get("prev") if (active_meta.get("prev") or 0) > 0 else None
        if prev_close is None and len(raw) >= 2:
            if raw[-2][7] == active_exp and raw[-2][4] > 0:
                prev_close = raw[-2][4]
            elif len(adj) >= 2 and adj[-2][4] > 0:
                prev_close = round(adj[-2][4], 2)

        price = round(last[4], 2)
        chg_abs = round(price - prev_close, 2) if prev_close else None
        chg_pct = round((price / prev_close - 1.0) * 100.0, 2) if prev_close else None
        spot = active_meta.get("spot") if (active_meta.get("spot") or 0) > 0 else None
        basis_abs = round(price - spot, 2) if spot else None
        basis_pct = round((price / spot - 1.0) * 100.0, 2) if spot else None
        centre = active_meta.get("centre") or c.get("deliveryCentre") or ""
        lot_qty = active_meta.get("lot") if (active_meta.get("lot") or 0) > 0 else None
        lot_unit = "MT" if lot_qty else ""

        oi_diff, oi_pct = _oi_change(raw)
        hi52, lo52, hi52_d, lo52_d, pos52 = _range_52w(adj)
        live_cons = [x for x in h["contracts"] if x[0] >= today.isoformat()]
        next_exp = min(x[0] for x in live_cons) if live_cons else active_exp

        def _days_left(iso):
            try:
                return (datetime.date.fromisoformat(iso) - today).days
            except ValueError:
                return None

        contracts_out = []
        for x in live_cons:
            exp_d = x[0]
            cm = last_meta_map.get(exp_d, {})
            contracts_out.append({
                "exp": exp_d,
                "daysToExp": _days_left(exp_d),
                "open": _r2(x[1]),
                "high": _r2(x[2]),
                "low": _r2(x[3]),
                "close": _r2(x[4]),
                "oi": _r2(x[5]),
                "vol": _r2(x[6]),
                "stl": _r2(cm.get("stl")),
                "spot": _r2(cm.get("spot")),
                "doi": _r2(cm.get("doi")),
                "val": _r2(cm.get("val")),
                "tx": cm.get("tx") or None,
                "lot": cm.get("lot"),
                "isActive": exp_d == active_exp,
            })
            expiries.append({
                "id": cid,
                "slug": slug,
                "name": c["name"],
                "sym": c["sym"],
                "exch": "NCDEX",
                "deliveryCentre": centre,
                "exp": exp_d,
                "daysToExp": _days_left(exp_d),
                "oi": _r2(x[5]),
                "isActive": exp_d == active_exp,
                "url": f"{PUBLIC_HUB_URL}{slug}/",
            })

        total_oi = round(last[5], 2)
        total_vol = round(sum(x[6] for x in h["contracts"]), 2)
        active_oi = round(next((x[5] for x in h["contracts"] if x[0] == active_exp), last[5]), 2)
        turnover_rs = round(sum((m.get("val") or 0) for m in last_meta_map.values()), 2) or None
        trades_cnt = sum((m.get("tx") or 0) for m in last_meta_map.values()) or None

        item = {
            "id": cid,
            "slug": slug,
            "name": c["name"],
            "category": c.get("category") or "Agri (NCDEX)",
            "sector": c["sector"],
            "exch": "NCDEX",
            "sym": c["sym"],
            "unit": c["unit"],
            "aliases": c.get("aliases") or [],
            "deliveryCentre": centre,
            "seoTitle": c.get("seoTitle") or f"{c['name']} Price Today (NCDEX) — Futures & Expiry",
            "about": c.get("about") or f"{c['name']} ({c['sym']}) futures contract traded on NCDEX.",
            "tradeDate": trade_date,
            "fresh": {"type": "EOD", "ts": day_ts_fn(trade_date) + 17 * 3600},
            "activeExp": active_exp,
            "nextExp": next_exp,
            "daysToActiveExp": _days_left(active_exp),
            "daysToNextExp": _days_left(next_exp),
            "open": _r2(last[1]),
            "high": _r2(last[2]),
            "low": _r2(last[3]),
            "price": price,
            "settlement": _r2(active_meta.get("stl")) or price,
            "prevClose": _r2(prev_close),
            "chgAbs": chg_abs,
            "chgPct": chg_pct,
            "spotPrice": _r2(spot),
            "basisAbs": basis_abs,
            "basisPct": basis_pct,
            "totalOi": total_oi,
            "activeOi": active_oi,
            "oiChg": oi_diff,
            "oiChgPct": oi_pct,
            "volume": total_vol,
            "turnoverRs": turnover_rs,
            "trades": trades_cnt,
            "lotQty": lot_qty,
            "lotUnit": lot_unit,
            "contractsCount": len(contracts_out),
            "high52w": hi52,
            "low52w": lo52,
            "high52wDate": hi52_d,
            "low52wDate": lo52_d,
            "pos52wPct": pos52,
            "ret1w": _period_return(adj, 7),
            "ret1m": _period_return(adj, 30),
            "ret3m": _period_return(adj, 90),
            "ret1y": _period_return(adj, 365),
            "ytdPct": _ytd_return(adj),
            "sparkline": [round(r[4], 2) for r in adj[-30:]],
            "url": f"{PUBLIC_HUB_URL}{slug}/",
        }
        summaries.append(item)

        # Spot vs futures history (from _ncdex_meta)
        spot_hist = []
        for r in raw[-90:]:
            rd, rexp = r[0], r[7]
            m = (meta_all.get(rd) or {}).get(rexp) or {}
            sp = m.get("spot")
            if sp and sp > 0:
                spot_hist.append([rd, round(r[4], 2), round(sp, 2)])

        history_out = [
            [r[0], round(r[1], 2), round(r[2], 2), round(r[3], 2), round(r[4], 2), round(r[5], 2), round(r[6], 2), r[7]]
            for r in adj[-365:]
        ]
        detail = dict(
            item,
            contracts=contracts_out,
            history=history_out,
            spotHistory=spot_hist,
            seasonality=_month_seasonality(adj),
            faqs=_build_faqs(item),
            peers=[],
        )
        details_by_slug[slug] = detail

    # Wire peer links (same category first, then remaining commodities)
    for slug, d in details_by_slug.items():
        same_cat = [s for s in summaries if s["slug"] != slug and s["category"] == d["category"]]
        others = [s for s in summaries if s["slug"] != slug and s["category"] != d["category"]]
        d["peers"] = [
            {"slug": s["slug"], "name": s["name"], "category": s["category"], "price": s["price"],
             "unit": s["unit"], "chgPct": s["chgPct"], "url": s["url"]}
            for s in (same_cat + others[:4])
        ]

    # Category map (preserve config order)
    categories = {}
    for s in summaries:
        categories.setdefault(s["category"], []).append(s["slug"])

    # Movers (factual sorting only)
    with_chg = [s for s in summaries if s["chgPct"] is not None]
    gainers = [s["slug"] for s in sorted(with_chg, key=lambda x: -x["chgPct"]) if s["chgPct"] > 0][:4]
    losers = [s["slug"] for s in sorted(with_chg, key=lambda x: x["chgPct"]) if s["chgPct"] < 0][:4]
    most_active = [s["slug"] for s in sorted(summaries, key=lambda x: -(x["turnoverRs"] or x["volume"] or 0))][:4]

    # Expiries: deduplicate near-month per commodity for snapshot.json compat, full list for expiry page
    expiries_sorted = sorted(expiries, key=lambda x: (x["exp"], x["name"]))
    near_expiries = []
    seen_ids = set()
    for e in expiries_sorted:
        if e["id"] not in seen_ids:
            seen_ids.add(e["id"])
            near_expiries.append({
                "id": e["id"], "slug": e["slug"], "name": e["name"], "exch": e["exch"],
                "exp": e["exp"], "daysToExp": e["daysToExp"], "url": e["url"],
            })

    latest_trade_date = max((s["tradeDate"] for s in summaries), default=today.isoformat())
    urls = [
        {"loc": PUBLIC_HUB_URL, "lastmod": latest_trade_date, "changefreq": "daily", "priority": "0.9"},
        {"loc": f"{PUBLIC_HUB_URL}expiry-calendar/", "lastmod": latest_trade_date, "changefreq": "daily", "priority": "0.7"},
    ]
    for s in summaries:
        urls.append({"loc": s["url"], "lastmod": s["tradeDate"], "changefreq": "daily", "priority": "0.8"})

    index_data = {
        "schemaVersion": 2,
        "updatedAt": now.isoformat(),
        "tradeDate": latest_trade_date,
        "usdinr": usdinr,
        "exchange": "NCDEX",
        "source": "Official NCDEX end-of-day bhavcopy",
        "hubUrl": PUBLIC_HUB_URL,
        "categories": categories,
        "movers": {"gainers": gainers, "losers": losers, "mostActive": most_active},
        "commodities": summaries,
        "expiries": expiries_sorted,
        "urls": urls,
    }

    # Backwards-compatible snapshot.json with additive fields
    snap_rows = []
    for s in summaries:
        snap_rows.append({
            "id": s["id"],
            "slug": s["slug"],
            "name": s["name"],
            "category": s["category"],
            "sector": s["sector"],
            "exch": s["exch"],
            "unit": s["unit"],
            "price": s["price"],
            "chgPct": s["chgPct"],
            "chgAbs": s["chgAbs"],
            "open": s["open"],
            "high": s["high"],
            "low": s["low"],
            "prevClose": s["prevClose"],
            "spotPrice": s["spotPrice"],
            "basisPct": s["basisPct"],
            "totalOi": s["totalOi"],
            "volume": s["volume"],
            "lotQty": s["lotQty"],
            "deliveryCentre": s["deliveryCentre"],
            "activeExp": s["activeExp"],
            "high52w": s["high52w"],
            "low52w": s["low52w"],
            "sparkline": s["sparkline"],
            "tradeDate": s["tradeDate"],
            "fresh": s["fresh"],
            "url": s["url"],
        })

    _write_json(os.path.join(site_dir, "snapshot.json"), {
        "updatedAt": now.isoformat(),
        "tradeDate": latest_trade_date,
        "usdinr": usdinr,
        "rows": snap_rows,
        "expiries": near_expiries,
    })
    ncdex_indices = _fetch_ncdex_indices()
    if ncdex_indices:
        index_data["indices"] = ncdex_indices
        _write_json(os.path.join(site_dir, "public", "indices.json"), {
            "updatedAt": now.isoformat(),
            "source": NCDEX_INDICES_URL,
            "indices": ncdex_indices,
        })
    _write_json(os.path.join(site_dir, "public", "index.json"), index_data)
    for slug, detail in details_by_slug.items():
        _write_json(os.path.join(site_dir, "public", "commodities", f"{slug}.json"), detail)

    # Static SEO-safe fallback preview pages (noindex + canonical to advisor4u.in)
    _write_text(
        os.path.join(site_dir, "index.html"),
        _page_shell(
            "NCDEX Agri Commodity Snapshot — Prices & Expiries | Advisor4u",
            "End-of-day NCDEX agri commodity futures settlement prices, spot basis, open interest, and contract expiries.",
            PUBLIC_HUB_URL,
            _render_hub_html(index_data),
            now.isoformat(),
        ),
    )
    _write_text(
        os.path.join(site_dir, "expiry-calendar", "index.html"),
        _page_shell(
            "NCDEX Agri Commodity Expiry Calendar | Advisor4u",
            "Upcoming NCDEX futures contract expiry dates across spices, guar complex, and oilseeds.",
            f"{PUBLIC_HUB_URL}expiry-calendar/",
            _render_expiry_html(index_data),
            now.isoformat(),
        ),
    )
    for slug, detail in details_by_slug.items():
        _write_text(
            os.path.join(site_dir, "commodities", slug, "index.html"),
            _page_shell(
                f"{detail['seoTitle']} | Advisor4u",
                f"Latest {detail['name']} ({detail['sym']}) NCDEX futures price: {_fmt_in(detail['price'])} {detail['unit']} as of {_fmt_date(detail['tradeDate'])}, with spot rate, contract chain, 52W range, and expiries.",
                detail["url"],
                _render_detail_html(detail),
                now.isoformat(),
            ),
        )
    print("public built:", len(summaries), "commodities,", len(expiries_sorted), "live contracts; tradeDate:", latest_trade_date)
    return index_data
