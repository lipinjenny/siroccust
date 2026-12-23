/**
 * grow-ground.js
 * 模擬長成的地面與岩柱（樣品用的一小塊；確認後才擴大到整個場景）
 *  · 大尺度：風把沙吹起，在岩柱與坑洞的背風面放下（grow-skin.js 的 dunes）；低地曾積水 → 鹽殼與乾裂
 *  · 近景：碎石貼圖以隨機旋轉的三角格混合（Heitz & Neyret 的作法），看不出重複
 *  · 岩柱：不規則截面 + 層理內縮 + 隨機斜切崩落；迎風面磨圓、背風面積砂、底部鹽漬
 */
const GROUND_GLSL = `
uniform sampler2D uGA; uniform sampler2D uGC; uniform sampler2D uDA; uniform sampler2D uDB;
uniform vec4 uGMap;      // 範圍、近景貼圖尺寸 (cm)、沙量、鹽量
uniform vec2 uGWind;
uniform vec3 uRk0; uniform vec3 uRk1; uniform vec3 uRk2; uniform vec3 uSd0; uniform vec3 uSd1; uniform vec3 uCrust; uniform vec3 uVarnish;
float gHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
uniform sampler2D uGN;   // 預先算好的亂數表：一次取樣 = 一個 3D 噪聲
float gN(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  vec2 q = textureLod(uGN, (i.xy + i.z * vec2(37.0, 17.0) + f.xy + 0.5) / 256.0, 0.0).xy;
  return mix(q.x, q.y, f.z);
}
float gF(vec3 p) { float a = 0.5, r = 0.0; for (int i = 0; i < 5; i++) { r += a * gN(p); p = p * 2.03 + 11.3; a *= 0.5; } return r; }
struct GTap { vec4 a; vec4 b; vec2 dh; };
// 三角格隨機旋轉、位移後混合；高的石頭優先，避免糊在一起
GTap gravelAt(vec2 cm, vec2 dx, vec2 dy, float ext) {
  vec2 g = cm / (ext * 0.31);
  vec2 sk = vec2(g.x - 0.57735 * g.y, 1.1547 * g.y);
  vec2 b = floor(sk), f = fract(sk);
  float z = 1.0 - f.x - f.y;
  vec2 v[3]; vec3 w;
  if (z > 0.0) { v[0] = b; v[1] = b + vec2(0, 1); v[2] = b + vec2(1, 0); w = vec3(z, f.y, f.x); }
  else { v[0] = b + vec2(1, 1); v[1] = b + vec2(1, 0); v[2] = b + vec2(0, 1); w = vec3(-z, 1.0 - f.y, 1.0 - f.x); }
  GTap r = GTap(vec4(0.0), vec4(0.0), vec2(0.0));
  vec4 A[3], B[3]; vec2 D[3]; vec3 k;
  for (int i = 0; i < 3; i++) {
    A[i] = vec4(0.0); B[i] = vec4(0.0); D[i] = vec2(0.0); k[i] = 0.0;
    if (w[i] < 0.12) continue;                                   // 佔比很小的一格不取樣
    float an = gHash(v[i] + 3.1) * 6.28318, c = cos(an), s = sin(an);
    mat2 R = mat2(c, -s, s, c);
    vec2 uv = R * cm / ext + vec2(gHash(v[i] + 11.7), gHash(v[i] + 29.3)), gx = R * dx / ext, gy = R * dy / ext;
    A[i] = textureGrad(uDA, uv, gx, gy); B[i] = textureGrad(uDB, uv, gx, gy);
    vec2 q = (B[i].xy - 0.498) * 5.0;
    D[i] = vec2(dot(q, gx), dot(q, gy)) * ext;
    k[i] = (w[i] - 0.12) * (w[i] - 0.12) * exp(7.0 * A[i].x);
  }
  k /= k.x + k.y + k.z;
  for (int i = 0; i < 3; i++) { r.a += A[i] * k[i]; r.b += B[i] * k[i]; r.dh += D[i] * k[i]; }
  return r;
}
vec3 gBump(vec3 N, vec3 sx, vec3 sy, vec2 dh) {
  vec2 lm = 1.6 * vec2(length(sx), length(sy)); dh = clamp(dh, -lm, lm);      // 坡度上限：避免裂縫邊緣出現像素鋸齒
  vec3 r1 = cross(sy, N), r2 = cross(N, sx); float det = dot(sx, r1);
  return normalize(abs(det) * N - sign(det) * (dh.x * r1 + dh.y * r2));
}
`;

