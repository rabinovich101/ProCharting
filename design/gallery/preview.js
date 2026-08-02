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
})();
