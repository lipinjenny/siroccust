/**
 * grow-land.js
 * 主場景：把 60 公尺荒地算成一張不重複的地圖，岩柱、岩丘、噴口、枯木、遺跡逐一成形
 *  · 以現有地形高度為底，同一個風向吹砂；低地積鹽、乾裂；碎石成堆
 *  · surfaceAt(x, z) 可查詢任一點是砂、鹽還是碎石（下一階段的聲音會用到）
 *  · 生成失敗時 active 維持 false，世界沿用舊材質
 */
const LAND_FIRE_DECL = `
uniform sampler2D uFireMap; uniform vec3 uAsh; uniform vec3 uBurnGlow;`;

function makeLandMaterial(kind, endless = false) {
  return baseMaterialShader().modify({
    declarations: `
#ifdef VERTEX_SHADER
OUT vec3 vGP; OUT vec3 vGN; OUT vec3 vGV; OUT vec4 vGK;
#else
IN vec3 vGP; IN vec3 vGN; IN vec3 vGV; IN vec4 vGK;
${ENV_FOG_FRAG_DECL}
${GROUND_GLSL}
${LAND_FIRE_DECL}
${endless ? 'uniform vec3 uGOff;   // 這個地塊的絕對位置' : ''}
uniform vec3 uLKind;     // 種類（0 岩、1 枯木、2 遺跡）、紋理縮放、燒焦
// 細節隨距離淡出：一個像素蓋過半個波長就不再計算
float gFw(vec3 p, float w) {
  float a = 0.5, r = 0.0;
  for (int i = 0; i < 4; i++) {
    float k = clamp(1.7 - w * 2.4, 0.0, 1.0);
    if (k <= 0.0) return r + a;                                  // 剩下的全是看不見的細節（總和趨近 a）
    r += a * mix(0.5, gN(p), k);
    p = p * 2.03 + 11.3; w *= 2.03; a *= 0.5;
  }
  return r + a * 0.5;
}
float gNw(vec3 p, float w) { float k = clamp(1.7 - w * 2.4, 0.0, 1.0); return k > 0.0 ? mix(0.5, gN(p), k) : 0.5; }
#endif
`,
    uniforms: { 'float uFogDensity': 0.0002 },
    'Vertex getObjectInputs': `(Vertex inputs) { vGP = inputs.position; vGN = inputs.normal; vGK = aVertexColor; return inputs; }`,
    'Vertex getCameraInputs': `(Vertex inputs) { vGV = inputs.position; return inputs; }`,
    'Inputs getPixelInputs': kind === 'ground' ? `(Inputs inputs) {
      vec3 P = vGP${endless ? ' + uGOff' : ''}, dx = dFdx(vGP), dy = dFdy(vGP), Nw = normalize(vGN);
      vec3 N = normalize(inputs.normal), sx = dFdx(vGV), sy = dFdy(vGV);
      float px = length(dx.xz) + length(dy.xz);
      float big = gFw(P * 0.011, px * 0.011), mid = gFw(P * 0.06 + 9.0, px * 0.06), wide = gFw(vec3(P.xz * 0.0011, 3.0), px * 0.0011);
      vec2 uv = vGP.xz / uGMap.x + 0.5;
      vec2 od = ${endless ? 'vec2(0.0)' : 'abs(uv - 0.5)'};
      float outK = smoothstep(0.47, 0.498, max(od.x, od.y));
      vec4 m = textureGrad(uGA, ${endless ? 'uv + (vec2(mid, big) - 0.5) * 0.0016' : 'clamp(uv + (vec2(mid, big) - 0.5) * 0.0016, 0.001, 0.999)'}, dx.xz / uGMap.x, dy.xz / uGMap.x);
      m = mix(m, vec4(0.0, 0.25 + 0.6 * wide, smoothstep(0.62, 0.72, wide) * 0.5, 0.25 + 0.6 * big), outK);
      float nk = 1.0 - smoothstep(3.0, 8.0, px);
      float rocky = smoothstep(0.44, 0.72, m.w + 0.25 * (big - 0.5));
      GTap t = GTap(vec4(0.32, 0.3, 0.5, 0.5), vec4(0.498, 0.498, 0.05, 0.0), vec2(0.0));
      float bigK = 0.0;
      if (nk > 0.0) {
        GTap t1 = gravelAt(P.xz + 7.0 * vec2(mid, big), dx.xz, dy.xz, uGMap.y * 0.55);
        float bk = smoothstep(0.6, 0.78, gN(vec3(P.xz * 0.009, 70.0)));
        t1.dh *= 0.55;
        if (bk > 0.0) {
          GTap t2 = gravelAt(P.xz + 300.0, dx.xz, dy.xz, uGMap.y * 2.7);
          bigK = bk * smoothstep(0.4, 0.8, t2.a.y);
          t1.a = mix(t1.a, t2.a, bigK); t1.b = mix(t1.b, t2.b, bigK); t1.dh = mix(t1.dh, t2.dh * 2.4, bigK);
        }
        t.a = mix(t.a, t1.a, nk); t.b = mix(t.b, t1.b, nk); t.dh = t1.dh * nk; bigK *= nk;
      }
      float sand = clamp(m.y * uGMap.z * 1.1 + (mid - 0.5) * 0.45, 0.0, 1.0);
      float cover = smoothstep(-0.25, 0.6, sand * 0.7 + 0.62 - 1.05 * rocky + 0.7 * (0.3 - t.a.x) - 0.55 * bigK + 0.5 * (mid - 0.5) + 0.3 * (big - 0.5));
      float st = t.a.y * (1.0 - cover);
      vec3 c = mix(uSd0, uSd1, smoothstep(0.25, 0.75, 0.4 * big + 0.3 * mid + 0.3 * (t.a.w - 0.5) + 0.45 * wide));
      vec3 sc = mix(uRk0, uRk2, fract(t.a.z * 5.7)) * (0.7 + 0.6 * t.a.z);
      c = mix(c * mix(0.84, 1.0, cover), sc, st);
      float fine = t.a.w - 0.5;
      fine += (gNw(vec3(P.xz * 2.7, 1.0), px * 1.6) - 0.5) * 0.9 + (gNw(vec3(P.xz * 0.8, 4.0), px * 0.5) - 0.5) * 0.7;
      // 陡處露出岩層：厚薄不等的層理
      float slope = 1.0 - Nw.y;
      float rockK = smoothstep(0.1, 0.24, slope + (mid - 0.5) * 0.12 + (big - 0.5) * 0.08);
      float tilt = P.y + 10.0 * (big - 0.5) + 0.012 * P.x;
      float lay = gNw(vec3(tilt * 0.09, 31.0, 2.0), px * 0.05) * 0.6 + gNw(vec3(tilt * 0.4, 7.0, 5.0), px * 0.2) * 0.4;
      vec3 rc = mix(uRk0, uRk1, smoothstep(0.2, 0.7, lay)); rc = mix(rc, uRk2, smoothstep(0.62, 0.9, lay) * 0.7);
      rc *= 0.6 + 0.8 * mid;
      c = mix(c, rc, rockK * (1.0 - 0.55 * cover * sand));
      float cr = textureGrad(uGC, ${endless ? 'uv + (vec2(mid, big) - 0.5) * 0.0016' : 'clamp(uv + (vec2(mid, big) - 0.5) * 0.0016, 0.001, 0.999)'}, dx.xz / uGMap.x, dy.xz / uGMap.x).x * (1.0 - outK);
      float salt = m.z * uGMap.w;
      salt = smoothstep(0.28, 0.72, salt + 0.55 * (mid - 0.5) + 0.35 * (big - 0.5) + 0.2 * fine) * (1.0 - 0.75 * st) * (1.0 - rockK);
      c = mix(c, uCrust * (0.62 + 0.3 * mid + 0.3 * fine + 0.22 * wide), salt * 0.86);
      c *= 1.0 - 0.72 * smoothstep(0.06, 0.8, cr) * mix(0.55, 1.0, salt);
      c *= 1.0 + 0.42 * fine;
      float ao = t.b.z * (1.0 - 0.7 * cover);
      float hgt = -cr * 1.8 + fine * 0.22 + mid * (1.6 * salt + 5.0 * rockK) + lay * 4.0 * rockK;
      vec2 dh = t.dh * mix(1.15, 0.4, max(cover, salt * 0.7)) * (1.0 - 0.7 * rockK) + vec2(dFdx(hgt), dFdy(hgt)) * (1.0 - smoothstep(3.0, 14.0, px));
      c *= 1.0 - 0.6 * ao;
      vec4 fm = textureLod(uFireMap, clamp(uv, 0.0, 1.0), 0.0) * step(max(od.x, od.y), 0.5);
      c = mix(c, uAsh * (0.8 + 0.5 * mid), fm.g * 0.85);
      inputs.normal = gBump(N, sx, sy, dh);
      inputs.color = vec4(c, 1.0); inputs.ambientMaterial = c; inputs.specularMaterial = vec3(0.04); inputs.shininess = 6.0;
      inputs.emissiveMaterial = uBurnGlow * fm.r * (0.5 + 0.7 * mid);
      return inputs;
    }` : `(Inputs inputs) {
      vec3 P = vGP * uLKind.y, n = normalize(vGN), dx = dFdx(P), dy = dFdy(P);
      vec3 N = normalize(inputs.normal), sx = dFdx(vGV), sy = dFdy(vGV);
      float px = length(dx) + length(dy);
      bool wood = uLKind.x > 0.5 && uLKind.x < 1.5, ruin = uLKind.x > 1.5;
      float id = ruin ? 0.37 : vGK.g, foot01 = ruin ? 1.0 : vGK.b;
      float big = gFw(P * 0.011, px * 0.011), mid = gFw(P * 0.06 + 9.0, px * 0.06);
      vec3 w = pow(abs(n), vec3(4.0)); w /= w.x + w.y + w.z;
      vec3 q = P + 5.0 * vec3(big, mid, big), fs = wood ? vec3(0.5, 0.035, 0.5) : vec3(0.16, 0.07, 0.16);
      float tilt = P.y + 0.16 * P.x + 14.0 * (big - 0.5);
      float lay = gNw(vec3(tilt * 0.11, id * 31.0, 2.0), px * 0.11) * 0.6 + gNw(vec3(tilt * 0.42, id * 7.0, 5.0), px * 0.42) * 0.4;
      vec3 c = mix(uRk0, uRk1, smoothstep(0.2, 0.7, lay));
      c = mix(c, uRk2, smoothstep(0.62, 0.9, lay) * 0.7);
      if (ruin) c = mix(vGK.rgb * 0.62, c, 0.35 + 0.35 * smoothstep(0.4, 0.65, big));
      if (wood) c = mix(uVarnish * 1.3, uRk1 * 0.9, 0.55 * lay);
      vec2 tdh = vec2(0.0);
      if (px < 4.0) {
        bool ax = w.x > w.z;
        GTap t1 = gravelAt(vec2(ax ? P.z : P.x, P.y * 0.8) + 40.0 * id, vec2(ax ? dx.z : dx.x, dx.y * 0.8), vec2(ax ? dy.z : dy.x, dy.y * 0.8), uGMap.y * 0.9);
        tdh = t1.dh * (1.0 - smoothstep(2.0, 4.0, px)) * (wood ? 0.3 : 1.0);
      }
      float r1 = gFw(q * fs, px * fs.x), r2 = gFw(q * vec3(0.5, wood ? 0.09 : 0.8, 0.5) + 4.0, px * 0.6), r3 = gNw(P * 2.3, px * 2.3);
      float cv = 1.0 - smoothstep(0.3, 1.6, px * 0.3);
      float pit = smoothstep(0.6, 0.78, gFw(P * 0.21 + 31.0, px * 0.21));
      float c0 = cv > 0.0 ? gF(P * vec3(0.045, 0.012, 0.045) + 60.0 + 0.3 * r3) : 0.0;
      float cr = (1.0 - smoothstep(0.0, 0.016 + 0.9 * fwidth(c0), abs(c0 - 0.47))) * cv * smoothstep(0.4, 0.55, big + 0.3 * (mid - 0.5));
      float windF = dot(n.xz, -uGWind), rough = mix(1.0, 0.4, smoothstep(0.1, 0.9, windF));
      c *= 0.62 + 0.5 * r2 + 0.3 * r1;
      c = mix(c, uVarnish, smoothstep(0.5, 0.72, gFw(P * vec3(0.05, 0.016, 0.05) + 20.0, px * 0.05)) * 0.62 * smoothstep(-0.7, 0.4, -windF + 0.4 * n.y));
      c = mix(c, uRk2 * (wood ? 0.8 : 1.12), smoothstep(0.35, 0.95, windF) * 0.64 * r1);                         // 迎風面：磨白、磨圓
      float up = smoothstep(0.35, 0.85, n.y + 0.3 * (r2 - 0.5)) * (wood ? 0.35 : 1.0) * min(1.0, uGMap.z);
      c = mix(c, mix(uSd0, uSd1, mid), up * 0.85);
      float foot = smoothstep(0.2, 0.0, foot01 - 0.16 * (mid - 0.4));
      c = mix(c, uCrust * 0.85, foot * smoothstep(0.42, 0.65, mid) * 0.75 * min(1.0, uGMap.w));
      c *= 1.0 - 0.6 * cr - 0.4 * pit * rough;
      c *= 0.85 + 0.3 * r3;
      c = mix(c, vec3(0.03, 0.026, 0.023) * (0.6 + r2), uLKind.z * 0.85);
      float h = 3.4 * r1 + 1.5 * r2 * rough + 0.16 * r3 - 1.6 * cr - 0.9 * pit * rough + 1.2 * lay;
      vec2 dh = (vec2(dFdx(h), dFdy(h)) * (1.0 - smoothstep(4.0, 16.0, px)) + tdh * 0.25 * rough * (1.0 - up)) / uLKind.y;
      c *= 1.0 - 0.18 * max(cr, pit);
      inputs.normal = gBump(N, sx, sy, dh);
      inputs.color = vec4(c, 1.0); inputs.ambientMaterial = c; inputs.specularMaterial = vec3(0.04); inputs.shininess = 6.0;
      return inputs;
    }`,
    'vec4 getFinalColor': ENV_FOG_FINAL('vGV')
  });
}

