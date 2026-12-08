/* ==========================================================================
   FOLIO figure kit — zero-dependency vanilla JS for interactive essay figures.
   Exposes window.Folio with:
     scales      linear(), log(), logTicks()
     formatters  fmt.time(), fmt.money(), fmt.num(), fmt.pct(), fmt.ratio()
     motion      tween(), onVisible(), reducedMotion()
     controls    seg(), chips(), range(), toggle()
     charts      scatter()     — log/linear scatter, Pareto frontier, hatched "nobody
                                  reaches here" region, accent overlay that draws on
                 numberLine()  — one-axis strip: ghosts, target ring, "ours" dot, reach band
                 cube()        — rotating, draggable 3D canvas scatter (hero figure)
                 sieve()       — 3D hero for a filtering process: dots fall through gates
                 flow()        — box-and-arrow pipeline diagram with an accent path
     tooltip()   dark tooltip positioned over a chart
   Every chart reads colours from the CSS custom properties in folio.css.
   ========================================================================== */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- DOM helpers ---------- */
  function svgEl(tag, attrs, parent) {
    const n = document.createElementNS(NS, tag);
    if (attrs) for (const k in attrs) {
      if (attrs[k] == null) continue;
      if (k === "text") n.textContent = attrs[k];
      else if (k === "style" && typeof attrs[k] === "object") Object.assign(n.style, attrs[k]);
      else n.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(n);
    return n;
  }
  let uid = 0;
  const nextId = (p) => `${p}-${++uid}`;

  /* ---------- Scales ---------- */
  function linear([d0, d1], [r0, r1]) {
    const f = (v) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);
    f.invert = (p) => d0 + ((p - r0) / (r1 - r0)) * (d1 - d0);
    f.domain = [d0, d1]; f.range = [r0, r1];
    return f;
  }
  function log([d0, d1], [r0, r1]) {
    const a = Math.log10(d0), b = Math.log10(d1);
    const f = (v) => r0 + ((Math.log10(v) - a) / (b - a)) * (r1 - r0);
    f.invert = (p) => Math.pow(10, a + ((p - r0) / (r1 - r0)) * (b - a));
    f.domain = [d0, d1]; f.range = [r0, r1];
    return f;
  }
  /* one tick per decade between min and max */
  function logTicks(min, max, format) {
    const out = [];
    for (let e = Math.ceil(Math.log10(min) - 1e-9); e <= Math.floor(Math.log10(max) + 1e-9); e++) {
      const v = Math.pow(10, e);
      out.push({ v, label: format ? format(v) : String(v) });
    }
    return out;
  }

  /* ---------- Formatters (thin spaces between number and unit, like the original) ---------- */
  const trim = (n) => {
    const s = n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2);
    return s.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
  };
  const fmt = {
    /* seconds -> "30 µs", "2 ms", "1.5 s", "4 min", "12 h" */
    time(s) {
      if (s < 1e-6) return `${trim(s * 1e9)} ns`;
      if (s < 1e-3) return `${trim(s * 1e6)} µs`;
      if (s < 1) return `${trim(s * 1e3)} ms`;
      if (s < 60) return `${trim(s)} s`;
      if (s < 3600) return `${trim(s / 60)} min`;
      return `${trim(s / 3600)} h`;
    },
    money(v) {
      if (v >= 1) return `$${trim(v)}`;
      const digits = Math.max(2, -Math.floor(Math.log10(v)) + 1);
      return `$${v.toFixed(digits).replace(/(\.\d*?[1-9])0+$/, "$1")}`;
    },
    num(v) { return v.toLocaleString("en-US", { maximumFractionDigits: 2 }); },
    pct(v) { return `${Math.round(v * 100)}%`; },
    /* ratio of ours/theirs where lower is better -> "16× faster" / "1.3× slower" / "same" */
    ratio(ours, theirs, better = "faster", worse = "slower", tol = 0.25) {
      const r = theirs / ours;
      if (Math.abs(r - 1) <= tol) return { text: "same", cls: "same" };
      if (r > 1) return { text: `${r >= 10 ? Math.round(r) : r.toFixed(1)}× ${better}`, cls: "good" };
      const q = 1 / r;
      return { text: `${q >= 10 ? Math.round(q) : q.toFixed(1)}× ${worse}`, cls: "bad" };
    },
  };

  /* ---------- Motion ---------- */
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  /* tween numbers (or arrays of numbers); returns a cancel fn */
  function tween(from, to, ms, onUpdate, ease = easeOutCubic) {
    const arr = Array.isArray(from);
    const a = arr ? from : [from], b = arr ? to : [to];
    if (reducedMotion() || ms <= 0) { onUpdate(arr ? b : b[0]); return () => {}; }
    let raf = 0; const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms), e = ease(t);
      const v = a.map((x, i) => x + (b[i] - x) * e);
      onUpdate(arr ? v : v[0]);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }
  /* run cb once when el scrolls into view (used to trigger draw-on animations) */
  function onVisible(el, cb, threshold = 0.35) {
    if (!("IntersectionObserver" in window)) { cb(); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { io.disconnect(); cb(); }
    }, { threshold });
    io.observe(el);
  }

  /* ---------- Controls ---------- */
  /* segmented control / chips: buttons with data-value inside root; one pressed at a time */
  function seg(root, onChange) {
    const buttons = [...root.querySelectorAll("button")];
    const api = {
      get value() { const b = buttons.find((x) => x.getAttribute("aria-pressed") === "true"); return b && b.dataset.value; },
      set(value, silent) {
        buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === String(value))));
        if (!silent && onChange) onChange(String(value));
      },
    };
    buttons.forEach((b) => b.addEventListener("click", () => api.set(b.dataset.value)));
    return api;
  }
  const chips = seg;
  /* range: keeps the accent fill (--fill) in sync with the thumb */
  function range(input, onChange) {
    const sync = () => {
      const min = +input.min || 0, max = +input.max || 100;
      input.style.setProperty("--fill", `${((+input.value - min) / (max - min)) * 100}%`);
    };
    input.addEventListener("input", () => { sync(); onChange && onChange(+input.value); });
    sync();
    return { get value() { return +input.value; }, set(v) { input.value = v; sync(); onChange && onChange(+v); } };
  }
  /* pill toggle: flips aria-pressed and swaps label text between data-off / data-on */
  function toggle(btn, onChange) {
    const label = btn.querySelector("[data-label]") || btn;
    btn.addEventListener("click", () => {
      const on = btn.getAttribute("aria-pressed") !== "true";
      btn.setAttribute("aria-pressed", String(on));
      if (btn.dataset.on && btn.dataset.off) label.textContent = on ? btn.dataset.on : btn.dataset.off;
      onChange && onChange(on);
    });
    return { get on() { return btn.getAttribute("aria-pressed") === "true"; } };
  }

  /* ---------- Tooltip ---------- */
  function tooltip(container) {
    const tip = document.createElement("div");
    tip.className = "tooltip"; tip.setAttribute("role", "status");
    container.appendChild(tip);
    return {
      /* x,y in container pixels (top-centre of the mark) */
      show(x, y, html) { tip.innerHTML = html; tip.style.left = `${x}px`; tip.style.top = `${y}px`; tip.classList.add("on"); },
      hide() { tip.classList.remove("on"); },
    };
  }
  /* svg user units -> container pixels */
  function toPx(svg, container, x, y) {
    const sr = svg.getBoundingClientRect(), cr = container.getBoundingClientRect();
    const vb = svg.viewBox.baseVal, k = sr.width / vb.width;
    return { x: sr.left - cr.left + x * k, y: sr.top - cr.top + y * k };
  }

  /* ---------- Shared axis drawing ---------- */
  function makeScale(axis, r0, r1) { return (axis.log ? log : linear)(axis.domain, [r0, r1]); }

  /* ---------- Marks ---------- */
  function mark(g, p, x, y, opts = {}) {
    const dim = !!p.dim;
    const fill = dim ? "var(--panel)" : p.color || "var(--dot)";
    const stroke = dim ? "var(--dim)" : "var(--panel)";
    const sw = dim ? 1.4 : 1.5;
    if (p.shape === "square") {
      const s = opts.size || 8.1;
      return svgEl("rect", { x: x - s / 2, y: y - s / 2, width: s, height: s, rx: 1, fill, stroke, "stroke-width": sw, class: "mark" }, g);
    }
    return svgEl("circle", { cx: x, cy: y, r: opts.r || 4.5, fill, stroke, "stroke-width": sw, class: "mark" }, g);
  }
  function label(g, text, x, y, pos = "right", cls = "point-label", style) {
    const o = { right: [10, 4, "start"], left: [-10, 4, "end"], top: [0, -10, "middle"], bottom: [0, 17, "middle"] }[pos] || [10, 4, "start"];
    return svgEl("text", { x: x + o[0], y: y + o[1], "text-anchor": o[2], class: cls, style, text }, g);
  }

  /* staircase frontier through Pareto-optimal points (lower-left is better on both axes) */
  function paretoSteps(pts) {
    const s = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
    const out = []; let best = Infinity;
    for (const p of s) if (p.y < best) { out.push(p); best = p.y; }
    return out; // in data space
  }
  /* screen-space staircase: drop at each x to its y, then run right to the next x */
  function stepPath(steps, sx, sy, top, right) {
    if (!steps.length) return "";
    let d = `M ${sx(steps[0].x)} ${top}`;
    steps.forEach((p, i) => {
      d += ` L ${sx(p.x)} ${sy(p.y)}`;
      const nx = i < steps.length - 1 ? sx(steps[i + 1].x) : right;
      d += ` L ${nx} ${sy(p.y)}`;
    });
    return d;
  }
  const regionPath = (stair, left, top, right, bottom) =>
    `M ${left} ${top} ${stair.replace(/^M/, "L")} L ${right} ${bottom} L ${left} ${bottom} Z`;

  /* ==========================================================================
     scatter(container, opts)
     opts = {
       width: 1040, height: 560, margin: {l:64, r:14, t:14, b:44},
       x: { domain:[min,max], log:true, ticks:[{v,label}], title:"read latency →" },
       y: { domain:[min,max], log:true, ticks:[{v,label}], title:"↑ $ per GB-month" },
       points: [{ id, label, x, y, shape:"circle"|"square", pos:"right"|"left"|"top"|"bottom",
                  dim:false, color, tip:"<b>Name</b><br><span class=mono>…</span>" }],
       frontier: true,                 // staircase + hatch "nobody reaches here"
       emptyLabel: "No product here",  // italic serif label inside the hatch
       overlay: null | { points:[{label,x,y,pos}], area:true },  // the accent "ours" path
       ariaLabel: "…",
     }
     returns { update(partialOpts), svg }
     ========================================================================== */
  function scatter(container, opts) {
    let o = Object.assign({ width: 1040, height: 560, margin: { l: 64, r: 14, t: 14, b: 44 }, frontier: true, emptyLabel: null, overlay: null }, opts);
    container.classList.add("chart");
    const svg = svgEl("svg", { viewBox: `0 0 ${o.width} ${o.height}`, width: o.width, height: o.height, role: "img", "aria-label": o.ariaLabel || "" }, container);
    const tip = tooltip(container);
    const hatchId = nextId("hatch"), clipId = nextId("clip");
    let frontierPath, hatchPath, overlayG, pointsG, emptyText, lastOverlayKey = null;

    function build() {
      svg.textContent = "";
      svg.setAttribute("viewBox", `0 0 ${o.width} ${o.height}`);
      svg.setAttribute("width", o.width); svg.setAttribute("height", o.height);
      const { l, r, t, b } = o.margin;
      const L = l, R = o.width - r, T = t, B = o.height - b;
      const sx = makeScale(o.x, L, R), sy = makeScale(o.y, B, T);
      const small = o.width < 560; // phone: thin the ticks, label only points marked keep:true
      const thin = (ticks) => (small ? (ticks || []).filter((_, i, a) => i % 2 === 0 || i === a.length - 1) : ticks || []);
      const defs = svgEl("defs", null, svg);
      const pat = svgEl("pattern", { id: hatchId, patternUnits: "userSpaceOnUse", width: 7, height: 7, patternTransform: "rotate(45)" }, defs);
      svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 7, stroke: "var(--hatch)", "stroke-width": 1.3 }, pat);
      svgEl("rect", { x: L, y: T, width: R - L, height: B - T }, svgEl("clipPath", { id: clipId }, defs));

      // grid + ticks
      for (const tk of o.y.ticks || []) {
        const g = svgEl("g", null, svg), y = sy(tk.v);
        svgEl("line", { x1: L, x2: R, y1: y, y2: y, stroke: "var(--grid)" }, g);
        svgEl("text", { x: L - 8, y: y + 3.5, "text-anchor": "end", class: "tick", text: tk.label }, g);
      }
      for (const tk of thin(o.x.ticks)) {
        const g = svgEl("g", null, svg), x = sx(tk.v);
        svgEl("line", { x1: x, x2: x, y1: T, y2: B, stroke: "var(--grid)" }, g);
        svgEl("text", { x, y: B + 17, "text-anchor": "middle", class: "tick", text: tk.label }, g);
      }
      // axes
      svgEl("line", { x1: L, x2: R, y1: B, y2: B, stroke: "var(--axis)" }, svg);
      svgEl("line", { x1: L, x2: L, y1: T, y2: B, stroke: "var(--axis)" }, svg);
      if (o.x.title) svgEl("text", { x: R, y: o.height - 8, "text-anchor": "end", class: "axis-title", text: o.x.title }, svg);
      if (o.y.title) svgEl("text", { x: L + 8, y: T + 14, class: "axis-title", text: o.y.title }, svg);

      // frontier + hatch
      const live = o.points.filter((p) => !p.dim);
      const steps = paretoSteps(live);
      const stair = stepPath(steps, sx, sy, T, R);
      const clipG = svgEl("g", { "clip-path": `url(#${clipId})` }, svg);
      if (o.frontier && stair) {
        hatchPath = svgEl("path", { d: regionPath(stair, L, T, R, B), fill: `url(#${hatchId})`, class: "morph" }, clipG);
        frontierPath = svgEl("path", { d: stair, fill: "none", stroke: "var(--ink-2)", "stroke-width": 1.2, "stroke-linejoin": "round", class: "morph" }, clipG);
      }
      if (o.emptyLabel) emptyText = svgEl("text", { x: L + 16, y: B - 18, class: "empty-label", text: o.emptyLabel }, svg);

      // points
      pointsG = svgEl("g", null, svg);
      for (const p of o.points) {
        const g = svgEl("g", null, pointsG), x = sx(p.x), y = sy(p.y);
        mark(g, p, x, y);
        if (p.label && !p.dim && (!small || p.keep)) label(g, p.label, x, y, p.pos);
        const hit = svgEl("circle", { cx: x, cy: y, r: 12, fill: "transparent", style: { cursor: p.tip ? "pointer" : "default" } }, g);
        if (p.tip) {
          const show = () => { const q = toPx(svg, container, x, y - 6); tip.show(q.x, q.y, p.tip); };
          hit.addEventListener("pointerenter", show);
          hit.addEventListener("pointerleave", tip.hide);
          hit.addEventListener("focus", show); hit.addEventListener("blur", tip.hide);
          hit.setAttribute("tabindex", "0");
        }
      }

      // accent overlay ("ours"): gain area fades in, staircase draws on, markers pop in staggered
      overlayG = svgEl("g", null, svg);
      if (o.overlay) {
        const ov = o.overlay;
        const ourSteps = paretoSteps(ov.points.concat(live));
        const ourStair = stepPath(ourSteps, sx, sy, T, R);
        const animate = lastOverlayKey !== "on";
        if (ov.area !== false && o.frontier && stair) {
          // evenodd difference: (everything nobody reaches) minus (what we still can't reach) = what we add
          svgEl("path", {
            d: `${regionPath(stair, L, T, R, B)} ${regionPath(ourStair, L, T, R, B)}`,
            fill: "var(--accent)", "fill-opacity": 0.14, "fill-rule": "evenodd", class: animate ? "gain-in morph" : "morph", "clip-path": `url(#${clipId})`,
          }, overlayG);
        }
        svgEl("path", { d: ourStair, pathLength: 1, fill: "none", stroke: "var(--accent)", "stroke-width": 2.25, "stroke-linejoin": "round", class: animate ? "draw-on morph" : "morph", "clip-path": `url(#${clipId})` }, overlayG);
        ov.points.forEach((p, i) => {
          const g = svgEl("g", { class: animate ? "pop-in" : "", style: animate ? { animationDelay: `${150 + i * 180}ms` } : null }, overlayG);
          const x = sx(p.x), y = sy(p.y);
          svgEl("circle", { cx: x, cy: y, r: 5.5, fill: "var(--accent)", stroke: "var(--panel)", "stroke-width": 1.75 }, g);
          if (p.label) label(g, p.label, x, y, p.pos || "top", "point-label", { fill: "var(--accent-ink)", fontWeight: 600 });
        });
        lastOverlayKey = "on";
      } else lastOverlayKey = null;
    }
    build();
    // responsive: redraw in real pixels at the column's width so text never shrinks below its design size
    if (o.responsive && "ResizeObserver" in window) {
      const base = { w: o.width, h: o.height };
      new ResizeObserver(() => {
        const w = Math.round(container.clientWidth);
        if (!w) return;
        const nw = Math.min(base.w, Math.max(300, w));
        if (Math.abs(nw - o.width) < 4) return;
        o.width = nw; o.height = Math.round(base.h * Math.max(0.7, Math.min(1, nw / base.w + 0.25)));
        build();
      }).observe(container);
    }
    return {
      svg,
      update(next) {
        const hadOverlay = !!o.overlay;
        o = Object.assign({}, o, next);
        if (!hadOverlay) lastOverlayKey = null; // replay the draw-on when the overlay is switched on
        build();
      },
    };
  }

  /* ==========================================================================
     numberLine(container, opts) — the "knob row" strip
     opts = { width:520, height:82, domain:[min,max], log:true, ticks:[{v,label}],
              ghosts:[{v, shape}], target:{v,label}, ours:{v,label}, reach:[lo,hi] }
     returns { setOurs(v, label), setTarget(v, label), setReach([lo,hi]) }
     ========================================================================== */
  function numberLine(container, opts) {
    const o = Object.assign({ width: 520, height: 82, log: true }, opts);
    const svg = svgEl("svg", { viewBox: `0 0 ${o.width} ${o.height}`, width: o.width, height: o.height, "aria-hidden": "true" }, container);
    const sx = (o.log ? log : linear)(o.domain, [8, o.width - 8]);
    const Y = 34;
    for (const tk of o.ticks || []) {
      const g = svgEl("g", null, svg), x = sx(tk.v);
      svgEl("line", { x1: x, x2: x, y1: 25, y2: 43, stroke: "var(--grid)" }, g);
      svgEl("text", { x, y: 78, "text-anchor": "middle", class: "tick", text: tk.label }, g);
    }
    const reach = svgEl("rect", { y: 27, height: 14, rx: 7, fill: "var(--accent)", "fill-opacity": 0.1 }, svg);
    svgEl("line", { x1: 8, x2: o.width - 8, y1: Y, y2: Y, stroke: "var(--axis)" }, svg);
    for (const gp of o.ghosts || []) {
      const x = sx(gp.v);
      if (gp.shape === "square") svgEl("rect", { x: x - 2.88, y: Y - 2.9, width: 5.76, height: 5.76, rx: 1, fill: "#b4b6bc", stroke: "var(--panel)", "stroke-width": 1 }, svg);
      else svgEl("circle", { cx: x, cy: Y, r: 3.2, fill: "#b4b6bc", stroke: "var(--panel)", "stroke-width": 1 }, svg);
    }
    const tg = svgEl("g", null, svg);
    const tRing = svgEl("circle", { cy: Y, r: 7.5, fill: "none", stroke: "var(--ink)", "stroke-width": 1.5 }, tg);
    const tText = svgEl("text", { y: 56, "text-anchor": "middle", class: "value-label", style: { fill: "var(--ink-2)" } }, tg);
    const halo = svgEl("circle", { cy: Y, r: 12, fill: "var(--accent)", "fill-opacity": 0.1 }, svg);
    const dot = svgEl("circle", { cy: Y, r: 6, fill: "var(--accent)", stroke: "#fff", "stroke-width": 1.7 }, svg);
    const oText = svgEl("text", { y: 20, "text-anchor": "middle", class: "value-label", style: { fill: "var(--accent-ink)", fontWeight: 600 } }, svg);

    let oursX = null, cancel = () => {};
    const place = (x) => { [halo, dot].forEach((n) => n.setAttribute("cx", x)); oText.setAttribute("x", x); };
    const api = {
      setOurs(v, text) {
        const x = sx(v); oText.textContent = text ?? "";
        cancel();
        if (oursX == null) { place(x); oursX = x; return; }
        cancel = tween(oursX, x, 360, (cx) => { oursX = cx; place(cx); });
      },
      setTarget(v, text) {
        const show = v != null; tg.style.display = show ? "" : "none"; if (!show) return;
        const x = sx(v); tRing.setAttribute("cx", x); tText.setAttribute("x", x); tText.textContent = text ?? "";
      },
      setReach(r) {
        if (!r) { reach.setAttribute("width", 0); return; }
        const a = sx(r[0]) - 7, b = sx(r[1]) + 7; reach.setAttribute("x", a); reach.setAttribute("width", Math.max(0, b - a));
      },
    };
    if (o.reach) api.setReach(o.reach);
    api.setTarget(o.target ? o.target.v : null, o.target && o.target.label);
    if (o.ours) api.setOurs(o.ours.v, o.ours.label);
    return api;
  }

  /* ==========================================================================
     cube(canvas, opts) — rotating 3D scatter, ported from the reference hero.
     opts = {
       axes: [ {name, short, letter, range:[min,max], log:true, ticks:[{v,label}]},   // x (left-right)
               {...},                                                                 // y (vertical)
               {...} ],                                                               // z (depth)
       points: [{ label, x, y, z, color, hollow, showLabel }],
       ours:   [{ label, x, y, z }]   // drawn in accent when setOurs(true)
       box:    { x:[a,b], y:[a,b], z:[a,b] }  // optional dashed "target corner" box
     }
     returns { setOurs(bool), destroy() }
     ========================================================================== */
  function cube(canvas, opts) {
    const ctx = canvas.getContext("2d");
    const host = canvas.parentElement;
    const css = getComputedStyle(host);
    const SANS = css.getPropertyValue("--sans").trim() || "system-ui, sans-serif";
    const MONO = css.getPropertyValue("--mono").trim() || "ui-monospace, monospace";
    const SERIF = css.getPropertyValue("--serif").trim() || "Georgia, serif";
    const ACCENT = css.getPropertyValue("--accent").trim() || "#ff4a1c";
    const ACCENT_INK = css.getPropertyValue("--accent-ink").trim() || "#cf380b";
    const RM = reducedMotion();
    const axes = opts.axes;
    const norm = (v, ax) => {
      const [a, b] = ax.range;
      const t = ax.log ? (Math.log10(v) - Math.log10(a)) / (Math.log10(b) - Math.log10(a)) : (v - a) / (b - a);
      return t * 2 - 1;
    };
    let W = 0, H = 0;
    const resize = () => {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = r.width; H = r.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    let yaw = 0.7, pitch = 0.32, drag = null, oursAlpha = 0, oursOn = false, visible = true, raf = 0, last = performance.now();

    // perspective projection: yaw around vertical, pitch around horizontal, camera at distance 5
    const P = ([x, y, z]) => {
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const rz = -x * sy + z * cy;
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const depth = y * sp + rz * cp;
      const f = 5 / (5 - depth);
      const s = W < 560 ? Math.min(0.2 * W, 0.24 * H) : Math.min(0.25 * W, 0.27 * H);
      return { x: W / 2 + (x * cy + z * sy) * s * f, y: H / 2 - (y * cp - rz * sp) * s * f, z: depth, f };
    };
    const line = (a, b) => { const p = P(a), q = P(b); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); };
    const haloText = (text, x, y, color, align = "left", weight = 500) => {
      ctx.font = `${weight} 12px ${SANS}`; ctx.textAlign = align; ctx.lineWidth = 4; ctx.strokeStyle = "#ffffff";
      ctx.strokeText(text, x, y); ctx.fillStyle = color; ctx.fillText(text, x, y);
    };
    const faceDepth = (axis, side) => { const v = [0, 0, 0]; v[axis] = side; const rz = -v[0] * Math.sin(yaw) + v[2] * Math.cos(yaw); return v[1] * Math.sin(pitch) + rz * Math.cos(pitch); };

    function draw() {
      ctx.clearRect(0, 0, W, H);
      const small = W < 560;
      // 1) back faces only: faint fill + tick gridlines
      for (let a = 0; a < 3; a++) for (const side of [-1, 1]) {
        if (faceDepth(a, side) > -0.04) continue;
        const [u, w] = [0, 1, 2].filter((k) => k !== a);
        const pt = (pu, pw) => { const v = [0, 0, 0]; v[a] = side; v[u] = pu; v[w] = pw; return v; };
        const quad = [pt(-1, -1), pt(1, -1), pt(1, 1), pt(-1, 1)].map(P);
        ctx.beginPath(); quad.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath();
        ctx.fillStyle = "rgba(20,21,25,0.022)"; ctx.fill();
        ctx.strokeStyle = "rgba(20,21,25,0.07)"; ctx.lineWidth = 1;
        [u, w].forEach((k, i) => { for (const tk of axes[k].ticks || []) { const s = norm(tk.v, axes[k]); i === 0 ? line(pt(s, -1), pt(s, 1)) : line(pt(-1, s), pt(1, s)); } });
      }
      // 2) the 12 cube edges
      ctx.strokeStyle = "rgba(20,21,25,0.16)"; ctx.lineWidth = 1;
      for (let a = 0; a < 3; a++) for (const p of [-1, 1]) for (const q of [-1, 1]) {
        const [u, w] = [0, 1, 2].filter((k) => k !== a); const s = [0, 0, 0], e = [0, 0, 0];
        s[a] = -1; e[a] = 1; s[u] = e[u] = p; s[w] = e[w] = q; line(s, e);
      }
      // 3) optional dashed target box
      if (opts.box) {
        const bx = opts.box, X = bx.x.map((v) => norm(v, axes[0])), Y = bx.y.map((v) => norm(v, axes[1])), Z = bx.z.map((v) => norm(v, axes[2]));
        ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = "rgba(20,21,25,0.38)";
        for (const y of Y) for (const z of Z) line([X[0], y, z], [X[1], y, z]);
        for (const x of X) for (const z of Z) line([x, Y[0], z], [x, Y[1], z]);
        for (const x of X) for (const y of Y) line([x, y, Z[0]], [x, y, Z[1]]);
        ctx.restore();
      }
      // 4) axis labels on the outward-facing edge of each axis
      const c0 = P([0, 0, 0]);
      for (let a = 0; a < 3; a++) {
        const [u, w] = [0, 1, 2].filter((k) => k !== a); let best = null;
        for (const p of [-1, 1]) for (const q of [-1, 1]) {
          const s = [0, 0, 0], e = [0, 0, 0]; s[a] = -1; e[a] = 1; s[u] = e[u] = p; s[w] = e[w] = q;
          const m = P([(s[0] + e[0]) / 2, (s[1] + e[1]) / 2, (s[2] + e[2]) / 2]);
          const score = a === 1 ? -m.x + 10 * m.z : m.y + 10 * m.z;
          if (!best || score > best.score) best = { s, e, score };
        }
        const ps = P(best.s), pe = P(best.e);
        if (Math.hypot(pe.x - ps.x, pe.y - ps.y) < 60) continue;
        const mid = { x: (ps.x + pe.x) / 2, y: (ps.y + pe.y) / 2 };
        let dx = mid.x - c0.x, dy = mid.y - c0.y; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
        const align = dx > 0.35 ? "left" : dx < -0.35 ? "right" : "center";
        ctx.font = `10.5px ${MONO}`; ctx.fillStyle = "#8a8d96"; ctx.textAlign = align; ctx.textBaseline = "middle";
        const ticks = axes[a].ticks || [];
        for (const tk of small ? [ticks[0], ticks[ticks.length - 1]].filter(Boolean) : ticks) {
          const v = [...best.s]; v[a] = norm(tk.v, axes[a]); const p = P(v); ctx.fillText(tk.label, p.x + 14 * dx, p.y + 14 * dy);
        }
        const lx = mid.x + 46 * dx, ly = mid.y + 46 * dy;
        const name = small ? axes[a].short || axes[a].name : axes[a].name;
        ctx.font = `italic 19px ${SERIF}`; const lw = ctx.measureText(axes[a].letter || "").width;
        ctx.font = `500 11.5px ${SANS}`; const total = lw + 6 + ctx.measureText(name).width;
        let x0 = align === "left" ? lx : align === "right" ? lx - total : lx - total / 2; x0 = Math.max(6, Math.min(W - 6 - total, x0));
        ctx.textAlign = "left"; ctx.fillStyle = "#141519"; ctx.font = `italic 19px ${SERIF}`; ctx.fillText(axes[a].letter || "", x0, ly);
        ctx.fillStyle = "#4b4f58"; ctx.font = `500 11.5px ${SANS}`; ctx.fillText(name, x0 + lw + 6, ly);
        ctx.textBaseline = "alphabetic";
      }
      // 5) points, painter-sorted by depth
      const items = opts.points.map((p) => ({ p, s: P([norm(p.x, axes[0]), norm(p.y, axes[1]), norm(p.z, axes[2])]), ours: false }));
      if (oursAlpha > 0.01) for (const p of opts.ours || []) items.push({ p, s: P([norm(p.x, axes[0]), norm(p.y, axes[1]), norm(p.z, axes[2])]), ours: true });
      items.sort((a, b) => a.s.z - b.s.z);
      for (const it of items) {
        const r = 4.6 * it.s.f;
        ctx.globalAlpha = it.ours ? oursAlpha : 1;
        ctx.beginPath(); ctx.arc(it.s.x, it.s.y, r, 0, Math.PI * 2);
        if (it.p.hollow) { ctx.fillStyle = "#fff"; ctx.fill(); ctx.strokeStyle = "#8a8d96"; ctx.lineWidth = 1.5; ctx.stroke(); }
        else { ctx.fillStyle = it.ours ? ACCENT : it.p.color || "#26282e"; ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke(); }
        if (it.p.showLabel || it.ours) haloText(it.p.label, it.s.x + 9, it.s.y + 4, it.ours ? ACCENT_INK : "#26282e", "left", it.ours ? 600 : 500);
        ctx.globalAlpha = 1;
      }
    }
    const frame = (now) => {
      const dt = Math.min(64, now - last); last = now;
      if (!drag && !RM) yaw += 1.2e-4 * dt;                 // slow idle spin
      oursAlpha += ((oursOn ? 1 : 0) - oursAlpha) * Math.min(1, dt / 160); // eased fade of "ours"
      draw();
      if (visible && !RM) raf = requestAnimationFrame(frame);
    };
    const start = () => { cancelAnimationFrame(raf); last = performance.now(); RM ? draw() : (raf = requestAnimationFrame(frame)); };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? start() : cancelAnimationFrame(raf); });
    io.observe(canvas);
    const ro = new ResizeObserver(() => { resize(); draw(); }); ro.observe(canvas);
    canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      yaw += (e.clientX - drag.x) * 0.008;
      pitch = Math.max(-1.2, Math.min(1.2, pitch + (e.clientY - drag.y) * 0.006));
      drag = { x: e.clientX, y: e.clientY }; if (RM) draw();
    });
    const end = () => { drag = null; };
    canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
    start();
    return {
      setOurs(on) { oursOn = !!on; if (RM) { oursAlpha = on ? 1 : 0; draw(); } },
      destroy() { cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); },
    };
  }

  /* ==========================================================================
     flow(container, opts) — box-and-arrow diagram in the same visual language.
     opts = {
       width: 1040, height: 260,
       nodes: [{ id, x, y, w:160, h:56, title, sub, kind:"default"|"ours"|"muted" }],
       edges: [{ from, to, label, dashed:false, ours:false }],
       animate: true      // accent edges draw on, nodes fade in staggered
     }
     ========================================================================== */
  function flow(container, opts) {
    const o = Object.assign({ width: 1040, height: 260, animate: true }, opts);
    container.classList.add("chart");
    const svg = svgEl("svg", { viewBox: `0 0 ${o.width} ${o.height}`, width: o.width, height: o.height, role: "img", "aria-label": o.ariaLabel || "" }, container);
    const defs = svgEl("defs", null, svg);
    const arrow = (id, color) => {
      const m = svgEl("marker", { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
      svgEl("path", { d: "M 1 1.5 L 9 5 L 1 8.5", fill: "none", stroke: color, "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }, m);
    };
    const aInk = nextId("arr"), aAcc = nextId("arr"); arrow(aInk, "var(--ink-3)"); arrow(aAcc, "var(--accent)");
    const byId = Object.fromEntries(o.nodes.map((n) => [n.id, Object.assign({ w: 160, h: 56 }, n)]));
    const anchor = (n, toward) => {
      const cx = n.x + n.w / 2, cy = n.y + n.h / 2, dx = toward.x - cx, dy = toward.y - cy;
      if (Math.abs(dx) * n.h > Math.abs(dy) * n.w) return { x: cx + Math.sign(dx) * n.w / 2, y: cy };
      return { x: cx, y: cy + Math.sign(dy) * n.h / 2 };
    };
    const play = () => {
      const eg = svgEl("g", null, svg), ng = svgEl("g", null, svg);
      o.edges.forEach((e, i) => {
        const A = byId[e.from], B = byId[e.to];
        const a = anchor(A, { x: B.x + B.w / 2, y: B.y + B.h / 2 }), b = anchor(B, { x: A.x + A.w / 2, y: A.y + A.h / 2 });
        const horiz = Math.abs(b.x - a.x) > Math.abs(b.y - a.y);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const d = horiz ? `M ${a.x} ${a.y} C ${mx} ${a.y} ${mx} ${b.y} ${b.x - 3} ${b.y}` : `M ${a.x} ${a.y} C ${a.x} ${my} ${b.x} ${my} ${b.x} ${b.y - 3}`;
        const p = svgEl("path", {
          d, fill: "none", pathLength: e.ours && !e.dashed ? 1 : null,
          stroke: e.ours ? "var(--accent)" : "var(--ink-3)", "stroke-width": e.ours ? 2 : 1.3,
          "stroke-dasharray": e.dashed ? "4 4" : null, "marker-end": `url(#${e.ours ? aAcc : aInk})`,
          class: e.ours && !e.dashed && o.animate ? "draw-on" : o.animate ? "fade-in" : null,
          style: o.animate ? { animationDelay: `${300 + i * 140}ms` } : null,
        }, eg);
        if (e.label) svgEl("text", { x: mx, y: my - 8, "text-anchor": "middle", class: e.ours ? "annot" : "point-label", style: e.ours ? null : { fontSize: "11.5px", fontStyle: "italic" }, text: e.label }, eg);
        return p;
      });
      o.nodes.forEach((n0, i) => {
        const n = byId[n0.id];
        const g = svgEl("g", { class: o.animate ? "fade-in" : null, style: o.animate ? { animationDelay: `${i * 90}ms` } : null }, ng);
        const ours = n.kind === "ours", muted = n.kind === "muted";
        svgEl("rect", { x: n.x, y: n.y, width: n.w, height: n.h, rx: 10, fill: ours ? "#fff" : muted ? "var(--panel)" : "#fff", stroke: ours ? "var(--accent)" : muted ? "var(--dim)" : "var(--axis)", "stroke-width": ours ? 1.5 : 1, "stroke-dasharray": muted ? "3 3" : null }, g);
        svgEl("text", { x: n.x + 14, y: n.y + (n.sub ? 23 : n.h / 2 + 5), class: "axis-title", style: { fontSize: "13.5px", fontWeight: 600, fill: ours ? "var(--accent-ink)" : "var(--ink)" }, text: n.title }, g);
        if (n.sub) svgEl("text", { x: n.x + 14, y: n.y + 41, class: "tick", style: { fontSize: "11px" }, text: n.sub }, g);
      });
    };
    o.animate && !reducedMotion() ? onVisible(container, play) : play();
    return { svg };
  }

  /* ==========================================================================
     sieve(canvas, opts) — 3D hero for a process that filters: things fall
     through stacked gates; most stop on a gate, the survivors land in the pool.
     Same 2D-canvas projection, drag, idle spin and reduced-motion rules as cube().
     opts = {
       input: { label, sub, n },      // what goes in at the top
       gates: [{ label, sub, n }],    // top to bottom; n = how many get through, must shrink
       kept:  { label, sub },         // the pool at the bottom (its count = the last gate's n)
       unit: 10,                      // how many real items one dot stands for
       ariaLabel, seed: 7
     }
     returns { replay(), destroy() }
     ========================================================================== */
  function sieve(canvas, opts) {
    const ctx = canvas.getContext("2d");
    const css = getComputedStyle(canvas.parentElement);
    const v = (n, d) => css.getPropertyValue(n).trim() || d;
    const SANS = v("--sans", "system-ui, sans-serif"), MONO = v("--mono", "ui-monospace, monospace");
    const ACCENT = v("--accent", "#ff4a1c"), ACCENT_INK = v("--accent-ink", "#cf380b");
    const RM = reducedMotion();
    const st = [opts.input, ...opts.gates, Object.assign({ n: opts.gates[opts.gates.length - 1].n }, opts.kept)], unit = opts.unit || Math.max(1, Math.round(st[0].n / 200));
    const counts = st.map((s) => Math.max(1, Math.round(s.n / unit)));
    const G = st.length - 2;                                   // number of gates
    const TOP = 1.3, POOL = -0.95;
    const gateY = (i) => (G === 1 ? 0.15 : 0.8 - (1.3 * i) / (G - 1));
    const stopY = (k) => (k < G ? gateY(k) : POOL);
    const FALL = 2.4e-6;                                       // units per ms²
    // seeded random so the layout is the same on every visit
    let seed = opts.seed || 7;
    const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const parts = [];
    for (let k = 0, made = 0; k <= G; k++) {
      const n = k < G ? counts[k] - counts[k + 1] : counts[G];
      for (let i = 0; i < n; i++, made++) {
        const r = Math.sqrt(rnd()) * 0.86, a = rnd() * Math.PI * 2;
        const rk = Math.sqrt(rnd()) * 0.42, ak = rnd() * Math.PI * 2;
        parts.push({ x: Math.cos(a) * r, z: Math.sin(a) * r, kx: Math.cos(ak) * rk, kz: Math.sin(ak) * rk, stop: k, delay: rnd() * 2600 + (k === G ? 400 : 0) });
      }
    }
    let W = 0, H = 0;
    const resize = () => {
      const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = r.width; H = r.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    let yaw = 0.62, pitch = 0.5, drag = null, visible = true, raf = 0, last = performance.now(), t0 = RM ? -1e9 : null;
    const P = ([x, y, z]) => {
      y -= (TOP + POOL) / 2;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), rz = -x * sy + z * cy;
      const cp = Math.cos(pitch), sp = Math.sin(pitch), depth = y * sp + rz * cp, f = 5 / (5 - depth);
      const small = W < 560, s = small ? Math.min(0.25 * W, H / 3.3) : Math.min(0.19 * W, H / 3.2);
      const cx = small ? W * 0.4 : W * 0.44;
      return { x: cx + (x * cy + z * sy) * s * f, y: H / 2 - (y * cp - rz * sp) * s * f, z: depth, f };
    };
    // where each dot is at time t (ms since the batch started)
    const place = (p, t) => {
      const dt = t - p.delay;
      if (dt <= 0) return null;
      const yEnd = stopY(p.stop), y = Math.max(yEnd, TOP - FALL * dt * dt);
      const lastGate = gateY(G - 1);
      let x = p.x, z = p.z;
      if (p.stop === G && y < lastGate) { const u = Math.min(1, (lastGate - y) / (lastGate - POOL)); const e = u * u * (3 - 2 * u); x += (p.kx - p.x) * e; z += (p.kz - p.z) * e; }
      const landed = y === yEnd, since = landed ? dt - Math.sqrt((TOP - yEnd) / FALL) : 0;
      return { x, y, z, landed, since, kept: p.stop === G && y <= lastGate };
    };
    const quad = (y, h, fill, stroke, dash) => {
      const q = [[-h, y, -h], [h, y, -h], [h, y, h], [-h, y, h]].map(P);
      ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
      return q;
    };
    const label = (q, title, sub, accent) => {
      const right = q.reduce((a, b) => (b.x > a.x ? b : a));
      ctx.font = `${accent ? 600 : 500} 12.5px ${SANS}`;
      const w1 = ctx.measureText(title).width; ctx.font = `400 11px ${MONO}`; const w2 = ctx.measureText(sub).width;
      const x = Math.min(right.x + 16, W - Math.max(w1, w2) - 6), y = right.y;
      const halo = (t, yy, font, color) => { ctx.font = font; ctx.textAlign = "left"; ctx.lineWidth = 4; ctx.strokeStyle = "#fff"; ctx.strokeText(t, x, yy); ctx.fillStyle = color; ctx.fillText(t, x, yy); };
      halo(title, y - 2, `${accent ? 600 : 500} 12.5px ${SANS}`, accent ? ACCENT_INK : "#141519");
      halo(sub, y + 13, `400 11px ${MONO}`, accent ? ACCENT_INK : "#858993");
    };
    function draw(now) {
      ctx.clearRect(0, 0, W, H);
      const t = t0 === null ? 0 : now - t0;
      const dots = parts.map((p) => ({ p, s: place(p, t) })).filter((d) => d.s);
      // levels from the bottom up: the pool, then each gate; dots are drawn after the level below them
      const levels = [{ y: POOL, k: G }, ...Array.from({ length: G }, (_, i) => ({ y: gateY(G - 1 - i), k: G - 1 - i }))];
      const bands = levels.map((L, i) => ({ L, top: i + 1 < levels.length ? levels[i + 1].y : Infinity }));
      for (const { L, top } of bands) {
        let q;
        if (L.k === G) q = quad(POOL, 0.6, "rgba(255,74,28,0.05)", ACCENT, [4, 4]);
        else {
          q = quad(L.y, 1, "rgba(20,21,25,0.035)", "rgba(20,21,25,0.2)");
          ctx.strokeStyle = "rgba(20,21,25,0.06)";
          for (const g of [-0.5, 0, 0.5]) { for (const [a, b] of [[[g, L.y, -1], [g, L.y, 1]], [[-1, L.y, g], [1, L.y, g]]]) { const A = P(a), B = P(b); ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.stroke(); } }
        }
        const band = dots.filter((d) => d.s.y >= L.y - 1e-6 && d.s.y < top).map((d) => ({ d, pr: P([d.s.x, d.s.y, d.s.z]) })).sort((a, b) => a.pr.z - b.pr.z);
        for (const { d, pr } of band) {
          const { s } = d, stopped = s.landed && d.p.stop < G;
          const r = (s.kept ? 4.2 : stopped ? 2.6 : 3.2) * pr.f;
          if (stopped && s.since < 420 && !RM) { const u = s.since / 420; ctx.beginPath(); ctx.arc(pr.x, pr.y, r + 9 * u, 0, Math.PI * 2); ctx.strokeStyle = `rgba(133,137,147,${0.5 * (1 - u)})`; ctx.lineWidth = 1; ctx.stroke(); }
          ctx.beginPath(); ctx.arc(pr.x, pr.y, r, 0, Math.PI * 2);
          ctx.fillStyle = s.kept ? ACCENT : stopped ? "#b4b6bc" : "#26282e"; ctx.fill();
          if (!stopped) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.2; ctx.stroke(); }
        }
        const s = st[L.k + 1];
        label(q, s.label, s.sub || `${s.n.toLocaleString("en-US")}`, L.k === G);
      }
      // anything still above the top gate
      const above = dots.filter((d) => d.s.y >= gateY(0) + 1e-6).length;
      const topQ = [[-1, TOP, -1], [1, TOP, -1], [1, TOP, 1], [-1, TOP, 1]].map(P);
      label(topQ, st[0].label, st[0].sub || `${st[0].n.toLocaleString("en-US")}`, false);
      return above;
    }
    const frame = (now) => {
      const dt = Math.min(64, now - last); last = now;
      if (t0 === null) t0 = now;
      if (!drag && !RM) yaw += 6e-5 * dt;
      draw(now);
      if (visible && !RM) raf = requestAnimationFrame(frame);
    };
    const start = () => { cancelAnimationFrame(raf); last = performance.now(); RM ? draw(1e9) : (raf = requestAnimationFrame(frame)); };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? start() : cancelAnimationFrame(raf); });
    io.observe(canvas);
    const ro = new ResizeObserver(() => { resize(); draw(RM ? 1e9 : performance.now()); }); ro.observe(canvas);
    canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      yaw += (e.clientX - drag.x) * 0.008;
      pitch = Math.max(0.15, Math.min(1.1, pitch + (e.clientY - drag.y) * 0.006));
      drag = { x: e.clientX, y: e.clientY }; if (RM) draw(1e9);
    });
    const end = () => { drag = null; };
    canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
    if (opts.ariaLabel) canvas.setAttribute("aria-label", opts.ariaLabel);
    start();
    return {
      replay() { if (RM) return; t0 = performance.now(); },
      destroy() { cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); },
    };
  }

  window.Folio = { svgEl, linear, log, logTicks, fmt, tween, onVisible, reducedMotion, seg, chips, range, toggle, tooltip, scatter, numberLine, cube, flow, paretoSteps, sieve };
})();
