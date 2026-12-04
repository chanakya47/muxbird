// Muxbird site: plain JavaScript, no libraries, no network. Everything works without it (you just see the final
// state of each mock-up); this adds the menu, install tabs, copy buttons, the demo dialog, scroll fade-ins, the
// animated scenes, the clickable mini-demo, the keyboard tour and the docs filter.
(function () {
  "use strict";
  var root = document.documentElement;
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  root.classList.add("js");
  if (!reduce && "IntersectionObserver" in window) root.classList.add("motion");
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // ---------- menu button (narrow screens) ----------
  var btn = $(".menu-btn"), nav = $("#nav");
  if (btn && nav) {
    var closeMenu = function () { nav.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); };
    btn.addEventListener("click", function () { btn.setAttribute("aria-expanded", String(nav.classList.toggle("open"))); });
    nav.addEventListener("click", function (e) { if (e.target.closest("a")) closeMenu(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && nav.classList.contains("open")) { closeMenu(); btn.focus(); } });
  }

  // ---------- install tabs (arrow keys move between tabs) ----------
  $$("[data-tabs]").forEach(function (box) {
    var tabs = $$('[role="tab"]', box);
    function select(tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      });
      if (focus) tab.focus();
    }
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () { select(t, false); });
      t.addEventListener("keydown", function (e) {
        var j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
        if (j < 0) return;
        e.preventDefault();
        select(tabs[(j + tabs.length) % tabs.length], true);
      });
    });
  });

  // ---------- copy buttons ----------
  $$("[data-copy]").forEach(function (b) {
    b.addEventListener("click", function () {
      var done = function (ok) { b.textContent = ok ? "Copied" : "Press Ctrl+C"; setTimeout(function () { b.textContent = "Copy"; }, 1800); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function () { done(true); }, function () { done(false); });
      else done(false);
    });
  });

  // ---------- demo dialog ----------
  $$("[data-open]").forEach(function (b) {
    var d = document.getElementById(b.getAttribute("data-open"));
    if (!d || typeof d.showModal !== "function") { b.hidden = true; return; }
    b.addEventListener("click", function () { d.showModal(); });
    d.addEventListener("click", function (e) { if (e.target === d || e.target.hasAttribute("data-close")) d.close(); });
  });

  // ---------- scroll fade-in ----------
  if (root.classList.contains("motion")) {
    var rio = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add("in"); rio.unobserve(en.target); } });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    $$(".reveal, .cmd").forEach(function (el) { rio.observe(el); }); // .cmd: the install commands "type in" once
  }

  // ---------- scenes: one shared requestAnimationFrame clock ----------
  // A scene is an element with data-scene and data-t="ms,ms,…". When the clock passes the n-th time the element gets
  // the class "s<n>"; CSS draws every state. Elements inside it with data-at="n" are revealed / typed / counted at step n.
  // Playing: class "run". Off-screen or hovered (data-hover-pause): "paused". Reduced motion: "static" (a final frame).
  var scenes = [], typers = [], counters = [], raf = 0, last = 0;

  function Scene(el) {
    this.el = el;
    this.times = (el.getAttribute("data-t") || "").split(",").filter(Boolean).map(Number);
    this.loop = Number(el.getAttribute("data-loop")) || 0;
    this.stat = el.hasAttribute("data-static") ? Number(el.getAttribute("data-static")) : this.times.length;
    this.t = 0; this.i = 0; this.running = false; this.visible = false; this.hover = false; this.started = false;
  }
  function stepNodes(s, n) { return $$('[data-at="' + n + '"]', s.el); }
  function applyStep(s, n, instant) {
    s.el.classList.add("s" + n);
    stepNodes(s, n).forEach(function (node) {
      if (node.classList.contains("ty-w") || node.classList.contains("reveal-line")) node.classList.add("shown");
      if (node.getAttribute("data-type") != null) {
        if (instant) node.textContent = node.getAttribute("data-type");
        else typers.push({ el: node, text: node.getAttribute("data-type"), t: 0 });
      }
      if (node.getAttribute("data-count") != null) {
        var to = Number(node.getAttribute("data-count")), dec = Number(node.getAttribute("data-dec") || 0);
        if (instant) node.textContent = to.toFixed(dec);
        else counters.push({ el: node, to: to, dec: dec, t: 0 });
      }
    });
  }
  function clearScene(s) {
    var rm = [];
    for (var n = 1; n <= s.times.length; n++) rm.push("s" + n);
    rm.push("run", "static", "paused");
    rm.forEach(function (c) { s.el.classList.remove(c); });
    $$(".shown", s.el).forEach(function (e) { e.classList.remove("shown"); });
    typers = typers.filter(function (j) { return !s.el.contains(j.el); });
    counters = counters.filter(function (j) { return !s.el.contains(j.el); });
    $$(".ty", s.el).forEach(function (e) { e.textContent = ""; e.classList.remove("typing"); });
    $$("[data-count]", s.el).forEach(function (e) { e.textContent = (0).toFixed(Number(e.getAttribute("data-dec") || 0)); });
  }
  function start(s) {
    clearScene(s);
    void s.el.offsetWidth; // restart the CSS animations
    s.t = 0; s.i = 0; s.running = true; s.started = true;
    s.el.classList.add("run");
    if (!s.visible) s.el.classList.add("paused");
    kick();
  }
  function showFinal(s) {
    clearScene(s);
    s.el.classList.add("static");
    for (var n = 1; n <= s.stat; n++) applyStep(s, n, true);
    $$(".ty", s.el).forEach(function (e) { if (!e.textContent) e.textContent = e.getAttribute("data-type"); });
    $$(".ty-w, .reveal-line", s.el).forEach(function (e) { if (Number(e.getAttribute("data-at")) <= s.stat) e.classList.add("shown"); });
  }
  function setPaused(s) { s.el.classList.toggle("paused", !s.visible || s.hover); }

  function tick(now) {
    var dt = Math.min(now - last, 100);
    last = now;
    var active = false;
    scenes.forEach(function (s) {
      if (!s.running) return;
      active = true;
      if (!s.visible || s.hover) return;
      s.t += dt;
      while (s.i < s.times.length && s.t >= s.times[s.i]) applyStep(s, ++s.i, false);
      if (s.loop && s.t >= s.loop) start(s);
      else if (!s.loop && s.i >= s.times.length && !typers.some(function (j) { return s.el.contains(j.el); })) s.running = false;
    });
    typers = typers.filter(function (j) {
      var sc = scenes.filter(function (s) { return s.el.contains(j.el); })[0];
      if (sc && (!sc.visible || sc.hover)) return true;
      j.t += dt;
      var n = Math.min(j.text.length, Math.floor(j.t / 42));
      j.el.textContent = j.text.slice(0, n);
      j.el.classList.toggle("typing", n < j.text.length);
      return n < j.text.length;
    });
    counters = counters.filter(function (j) {
      j.t += dt;
      var p = Math.min(1, j.t / 1100), e = 1 - Math.pow(1 - p, 3);
      j.el.textContent = (j.to * e).toFixed(j.dec);
      return p < 1;
    });
    raf = (active || typers.length || counters.length) ? requestAnimationFrame(tick) : 0;
  }
  function kick() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } }

  $$("[data-scene]").forEach(function (el) { scenes.push(new Scene(el)); });
  if (reduce || !("IntersectionObserver" in window)) {
    scenes.forEach(showFinal);
  } else {
    var sio = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var s = scenes.filter(function (x) { return x.el === en.target; })[0];
        s.visible = en.isIntersecting;
        if (s.visible && !s.started) start(s);
        else setPaused(s);
        if (s.visible) kick();
      });
    }, { threshold: 0.3 });
    scenes.forEach(function (s) {
      sio.observe(s.el);
      if (s.el.hasAttribute("data-hover-pause")) {
        s.el.addEventListener("pointerenter", function () { s.hover = true; setPaused(s); });
        s.el.addEventListener("pointerleave", function () { s.hover = false; setPaused(s); kick(); });
      }
      $$("[data-replay]", s.el).forEach(function (b) { b.addEventListener("click", function () { s.visible = true; start(s); }); });
    });
  }

  // continuous CSS animations (the data-flow dots): run only while on screen
  $$("[data-anim]").forEach(function (el) {
    if (reduce || !("IntersectionObserver" in window)) return;
    el.classList.add("paused");
    new IntersectionObserver(function (en) { el.classList.toggle("paused", !en[0].isIntersecting); }, { threshold: 0.2 }).observe(el);
  });

  // ---------- clickable mini-demo ----------
  var dw = document.getElementById("demo-win");
  if (dw) {
    var dpanes = $$(".dm-pane", dw), dbtns = $$(".dm-ws", dw), dtitle = $("#dm-title"), dnav = $("#dm-nav");
    var go = function (name) {
      dpanes.forEach(function (p) { p.classList.toggle("on", p.getAttribute("data-pane") === name); });
      dbtns.forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-ws") === name)); });
      dtitle.textContent = "Muxbird — " + name;
    };
    var openNav = function () { dnav.classList.add("on"); var f = $("button", dnav); if (f) f.focus(); };
    var closeNav = function () { dnav.classList.remove("on"); dw.focus(); };
    dbtns.forEach(function (b) { b.addEventListener("click", function () { go(b.getAttribute("data-ws")); }); });
    $$("[data-go]", dnav).forEach(function (b) { b.addEventListener("click", function () { go(b.getAttribute("data-go")); closeNav(); }); });
    var dopen = $("#dm-open");
    if (dopen) dopen.addEventListener("click", openNav);
    // a real key listener, but only while the demo has focus (it never touches keys elsewhere on the page)
    dw.addEventListener("keydown", function (e) {
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "a") { e.preventDefault(); dnav.classList.contains("on") ? closeNav() : openNav(); }
      else if (e.key === "Escape" && dnav.classList.contains("on")) { e.preventDefault(); closeNav(); }
    });
  }

  // ---------- keyboard tour ----------
  var cap = document.getElementById("kt-cap");
  if (cap) {
    var show = function (k) {
      $$(".key.on").forEach(function (x) { x.classList.remove("on"); });
      k.classList.add("on");
      cap.innerHTML = "";
      var b = document.createElement("b"); b.textContent = k.getAttribute("data-keys") + " ";
      cap.appendChild(b); cap.appendChild(document.createTextNode("— " + k.getAttribute("data-cap")));
    };
    $$(".key").forEach(function (k) {
      k.addEventListener("mouseenter", function () { show(k); });
      k.addEventListener("focus", function () { show(k); });
      k.addEventListener("click", function () { show(k); });
    });
  }

  // ---------- docs: filter a table as you type ----------
  $$("input[data-filter]").forEach(function (inp) {
    var rows = $$(inp.getAttribute("data-filter") + " tbody tr");
    inp.addEventListener("input", function () {
      var q = inp.value.trim().toLowerCase();
      rows.forEach(function (r) { r.hidden = q !== "" && r.textContent.toLowerCase().indexOf(q) < 0; });
    });
  });
})();
