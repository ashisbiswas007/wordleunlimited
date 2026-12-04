(function () {
  "use strict";
  var KEY = "wu_settings";
  var btn = document.getElementById("themeBtn");
  // The header's menu button, plus the one in the game's bar, which is the only
  // bar a phone shows on a game page (site.css hides the header there).
  var menus = Array.prototype.slice.call(document.querySelectorAll("#menuBtn,[data-nav-open]"));
  var menu = menus[0];
  var panel = document.getElementById("navPanel");
  var scrim = document.getElementById("navScrim");
  var nav = document.querySelector(".topnav nav");

  function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function write(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} }
  function system() {
    return window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function resolved() {
    var t = read().theme || "system";
    return t === "system" ? system() : t;
  }
  function apply() {
    document.documentElement.setAttribute("data-theme", resolved());
    if (btn) btn.setAttribute("aria-pressed", resolved() === "dark" ? "true" : "false");
  }

  apply();

  if (btn) {
    btn.addEventListener("click", function () {
      var s = read();
      s.theme = resolved() === "dark" ? "light" : "dark";
      write(s);
      apply();
      if (window.WU && window.WU.settings) {
        window.WU.settings.theme = s.theme;
        if (window.WU.applyTheme) window.WU.applyTheme();
      }
    });
  }

  if (menu && panel && scrim && nav) {
    panel.innerHTML =
      '<div class="navpanel-top"><span class="navpanel-title">Menu</span>' +
      '<button class="navbtn" id="navClose" aria-label="Close">' +
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>' +
      '<nav class="navpanel-links">' + nav.innerHTML.replace(/<button[\s\S]*?<\/button>/g, "") +
      [["/topics/", "Topics"], ["/about/", "About"], ["/privacy-policy/", "Privacy Policy"],
        ["/disclaimer/", "Disclaimer"]]
        // A topic page's header already links Topics; listing it twice read as a bug.
        .filter(function (l) { return !nav.querySelector('a[href="' + l[0] + '"]'); })
        .map(function (l) { return '<a href="' + l[0] + '">' + l[1] + "</a>"; }).join("") +
      "</nav>";

    var open = function (on) {
      panel.hidden = !on;
      scrim.hidden = !on;
      menus.forEach(function (m) { m.setAttribute("aria-expanded", on ? "true" : "false"); });
      document.body.style.overflow = on ? "hidden" : "";
      if (on) requestAnimationFrame(function () { panel.classList.add("open"); scrim.classList.add("open"); });
      else { panel.classList.remove("open"); scrim.classList.remove("open"); }
    };
    menus.forEach(function (m) { m.addEventListener("click", function () { open(panel.hidden); }); });
    scrim.addEventListener("click", function () { open(false); });
    panel.addEventListener("click", function (e) {
      if (e.target.closest("#navClose") || e.target.closest("a")) open(false);
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !panel.hidden) open(false); });
  }
})();
