/**
 * demo-land.js
 * 沒有邊界的荒地：先在比較大的範圍模擬，再把四邊互相融接成可無縫銜接的地塊；
 * 飛到哪裡就把地塊鋪到哪裡。岩柱、岩丘、遺跡在每個地塊挑不同的組合。
 */
class DemoLand extends GrowLand {
  /** P：地塊邊長；M：融接用的外框（cm） */
  constructor(grower, world, P, M) { super(grower, world); this.P = P; this.M = M; this.tile = [0, 0]; this.near = []; }

  static hash(a, b, c) { let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177); h = Math.imul(h ^ (h >>> 13), 1103515245); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

  async build(seed, onProgress = () => {}) {
    const G = SPEC.grow.ground, L = SPEC.grow.land, S = this.grower, W = this.world, P = this.P, E = P + 2 * this.M, pause = () => new Promise((r) => setTimeout(r, 0));
    if (!S.ok) return false;
    onProgress(0.02, ''); await pause();
    const g = await S.gravel({ seed, size: G.detail, ext: G.detailExt });
    this.da = GrowSkin.toTexture(G.detail, G.detail, g.a); this.db = GrowSkin.toTexture(G.detail, G.detail, g.b);
    this.noise = growNoiseTexture(); this.sh = { ground: makeLandMaterial('ground', true), rock: makeLandMaterial('rock') };
    onProgress(0.15, ''); await pause();
    const n = 1024, r = await S.land({ seed, size: n, ext: E, wind: this.wind, base: this._base(n, E, []), iters: L.iters, onProgress: (k) => onProgress(0.15 + 0.35 * k, '') });
    onProgress(0.55, ''); await pause();
    const cn = 2560, at = (u, v, c) => r.a[(Math.min(n - 1, Math.floor(v * n)) * n + Math.min(n - 1, Math.floor(u * n))) * 4 + c] / 255;
    const crack = S.mudCracks({ seed, size: cn, ext: E, first: 380, max: 26000, width: L.crackWidth, mask: (u, v) => Math.min(1, Math.max(0, at(u, v, 2) * 1.5 - at(u, v, 1) * 0.8)) });
    onProgress(0.75, ''); await pause();
    const m = Math.round(n * P / E), map = this._wrap(r.a, n, m), cm = Math.round(cn * P / E);
    this.map = { size: m, a: map };
    this.cur = { ga: GrowSkin.toTexture(m, m, map), gc: GrowSkin.toTexture(cm, cm, this._wrap(crack, cn, cm)) };
    this.active = true;
    onProgress(0.82, ''); await pause();
    // 高度：地形＋積砂，同樣融接
    const res = this.res = 200, H = this.H = new Float32Array(res * res), gen = W.gen, raw = gen.heightAt.bind(gen), half = P / 2, B = this.M;
    const w1 = (v) => { const e = half - Math.abs(v); return e < B ? 0.5 * (1 - e / B) * 1 : 0; };
    for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) {
      const x = -half + i * P / res, z = -half + j * P / res, ax = w1(x), az = w1(z), ox = x > 0 ? x - P : x + P, oz = z > 0 ? z - P : z + P;
      H[j * res + i] = (raw(x, z) * (1 - ax) + raw(ox, z) * ax) * (1 - az) + (raw(x, oz) * (1 - ax) + raw(ox, oz) * ax) * az + this._sample(x, z, 0) * 60 * L.sandLift;
    }
    gen.heightAt = (x, z) => this.heightAt(x, z); W.getGroundHeight = (x, z) => this.heightAt(x, z);
    this.mesh = [this._mesh(res), this._mesh(50)];
    onProgress(0.88, ''); await pause();
    this._scatter(seed);
    onProgress(1, '');
    return true;
  }

  /** 四邊融接：靠近邊界時混入對邊外框的內容，邊界上剛好各半 */
  _wrap(a, n, m) {
    const o = new Uint8Array(m * m * 4), b = Math.floor((n - m) / 2), W = new Float32Array(m), O = new Int32Array(m);
    for (let i = 0; i < m; i++) { const e = Math.min(i + 0.5, m - i - 0.5); W[i] = e < b ? 0.5 * (1 - e / b) : 0; O[i] = i < m / 2 ? i + m : i - m; }
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const p = ((j + b) * n + i + b) * 4, q = (j * m + i) * 4, u = W[i], v = W[j];
      if (!u && !v) { o[q] = a[p]; o[q + 1] = a[p + 1]; o[q + 2] = a[p + 2]; o[q + 3] = a[p + 3]; continue; }
      const I = Math.min(n - 1, Math.max(0, O[i] + b)), J = Math.min(n - 1, Math.max(0, O[j] + b)), px = ((j + b) * n + I) * 4, pz = (J * n + i + b) * 4, pp = (J * n + I) * 4;
      for (let c = 0; c < 4; c++) o[q + c] = (a[p + c] * (1 - u) + a[px + c] * u) * (1 - v) + (a[pz + c] * (1 - u) + a[pp + c] * u) * v;
    }
    return o;
  }

  heightAt(x, z) {
    const n = this.res, k = n / this.P, fx = (x / this.P + 0.5) * n, fz = (z / this.P + 0.5) * n, I = Math.floor(fx), J = Math.floor(fz), u = fx - I, v = fz - J;
    const i = ((I % n) + n) % n, j = ((J % n) + n) % n, i1 = (i + 1) % n, j1 = (j + 1) % n, H = this.H;
    return (H[j * n + i] * (1 - u) + H[j * n + i1] * u) * (1 - v) + (H[j1 * n + i] * (1 - u) + H[j1 * n + i1] * u) * v;
  }
  normalAt(x, z) { const d = 45, a = this.heightAt(x - d, z) - this.heightAt(x + d, z), b = this.heightAt(x, z - d) - this.heightAt(x, z + d), l = Math.hypot(a, 2 * d, b); return [a / l, 2 * d / l, b / l]; }
  _sample(x, z, c) {
    const n = this.map.size, a = this.map.a, fx = (x / this.P + 0.5) * n - 0.5, fz = (z / this.P + 0.5) * n - 0.5, I = Math.floor(fx), J = Math.floor(fz), u = fx - I, v = fz - J, i = ((I % n) + n) % n, j = ((J % n) + n) % n, i1 = (i + 1) % n, j1 = (j + 1) % n;
    return ((a[(j * n + i) * 4 + c] * (1 - u) + a[(j * n + i1) * 4 + c] * u) * (1 - v) + (a[(j1 * n + i) * 4 + c] * (1 - u) + a[(j1 * n + i1) * 4 + c] * u) * v) / 255;
  }
  sandAt() { return 0; }

  /** 地塊網格：邊緣有一圈往下折的裙邊，遠近兩種密度相接時不會露縫 */
  _mesh(n) {
    const g = new p5.Geometry(), P = this.P, h = P / 2, d = P / n, N = n + 3;
    for (let j = -1; j <= n + 1; j++) for (let i = -1; i <= n + 1; i++) {
      const I = Math.min(n, Math.max(0, i)), J = Math.min(n, Math.max(0, j)), x = -h + I * d, z = -h + J * d, y = this.heightAt(x, z), q = this.normalAt(x, z), out = i !== I || j !== J;
      g.vertices.push(createVector(x, y - (out ? 70 : 0), z)); g.vertexNormals.push(createVector(q[0], q[1], q[2])); g.uvs.push(I / n, J / n); g.vertexColors.push(1, 1, 1, 1);
    }
    for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) { const a = j * N + i, b = a + 1, c = a + N, e = c + 1; g.faces.push([a, c, b], [b, c, e]); }
    return g;
  }

  /** 一個地塊裡所有可能出現的岩石；每個地塊只挑其中一部分 */
  _scatter(seed) {
    const W = this.world, P = this.P, L = SPEC.grow.land, F = SPEC.env.far, rnd = growRng(seed * 7 + 11);
    const src = W.flora.items.filter((i) => Math.abs(i.x) < P / 2 && Math.abs(i.z) < P / 2);
    this.items = this._rocks(seed, src).map((o, k) => ({ ...o, p: 0.55, scale: 1, r: 600, src: src[k], obs: o.obs.map((q) => ({ ...q, top: o.type === 'shard' ? 1100 * src[k].s : o.type === 'vent' ? 150 * src[k].s : q.r * 0.95 })) }));
    const k = L.farScale;
    for (let i = 0; i < 9; i++) {                                    // 高聳的岩柱：遠遠就看得到，慢慢靠近、從身邊經過
      const x = (rnd() - 0.5) * P, z = (rnd() - 0.5) * P, H = 1300 + rnd() * rnd() * 2600, yaw = F.leanYaw + (rnd() - 0.5) * 0.9, ln = Math.tan((4 + rnd() * 15) * Math.PI / 180), r = H * (0.05 + 0.045 * rnd()) + 30;
      const geom = [[L.farSides + 6, L.farRing * 0.7], [12, 26]].map(([sides, ringCm]) => { const mb = new MeshBuilder(); growPillar(mb, { x, z, r: r / k, h: H / k, lean: [-Math.cos(yaw) * ln, Math.sin(yaw) * ln], k: (i + 0.37) / 9 }, this.heightAt(x, z) - 60, seed * 11 + i, { sides, ringCm, scale: k, rough: 0.2 }); return this._colored(mb); });
      this.items.push({ x, z, y: 0, type: 'shard', kind: 0, big: true, geom, p: 0.2, r: r + H * 0.3, obs: [{ x, z, r: r * 1.15, top: H }] });
    }
    // 肋牆遺跡
    const f = Object.create(FarLand.prototype), old = F.walls; f.world = W; f._farY = (x, z) => this.heightAt(x, z);
    [[-1500, 3200, 3300, -2.0, -1.15, 330], [2600, -5200, 4300, 1.35, 1.95, 270]].forEach((w) => { F.walls = [w]; f._buildWalls(); const g = this._chip(f.wallGeom, L.ruinChip), a = (w[3] + w[4]) / 2, x = w[0] + Math.cos(a) * w[2], z = w[1] + Math.sin(a) * w[2], obs = []; for (let t = 0; t <= 14; t++) { const b = w[3] + (w[4] - w[3]) * t / 14; obs.push({ x: w[0] + Math.cos(b) * w[2], z: w[1] + Math.sin(b) * w[2], r: 130, top: this.heightAt(x, z) + w[5] + 260, low: true }); } this.items.push({ x, z, y: 0, type: 'wall', kind: 2, geom: [g, g], p: 0.17, r: 2000, obs }); });
    F.walls = old;
  }

  /** 原點隨族群移動：dx、dz 為跨過的地塊數 */
  shift(dx, dz) { this.tile[0] += dx; this.tile[1] += dz; }
  has(k, i, j) { return DemoLand.hash(i + this.tile[0], j + this.tile[1], k * 31 + 7) < this.items[k].p; }

  /** 收集某點附近真正存在的岩石（閃避、聲音用） */
  gather(x, z, R) {
    const P = this.P, out = this.near; out.length = 0; const i0 = Math.round((x - R) / P), i1 = Math.round((x + R) / P), j0 = Math.round((z - R) / P), j1 = Math.round((z + R) / P);
    for (let j = j0 - 1; j <= j1 + 1; j++) for (let i = i0 - 1; i <= i1 + 1; i++) this.items.forEach((it, k) => { const X = it.x + i * P, Z = it.z + j * P; if (Math.hypot(X - x, Z - z) > R + it.r || !this.has(k, i, j)) return; out.push({ type: it.type, x: X, z: Z, obs: it.obs.map((o) => ({ x: o.x + i * P, z: o.z + j * P, r: o.r, top: o.low ? o.top : this.heightAt(o.x, o.z) + o.top })) }); });
    return out;
  }

  _tiles(cam, R, fn) {
    const P = this.P, l = V3.norm([cam.cx - cam.x, 0, cam.cz - cam.z]), steep = Math.abs(cam.cy - cam.y) > 1.6 * Math.hypot(cam.cx - cam.x, cam.cz - cam.z), ci = Math.round(cam.x / P), cj = Math.round(cam.z / P), n = Math.ceil(R / P);
    const list = [];
    for (let j = cj - n; j <= cj + n; j++) for (let i = ci - n; i <= ci + n; i++) {
      const dx = i * P - cam.x, dz = j * P - cam.z, far = Math.max(0, Math.max(Math.abs(dx), Math.abs(dz)) - P / 2); if (far > R) continue;
      if (!steep && dx * l[0] + dz * l[2] < -P * 0.72) continue;
      list.push([far, i, j]);
    }
    list.sort((a, b) => a[0] - b[0]); for (const q of list) fn(q[1], q[2], q[0]);
  }

  renderGround(cam) {
    const s = this.sh.ground, W = this.world, P = this.P;
    push(); this._begin(s);
    s.setUniform('uGMap', [P, SPEC.grow.ground.detailExt, SPEC.grow.ground.sand, SPEC.grow.skin.salt]);
    s.setUniform('uGA', this.cur.ga); s.setUniform('uGC', this.cur.gc); s.setUniform('uFireMap', W.fire.tex); s.setUniform('uBurnGlow', [0, 0, 0]);
    this._tiles(cam, 24000, (i, j, far) => { push(); translate(i * P, 0, j * P); s.setUniform('uGOff', [(i + this.tile[0]) * P, 0, (j + this.tile[1]) * P]); model(this.mesh[far < 1200 ? 0 : 1]); pop(); });
    pop();
  }

  renderRocks(cam) {
    const s = this.sh.rock, P = this.P, l = V3.norm([cam.cx - cam.x, cam.cy - cam.y, cam.cz - cam.z]), fs = 1 / SPEC.grow.land.farScale, side = Math.tan(cam.fov / 2) * Math.max(1, cam.aspect) * 1.15;
    push(); this._begin(s); this.drawn = 0;
    this._tiles(cam, 15000, (i, j) => {
      const vis = [];
      this.items.forEach((it, k) => {
        const dx = it.x + i * P - cam.x, dz = it.z + j * P - cam.z, d = Math.hypot(dx, dz), a = dx * l[0] + dz * l[2], r = it.r; if (d - r > (it.big || it.type === 'wall' ? 17000 : 9500) || a < -r) return;
        const lat = Math.abs(dx * -l[2] + dz * l[0]) / Math.max(0.2, Math.hypot(l[0], l[2])); if (Math.abs(l[1]) < 0.6 && lat > Math.max(0, a) * side + r * 1.3 + 200) return;
        if (this.has(k, i, j)) vis.push([d, it]);
      });
      if (!vis.length) return;
      vis.sort((a, b) => a[0] - b[0]);
      push(); translate(i * P, 0, j * P);
      for (const [d, it] of vis) { s.setUniform('uLKind', it.big ? [0, fs * 1.6, 0] : it.type === 'wall' ? [2, 0.25, 0] : [it.kind, 1, 0]); model(it.geom[d < (it.big ? 6000 : 2100) ? 0 : 1]); this.drawn++; }
      pop();
    });
    pop();
  }
}
