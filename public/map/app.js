// Hawa: animated weather map. Plain JavaScript, no build step.
import { WeatherLayer, compileRamp } from "./gl.js";
import { isobars } from "./isobars.js";

const DATA = new URLSearchParams(location.search).get("data") || "data/";
const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const store = {
  get(k, d) { try { return localStorage.getItem("hawa." + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("hawa." + k, v); } catch { /* private mode */ } },
};

/* ---------- What each layer looks like ---------- */
const UNITS = { kmh: ["km/h", 3.6], kt: ["kt", 1.943844], ms: ["m/s", 1] };
const ICON = {
  wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7"/>',
  gust: '<path d="M3 8h9a3 3 0 1 0-3-3M3 12h16M15 8l4 4-4 4M3 16h7"/>',
  rain: '<path d="M7 14a4 4 0 1 1 .8-7.9A5 5 0 0 1 17 7.500a3.300 3.300 0 0 1 0 6.500M8 17l-1 3M12 17l-1 3M16 17l-1 3"/>',
  temp: '<path d="M10 13.500V5a2 2 0 1 1 4 0v8.500a4 4 0 1 1-4 0zM12 9v8"/>',
  cloud: '<path d="M7 18a4 4 0 1 1 .8-7.900A5 5 0 0 1 17 11a3.500 3.500 0 0 1 0 7z"/>',
  rh: '<path d="M12 3c3.500 4.500 6 7.300 6 11a6 6 0 0 1-12 0c0-3.700 2.500-6.500 6-11z"/>',
  msl: '<circle cx="12" cy="13" r="8"/><path d="M12 13l4-4M12 5V3"/>',
};
// stops: [value, r, g, b, opacity]
const LAYERS = {
  wind: { name: "Wind", bands: 2, wind: true, levels: true, ticks: [0, 5, 10, 15, 20, 30], ticksHigh: [0, 10, 20, 35, 50, 70],
    stops: [[0, 58, 84, 128, .8], [3, 53, 118, 150, .8], [6, 49, 148, 128, .8], [9, 90, 166, 78, .82], [12, 186, 176, 62, .85], [16, 214, 124, 50, .88], [21, 200, 66, 72, .9], [28, 164, 52, 132, .9], [40, 112, 70, 176, .92], [55, 116, 134, 206, .92], [80, 214, 224, 240, .95]] },
  gust: { name: "Gusts", bands: 1, wind: true, ticks: [0, 5, 10, 15, 20, 30], like: "wind" },
  rain: { name: "Rain", bands: 1, sqrt: true, unit: "mm in 3 h", ticks: [0, .5, 2, 5, 15, 40, 80],
    stops: [[0, 40, 66, 84, .55], [.15, 44, 78, 100, .6], [.5, 60, 128, 178, .8], [2, 52, 160, 190, .88], [5, 62, 170, 110, .9], [10, 180, 186, 62, .92], [20, 226, 140, 50, .94], [40, 206, 62, 62, .95], [80, 156, 50, 150, .96]] },
  temp: { name: "Temperature", bands: 1, levels: true, unit: "°C", ticks: [-20, -10, 0, 10, 20, 30, 40], ticksHigh: [-60, -40, -20, 0, 20, 40],
    stops: [[-65, 140, 130, 170, .9], [-40, 122, 92, 176, .9], [-25, 92, 88, 186, .9], [-12, 70, 116, 200, .88], [-2, 90, 164, 214, .88], [2, 86, 172, 182, .86], [10, 72, 158, 122, .85], [18, 140, 176, 78, .85], [25, 220, 190, 74, .87], [31, 230, 142, 54, .89], [37, 212, 82, 52, .91], [43, 160, 40, 66, .93], [50, 96, 22, 60, .95]] },
  cloud: { name: "Cloud", bands: 1, unit: "% of sky", ticks: [0, 25, 50, 75, 100],
    stops: [[0, 34, 66, 92, .35], [20, 62, 92, 114, .5], [50, 124, 146, 160, .72], [80, 186, 199, 207, .86], [100, 226, 232, 236, .92]] },
  rh: { name: "Humidity", bands: 1, unit: "%", ticks: [0, 20, 40, 60, 80, 100],
    stops: [[0, 150, 88, 48, .88], [20, 190, 140, 78, .86], [40, 188, 178, 122, .82], [60, 104, 162, 130, .84], [80, 50, 126, 150, .88], [100, 44, 70, 140, .92]] },
  msl: { name: "Pressure", bands: 1, unit: "hPa", ticks: [990, 1000, 1010, 1020, 1030],
    stops: [[980, 92, 60, 140, .88], [992, 72, 98, 172, .86], [1002, 66, 142, 164, .84], [1010, 104, 164, 124, .82], [1016, 190, 180, 92, .84], [1024, 208, 126, 62, .87], [1036, 168, 62, 56, .9]] },
};
LAYERS.gust.stops = LAYERS.wind.stops;
const HEIGHTS = { sfc: ["Surface", ""], 850: ["850", "1.5 km"], 700: ["700", "3 km"], 500: ["500", "5.5 km"], 300: ["300", "9 km"], 200: ["200", "12 km"] };

/* ---------- State ---------- */
const S = { layer: "wind", level: "sfc", hour: 0, unit: store.get("unit", "kmh"),
  particles: store.get("part", matchMedia("(prefers-reduced-motion: reduce)").matches ? "0" : "1") === "1",
  iso: store.get("iso", "0") === "1", point: null, playing: false };
if (!UNITS[S.unit]) S.unit = "kmh";
let M, map, runMs, lastHour, layerGL, places = [], marker;

const IST = "Asia/Kolkata";
const fmt = (o) => { const f = new Intl.DateTimeFormat("en-GB", { timeZone: IST, ...o }); return (ms) => f.format(new Date(ms)); };
const fDay = fmt({ weekday: "short", day: "numeric", month: "short" }), fTime = fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fHour = fmt({ hour: "2-digit", hourCycle: "h23" }), fShort = fmt({ weekday: "short", day: "numeric" });
const at = (h) => runMs + h * 3600e3;

/* ---------- Notices ---------- */
let noticeTimer;
function notice(text, ms) {
  clearTimeout(noticeTimer);
  $("notice").textContent = text || ""; $("notice").hidden = !text;
  if (text && ms) noticeTimer = setTimeout(() => standing(), ms);
}
function standing() { // messages that stay
  if (M?.sample) return notice("Test data, not a real forecast");
  const age = M ? (Date.now() - runMs) / 3600e3 : 0;
  notice(age > 36 ? `This forecast is ${Math.floor(age / 24)} day${age >= 48 ? "s" : ""} old. Newer data has not arrived.` : "");
}

/* ---------- Loading data ---------- */
async function gunzip(url) {
  const r = await fetch(url);
  if (!r.ok) throw Object.assign(new Error("HTTP " + r.status), { status: r.status });
  return new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
const cache = new Map();
function frame(name, level, step) {
  const key = `${name}_${level}_${step}`;
  let hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
  const g = M.grids[level === "sfc" ? "sfc" : "pl"], bands = LAYERS[name].bands;
  hit = gunzip(`${DATA}${M.run_id}/${key}.wx`).then((buf) => {
    const range = new Float32Array(buf.slice(0, 8 * bands)), q = new Uint8Array(buf, 8 * bands), n = g.nx * g.ny;
    if (q.length !== n * bands) throw new Error("unexpected file size");
    for (let b = 0; b < bands; b++) for (let j = 0; j < g.ny; j++) {
      let p = b * n + j * g.nx;
      for (let i = 1; i < g.nx; i++) q[p + i] = (q[p + i] + q[p + i - 1]) & 255;
    }
    return { key, g, bands, range, q };
  });
  hit.catch((e) => { cache.delete(key); if (e.status === 404) checkNewRun(); });
  cache.set(key, hit);
  if (cache.size > 70) { const old = cache.keys().next().value; const f = cache.get(old); cache.delete(old); f.then((x) => layerGL?.forget(x)).catch(() => {}); }
  return hit;
}
let checking = false;
async function checkNewRun() { // the site was updated while this page was open
  if (checking) return; checking = true;
  try { const m = await (await fetch(DATA + "manifest.json", { cache: "no-store" })).json(); if (m.run_id !== M.run_id) location.reload(); } catch { /* offline */ }
  setTimeout(() => { checking = false; }, 60e3);
}
function bracket(hour) { // the two forecast steps around an hour
  const s = M.steps; let k = 0;
  while (k < s.length - 2 && s[k + 1] <= hour) k++;
  return [s[k], s[k + 1], clamp((hour - s[k]) / (s[k + 1] - s[k]), 0, 1)];
}

/* ---------- Drawing the current view ---------- */
let ticket = 0, windNow = null;
async function refresh() {
  const id = ++ticket, L = LAYERS[S.layer], level = L.levels ? S.level : "sfc";
  const [a, b, mix] = bracket(S.hour);
  try {
    const [A, B, WA, WB] = await Promise.all([frame(S.layer, level, a), frame(S.layer, level, b), frame("wind", level, a), frame("wind", level, b)]);
    if (id !== ticket) return true;
    layerGL.show(A, B, mix, S.layer, L.sqrt);
    windNow = { A: WA, B: WB, mix };
    buildField();
    if (S.iso) drawIso(id);
    if (!standingShown) { standingShown = true; standing(); }
    return true;
  } catch (e) {
    if (id === ticket) { console.error(e); standingShown = false; notice("Could not load this part of the forecast. Check your connection.", 6000); }
    return false;
  }
}
let standingShown = false, isoTimer;
function drawIso(id) {
  clearTimeout(isoTimer);
  isoTimer = setTimeout(async () => {
    const [a, b, mix] = bracket(S.hour);
    try {
      const F = await Promise.all([frame("msl", "sfc", a), frame("msl", "sfc", b)]);
      if (id === ticket && S.iso) map.getSource("iso").setData(isobars(F[0], F[1], mix));
    } catch { /* main layer reports errors */ }
  }, S.playing ? 0 : 60);
}
function sampler(F) { // value at fractional grid position, null where there is no data
  const { g, q, range } = F, n = g.nx * g.ny;
  return (b, x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.ny - 1) return null;
    const p = b * n + j * g.nx + i, v = [q[p], q[p + 1], q[p + g.nx], q[p + g.nx + 1]];
    if (v[0] === 255 || v[1] === 255 || v[2] === 255 || v[3] === 255) return null;
    const fx = x - i, fy = y - j, lo = range[2 * b], hi = range[2 * b + 1];
    return lo + ((v[0] * (1 - fx) + v[1] * fx) * (1 - fy) + (v[2] * (1 - fx) + v[3] * fx) * fy) / 254 * (hi - lo);
  };
}

/* ---------- Moving wind lines ---------- */
const cv = $("particles"), cx = cv.getContext("2d");
let W = 0, H = 0, dpr = 1, field = null, parts = [], moving = false;
const CELL = 10;
function resize() {
  document.documentElement.style.setProperty("--bar", $("bar").offsetHeight + "px");
  const strip = getComputedStyle($("layers")).flexDirection === "row" ? $("layers").offsetHeight : 0; // phone layout
  document.documentElement.style.setProperty("--foot", $("bar").offsetHeight + strip + "px");
  dpr = Math.min(devicePixelRatio || 1, 2);
  W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function buildField() { // wind for every 10th screen pixel, so animating is cheap
  if (!windNow || !S.particles) { field = null; cx.clearRect(0, 0, W, H); return; }
  const { A, B, mix } = windNow, g = A.g, sa = sampler(A), sb = sampler(B);
  const nw = Math.ceil(W / CELL) + 2, nh = Math.ceil(H / CELL) + 2, f = new Float32Array(nw * nh * 2).fill(NaN);
  const dx = (g.nx - 1) / (g.east - g.west), dy = (g.ny - 1) / (g.north - g.south);
  const lon0 = map.unproject([0, 0]).lng, lonW = map.unproject([W, 0]).lng;
  for (let j = 0; j < nh; j++) {
    const y = (g.north - map.unproject([0, j * CELL]).lat) * dy;
    for (let i = 0; i < nw; i++) {
      const x = (lon0 + (lonW - lon0) * i * CELL / W - g.west) * dx, u0 = sa(0, x, y), u1 = sb(0, x, y);
      if (u0 === null || u1 === null) continue;
      f[2 * (j * nw + i)] = u0 + (u1 - u0) * mix;
      f[2 * (j * nw + i) + 1] = sa(1, x, y) * (1 - mix) + sb(1, x, y) * mix;
    }
  }
  field = { f, nw };
  const want = Math.round(clamp(W * H / 260, 900, 5200));
  while (parts.length < want) parts.push(spawn({}));
  parts.length = want;
}
function spawn(p) { p.x = Math.random() * W; p.y = Math.random() * H; p.age = Math.random() * 90 | 0; return p; }
let lastT = 0;
function animate(t) {
  requestAnimationFrame(animate);
  if (document.hidden || !field || moving || t - lastT < 14) return;
  const dt = Math.min(2.5, (t - lastT) / 16.7); lastT = t;
  cx.globalCompositeOperation = "destination-in"; cx.fillStyle = `rgba(0,0,0,${Math.pow(.905, dt)})`; cx.fillRect(0, 0, W, H);
  cx.globalCompositeOperation = "source-over";
  const high = S.level !== "sfc" && LAYERS[S.layer].levels, k = (high ? .085 : .17) * Math.pow(1.13, map.getZoom() - 4) * dt, { f, nw } = field;
  const light = S.layer === "cloud";
  cx.strokeStyle = light ? "rgba(16,40,60,.75)" : "rgba(255,255,255,.72)"; cx.lineWidth = 1.15; cx.beginPath();
  for (const p of parts) {
    if (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H || ++p.age > 95) { spawn(p); p.age = 0; continue; }
    const c = 2 * ((p.y / CELL | 0) * nw + (p.x / CELL | 0)), fx = p.x / CELL % 1, fy = p.y / CELL % 1, d = 2 * nw;
    const w0 = (1 - fx) * (1 - fy), w1 = fx * (1 - fy), w2 = (1 - fx) * fy, w3 = fx * fy;
    const u = f[c] * w0 + f[c + 2] * w1 + f[c + d] * w2 + f[c + d + 2] * w3;
    const v = f[c + 1] * w0 + f[c + 3] * w1 + f[c + d + 1] * w2 + f[c + d + 3] * w3;
    if (u !== u) { spawn(p); continue; }
    const nx = p.x + u * k, ny = p.y - v * k;
    cx.moveTo(p.x, p.y); cx.lineTo(nx, ny); p.x = nx; p.y = ny;
  }
  cx.stroke();
}

/* ---------- Controls ---------- */
const windText = (ms) => Math.round(ms * UNITS[S.unit][1]);
function drawLegend() {
  const L = LAYERS[S.layer], high = L.levels && S.level !== "sfc", ticks = high && L.ticksHigh || L.ticks, ramp = compileRamp(L.stops);
  const lo = ticks[0], hi = ticks[ticks.length - 1], cols = [];
  const seg = ticks.length - 1;
  for (let i = 0; i <= 40; i++) { const s = i / 40 * seg, k = Math.min(seg - 1, s | 0); const c = ramp.at(ticks[k] + (ticks[k + 1] - ticks[k]) * (s - k)); cols.push(`rgb(${c[0]},${c[1]},${c[2]})`); }
  $("legend").style.background = `linear-gradient(90deg,${cols})`;
  $("legend").innerHTML = ticks.map((t, k) => `<span style="left:${k / seg * 100}%">${L.wind ? windText(t) : t}${k === seg && !(L.unit || "").startsWith("%") ? "+" : ""}</span>`).join("");
  $("unit").textContent = L.wind ? UNITS[S.unit][0] : L.unit;
  $("legend").setAttribute("aria-label", `Colour scale from ${lo} to ${hi}`);
}
function drawButtons() {
  $("layers").innerHTML = Object.keys(LAYERS).filter((k) => M.layers.includes(k)).map((k) => `<button data-k="${k}" aria-pressed="${k === S.layer}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>${LAYERS[k].name}</button>`).join("");
  $("side").hidden = !LAYERS[S.layer].levels;
  $("levels").innerHTML = ["sfc", ...M.levels].map((l) => `<button data-l="${l}" aria-pressed="${String(l) === S.level}">${HEIGHTS[l][0]}${HEIGHTS[l][1] ? `<small>${HEIGHTS[l][1]}</small>` : ""}</button>`).join("");
}
function setLayer(k, l) {
  S.layer = k; if (l) S.level = l;
  drawButtons(); drawLegend(); refresh(); saveHash();
  $("layers").querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "center" });
}
function setHour(h) {
  S.hour = clamp(h, 0, lastHour);
  const r = Math.round(S.hour), ms = at(r);
  $("slider").value = r; $("when").textContent = `${fDay(ms)}, ${fTime(ms)} IST`;
  $("slider").setAttribute("aria-valuetext", $("when").textContent);
  const box = $("track").clientWidth, w = $("when").offsetWidth;
  $("when").style.left = clamp(r / lastHour * box - w / 2, 0, box - w) + "px";
  const cur = document.getElementById("p-cur"); if (cur) cur.setAttribute("x", 46 * Math.round(S.hour / 3));
  return refresh();
}
function buildDays() {
  let html = "", start = 0;
  const label = (h) => fShort(at(h));
  for (let h = 1; h <= lastHour + 1; h++) if (h > lastHour || label(h) !== label(start)) {
    const w = (Math.min(h, lastHour) - start) / lastHour * 100;
    html += `<span style="left:${start / lastHour * 100}%;width:${w}%">${w > 9 ? label(start) : ""}</span>`; start = h;
  }
  $("days").innerHTML = html;
}
async function play() {
  S.playing = !S.playing; document.body.classList.toggle("playing", S.playing);
  $("play").setAttribute("aria-label", S.playing ? "Pause forecast" : "Play forecast");
  let last = performance.now();
  if (S.playing && S.hour >= lastHour) S.hour = 0;
  while (S.playing) {
    if (!await setHour(S.hour)) { if (S.playing) play(); break; }
    await new Promise(requestAnimationFrame);
    const [, b] = bracket(S.hour), now = performance.now(), i = M.steps.indexOf(b), lv = LAYERS[S.layer].levels ? S.level : "sfc";
    for (const n of M.steps.slice(i + 1, i + 3)) { frame(S.layer, lv, n).catch(() => {}); frame("wind", lv, n).catch(() => {}); }
    S.hour += Math.min(120, now - last) / 1000 * 5; last = now; // 5 forecast hours per second
    if (S.hour >= lastHour) { await setHour(lastHour); if (S.playing) play(); }
  }
  setHour(Math.round(S.hour)); saveHash();
}
let hashTimer;
function saveHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const c = map.getCenter(), p = S.point;
    const h = [S.layer, S.level, c.lat.toFixed(2), c.lng.toFixed(2), map.getZoom().toFixed(1), Math.round(at(Math.round(S.hour)) / 3600e3)];
    if (p) h.push(p.lat.toFixed(3), p.lng.toFixed(3));
    history.replaceState(null, "", location.pathname + location.search + "#" + h.join(","));
  }, 250);
}
function readHash() {
  const h = location.hash.slice(1).split(","); if (h.length < 6) return null;
  const n = h.slice(2).map(Number); if (n.some((x) => !isFinite(x))) return null;
  if (M.layers.includes(h[0])) S.layer = h[0];
  if (HEIGHTS[h[1]]) S.level = h[1];
  const point = n.length >= 6 && inArea(n[4], n[5]) ? { lat: n[4], lng: n[5] } : null;
  return { center: [clamp(n[1], 58, 104), clamp(n[0], 0, 42)], zoom: clamp(n[2], 3, 10), hour: n[3] - runMs / 3600e3, point };
}
const inArea = (lat, lng) => { const g = M.grids.sfc; return lat >= g.south && lat <= g.north && lng >= g.west && lng <= g.east; };