class GrowLand {
  /** @param {GrowSkin} grower @param {World} world */
  constructor(grower, world) {
    this.grower = grower;
    this.world = world;
    this.active = false;
    this.cache = {};         // 每個主題一張地圖
    this.map = null;
    this.helper = new SpeciesGeometry();
    const a = SPEC.grow.ground.windDeg * Math.PI / 180;
    this.wind = [Math.cos(a), Math.sin(a)];
  }

  /** 生成目前主題的地圖與岩石；同一主題、同一種子只算一次 */
  async build(seed, onProgress = () => {}) {
    const G = SPEC.grow.ground, L = SPEC.grow.land, S = this.grower, W = this.world;
    if (!S.ok) return false;
    const theme = W.theme;
    const pause = () => new Promise((r) => setTimeout(r, 0));
    if (this.seed !== seed) {
      this.seed = seed;
      this.cache = {};
      const g = await S.gravel({ seed, size: G.detail, ext: G.detailExt });
      this.da = GrowSkin.toTexture(G.detail, G.detail, g.a);
      this.db = GrowSkin.toTexture(G.detail, G.detail, g.b);
      this._far(seed);
    }
    if (!this.sh) {
      this.noise = growNoiseTexture();
      this.sh = { ground: makeLandMaterial('ground'), rock: makeLandMaterial('rock') };
    }
    if (!this.cache[theme]) {
      onProgress(0.1, '荒地：岩石成形');
      await pause();
      const items = this._rocks(seed, W.flora.items);
      onProgress(0.25, '荒地：風吹砂');
      await pause();
      const ext = SPEC.world.size;
      const r = await S.land({ seed, size: L.size, ext, wind: this.wind, base: this._base(L.size, ext, items), iters: L.iters, onProgress: (k) => onProgress(0.25 + 0.4 * k, '荒地：風吹砂') });
      onProgress(0.7, '荒地：積鹽、乾裂');
      await pause();
      const n = L.size, at = (u, v, c) => r.a[(Math.min(n - 1, Math.floor(v * n)) * n + Math.min(n - 1, Math.floor(u * n))) * 4 + c] / 255;
      const crack = S.mudCracks({ seed, size: L.crack, ext, first: L.firstCracks, max: L.maxCracks, width: L.crackWidth, mask: (u, v) => Math.min(1, Math.max(0, at(u, v, 2) * 1.5 - at(u, v, 1) * 0.8)) });
      this.cache[theme] = { map: r, items, ga: GrowSkin.toTexture(n, n, r.a, 'CLAMP_TO_EDGE'), gc: GrowSkin.toTexture(L.crack, L.crack, crack, 'CLAMP_TO_EDGE') };
    }
    if (W.theme !== theme) return this.build(seed, onProgress);       // 生成途中換了主題
    this.cur = this.cache[theme];
    this.map = this.cur.map;
    this.active = true;
    W.terrainGeom = null;                                             // 砂丘高度併入地形網格
    return true;
  }

