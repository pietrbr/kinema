"use strict";
(() => {
  const SAMPLES = 150;
  const EPSILON = 0.01;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const params = new URLSearchParams(location.search);
  const SPEED = Number(params.get("speed") ?? 1);
  const FREEZE = params.has("freeze") ? Number(params.get("freeze")) : null;
  const DURATION = { morph: 700, staged: 1300, zoom: 1000, enter: 550 };
  const BACKDROP_COVER = 0.98;
  const TRANSITION_DURATION = { fade: 450, push: 550 };
  const DIRECTION = { forward: 1, backward: -1 };
  const nativeWindow = window.webkit?.messageHandlers?.kinema;
  const MODE = { normal: "normal", pen: "pen", laser: "laser" };
  const PEN_WIDTH = 0.004;
  const LASER_RADIUS = 0.007;
  const LASER_TRAIL_MS = 250;
  const MODE_KEYS = { p: MODE.pen, l: MODE.laser };
  const REMOTE_MARKS = new Set(["down", "move", "up", "leave"]);

  const pages = [...document.querySelectorAll(".page")];
  const overlay = document.getElementById("overlay");
  const marks = document.getElementById("marks");
  let current = 0;
  let steps = [];
  let raf = 0;

  for (const img of document.querySelectorAll("image[data-kn-src]")) {
    img.setAttribute("href", window.KN_IMAGES[img.dataset.knSrc]);
  }

  const HAS_NOTES = Boolean(pages[0]?.querySelector("[data-kn-notes]"));
  const HAS_CREDIT = Boolean(pages[0]?.querySelector("[data-kn-credit]"));
  const credit = document.getElementById("kn-credit");
  const SIDE = { slide: 0, note: 1 };
  const NOTES_WINDOW = "kinema-notes";
  const NEXT_SLIDES = 3;
  const GHOST_PAINT = [
    "fill",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
  ];
  const startPage = () => {
    const start = Number.parseInt(params.get("page") ?? "1", 10);
    return Math.max(0, Math.min(pages.length - 1, (Number.isNaN(start) ? 1 : start) - 1));
  };

  function halfBox(svg, side) {
    const { x, y, width, height } = svg.viewBox.baseVal;
    return `${x + (side * width) / 2} ${y} ${width / 2} ${height}`;
  }

  // The copy gets new ids, because a reference resolves to the first element with the id.
  function pageCopy(i, side, prefix) {
    const svg = pages[i].querySelector("svg");
    const t = document.createElement("template");
    t.innerHTML = svg.outerHTML
      .replace(/\bid=(['"])/g, `id=$1${prefix}`)
      .replace(/href=(['"])#/g, `href=$1#${prefix}`)
      .replace(/url\((['"]?)#/g, `url($1#${prefix}`);
    const copy = t.content.firstElementChild;
    copy.setAttribute("viewBox", halfBox(svg, side));
    return copy;
  }

  function markLayer(svg) {
    const width = svg.viewBox.baseVal.width;
    const add = (tag) => svg.appendChild(document.createElementNS(SVG_NS, tag));
    const ink = add("g");
    const trail = add("path");
    const dot = add("circle");
    ink.setAttribute("stroke-width", String(PEN_WIDTH * width));
    trail.setAttribute("stroke-width", String(LASER_RADIUS * width));
    dot.setAttribute("r", String(LASER_RADIUS * width));
    dot.setAttribute("visibility", "hidden");
    let mode = MODE.normal;
    let stroke = null;
    let strokePath = "";
    let points = [];

    function drawTrail() {
      const now = performance.now();
      points = points.filter((q) => now - q.t < LASER_TRAIL_MS);
      if (points.length < 2) {
        trail.removeAttribute("d");
      } else {
        trail.setAttribute("d", points.map((q, k) => `${k ? "L" : "M"}${q.x} ${q.y}`).join(""));
      }
      if (points.length > 0) {
        requestAnimationFrame(drawTrail);
      }
    }

    const layer = {
      get mode() {
        return mode;
      },
      get count() {
        return ink.childElementCount;
      },
      point(ev) {
        return new DOMPoint(ev.clientX, ev.clientY).matrixTransform(svg.getScreenCTM().inverse());
      },
      setMode(next) {
        mode = next;
        document.body.dataset.mode = next;
        stroke = null;
        if (next !== MODE.laser) {
          dot.setAttribute("visibility", "hidden");
          points = [];
          trail.removeAttribute("d");
        }
      },
      toggle(next) {
        layer.setMode(mode === next ? MODE.normal : next);
      },
      clear() {
        ink.replaceChildren();
        stroke = null;
      },
      down(q) {
        if (mode !== MODE.pen) {
          return;
        }
        strokePath = `M${q.x} ${q.y}`;
        stroke = ink.appendChild(document.createElementNS(SVG_NS, "path"));
        stroke.setAttribute("d", strokePath);
      },
      move(q) {
        if (mode === MODE.laser) {
          dot.setAttribute("cx", String(q.x));
          dot.setAttribute("cy", String(q.y));
          dot.setAttribute("visibility", "visible");
          if (points.length === 0) {
            requestAnimationFrame(drawTrail);
          }
          points.push({ x: q.x, y: q.y, t: performance.now() });
          return;
        }
        if (!stroke) {
          return;
        }
        strokePath += `L${q.x} ${q.y}`;
        stroke.setAttribute("d", strokePath);
      },
      up() {
        stroke = null;
      },
      leave() {
        dot.setAttribute("visibility", "hidden");
      },
    };
    return layer;
  }

  function toDeck(message) {
    if (nativeWindow) {
      nativeWindow.postMessage(message);
    } else {
      window.opener?.postMessage(message, "*");
    }
  }

  function showNotes() {
    document.body.dataset.view = "notes";
    const slot = (id) => document.getElementById(id);
    const timer = slot("kn-timer");
    let started = performance.now();
    const preview = slot("kn-current");
    const previewMarks = document.createElementNS(SVG_NS, "svg");
    previewMarks.id = "kn-marks";
    previewMarks.setAttribute("viewBox", halfBox(pages[0].querySelector("svg"), SIDE.slide));
    const layer = markLayer(previewMarks);
    let shown = -1;
    const render = (i) => {
      const note = pageCopy(i, SIDE.note, "kn-n-");
      note.setAttribute("preserveAspectRatio", "xMidYMin meet");
      slot("kn-note").replaceChildren(note);
      preview.replaceChildren(pageCopy(i, SIDE.slide, "kn-c-"), previewMarks);
      if (i !== shown) {
        layer.clear();
      }
      shown = i;
      const next = pages
        .slice(i + 1, i + 1 + NEXT_SLIDES)
        .map((_, k) => pageCopy(i + 1 + k, SIDE.slide, `kn-x${k}-`));
      slot("kn-next").replaceChildren(...next);
      slot("kn-count").textContent = `${i + 1} / ${pages.length}`;
    };
    const tick = () => {
      const s = Math.floor((performance.now() - started) / 1000);
      const mm = String(Math.floor(s / 60) % 60).padStart(2, "0");
      const ss = String(s % 60).padStart(2, "0");
      timer.textContent = `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ""}${mm}:${ss}`;
    };
    const follow = ({ mode: next, clear }) => {
      if (clear) {
        layer.clear();
      }
      if (Object.values(MODE).includes(next)) {
        layer.setMode(next);
      }
    };
    window.kinemaNotes = render;
    window.kinemaMarks = follow;
    window.addEventListener("message", (ev) => {
      if (ev.source === window.opener && ev.data?.kinema === "page") {
        render(ev.data.page);
      } else if (ev.source === window.opener && ev.data?.kinema === "marks") {
        follow(ev.data);
      }
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.metaKey || ev.ctrlKey || ev.altKey) {
        return;
      }
      if (ev.key === "t") {
        started = performance.now();
        tick();
        return;
      }
      if (MODE_KEYS[ev.key] && !ev.repeat) {
        layer.toggle(MODE_KEYS[ev.key]);
        toDeck({ kinema: "mark", action: "mode", mode: layer.mode });
        return;
      }
      if (ev.key === "Escape") {
        layer.setMode(MODE.normal);
        toDeck({ kinema: "mark", action: "mode", mode: layer.mode });
        return;
      }
      if (ev.key === "c") {
        layer.clear();
        toDeck({ kinema: "mark", action: "clear" });
        return;
      }
      if (ev.key === "v" && !ev.repeat) {
        toDeck({ kinema: "video" });
        return;
      }
      const delta = ["ArrowRight", "PageDown", " "].includes(ev.key)
        ? 1
        : ["ArrowLeft", "PageUp"].includes(ev.key)
          ? -1
          : 0;
      if (delta) {
        ev.preventDefault();
        toDeck({ kinema: "go", delta });
      }
    });
    const mark = (action, ev) => {
      if (layer.mode === MODE.normal) {
        return;
      }
      if (action === "move" && layer.mode === MODE.pen && ev.buttons === 0) {
        return;
      }
      const q = layer.point(ev);
      layer[action](q);
      toDeck({ kinema: "mark", action, x: q.x, y: q.y });
    };
    preview.addEventListener("pointerdown", (ev) => {
      if (layer.mode !== MODE.pen || ev.button !== 0) {
        return;
      }
      preview.setPointerCapture(ev.pointerId);
      mark("down", ev);
    });
    preview.addEventListener("pointermove", (ev) => mark("move", ev));
    preview.addEventListener("pointerleave", (ev) => mark("leave", ev));
    for (const type of ["pointerup", "pointercancel"]) {
      document.addEventListener(type, (ev) => mark("up", ev));
    }
    layer.setMode(nativeWindow ? MODE.laser : MODE.normal);
    render(startPage());
    tick();
    setInterval(tick, 1000);
    toDeck({ kinema: "hello" });
  }

  if (HAS_NOTES && params.has("notes")) {
    showNotes();
    return;
  }
  if (HAS_NOTES) {
    for (const page of pages) {
      const svg = page.querySelector("svg");
      svg.setAttribute("viewBox", halfBox(svg, SIDE.slide));
    }
  }
  let notesWindow = null;

  function openNotes() {
    if (!HAS_NOTES) {
      return;
    }
    if (nativeWindow) {
      nativeWindow.postMessage({ kinema: "notes", page: current });
      return;
    }
    if (!notesWindow || notesWindow.closed) {
      notesWindow = window.open("", NOTES_WINDOW, "popup");
    }
    if (!notesWindow) {
      return;
    }
    let blank = false;
    try {
      blank = notesWindow.location.href === "about:blank";
    } catch {
      blank = false;
    }
    if (blank) {
      const url = new URL(location.href);
      url.searchParams.set("notes", "");
      url.searchParams.set("page", String(current + 1));
      notesWindow.location.href = url.href;
    }
    notesWindow.focus();
    tellNotes();
    tellMarks();
  }

  function tellNotes(message = { kinema: "page", page: current }) {
    if (nativeWindow && HAS_NOTES) {
      nativeWindow.postMessage(message);
      return;
    }
    notesWindow?.postMessage(message, "*");
  }

  function tellMarks(extra = {}) {
    tellNotes({ kinema: "marks", mode: deckMarks.mode, ...extra });
  }

  window.addEventListener("message", (ev) => {
    if (ev.data?.kinema === "hello" && ev.source?.opener === window) {
      notesWindow = ev.source;
      tellNotes();
      tellMarks();
    } else if (ev.source === notesWindow && ev.data?.kinema === "go") {
      go(ev.data.delta);
    } else if (ev.source === notesWindow && ev.data?.kinema === "mark") {
      remoteMark(ev.data);
    } else if (ev.source === notesWindow && ev.data?.kinema === "video") {
      toggleVideo();
    }
  });

  // The player is an HTML box over its poster, not a foreignObject, because WebKit draws a
  // playing video in a foreignObject at the wrong place. It hides during transitions.
  const VIDEO_TYPES = { mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", ogv: "video/ogg" };
  const MAX_RATE = 16;
  const CLEAR_POSTER = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const FAST = /^fast=(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/;
  function setVideosShown(page, shown) {
    for (const g of page.querySelectorAll("[data-kn-video]")) {
      if (!g.knBox) {
        continue;
      }
      const on = shown && !g.knBox.hasAttribute("data-off");
      g.knBox.style.visibility = on ? "" : "hidden";
      g.style.visibility = on && g.knPlayed ? "hidden" : "";
    }
  }
  function opacityOf(g) {
    if (getComputedStyle(g.parentElement).visibility === "hidden") {
      return 0;
    }
    let alpha = Number(getComputedStyle(g).fillOpacity);
    for (let e = g; e && e.tagName !== "svg"; e = e.parentElement) {
      alpha *= Number(getComputedStyle(e).opacity);
    }
    return alpha;
  }
  function mountVideos(page) {
    const pr = page.getBoundingClientRect();
    const pct = (v, total) => `${(100 * v) / total}%`;
    for (const g of page.querySelectorAll("[data-kn-video]")) {
      const r = g.getBoundingClientRect();
      const empty = r.width === 0 || r.height === 0;
      if (empty && !g.knBox) {
        continue;
      }
      if (!g.knBox) {
        g.knBox = document.createElement("div");
        g.knBox.className = "kn-video";
        g.knBox.style.cssText = "position:absolute;visibility:hidden";
      }
      const alpha = opacityOf(g);
      g.knBox.toggleAttribute("data-off", empty || alpha === 0);
      g.knBox.style.opacity = String(alpha);
      if (empty) {
        continue;
      }
      Object.assign(g.knBox.style, {
        left: pct(r.left - pr.left, pr.width),
        top: pct(r.top - pr.top, pr.height),
        width: pct(r.width, pr.width),
        height: pct(r.height, pr.height),
      });
      if (g.knVideo) {
        continue;
      }
      const box = g.knBox;
      const video = document.createElement("video");
      video.controls = true;
      video.preload = "metadata";
      video.playsInline = true;
      const poster = g.querySelector("image");
      video.poster = poster ? poster.getAttribute("href") : CLEAR_POSTER;
      video.style.cssText = "display:block;width:100%;height:100%;object-fit:contain;background:#000";
      if (!poster) {
        video.style.background = "transparent";
      }
      video.addEventListener(
        "play",
        () => {
          video.style.background = "#000";
          g.knPlayed = true;
          if (g.knBox.style.visibility !== "hidden") {
            g.style.visibility = "hidden";
          }
        },
        { once: true },
      );
      box.appendChild(video);
      const fast = [];
      for (const item of g.dataset.knVideo.split("|").map((x) => x.trim())) {
        if (item.startsWith("fast=")) {
          const m = FAST.exec(item);
          if (m && +m[3] > 0 && +m[3] <= MAX_RATE) {
            fast.push({ a: +m[1], b: +m[2], rate: +m[3] });
          } else {
            console.warn(`kinema: ignored ${item}, expected fast=A-BxR with 0 < R <= ${MAX_RATE}`);
          }
          continue;
        }
        const source = document.createElement("source");
        source.src = item;
        const type = VIDEO_TYPES[item.split(/[?#]/)[0].split(".").pop().toLowerCase()];
        if (type) {
          source.type = type;
        }
        video.appendChild(source);
      }
      if (fast.length) {
        const badge = box.appendChild(document.createElement("div"));
        badge.style.cssText =
          "position:absolute;top:10px;right:10px;padding:3px 8px;border-radius:4px;" +
          "background:rgba(19,33,47,.78);color:#fff;font:600 14px/1.2 sans-serif;" +
          "pointer-events:none;display:none";
        const setRate = () => {
          const seg = fast.find((f) => video.currentTime >= f.a && video.currentTime < f.b);
          const rate = seg ? seg.rate : 1;
          if (video.playbackRate !== rate) {
            video.playbackRate = rate;
          }
          badge.textContent = `${rate}\u00d7`;
          badge.style.display = seg ? "block" : "none";
        };
        for (const ev of ["timeupdate", "seeked", "play", "loadedmetadata"]) {
          video.addEventListener(ev, setRate);
        }
      }
      video.addEventListener("click", (ev) => ev.stopPropagation());
      video.addEventListener("keydown", (ev) => ev.preventDefault());
      page.appendChild(box);
      g.knVideo = video;
    }
  }
  const warnPlay = (err) => console.warn(`kinema: the video did not play: ${err.message}`);
  let carried = new Map();
  function carryVideos(page) {
    for (const g of page.querySelectorAll("[data-kn-video]")) {
      if (g.knVideo && !g.knBox.hasAttribute("data-off")) {
        carried.set(g.dataset.knVideo, {
          time: g.knVideo.currentTime,
          playing: !g.knVideo.paused,
          played: Boolean(g.knPlayed),
        });
      }
    }
  }
  function resumeVideos(page) {
    for (const g of page.querySelectorAll("[data-kn-video]")) {
      const state = carried.get(g.dataset.knVideo);
      if (!state || !g.knVideo || g.knBox.hasAttribute("data-off")) {
        continue;
      }
      carried.delete(g.dataset.knVideo);
      g.knVideo.currentTime = state.time;
      if (state.played) {
        g.knPlayed = true;
        g.style.visibility = "hidden";
      }
      if (state.playing) {
        g.knVideo.play().catch(warnPlay);
      }
    }
  }
  function pauseVideos(page) {
    for (const video of page.querySelectorAll("video")) {
      video.pause();
    }
  }
  function toggleVideo() {
    finish();
    const video = pages[current].querySelector(".kn-video:not([data-off]) video");
    if (video) {
      video.paused ? video.play().catch(warnPlay) : video.pause();
    }
  }

  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const smooth = (a, b, t) => ease(clamp((t - a) / (b - a)));
  const lerp = (a, b, t) => a + (b - a) * t;

  function toRoot(el) {
    return DOMMatrix.fromMatrix(
      el.ownerSVGElement.getScreenCTM().inverse().multiply(el.getScreenCTM()),
    );
  }

  function rootRect(el) {
    const b = el.getBBox();
    const m = toRoot(el);
    const pts = [
      [b.x, b.y],
      [b.x + b.width, b.y],
      [b.x, b.y + b.height],
      [b.x + b.width, b.y + b.height],
    ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(m));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, m };
  }

  function sameRect(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, a.w - b.w, a.h - b.h) < EPSILON;
  }

  function rectMap(from, to) {
    const ratio = (a, b) => (a > EPSILON ? b / a : 1);
    return new DOMMatrix()
      .translate(to.x, to.y)
      .scale(ratio(from.w, to.w), ratio(from.h, to.h))
      .translate(-from.x, -from.y);
  }

  function lerpRect(a, b, t) {
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      w: lerp(a.w, b.w, t),
      h: lerp(a.h, b.h, t),
    };
  }

  const probe = document.body.appendChild(
    document.createElementNS(SVG_NS, "svg"),
  );
  probe.setAttribute(
    "style",
    "position:absolute;width:0;height:0;visibility:hidden",
  );
  const probePath = probe.appendChild(document.createElementNS(SVG_NS, "path"));
  const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

  // Outlines (subpaths) of a path: { closed, segs }, each segment a standalone absolute path string.
  function outlines(d) {
    const tokens =
      d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? [];
    const found = [];
    let segs = [];
    let closed = false;
    let cur = [0, 0];
    let start = [0, 0];
    let ctrl = null;
    let cmd = "";
    let i = 0;
    const num = () => Number(tokens[i++]);
    const push = (type, args, end) => {
      segs.push(`M${cur[0]} ${cur[1]}${type}${args.join(" ")}`);
      cur = end;
    };
    const reflect = (kind) =>
      ctrl?.kind === kind
        ? [2 * cur[0] - ctrl.pt[0], 2 * cur[1] - ctrl.pt[1]]
        : cur;
    while (i < tokens.length) {
      if (/[a-zA-Z]/.test(tokens[i])) {
        cmd = tokens[i++];
      }
      const up = cmd.toUpperCase();
      if (!ARITY[up] && up !== "Z") {
        i++;
        continue;
      }
      const rel = cmd !== up;
      const ox = rel ? cur[0] : 0;
      const oy = rel ? cur[1] : 0;
      const args = Array.from({ length: ARITY[up] }, num);
      const pt = (k) => [args[k] + ox, args[k + 1] + oy];
      if (up === "M") {
        found.push({ closed, segs });
        segs = [];
        closed = false;
        cur = start = pt(0);
        cmd = rel ? "l" : "L";
        ctrl = null;
      } else if (up === "L" || up === "H" || up === "V") {
        const x = up === "V" ? cur[0] : args[0] + ox;
        const y =
          up === "H" ? cur[1] : up === "V" ? args[0] + oy : args[1] + oy;
        push("L", [x, y], [x, y]);
        ctrl = null;
      } else if (up === "C" || up === "S") {
        const k = up === "C" ? 2 : 0;
        const c1 = up === "C" ? pt(0) : reflect("C");
        const c2 = pt(k);
        const end = pt(k + 2);
        push("C", [...c1, ...c2, ...end], end);
        ctrl = { kind: "C", pt: c2 };
      } else if (up === "Q" || up === "T") {
        const c = up === "Q" ? pt(0) : reflect("Q");
        const end = up === "Q" ? pt(2) : pt(0);
        push("Q", [...c, ...end], end);
        ctrl = { kind: "Q", pt: c };
      } else if (up === "A") {
        const end = pt(5);
        push("A", [...args.slice(0, 5), ...end], end);
        ctrl = null;
      } else if (up === "Z") {
        if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 1e-6) {
          push("L", start, start);
        }
        closed = true;
        ctrl = null;
        cmd = "";
      }
    }
    found.push({ closed, segs });
    const measure = (s) => {
      probePath.setAttribute("d", s);
      return { d: s, len: probePath.getTotalLength(), from: 0, to: 1 };
    };
    return found
      .map((o) => ({
        closed: o.closed,
        segs: o.segs.map(measure).filter((s) => s.len > 1e-6),
      }))
      .filter((o) => o.segs.length > 0);
  }

  function equalize(segs, count) {
    const out = [...segs];
    while (out.length < count) {
      let k = 0;
      out.forEach((s, j) => {
        if (s.len * (s.to - s.from) > out[k].len * (out[k].to - out[k].from)) {
          k = j;
        }
      });
      const s = out[k];
      const mid = (s.from + s.to) / 2;
      out.splice(k, 1, { ...s, to: mid }, { ...s, from: mid });
    }
    return out;
  }

  function samplePoints(segs, m, per, closed) {
    const pts = [];
    const add = (s, t) => {
      const q = probePath.getPointAtLength(s.len * t);
      const p = new DOMPoint(q.x, q.y).matrixTransform(m);
      pts.push([p.x, p.y]);
    };
    for (const s of segs) {
      probePath.setAttribute("d", s.d);
      for (let j = 0; j < per; j++) {
        add(s, lerp(s.from, s.to, j / per));
      }
    }
    if (!closed) {
      add(segs.at(-1), segs.at(-1).to);
    }
    return pts;
  }

  // Corresponding point lists for two outlines; segment boundaries (corners) land on each other.
  function matchOutline(oa, ob, ma, mb) {
    const n = Math.max(oa.segs.length, ob.segs.length);
    const per = Math.ceil(SAMPLES / n);
    const closed = oa.closed && ob.closed;
    const from = samplePoints(equalize(oa.segs, n), ma, per, closed);
    const to = samplePoints(equalize(ob.segs, n), mb, per, closed);
    const total = from.length;
    const reversed = closed
      ? to.map((_, i) => to[(total - i) % total])
      : [...to].reverse();
    const step = closed ? per : total;
    let best = { cost: Infinity, pts: to, k: 0 };
    for (const pts of [to, reversed]) {
      for (let k = 0; k < total; k += step) {
        let cost = 0;
        for (let i = 0; i < total; i++) {
          const q = pts[(i + k) % total];
          cost += (from[i][0] - q[0]) ** 2 + (from[i][1] - q[1]) ** 2;
        }
        if (cost < best.cost) {
          best = { cost, pts, k };
        }
      }
    }
    return {
      from,
      to: best.pts.map((_, i) => best.pts[(i + best.k) % total]),
      closed,
      cost: best.cost / total,
    };
  }

  function correspond(pa, pb, ma, mb) {
    const oa = outlines(pa.getAttribute("d"));
    const ob = outlines(pb.getAttribute("d"));
    const count = Math.min(oa.length, ob.length);
    if (count === 0) {
      return null;
    }
    const subs = oa
      .slice(0, count)
      .map((o, k) => matchOutline(o, ob[k], ma, mb));
    return { subs, cost: Math.max(...subs.map((sub) => sub.cost)) };
  }

  function color(v) {
    const m = v.match(/^rgba?\(([^)]*)\)$/);
    const rgba = m
      ? m[1]
          .split(/[\s,/]+/)
          .filter(Boolean)
          .map(Number)
      : null;
    return { raw: v, rgba: rgba && [...rgba.slice(0, 3), rgba[3] ?? 1] };
  }

  function paint(el) {
    const style = getComputedStyle(el);
    return {
      fill: color(style.fill),
      stroke: color(style.stroke),
      width: parseFloat(style.strokeWidth) || 0,
      rule: style.fillRule,
    };
  }

  function backdrop(page) {
    const svg = page.querySelector("svg");
    const { x, y, width, height } = svg.viewBox.baseVal;
    const slack = (1 - BACKDROP_COVER) * Math.max(width, height);
    for (const r of svg.querySelectorAll("rect")) {
      if (r.closest("defs, clipPath, mask, pattern")) {
        continue;
      }
      const box = rootRect(r);
      const fill = paint(r).fill;
      const covers =
        box.x <= x + slack &&
        box.y <= y + slack &&
        box.w >= BACKDROP_COVER * width &&
        box.h >= BACKDROP_COVER * height;
      if (covers && fill.rgba?.[3] === 1) {
        return fill;
      }
    }
    return color(getComputedStyle(page).backgroundColor);
  }

  function samePaint(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function named(page, kind) {
    const map = new Map();
    for (const g of page.querySelectorAll(`[data-kn-${kind}]`)) {
      map.set(g.getAttribute(`data-kn-${kind}`), g);
    }
    return map;
  }

  function pairs(a, b, kind) {
    const from = named(a, kind);
    const to = named(b, kind);
    return [...from.keys()]
      .filter((k) => to.has(k))
      .map((k) => [from.get(k), to.get(k)]);
  }

  function frameOf(page) {
    const marker = page.querySelector("[data-kn-frame]");
    return {
      frame: marker?.dataset.knFrame,
      transition: marker?.dataset.knTransition || "",
    };
  }

  function sameFrame(a, b) {
    return frameOf(a).frame === frameOf(b).frame;
  }

  function show(page, z) {
    page.style.display = "block";
    page.style.zIndex = String(z);
  }

  function reset(page) {
    page.style.display =
      page.style.zIndex =
      page.style.opacity =
      page.style.transform =
        "";
  }

  function setCurrent(i) {
    for (const p of pages) {
      reset(p);
      p.classList.remove("current");
    }
    current = i;
    pages[i].classList.add("current");
    mountVideos(pages[i]);
    document.body.dataset.page = String(i + 1);
    credit.classList.toggle("shown", i === 0);
    tellNotes();
  }

  function run(list) {
    finish();
    steps = list;
    if (FREEZE !== null && steps.length > 0) {
      steps[0].render(FREEZE);
      return;
    }
    next();
  }

  function next() {
    const step = steps[0];
    if (!step) {
      return;
    }
    const start = performance.now();
    const tick = (now) => {
      const t = clamp((now - start) / (step.duration * SPEED));
      step.render(t);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
        return;
      }
      steps.shift();
      step.cleanup();
      next();
    };
    raf = requestAnimationFrame(tick);
  }

  function finish() {
    cancelAnimationFrame(raf);
    for (const step of steps) {
      step.render(1);
      step.cleanup();
    }
    steps = [];
  }

  function morphStep(a, b) {
    const morphs = pairs(a, b, "morph");
    const moves = pairs(a, b, "move");
    show(b, 2);
    b.style.opacity = "0";
    const tracks = [];
    const steady = [];
    const hidden = new Set();
    for (const [ga, gb] of morphs) {
      const from = [...ga.querySelectorAll("path")].filter((p) => !p.closest("clipPath"));
      const to = [...gb.querySelectorAll("path")].filter((p) => !p.closest("clipPath"));
      for (let k = 0; k < Math.min(from.length, to.length); k++) {
        const pa = paint(from[k]);
        const pb = paint(to[k]);
        const ma = toRoot(from[k]);
        const mb = toRoot(to[k]);
        const unchanged =
          from[k].getAttribute("d") === to[k].getAttribute("d") &&
          String(ma) === String(mb);
        if (unchanged && samePaint(pa, pb)) {
          steady.push([from[k], to[k]]);
          continue;
        }
        const c = correspond(from[k], to[k], ma, mb);
        if (!c || (c.cost < EPSILON && samePaint(pa, pb))) {
          steady.push([from[k], to[k]]);
          continue;
        }
        tracks.push({ subs: c.subs, from: pa, to: pb, src: from[k] });
        hidden.add(from[k]).add(to[k]);
      }
    }
    const clones = [];
    for (const [ga, gb] of moves) {
      const ra = rootRect(ga);
      const rb = rootRect(gb);
      if (sameRect(ra, rb)) {
        steady.push([ga, gb]);
        continue;
      }
      clones.push({ ra, rb, srcA: ga, srcB: gb });
      hidden.add(ga).add(gb);
    }
    if (tracks.length === 0 && clones.length === 0) {
      reset(b);
      return null;
    }
    overlay.setAttribute(
      "viewBox",
      b.querySelector("svg").getAttribute("viewBox"),
    );
    const staged = !sameFrame(a, b);
    const cover = staged ? overlay.appendChild(document.createElementNS(SVG_NS, "rect")) : null;
    if (cover) {
      const { x, y, width, height } = b.querySelector("svg").viewBox.baseVal;
      cover.setAttribute("x", String(x));
      cover.setAttribute("y", String(y));
      cover.setAttribute("width", String(width));
      cover.setAttribute("height", String(height));
    }
    const covers = staged ? [backdrop(a), backdrop(b)] : [];
    show(a, 1);
    const animated = new Set(hidden);
    const ghost = (src) => {
      const style = getComputedStyle(src);
      const wrap = overlay.appendChild(document.createElementNS(SVG_NS, "g"));
      for (const p of GHOST_PAINT) {
        wrap.setAttribute(p, style.getPropertyValue(p));
      }
      const copy = wrap.appendChild(src.cloneNode(true));
      const parts = [...copy.querySelectorAll("*")];
      [...src.querySelectorAll("*")].forEach((el, k) => {
        if (animated.has(el)) {
          parts[k].remove();
        }
      });
      return wrap;
    };
    const pinned = (src) => {
      const g = ghost(src);
      g.setAttribute("transform", String(toRoot(src)));
      hidden.add(src);
      return g;
    };
    if (staged) {
      for (const [sa, sb] of steady) {
        pinned(sa);
        hidden.add(sb);
      }
    }
    for (const t of tracks) {
      t.el = overlay.appendChild(document.createElementNS(SVG_NS, "path"));
    }
    for (const c of clones) {
      c.ga = ghost(c.srcA);
      c.gb = ghost(c.srcB);
    }
    const sources = [...clones.map((c) => c.srcA), ...tracks.map((t) => t.src)];
    const above = (src, f) => {
      const pos = src.compareDocumentPosition(f);
      return (
        src.closest("[data-kn-picture]") === f.closest("[data-kn-picture]") &&
        pos & Node.DOCUMENT_POSITION_FOLLOWING &&
        !(pos & Node.DOCUMENT_POSITION_CONTAINED_BY)
      );
    };
    const layers = staged
      ? [...a.querySelectorAll("[data-kn-fade]")].filter((f) => sources.some((src) => above(src, f)))
      : [];
    const lifts = layers.map(pinned);
    for (const g of hidden) {
      g.style.visibility = "hidden";
    }
    const phases = staged
      ? { out: [0, 0.25], morph: [0.25, 0.75], in: [0.75, 1] }
      : { out: null, morph: [0, 1], in: [0.35, 1] };
    const mix = (x, y, e) => {
      if (!x.rgba || !y.rgba) {
        return e < 0.5 ? x.raw : y.raw;
      }
      const [r, g, b, alpha] = x.rgba.map((v, i) => lerp(v, y.rgba[i], e));
      return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
    };
    return {
      duration: staged ? DURATION.staged : DURATION.morph,
      render(t) {
        const e = smooth(...phases.morph, t);
        for (const { el, subs, from, to } of tracks) {
          let d = "";
          for (const sub of subs) {
            for (let i = 0; i < sub.from.length; i++) {
              const [x0, y0] = sub.from[i];
              const [x1, y1] = sub.to[i];
              d += `${i ? "L" : "M"}${lerp(x0, x1, e)} ${lerp(y0, y1, e)}`;
            }
            d += sub.closed ? "Z" : "";
          }
          el.setAttribute("d", d);
          el.setAttribute("fill-rule", to.rule);
          el.setAttribute("fill", mix(from.fill, to.fill, e));
          el.setAttribute("stroke", mix(from.stroke, to.stroke, e));
          el.setAttribute(
            "stroke-width",
            String(lerp(from.width, to.width, e)),
          );
        }
        for (const c of clones) {
          const r = lerpRect(c.ra, c.rb, e);
          c.ga.setAttribute(
            "transform",
            String(rectMap(c.ra, r).multiply(c.ra.m)),
          );
          c.gb.setAttribute(
            "transform",
            String(rectMap(c.rb, r).multiply(c.rb.m)),
          );
          c.ga.setAttribute("opacity", String(1 - e));
          c.gb.setAttribute("opacity", String(e));
        }
        if (!cover) {
          b.style.opacity = String(smooth(...phases.in, t));
          return;
        }
        for (const g of lifts) {
          g.setAttribute("opacity", String(1 - smooth(...phases.out, t)));
        }
        const arrived = t >= phases.in[0];
        cover.setAttribute("fill", mix(...covers, e));
        cover.setAttribute(
          "opacity",
          String(arrived ? 1 - smooth(...phases.in, t) : smooth(...phases.out, t)),
        );
        b.style.opacity = arrived ? "1" : "0";
      },
      cleanup() {
        overlay.replaceChildren();
        for (const g of hidden) {
          g.style.visibility = "";
        }
        setCurrent(pages.indexOf(b));
      },
    };
  }

  function zoomStep(a, b) {
    const [pair] = pairs(a, b, "zoom");
    if (!pair) {
      return null;
    }
    show(b, 2);
    const rects = pair.map(rootRect);
    if (
      Math.abs(rects[0].w - rects[1].w) < EPSILON &&
      Math.abs(rects[0].h - rects[1].h) < EPSILON
    ) {
      reset(b);
      return null;
    }
    if (rects.some((r) => r.w < EPSILON || r.h < EPSILON)) {
      reset(b);
      return null;
    }
    const forward = rects[0].w * rects[0].h < rects[1].w * rects[1].h;
    const [overview, detail] = forward ? [a, b] : [b, a];
    const [ro, rd] = forward ? rects : [rects[1], rects[0]];
    const target = forward ? pair[0] : pair[1];
    show(overview, 1);
    show(detail, 2);
    const picture = target.closest("[data-kn-picture]");
    if (!picture) {
      reset(b);
      return null;
    }
    const base = toRoot(picture);
    const scale = Math.min(rd.w / ro.w, rd.h / ro.h);
    const co = [ro.x + ro.w / 2, ro.y + ro.h / 2];
    const cd = [rd.x + rd.w / 2, rd.y + rd.h / 2];
    return {
      duration: DURATION.zoom,
      render(t) {
        const q = ease(forward ? t : 1 - t);
        const z = new DOMMatrix()
          .translate(lerp(co[0], cd[0], q), lerp(co[1], cd[1], q))
          .scale(scale ** q)
          .translate(-co[0], -co[1]);
        picture.setAttribute(
          "transform",
          String(base.inverse().multiply(z).multiply(base)),
        );
        detail.style.opacity = String(smooth(0.6, 1, q));
      },
      cleanup() {
        picture.removeAttribute("transform");
        setCurrent(pages.indexOf(b));
      },
    };
  }

  function frameStep(a, b, direction) {
    const kind = frameOf(direction === DIRECTION.forward ? b : a).transition;
    if (sameFrame(a, b) || !Object.hasOwn(TRANSITION_DURATION, kind)) {
      return null;
    }
    show(a, 1);
    show(b, 2);
    return {
      duration: TRANSITION_DURATION[kind],
      render(t) {
        const e = ease(t);
        if (kind === "push") {
          a.style.transform = `translateX(${-100 * direction * e}%)`;
          b.style.transform = `translateX(${100 * direction * (1 - e)}%)`;
          return;
        }
        b.style.opacity = String(e);
      },
      cleanup() {
        setCurrent(pages.indexOf(b));
      },
    };
  }

  function enterStep(a, b) {
    const before = new Set([
      ...named(a, "fade").keys(),
      ...named(a, "drawon").keys(),
    ]);
    const fresh = (kind) =>
      [...named(b, kind)].filter(([k]) => !before.has(k)).map(([, g]) => g);
    const fades = fresh("fade");
    const draws = fresh("drawon");
    if (fades.length === 0 && draws.length === 0) {
      return null;
    }
    const lines = [];
    const rest = [];
    for (const g of draws) {
      for (const el of g.querySelectorAll("path, use, image")) {
        const p = paint(el);
        if (el.tagName === "path" && p.fill.raw === "none" && p.stroke.raw !== "none") {
          const len = el.getTotalLength();
          el.style.strokeDasharray = String(len);
          lines.push({ el, len });
        } else {
          rest.push(el);
        }
      }
    }
    const step = {
      duration: DURATION.enter,
      render(t) {
        const e = ease(t);
        for (const g of fades) {
          g.style.opacity = String(e);
        }
        for (const { el, len } of lines) {
          el.style.strokeDashoffset = String(len * (1 - e));
        }
        for (const el of rest) {
          el.style.opacity = String(smooth(0.6, 1, t));
        }
      },
      cleanup() {
        for (const el of [...fades, ...rest, ...lines.map((l) => l.el)]) {
          el.style.opacity =
            el.style.strokeDasharray =
            el.style.strokeDashoffset =
              "";
        }
      },
    };
    step.render(0);
    return step;
  }

  function go(delta) {
    finish();
    const i = current + delta;
    if (i < 0 || i >= pages.length) {
      return;
    }
    deckMarks.clear();
    tellMarks({ clear: true });
    const a = pages[current];
    const b = pages[i];
    if (sameFrame(a, b)) {
      carryVideos(a);
    } else {
      carried = new Map();
    }
    pauseVideos(a);
    setVideosShown(a, false);
    const direction = delta > 0 ? DIRECTION.forward : DIRECTION.backward;
    const main =
      zoomStep(a, b) ?? morphStep(a, b) ?? frameStep(a, b, direction);
    if (!main) {
      setCurrent(i);
    }
    const enter = direction === DIRECTION.forward ? enterStep(a, b) : null;
    const reveal = {
      duration: 1,
      render() {},
      cleanup() {
        mountVideos(b);
        setVideosShown(b, true);
        resumeVideos(b);
      },
    };
    run([main, enter, reveal].filter(Boolean));
  }

  let skipClick = false;

  function setupMarks() {
    const slide = pages[0].querySelector("svg");
    const { width, height } = slide.viewBox.baseVal;
    document.getElementById("deck").style.setProperty("--kn-ratio", `${width} / ${height}`);
    marks.setAttribute("viewBox", slide.getAttribute("viewBox"));
    return markLayer(marks);
  }

  const deckMarks = setupMarks();

  function remoteMark({ action, x, y, mode: next }) {
    closeHelp();
    if (action === "mode" && Object.values(MODE).includes(next)) {
      deckMarks.setMode(next);
      return;
    }
    if (action === "clear") {
      deckMarks.clear();
      return;
    }
    if (REMOTE_MARKS.has(action)) {
      deckMarks[action](new DOMPoint(x, y));
    }
  }

  document.addEventListener("pointerdown", (ev) => {
    skipClick = false;
    if (nativeWindow && ev.metaKey) {
      skipClick = true;
      nativeWindow.postMessage("drag");
      return;
    }
    if (deckMarks.mode !== MODE.pen || ev.button !== 0 || help.classList.contains("open")) {
      return;
    }
    skipClick = true;
    deckMarks.down(deckMarks.point(ev));
  });
  document.addEventListener("pointermove", (ev) => {
    if (deckMarks.mode === MODE.normal) {
      return;
    }
    deckMarks.move(deckMarks.point(ev));
  });
  for (const type of ["pointerup", "pointercancel"]) {
    document.addEventListener(type, () => {
      deckMarks.up();
    });
  }
  document.documentElement.addEventListener("pointerleave", () => {
    deckMarks.leave();
  });

  function toggleFullscreen() {
    if (!document.fullscreenEnabled) {
      return;
    }
    if (document.fullscreenElement) {
      document.exitFullscreen();
      return;
    }
    document.documentElement.requestFullscreen();
  }

  const help = document.getElementById("help");

  function toggleHelp() {
    help.classList.toggle("open");
  }

  function closeHelp() {
    help.classList.remove("open");
  }

  document.addEventListener("keydown", (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || document.fullscreenElement?.tagName === "VIDEO") {
      return;
    }
    if (ev.repeat && ["?", "p", "l", "f", "n", "v"].includes(ev.key)) {
      return;
    }
    if (ev.key === "?") {
      toggleHelp();
    } else if (ev.key === "Escape" && help.classList.contains("open")) {
      closeHelp();
    } else if (ev.key === "Escape") {
      deckMarks.setMode(MODE.normal);
      tellMarks();
    } else if (ev.key === "p") {
      deckMarks.toggle(MODE.pen);
      tellMarks();
    } else if (ev.key === "l") {
      deckMarks.toggle(MODE.laser);
      tellMarks();
    } else if (ev.key === "v") {
      toggleVideo();
    } else if (ev.key === "c") {
      deckMarks.clear();
      tellMarks({ clear: true });
    } else if (ev.key === "f") {
      toggleFullscreen();
    } else if (ev.key === "n") {
      openNotes();
    } else if (["ArrowRight", "PageDown", " "].includes(ev.key)) {
      go(1);
    } else if (["ArrowLeft", "PageUp"].includes(ev.key)) {
      go(-1);
    }
  });
  document.addEventListener("click", (ev) => {
    if (ev.target.closest("a")) {
      return;
    }
    if (help.classList.contains("open")) {
      closeHelp();
      return;
    }
    if (skipClick) {
      return;
    }
    go(1);
  });

  document.body.dataset.fullscreen = String(Boolean(document.fullscreenEnabled));
  document.body.dataset.native = String(Boolean(nativeWindow));
  document.body.dataset.notes = String(HAS_NOTES);
  document.body.dataset.credit = String(HAS_CREDIT);
  deckMarks.setMode(nativeWindow ? MODE.laser : MODE.normal);
  setCurrent(startPage());
  setVideosShown(pages[current], true);
  window.kinema = {
    go,
    get page() {
      return current + 1;
    },
    get busy() {
      return steps.length > 0;
    },
    get mode() {
      return deckMarks.mode;
    },
    get marks() {
      return deckMarks.count;
    },
    mark: remoteMark,
    video: toggleVideo,
    tellMarks,
  };
})();