/* ---------- Search and place names ---------- */
const plain = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function km(a, b, c, d) { const r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return 6371 * Math.hypot(x, y); }
function nameFor(lat, lng) {
  let best = null, bd = 1e9;
  for (const p of places) { const d = km(lat, lng, p[2], p[3]); if (d < bd) { bd = d; best = p; } }
  const pos = `${Math.abs(lat).toFixed(2)}°${lat < 0 ? "S" : "N"} ${lng.toFixed(2)}°E`;
  if (!best || bd > 150) return [pos, ""];
  return bd < 6 ? [best[0], `${best[1]}, ${pos}`] : [`${Math.round(bd)} km from ${best[0]}`, `${best[1]}, ${pos}`];
}
function search(q) {
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*°?\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*°?\s*$/);
  if (m) return inArea(+m[1], +m[2]) ? [[`${m[1]}, ${m[2]}`, "Coordinates", +m[1], +m[2], 0]] : [];
  const s = plain(q.trim()); if (s.length < 2) return null;
  const A = [], B = [];
  for (const p of places) { const n = plain(p[0]); if (n.startsWith(s)) A.push(p); else if (n.includes(s) || plain(p[1]).startsWith(s)) B.push(p); }
  return A.concat(B).slice(0, 7);
}
let found = [];
function showResults() {
  const r = search($("q").value), ul = $("results"); ul.replaceChildren(); ul.hidden = !r; found = r || [];
  if (!r) return;
  if (!r.length) { const li = document.createElement("li"); li.className = "none"; li.textContent = "No match. Try a nearby town, or tap the map."; ul.append(li); }
  r.forEach((p) => { const li = document.createElement("li"), b = document.createElement("button"), s = document.createElement("small"); b.textContent = p[0]; s.textContent = p[1]; b.append(s); b.onclick = () => pick(p); li.append(b); ul.append(li); });
}
function pick(p) { $("q").value = ""; $("results").hidden = true; $("q").blur(); goTo(p[2], p[3]); }
function goTo(lat, lng) { openPoint(lat, lng); map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 6.500), offset: [0, innerWidth < 760 ? -110 : -60], duration: 1200 }); }

