/* Privacy-friendly visit counting with GoatCounter. No cookies or browser storage are written. */
(function () {
  "use strict";
  try {
    // TODO: Replace ANALYTICS_SITE_ID_TODO with the GoatCounter account name only
    // (the subdomain in https://ACCOUNT.goatcounter.com), then bump ?v= in index.html.
    // Until then, analytics is completely disabled.
    var ANALYTICS_SITE_ID = "ANALYTICS_SITE_ID_TODO";

    if (location.hostname !== "www.thenutfriends.com" && location.hostname !== "thenutfriends.com") return;
    if (ANALYTICS_SITE_ID === "ANALYTICS_SITE_ID_TODO") return;
    if (!/^[a-z0-9][a-z0-9-]{1,49}$/.test(ANALYTICS_SITE_ID)) return;
    if (window.__nutAnalyticsStarted) return;
    window.__nutAnalyticsStarted = true;

    var ready = false;
    var timer = null;
    var lastPath = null;

    function currentPath() {
      var hash = location.hash;
      if (!hash || hash === "#") hash = "#home";
      var team = "";
      if (hash.split("/")[0] === "#franchise") {
        var id = new URLSearchParams(location.search).get("team");
        if (id && /^[0-9]+$/.test(id)) team = "?team=" + id;
      }
      return "/" + team + hash;
    }

    function referrerOrigin() {
      try {
        return document.referrer ? new URL(document.referrer).origin + "/" : "";
      } catch (_) {
        return "";
      }
    }

    function flush() {
      timer = null;
      try {
        if (!ready || !window.goatcounter || typeof window.goatcounter.count !== "function") return;
        if (document.visibilityState === "prerender" || document.visibilityState === "hidden") return;
        var path = currentPath();
        if (path === lastPath) return;
        lastPath = path;
        window.goatcounter.count({ path: path });
      } catch (_) {}
    }

    function schedule() {
      try {
        if (!ready || timer !== null) return;
        // Combine popstate/hashchange and let the router finish rewriting the URL.
        timer = window.setTimeout(flush, 0);
      } catch (_) {}
    }

    ["pushState", "replaceState"].forEach(function (method) {
      var original = history[method];
      if (typeof original !== "function") return;
      history[method] = function () {
        var result = original.apply(this, arguments);
        schedule();
        return result;
      };
    });
    window.addEventListener("hashchange", schedule);
    window.addEventListener("popstate", schedule);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") schedule();
    });

    var script = document.createElement("script");
    script.async = true;
    script.src = "https://gc.zgo.at/count.js";
    script.setAttribute("data-goatcounter", "https://" + ANALYTICS_SITE_ID + ".goatcounter.com/count");
    script.setAttribute("data-goatcounter-settings", JSON.stringify({ no_onload: true, no_events: true }));
    script.onload = function () {
      try {
        var gc = window.goatcounter;
        if (!gc || typeof gc.count !== "function" || typeof gc.get_data !== "function") return;
        var getData = gc.get_data;
        // Send only the referring site's origin and no arbitrary query parameters.
        gc.get_data = function (vars) {
          var data = getData.call(this, vars);
          data.q = "";
          data.r = referrerOrigin();
          return data;
        };
        ready = true;
        schedule();
      } catch (_) {}
    };
    script.onerror = function () { ready = false; };
    (document.head || document.documentElement).appendChild(script);
  } catch (_) {}
})();
