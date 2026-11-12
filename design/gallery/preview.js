/* Gallery preview runtime: theme handling + tiny chrome.
 * Works standalone (each component page) and inside the index via postMessage,
 * because file:// iframes are opaque origins (no direct DOM access). */
(function () {
  var doc = document.documentElement;

  function stored() {
    try { return localStorage.getItem("pc-theme"); } catch (e) { return null; }
  }
  function store(theme) {
    try { localStorage.setItem("pc-theme", theme); } catch (e) {}
  }

  function apply(theme) {
    doc.setAttribute("data-theme", theme === "light" ? "light" : "dark");
    var btn = document.querySelector("[data-theme-toggle]");
    if (btn) btn.textContent = theme === "light" ? "◐ Dark" : "◑ Light";
  }

  function current() {
    return doc.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  var params = new URLSearchParams(location.search);
  apply(params.get("theme") || stored() || "dark");

  // Broadcast from index → component iframes.
  window.addEventListener("message", function (ev) {
    if (ev.data && ev.data.type === "pc-theme") apply(ev.data.theme);
  });

  window.pcTheme = {
    toggle: function () {
      var next = current() === "light" ? "dark" : "light";
      apply(next);
      store(next);
      document.querySelectorAll("iframe").forEach(function (f) {
        if (f.contentWindow) {
          f.contentWindow.postMessage({ type: "pc-theme", theme: next }, "*");
        }
      });
    },
  };

  document.addEventListener("DOMContentLoaded", function () {
    var btn = document.querySelector("[data-theme-toggle]");
    if (btn) {
      btn.addEventListener("click", window.pcTheme.toggle);
      apply(current());
    }
    // Component pages inherit the index's theme on load.
    if (window.parent !== window) {
      try {
        window.parent.postMessage({ type: "pc-theme-request" }, "*");
      } catch (e) {}
    }
  });

  // Index answers late-loading iframes.
  window.addEventListener("message", function (ev) {
    if (ev.data && ev.data.type === "pc-theme-request" && ev.source) {
      ev.source.postMessage({ type: "pc-theme", theme: current() }, "*");
    }
  });

  // A "name=value;name=value" list of attributes, a "style.left" name a style property.
  function readGeometry(el, name) {
    return name.indexOf("style.") === 0 ? el.style[name.slice(6)] : el.getAttribute(name);
  }
  function writeGeometry(el, name, value) {
    if (name.indexOf("style.") === 0) el.style[name.slice(6)] = value;
    else el.setAttribute(name, value);
  }

  // Financials chart rules (rect[data-rule-row]): TradingView's 1px rule box centred on the row,
  // each edge snapped half up to a device pixel, as the app's snapRuleBox. The pages hold the
  // rows for a pixel ratio of 1; this redraws them for the window's (39.5 to 40.5 at 2), again
  // whenever the ratio changes.
  // Specimens copied from the app at both ratios (data-r2): the app lays a chart out again at
  // each ratio (its layout units are a 64th of a device pixel and its edges snap to device
  // pixels), so their bars, connectors, hatches and labels carry the app's attributes at a ratio
  // of 2. They apply at 2; any other ratio keeps the page's, a ratio of 1's.
  function snapChartRules() {
    var ratio = window.devicePixelRatio || 1;
    var snap = function (value) {
      return Math.round(value * ratio) / ratio;
    };
    document.querySelectorAll("rect[data-rule-row]").forEach(function (rect) {
      var row = Number(rect.getAttribute("data-rule-row"));
      var top = snap(row - 0.5);
      rect.setAttribute("y", String(top));
      rect.setAttribute("height", String(snap(row + 0.5) - top));
    });
    document.querySelectorAll("[data-r2]").forEach(function (el) {
      var pairs = el
        .getAttribute("data-r2")
        .split(";")
        .map(function (pair) {
          var at = pair.indexOf("=");
          return [pair.slice(0, at), pair.slice(at + 1)];
        });
      if (!el.pcRatioOne) {
        el.pcRatioOne = pairs.map(function (pair) {
          return [pair[0], readGeometry(el, pair[0])];
        });
      }
      (ratio === 2 ? pairs : el.pcRatioOne).forEach(function (pair) {
        writeGeometry(el, pair[0], pair[1]);
      });
    });
    placeChartLabels();
    window
      .matchMedia("(resolution: " + ratio + "dppx)")
      .addEventListener("change", snapChartRules, { once: true });
  }

  // Financials chart labels (text[data-label-top]): TradingView's labels are HTML line boxes,
  // 16px on a card and 17px on a large chart (--pc-fin-label-line). Each label's baseline sits its
  // box's top plus the offset an HTML line box with the label's font measures at the window's
  // ratio, as the app's useLabelBaseline: 12 and 13 at ratios 1 and 2 on macOS. The pages hold
  // those ratio-1 baselines; this sets them for the window's font and ratio.
  function measureLabelBaseline(text, style, line) {
    var probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;top:0;left:0;margin:0;padding:0;border:0;visibility:hidden;white-space:nowrap";
    probe.style.fontFamily = style.fontFamily;
    probe.style.fontSize = style.fontSize;
    probe.style.fontWeight = style.fontWeight;
    probe.style.lineHeight = line + "px";
    probe.textContent = text.textContent || "0";
    var marker = document.createElement("span");
    marker.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
    probe.appendChild(marker);
    document.body.appendChild(probe);
    var offset = marker.getBoundingClientRect().top - probe.getBoundingClientRect().top;
    probe.remove();
    return offset;
  }
  function placeChartLabels() {
    var offsets = {};
    document.querySelectorAll("text[data-label-top]").forEach(function (text) {
      var style = getComputedStyle(text);
      var line = parseFloat(style.getPropertyValue("--pc-fin-label-line")) || 16;
      var key = [style.fontFamily, style.fontSize, style.fontWeight, line].join("|");
      if (!(key in offsets)) offsets[key] = measureLabelBaseline(text, style, line);
      var top = Number(text.getAttribute("data-label-top"));
      text.setAttribute("y", String(Math.round((top + offsets[key]) * 100) / 100));
    });
  }
  document.addEventListener("DOMContentLoaded", snapChartRules);
  if (document.fonts) document.fonts.ready.then(placeChartLabels);

  // Financials Holdings (.pc-fin-dtable.is-holdings): the frozen column's seam once the table has
  // scrolled 5px, as the app's FundHoldingsTable. A specimen with data-scroll-left opens scrolled.
  document.addEventListener("DOMContentLoaded", function () {
    document.querySelectorAll(".pc-fin-dtable.is-holdings").forEach(function (table) {
      var left = Number(table.getAttribute("data-scroll-left") || 0);
      if (left > 0) table.scrollLeft = left;
      table.addEventListener("scroll", function () {
        table.classList.toggle("is-scrolled", table.scrollLeft >= 5);
      });
    });
  });
})();
