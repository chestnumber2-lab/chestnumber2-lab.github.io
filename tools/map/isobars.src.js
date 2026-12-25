import { contours } from "d3-contour";
// Pressure lines every 2 hPa from two forecast steps, returned as GeoJSON.
export function isobars(A, B, mix) {
  const g = A.g, K = 2, nx = Math.floor(g.nx / K), ny = Math.floor(g.ny / K), v = (F, i) => F.range[0] + F.q[i] / 254 * (F.range[1] - F.range[0]);
  let z = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const p = j * K * g.nx + i * K; z[j * nx + i] = v(A, p) * (1 - mix) + v(B, p) * mix; }
  const R = 2;
  for (let pass = 0; pass < 2; pass++) for (const [st, len, other, ost] of [[1, nx, ny, nx], [nx, ny, nx, 1]]) { // smooth out terrain noise
    const o = new Float64Array(z.length);
    for (let a = 0; a < other; a++) for (let b = 0; b < len; b++) { let s = 0, n = 0; for (let k = Math.max(0, b - R); k <= Math.min(len - 1, b + R); k++) { s += z[a * ost + k * st]; n++; } o[a * ost + b * st] = s / n; }
    z = o;
  }
  let lo = Infinity, hi = -Infinity; for (const x of z) { if (x < lo) lo = x; if (x > hi) hi = x; }
  const th = []; for (let t = Math.ceil(lo / 2) * 2; t <= hi; t += 2) th.push(t);
  const D = (g.east - g.west) / (g.nx - 1) * K, features = [], edge = ([x, y]) => x < .6 || y < .6 || x > nx - .6 || y > ny - .6;
  for (const c of contours().size([nx, ny]).thresholds(th)(z)) for (const poly of c.coordinates) for (const ring of poly) {
    let part = []; const push = () => { if (part.length > 12) features.push({ type: "Feature", properties: { v: c.value }, geometry: { type: "LineString", coordinates: part } }); part = []; };
    for (const p of ring) { if (edge(p)) push(); else part.push([+(g.west + (p[0] - .5) * D).toFixed(3), +(g.north - (p[1] - .5) * D).toFixed(3)]); }
    push();
  }
  return { type: "FeatureCollection", features };
}
