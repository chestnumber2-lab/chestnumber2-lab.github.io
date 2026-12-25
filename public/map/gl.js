// Draws a weather field on the map with WebGL: smooth in space and in time.
export function compileRamp(stops) {
  const lo = stops[0][0], hi = stops[stops.length - 1][0];
  const at = (v) => {
    if (v <= lo) return stops[0].slice(1); if (v >= hi) return stops[stops.length - 1].slice(1);
    let k = 0; while (stops[k + 1][0] < v) k++;
    const a = stops[k], b = stops[k + 1], f = (v - a[0]) / (b[0] - a[0]);
    return [1, 2, 3, 4].map((i) => i < 4 ? Math.round(a[i] + (b[i] - a[i]) * f) : a[i] + (b[i] - a[i]) * f);
  };
  return { lo, hi, at };
}
const merc = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2;
const VS = `attribute vec2 p; uniform mat4 m; varying highp vec2 w; void main(){ w=p; gl_Position=m*vec4(p,0.,1.); }`;
const FS = `precision highp float; varying highp vec2 w;
uniform sampler2D a,b,ramp; uniform vec2 n; uniform vec4 box; uniform vec4 ra,rb; uniform vec2 dom; uniform float mixT,two,sq;
vec4 px(sampler2D t, vec2 ij){ return texture2D(t,(ij+.5)/n); }
bool field(sampler2D t, vec4 r, vec2 g, out vec2 v){
  vec2 i=min(floor(g),n-2.), f=g-i;
  vec4 A=px(t,i),B=px(t,i+vec2(1,0)),C=px(t,i+vec2(0,1)),D=px(t,i+vec2(1,1));
  if(max(max(A.r,B.r),max(C.r,D.r))>.998) return false;
  vec2 q=mix(mix(A.rg,B.rg,f.x),mix(C.rg,D.rg,f.x),f.y)*255./254.;
  v=r.xz+q*(r.yw-r.xz); return true; }
void main(){
  float lat=degrees(2.*atan(exp(3.14159265*(1.-2.*w.y)))-1.57079633), lon=w.x*360.-180.;
  vec2 g=vec2((lon-box.x)/(box.y-box.x),(box.w-lat)/(box.w-box.z))*(n-1.);
  if(g.x<0.||g.y<0.||g.x>n.x-1.||g.y>n.y-1.) discard;
  vec2 u,v; if(!field(a,ra,g,u)||!field(b,rb,g,v)) discard;
  vec2 s=mix(u,v,mixT); float x=two>.5?length(s):s.x; if(sq>.5) x=x*x;
  float t=clamp((x-dom.x)/(dom.y-dom.x),0.,1.); if(sq>.5) t=sqrt(t);
  vec4 c=texture2D(ramp,vec2((t*511.+.5)/512.,.5));
  gl_FragColor=vec4(c.rgb*c.a,c.a); }`;

export class WeatherLayer {
  constructor(map, defs) { this.id = "weather"; this.type = "custom"; this.renderingMode = "2d"; this.map = map; this.defs = defs; this.tex = new Map(); this.ramps = {}; this.cur = null; }
  onAdd(map, gl) {
    this.gl = gl; this.tex.clear(); this.ramps = {};
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const P = this.P = gl.createProgram(); gl.attachShader(P, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(P, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(P);
    if (!gl.getProgramParameter(P, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(P));
    this.u = {}; for (const k of ["m", "a", "b", "ramp", "n", "box", "ra", "rb", "dom", "mixT", "two", "sq"]) this.u[k] = gl.getUniformLocation(P, k);
    this.buf = gl.createBuffer();
  }
  show(A, B, mix, name, sqrt) { this.cur = { A, B, mix, name, sqrt }; this.map.triggerRepaint(); }
  forget(F) { const t = this.tex.get(F.key); if (t && this.cur?.A !== F && this.cur?.B !== F) { this.gl.deleteTexture(t); this.tex.delete(F.key); } }
  upload(w, h, data, filter) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    return t;
  }
  texture(F) {
    let t = this.tex.get(F.key); if (t) return t;
    const n = F.g.nx * F.g.ny, d = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) { d[4 * i] = F.q[i]; d[4 * i + 1] = F.bands > 1 ? F.q[n + i] : 0; d[4 * i + 3] = 255; }
    t = this.upload(F.g.nx, F.g.ny, d, this.gl.NEAREST); this.tex.set(F.key, t); return t;
  }
  ramp(name, sqrt) {
    if (this.ramps[name]) return this.ramps[name];
    const r = compileRamp(this.defs[name].stops), d = new Uint8Array(512 * 4);
    for (let i = 0; i < 512; i++) { let f = i / 511; if (sqrt) f *= f; const c = r.at(r.lo + (r.hi - r.lo) * f); d.set([c[0], c[1], c[2], Math.round(c[3] * 255)], i * 4); }
    return this.ramps[name] = { t: this.upload(512, 1, d, this.gl.LINEAR), dom: [r.lo, r.hi] };
  }
  render(gl, args) {
    const c = this.cur; if (!c) return;
    const U = this.u, g = c.A.g, R = (F) => F.bands > 1 ? F.range : [F.range[0], F.range[1], 0, 1];
    gl.activeTexture(gl.TEXTURE0); const ta = this.texture(c.A), tb = this.texture(c.B), rp = this.ramp(c.name, c.sqrt);
    gl.useProgram(this.P);
    [ta, tb, rp.t].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniform1i(U.a, 0); gl.uniform1i(U.b, 1); gl.uniform1i(U.ramp, 2);
    gl.uniformMatrix4fv(U.m, false, args.defaultProjectionData.mainMatrix);
    gl.uniform2f(U.n, g.nx, g.ny); gl.uniform4f(U.box, g.west, g.east, g.south, g.north);
    gl.uniform4fv(U.ra, R(c.A)); gl.uniform4fv(U.rb, R(c.B)); gl.uniform2fv(U.dom, rp.dom);
    gl.uniform1f(U.mixT, c.mix); gl.uniform1f(U.two, c.A.bands > 1 ? 1 : 0); gl.uniform1f(U.sq, c.sqrt ? 1 : 0);
    const x0 = (g.west + 180) / 360, x1 = (g.east + 180) / 360, y0 = merc(g.north), y1 = merc(g.south);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x0, y1, x1, y1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.P, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