/** kind：'ground' 地面｜'rock' 岩柱（分開編譯，避免單一著色器過大） */
function makeGrownGroundMaterial(kind) {
  return baseMaterialShader().modify({
    declarations: `
#ifdef VERTEX_SHADER
OUT vec3 vGP; OUT vec3 vGN; OUT vec3 vGV; OUT vec4 vGK;
#else
IN vec3 vGP; IN vec3 vGN; IN vec3 vGV; IN vec4 vGK;
${GROUND_GLSL}
#endif
`,
    'Vertex getObjectInputs': `(Vertex inputs) { vGP = inputs.position; vGN = inputs.normal; vGK = aVertexColor; return inputs; }`,
    'Vertex getCameraInputs': `(Vertex inputs) { vGV = inputs.position; return inputs; }`,
    'Inputs getPixelInputs': `(Inputs inputs) {
      vec3 P = vGP, n = normalize(vGN), dx = dFdx(P), dy = dFdy(P);
      vec3 N = normalize(inputs.normal), sx = dFdx(vGV), sy = dFdy(vGV);
      vec3 c; vec2 dh; float ao = 0.0, sp = 0.04;
      float big = gF(P * 0.011), mid = gF(P * 0.06 + 9.0);
      ${kind === 'ground' ? `
        vec2 uv = P.xz / uGMap.x + 0.5;
        vec4 m = texture(uGA, uv);
        // 碎石聚散：低頻區塊決定哪裡成堆、哪裡只剩沙；另取一層放大的當大石塊
        float herd = gF(vec3(P.xz * 0.0085, 40.0)) * 0.65 + gF(vec3(P.xz * 0.03, 50.0)) * 0.35;
        float rocky = smoothstep(0.44, 0.68, herd);
        GTap t = gravelAt(P.xz + 7.0 * vec2(mid, big), dx.xz, dy.xz, uGMap.y * (0.55 + 0.0 * mid));
        GTap t2 = gravelAt(P.xz * 1.0 + 300.0, dx.xz, dy.xz, uGMap.y * 2.7);
        float bigK = smoothstep(0.5, 0.72, gF(vec3(P.xz * 0.012, 70.0))) * smoothstep(0.4, 0.8, t2.a.y);
        t.a = mix(t.a, t2.a, bigK); t.b = mix(t.b, t2.b, bigK); t.dh = mix(t.dh * 0.55, t2.dh * 2.4, bigK);
        float sand = clamp(m.y * uGMap.z * 1.15 + (mid - 0.5) * 0.45, 0.0, 1.0);
        float cover = smoothstep(0.0, 0.45, sand * 0.7 + 0.62 - 1.05 * rocky + 0.7 * (0.3 - t.a.x) - 0.55 * bigK);       // 沙把小石頭埋掉，大的露頭
        float st = t.a.y * (1.0 - cover);
        c = mix(uSd0, uSd1, smoothstep(0.25, 0.75, 0.55 * big + 0.45 * mid + 0.3 * (t.a.w - 0.5)));
        vec3 sc = mix(uRk0, uRk2, fract(t.a.z * 5.7)) * (0.7 + 0.6 * t.a.z);
        c = mix(c * mix(0.78, 1.0, cover), sc, st);
        float fine = t.a.w - 0.5;
        float px = length(dx.xz) + length(dy.xz);
        fine += (gN(vec3(P.xz * 2.7, 1.0)) - 0.5) * 0.9 * (1.0 - smoothstep(0.15, 0.6, px)) + (gN(vec3(P.xz * 0.8, 4.0)) - 0.5) * 0.7 * (1.0 - smoothstep(0.6, 2.0, px));   // 沙粒
        // 鹽殼：厚薄不一，被石頭頂破
        float cr = texture(uGC, uv).x;
        float salt = m.z * uGMap.w;
        salt = smoothstep(0.28, 0.72, salt + 0.55 * (mid - 0.5) + 0.35 * (big - 0.5) + 0.2 * fine) * (1.0 - 0.75 * st);
        c = mix(c, uCrust * (0.66 + 0.42 * mid + 0.3 * fine), salt * 0.86);
        c *= 1.0 - 0.7 * smoothstep(0.1, 0.9, cr) * mix(0.55, 1.0, salt);
        c *= 1.0 + 0.42 * fine;
        ao = t.b.z * (1.0 - 0.7 * cover);
        dh = t.dh * mix(1.15, 0.4, max(cover, salt * 0.7));
        float crx = -cr * 1.1 + fine * 0.22;
        dh += vec2(dFdx(crx), dFdy(crx)) + vec2(dFdx(mid), dFdy(mid)) * 1.6 * salt;
      ` : `
        // 岩柱：vGK.g = 個體亂數、vGK.b = 離地高度比例
        vec3 w = pow(abs(n), vec3(4.0)); w /= w.x + w.y + w.z;
        vec3 q = P + 5.0 * vec3(big, mid, big);
        float tilt = P.y + 0.16 * P.x + 14.0 * (gF(vec3(P.xz * 0.02, vGK.g * 9.0)) - 0.5);
        float lay = gN(vec3(tilt * 0.11, vGK.g * 31.0, 2.0)) * 0.6 + gN(vec3(tilt * 0.42, vGK.g * 7.0, 5.0)) * 0.4;     // 層理：厚薄不等
        c = mix(uRk0, uRk1, smoothstep(0.2, 0.7, lay));
        c = mix(c, uRk2, smoothstep(0.62, 0.9, lay) * 0.7);
        GTap t1 = gravelAt(vec2(w.x > w.z ? P.z : P.x, P.y * 0.8) + 40.0 * vGK.g, vec2(w.x > w.z ? dx.z : dx.x, dx.y * 0.8), vec2(w.x > w.z ? dy.z : dy.x, dy.y * 0.8), uGMap.y * 0.9);
        float r1 = gF(q * vec3(0.16, 0.07, 0.16)), r2 = gF(q * vec3(0.5, 0.8, 0.5) + 4.0), r3 = gN(P * 2.3);
        float pit = smoothstep(0.6, 0.78, gF(P * 0.21 + 31.0));
        float cr = 1.0 - smoothstep(0.0, 0.05, abs(gF(q * vec3(0.045, 0.012, 0.045) + 60.0) - 0.47));
        float cr2 = 1.0 - smoothstep(0.0, 0.03, abs(gF(q * 0.09 + 80.0) - 0.45));
        float windF = dot(n.xz, -uGWind);                                                                       // 1 = 迎風
        float rough = mix(1.0, 0.4, smoothstep(0.1, 0.9, windF));
        c *= 0.62 + 0.5 * r2 + 0.3 * r1;
        c = mix(c, uVarnish, smoothstep(0.5, 0.72, gF(P * vec3(0.05, 0.016, 0.05) + 20.0)) * 0.62 * smoothstep(-0.7, 0.4, -windF + 0.4 * n.y));   // 岩漆：順著水流的深色
        c = mix(c, uRk2 * 1.12, smoothstep(0.35, 0.95, windF) * 0.4 * r1 * 1.6);
        float up = smoothstep(0.35, 0.85, n.y + 0.3 * (r2 - 0.5));
        c = mix(c, mix(uSd0, uSd1, mid), up * 0.85);                                                            // 平台積砂
        float foot = smoothstep(0.2, 0.0, vGK.b - 0.16 * (mid - 0.4));
        c = mix(c, uCrust * 0.85, foot * smoothstep(0.42, 0.65, mid) * 0.75);
        c *= 1.0 - 0.6 * max(cr, cr2 * 0.6) - 0.4 * pit * rough;
        c *= 0.85 + 0.3 * r3;
        float h = 3.4 * r1 + 1.5 * r2 * rough + 0.16 * r3 - 1.6 * cr - 0.7 * cr2 - 0.9 * pit * rough + 1.2 * lay;
        dh = vec2(dFdx(h), dFdy(h)) + t1.dh * 0.25 * rough * (1.0 - up);
        ao = 0.3 * max(cr, pit);
      `}
      c *= 1.0 - 0.6 * ao;
      inputs.normal = gBump(N, sx, sy, dh);
      inputs.color = vec4(c, 1.0); inputs.ambientMaterial = c; inputs.specularMaterial = vec3(sp); inputs.shininess = 6.0;
      return inputs;
    }`
  });
}