/* ---------- Point forecast ---------- */
async function loadPoint(lat, lng) {
  const g = M.grids.sfc, d = (g.nx - 1) / (g.east - g.west), i = Math.round((lng - g.west) * d), j = Math.round((g.north - lat) * d), K = M.block;
  const bj = j / K | 0, bi = i / K | 0, rows = Math.min(K, g.ny - bj * K), cols = Math.min(K, g.nx - bi * K), T = M.steps.length;
  const a = new Int16Array(await gunzip(`${DATA}${M.run_id}/pt/${bj}_${bi}.wx`)), out = {};
  Object.entries(M.point).forEach(([n, mul], v) => { const o = ((v * rows + (j - bj * K)) * cols + (i - bi * K)) * T; out[n] = Array.from(a.subarray(o, o + T), (x) => x === -32768 ? null : x / mul); });
  if (M.elev) out.elev = await elevation(i, j).catch(() => null);
  return out;
}
let elevP;
async function elevation(i, j) {
  const g = M.grids.sfc;
  elevP ||= gunzip(`${DATA}${M.run_id}/elev.wx`).then((b) => { const q = new Uint8Array(b, 8); for (let y = 0; y < g.ny; y++) for (let x = 1; x < g.nx; x++) q[y * g.nx + x] += q[y * g.nx + x - 1]; return [new Float32Array(b.slice(0, 8)), q]; });
  const [r, q] = await elevP; return r[0] + q[j * g.nx + i] / 254 * (r[1] - r[0]);
}
let pTicket = 0;
async function openPoint(lat, lng) {
  if (!inArea(lat, lng)) return notice("The forecast covers South Asia only.", 4000);
  const id = ++pTicket; S.point = { lat, lng };
  marker ||= new maplibregl.Marker({ element: Object.assign(document.createElement("div"), { className: "pin" }) });
  marker.setLngLat([lng, lat]).addTo(map);
  const [n, s] = nameFor(lat, lng);
  $("p-name").textContent = n; $("p-sub").textContent = s; $("point").hidden = false; document.body.classList.add("has-point");
  $("p-body").innerHTML = '<p class="msg">Loading forecast…</p>'; saveHash();
  try {
    const d = await loadPoint(lat, lng); if (id !== pTicket) return;
    S.point.d = d;
    if (d.elev != null && d.elev > 300) $("p-sub").textContent += `. Model ground height ${Math.round(d.elev / 50) * 50} m`;
    drawPoint(true);
  } catch (e) { console.error(e); if (id === pTicket) $("p-body").innerHTML = '<p class="msg">Could not load the forecast here. Check your connection and tap again.</p>'; if (e.status === 404) checkNewRun(); }
}
function closePoint() { pTicket++; S.point = null; marker?.remove(); $("point").hidden = true; document.body.classList.remove("has-point"); saveHash(); }
function drawPoint(scroll) {
  const d = S.point?.d; if (!d) return;
  const C = 46, n = M.steps.length, w = C * n, ramp = compileRamp(LAYERS.wind.stops), tr = compileRamp(LAYERS.temp.stops);
  const t0 = Math.min(...d.t), t1 = Math.max(...d.t), Y = (t) => 92 - (t - t0) / Math.max(4, t1 - t0) * 28;
  const T = (x, y, s, o = "") => `<text x="${x}" y="${y}" text-anchor="middle" fill="#f1f6f8" font-size="14" ${o}>${s}</text>`;
  let o = "", prev = "";
  for (let k = 0; k < n; k++) {
    const x = k * C, m = x + C / 2, ms = at(M.steps[k]), hr = +fHour(ms), day = fDay(ms);
    if (hr < 6 || hr >= 18) o += `<rect x="${x}" y="22" width="${C}" height="176" fill="#0b1922"/>`;
    if (day !== prev) { o += `<line x1="${x}" y1="0" x2="${x}" y2="198" stroke="#2e4c5e"/><text x="${x + 6}" y="16" fill="#ffb02e" font-size="14" font-weight="700">${n - k > 2 ? day : ""}</text>`; prev = day; }
    o += T(m, 38, fTime(ms), 'style="fill:#a9c0cc;font-size:13px"');
    const c = tr.at(d.t[k]);
    if (k) o += `<line x1="${m - C}" y1="${Y(d.t[k - 1])}" x2="${m}" y2="${Y(d.t[k])}" stroke="rgb(${c.slice(0, 3)})" stroke-width="3" stroke-linecap="round"/>`;
    o += T(m, Y(d.t[k]) - 8, Math.round(d.t[k]) + "°", 'font-weight="700"');
    const r = d.rain[k]; if (r >= .1) { const h = clamp(Math.sqrt(r) * 6, 3, 30); o += `<rect x="${x + 8}" y="${130 - h}" width="${C - 16}" height="${h}" rx="2" fill="#4fa3d8"/>` + T(m, 143, r < 10 ? r.toFixed(1) : Math.round(r), 'style="font-size:12.500px"'); }
    const cl = d.cloud[k]; o += `<rect x="${x}" y="100" width="${C}" height="4" fill="#dfe8ec" opacity="${(cl / 100).toFixed(2)}"/>`;
    const sp = Math.hypot(d.u[k], d.v[k]), wc = ramp.at(sp), dir = Math.atan2(d.u[k], d.v[k]) * 180 / Math.PI;
    o += `<rect x="${x}" y="150" width="${C + .5}" height="26" fill="rgb(${wc.slice(0, 3)})"/><path transform="translate(${x + 13},163) rotate(${dir.toFixed(0)})" d="M0 7V-6M-3.500-2L0-6.500 3.500-2" stroke="#fff" stroke-width="1.800" fill="none" stroke-linecap="round"/>` + T(x + 31, 168, windText(sp), 'font-weight="700" style="paint-order:stroke;stroke:#0008;stroke-width:2.500px"');
    if (d.gust[k] != null) o += T(m, 192, windText(d.gust[k]), 'style="fill:#a9c0cc;font-size:13px"');
  }
  const body = $("p-body"), left = body.scrollLeft;
  body.innerHTML = `<svg width="${w}" height="218" viewBox="0 0 ${w} 218" role="img" aria-label="Five-day forecast"><rect id="p-cur" x="0" y="22" width="${C}" height="176" fill="#ffb02e" opacity=".22"/>${o}</svg>`;
  const key = document.createElementNS("http://www.w3.org/2000/svg", "text");
  key.setAttribute("y", 212); key.setAttribute("fill", "#a9c0cc"); key.setAttribute("font-size", "12.500");
  key.textContent = `Temperature °C, cloud (white line), rain mm in 3 h, wind and gusts ${UNITS[S.unit][0]}`; body.firstChild.append(key);
  const cur = body.querySelector("#p-cur"); cur.setAttribute("x", C * Math.round(S.hour / 3)); body.firstChild.insertBefore(cur, null); cur.style.pointerEvents = "none";
  const place = () => key.setAttribute("x", body.scrollLeft + 10); body.onscroll = place;
  body.scrollLeft = scroll ? C * Math.max(0, Math.round(S.hour / 3) - 1) : left; place();
  body.firstChild.onclick = (e) => { const k = Math.floor((e.clientX - body.firstChild.getBoundingClientRect().left) / C); if (S.playing) play(); setHour(M.steps[clamp(k, 0, n - 1)]); saveHash(); };
}

