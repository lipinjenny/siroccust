/** demo-fx.js：沙塵、浮塵、貼地風沙、影子。全部放進一次繪製（獨立的 WebGL 緩衝，不干擾 p5） */
class DemoFx {
  constructor(land) {
    this.land = land; this.max = 1700; this.F = 15; this.data = new Float32Array(this.max * this.F); this.motes = []; this.drift = [];
    const gl = this.gl = drawingContext, sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; }, p = this.prog = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
layout(location=0) in vec2 c; layout(location=1) in vec3 o; layout(location=2) in vec3 ax; layout(location=3) in vec3 ay; layout(location=4) in vec4 col; layout(location=5) in vec2 m;
uniform mat4 P, V; out vec2 q; out vec4 k; out vec2 e; void main(){ q = c; k = col; e = m; vec3 w = o + ax * c.x + ay * c.y; gl_Position = P * V * vec4(w.x, -w.y, w.z, 1.0); }`));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float; in vec2 q; in vec4 k; in vec2 e; out vec4 f;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u); return mix(mix(h(i), h(i + vec2(1,0)), u.x), mix(h(i + vec2(0,1)), h(i + vec2(1,1)), u.x), u.y); }
void main(){ float r = length(q); if (r > 1.0) discard; float a = 1.0 - r; a = e.x < 0.5 ? a * a * (3.0 - 2.0 * a) : smoothstep(0.0, 0.55, a);
 if (e.x < 0.5) { float t = n(q * 2.3 + e.y * 90.0) * 0.6 + n(q * 5.1 + e.y * 47.0) * 0.4; a *= smoothstep(0.18, 0.75, t + 0.25 * (1.0 - r)); }
 a *= k.a; f = vec4(k.rgb * a, a); }`));
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    this.uP = gl.getUniformLocation(p, 'P'); this.uV = gl.getUniformLocation(p, 'V');
    const old = gl.getParameter(gl.VERTEX_ARRAY_BINDING), ob = gl.getParameter(gl.ARRAY_BUFFER_BINDING); this.vao = gl.createVertexArray(); gl.bindVertexArray(this.vao);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    let o = 0; [3, 3, 3, 4, 2].forEach((n, i) => { gl.enableVertexAttribArray(i + 1); gl.vertexAttribPointer(i + 1, n, gl.FLOAT, false, this.F * 4, o * 4); gl.vertexAttribDivisor(i + 1, 1); o += n; });
    gl.bindVertexArray(old); gl.bindBuffer(gl.ARRAY_BUFFER, ob);
    const C = SPEC.grow.colors, mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t); this.sand = mix(envRGB(C.sand[1]), [1, 0.9, 0.74], 0.3); this.salt = mix(envRGB(C.crust), [1, 0.96, 0.88], 0.5);
  }

  update(dt, sw, cam) {
    const wx = this.land.wind[0], wz = this.land.wind[1], L = this.land, P = sw.puffs, gust = 0.55 + 0.45 * Math.sin(sw.t * 0.31) * Math.sin(sw.t * 0.17 + 2); this.gust = gust;
    for (let i = P.length - 1; i >= 0; i--) { const p = P[i], k = Math.exp(-1.7 * dt); p.t += dt; if (p.t > p.l) { P[i] = P[P.length - 1]; P.pop(); continue; } p.vx = p.vx * k + wx * 120 * gust * (1 - k); p.vz = p.vz * k + wz * 120 * gust * (1 - k); p.vy = p.vy * k - 16 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.s += p.g * dt; }
    // 空中浮塵：在鏡頭周圍的方框內循環；經過的翅膀會把它推開
    const R = 1300, M = this.motes; while (M.length < 170) M.push({ x: cam.x + (Math.random() - 0.5) * 2 * R, y: cam.y + (Math.random() - 0.5) * R, z: cam.z + (Math.random() - 0.5) * 2 * R, vx: 0, vy: 0, vz: 0, s: 0.7 + Math.random() * Math.random() * 3, r: Math.random() });
    const close = sw.all.filter((c) => c.seat < 0 && Math.abs(c.pos.x - cam.x) < R + 300 && Math.abs(c.pos.z - cam.z) < R + 300);
    for (const m of M) {
      for (const [k, h] of [['x', R], ['y', R / 2], ['z', R]]) { const d = m[k] - cam[k]; if (d > h) m[k] -= 2 * h; else if (d < -h) m[k] += 2 * h; }
      for (const c of close) { const dx = m.x - c.pos.x, dy = m.y - c.pos.y, dz = m.z - c.pos.z, d2 = dx * dx + dy * dy + dz * dz; if (d2 < 48400) { const k = (1 - Math.sqrt(d2) / 220) * dt * 6; m.vx += (c.v[0] * 0.5 + dx * 2.2) * k; m.vy += (dy * 1.5 - 230 * Math.max(0, -Math.cos(c.flapPhase))) * k; m.vz += (c.v[2] * 0.5 + dz * 2.2) * k; } }
      const k = Math.exp(-1.3 * dt); m.vx = m.vx * k + wx * 90 * (1 - k); m.vz = m.vz * k + wz * 90 * (1 - k); m.vy = m.vy * k; m.x += m.vx * dt; m.y += (m.vy + Math.sin(sw.t + m.r * 40) * 9) * dt; m.z += m.vz * dt;
    }
    // 貼地風沙：一縷一縷順著風
    const D = this.drift; if (D.length < 130 && Math.random() < dt * 70 * gust) { const a = Math.random() * 6.283, r = 200 + Math.random() * 3200, x = cam.fx + Math.cos(a) * r, z = cam.fz + Math.sin(a) * r; if (L.surfaceAt(x, z).sand > 0.25) D.push({ x, z, t: 0, l: 1.5 + Math.random() * 2.5, v: 260 + Math.random() * 330, s: 60 + Math.random() * 170, r: Math.random() }); }
    for (let i = D.length - 1; i >= 0; i--) { const p = D[i]; p.t += dt; if (p.t > p.l) { D[i] = D[D.length - 1]; D.pop(); continue; } p.x += wx * p.v * dt; p.z += wz * p.v * dt; }
  }
  shift(dx, dz) { for (const l of [this.motes, this.drift]) for (const p of l) { p.x += dx; p.z += dz; } }

  _put(p, a, b, col, al, kind, r) { if (this.n >= this.max || al < 0.004) return; const d = this.data, o = this.n++ * this.F; d[o] = p[0]; d[o + 1] = p[1]; d[o + 2] = p[2]; d[o + 3] = a[0]; d[o + 4] = a[1]; d[o + 5] = a[2]; d[o + 6] = b[0]; d[o + 7] = b[1]; d[o + 8] = b[2]; d[o + 9] = col[0]; d[o + 10] = col[1]; d[o + 11] = col[2]; d[o + 12] = al; d[o + 13] = kind; d[o + 14] = r; }

  _flush(bias) {
    if (!this.n) return; const gl = this.gl, R = p5.instance ? p5.instance._renderer : _renderer, st = R.states, was = { prog: gl.getParameter(gl.CURRENT_PROGRAM), vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING), buf: gl.getParameter(gl.ARRAY_BUFFER_BINDING), blend: gl.isEnabled(gl.BLEND), cull: gl.isEnabled(gl.CULL_FACE), f: [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA].map((k) => gl.getParameter(k)), eq: [gl.getParameter(gl.BLEND_EQUATION_RGB), gl.getParameter(gl.BLEND_EQUATION_ALPHA)] };
    gl.useProgram(this.prog); gl.bindVertexArray(this.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data.subarray(0, this.n * this.F));
    gl.uniformMatrix4fv(this.uP, false, st.uPMatrix.mat4); gl.uniformMatrix4fv(this.uV, false, this.view);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.CULL_FACE); gl.depthMask(false); if (bias) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-6, -30); }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthMask(true); gl.blendEquationSeparate(...was.eq); gl.blendFuncSeparate(...was.f); if (!was.blend) gl.disable(gl.BLEND); if (was.cull) gl.enable(gl.CULL_FACE); gl.bindVertexArray(was.vao); gl.bindBuffer(gl.ARRAY_BUFFER, was.buf); gl.useProgram(was.prog); this.n = 0;
  }

  /** 影子：順著低斜的陽光落在地上，翅膀張合時跟著變寬變窄 */
  shadows(sw, cam) {
    this.n = 0; const d = SPEC.env.light.greenhouse.dirVec, L = this.land, kx = d[0] / d[1], kz = d[2] / d[1], col = [0.13, 0.07, 0.035];
    for (const c of sw.all) {
      const p = c.pos, g0 = L.heightAt(p.x, p.z), h0 = p.y - g0; let x = p.x + kx * h0, z = p.z + kz * h0; const h = Math.max(0, p.y - L.heightAt(x, z)); x = p.x + kx * h; z = p.z + kz * h; const y = L.heightAt(x, z), dc = Math.hypot(x - cam.x, y - cam.y, z - cam.z); if (dc > 5200) continue;
      const n = L.normalAt(x, z), s = Math.hypot(c.vel.x, c.vel.z) || 1, fx = c.vel.x / s, fz = c.vel.z / s, soft = 1 + h / 900, al = 0.62 / (1 + h / 420) * (1 - dc / 5200), ty = (a, b) => -(n[0] * a + n[2] * b) / n[1], ax = (a, b, l) => [a * l, ty(a, b) * l, b * l], o = [x, y + 4, z], w = c.state === 'CRAWL' ? 26 : 34 + 72 * Math.abs(Math.sin(c.flapPhase * 1 + 0.4));
      this._put(o, ax(fx, fz, 74 * soft), ax(-fz, fx, 24 * soft), col, al, 1, 0); this._put([x + fx * 14, y + 4, z + fz * 14], ax(fx, fz, 34 * soft), ax(-fz, fx, w * soft), col, al * 0.75, 1, 0);
    }
    this._flush(true);
  }

  render(sw, cam) {
    this.n = 0; const f = V3.norm([cam.cx - cam.x, cam.cy - cam.y, cam.cz - cam.z]), r = V3.norm(V3.cross(f, [0, 1, 0])), u = V3.cross(r, f), fog = world.fogParams(), wx = this.land.wind[0], wz = this.land.wind[1], list = [];
    const dist = (x, y, z) => Math.hypot(x - cam.x, y - cam.y, z - cam.z), tint = (c, d) => { const k = 1 - Math.exp(-fog.density * d); return c.map((v, i) => v + (fog.color[i] - v) * k); }, ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    for (const p of sw.puffs) { const d = dist(p.x, p.y, p.z), q = p.t / p.l, a = p.a * Math.min(1, q * 7) * Math.pow(1 - q, 1.4) * ss(p.s * 0.7, p.s * 0.7 + 260, d) * Math.exp(-fog.density * d * 0.6); list.push([d, p.x, p.y + p.s * 0.45, p.z, p.s, a, p.w, p.r]); }
    for (const p of this.drift) { const y = this.land.heightAt(p.x, p.z), d = dist(p.x, y, p.z), q = p.t / p.l, n = this.land.normalAt(p.x, p.z), ty = (a, b) => -(n[0] * a + n[2] * b) / n[1], a = 0.2 * Math.sin(3.14 * q) * this.gust * ss(150, 600, d) * Math.exp(-fog.density * d * 0.6); this._put([p.x, y + 7, p.z], [wx * p.s, ty(wx, wz) * p.s, wz * p.s], [-wz * p.s * 0.2, ty(-wz, wx) * p.s * 0.2, wx * p.s * 0.2], tint(this.sand, d), a, 0, p.r); }
    list.sort((a, b) => b[0] - a[0]);
    for (const [d, x, y, z, s, a, w, q] of list) this._put([x, y, z], V3.mul(r, s), V3.mul(u, s * 0.8), tint(this.sand.map((v, i) => v + (this.salt[i] - v) * Math.min(1, w)), d), a, 0, q);
    for (const m of this.motes) { const d = dist(m.x, m.y, m.z); this._put([m.x, m.y, m.z], V3.mul(r, m.s), V3.mul(u, m.s), tint([1, 0.93, 0.78], d), 0.5 * ss(35, 160, d) * (1 - ss(800, 1250, d)), 1, 0); }
    this._flush(false);
  }
}