class GrowGround {
  /** @param {GrowSkin} grower */
  constructor(grower) { this.grower = grower; }

  async build(seed, opt = {}) {
    const G = SPEC.grow.ground, S = this.grower;
    if (!S.ok) return false;
    const rnd = growRng(seed + 40);
    const a = G.windDeg * Math.PI / 180;
    this.wind = [Math.cos(a), Math.sin(a)];
    // 岩柱：一叢高低懸殊，加上零星殘樁
    this.pillars = [];
    const cx = -0.12 * G.ext, cz = -0.16 * G.ext;
    for (let i = 0; i < 9; i++) {
      const big = i < 3, far = i > 6;
      const x = far ? (rnd() - 0.5) * G.ext * 0.8 : cx + (rnd() + rnd() - 1) * 150, z = far ? (rnd() - 0.5) * G.ext * 0.8 : cz + (rnd() + rnd() - 1) * 110;
      this.pillars.push({ x, z, r: big ? 34 + rnd() * 24 : 11 + rnd() * 20, h: big ? 210 + rnd() * 230 : 22 + rnd() * rnd() * 190, lean: [(rnd() - 0.5) * 0.26, (rnd() - 0.5) * 0.26], k: rnd() });
    }
    const dune = await S.dunes({ seed, size: G.size, ext: G.ext, wind: this.wind,
      obstacles: this.pillars.map((p) => ({ x: p.x + G.ext / 2, y: p.z + G.ext / 2, r: p.r * 1.05 })) });
    const grav = await S.gravel({ seed, size: G.detail, ext: G.detailExt });
    this.map = dune;
    const at = (u, v, c) => dune.a[(Math.min(G.size - 1, Math.max(0, Math.floor(v * G.size))) * G.size + Math.min(G.size - 1, Math.max(0, Math.floor(u * G.size)))) * 4 + c] / 255;
    const crack = S.mudCracks({ seed, size: G.crack, ext: G.ext, mask: (u, v) => { const s = at(u, v, 2) * 1.5 - at(u, v, 1) * 0.8; return Math.min(1, Math.max(0, s)); } });
    this.tex = { ga: GrowSkin.toTexture(G.size, G.size, dune.a, 'CLAMP_TO_EDGE'), gc: GrowSkin.toTexture(G.crack, G.crack, crack, 'CLAMP_TO_EDGE'),
      da: GrowSkin.toTexture(G.detail, G.detail, grav.a), db: GrowSkin.toTexture(G.detail, G.detail, grav.b) };
    this._mesh(G);
    if (!this.sh) {
      this.noise = growNoiseTexture();
      this.sh = { ground: makeGrownGroundMaterial('ground'), rock: makeGrownGroundMaterial('rock') };
    }
    return true;
  }

