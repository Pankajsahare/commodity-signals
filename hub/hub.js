(function () {
  "use strict";

  var BASE = "https://pankajsahare.github.io/commodity-signals/public/";
  var SITE = "https://www.advisor4u.in";
  var root = document.getElementById("csnap-hub");
  if (!root) return;

  // Clean up any legacy service worker from earlier app
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.getRegistrations().then(function (rs) {
      rs.forEach(function (r) { r.unregister(); });
    }).catch(function () {});
  }

  var state = {
    idx: null,
    details: {},
    tab: "overview",
    selectedSlug: null,
    cat: "all",
    q: "",
    view: "grid",
    sort: { k: "turnoverRs", d: -1 },
    chartRange: 180,
    showSma20: true,
    showSma50: false,
    showSpot: true,
    expCommodity: "all",
    expMonth: "all",
    calcSlug: "guar-seed",
    calcLots: 1,
    calcMarginPct: 12,
    calcMovePct: 2,
    dark: (function () { try { return localStorage.getItem("csnap_dark") === "1"; } catch (e) { return false; } })()
  };

  if (state.dark) root.classList.add("cs-dark");

  // ---------- Helpers ----------
  function esc(t) {
    return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtN(v, dec) {
    if (v == null || isNaN(v)) return "—";
    var d = dec == null ? 2 : dec;
    return Number(v).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtRs(v, dec) { return v == null || isNaN(v) ? "—" : "₹" + fmtN(v, dec == null ? 2 : dec); }
  function fmtCr(v) {
    if (v == null || isNaN(v) || Number(v) <= 0) return "—";
    var f = Number(v);
    if (f >= 1e7) return "₹" + fmtN(f / 1e7, 2) + " Cr";
    if (f >= 1e5) return "₹" + fmtN(f / 1e5, 2) + " L";
    return "₹" + fmtN(f, 0);
  }
  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(String(iso).slice(0, 10) + "T00:00:00Z");
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
  }
  function fmtIST(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) + " IST";
  }
  function badge(val, suffix) {
    if (val == null || isNaN(val)) return '<span class="cs-badge neu">—</span>';
    var f = Number(val), s = suffix == null ? "%" : suffix;
    var cls = f > 0 ? "up" : f < 0 ? "dn" : "neu";
    var arrow = f > 0 ? "▲ +" : f < 0 ? "▼ " : "";
    return '<span class="cs-badge ' + cls + '">' + arrow + f.toFixed(2) + s + "</span>";
  }
  function unitMult(c) {
    return (c && String(c.unit || "").toLowerCase().indexOf("/kg") > -1) ? 1000 : 10;
  }
  function lotValue(c) {
    if (!c || c.price == null || !c.lotQty) return null;
    return c.price * c.lotQty * unitMult(c);
  }
  function annualCarry(c) {
    if (!c || c.basisPct == null || !c.daysToActiveExp || c.daysToActiveExp <= 0) return null;
    return c.basisPct * (365 / c.daysToActiveExp);
  }
  function oiTag(c) {
    if (c.chgPct == null || c.oiChgPct == null) return { lbl: "—", cls: "neu", tip: "Insufficient data" };
    if (c.chgPct >= 0 && c.oiChgPct >= 0) return { lbl: "Price↑ OI↑", cls: "up", tip: "Factual: Rising price with rising open interest (often associated with new long positioning)" };
    if (c.chgPct < 0 && c.oiChgPct >= 0) return { lbl: "Price↓ OI↑", cls: "dn", tip: "Factual: Falling price with rising open interest (often associated with new short positioning)" };
    if (c.chgPct >= 0 && c.oiChgPct < 0) return { lbl: "Price↑ OI↓", cls: "ok", tip: "Factual: Rising price with falling open interest (often associated with short covering)" };
    return { lbl: "Price↓ OI↓", cls: "warn", tip: "Factual: Falling price with falling open interest (often associated with long unwinding)" };
  }
  function dlFile(name, content, type) {
    var blob = new Blob([content], { type: type || "text/plain;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 250);
  }
  function toCsv(rows) {
    return rows.map(function (r) {
      return r.map(function (cell) {
        var s = cell == null ? "" : String(cell);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(",");
    }).join("\n");
  }
  function bySlug(slug) {
    var list = (state.idx && state.idx.commodities) || [];
    for (var i = 0; i < list.length; i++) if (list[i].slug === slug) return list[i];
    return null;
  }

  // ---------- Hash Routing ----------
  function readHash() {
    var h = (location.hash || "").replace(/^#/, "");
    if (!h) return;
    var parts = h.split("/");
    var tab = parts[0];
    if (["overview", "deep-dive", "analytics", "expiry", "calculators"].indexOf(tab) > -1) {
      state.tab = tab;
      if (tab === "deep-dive" && parts[1] && bySlug(parts[1])) {
        state.selectedSlug = parts[1];
      }
    }
  }
  function writeHash() {
    var h = "#" + state.tab + (state.tab === "deep-dive" && state.selectedSlug ? "/" + state.selectedSlug : "");
    if (location.hash !== h) {
      try { history.replaceState(null, "", h); } catch (e) { location.hash = h; }
    }
  }

  // ---------- Data Loading ----------
  function loadDetail(slug) {
    if (state.details[slug]) return Promise.resolve(state.details[slug]);
    return fetch(BASE + "commodities/" + encodeURIComponent(slug) + ".json?ts=" + Math.floor(Date.now() / 600000))
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (d) { state.details[slug] = d; return d; });
  }

  // ---------- SVG Builders ----------
  function sparkSvg(vals, up) {
    var clean = (vals || []).filter(function (v) { return v != null && !isNaN(v); });
    if (clean.length < 2) return "";
    var w = 220, h = 38, p = 3, lo = Math.min.apply(null, clean), hi = Math.max.apply(null, clean);
    var sp = (hi - lo) || 1, pts = [];
    for (var i = 0; i < clean.length; i++) {
      pts.push((p + i * (w - 2 * p) / (clean.length - 1)).toFixed(1) + "," + (h - p - ((clean[i] - lo) / sp) * (h - 2 * p)).toFixed(1));
    }
    var col = up ? "var(--up)" : "var(--dn)";
    var area = p + "," + (h - p) + " " + pts.join(" ") + " " + (w - p) + "," + (h - p);
    return '<svg viewBox="0 0 ' + w + " " + h + '" class="cs-spark" preserveAspectRatio="none" aria-hidden="true">' +
      '<polygon points="' + area + '" fill="' + col + '" opacity="0.11"/>' +
      '<polyline fill="none" stroke="' + col + '" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" points="' + pts.join(" ") + '"/>' +
      "</svg>";
  }

  function smaArr(closes, period) {
    var out = [], sum = 0;
    for (var i = 0; i < closes.length; i++) {
      sum += closes[i];
      if (i >= period) sum -= closes[i - period];
      out.push(i >= period - 1 ? sum / period : null);
    }
    return out;
  }

  function forwardCurveSvg(contracts) {
    if (!contracts || contracts.length < 2) return "";
    var rows = contracts.slice().sort(function (a, b) { return String(a.exp).localeCompare(String(b.exp)); });
    var w = 720, h = 190, pl = 66, pr = 26, pt = 22, pb = 34;
    var vals = rows.map(function (r) { return r.close; }).filter(function (v) { return v != null; });
    if (vals.length < 2) return "";
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var pad = (hi - lo) * 0.22 || lo * 0.01 || 1;
    lo -= pad; hi += pad;
    var sp = hi - lo;
    var px = function (i) { return pl + i * (w - pl - pr) / (rows.length - 1); };
    var py = function (v) { return pt + (hi - v) / sp * (h - pt - pb); };
    var g = "";
    for (var k = 0; k < 4; k++) {
      var gv = lo + sp * k / 3, gy = py(gv);
      g += '<line x1="' + pl + '" y1="' + gy.toFixed(1) + '" x2="' + (w - pr) + '" y2="' + gy.toFixed(1) + '" stroke="var(--line)" stroke-dasharray="3,3"/>' +
        '<text x="' + (pl - 8) + '" y="' + (gy + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + esc(fmtN(gv, 0)) + "</text>";
    }
    var pts = [], dots = "", xl = "";
    for (var i = 0; i < rows.length; i++) {
      var x = px(i), y = py(rows[i].close);
      pts.push(x.toFixed(1) + "," + y.toFixed(1));
      dots += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="4.5" fill="var(--bg)" stroke="var(--accent)" stroke-width="2.2"/>' +
        '<text x="' + x.toFixed(1) + '" y="' + (y - 10).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text)">' + esc(fmtN(rows[i].close, 0)) + "</text>";
      xl += '<text x="' + x.toFixed(1) + '" y="' + (h - 10) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + esc(fmtDate(rows[i].exp).replace(/ \d{4}$/, "")) + "</text>";
    }
    return '<svg viewBox="0 0 ' + w + " " + h + '" class="cs-chart-svg" role="img" aria-label="Forward curve across active contracts">' +
      g + '<polyline fill="none" stroke="var(--accent)" stroke-width="2.4" points="' + pts.join(" ") + '"/>' + dots + xl + "</svg>";
  }

  function ratioChartSvg(points) {
    if (!points || points.length < 2) return "";
    var w = 720, h = 210, pl = 52, pr = 18, pt = 18, pb = 28;
    var vals = points.map(function (p) { return p.r; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var pad = (hi - lo) * 0.1 || 0.05;
    lo -= pad; hi += pad;
    var sp = hi - lo;
    var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
    var px = function (i) { return pl + i * (w - pl - pr) / (points.length - 1); };
    var py = function (v) { return pt + (hi - v) / sp * (h - pt - pb); };
    var g = "";
    for (var k = 0; k < 4; k++) {
      var gv = lo + sp * k / 3, gy = py(gv);
      g += '<line x1="' + pl + '" y1="' + gy.toFixed(1) + '" x2="' + (w - pr) + '" y2="' + gy.toFixed(1) + '" stroke="var(--line)"/>' +
        '<text x="' + (pl - 6) + '" y="' + (gy + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + gv.toFixed(2) + "x</text>";
    }
    var avgY = py(avg);
    var pts = points.map(function (p, i) { return px(i).toFixed(1) + "," + py(p.r).toFixed(1); }).join(" ");
    var mid = Math.floor(points.length / 2);
    return '<svg viewBox="0 0 ' + w + " " + h + '" class="cs-chart-svg" role="img" aria-label="Guar Gum to Guar Seed ratio history">' +
      g +
      '<line x1="' + pl + '" y1="' + avgY.toFixed(1) + '" x2="' + (w - pr) + '" y2="' + avgY.toFixed(1) + '" stroke="var(--warn)" stroke-dasharray="5,4" stroke-width="1.3"/>' +
      '<polyline fill="none" stroke="var(--accent)" stroke-width="2" points="' + pts + '"/>' +
      '<text x="' + pl + '" y="' + (h - 6) + '" font-size="11" fill="var(--muted)">' + esc(fmtDate(points[0].d)) + "</text>" +
      '<text x="' + px(mid).toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + esc(fmtDate(points[mid].d)) + "</text>" +
      '<text x="' + (w - pr) + '" y="' + (h - 6) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + esc(fmtDate(points[points.length - 1].d)) + "</text>" +
      "</svg>";
  }

  // ---------- Views ----------
  function renderHeader() {
    var idx = state.idx;
    return '<div class="cs-hd">' +
      '<div>' +
      '<h1 class="cs-title">NCDEX Agri Commodity Hub</h1>' +
      '<div class="cs-sub">' +
      '<span><span class="cs-live-dot"></span>Official EOD Bhavcopy · <strong>' + esc(fmtDate(idx.tradeDate)) + "</strong></span>" +
      '<span>Updated ' + esc(fmtIST(idx.updatedAt)) + "</span>" +
      (idx.usdinr ? '<span>USD/INR: <strong>₹' + esc(fmtN(idx.usdinr, 2)) + "</strong></span>" : "") +
      "</div></div>" +
      '<div class="cs-actions">' +
      '<button type="button" class="cs-btn" data-act="dl-snap">⬇ CSV</button>' +
      '<button type="button" class="cs-btn" data-act="print">🖨 Print</button>' +
      '<button type="button" class="cs-btn" data-act="theme">' + (state.dark ? "☀ Light" : "🌙 Dark") + "</button>" +
      "</div></div>";
  }

  function renderIndices() {
    var ind = state.idx && state.idx.indices;
    if (!ind) return "";
    var keys = ["NDEX", "FINNDEX"].filter(function (k) { return ind[k] && ind[k].value != null; });
    if (!keys.length) return "";
    return '<div class="cs-idx-strip">' + keys.map(function (k) {
      var x = ind[k];
      var up = (x.chgPct || 0) >= 0;
      var cls = up ? "up" : "dn";
      var stCls = String(x.status || "").toLowerCase() === "open" ? "ok" : "neu";
      return '<div class="cs-idx-card">' +
        '<div><div class="cs-idx-name">NCDEX ' + esc(k) +
        (x.status ? ' <span class="cs-badge ' + stCls + '" style="font-size:10px;padding:1px 6px">' + esc(x.status) + "</span>" : "") +
        '</div><div class="cs-idx-meta">O ' + esc(fmtN(x.open, 2)) + " · L " + esc(fmtN(x.low, 2)) + " – H " + esc(fmtN(x.high, 2)) + "</div></div>" +
        '<div class="cs-idx-val"><strong>' + esc(fmtN(x.value, 2)) + '</strong>' +
        '<div class="cs-idx-chg ' + cls + '">' + (up ? "▲ +" : "▼ ") + fmtN(x.chgAbs, 2) + " (" + (up ? "+" : "") + Number(x.chgPct || 0).toFixed(2) + "%)</div></div>" +
        "</div>";
    }).join("") + "</div>";
  }

  function renderTabs() {
    var tabs = [
      ["overview", "Market Overview"],
      ["deep-dive", "Deep Dive & Charts"],
      ["analytics", "Spreads & Analytics"],
      ["expiry", "Expiry Calendar (" + ((state.idx.expiries || []).length) + ")"],
      ["calculators", "Calculators"]
    ];
    return '<nav class="cs-tabs" aria-label="Commodity hub sections">' + tabs.map(function (t) {
      return '<button type="button" class="cs-tab' + (state.tab === t[0] ? " on" : "") + '" data-tab="' + t[0] + '">' + esc(t[1]) + "</button>";
    }).join("") + "</nav>";
  }

  function renderOverview() {
    var idx = state.idx, items = idx.commodities || [];
    var totTurn = 0, totOi = 0, adv = 0, dec = 0, flat = 0, basisSum = 0, basisCnt = 0;
    items.forEach(function (c) {
      totTurn += Number(c.turnoverRs || 0);
      totOi += Number(c.totalOi || 0);
      if (c.chgPct > 0) adv++; else if (c.chgPct < 0) dec++; else flat++;
      if (c.basisPct != null) { basisSum += c.basisPct; basisCnt++; }
    });
    var avgBasis = basisCnt ? basisSum / basisCnt : null;
    var nAll = items.length || 1;
    var h = "";

    // Macro KPI strip
    h += '<div class="cs-kpis">';
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Total Turnover</div><div class="cs-kpi-val">' + esc(fmtCr(totTurn)) + '</div><div class="cs-kpi-sub">Across ' + items.length + " NCDEX commodities</div></div>";
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Total Open Interest</div><div class="cs-kpi-val">' + esc(fmtN(totOi, 0)) + '</div><div class="cs-kpi-sub">Combined MT across contracts</div></div>';
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Market Breadth</div><div class="cs-kpi-val"><span class="up">' + adv + '↑</span> / <span class="dn">' + dec + "↓</span>" + (flat ? ' <span class="mut">' + flat + "–</span>" : "") + "</div>" +
      '<div class="cs-breadth"><i class="u" style="width:' + (adv / nAll * 100).toFixed(1) + '%"></i><i class="d" style="width:' + (dec / nAll * 100).toFixed(1) + '%"></i><i class="f" style="width:' + (flat / nAll * 100).toFixed(1) + '%"></i></div></div>';
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Avg Spot–Fut Basis</div><div class="cs-kpi-val">' + (avgBasis != null ? (avgBasis >= 0 ? "+" : "") + avgBasis.toFixed(2) + "%" : "—") + '</div><div class="cs-kpi-sub">' + (avgBasis != null && avgBasis < 0 ? "Net backwardation (Spot > Fut)" : "Net contango (Fut ≥ Spot)") + "</div></div>";
    h += "</div>";

    // Movers
    function moverList(title, slugs, mode) {
      var rows = (slugs || []).slice(0, 3).map(function (s) {
        var c = bySlug(s); if (!c) return "";
        var right = mode === "turn" ? '<strong>' + esc(fmtCr(c.turnoverRs)) + "</strong>" : esc(fmtRs(c.price, 0)) + " " + badge(c.chgPct);
        return '<div class="cs-mrow"><button type="button" class="cs-mlink" data-open="' + esc(c.slug) + '">' + esc(c.name) + '</button><span>' + right + "</span></div>";
      }).join("");
      return '<div class="cs-panel"><div class="cs-sec-lbl">' + esc(title) + "</div>" + (rows || '<div class="mut">No data</div>') + "</div>";
    }
    var mv = idx.movers || {};
    h += '<div class="cs-movers">' +
      moverList("Top Gainers (1D)", mv.gainers, "chg") +
      moverList("Top Decliners (1D)", mv.losers, "chg") +
      moverList("Most Active (Turnover)", mv.mostActive, "turn") +
      "</div>";

    // Toolbar
    var cats = Object.keys(idx.categories || {});
    h += '<div class="cs-bar">' +
      '<input type="search" class="cs-search" id="cs-q" value="' + esc(state.q) + '" placeholder="Search commodity, symbol, mandi (e.g. Jeera, Haldi, Unjha)…">' +
      '<div class="cs-pills">' +
      '<button type="button" class="cs-pill' + (state.cat === "all" ? " on" : "") + '" data-cat="all">All (' + items.length + ")</button>" +
      cats.map(function (cat) {
        return '<button type="button" class="cs-pill' + (state.cat === cat ? " on" : "") + '" data-cat="' + esc(cat) + '">' + esc(cat) + " (" + idx.categories[cat].length + ")</button>";
      }).join("") +
      '</div>' +
      '<div class="cs-pills" style="margin-left:auto">' +
      '<button type="button" class="cs-pill' + (state.view === "grid" ? " on" : "") + '" data-view="grid">Cards</button>' +
      '<button type="button" class="cs-pill' + (state.view === "table" ? " on" : "") + '" data-view="table">Matrix</button>' +
      "</div></div>";

    var q = state.q.trim().toLowerCase();
    var filtered = items.filter(function (c) {
      if (state.cat !== "all" && c.category !== state.cat) return false;
      if (q) {
        var hay = (c.name + " " + c.sym + " " + (c.aliases || []).join(" ") + " " + (c.deliveryCentre || "") + " " + c.category).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    if (!filtered.length) {
      h += '<div class="cs-empty">No commodities match “' + esc(state.q) + '”.</div>';
    } else if (state.view === "grid") {
      h += '<div class="cs-grid">' + filtered.map(function (c) {
        var ot = oiTag(c), up = (c.chgPct || 0) >= 0;
        var pos = c.pos52wPct != null ? Math.max(0, Math.min(100, c.pos52wPct)) : null;
        return '<button type="button" class="cs-card" data-open="' + esc(c.slug) + '">' +
          '<div class="cs-card-top"><div><div class="cs-cname">' + esc(c.name) + '</div><div class="cs-cmeta">' + esc(c.sym + " · " + (c.deliveryCentre || "NCDEX")) + "</div></div>" + badge(c.chgPct) + "</div>" +
          '<div class="cs-cprice">' + esc(fmtRs(c.price, c.unit.indexOf("/kg") > -1 ? 2 : 0)) + "<small>" + esc(c.unit) + "</small></div>" +
          '<div class="cs-tags">' +
          (c.spotPrice != null ? '<span class="cs-badge neu">Spot ' + esc(fmtRs(c.spotPrice, 0)) + "</span>" : "") +
          (c.basisPct != null ? '<span class="cs-badge ' + (c.basisPct >= 0 ? "up" : "dn") + '">Basis ' + (c.basisPct >= 0 ? "+" : "") + c.basisPct.toFixed(2) + "%</span>" : "") +
          '<span class="cs-badge ' + ot.cls + '" title="' + esc(ot.tip) + '">' + esc(ot.lbl) + "</span>" +
          "</div>" +
          sparkSvg(c.sparkline, up) +
          (pos != null ? '<div><div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--muted)"><span>52W L ' + esc(fmtN(c.low52w, 0)) + '</span><span>' + pos.toFixed(0) + '%</span><span>H ' + esc(fmtN(c.high52w, 0)) + '</span></div><div class="cs-rng"><b style="left:' + pos + '%"></b></div></div>' : "") +
          '<div class="cs-cfoot"><span>Exp ' + esc(fmtDate(c.activeExp).replace(/ \d{4}$/, "")) + " (" + esc(c.daysToActiveExp) + 'd)</span><span>' + esc(fmtCr(c.turnoverRs)) + " →</span></div>" +
          "</button>";
      }).join("") + "</div>";
    }

    // Complete sortable comparison matrix (always shown in Matrix view, or below cards in Grid view)
    h += '<div class="cs-sec"><h2>Complete Comparison Matrix</h2><span class="mut" style="font-size:12px">Click any column header to sort · Click a row for Deep Dive</span></div>';
    var cols = [
      ["name", "Commodity"], ["price", "Close"], ["chgPct", "1D %"], ["ret1w", "1W %"], ["ret1m", "1M %"], ["ret3m", "3M %"],
      ["ytdPct", "YTD %"], ["ret1y", "1Y %"], ["spotPrice", "Spot"], ["basisPct", "Basis %"], ["pos52wPct", "52W Pos"],
      ["totalOi", "OI (MT)"], ["oiChgPct", "OI Chg"], ["turnoverRs", "Turnover"], ["daysToActiveExp", "Exp (d)"]
    ];
    var sorted = filtered.slice().sort(function (a, b) {
      var k = state.sort.k, x = a[k], y = b[k];
      if (k === "name") return String(x || "").localeCompare(String(y || "")) * state.sort.d;
      x = x == null ? -1e18 : Number(x); y = y == null ? -1e18 : Number(y);
      return (x - y) * state.sort.d;
    });
    h += '<div class="cs-tw"><table><thead><tr>' + cols.map(function (col) {
      var mark = state.sort.k === col[0] ? (state.sort.d > 0 ? " ▲" : " ▼") : "";
      return '<th class="sort" data-sort="' + col[0] + '">' + esc(col[1]) + mark + "</th>";
    }).join("") + "</tr></thead><tbody>" +
      sorted.map(function (c) {
        return '<tr style="cursor:pointer" data-open="' + esc(c.slug) + '">' +
          '<td><strong>' + esc(c.name) + '</strong><div class="mut" style="font-size:11px">' + esc(c.sym + " · " + c.unit) + "</div></td>" +
          "<td><strong>" + esc(fmtRs(c.price, c.unit.indexOf("/kg") > -1 ? 2 : 0)) + "</strong></td>" +
          "<td>" + badge(c.chgPct) + "</td>" +
          "<td>" + (c.ret1w != null ? '<span class="' + (c.ret1w >= 0 ? "up" : "dn") + '">' + (c.ret1w >= 0 ? "+" : "") + c.ret1w.toFixed(1) + "%</span>" : "—") + "</td>" +
          "<td>" + (c.ret1m != null ? '<span class="' + (c.ret1m >= 0 ? "up" : "dn") + '">' + (c.ret1m >= 0 ? "+" : "") + c.ret1m.toFixed(1) + "%</span>" : "—") + "</td>" +
          "<td>" + (c.ret3m != null ? '<span class="' + (c.ret3m >= 0 ? "up" : "dn") + '">' + (c.ret3m >= 0 ? "+" : "") + c.ret3m.toFixed(1) + "%</span>" : "—") + "</td>" +
          "<td>" + (c.ytdPct != null ? '<span class="' + (c.ytdPct >= 0 ? "up" : "dn") + '">' + (c.ytdPct >= 0 ? "+" : "") + c.ytdPct.toFixed(1) + "%</span>" : "—") + "</td>" +
          "<td>" + (c.ret1y != null ? '<span class="' + (c.ret1y >= 0 ? "up" : "dn") + '">' + (c.ret1y >= 0 ? "+" : "") + c.ret1y.toFixed(1) + "%</span>" : "—") + "</td>" +
          "<td>" + esc(c.spotPrice != null ? fmtRs(c.spotPrice, 0) : "—") + "</td>" +
          "<td>" + (c.basisPct != null ? '<span class="' + (c.basisPct >= 0 ? "up" : "dn") + '">' + (c.basisPct >= 0 ? "+" : "") + c.basisPct.toFixed(2) + "%</span>" : "—") + "</td>" +
          "<td>" + (c.pos52wPct != null ? c.pos52wPct.toFixed(0) + "%" : "—") + "</td>" +
          "<td>" + esc(fmtN(c.totalOi, 0)) + "</td>" +
          "<td>" + (c.oiChgPct != null ? (c.oiChgPct >= 0 ? "+" : "") + c.oiChgPct.toFixed(1) + "%" : "—") + "</td>" +
          "<td>" + esc(fmtCr(c.turnoverRs)) + "</td>" +
          "<td>" + esc(c.daysToActiveExp) + "d</td>" +
          "</tr>";
      }).join("") + "</tbody></table></div>";

    return h;
  }

  function renderDeepDive() {
    var items = state.idx.commodities || [];
    var slug = state.selectedSlug || (items[0] && items[0].slug);
    state.selectedSlug = slug;

    var selector = '<div class="cs-pills" style="margin-bottom:14px">' + items.map(function (c) {
      return '<button type="button" class="cs-pill' + (c.slug === slug ? " on" : "") + '" data-select="' + esc(c.slug) + '">' + esc(c.name) + "</button>";
    }).join("") + "</div>";

    var d = state.details[slug];
    if (!d) {
      loadDetail(slug).then(function () { if (state.tab === "deep-dive" && state.selectedSlug === slug) render(); })
        .catch(function () {
          var box = root.querySelector("#cs-dd-body");
          if (box) box.innerHTML = '<div class="cs-empty">Unable to load detailed history for this commodity right now.</div>';
        });
      return selector + '<div id="cs-dd-body" class="cs-empty">Loading ' + esc((bySlug(slug) || {}).name || slug) + " history, contract chain &amp; seasonality…</div>";
    }

    var ot = oiTag(d), carry = annualCarry(d), lv = lotValue(d), h = selector;
    h += '<div class="cs-sec" style="margin-top:4px"><div><h2>' + esc(d.name) + ' (' + esc(d.sym) + ")</h2>" +
      '<div class="mut" style="font-size:12.5px">' + (d.aliases && d.aliases.length ? "Also: " + esc(d.aliases.join(", ")) + " · " : "") +
      "Delivery: " + esc(d.deliveryCentre || "NCDEX") + " · " + esc(d.unit) + " · EOD: " + esc(fmtDate(d.tradeDate)) + "</div></div>" +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<button type="button" class="cs-btn" data-act="dl-hist" data-slug="' + esc(d.slug) + '">⬇ History CSV</button>' +
      (d.url ? '<a class="cs-btn" href="' + esc(d.url) + '" target="_blank" rel="noopener">↗ Dedicated Page</a>' : "") +
      "</div></div>";

    // KPI grid
    h += '<div class="cs-kpis">';
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Close / Settle</div><div class="cs-kpi-val">' + esc(fmtRs(d.price, 2)) + '</div><div class="cs-kpi-sub">' + badge(d.chgPct) + " " + (d.chgAbs != null ? (d.chgAbs >= 0 ? "+" : "") + fmtN(d.chgAbs, 2) : "") + "</div></div>";
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Spot (' + esc(d.deliveryCentre || "NCDEX") + ')</div><div class="cs-kpi-val">' + esc(fmtRs(d.spotPrice, 2)) + '</div><div class="cs-kpi-sub">Basis ' + (d.basisPct != null ? (d.basisPct >= 0 ? "+" : "") + d.basisPct.toFixed(2) + "%" : "—") + (carry != null ? " (" + (carry >= 0 ? "+" : "") + carry.toFixed(1) + "% ann.)" : "") + "</div></div>";
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Day Range (L–H)</div><div class="cs-kpi-val" style="font-size:16px">' + esc(fmtN(d.low, 0) + " – " + fmtN(d.high, 0)) + '</div><div class="cs-kpi-sub">Open ' + esc(fmtRs(d.open, 2)) + "</div></div>";
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">52-Week Range</div><div class="cs-kpi-val" style="font-size:16px">' + esc(fmtN(d.low52w, 0) + " – " + fmtN(d.high52w, 0)) + "</div>" +
      (d.pos52wPct != null ? '<div class="cs-rng"><b style="left:' + Math.max(0, Math.min(100, d.pos52wPct)) + '%"></b></div><div class="cs-kpi-sub">Position: ' + d.pos52wPct.toFixed(1) + "%</div>" : "") + "</div>";
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">Total Open Interest</div><div class="cs-kpi-val">' + esc(fmtN(d.totalOi, 0)) + '</div><div class="cs-kpi-sub"><span class="cs-badge ' + ot.cls + '">' + esc(ot.lbl) + "</span> " + (d.oiChgPct != null ? (d.oiChgPct >= 0 ? "+" : "") + d.oiChgPct.toFixed(2) + "% d/d" : "") + "</div></div>";
    h += '<div class="cs-kpi"><div class="cs-kpi-lbl">1 Lot Value</div><div class="cs-kpi-val">' + esc(fmtRs(lv, 0)) + '</div><div class="cs-kpi-sub">' + esc(d.lotQty + " " + (d.lotUnit || "MT")) + " · Exp " + esc(d.daysToActiveExp) + "d</div></div>";
    h += "</div>";

    // Returns strip
    var rets = [["1D", d.chgPct], ["1W", d.ret1w], ["1M", d.ret1m], ["3M", d.ret3m], ["YTD", d.ytdPct], ["1Y", d.ret1y]];
    h += '<div class="cs-kpis" style="grid-template-columns:repeat(auto-fit,minmax(110px,1fr))">' + rets.map(function (r) {
      return '<div class="cs-kpi" style="padding:9px 11px"><div class="cs-kpi-lbl">' + r[0] + '</div><div style="margin-top:4px">' + badge(r[1]) + "</div></div>";
    }).join("") + "</div>";

    // Interactive Price Chart
    h += '<div class="cs-panel">';
    h += '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px">' +
      '<div class="cs-sec-lbl" style="margin:0">Roll-Adjusted Daily Price History (Hover for OHLC, OI &amp; Volume)</div>' +
      '<div class="cs-pills">' +
      [[22, "1M"], [66, "3M"], [130, "6M"], [252, "1Y"], [9999, "ALL"]].map(function (r) {
        return '<button type="button" class="cs-pill' + (state.chartRange === r[0] ? " on" : "") + '" data-rng="' + r[0] + '">' + r[1] + "</button>";
      }).join("") + "</div></div>";
    h += '<div class="cs-chart-wrap" id="cs-main-chart"><div class="cs-tip" id="cs-tip"></div></div>';
    h += '<div class="cs-legend">' +
      '<label><input type="checkbox" id="cs-sma20"' + (state.showSma20 ? " checked" : "") + '><span class="cs-sw" style="background:#f59e0b"></span>20D SMA</label>' +
      '<label><input type="checkbox" id="cs-sma50"' + (state.showSma50 ? " checked" : "") + '><span class="cs-sw" style="background:#8b5cf6"></span>50D SMA</label>' +
      '<label><input type="checkbox" id="cs-spot"' + (state.showSpot ? " checked" : "") + '><span class="cs-sw" style="background:#0f7a53"></span>Spot Overlay</label>' +
      "</div></div>";

    // Forward Curve + Contract Chain
    if (d.contracts && d.contracts.length) {
      h += '<div class="cs-sec"><h2>Forward Curve &amp; Active Contract Chain</h2><span class="mut" style="font-size:12px">' + d.contracts.length + " listed contracts</span></div>";
      if (d.contracts.length >= 2) {
        h += '<div class="cs-panel" style="margin-bottom:10px">' + forwardCurveSvg(d.contracts) + "</div>";
      }
      h += '<div class="cs-tw"><table><thead><tr><th>Expiry</th><th>Days</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Spot</th><th>OI Chg</th><th>OI</th><th>Vol</th><th>Turnover</th></tr></thead><tbody>' +
        d.contracts.map(function (c) {
          return "<tr><td><strong>" + esc(fmtDate(c.exp)) + "</strong>" + (c.isActive ? ' <span class="cs-badge up">Active</span>' : "") + "</td>" +
            "<td>" + esc(c.daysToExp) + "d</td><td>" + esc(fmtN(c.open)) + "</td><td>" + esc(fmtN(c.high)) + "</td><td>" + esc(fmtN(c.low)) + "</td>" +
            "<td><strong>" + esc(fmtN(c.close)) + "</strong></td><td>" + esc(c.spot != null ? fmtN(c.spot) : "—") + "</td>" +
            "<td>" + (c.doi != null ? '<span class="' + (c.doi >= 0 ? "up" : "dn") + '">' + (c.doi >= 0 ? "+" : "") + fmtN(c.doi, 0) + "</span>" : "—") + "</td>" +
            "<td>" + esc(fmtN(c.oi, 0)) + "</td><td>" + esc(fmtN(c.vol, 0)) + "</td><td>" + esc(fmtCr(c.val)) + "</td></tr>";
        }).join("") + "</tbody></table></div>";
    }

    // Specs + Seasonality 2-col
    h += '<div class="cs-2col" style="margin-top:16px">';
    h += '<div class="cs-panel"><div class="cs-sec-lbl">Contract Specifications &amp; Session Stats</div>' +
      '<div class="cs-tw"><table><tbody>' +
      [
        ["Exchange / Symbol", "NCDEX · " + d.sym],
        ["Category", d.category],
        ["Delivery Centre", d.deliveryCentre || "—"],
        ["Quote Unit", d.unit],
        ["Board Lot Size", (d.lotQty || "—") + " " + (d.lotUnit || "MT")],
        ["Indicative 1-Lot Value", fmtRs(lv, 0)],
        ["Previous Close", fmtRs(d.prevClose)],
        ["Settlement Price", fmtRs(d.settlement || d.price)],
        ["Session Volume", fmtN(d.volume, 0)],
        ["Session Turnover", fmtCr(d.turnoverRs)],
        ["Number of Trades", d.trades ? fmtN(d.trades, 0) : "—"],
        ["52W High Date", fmtRs(d.high52w) + " (" + fmtDate(d.high52wDate) + ")"],
        ["52W Low Date", fmtRs(d.low52w) + " (" + fmtDate(d.low52wDate) + ")"]
      ].map(function (r) {
        return '<tr><td style="font-weight:600;color:var(--muted)">' + esc(r[0]) + "</td><td>" + esc(r[1]) + "</td></tr>";
      }).join("") + "</tbody></table></div></div>";

    h += '<div class="cs-panel"><div class="cs-sec-lbl">Historical Monthly Seasonality (Avg %)</div>';
    if (d.seasonality && d.seasonality.length) {
      h += '<div class="cs-season">' + d.seasonality.map(function (m) {
        var avg = m.avgPct;
        var ht = avg == null ? 3 : Math.min(72, Math.max(5, Math.round(Math.abs(avg) * 8)));
        var cls = avg == null ? "n" : (avg >= 0 ? "u" : "d");
        var ttl = avg == null ? m.label + ": n/a" : m.label + ": " + (avg >= 0 ? "+" : "") + avg.toFixed(2) + "% (" + m.upMonths + "/" + m.years + " up yrs)";
        return '<div title="' + esc(ttl) + '"><i class="' + cls + '" style="height:' + ht + 'px"></i><span>' + esc(m.label) + "</span><small>" + (avg == null ? "—" : (avg >= 0 ? "+" : "") + avg.toFixed(1)) + "</small></div>";
      }).join("") + '</div><p class="mut" style="font-size:11.5px;margin:10px 0 0">Computed from available roll-adjusted NCDEX history. Historical averages do not predict future returns.</p>';
    } else {
      h += '<div class="mut">No seasonality history available.</div>';
    }
    if (d.about) {
      h += '<div class="cs-sec-lbl" style="margin-top:16px">About ' + esc(d.name) + '</div><p style="font-size:13.5px;margin:0;color:var(--text)">' + esc(d.about) + "</p>";
    }
    h += "</div></div>";

    // FAQs
    if (d.faqs && d.faqs.length) {
      h += '<div class="cs-sec"><h2>Frequently Asked Questions</h2></div><div class="cs-faq">' +
        d.faqs.map(function (fq) {
          return "<details><summary>" + esc(fq.q) + "</summary><p>" + esc(fq.a) + "</p></details>";
        }).join("") + "</div>";
    }
    return h;
  }

  function mountMainChart() {
    var box = root.querySelector("#cs-main-chart");
    var d = state.details[state.selectedSlug];
    if (!box || !d || !d.history || d.history.length < 2) return;

    var all = d.history;
    var closesAll = all.map(function (r) { return Number(r[4]); });
    var sma20All = smaArr(closesAll, 20);
    var sma50All = smaArr(closesAll, 50);

    var n = Math.min(all.length, state.chartRange);
    var start = all.length - n;
    var rows = all.slice(start);
    var s20 = sma20All.slice(start);
    var s50 = sma50All.slice(start);

    var spotMap = {};
    (d.spotHistory || []).forEach(function (sp) { if (sp && sp[0] && sp[2] != null) spotMap[sp[0]] = Number(sp[2]); });

    var w = 860, h = 270, pl = 66, pr = 18, pt = 18, pb = 30;
    var lo = Infinity, hi = -Infinity;
    rows.forEach(function (r, i) {
      if (r[3] < lo) lo = r[3];
      if (r[2] > hi) hi = r[2];
      if (state.showSma20 && s20[i] != null) { if (s20[i] < lo) lo = s20[i]; if (s20[i] > hi) hi = s20[i]; }
      if (state.showSma50 && s50[i] != null) { if (s50[i] < lo) lo = s50[i]; if (s50[i] > hi) hi = s50[i]; }
      if (state.showSpot && spotMap[r[0]] != null) { if (spotMap[r[0]] < lo) lo = spotMap[r[0]]; if (spotMap[r[0]] > hi) hi = spotMap[r[0]]; }
    });
    var pad = (hi - lo) * 0.08 || 1;
    lo -= pad; hi += pad;
    var span = hi - lo;
    var px = function (i) { return pl + i * (w - pl - pr) / Math.max(1, rows.length - 1); };
    var py = function (v) { return pt + (hi - v) / span * (h - pt - pb); };

    var g = "";
    for (var k = 0; k < 5; k++) {
      var gv = lo + span * k / 4, gy = py(gv);
      g += '<line x1="' + pl + '" y1="' + gy.toFixed(1) + '" x2="' + (w - pr) + '" y2="' + gy.toFixed(1) + '" stroke="var(--line)"/>' +
        '<text x="' + (pl - 8) + '" y="' + (gy + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + esc(fmtN(gv, d.unit.indexOf("/kg") > -1 ? 1 : 0)) + "</text>";
    }

    var pts = rows.map(function (r, i) { return px(i).toFixed(1) + "," + py(r[4]).toFixed(1); });
    var up = rows[rows.length - 1][4] >= rows[0][4];
    var col = up ? "var(--up)" : "var(--dn)";
    var area = pl + "," + (h - pb) + " " + pts.join(" ") + " " + (w - pr) + "," + (h - pb);

    function lineFromArr(arr, color, dash) {
      var p = [];
      for (var i = 0; i < arr.length; i++) if (arr[i] != null) p.push(px(i).toFixed(1) + "," + py(arr[i]).toFixed(1));
      if (p.length < 2) return "";
      return '<polyline fill="none" stroke="' + color + '" stroke-width="1.6"' + (dash ? ' stroke-dasharray="' + dash + '"' : "") + ' points="' + p.join(" ") + '"/>';
    }

    var spotDots = "";
    if (state.showSpot) {
      var spPts = [];
      rows.forEach(function (r, i) {
        if (spotMap[r[0]] != null) {
          var sx = px(i).toFixed(1), sy = py(spotMap[r[0]]).toFixed(1);
          spPts.push(sx + "," + sy);
          spotDots += '<circle cx="' + sx + '" cy="' + sy + '" r="3" fill="#0f7a53"/>';
        }
      });
      if (spPts.length >= 2) spotDots = '<polyline fill="none" stroke="#0f7a53" stroke-width="1.6" points="' + spPts.join(" ") + '"/>' + spotDots;
    }

    var mid = Math.floor(rows.length / 2);
    var xl = '<text x="' + pl + '" y="' + (h - 8) + '" font-size="11" fill="var(--muted)">' + esc(fmtDate(rows[0][0])) + "</text>" +
      '<text x="' + px(mid).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle" font-size="11" fill="var(--muted)">' + esc(fmtDate(rows[mid][0])) + "</text>" +
      '<text x="' + (w - pr) + '" y="' + (h - 8) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + esc(fmtDate(rows[rows.length - 1][0])) + "</text>";

    var svg = '<svg viewBox="0 0 ' + w + " " + h + '" class="cs-chart-svg" id="cs-svg-el">' +
      g +
      '<polygon points="' + area + '" fill="' + col + '" opacity="0.10"/>' +
      '<polyline fill="none" stroke="' + col + '" stroke-width="2.2" points="' + pts.join(" ") + '"/>' +
      (state.showSma20 ? lineFromArr(s20, "#f59e0b", "") : "") +
      (state.showSma50 ? lineFromArr(s50, "#8b5cf6", "4,3") : "") +
      spotDots +
      '<line id="cs-xh" x1="0" y1="' + pt + '" x2="0" y2="' + (h - pb) + '" stroke="var(--muted)" stroke-dasharray="3,3" style="display:none"/>' +
      '<circle id="cs-xd" cx="0" cy="0" r="4" fill="' + col + '" stroke="var(--bg)" stroke-width="1.5" style="display:none"/>' +
      xl + "</svg>";

    var tip = box.querySelector("#cs-tip");
    box.innerHTML = svg;
    box.appendChild(tip);

    var svgEl = box.querySelector("#cs-svg-el"), xh = box.querySelector("#cs-xh"), xd = box.querySelector("#cs-xd");
    svgEl.addEventListener("mousemove", function (ev) {
      var rect = svgEl.getBoundingClientRect();
      var relX = ((ev.clientX - rect.left) / rect.width) * w;
      var idx = Math.round(((relX - pl) / (w - pl - pr)) * (rows.length - 1));
      idx = Math.max(0, Math.min(rows.length - 1, idx));
      var r = rows[idx], cx = px(idx), cy = py(r[4]);
      xh.setAttribute("x1", cx); xh.setAttribute("x2", cx); xh.style.display = "";
      xd.setAttribute("cx", cx); xd.setAttribute("cy", cy); xd.style.display = "";
      tip.style.display = "block";
      tip.innerHTML = "<strong>" + esc(fmtDate(r[0])) + "</strong><br>" +
        "O " + fmtN(r[1]) + " · H " + fmtN(r[2]) + "<br>" +
        "L " + fmtN(r[3]) + " · <strong>C " + fmtN(r[4]) + "</strong><br>" +
        "OI " + fmtN(r[5], 0) + " · Vol " + fmtN(r[6], 0) +
        (spotMap[r[0]] != null ? "<br>Spot: " + fmtN(spotMap[r[0]]) : "");
      var tx = (ev.clientX - rect.left) + 14;
      if (tx + 170 > rect.width) tx = (ev.clientX - rect.left) - 175;
      tip.style.left = Math.max(6, tx) + "px";
      tip.style.top = "12px";
    });
    svgEl.addEventListener("mouseleave", function () {
      xh.style.display = "none"; xd.style.display = "none"; tip.style.display = "none";
    });
  }

  function renderAnalytics() {
    var items = state.idx.commodities || [];
    var h = "";

    // 1. Basis & Annualized Carry Analyzer
    var byBasis = items.filter(function (c) { return c.basisPct != null; }).slice().sort(function (a, b) { return b.basisPct - a.basisPct; });
    var maxAbs = Math.max(1, Math.max.apply(null, byBasis.map(function (c) { return Math.abs(c.basisPct); })));
    h += '<div class="cs-2col">';
    h += '<div class="cs-panel"><div class="cs-sec-lbl">Futures vs Spot Basis (%) — Contango vs Backwardation</div>' +
      byBasis.map(function (c) {
        var pct = Math.abs(c.basisPct) / maxAbs * 48;
        var pos = c.basisPct >= 0;
        var style = pos ? "left:50%;width:" + pct.toFixed(1) + "%;background:var(--up)" : "right:50%;width:" + pct.toFixed(1) + "%;background:var(--dn)";
        return '<div class="cs-hbar-row"><button type="button" class="cs-mlink" data-open="' + esc(c.slug) + '">' + esc(c.name) + "</button>" +
          '<div class="cs-hbar-track"><div class="cs-hbar-mid"></div><div class="cs-hbar-fill" style="' + style + '"></div></div>' +
          '<span style="text-align:right" class="' + (pos ? "up" : "dn") + '">' + (pos ? "+" : "") + c.basisPct.toFixed(2) + "%</span></div>";
      }).join("") +
      '<p class="mut" style="font-size:11.5px;margin:10px 0 0">Positive (blue) = Futures trading above Spot (contango). Negative (orange) = Futures below Spot (backwardation / tight physical supply).</p></div>';

    // 2. Price vs OI Descriptive Quadrant
    var quads = { "Price↑ OI↑": [], "Price↓ OI↑": [], "Price↑ OI↓": [], "Price↓ OI↓": [] };
    items.forEach(function (c) { var t = oiTag(c); if (quads[t.lbl]) quads[t.lbl].push(c); });
    h += '<div class="cs-panel"><div class="cs-sec-lbl">Factual Price vs Open Interest Matrix (1D)</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
      [
        ["Price↑ OI↑", "up", "Rising price &amp; OI"],
        ["Price↑ OI↓", "ok", "Rising price, falling OI"],
        ["Price↓ OI↑", "dn", "Falling price &amp; OI rising"],
        ["Price↓ OI↓", "warn", "Falling price &amp; OI"]
      ].map(function (q) {
        var list = quads[q[0]];
        return '<div style="background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px">' +
          '<span class="cs-badge ' + q[1] + '">' + q[0] + '</span><div class="mut" style="font-size:11px;margin:4px 0 6px">' + q[2] + "</div>" +
          (list.length ? list.map(function (c) {
            return '<div style="display:flex;justify-content:space-between;font-size:12.5px;padding:2px 0"><button type="button" class="cs-mlink" data-open="' + esc(c.slug) + '">' + esc(c.name) + '</button><span class="mut">' + (c.chgPct >= 0 ? "+" : "") + c.chgPct.toFixed(1) + "%</span></div>";
          }).join("") : '<div class="mut" style="font-size:12px">None today</div>') +
          "</div>";
      }).join("") +
      "</div></div></div>";

    // 3. Guar Gum / Guar Seed Ratio Tracker
    var gs = bySlug("guar-seed"), gg = bySlug("guar-gum");
    if (gs && gg) {
      var curRatio = gg.price / gs.price;
      h += '<div class="cs-sec"><h2>Guar Complex Ratio Tracker (Guar Gum ÷ Guar Seed)</h2><span class="mut" style="font-size:12px">Key Indian agri processing spread</span></div>';
      h += '<div class="cs-panel" id="cs-ratio-box">' +
        '<div class="cs-kpis" style="margin-bottom:8px">' +
        '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">Current Ratio</div><div class="cs-kpi-val">' + curRatio.toFixed(3) + 'x</div><div class="cs-kpi-sub">Gum ' + fmtRs(gg.price, 0) + " ÷ Seed " + fmtRs(gs.price, 0) + "</div></div>" +
        '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">Spot Ratio</div><div class="cs-kpi-val">' + (gg.spotPrice && gs.spotPrice ? (gg.spotPrice / gs.spotPrice).toFixed(3) + "x" : "—") + '</div><div class="cs-kpi-sub">Jodhpur spot basis</div></div>' +
        '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">1Y Ratio Stats</div><div class="cs-kpi-val" id="cs-ratio-avg">—</div><div class="cs-kpi-sub" id="cs-ratio-rng">Loading history…</div></div>' +
        "</div><div id='cs-ratio-chart' class='mut' style='font-size:12.5px'>Loading historical ratio chart…</div></div>";
      Promise.all([loadDetail("guar-seed"), loadDetail("guar-gum")]).then(function (res) {
        var gsMap = {};
        (res[0].history || []).forEach(function (r) { gsMap[r[0]] = Number(r[4]); });
        var pts = (res[1].history || []).map(function (r) {
          return gsMap[r[0]] ? { d: r[0], r: Number(r[4]) / gsMap[r[0]] } : null;
        }).filter(Boolean).slice(-252);
        var ch = root.querySelector("#cs-ratio-chart");
        if (!ch || pts.length < 2) return;
        var vals = pts.map(function (p) { return p.r; });
        var avg = vals.reduce(function (a, b) { return a + b; }, 0) / vals.length;
        var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
        var aEl = root.querySelector("#cs-ratio-avg"), rEl = root.querySelector("#cs-ratio-rng");
        if (aEl) aEl.textContent = avg.toFixed(3) + "x avg";
        if (rEl) rEl.textContent = "Range: " + lo.toFixed(2) + "x – " + hi.toFixed(2) + "x";
        ch.innerHTML = ratioChartSvg(pts) + '<div class="mut" style="font-size:11.5px;margin-top:4px">Dashed amber line = trailing 1Y average ratio. Factual spread tracking only.</div>';
      }).catch(function () {});
    }

    // 4. Sector Turnover Breakdown
    h += '<div class="cs-sec"><h2>Sector Summary (Turnover &amp; Avg Performance)</h2></div>';
    var cats = state.idx.categories || {};
    h += '<div class="cs-tw"><table><thead><tr><th>Sector</th><th>Commodities</th><th>Avg 1D %</th><th>Avg Basis %</th><th>Total OI (MT)</th><th>Total Turnover</th></tr></thead><tbody>' +
      Object.keys(cats).map(function (cat) {
        var list = cats[cat].map(bySlug).filter(Boolean);
        var turn = list.reduce(function (s, c) { return s + (c.turnoverRs || 0); }, 0);
        var oi = list.reduce(function (s, c) { return s + (c.totalOi || 0); }, 0);
        var aChg = list.reduce(function (s, c) { return s + (c.chgPct || 0); }, 0) / (list.length || 1);
        var bList = list.filter(function (c) { return c.basisPct != null; });
        var aBas = bList.length ? bList.reduce(function (s, c) { return s + c.basisPct; }, 0) / bList.length : null;
        return "<tr><td><strong>" + esc(cat) + "</strong></td><td>" + list.length + "</td><td>" + badge(aChg) + "</td>" +
          "<td>" + (aBas != null ? (aBas >= 0 ? "+" : "") + aBas.toFixed(2) + "%" : "—") + "</td>" +
          "<td>" + esc(fmtN(oi, 0)) + "</td><td><strong>" + esc(fmtCr(turn)) + "</strong></td></tr>";
      }).join("") + "</tbody></table></div>";

    return h;
  }

  function renderExpiry() {
    var exps = state.idx.expiries || [];
    var comms = [], months = {};
    exps.forEach(function (e) {
      if (comms.indexOf(e.name) === -1) comms.push(e.name);
      months[String(e.exp).slice(0, 7)] = true;
    });
    var monthList = Object.keys(months).sort();
    var filtered = exps.filter(function (e) {
      if (state.expCommodity !== "all" && e.name !== state.expCommodity) return false;
      if (state.expMonth !== "all" && String(e.exp).slice(0, 7) !== state.expMonth) return false;
      return true;
    });

    var h = '<div class="cs-bar">' +
      '<select class="cs-search" style="max-width:220px" id="cs-exp-c"><option value="all">All Commodities</option>' +
      comms.map(function (n) { return '<option value="' + esc(n) + '"' + (state.expCommodity === n ? " selected" : "") + ">" + esc(n) + "</option>"; }).join("") +
      "</select>" +
      '<select class="cs-search" style="max-width:190px" id="cs-exp-m"><option value="all">All Months</option>' +
      monthList.map(function (m) {
        var lbl = new Date(m + "-01T00:00:00Z").toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
        return '<option value="' + esc(m) + '"' + (state.expMonth === m ? " selected" : "") + ">" + esc(lbl) + "</option>";
      }).join("") + "</select>" +
      '<div style="margin-left:auto;display:flex;gap:8px;flex-wrap:wrap">' +
      '<button type="button" class="cs-btn" data-act="dl-exp-csv">⬇ Expiry CSV</button>' +
      '<button type="button" class="cs-btn" data-act="dl-exp-ics">📅 Add to Calendar (.ics)</button>' +
      "</div></div>";

    h += '<div class="cs-tw"><table><thead><tr><th>Commodity</th><th>Symbol</th><th>Delivery Centre</th><th>Expiry Date</th><th>Days Left</th><th>Open Interest</th><th>Status</th></tr></thead><tbody>' +
      filtered.map(function (e) {
        var dCls = e.daysToExp <= 7 ? "dn" : e.daysToExp <= 25 ? "warn" : "neu";
        return "<tr><td><button type=\"button\" class=\"cs-mlink\" data-open=\"" + esc(e.slug) + "\">" + esc(e.name) + "</button></td>" +
          "<td>" + esc(e.sym || "—") + "</td><td>" + esc(e.deliveryCentre || "—") + "</td>" +
          "<td><strong>" + esc(fmtDate(e.exp)) + "</strong></td>" +
          '<td><span class="cs-badge ' + dCls + '">' + esc(e.daysToExp) + "d</span></td>" +
          "<td>" + esc(fmtN(e.oi, 0)) + "</td>" +
          "<td>" + (e.isActive ? '<span class="cs-badge up">Most active</span>' : '<span class="mut">Listed</span>') + "</td></tr>";
      }).join("") + "</tbody></table></div>";
    return h;
  }

  function renderCalculators() {
    var items = state.idx.commodities || [];
    var c = bySlug(state.calcSlug) || items[0];
    state.calcSlug = c.slug;
    var mult = unitMult(c);
    var qtyUnits = c.lotQty * state.calcLots * mult;
    var qtyMt = c.lotQty * state.calcLots;
    var notional = c.price * qtyUnits;
    var margin = notional * (state.calcMarginPct / 100);
    var moveRs = notional * (state.calcMovePct / 100);
    var per10 = 10 * qtyUnits;
    var usdinr = state.idx.usdinr || 85;
    var perMtInr = c.unit.indexOf("/kg") > -1 ? c.price * 1000 : c.price * 10;
    var perMtUsd = perMtInr / usdinr;

    var h = '<div class="cs-2col">';
    // Lot Value & Margin Estimator
    h += '<div class="cs-panel"><div class="cs-sec-lbl">Contract Value &amp; Illustrative Margin Calculator</div>' +
      '<div class="cs-form">' +
      '<div class="cs-field"><label>Commodity</label><select id="cs-cc-slug">' + items.map(function (it) {
        return '<option value="' + esc(it.slug) + '"' + (it.slug === c.slug ? " selected" : "") + ">" + esc(it.name) + " (" + fmtRs(it.price, 0) + ")</option>";
      }).join("") + "</select></div>" +
      '<div class="cs-field"><label>Number of Lots</label><input id="cs-cc-lots" type="number" min="1" max="500" step="1" value="' + esc(state.calcLots) + '"></div>' +
      '<div class="cs-field"><label>Assumed Margin (%)</label><input id="cs-cc-mgn" type="number" min="1" max="100" step="0.5" value="' + esc(state.calcMarginPct) + '"></div>' +
      '<div class="cs-field"><label>Scenario Move (±%)</label><input id="cs-cc-mv" type="number" min="0.5" max="25" step="0.5" value="' + esc(state.calcMovePct) + '"></div>' +
      "</div>" +
      '<div class="cs-kpis">' +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">Total Quantity</div><div class="cs-kpi-val">' + fmtN(qtyMt, 1) + ' MT</div><div class="cs-kpi-sub">' + fmtN(qtyUnits, 0) + (c.unit.indexOf("/kg") > -1 ? " kg" : " quintals") + "</div></div>" +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">Notional Value</div><div class="cs-kpi-val">' + esc(fmtRs(notional, 0)) + '</div><div class="cs-kpi-sub">' + fmtRs(c.price, 2) + " " + esc(c.unit) + "</div></div>" +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">Illustrative Margin</div><div class="cs-kpi-val">' + esc(fmtRs(margin, 0)) + '</div><div class="cs-kpi-sub">@ ' + state.calcMarginPct + "% (verify with broker)</div></div>" +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">±' + state.calcMovePct + '% Impact</div><div class="cs-kpi-val">±' + esc(fmtRs(moveRs, 0)) + '</div><div class="cs-kpi-sub">₹10 move = ' + esc(fmtRs(per10, 0)) + "</div></div>" +
      '</div><p class="mut" style="font-size:11.5px;margin:6px 0 0">Educational sizing calculator only. Actual SPAN/ELM margins are set daily by NCDEX Clearing Corporation (NCCL) and vary by contract and volatility.</p></div>';

    // Unit Converter & Global Parity Table
    h += '<div class="cs-panel"><div class="cs-sec-lbl">Live Unit Converter &amp; Export Parity (USD/INR ₹' + esc(fmtN(usdinr, 2)) + ")</div>" +
      '<div class="cs-kpis" style="margin-bottom:10px">' +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">' + esc(c.name) + ' / Quintal</div><div class="cs-kpi-val">' + esc(fmtRs(perMtInr / 10, 0)) + "</div></div>" +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">' + esc(c.name) + ' / kg</div><div class="cs-kpi-val">' + esc(fmtRs(perMtInr / 1000, 2)) + "</div></div>" +
      '<div class="cs-kpi" style="background:var(--bg)"><div class="cs-kpi-lbl">' + esc(c.name) + ' / Metric Ton</div><div class="cs-kpi-val">' + esc(fmtRs(perMtInr, 0)) + '</div><div class="cs-kpi-sub">≈ $' + fmtN(perMtUsd, 0) + " USD / MT</div></div>" +
      "</div>" +
      '<div class="cs-tw"><table><thead><tr><th>Commodity</th><th>₹/kg</th><th>₹/qtl</th><th>₹/MT</th><th>USD/MT</th></tr></thead><tbody>' +
      items.map(function (it) {
        var mtInr = it.unit.indexOf("/kg") > -1 ? it.price * 1000 : it.price * 10;
        return "<tr><td><strong>" + esc(it.name) + "</strong></td><td>" + esc(fmtN(mtInr / 1000, 2)) + "</td><td>" + esc(fmtN(mtInr / 10, 0)) + "</td><td>" + esc(fmtN(mtInr, 0)) + "</td><td>$" + esc(fmtN(mtInr / usdinr, 0)) + "</td></tr>";
      }).join("") + "</tbody></table></div></div></div>";
    return h;
  }

  function renderFooter() {
    return '<div class="cs-cta">' +
      '<div><strong>Want daily NCDEX market snapshots &amp; wealth updates?</strong><div class="mut" style="font-size:13px">Join our Telegram channel, connect on WhatsApp, or book a goal-based portfolio consultation.</div></div>' +
      '<div class="cs-cta-btns">' +
      '<a class="cs-btn cs-btn-pri" href="https://t.me/saharewealth" target="_blank" rel="noopener noreferrer">Telegram Channel</a>' +
      '<a class="cs-btn" href="https://wa.me/917264929001" target="_blank" rel="noopener noreferrer">WhatsApp Us</a>' +
      '<a class="cs-btn" href="' + SITE + '/appointment/">Free Consultation</a>' +
      "</div></div>" +
      '<div class="cs-disc">Data source: Official NCDEX end-of-day bhavcopy via Sahare Wealth public data pipeline. Prices are settlement/close rates and may differ from live intraday exchange quotes. ' +
      "Related tools: <a href=\"" + SITE + "/indices/\">Indian Indices</a> · <a href=\"" + SITE + "/global-market/\">Global Markets</a> · <a href=\"" + SITE + "/gold/\">World Gold Council Data</a>. " +
      "<strong>Disclaimer:</strong> Sahare Wealth is an AMFI-registered Mutual Fund Distributor (ARN-151469). This public page is strictly for informational and educational purposes — it contains no buy/sell signals, trading calls, or investment advice.</div>";
  }

  // ---------- Main Render ----------
  function render() {
    if (!state.idx) return;
    var body = "";
    if (state.tab === "overview") body = renderOverview();
    else if (state.tab === "deep-dive") body = renderDeepDive();
    else if (state.tab === "analytics") body = renderAnalytics();
    else if (state.tab === "expiry") body = renderExpiry();
    else if (state.tab === "calculators") body = renderCalculators();

    root.innerHTML = renderHeader() + renderIndices() + renderTabs() + body + renderFooter();
    if (state.tab === "deep-dive" && state.details[state.selectedSlug]) mountMainChart();
    bindEvents();
  }

  function bindEvents() {
    root.querySelectorAll("[data-tab]").forEach(function (b) {
      b.onclick = function () { state.tab = b.getAttribute("data-tab"); writeHash(); render(); };
    });
    root.querySelectorAll("[data-open]").forEach(function (el) {
      el.onclick = function () {
        state.selectedSlug = el.getAttribute("data-open");
        state.tab = "deep-dive";
        writeHash(); render();
        root.scrollIntoView({ behavior: "smooth", block: "start" });
      };
    });
    root.querySelectorAll("[data-select]").forEach(function (b) {
      b.onclick = function () { state.selectedSlug = b.getAttribute("data-select"); writeHash(); render(); };
    });
    root.querySelectorAll("[data-cat]").forEach(function (b) {
      b.onclick = function () { state.cat = b.getAttribute("data-cat"); render(); };
    });
    root.querySelectorAll("[data-view]").forEach(function (b) {
      b.onclick = function () { state.view = b.getAttribute("data-view"); render(); };
    });
    root.querySelectorAll("[data-sort]").forEach(function (th) {
      th.onclick = function () {
        var k = th.getAttribute("data-sort");
        if (state.sort.k === k) state.sort.d = -state.sort.d;
        else { state.sort.k = k; state.sort.d = (k === "name" || k === "daysToActiveExp") ? 1 : -1; }
        render();
      };
    });
    root.querySelectorAll("[data-rng]").forEach(function (b) {
      b.onclick = function () { state.chartRange = Number(b.getAttribute("data-rng")); render(); };
    });

    var qEl = root.querySelector("#cs-q");
    if (qEl) {
      qEl.oninput = function () {
        var pos = qEl.selectionStart;
        state.q = qEl.value;
        render();
        var nq = root.querySelector("#cs-q");
        if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) {} }
      };
    }

    var s20 = root.querySelector("#cs-sma20");
    if (s20) s20.onchange = function () { state.showSma20 = s20.checked; mountMainChart(); };
    var s50 = root.querySelector("#cs-sma50");
    if (s50) s50.onchange = function () { state.showSma50 = s50.checked; mountMainChart(); };
    var sSp = root.querySelector("#cs-spot");
    if (sSp) sSp.onchange = function () { state.showSpot = sSp.checked; mountMainChart(); };

    var ec = root.querySelector("#cs-exp-c");
    if (ec) ec.onchange = function () { state.expCommodity = ec.value; render(); };
    var em = root.querySelector("#cs-exp-m");
    if (em) em.onchange = function () { state.expMonth = em.value; render(); };

    var cSlug = root.querySelector("#cs-cc-slug");
    if (cSlug) cSlug.onchange = function () { state.calcSlug = cSlug.value; render(); };
    var cLots = root.querySelector("#cs-cc-lots");
    if (cLots) cLots.oninput = function () { state.calcLots = Math.max(1, Number(cLots.value) || 1); render(); };
    var cMgn = root.querySelector("#cs-cc-mgn");
    if (cMgn) cMgn.oninput = function () { state.calcMarginPct = Math.max(0.5, Number(cMgn.value) || 1); render(); };
    var cMv = root.querySelector("#cs-cc-mv");
    if (cMv) cMv.oninput = function () { state.calcMovePct = Math.max(0.1, Number(cMv.value) || 1); render(); };

    root.querySelectorAll("[data-act]").forEach(function (b) {
      b.onclick = function () {
        var act = b.getAttribute("data-act");
        if (act === "theme") {
          state.dark = !state.dark;
          root.classList.toggle("cs-dark", state.dark);
          try { localStorage.setItem("csnap_dark", state.dark ? "1" : "0"); } catch (e) {}
          render();
        } else if (act === "print") {
          window.print();
        } else if (act === "dl-snap") {
          var rows = [["Name", "Symbol", "Category", "Delivery Centre", "Unit", "Close", "1D %", "Spot", "Basis %", "1W %", "1M %", "3M %", "YTD %", "1Y %", "52W Low", "52W High", "OI", "Volume", "Turnover Rs", "Active Expiry"]];
          (state.idx.commodities || []).forEach(function (c) {
            rows.push([c.name, c.sym, c.category, c.deliveryCentre, c.unit, c.price, c.chgPct, c.spotPrice, c.basisPct, c.ret1w, c.ret1m, c.ret3m, c.ytdPct, c.ret1y, c.low52w, c.high52w, c.totalOi, c.volume, c.turnoverRs, c.activeExp]);
          });
          dlFile("ncdex-snapshot-" + state.idx.tradeDate + ".csv", toCsv(rows), "text/csv;charset=utf-8");
        } else if (act === "dl-hist") {
          var d = state.details[b.getAttribute("data-slug")];
          if (!d || !d.history) return;
          var hr = [["Date", "Open", "High", "Low", "Close", "OI", "Volume", "Contract Expiry"]];
          d.history.forEach(function (r) { hr.push(r); });
          dlFile(d.slug + "-ncdex-history.csv", toCsv(hr), "text/csv;charset=utf-8");
        } else if (act === "dl-exp-csv") {
          var er = [["Commodity", "Symbol", "Delivery Centre", "Expiry", "Days Left", "OI", "Status"]];
          (state.idx.expiries || []).forEach(function (e) {
            er.push([e.name, e.sym, e.deliveryCentre, e.exp, e.daysToExp, e.oi, e.isActive ? "Active" : "Listed"]);
          });
          dlFile("ncdex-expiry-calendar-" + state.idx.tradeDate + ".csv", toCsv(er), "text/csv;charset=utf-8");
        } else if (act === "dl-exp-ics") {
          var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Sahare Wealth//NCDEX Expiry Calendar//EN"];
          (state.idx.expiries || []).forEach(function (e) {
            var dt = String(e.exp).replace(/-/g, "");
            lines.push("BEGIN:VEVENT", "UID:" + (e.sym || e.slug) + "-" + dt + "@advisor4u.in", "DTSTART;VALUE=DATE:" + dt, "SUMMARY:NCDEX Expiry: " + e.name + " (" + (e.sym || "") + ")", "DESCRIPTION:Delivery centre: " + (e.deliveryCentre || "NCDEX") + " | Source: Sahare Wealth / advisor4u.in", "END:VEVENT");
          });
          lines.push("END:VCALENDAR");
          dlFile("ncdex-expiry-calendar.ics", lines.join("\r\n"), "text/calendar;charset=utf-8");
        }
      };
    });
  }

  // ---------- Boot ----------
  fetch(BASE + "index.json?ts=" + Math.floor(Date.now() / 600000))
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (idx) {
      state.idx = idx;
      if (idx.commodities && idx.commodities.length) {
        state.selectedSlug = idx.commodities[0].slug;
        state.calcSlug = idx.commodities[0].slug;
      }
      readHash();
      render();
    })
    .catch(function () {
      root.innerHTML = '<div class="cs-empty"><strong>Data is temporarily unavailable.</strong><div class="mut" style="margin-top:6px">Please refresh in a few moments.</div></div>';
    });
})();