/* ---------- Base map ---------- */
function style() {
  const src = (f) => ({ type: "geojson", data: new URL(`base/${f}.geojson`, location.href).href });
  const font = ["Mukta"];
  return { version: 8, sources: { land: src("land"), borders: src("borders"), states: src("states"), rivers: src("rivers"), lakes: src("lakes"),
      iso: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      places: { type: "geojson", data: { type: "FeatureCollection", features: places.map((p) => ({ type: "Feature", properties: { n: p[0], p: p[4] }, geometry: { type: "Point", coordinates: [p[3], p[2]] } })) } } },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": "#16303f" } },
      { id: "land", type: "fill", source: "land", paint: { "fill-color": "#3a4a4c" } },
      { id: "lakes", type: "fill", source: "lakes", paint: { "fill-color": "#16303f" } },
      { id: "rivers", type: "line", source: "rivers", minzoom: 5, paint: { "line-color": "#10222e", "line-opacity": .45, "line-width": 1 } },
      { id: "coast", type: "line", source: "land", paint: { "line-color": "#0a161e", "line-width": ["interpolate", ["linear"], ["zoom"], 3, .8, 8, 1.800] } },
      { id: "states", type: "line", source: "states", paint: { "line-color": "#0a161e", "line-opacity": .55, "line-width": ["interpolate", ["linear"], ["zoom"], 3, .4, 8, 1.200], "line-dasharray": [3, 2] } },
      { id: "borders", type: "line", source: "borders", paint: { "line-color": "#0a161e", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1.200, 8, 2.400] } },
      { id: "iso", type: "line", source: "iso", paint: { "line-color": "#fff", "line-opacity": .85, "line-width": 1.100 } },
      { id: "iso-t", type: "symbol", source: "iso", layout: { "symbol-placement": "line", "text-field": ["to-string", ["get", "v"]], "text-font": font, "text-size": 12.500, "symbol-spacing": 260 }, paint: { "text-color": "#fff", "text-halo-color": "#10222e", "text-halo-width": 1.600 } },
      { id: "places", type: "symbol", source: "places", filter: [">=", ["get", "p"], ["step", ["zoom"], 2e6, 4.500, 9e5, 5.500, 4e5, 6.500, 1e5, 7.500, 3e4, 8.500, 0]],
        layout: { "text-field": ["get", "n"], "text-font": font, "text-size": ["interpolate", ["linear"], ["get", "p"], 1e4, 13, 1e7, 16], "symbol-sort-key": ["-", 0, ["get", "p"]], "text-padding": 5 },
        paint: { "text-color": "#fff", "text-halo-color": "rgba(12,26,36,.85)", "text-halo-width": 1.400 } },
    ] };
}