  heightAt(x, z) {
    const G = SPEC.grow.ground, n = G.size, a = this.map.a;
    const fx = Math.min(n - 1.01, Math.max(0, (x / G.ext + 0.5) * n - 0.5)), fz = Math.min(n - 1.01, Math.max(0, (z / G.ext + 0.5) * n - 0.5));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, q = (I, J) => a[(J * n + I) * 4];
    const h = (q(i, j) * (1 - u) + q(i + 1, j) * u) * (1 - v) + (q(i, j + 1) * (1 - u) + q(i + 1, j + 1) * u) * v;
    return (h / 255 - 0.5) * 90;
  }

  _mesh(G) {
    for (const g of this.geoms || []) freeGeometry(g);
    const mb = new MeshBuilder(), n = 150, E = G.ext;
    // 8 位元高度會有階梯 → 取樣時平均
    const H = (x, z) => { let s = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += this.heightAt(x + i * 4, z + j * 4); return s / 9; };
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const x = (i / n - 0.5) * E, z = (j / n - 0.5) * E;
      mb.addVertex(createVector(x, H(x, z), z), createVector(0, 1, 0), [i / n, j / n], [0, 0, 0, 1]);
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1; mb.addTri(a, c, d); mb.addTri(a, d, b); }
    this.geoms = [mb.build()];
    this.pillars.forEach((p, i) => { const m = new MeshBuilder(); growPillar(m, p, H(p.x, p.z), i); this.geoms.push(m.build()); });
  }

  render() {
    if (!this.geoms || !this.sh) return;
    const G = SPEC.grow.ground, C = SPEC.grow.colors;
    const rgb = (h) => { const c = color(h); return [red(c) / 255, green(c) / 255, blue(c) / 255]; };
    for (const kind of ['ground', 'rock']) {
      const s = this.sh[kind];
      push();
      noStroke(); fill(255); shader(s);
      s.setUniform('uGN', this.noise);
      if (kind === 'ground') { s.setUniform('uGA', this.tex.ga); s.setUniform('uGC', this.tex.gc); }
      s.setUniform('uDA', this.tex.da); s.setUniform('uDB', this.tex.db);
      s.setUniform('uGMap', [G.ext, G.detailExt, G.sand, SPEC.grow.skin.salt]);
      s.setUniform('uGWind', this.wind);
      C.rock.forEach((h, i) => s.setUniform('uRk' + i, rgb(h)));
      C.sand.forEach((h, i) => s.setUniform('uSd' + i, rgb(h)));
      s.setUniform('uCrust', rgb(C.crust)); s.setUniform('uVarnish', rgb(C.varnish));
      if (kind === 'ground') model(this.geoms[0]);
      else for (let i = 1; i < this.geoms.length; i++) model(this.geoms[i]);
      pop();
    }
  }
}