  /** 模擬的底：地形高度、曾積水的程度、額外積砂、障礙 */
  _base(n, ext, items) {
    const W = this.world, Z = SPEC.env.zones, m = 160, c = new Float32Array(m * m * 3), b = new Float32Array(n * n * 4);
    const cl = (v) => Math.min(1, Math.max(0, v));
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
      const x = (i / (m - 1) - 0.5) * ext, z = (j / (m - 1) - 0.5) * ext, o = (j * m + i) * 3;
      const h = W.gen.heightAt(Math.max(-ext / 2 + 0.1, Math.min(ext / 2 - 0.1, x)), Math.max(-ext / 2 + 0.1, Math.min(ext / 2 - 0.1, z))) || 0;
      const pan = cl(1.35 - Math.hypot(x - Z.glass.x, z - Z.glass.z) / zoneShoreR(Z.glass, x, z) * 0.95);
      const pit = cl(1.3 - Math.hypot(x - Z.lake.x, z - Z.lake.z) / zoneShoreR(Z.lake, x, z));
      c[o] = h;
      c[o + 1] = Math.max(pan * 1.1, 0.62 * cl((42 - (h - SPEC.world.seaLevel)) / 60) * (1 - pit));     // 鹽灘最厚；其他低地零星積鹽
      c[o + 2] = pit;
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const fx = (i + 0.5) / n * (m - 1), fz = (j + 0.5) / n * (m - 1), I = Math.min(m - 2, Math.floor(fx)), J = Math.min(m - 2, Math.floor(fz)), u = fx - I, v = fz - J, o = (j * n + i) * 4, k = (J * m + I) * 3;
      for (let q = 0; q < 3; q++) b[o + q] = (c[k + q] * (1 - u) + c[k + 3 + q] * u) * (1 - v) + (c[k + m * 3 + q] * (1 - u) + c[k + m * 3 + 3 + q] * u) * v;
    }
    const tx = ext / n;
    for (const it of items) for (const q of it.obs) {
      const R = Math.max(q.r, tx * 0.8), cx = (q.x / ext + 0.5) * n, cz = (q.z / ext + 0.5) * n, k = Math.ceil(R / tx);
      for (let j = -k; j <= k; j++) for (let i = -k; i <= k; i++) {
        const X = Math.floor(cx) + i, Y = Math.floor(cz) + j;
        if (X >= 0 && Y >= 0 && X < n && Y < n && Math.hypot(X + 0.5 - cx, Y + 0.5 - cz) * tx < R) b[(Y * n + X) * 4 + 3] = q.h;
      }
    }
    return b;
  }

  /** 散布在場內的物件：每一個都是自己的幾何（世界座標） */
  _rocks(seed, items) {
    const L = SPEC.grow.land, F = SPEC.env.far, W = this.world;
    return items.map((it, idx) => {
      const id = seed * 13 + idx * 17, out = { x: it.x, z: it.z, y: it.y, type: it.type, kind: it.type === 'deadTree' ? 1 : 0, obs: [], geom: [] };
      for (let lod = 0; lod < 2; lod++) {
        const mb = new MeshBuilder(), rnd = growRng(id);
        out.obs = [];
        if (it.type === 'shard') {
          const n = 2 + Math.floor(rnd() * 5);
          for (let i = 0; i < n; i++) {
            const a = rnd() * 6.283, d = i === 0 ? 0 : (70 + rnd() * 260) * it.s, yaw = F.leanYaw + (rnd() - 0.5) * 1.1, ln = Math.tan((3 + rnd() * rnd() * 24) * Math.PI / 180);
            const p = { x: it.x + Math.cos(a) * d, z: it.z + Math.sin(a) * d, r: (i === 0 ? 62 + rnd() * 45 : 26 + rnd() * 60) * Math.max(0.35, it.s), h: (i === 0 ? 1000 : 90 + rnd() * rnd() * 800) * it.s, lean: [-Math.cos(yaw) * ln, Math.sin(yaw) * ln], k: rnd() };
            growPillar(mb, p, W.gen.heightAt(p.x, p.z) || it.y, id + i, { sides: L.pillarSides[lod], ringCm: L.pillarRing[lod], rough: 0.16 });
            out.obs.push({ x: p.x, z: p.z, r: p.r, h: 1 });
          }
        } else if (it.type === 'deadTree') {
          this._tree(mb, it, rnd, lod);
          out.obs.push({ x: it.x, z: it.z, r: 34 * it.s, h: 0.3 });
        } else {
          const vent = it.type === 'vent', n = vent ? 1 : 2 + Math.floor(rnd() * 5);
          for (let i = 0; i < n; i++) {
            const a = rnd() * 6.283, d = i === 0 ? 0 : (240 + rnd() * 330) * it.s, R = (vent ? 500 : i === 0 ? 330 + rnd() * 180 : 70 + rnd() * 260) * it.s;
            const x = it.x + Math.cos(a) * d, z = it.z + Math.sin(a) * d;
            this._dome(mb, x, W.gen.heightAt(x, z) || it.y, z, R, vent ? 130 * it.s : R * (0.35 + rnd() * 0.5), id + i * 5, vent, lod);
            out.obs.push({ x, z, r: R * 0.8, h: vent ? 0.12 : 0.4 });
          }
        }
        out.geom.push(this._colored(mb));
      }
      return out;
    });
  }

  _colored(mb) { const g = mb.build(); g.vertexColors.isDefault = false; return g; }

  /** 岩丘／噴口：邊緣不圓、被切過、有沖溝 */
  _dome(mb, x, y, z, R, H, id, vent, lod) {
    const rnd = growRng(id * 7 + 3), sides = lod ? 16 : 36, rings = lod ? 7 : 16, base = mb.vertices.length, k = rnd(), ph = rnd() * 50, st = [Math.cos(rnd() * 3.14), 0.65 + rnd() * 0.35];
    const cuts = Array.from({ length: vent ? 2 : 5 }, () => { const a = rnd() * 6.283; return [Math.cos(a), Math.sin(a), R * (0.45 + 0.5 * rnd()), rnd() * 0.6]; });
    for (let j = 0; j <= rings; j++) for (let i = 0; i < sides; i++) {
      const t = j / rings, a = i / sides * 6.28318, c = Math.cos(a), s = Math.sin(a);
      const o = 0.6 + 0.75 * envLikeNoise(c * 1.3 + ph, s * 1.3 + ph, id) + 0.16 * (envLikeNoise(c * 6 + ph, s * 6, id + 3) - 0.5);
      const r = R * o * Math.pow(t, 0.85), px = c * r, pz = s * r * st[1];
      let h = vent ? H * (t < 0.2 ? -1.1 + 10 * t : 0.9 * Math.pow(1 - (t - 0.2) / 0.8, 1.6)) : H * (1 - Math.pow(t, 2.3 + 2 * st[0] * st[0]));
      h *= 0.75 + 0.5 * envLikeNoise(px / R * 3 + ph, pz / R * 3, id + 5);
      h -= H * 0.16 * t * Math.abs(envLikeNoise(a * 3.2, t * 1.5 + ph, id + 8) - 0.5) * 2;                      // 沖溝
      for (const q of cuts) { const d = px * q[0] + pz * q[1] - q[2]; if (d > 0) h -= d * (0.5 + q[3]); }
      mb.addVertex(createVector(x + px, y + Math.max(h, -0.12 * H - 14) - (t > 0.99 ? 16 : 4), z + pz), createVector(0, 1, 0), [t, i / sides], [1, k, vent ? 0.04 + 0.2 * envLikeNoise(px * 0.05, pz * 0.05, id) : Math.min(1, Math.max(0, h / Math.max(H, 90))), 1]);
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < sides; i++) { const a = base + j * sides + i, b = base + j * sides + (i + 1) % sides, c = a + sides, d = b + sides; mb.addTri(a, d, c); mb.addTri(a, b, d); }
  }

  /** 枯木：枝幹扭曲、粗細不勻、末端折斷；每棵不同 */
  _tree(mb, it, rnd, lod) {
    const P = SPEC.env.plants.deadTree, S = it.s, k = rnd(), y0 = it.y - 14;
    const branch = (p0, dir, len, r, depth) => {
      const seg = 3 + Math.floor(rnd() * 3), pts = [p0], w = [0.8 + 0.4 * rnd()];
      let d = dir;
      for (let i = 0; i < seg; i++) {
        d = V3.norm(V3.add(d, [(rnd() - 0.5) * 0.7, (rnd() - 0.42) * 0.4, (rnd() - 0.5) * 0.7]));
        pts.push(V3.add(pts[i], V3.mul(d, len / seg * (0.7 + 0.6 * rnd())))); w.push(0.72 + 0.56 * rnd());
      }
      const broken = rnd() < 0.55, at = (a, t) => { const f = Math.min(seg - 1e-4, t * seg), i = Math.floor(f); return [i, f - i]; };
      const ph = rnd() * 40;
      this.helper._tube(mb, (t) => { const [i, f] = at(0, t); return V3.lerp(pts[i], pts[i + 1], f); },
        (t) => { const [i, f] = at(0, t); return Math.max(0.5, r * (1 - (broken ? 0.45 : 0.85) * t) * (w[i] * (1 - f) + w[i + 1] * f) * (depth === P.depth ? 1 + 0.9 * Math.pow(1 - t, 7) : 1)); },
        { rings: lod ? seg : seg * 3, sides: lod ? 4 : 8, mat: SPECIES_MAT.limb, disp: lod ? undefined : (t, th) => r * 0.3 * (envLikeNoise(th * 1.6 + ph, t * 7, 5) - 0.5) });
      if (depth <= 0) return;
      const n = 1 + Math.floor(rnd() * (P.branches + 0.6));
      for (let i = 0; i < n; i++) {
        const j = 1 + Math.floor(rnd() * seg), a = rnd() * 6.283;
        branch(pts[j], V3.norm(V3.add(V3.mul(d, 0.6), [Math.cos(a) * 0.9, 0.1 + rnd() * 0.45, Math.sin(a) * 0.9])), len * (0.32 + rnd() * 0.42), r * (0.35 + 0.25 * rnd()), depth - 1);
      }
    };
    branch([it.x, y0, it.z], [(rnd() - 0.5) * 0.3, 1, (rnd() - 0.5) * 0.3], (420 + 260 * rnd()) * S, (24 + 16 * rnd()) * S, P.depth);
    for (let i = 0; i < mb.vertices.length; i++) { mb.colors[i * 4] = 1; mb.colors[i * 4 + 1] = k; mb.colors[i * 4 + 2] = Math.min(1, Math.max(0, (mb.vertices[i].y - y0) / 260)); mb.colors[i * 4 + 3] = 1; }
  }

  /** 遠景：同樣的岩柱放大；肋牆與寶座的稜角崩缺 */
  _far(seed) {
    const L = SPEC.grow.land, F = SPEC.env.far, far = this.world.far, k = L.farScale, mb = new MeshBuilder(), rnd = growRng(seed * 3 + 5);
    for (const g of [this.spires, this.walls, this.throne]) if (g) freeGeometry(g);
    far.spires.forEach((s, i) => {
      const yaw = F.leanYaw + (rnd() - 0.5) * 0.7, ln = Math.tan((F.leanDeg[0] + rnd() * (F.leanDeg[1] - F.leanDeg[0])) * Math.PI / 180);
      const r = s.H * (0.055 + 0.05 * rnd()) + 30;
      growPillar(mb, { x: s.x, z: s.z, r: r / k, h: s.H / k, lean: [-Math.cos(yaw) * ln, Math.sin(yaw) * ln], k: rnd() }, far._farY(s.x, s.z) - 30, seed * 11 + i, { sides: L.farSides, ringCm: L.farRing, scale: k, rough: 0.2 });
    });
    this.spires = this._colored(mb);
    this.walls = this._chip(far.wallGeom, L.ruinChip);
    this.throne = this._chip(far.throneGeom, L.ruinChip);
  }

  /** 稜角崩缺：同一個角的頂點一起移動，少數角缺一大塊 */
  _chip(src, amt) {
    const g = new p5.Geometry(), h = (a, b, c) => { const s = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453; return s - Math.floor(s); };
    for (const v of src.vertices) {
      const a = Math.round(v.x), b = Math.round(v.y), c = Math.round(v.z), q = h(a, b, c), m = amt * (q > 0.88 ? 2.6 : 0.8);
      g.vertices.push(createVector(v.x + (h(b, c, a) - 0.5) * m, v.y - q * m * 0.6, v.z + (h(c, a, b) - 0.5) * m));
    }
    for (const u of src.uvs) g.uvs.push(u);
    for (const f of src.faces) g.faces.push([...f]);
    for (const c of src.vertexColors) g.vertexColors.push(c);
    g.vertexColors.isDefault = false;
    g.computeNormals();
    return g;
  }

  _sample(x, z, c) {
    const n = this.map.size, a = this.map.a, E = SPEC.world.size;
    const fx = (x / E + 0.5) * n - 0.5, fz = (z / E + 0.5) * n - 0.5;
    if (fx < 0 || fz < 0 || fx >= n - 1 || fz >= n - 1) return 0;
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, o = (j * n + i) * 4 + c;
    return ((a[o] * (1 - u) + a[o + 4] * u) * (1 - v) + (a[o + n * 4] * (1 - u) + a[o + n * 4 + 4] * u) * v) / 255;
  }

  /** 積砂厚度 (cm)；靠近場地邊緣漸減為 0，接上遠景 */
  sandAt(x, z) {
    if (!this.active) return 0;
    const e = 1 - Math.max(Math.abs(x), Math.abs(z)) / (SPEC.world.size * 0.5);
    return e <= 0 ? 0 : this._sample(x, z, 0) * 60 * SPEC.grow.land.sandLift * Math.min(1, e / 0.06);
  }

  /** 某一點的地面成分 0..1：砂、鹽、碎石 */
  surfaceAt(x, z) {
    if (!this.active) return null;
    return { sand: this._sample(x, z, 1), salt: this._sample(x, z, 2), gravel: Math.min(1, Math.max(0, (this._sample(x, z, 3) - 0.44) / 0.28)) };
  }

  _begin(sh) {
    const W = this.world, G = SPEC.grow.ground, apoc = W.theme === 'apocalypse', C = apoc ? SPEC.grow.land.apocalypse : SPEC.grow.colors, E = SPEC.env.terrain;
    noStroke(); fill(255); shader(sh);
    W.setFogUniforms(sh);
    sh.setUniform('uGN', this.noise); sh.setUniform('uDA', this.da); sh.setUniform('uDB', this.db);
    sh.setUniform('uGMap', [SPEC.world.size, G.detailExt, G.sand, SPEC.grow.skin.salt]);
    sh.setUniform('uGWind', this.wind);
    C.rock.forEach((h, i) => sh.setUniform('uRk' + i, envRGB(h)));
    C.sand.forEach((h, i) => sh.setUniform('uSd' + i, envRGB(h)));
    sh.setUniform('uCrust', envRGB(C.crust)); sh.setUniform('uVarnish', envRGB(C.varnish));
    sh.setUniform('uAsh', envRGB(E.ash));
  }

  renderGround() {
    const W = this.world, s = this.sh.ground;
    push();
    this._begin(s);
    s.setUniform('uGA', this.cur.ga); s.setUniform('uGC', this.cur.gc);
    s.setUniform('uFireMap', W.fire.tex);
    s.setUniform('uBurnGlow', envRGB(SPEC.env.terrain.burnGlow));
    model(W.terrainGeom);
    model(W.far.terrainGeom);
    pop();
  }

  renderRocks(cam) {
    const W = this.world, s = this.sh.rock, far = W.far, fs = 1 / SPEC.grow.land.farScale, lod = SPEC.env.plants.lodDist * 0.6;
    push();
    this._begin(s);
    s.setUniform('uLKind', [0, fs * 1.6, 0]);
    model(this.spires);
    s.setUniform('uLKind', [2, 0.25, 0]);
    model(this.walls);
    push();
    translate(far.throne.x, far.throne.y, far.throne.z); rotateY(far.throne.yaw);
    model(this.throne);
    pop();
    const look = cam && cam.cx !== undefined ? V3.norm([cam.cx - cam.x, 0, cam.cz - cam.z]) : null, flat = look && Math.abs(cam.cy - cam.y) < 1.5 * Math.hypot(cam.cx - cam.x, cam.cz - cam.z);
    for (const it of this.cur.items) {
      if (flat && (it.x - cam.x) * look[0] + (it.z - cam.z) * look[2] < -900) continue;      // 在鏡頭背後
      const d = cam ? Math.hypot(it.x - cam.x, it.z - cam.z) : 0;
      s.setUniform('uLKind', [it.kind, 1, W.fire.isAshAt(it) ? 1 : 0]);
      model(it.geom[d < lod ? 0 : 1]);
    }
    pop();
  }
}