/* ---------- Start ---------- */
async function start() {
  if (typeof DecompressionStream === "undefined") return notice("This browser is too old for the map. Please update it, or use a current Chrome, Edge, Firefox or Safari.");
  try {
    const [m, p] = await Promise.all([fetch(DATA + "manifest.json", { cache: "no-cache" }), fetch("base/places.json")]);
    if (!m.ok) throw new Error("no manifest"); M = await m.json(); places = await p.json();
  } catch (e) { console.error(e); return notice("Forecast data is not available yet. Please try again later."); }
  runMs = Date.parse(M.run); lastHour = M.steps[M.steps.length - 1];
  await document.fonts.load("600 14px Mukta").catch(() => {});
  const h = readHash(), phone = innerWidth < 760, fill = Math.log2(innerWidth * 360 / (45 * 512)); // zoom at which the forecast area fills the width
  S.hour = clamp(Math.round(h ? h.hour : (Date.now() - runMs) / 3600e3), 0, lastHour);
  $("slider").max = lastHour; drawButtons(); drawLegend(); buildDays(); resize();
  try {
    map = new maplibregl.Map({ container: "map", style: style(), center: h?.center || (phone ? [80, 21.500] : [81, 22.500]), zoom: h?.zoom || (phone ? 3.700 : Math.max(4.200, fill)), minZoom: 3, maxZoom: 10,
      maxBounds: [[46, -12], [116, 50]], dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false, localIdeographFontFamily: "Mukta, sans-serif", fadeDuration: 0 });
  } catch (e) { console.error(e); return notice("The map needs WebGL. Turn on hardware acceleration in your browser settings, or try another browser."); }
  map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
  window.hawa = { map, S, M }; // handy for testing
  layerGL = new WeatherLayer(map, LAYERS);
  map.on("load", () => {
    map.addLayer(layerGL, "rivers");
    drawButtons(); drawLegend(); buildDays(); setHour(S.hour); requestAnimationFrame(animate);
    if (h?.point) openPoint(h.point.lat, h.point.lng);
  });
  map.on("movestart", () => { moving = true; cx.clearRect(0, 0, W, H); });
  map.on("moveend", () => { moving = false; cx.clearRect(0, 0, W, H); buildField(); saveHash(); });
  map.on("click", (e) => { $("opts").hidden = true; $("opts-btn").setAttribute("aria-expanded", "false"); openPoint(e.lngLat.lat, e.lngLat.lng); });
  addEventListener("resize", () => { resize(); buildField(); setHour(S.hour); });
  const run = new Date(runMs);
  $("run").textContent = `ECMWF run ${fDay(runMs)} ${String(run.getUTCHours()).padStart(2, "0")}Z`;

  $("layers").onclick = (e) => { const b = e.target.closest("button"); if (b) setLayer(b.dataset.k); };
  $("levels").onclick = (e) => { const b = e.target.closest("button"); if (b) setLayer(S.layer, b.dataset.l); };
  $("slider").oninput = (e) => { if (S.playing) play(); setHour(+e.target.value); };
  $("slider").onchange = saveHash;
  $("play").onclick = play;
  $("p-close").onclick = closePoint;
  $("q").oninput = showResults;
  $("q").onkeydown = (e) => { if (e.key === "Enter" && found[0]) pick(found[0]); if (e.key === "Escape") { $("results").hidden = true; e.target.blur(); } };
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest("#searchbox")) $("results").hidden = true; });
  $("locate").onclick = () => {
    if (!navigator.geolocation) return notice("This browser cannot share its location.", 4000);
    notice("Finding your location…");
    navigator.geolocation.getCurrentPosition((p) => { standing(); goTo(p.coords.latitude, p.coords.longitude); }, () => notice("Location is off or was refused. Search for your town instead.", 5000), { timeout: 12000, maximumAge: 300000 });
  };
  $("share").onclick = async () => {
    clearTimeout(hashTimer); saveHash(); await new Promise((r) => setTimeout(r, 300));
    try { if (navigator.share) await navigator.share({ title: `Weather: ${$("p-name").textContent}`, url: location.href }); else { await navigator.clipboard.writeText(location.href); notice("Link copied", 2500); } } catch (e) { if (e.name !== "AbortError") notice("Copy the link from the address bar to share it.", 4000); }
  };
  $("opts-btn").onclick = () => { const o = $("opts"); o.hidden = !o.hidden; $("opts-btn").setAttribute("aria-expanded", String(!o.hidden)); };
  for (const r of document.querySelectorAll("[name=unit]")) { r.checked = r.value === S.unit; r.onchange = () => { S.unit = r.value; store.set("unit", r.value); drawLegend(); drawPoint(); }; }
  $("o-part").checked = S.particles; $("o-part").onchange = (e) => { S.particles = e.target.checked; store.set("part", S.particles ? 1 : 0); buildField(); };
  $("o-iso").checked = S.iso; $("o-iso").onchange = (e) => { S.iso = e.target.checked; store.set("iso", S.iso ? 1 : 0); if (S.iso) refresh(); else { clearTimeout(isoTimer); map.getSource("iso").setData({ type: "FeatureCollection", features: [] }); } };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { checkNewRun(); standing(); } });
}
start();