/** 著色器用的亂數表 */
function growNoiseTexture() {
  const N = new Uint8Array(256 * 256 * 4), q = growRng(99);
  for (let i = 0; i < 65536; i++) N[i * 4] = Math.floor(q() * 256);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) { const o = (y * 256 + x) * 4; N[o + 1] = N[(((y + 17) & 255) * 256 + ((x + 37) & 255)) * 4]; N[o + 3] = 255; }
  return GrowSkin.toTexture(256, 256, N);
}

/**
 * 岩柱：放樣後以隨機平面斜切（崩落的斷面），再依層理縮放
 * p = { x, z, r, h, lean:[x,z], k }（公分）；scale 放大整根（遠景用）；同一根不論細緻度外形相同
 */
function growPillar(mb, p, y0, idx, { sides = 44, ringCm = 5, scale = 1, rough = 0 } = {}) {
  const rnd = growRng(idx * 97 + Math.floor(p.k * 1e6)), base = mb.vertices.length;
  const rings = Math.max(8, Math.round(p.h / ringCm)), nz = envLikeNoise;
  const layers = []; let y = 0;
  while (y < p.h + 40) { const t = 6 + rnd() * rnd() * 58; layers.push({ y0: y, y1: y + t, k: 0.76 + 0.3 * rnd(), ox: (rnd() - 0.5) * 0.2, oz: (rnd() - 0.5) * 0.2, soft: rnd() }); y += t; }
  const cuts = Array.from({ length: 7 + Math.floor(rnd() * 8) }, () => { const a = rnd() * 6.283, up = (rnd() - 0.25) * 0.9, l = Math.hypot(1, up), yy = rnd() * p.h; const q = p.r * (0.55 + 0.42 * rnd()); return { n: [Math.cos(a) / l, up / l, Math.sin(a) / l], y: yy, d: q, h: 18 + rnd() * 70 }; });
  const top = Array.from({ length: 3 }, () => { const a = rnd() * 6.283, l = 0.25 + rnd() * 0.9; return [Math.cos(a) * l, Math.sin(a) * l, p.h * (0.8 + 0.2 * rnd())]; });
  const put = (x, Y, z, u, v, f) => mb.addVertex(createVector(p.x + (x + p.lean[0] * Y) * scale, y0 + Y * scale, p.z + (z + p.lean[1] * Y) * scale), createVector(0, 1, 0), [u, v], [1, p.k, f, 1]);
  let mx = 0, my = 0, mz = 0;
  for (let j = 0; j <= rings; j++) {
    const t = j / rings, yy = -22 + t * (p.h + 22);
    const L = layers.find((q) => yy < q.y1) || layers[layers.length - 1];
    const e = Math.min(1, Math.max(0, Math.min(yy - L.y0, L.y1 - yy) / 5));
    for (let i = 0; i < sides; i++) {
      const a = i / sides * 6.28318, c = Math.cos(a), s = Math.sin(a);
      let r = p.r * L.k * (1.12 - 0.42 * Math.pow(Math.max(0, t), 1.3)) * (1 - 0.13 * (1 - e) * (0.4 + L.soft));
      r *= 0.72 + 0.6 * nz(c * 1.5 + idx * 7, s * 1.5 + yy * 0.012, idx) + 0.16 * nz(c * 5 + yy * 0.05, s * 5 - yy * 0.04, idx + 9) + rough * (nz(c * 9 + yy * 0.13, s * 9 + yy * 0.11, idx + 21) - 0.5);
      let x = c * r + L.ox * p.r, z = s * r + L.oz * p.r, Y = yy;
      for (const q of cuts) {
        const dy = (Y - q.y); if (Math.abs(dy) > q.h) continue;
        const d = x * q.n[0] + dy * q.n[1] + z * q.n[2] - q.d;
        if (d > 0) { x -= q.n[0] * d; z -= q.n[2] * d; }
      }
      for (const q of top) Y = Math.min(Y, q[2] - (x * q[0] + z * q[1]));
      put(x, Y, z, i / sides, t, Math.min(1, Math.max(0, Y / Math.max(p.h, 90))));
      if (j === rings) { mx += x / sides; my += Y / sides; mz += z / sides; }
    }
  }
  for (let j = 0; j < rings; j++) for (let i = 0; i < sides; i++) { const a = base + j * sides + i, b = base + j * sides + (i + 1) % sides, c = a + sides, d = b + sides; mb.addTri(a, c, d); mb.addTri(a, d, b); }
  const o = base + rings * sides, k = put(mx, my + 1, mz, 0.5, 1, 1);
  for (let i = 0; i < sides; i++) mb.addTri(o + i, k, o + (i + 1) % sides);
}

/** 2D value noise 0..1（岩柱外形用） */
function envLikeNoise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
  const h = (a, b) => { let k = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(seed + 7, 1274126177); k = Math.imul(k ^ (k >>> 13), 1274126177); return ((k ^ (k >>> 16)) >>> 0) / 4294967296; };
  const s = (t) => t * t * (3 - 2 * t);
  return (h(i, j) * (1 - s(u)) + h(i + 1, j) * s(u)) * (1 - s(v)) + (h(i, j + 1) * (1 - s(u)) + h(i + 1, j + 1) * s(u)) * s(v);
}
if (typeof window !== 'undefined') window.GrowGround = GrowGround;