/** 啟動時與「重新生成」：皮膚 → 荒地；一次只跑一個，途中再按會在結束後補跑一次 */
class GrowDirector {
  constructor(world, renderer) {
    this.world = world; this.renderer = renderer;
    this.grower = new GrowSkin();
    world.land = new GrowLand(this.grower, world);
    this.state = 'idle'; this.message = ''; this.ms = 0; this.again = null;
    this.first = true;
  }

  get blocking() { return this.first && this.state === 'busy'; }

  _show(k, text) {
    const el = document.getElementById('growLoad');
    if (!el) return;
    el.style.display = k >= 1 ? 'none' : '';
    el.firstElementChild.textContent = text;
    el.lastElementChild.style.setProperty('--k', `${Math.round(k * 100)}%`);
  }

  async run({ skin = true, land = true } = {}) {
    if (this.state === 'busy') { this.again = { skin: skin || !!(this.again && this.again.skin), land: land || !!(this.again && this.again.land) }; return; }
    this.state = 'busy';
    const S = SPEC.grow.skin, t0 = performance.now(), share = skin && land ? 0.6 : skin ? 1 : 0;
    try {
      if (!this.grower.ok) throw new Error('這個瀏覽器不支援浮點貼圖');
      if (skin) {
        const r = await this.grower.grow({ seed: SPEC.grow.seed, count: S.count, size: S.size, ext: S.ext, joints: growJoints(), wear: S.wear, salt: S.salt, scars: S.scars, onProgress: (k, s) => this._show(Math.min(0.99, k * share), `蝗蜂 ${s}`) });
        this.renderer.setSkins(r);
      }
      if (land) await this.world.land.build(SPEC.grow.seed, (k, s) => this._show(share + (1 - share) * k * 0.99, s));
      this.ms = performance.now() - t0;
      this.message = `生成 ${(this.ms / 1000).toFixed(1)} 秒`;
      this.state = 'ready';
    } catch (e) {
      console.warn('grow:', e.message);
      this.renderer.setSkins(null);
      this.world.land.active = false;
      this.world.terrainGeom = null;
      this.message = `無法生成，沿用舊材質：${e.message.slice(0, 60)}`;
      this.state = 'failed';
    }
    this.first = false;
    this._show(1, '');
    if (this.onDone) this.onDone(this.message);
    if (this.again) { const a = this.again; this.again = null; if (this.state === 'ready') await this.run(a); }
  }
}
if (typeof window !== 'undefined') { window.GrowLand = GrowLand; window.GrowDirector = GrowDirector; }
