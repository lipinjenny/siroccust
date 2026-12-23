/**
 * geometry.js
 * 3D 幾何模型生成與渲染器：
 * 1. 座標軸輔助物（X 紅、Y 綠、Z 藍，長度 180cm 驗證 Y 向上為正）
 * 2. 蜂蝗連續流線生物本體 (buildBody)：
 *    - 脊線 (Spine)：Catmull-Rom 樣條通過 6 個控制點，總長 SPEC.body.length (120cm)，
 *      頭、胸、腹長度比依循 SPEC.style.proportion (0.191 : 0.309 : 0.500)
 *    - 半徑剖面 r(u)：頭/胸/腹三隆起以 log-sum-exp (k≈12) 平滑取最大值，
 *      兩處收腰以 waistRatio 修正；腹部 9 段、胸部 2 段覆瓦台階；尾端冪次收尖
 *    - 橫截面超橢圓 (Superellipse)：背側 n=2.8 (圓拱)，腹側 n=2.0 (微扁)，放樣 rings × sides
 *    - 對稱鏡像：只建一半再鏡像（X 軸左右對稱），確保完全水密無接縫
 *    - uv.x 保留為脊線正規化弧長 u (0 頭 ~ 1 尾)，專供 Shader 做相位變形
 * 3. Debug 模式：支援線框 (Wireframe)、法線 (Normals) 與金色脊線 (Spine) 視覺化
 * 所有數值嚴格由 SPEC 物件讀取，禁止硬編碼數值。
 */

/**
 * 輕量幾何建構器：沿用 buildBody 已驗證的 p5.Geometry 寫法
 * （vertices / uvs / faces + computeNormals），供 scutesV2 使用。
 */
class MeshBuilder {
  constructor() {
    this.vertices = [];
    this.normals = [];
    this.uvs = [];
    this.colors = [];
    this.faces = [];
  }

  addVertex(pos, normal, uv, color) {
    const index = this.vertices.length;
    this.vertices.push(pos);
    this.normals.push(normal);
    this.uvs.push(uv);
    const c = color || [1, 1, 1, 1];
    this.colors.push(c[0], c[1], c[2], c[3]);
    return index;
  }

  addTri(a, b, c) {
    this.faces.push([a, b, c]);
  }

  build() {
    const geom = new p5.Geometry();
    for (const v of this.vertices) geom.vertices.push(v);
    for (const uv of this.uvs) geom.uvs.push(uv);
    for (const f of this.faces) geom.faces.push(f);
    for (const c of this.colors) geom.vertexColors.push(c);
    if (geom.vertexColors.length > 0) geom.vertexColors.isDefault = true;
    geom.computeNormals();
    return geom;
  }
}

class GeometryManager {
  constructor() {
    // 讀取 SPEC.style 造型風格參數（符合驗收條件：style 只被 geometry.js 與 shaders.js 讀取）
    this.style = SPEC.style;

    // 快取生成之 p5.Geometry，避免每幀重複建立浪費 GPU 頻寬
    // 快取 key 只依 seed 與 LOD（不含 phaseValue：相位外形變形留待 2F vertex shader）
    this.cachedBodyGeometry = null;
    this.cachedBodyKey = null;

    // 甲胄四層幾何快取（鱗片/疣粒/結晶/科技碎片），快取 key = seed | LOD
    this.cachedArmor = null;
    this.cachedArmorSeed = null;
    this.cachedArmorKey = null;

    // 新版盾形鱗片快取（單一 p5.Geometry）
    this.cachedScutesV2 = null;
    this.cachedScutesV2Seed = null;
    this.cachedScutesV2Key = null;
    this.scutesV2Stats = null;

    // 新版疣粒快取（單一 p5.Geometry）
    this.cachedWartsV2 = null;
    this.cachedWartsV2Seed = null;
    this.cachedWartsV2Key = null;
    this.wartsV2Stats = null;

    // 脊線控制點小球（預建一次，取代每幀 sphere()）
    this._spineCtlGeom = null;

    // 脊線控制點快取
    this.spineControlPoints = [];
    this.spineSamplePoints = [];

    // 脊線弧長查找表（s 對外一律代表正規化弧長 u）
    this.spineArc = null;

    // true 時 debug/material-batch 讓 p5 使用 vertexColors；
    // false 時 vertexColors.isDefault=true，legacy fill()/model() 忽略資料。
    this.vertexColorChannelEnabled = false;
  }

  /**
   * Set the per-geometry vertex-color default without touching draw calls.
   * Intended for one-time mode switches, not per-model toggles.
   *
   * @param {p5.Geometry|null} geom
   * @returns {p5.Geometry|null}
   */
  _applyVertexColorChannel(geom) {
    if (geom && geom.vertexColors && geom.vertexColors.length > 0) {
      geom.vertexColors.isDefault = !this.vertexColorChannelEnabled;
    }
    return geom;
  }

  /**
   * Enable/disable vertexColors for every cached layer at once.
   * p5 still uploads the attribute when isDefault=true; only the
   * default fill path ignores it.
   *
   * @param {boolean} enabled
   */
  setVertexColorChannel(enabled) {
    this.vertexColorChannelEnabled = !!enabled;
    this._applyVertexColorChannel(this.cachedBodyGeometry);
    this._applyVertexColorChannel(this.cachedScutesV2);
    this._applyVertexColorChannel(this.cachedWartsV2);
    if (this.cachedArmor) {
      this._applyVertexColorChannel(this.cachedArmor.scutes);
      this._applyVertexColorChannel(this.cachedArmor.crystals);
      this._applyVertexColorChannel(this.cachedArmor.techFlakes);
      this._applyVertexColorChannel(this.cachedArmor.warts);
    }
  }

  /**
   * 平滑階梯函數 (Smoothstep)
   */
  smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  /**
   * 平滑隆起曲線 (Smooth Hump)
   */
  smoothHump(s, start, peak, end) {
    if (s < start || s > end) return 0;
    if (s <= peak) {
      return this.smoothstep(start, peak, s);
    } else {
      return 1 - this.smoothstep(peak, end, s);
    }
  }

  /**
   * 計算 3D Catmull-Rom 樣條點
   */
  evalCatmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;

    const x = 0.5 * ((2 * p1.x) +
      (-p0.x + p2.x) * t +
      (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
      (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);

    const y = 0.5 * ((2 * p1.y) +
      (-p0.y + p2.y) * t +
      (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
      (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);

    const z = 0.5 * ((2 * p1.z) +
      (-p0.z + p2.z) * t +
      (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 +
      (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3);

    return createVector(x, y, z);
  }

  /**
   * 取得指定脊線弧長參數 s (0.0 ~ 1.0) 處的空間位置與切線
   * 對外 s 一律代表正規化弧長 u；內部再換算回樣條參數 t。
   * @param {number} s - 脊線歸一化弧長 (0 頭 ~ 1 尾)
   * @param {Array<p5.Vector>} controlPoints
   * @returns {{ pos: p5.Vector, tangent: p5.Vector }}
   */
  getSpinePoint(s, controlPoints) {
    const cp = controlPoints || this.spineControlPoints;
    if (!this.spineArc || this.spineArc.controlPoints !== cp) {
      this.buildSpineArcTable(cp);
    }
    return this._getSpinePointAtSplineParam(this.sOfArc(s), cp);
  }

  /**
   * 建立脊線弧長查找表（以均勻樣條參數 t 取樣，累積弦長後正規化）。
   * @param {Array<p5.Vector>} controlPoints
   * @param {number} [n]
   * @returns {{ controlPoints, n, arc: Float64Array, totalLength: number }}
   */
  buildSpineArcTable(controlPoints, n = this.style.bodyProfile.arcSamples) {
    const samples = Math.max(2, Math.floor(n));
    const arc = new Float64Array(samples + 1);
    let total = 0;
    let prev = this._getSpinePointAtSplineParam(0, controlPoints).pos;

    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const p = this._getSpinePointAtSplineParam(t, controlPoints).pos;
      total += p5.Vector.dist(prev, p);
      arc[i] = total;
      prev = p;
    }

    const invTotal = total > 0 ? 1 / total : 1;
    for (let i = 0; i <= samples; i++) arc[i] *= invTotal;

    this.spineArc = { controlPoints, n: samples, arc, totalLength: total };
    return this.spineArc;
  }

  /**
   * 樣條參數 t → 正規化弧長 u。
   * @param {number} t
   * @returns {number}
   */
  arcOfS(t) {
    const a = this.spineArc;
    const ct = Math.max(0, Math.min(1, t));
    if (!a) return ct;
    const x = ct * a.n;
    const i = Math.min(a.n - 1, Math.floor(x));
    const f = x - i;
    return a.arc[i] + (a.arc[i + 1] - a.arc[i]) * f;
  }

  /**
   * 正規化弧長 u → 樣條參數 t。
   * @param {number} u
   * @returns {number}
   */
  sOfArc(u) {
    const a = this.spineArc;
    const cu = Math.max(0, Math.min(1, u));
    if (!a) return cu;
    let lo = 0;
    let hi = a.n;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (a.arc[mid] <= cu) lo = mid;
      else hi = mid;
    }
    const span = a.arc[hi] - a.arc[lo];
    const f = span > 0 ? (cu - a.arc[lo]) / span : 0;
    return (lo + f) / a.n;
  }

  /**
   * 以樣條參數 t 直接求脊線點（供弧長表建立與內部換算使用）。
   * @param {number} s - 樣條參數 (0~1)
   * @param {Array<p5.Vector>} controlPoints
   * @returns {{ pos: p5.Vector, tangent: p5.Vector }}
   */
  _getSpinePointAtSplineParam(s, controlPoints) {
    const numSegments = controlPoints.length - 1;
    const clampedS = Math.max(0, Math.min(1, s));
    const u = clampedS * numSegments;
    const idx = Math.min(numSegments - 1, Math.floor(u));
    const t = u - idx;

    const p0 = controlPoints[Math.max(0, idx - 1)];
    const p1 = controlPoints[idx];
    const p2 = controlPoints[Math.min(numSegments, idx + 1)];
    const p3 = controlPoints[Math.min(numSegments, idx + 2)];

    const pos = this.evalCatmullRom(p0, p1, p2, p3, t);

    // 微分求切線
    const dt = 0.005;
    const posNext = this.evalCatmullRom(p0, p1, p2, p3, Math.min(1, t + dt));
    const tangent = p5.Vector.sub(posNext, pos).normalize();
    if (tangent.mag() === 0) tangent.set(-1, 0, 0);

    return { pos, tangent };
  }

  /**
   * 三個高斯隆起的平滑最大值包絡（不含基礎比例與台階）。
   * @param {number} u - 脊線正規化弧長 (0~1)
   * @returns {number}
   */
  _radiusEnvelope(u) {
    const bp = this.style.bodyProfile;
    let expSum = 0;
    for (let i = 0; i < bp.centers.length; i++) {
      const d = (u - bp.centers[i]) / bp.widths[i];
      const amp = i === 0 ? bp.amplitudes[i] * bp.headScale : bp.amplitudes[i];
      const hump = amp * Math.exp(-d * d);
      expSum += Math.exp(bp.smoothMaxK * hump);
    }
    return Math.log(expSum) / bp.smoothMaxK;
  }

  /**
   * 收腰修正的平滑權重：僅在左右隆起中心之間生效，於分界點為 1。
   * @param {number} u
   * @param {number} leftCenter
   * @param {number} boundary
   * @param {number} rightCenter
   * @returns {number}
   */
  _waistNotch(u, leftCenter, boundary, rightCenter) {
    if (u <= leftCenter || u >= rightCenter) return 0;
    if (u <= boundary) return this.smoothstep(leftCenter, boundary, u);
    return 1 - this.smoothstep(boundary, rightCenter, u);
  }

  /**
   * 計算特定脊線弧長位置 u 之連續半徑剖面 r(u)
   * 1. 頭/胸/腹三個高斯隆起，以 log-sum-exp (k≈12) 平滑取最大值
   * 2. 於頭胸、胸腹分界套用 waistRatio 收腰修正
   * 3. 尾端以 (1 - smoothstep(tailStart,1,u))^tailPower 收尖
   * 4. 腹部依 scutes.count 段、胸部 2 段套用覆瓦台階 r' = r(1 + a·t^p)
   * 5. 最後乘上 bodyThickness 全域厚度倍率
   * @param {number} u - 脊線正規化弧長 (0~1)
   * @returns {number} 半徑 (cm)
   */
  evalRadiusProfile(u) {
    const prop = this.style.proportion; // head: 0.191, thorax: 0.309, abdomen: 0.500
    const bp = this.style.bodyProfile;
    const uNeck = prop.head;                 // 0.191 (頭胸分界)
    const uWaist = prop.head + prop.thorax;  // 0.500 (胸腹分界)
    const cu = Math.max(0, Math.min(1, u));
    const maxR = SPEC.body.thoraxR;

    // 1. 三個隆起以 smooth-max (log-sum-exp) 合併
    const envelope = this._radiusEnvelope(cu);
    const shaped = bp.baseRatio + (1 - bp.baseRatio) * envelope;
    let r = maxR * shaped;

    // 2. 收腰修正：分界點半徑 = waistRatio × 相鄰較小隆起半徑
    const peakR = bp.amplitudes.map((amp, i) => {
      const effectiveAmp = i === 0 ? amp * bp.headScale : amp;
      return maxR * (bp.baseRatio + (1 - bp.baseRatio) * effectiveAmp);
    });
    const neckTarget = bp.waistRatio * Math.min(peakR[0], peakR[1]);
    const waistTarget = bp.waistRatio * Math.min(peakR[1], peakR[2]);
    const envNeck = this._radiusEnvelope(uNeck);
    const envWaist = this._radiusEnvelope(uWaist);
    const rNeckNat = maxR * (bp.baseRatio + (1 - bp.baseRatio) * envNeck);
    const rWaistNat = maxR * (bp.baseRatio + (1 - bp.baseRatio) * envWaist);

    let corr = 1;
    const notchNeck = this._waistNotch(cu, bp.centers[0], uNeck, bp.centers[1]);
    const notchWaist = this._waistNotch(cu, bp.centers[1], uWaist, bp.centers[2]);
    if (notchNeck > 0 && rNeckNat > 1e-6) {
      corr += (neckTarget / rNeckNat - 1) * notchNeck;
    }
    if (notchWaist > 0 && rWaistNat > 1e-6) {
      corr += (waistTarget / rWaistNat - 1) * notchWaist;
    }
    r *= Math.max(0, corr);

    // 3. 尾端收尖
    const tail = Math.pow(1 - this.smoothstep(bp.tailStart, 1, cu), bp.tailPower);

    // 4. 覆瓦台階：腹部 count 段、胸部 2 段（段長依 shrink 遞減）
    let step = 1;
    if (cu >= uWaist && cu < 1) {
      step = this.scuteStepFactor(
        cu, uWaist, 1,
        this.style.scutes.count, this.style.scutes.shrink,
        bp.shingleDepth, bp.scuteP
      );
    } else if (cu >= uNeck && cu < uWaist) {
      step = this.scuteStepFactor(
        cu, uNeck, uWaist,
        bp.thoraxSteps, 1,
        bp.shingleDepth * bp.thoraxShingleScale, bp.scuteP
      );
    }

    // 5. 全域厚度倍率
    return Math.max(0, r * tail * step * bp.bodyThickness);
  }

  /**
   * 覆瓦台階倍率：段內 t∈[0,1)，回傳 1 + a·t^p
   * 段長依 shrink 逐段遞減（shrink=1 表示等長）
   * @param {number} s - 脊線座標
   * @param {number} sStart - 區間起點
   * @param {number} sEnd - 區間終點
   * @param {number} count - 段數
   * @param {number} shrink - 段長遞減率
   * @param {number} a - 台階振幅
   * @param {number} p - 台階指數
   * @returns {number}
   */
  // STAGE14B body radius morph (SPEC.morph.body) -------------------------------
  // evalRadius(u, theta) = evalRadiusProfile(u) (proportions, arc LUT, waist, shingle steps)
  // modulated by: ridges (x), terrace (x), cracks (-), lumps (smooth-max), mirror break.
  // All strengths scale with SPEC.morph.chaos; floor = 0.35 * base radius.

  /** Deterministic hash of an integer lattice point -> [0,1). */
  _mHash3(x, y, z, s) {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647) ^ Math.imul(s | 0, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  /** Trilinear value noise with smoothstep fade, returns [0,1]. */
  _mNoise3(x, y, z, s) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const fx = x - ix, fy = y - iy, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
    const h = (a, b, c) => this._mHash3(ix + a, iy + b, iz + c, s);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(h(0, 0, 0), h(1, 0, 0), ux), l(h(0, 1, 0), h(1, 1, 0), ux), uy),
      l(l(h(0, 0, 1), h(1, 0, 1), ux), l(h(0, 1, 1), h(1, 1, 1), ux), uy), uz);
  }

  /** Ridged multifractal (Musgrave): sharp crests where the base noise crosses its mean. [0,1] */
  _mRidged(x, y, z, s, octaves) {
    let sum = 0, norm = 0, amp = 1, w = 1, f = 1;
    for (let o = 0; o < octaves; o++) {
      let sig = 1 - Math.abs(2 * this._mNoise3(x * f, y * f, z * f, s + o * 101) - 1);
      sig = sig * sig * w;
      w = Math.min(1, Math.max(0, sig * 2));
      sum += sig * amp;
      norm += amp;
      amp *= 0.5;
      f *= 2.03;
    }
    return sum / norm;
  }

  /** Voronoi F2 - F1 (cell units): ~0 on cell borders. */
  _mVoronoiEdge(x, y, z, s) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    let f1 = 9, f2 = 9;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      const cx = ix + a, cy = iy + b, cz = iz + c;
      const dx = cx + this._mHash3(cx, cy, cz, s) - x;
      const dy = cy + this._mHash3(cx, cy, cz, s + 7) - y;
      const dz = cz + this._mHash3(cx, cy, cz, s + 13) - z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    return f2 - f1;
  }

  /** Terrace: quantise v in [0,1] into n steps with smoothed risers (soft in (0,0.5]). */
  _mTerrace(v, n, soft) {
    const t = Math.max(0, Math.min(1, v)) * n;
    const f = Math.floor(t);
    const fr = t - f;
    return Math.min(1, (f + this.smoothstep(1 - soft, 1, fr)) / n);
  }

  /** Local position t in [0,1) inside the current shingle step, or -1 outside shingle zones. */
  _shingleLocalT(u) {
    const prop = this.style.proportion;
    const bp = this.style.bodyProfile;
    const uNeck = prop.head, uWaist = prop.head + prop.thorax;
    let s0, s1, count, shrink;
    if (u >= uWaist && u < 1) { s0 = uWaist; s1 = 1; count = this.style.scutes.count; shrink = this.style.scutes.shrink; }
    else if (u >= uNeck && u < uWaist) { s0 = uNeck; s1 = uWaist; count = bp.thoraxSteps; shrink = 1; }
    else return -1;
    let wsum = 0;
    for (let i = 0; i < count; i++) wsum += Math.pow(shrink, i);
    let cur = s0;
    for (let i = 0; i < count; i++) {
      const len = (s1 - s0) * Math.pow(shrink, i) / wsum;
      if (u < cur + len || i === count - 1) return Math.max(0, Math.min(1, (u - cur) / len));
      cur += len;
    }
    return -1;
  }

  /** Seeded lumps (signed theta), left side = lerp(mirror of right, independent, asymmetry). */
  _morphLumps() {
    const M = SPEC.morph;
    const LB = M.body.lumps;
    const key = `${M.seed}|${M.asymmetry}|${LB.count}|${LB.height}`;
    if (this._mLumpKey === key) return this._mLumps;
    const gen = (side, i) => {
      const r = morphRng(M.seed, 'bodyLumps', side, i);
      return { u: 0.06 + 0.88 * r(), th: (0.1 + 0.8 * r()) * Math.PI, su: 0.03 + 0.05 * r(),
        st: 0.14 + 0.22 * r(), h: LB.height[0] + (LB.height[1] - LB.height[0]) * r() };
    };
    const cnt = (side) => { const r = morphRng(M.seed, 'bodyLumpCount', side, 0); return LB.count[0] + Math.floor(r() * (LB.count[1] - LB.count[0] + 1)); };
    const nR = cnt(1);
    const nL = Math.round(nR + (cnt(-1) - nR) * M.asymmetry);
    const out = [];
    for (let i = 0; i < Math.max(nR, nL); i++) {
      const R = gen(1, i);
      const I = gen(-1, i);
      const a = M.asymmetry;
      if (i < nR) out.push({ u: R.u, th: R.th, su: R.su, st: R.st, h: R.h });
      if (i < nL) out.push({ u: R.u + (I.u - R.u) * a, th: -(R.th + (I.th - R.th) * a), su: R.su + (I.su - R.su) * a,
        st: R.st + (I.st - R.st) * a, h: R.h + (I.h - R.h) * a });
    }
    this._mLumpKey = key;
    this._mLumps = out;
    return out;
  }

  /** Cache signature of everything that changes the morphed surface. */
  morphKey() {
    const M = SPEC.morph;
    return M && M.body ? JSON.stringify([M.seed, M.chaos, M.asymmetry, M.body]) : '';
  }

  /**
   * Morphed body radius at arc length u and signed polar angle theta (0 dorsal, +-PI ventral).
   * theta undefined -> base profile.
   */
  evalRadius(u, theta) {
    const base = this.evalRadiusProfile(u);
    const M = SPEC.morph;
    const B = M && M.body;
    if (!B || !B.enabled || theta === undefined || !(M.chaos > 0) || base <= 0 || typeof morphRng !== 'function') return base;
    const chaos = M.chaos;
    const cu = Math.max(0, Math.min(1, u));
    const prop = this.style.proportion;
    const uNeck = prop.head, uWaist = prop.head + prop.thorax;
    const g = (x) => Math.exp(-x * x);
    // keep neck / waist notches and both caps intact (proportion + waist ratio preserved)
    const keep = (1 - 0.85 * g((cu - uNeck) / 0.035)) * (1 - 0.85 * g((cu - uWaist) / 0.035))
      * this.smoothstep(0, 0.06, cu) * (1 - this.smoothstep(0.94, 1, cu));
    let th = theta % (2 * Math.PI);
    if (th > Math.PI) th -= 2 * Math.PI;
    if (th < -Math.PI) th += 2 * Math.PI;
    const side = th >= 0 ? 1 : -1;
    const L = SPEC.body.length;
    const R0 = SPEC.body.thoraxR;
    const X = cu * L, Y = Math.cos(th) * R0, Z = Math.abs(Math.sin(th)) * R0;
    const seed = (M.seed | 0) * 7919 + 17;
    // 5. mirror break: per-side offset, faded to 0 on both midlines (continuous surface)
    const mb = B.mirrorBreak.on ? B.mirrorBreak.amount * M.asymmetry * Math.abs(Math.sin(th)) : 0;
    const off = side * 41.3;
    const smp = (fn) => {
      const v = fn(X, Y, Z);
      return mb > 0 ? v + mb * (fn(X + off, Y - off * 0.7, Z + off * 1.3) - v) : v;
    };
    let r = base;
    // 1. longitudinal ridges: anisotropic ridged multifractal, theta frequency varies with u
    if (B.ridges.on) {
      const ft = B.ridges.freqTheta * (1 + 0.6 * Math.sin(2 * Math.PI * cu * 1.5 + (M.seed % 7)));
      const rv = smp((x, y, z) => this._mRidged(x * B.ridges.freqU, y * ft, z * ft, seed, 4));
      r *= 1 + B.ridges.amp * chaos * keep * Math.max(-1, Math.min(1, (rv - 0.3) / 0.35));
    }
    // 2. terrace: low-frequency noise quantised into 3..5 steps
    if (B.terrace.on) {
      const steps = 3 + Math.floor(morphRng(M.seed, 'bodyTerrace', 0, 0)() * 3);
      const nv = smp((x, y, z) => this._mNoise3(x * B.terrace.freq, y * B.terrace.freq * 1.6, z * B.terrace.freq * 1.6, seed + 31));
      r *= 1 + B.terrace.amp * chaos * keep * (2 * this._mTerrace(nv, steps, B.terrace.soft) - 1);
    }
    // 3. cracks: voronoi border grooves, kept away from shingle step boundaries
    if (B.cracks.on) {
      const t = this._shingleLocalT(cu);
      const away = t < 0 ? 1 : this.smoothstep(0.1, 0.22, t) * (1 - this.smoothstep(0.78, 0.9, t));
      if (away > 0) {
        const c = B.cracks.cell;
        const e = smp((x, y, z) => this._mVoronoiEdge(x / c, y / c, z / c, seed + 57)) * c;
        r -= B.cracks.depth * base * chaos * keep * away * (1 - this.smoothstep(0, B.cracks.width, e));
      }
    }
    // 4. lumps: gaussian bump surface merged by polynomial smooth-max (k = 0.15 r)
    if (B.lumps.on) {
      let best = 0;
      for (const b of this._morphLumps()) {
        let dt = th - b.th;
        if (dt > Math.PI) dt -= 2 * Math.PI;
        if (dt < -Math.PI) dt += 2 * Math.PI;
        const v = b.h * Math.exp(-((cu - b.u) * (cu - b.u)) / (b.su * b.su) - (dt * dt) / (b.st * b.st));
        if (v > best) best = v;
      }
      const rb = base * (0.75 + best * chaos * keep);
      const k = B.lumps.k * base;
      const hh = Math.max(0, Math.min(1, 0.5 + 0.5 * (rb - r) / k));
      r = r * (1 - hh) + rb * hh + k * hh * (1 - hh);
    }
    return Math.max(r, 0.35 * base);
  }

  /** STAGE X-4a: true when (u, theta) falls inside a structural part footprint (arc-length cm). */
  _partExcluded(u, theta) {
    const totalArc = this.spineArc ? this.spineArc.totalLength : SPEC.body.length;
    for (const e of this.partExclusions) {
      let dt = (theta - e.theta) % (2 * Math.PI);
      if (dt > Math.PI) dt -= 2 * Math.PI;
      if (dt < -Math.PI) dt += 2 * Math.PI;
      const da = (u - e.u) * totalArc;
      const db = dt * this.evalRadiusProfile(u);
      if (da * da + db * db < e.r * e.r) return true;
    }
    return false;
  }

  scuteStepFactor(s, sStart, sEnd, count, shrink, a, p) {
    const span = sEnd - sStart;
    let weightSum = 0;
    for (let i = 0; i < count; i++) weightSum += Math.pow(shrink, i);

    let cursor = sStart;
    for (let i = 0; i < count; i++) {
      const segLen = span * Math.pow(shrink, i) / weightSum;
      if (s < cursor + segLen || i === count - 1) {
        const t = Math.max(0, Math.min(1, (s - cursor) / segLen));
        return 1 + a * Math.pow(t, p);
      }
      cursor += segLen;
    }
    return 1;
  }

  /**
   * Deterministic 0..1 hash for vertex color R channel (per-plate id).
   * @param {number} n
   * @returns {number}
   */
  _hash01(n) {
    const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
    return s - Math.floor(s);
  }

  /**
   * Shingle segment and row indices for a spine arc position.
   * Thorax uses bodyProfile.thoraxSteps; abdomen uses scutes.count.
   * @param {number} u
   * @returns {{segment:number, row:number}}
   */
  _shingleInfo(u) {
    const prop = this.style.proportion;
    const sc = this.style.scutes;
    const bp = this.style.bodyProfile;
    const uNeck = prop.head;
    const uWaist = prop.head + prop.thorax;
    const cu = Math.max(0, Math.min(1, u));
    let start = uNeck;
    let end = uWaist;
    let count = bp.thoraxSteps;
    let base = 0;
    if (cu >= uWaist && cu < 1) {
      start = uWaist;
      end = 1;
      count = sc.count;
      base = bp.thoraxSteps;
    } else if (cu < uNeck || cu >= 1) {
      return { segment: 0, row: 0 };
    }
    let weightSum = 0;
    for (let i = 0; i < count; i++) weightSum += Math.pow(sc.shrink, i);
    let cursor = start;
    for (let i = 0; i < count; i++) {
      const segLen = (end - start) * Math.pow(sc.shrink, i) / weightSum;
      if (cu < cursor + segLen || i === count - 1) {
        const t = Math.max(0, Math.min(1, (cu - cursor) / segLen));
        return { segment: base + i, row: Math.min(7, Math.floor(t * 8)) };
      }
      cursor += segLen;
    }
    return { segment: 0, row: 0 };
  }

  /**
   * 取得弧長 u、極角 θ 處的身體表面點（沿用超橢圓斷面公式）。
   * θ=0 為正背、θ=π 為正腹、θ=2π 回到正背。
   * @param {number} u - 脊線正規化弧長 (0~1)
   * @param {number} theta - 斷面極角 (rad)
   * @returns {p5.Vector} 世界座標表面點
   */
  surfaceFrame(u, theta) {
    const spine = this.getSpinePoint(u, this.spineControlPoints);
    const r = this.evalRadius(u, theta);
    const nDorsal = this.style.loft.superN.dorsal;
    const nVentral = this.style.loft.superN.ventral;
    const a = r * 0.95;
    const bDorsal = r * 1.05;
    const bVentral = r * 0.85;

    const cosVal = Math.cos(theta);
    const sinVal = Math.sin(theta);
    const absSin = Math.abs(sinVal);
    const signSin = sinVal < 0 ? -1 : 1;

    let yLocal;
    let zLocal;
    if (cosVal >= 0) {
      yLocal = bDorsal * Math.pow(Math.abs(cosVal), 2.0 / nDorsal);
      zLocal = a * Math.pow(absSin, 2.0 / nDorsal) * signSin;
    } else {
      yLocal = -bVentral * Math.pow(Math.abs(cosVal), 2.0 / nVentral);
      zLocal = a * Math.pow(absSin, 2.0 / nVentral) * signSin;
    }

    const worldUp = createVector(0, 1, 0);
    let localRight = p5.Vector.cross(spine.tangent, worldUp);
    if (localRight.mag() < 1e-6) localRight = createVector(0, 0, 1);
    localRight.normalize();
    const localUp = p5.Vector.cross(localRight, spine.tangent).normalize();

    return p5.Vector.add(
      spine.pos,
      p5.Vector.add(
        p5.Vector.mult(localUp, yLocal),
        p5.Vector.mult(localRight, zLocal)
      )
    );
  }

  /**
   * 取得弧長 u、極角 θ 處的完整表面基底（位置、u/θ 切線、外法線、半徑）。
   * @param {number} u
   * @param {number} theta
   * @returns {{ pos: p5.Vector, tangentU: p5.Vector, tangentTheta: p5.Vector, normal: p5.Vector, radius: number }}
   */
  surfaceBasis(u, theta) {
    const cp = this.spineControlPoints;
    const du = 1e-3;
    const dth = 1e-2;
    const u0 = Math.max(0, u - du);
    const u1 = Math.min(1, u + du);
    let tangentU = p5.Vector.sub(this.surfaceFrame(u1, theta), this.surfaceFrame(u0, theta));
    if (tangentU.mag() < 1e-6) {
      tangentU = this.getSpinePoint(u, cp).tangent.copy();
    }
    tangentU.normalize();

    let tangentTheta = p5.Vector.sub(
      this.surfaceFrame(u, theta + dth),
      this.surfaceFrame(u, theta - dth)
    );
    if (tangentTheta.mag() < 1e-6) {
      tangentTheta = p5.Vector.cross(tangentU, createVector(0, 1, 0));
    }
    tangentTheta.normalize();

    const pos = this.surfaceFrame(u, theta);
    let normal = p5.Vector.cross(tangentU, tangentTheta);
    if (normal.mag() < 1e-6) normal = createVector(0, 1, 0);
    normal.normalize();

    const spine = this.getSpinePoint(u, cp).pos;
    const outward = p5.Vector.sub(pos, spine);
    const dot = outward.x * normal.x + outward.y * normal.y + outward.z * normal.z;
    if (dot < 0) {
      tangentTheta.mult(-1);
      normal.mult(-1);
    }

    return { pos, tangentU, tangentTheta, normal, radius: this.evalRadius(u, theta) };
  }

  /**
   * 依 scuteStepFactor 相同規則切出胸 2 段、腹 9 段覆瓦段。
   * @returns {Array<{u0:number,u1:number,kind:string}>}
   */
  _scuteSegmentsV2() {
    const prop = this.style.proportion;
    const sc = this.style.scutes;
    const uNeck = prop.head;
    const uWaist = prop.head + prop.thorax;
    const segments = [];

    const thoraxSpan = uWaist - uNeck;
    const thoraxSteps = this.style.bodyProfile.thoraxSteps;
    for (let i = 0; i < thoraxSteps; i++) {
      segments.push({
        u0: uNeck + thoraxSpan * i / thoraxSteps,
        u1: uNeck + thoraxSpan * (i + 1) / thoraxSteps,
        kind: 'thorax'
      });
    }

    const abdomenSpan = 1 - uWaist;
    let weightSum = 0;
    for (let i = 0; i < sc.count; i++) weightSum += Math.pow(sc.shrink, i);
    let cursor = uWaist;
    for (let i = 0; i < sc.count; i++) {
      const len = abdomenSpan * Math.pow(sc.shrink, i) / weightSum;
      segments.push({ u0: cursor, u1: cursor + len, kind: 'abdomen' });
      cursor += len;
    }
    return segments;
  }

  /**
   * 估算固定 u 下、θ 區間的表面弧長。
   * @param {number} u
   * @param {number} thetaMin
   * @param {number} thetaMax
   * @param {number} samples
   * @returns {number}
   */
  _surfaceArcAcross(u, thetaMin, thetaMax, samples) {
    let prev = this.surfaceFrame(u, thetaMin);
    let arc = 0;
    for (let i = 1; i <= samples; i++) {
      const theta = thetaMin + (thetaMax - thetaMin) * i / samples;
      const p = this.surfaceFrame(u, theta);
      arc += p5.Vector.dist(prev, p);
      prev = p;
    }
    return arc;
  }

  /**
   * 將單片盾形鱗片加入 MeshBuilder。
   * @param {MeshBuilder} mesh
   * @param {{u:number,theta:number,length:number,width:number,keel:boolean}} d
   * @param {function():number} rand
   * @param {object} cfg
   */
  _addScuteV2(mesh, d, rand, cfg) {
    const basis = this.surfaceBasis(d.u, d.theta);
    const sc = this.style.scutes;
    const keel = !!d.keel;
    const sizeJitter = keel ? 1 : 1 + (rand() * 2 - 1) * cfg.jitterSize;
    const L = d.length * sizeJitter;
    const W = d.width * sizeJitter;
    const yaw = keel ? 0 : (rand() * 2 - 1) * (cfg.jitterRotDeg * Math.PI / 180);
    const jitterU = keel ? 0 : (rand() * 2 - 1) * cfg.jitterPos * L;
    const jitterTheta = keel ? 0 : (rand() * 2 - 1) * cfg.jitterPos * W;

    const offset = p5.Vector.add(
      p5.Vector.mult(basis.normal, cfg.thickness),
      p5.Vector.add(
        p5.Vector.mult(basis.tangentU, jitterU),
        p5.Vector.mult(basis.tangentTheta, jitterTheta)
      )
    );
    const base = p5.Vector.add(basis.pos, offset);

    const cosR = Math.cos(yaw);
    const sinR = Math.sin(yaw);
    const tiltCapDeg = Math.atan(cfg.tipHeightFactor) * 180 / Math.PI;
    const tiltDeg = Math.min(d.tiltDeg, tiltCapDeg);
    const tiltRad = tiltDeg * Math.PI / 180;
    const cosTilt = Math.cos(tiltRad);
    const sinTilt = Math.sin(tiltRad);
    const ridgeH = cfg.ridgeHeightFactor * L *
      (keel ? sc.keelHeight / cfg.keelScale : 1);
    const shape = cfg.shape;
    const widthAt = (t) => Math.pow(
      Math.sin(Math.PI * Math.pow(t, sc.bluntness)),
      shape.widthExponent
    );

    const local = [];
    for (let i = 0; i < shape.t.length; i++) {
      const t = shape.t[i];
      const side = shape.side[i];
      const x = t * L;
      const y = side * 0.5 * W * widthAt(t);
      local.push({ x: x * cosTilt, y, z: x * sinTilt });
    }
    for (const t of shape.ridgeT) {
      local.push({
        x: t * L * cosTilt,
        y: 0,
        z: t * L * sinTilt + ridgeH * Math.sin(Math.PI * t)
      });
    }

    const world = local.map((p) => {
      const rx = p.x * cosR - p.y * sinR;
      const ry = p.x * sinR + p.y * cosR;
      return p5.Vector.add(
        base,
        p5.Vector.add(
          p5.Vector.mult(basis.tangentU, rx),
          p5.Vector.add(
            p5.Vector.mult(basis.tangentTheta, ry),
            p5.Vector.mult(basis.normal, p.z)
          )
        )
      );
    });

    const idx = [];
    const vertexColor = d.color || [1, 1, 1, 1];
    for (let i = 0; i < shape.t.length; i++) {
      idx.push(mesh.addVertex(
        world[i],
        basis.normal,
        [shape.t[i], 0.5 + 0.5 * shape.side[i]],
        vertexColor
      ));
    }
    for (let i = 0; i < shape.ridgeT.length; i++) {
      idx.push(mesh.addVertex(
        world[shape.t.length + i],
        basis.normal,
        [shape.ridgeT[i], 0.5],
        vertexColor
      ));
    }

    const triangles = [
      [0, 1, 8], [0, 8, 7],
      [1, 2, 8], [2, 9, 8], [2, 3, 9],
      [3, 4, 9], [4, 5, 9],
      [5, 6, 9], [6, 8, 9], [6, 7, 8]
    ];
    const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
    for (const [a, b, c] of triangles) {
      const n = p5.Vector.cross(
        p5.Vector.sub(world[b], world[a]),
        p5.Vector.sub(world[c], world[a])
      );
      if (dot(n, basis.normal) < 0) mesh.addTri(idx[a], idx[c], idx[b]);
      else mesh.addTri(idx[a], idx[b], idx[c]);
    }
  }

  /**
   * 除錯單元測試：隨機 200 個 (u, θ) 的 surfaceFrame 與最近殼體網格頂點距離。
   * 只在 SPEC.debug.scutesV2Test 開啟時執行，成功/失敗各印一行。
   * @param {p5.Geometry} bodyGeometry
   * @param {number} seed
   * @param {number} uMin
   * @param {number} uMax
   * @param {number} thetaMax
   */
  _runScutesV2SurfaceTest(bodyGeometry, seed, uMin, uMax, thetaMax) {
    if (!bodyGeometry || !bodyGeometry.vertices || bodyGeometry.vertices.length === 0) return;
    const cfg = this.style.scutesV2;

    const edgeLengths = [];
    for (const f of bodyGeometry.faces) {
      for (let k = 0; k < 3; k++) {
        const a = bodyGeometry.vertices[f[k]];
        const b = bodyGeometry.vertices[f[(k + 1) % 3]];
        edgeLengths.push(p5.Vector.dist(a, b));
      }
    }
    edgeLengths.sort((a, b) => a - b);
    const pct = Math.max(0, Math.min(1, cfg.testThresholdPercentile));
    const refIndex = edgeLengths.length > 0
      ? Math.min(edgeLengths.length - 1, Math.floor(edgeLengths.length * pct))
      : 0;
    const edgeRef = edgeLengths.length > 0 ? edgeLengths[refIndex] : 1;

    let state = (Math.floor(seed) * 1664525 + 1013904223) & 0xffffffff;
    const rand = () => {
      const r = this._lcg(state);
      state = r.next;
      return r.val;
    };

    let maxDist = 0;
    for (let i = 0; i < cfg.testSamples; i++) {
      const u = uMin + rand() * (uMax - uMin);
      const theta = -thetaMax + rand() * (2 * thetaMax);
      const p = this.surfaceFrame(u, theta);
      let best = Infinity;
      for (const v of bodyGeometry.vertices) {
        const d = p5.Vector.dist(p, v);
        if (d < best) best = d;
      }
      if (best > maxDist) maxDist = best;
    }

    const threshold = edgeRef * cfg.testThresholdFactor;
    const pass = maxDist < threshold;
    const pctLabel = Math.round(pct * 100);
    const line = `[scutesV2] surfaceFrame test ${pass ? 'PASS' : 'FAIL'}: ` +
      `${cfg.testSamples} samples, maxDist=${maxDist.toFixed(3)}cm, ` +
      `edgeP${pctLabel}=${edgeRef.toFixed(3)}cm`;
    console.log(line);
    if (!pass) console.error(line);
  }

  /**
   * 建立新版盾形覆瓦鱗片（單一 p5.Geometry）。
   * 覆蓋 u∈[0.19,1.0]、θ∈[-0.7π,0.7π]；腹面留柔軟組織。
   * @param {p5.Geometry} bodyGeometry - 供除錯單元測試比對
   * @param {number} [seed=0]
   * @returns {p5.Geometry}
   */
  buildScutesV2(bodyGeometry, seed = 0) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cfg = this.style.scutesV2;
    const sc = this.style.scutes;
    const prop = this.style.proportion;
    const uMin = prop.head;
    const uMax = 1.0;
    const thetaMax = Math.PI * cfg.thetaHalfSpan;
    const edgeTaperStart = Math.PI * cfg.edgeTaperStart;
    const totalArc = this.spineArc ? this.spineArc.totalLength : SPEC.body.length;
    const thoraxEnd = sc.thoraxEnd;
    const slopeDu = cfg.slopeSampleDu;

    const descriptors = [];
    const uWaist = prop.head + prop.thorax;
    const generalL = ((1 - uWaist) * totalArc) /
      (sc.count * ((cfg.rowsPerSegment - 1) * sc.overlapRow + 1));
    const minL = generalL * sc.minLengthFactor;
    const gapU = sc.segmentGapCm / totalArc;
    let rowIndex = 0;

    const segmentsV2 = this._scuteSegmentsV2();
    let plateId = 0;
    for (let segIndex = 0; segIndex < segmentsV2.length; segIndex++) {
      const seg = segmentsV2[segIndex];
      const segStart = Math.max(seg.u0, uMin) + gapU * 0.5;
      const segEnd = Math.min(seg.u1, sc.tailCutoff) - gapU * 0.5;
      if (segEnd <= segStart) continue;

      const isChestSeg = (seg.u0 + seg.u1) * 0.5 <= thoraxEnd;
      let slope = 0;
      for (let k = 0; k <= 2; k++) {
        const u = segStart + (segEnd - segStart) * k / 2;
        const u0 = Math.max(0, u - slopeDu);
        const u1 = Math.min(1, u + slopeDu);
        const dR = this.evalRadiusProfile(u1) - this.evalRadiusProfile(u0);
        slope = Math.max(slope, Math.abs(dR) / Math.max(1e-6, u1 - u0) / totalArc);
      }
      const slopeScale = slope > sc.slopeMax
        ? Math.max(sc.slopeScaleFloor, sc.slopeMax / slope)
        : 1;
      const usableArc = (segEnd - segStart) * totalArc;
      const baseL = usableArc / ((cfg.rowsPerSegment - 1) * sc.overlapRow + 1);
      const targetL = Math.max(minL, baseL * (isChestSeg ? sc.thoraxScale : 1) * slopeScale);

      let rows = Math.max(1, Math.ceil((usableArc / targetL - 1) / sc.overlapRow + 1));
      let L = usableArc / ((rows - 1) * sc.overlapRow + 1);
      if (L < minL && rows > 1) {
        rows = Math.max(1, Math.floor((usableArc / minL - 1) / sc.overlapRow + 1));
        L = usableArc / ((rows - 1) * sc.overlapRow + 1);
      }
      const rowStepU = (sc.overlapRow * L) / totalArc;
      const W = Math.max(1e-3, L / sc.aspect);

      for (let row = 0; row < rows; row++) {
        const u = Math.max(0, Math.min(1, segStart + row * rowStepU));
        const isThorax = u <= thoraxEnd;
        let tiltDeg = isThorax
          ? Math.min(sc.tiltThorax, sc.thoraxTiltMax)
          : sc.tiltAbdomen;
        if (u > sc.tailTiltStart) {
          const tailT = Math.max(0, Math.min(1,
            (sc.tailCutoff - u) / (sc.tailCutoff - sc.tailTiltStart)));
          tiltDeg *= tailT;
        }

        const coverageArc = this._surfaceArcAcross(u, -thetaMax, thetaMax, cfg.arcSamples);
        const n = Math.max(3, Math.ceil(coverageArc * sc.overlapSide / W));
        const odd = (rowIndex % 2) === 1;
        const thetaSpan = 2 * thetaMax;
        const denom = n + (odd ? 1 : 0);

        for (let i = 0; i < n; i++) {
          const frac = (i + 0.5 + (odd ? 0.5 : 0)) / denom;
          const theta = -thetaMax + frac * thetaSpan;
          const edgeT = Math.max(0, Math.min(1,
            (Math.abs(theta) - edgeTaperStart) / Math.max(1e-6, thetaMax - edgeTaperStart)));
          const edgeScale = 1 - (1 - sc.edgeTaper) * edgeT;
          const normalPid = plateId++;
          descriptors.push({
            u,
            theta,
            length: L * edgeScale,
            width: W * edgeScale,
            tiltDeg: tiltDeg * (1 - edgeT),
            keel: false,
            color: [this._hash01(seed * 131 + normalPid), segIndex / 16, row / 8, 1]
          });
        }
        const keelPid = plateId++;
        descriptors.push({
          u,
          theta: 0,
          length: L * cfg.keelScale,
          width: W * cfg.keelScale,
          tiltDeg,
          keel: true,
          color: [this._hash01(seed * 131 + keelPid), segIndex / 16, row / 8, 1]
        });
        rowIndex++;
      }
    }

    let selected = descriptors;
    if (descriptors.length > cfg.maxScutes) {
      const keels = descriptors.filter((d) => d.keel);
      const normal = descriptors.filter((d) => !d.keel)
        .sort((a, b) => Math.abs(a.theta) - Math.abs(b.theta));
      const keepNormal = new Set(normal.slice(0, Math.max(0, cfg.maxScutes - keels.length)));
      selected = descriptors.filter((d) => d.keel || keepNormal.has(d));
    }

    if (this.partExclusions && this.partExclusions.length) selected = selected.filter((d) => !this._partExcluded(d.u, d.theta));   // STAGE X-4a
    const mesh = new MeshBuilder();
    let rngState = (Math.floor(seed) * 1664525 + 1013904223) & 0xffffffff;
    const rand = () => {
      const r = this._lcg(rngState);
      rngState = r.next;
      return r.val;
    };
    for (const d of selected) {
      this._addScuteV2(mesh, d, rand, cfg);
    }

    const geom = mesh.build();
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.scutesV2Stats = {
      count: selected.length,
      vertices: geom.vertices.length,
      faces: geom.faces.length,
      buildMs: t1 - t0
    };

    if (SPEC.debug.scutesV2Test) {
      this._runScutesV2SurfaceTest(bodyGeometry, seed, uMin, uMax, thetaMax);
    }
    return geom;
  }

  /**
   * 新版鱗片快取存取（key = seed | LOD）。
   * @param {p5.Geometry} bodyGeometry
   * @param {number} [seed=0]
   * @param {string} [lodLevel='high']
   * @returns {p5.Geometry}
   */
  getScutesV2(bodyGeometry, seed = 0, lodLevel = 'high') {
    const key = `${seed}|${lodLevel}|${this.partExclusionKey || ''}`;   // STAGE X-4a part exclusions
    if (this.cachedScutesV2 && this.cachedScutesV2Key === key) {
      return this.cachedScutesV2;
    }
    const geom = this.buildScutesV2(bodyGeometry, seed);
    this._applyVertexColorChannel(geom);
    this.cachedScutesV2 = geom;
    this.cachedScutesV2Seed = seed;
    this.cachedScutesV2Key = key;
    return geom;
  }

  /**
   * 僅使新版鱗片快取失效；不動本體與其他甲胄圖層。
   */
  invalidateScutesV2Cache() {
    this.cachedScutesV2 = null;
    this.cachedScutesV2Seed = null;
    this.cachedScutesV2Key = null;
    this.scutesV2Stats = null;
  }

  /**
   * Bridson Poisson-disk 取樣（arc, v 矩形域）。
   * @returns {Array<{arc:number,v:number}>}
   */
  _poissonDiskRect(arc0, arc1, v0, v1, minDist, rand, maxPoints) {
    const width = arc1 - arc0;
    const height = v1 - v0;
    if (!(width > 0 && height > 0) || maxPoints <= 0) return [];

    const cell = minDist / Math.SQRT2;
    const gw = Math.max(1, Math.ceil(width / cell) + 1);
    const gh = Math.max(1, Math.ceil(height / cell) + 1);
    const grid = new Int32Array(gw * gh).fill(-1);
    const points = [];
    const active = [];
    const minDist2 = minDist * minDist;

    const addPoint = (arc, v) => {
      const ix = Math.floor((arc - arc0) / cell);
      const iy = Math.floor((v - v0) / cell);
      const id = points.length;
      points.push({ arc, v, ix, iy });
      grid[iy * gw + ix] = id;
      active.push(id);
    };

    const fits = (arc, v) => {
      const ix = Math.floor((arc - arc0) / cell);
      const iy = Math.floor((v - v0) / cell);
      for (let y = Math.max(0, iy - 2); y <= Math.min(gh - 1, iy + 2); y++) {
        for (let x = Math.max(0, ix - 2); x <= Math.min(gw - 1, ix + 2); x++) {
          const id = grid[y * gw + x];
          if (id < 0) continue;
          const p = points[id];
          const da = arc - p.arc;
          const dv = v - p.v;
          if (da * da + dv * dv < minDist2) return false;
        }
      }
      return true;
    };

    addPoint(arc0 + rand() * width, v0 + rand() * height);

    while (active.length > 0 && points.length < maxPoints) {
      const ai = Math.floor(rand() * active.length);
      const p = points[active[ai]];
      let accepted = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        const angle = rand() * Math.PI * 2;
        const radius = minDist * (1 + rand());
        const arc = p.arc + Math.cos(angle) * radius;
        const v = p.v + Math.sin(angle) * radius;
        if (arc < arc0 || arc > arc1 || v < v0 || v > v1) continue;
        if (!fits(arc, v)) continue;
        addPoint(arc, v);
        accepted = true;
        break;
      }
      if (!accepted) {
        active[ai] = active[active.length - 1];
        active.pop();
      }
    }
    return points;
  }

  /**
   * 單顆圓潤橢球疣粒（含上下極點；MeshBuilder.build 會重算法線以取得平滑著色）。
   * @param {MeshBuilder} mesh
   * @param {object} basis - surfaceBasis 結果
   * @param {number} diameter - 名義直徑 (cm)
   * @param {object} cfg - SPEC.style.warts
   * @param {object} [opts] - sides/rings/longAxis/lateral/heightFactor/heightScale/centerOffsetFactor
   */
  _addWartDome(mesh, basis, diameter, cfg, opts = {}) {
    const sides = Math.max(3, Math.floor(opts.sides || cfg.domeSides));
    const rings = Math.max(1, Math.floor(opts.rings || cfg.domeRings));
    const sx = opts.longAxis || 1;
    const sy = opts.lateral || 1;
    const heightScale = opts.heightScale || 1;
    const rx = diameter * 0.5 * sx;
    const ry = diameter * 0.5 * sy;
    const fullHeight = diameter * (opts.heightFactor || cfg.heightFactor) * heightScale;
    const rz = fullHeight * 0.5;
    const centerOffset = fullHeight *
      (opts.centerOffsetFactor !== undefined ? opts.centerOffsetFactor : cfg.embedCenterFactor);
    const center = p5.Vector.add(basis.pos, p5.Vector.mult(basis.normal, centerOffset));
    const ringStarts = [];
    const lat0 = -Math.PI * 0.5;
    const latStep = Math.PI / (rings + 1);
    const wartColor = opts.color || [1, 1, 1, 1];
    const radialAt = (lat) => (Math.PI * 0.5 - lat) / Math.PI;

    const pointAt = (lat, lon) => {
      const cosLat = Math.cos(lat);
      return p5.Vector.add(
        center,
        p5.Vector.add(
          p5.Vector.mult(basis.tangentU, Math.cos(lon) * cosLat * rx),
          p5.Vector.add(
            p5.Vector.mult(basis.tangentTheta, Math.sin(lon) * cosLat * ry),
            p5.Vector.mult(basis.normal, Math.sin(lat) * rz)
          )
        )
      );
    };

    for (let ring = 1; ring <= rings; ring++) {
      const lat = lat0 + ring * latStep;
      ringStarts.push(mesh.vertices.length);
      for (let i = 0; i < sides; i++) {
        const lon = (i / sides) * Math.PI * 2;
        mesh.addVertex(pointAt(lat, lon), basis.normal, [radialAt(lat), 0.5], wartColor);
      }
    }

    const bottomIndex = mesh.vertices.length;
    mesh.addVertex(pointAt(lat0, 0), basis.normal, [1, 0.5], wartColor);
    const topIndex = mesh.vertices.length;
    mesh.addVertex(pointAt(lat0 + Math.PI, 0), basis.normal, [0, 0.5], wartColor);

    const tri = (a, b, c) => {
      const va = mesh.vertices[a];
      const vb = mesh.vertices[b];
      const vc = mesh.vertices[c];
      const n = p5.Vector.cross(p5.Vector.sub(vb, va), p5.Vector.sub(vc, va));
      const centroid = p5.Vector.mult(p5.Vector.add(va, p5.Vector.add(vb, vc)), 1 / 3);
      const outward = p5.Vector.sub(centroid, center);
      const dot = n.x * outward.x + n.y * outward.y + n.z * outward.z;
      if (dot < 0) mesh.addTri(a, c, b);
      else mesh.addTri(a, b, c);
    };

    const first = ringStarts[0];
    for (let i = 0; i < sides; i++) {
      tri(bottomIndex, first + i, first + (i + 1) % sides);
    }
    for (let ring = 0; ring < rings - 1; ring++) {
      const a0 = ringStarts[ring];
      const a1 = ringStarts[ring + 1];
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        tri(a0 + i, a0 + j, a1 + j);
        tri(a0 + i, a1 + j, a1 + i);
      }
    }
    const last = ringStarts[rings - 1];
    for (let i = 0; i < sides; i++) {
      tri(last + i, last + (i + 1) % sides, topIndex);
    }
  }

  /**
   * 檢查 (u, θ) 是否與 scutesV2 外緣保持指定緩衝距離。
   * 只處理鱗片外框；內部列/段邊界由隨機取樣自然避開。
   * @param {number} u
   * @param {number} theta
   * @param {number} bufferCm
   * @returns {boolean}
   */
  _wartClearsScutes(u, theta, bufferCm) {
    const sc = this.style.scutes;
    const cfg = this.style.scutesV2;
    const totalArc = this.spineArc ? this.spineArc.totalLength : SPEC.body.length;
    const thetaMax = Math.PI * cfg.thetaHalfSpan;
    const arc = u * totalArc;
    const arcStart = this.style.proportion.head * totalArc + sc.segmentGapCm * 0.5;
    const arcEnd = sc.tailCutoff * totalArc;
    const r = Math.max(1e-6, this.evalRadiusProfile(u));
    const s = theta * r;
    const sMax = thetaMax * r;
    const du = Math.max(arcStart - arc, 0, arc - arcEnd);
    const ds = Math.max(-sMax - s, 0, s - sMax);

    if (du > 0 || ds > 0) return Math.hypot(du, ds) >= bufferCm;
    return Math.min(arc - arcStart, arcEnd - arc, sMax - Math.abs(s)) >= bufferCm;
  }

  /**
   * 建立新版疣粒層（頭部高密度、腹面軟組織、頸部過渡 + 一對毒腺丘）。
   */
  buildWartsV2(bodyGeometry, seed = 0, lodLevel = 'high') {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cfg = this.style.warts;
    const prop = this.style.proportion;
    const sc = this.style.scutes;
    const totalArc = this.spineArc ? this.spineArc.totalLength : SPEC.body.length;
    const budget = lodLevel === 'medium' ? cfg.mediumBudget : cfg.nearBudget;
    const thetaScute = Math.PI * this.style.scutesV2.thetaHalfSpan;
    const uHead = prop.head;
    const uNeckEnd = Math.min(cfg.neckEnd, 1);

    let rngState = (Math.floor(seed) * 1103515245 + 12345) & 0x7fffffff;
    const rand = () => {
      rngState = (Math.imul(rngState, 1664525) + 1013904223) & 0x7fffffff;
      return rngState / 0x7fffffff;
    };
    const meanR = (a, b) => {
      let sum = 0;
      const n = 6;
      for (let i = 0; i <= n; i++) sum += this.evalRadiusProfile(a + (b - a) * i / n);
      return sum / (n + 1);
    };

    const headR = meanR(0, uHead);
    const neckR = meanR(uHead, uNeckEnd);
    const ventralR = meanR(uNeckEnd, 1);
    const headMinDist = cfg.headMinDist;
    const neckMinDist = headMinDist / Math.sqrt(Math.max(1e-3, cfg.neckDensityFactor));
    const ventralMinDist = cfg.ventralMinDist;
    const buffer = cfg.scuteBufferCm;
    const scuteStartArc = uHead * totalArc + sc.segmentGapCm * 0.5;
    const headArc1 = Math.max(0, Math.min(uHead * totalArc, scuteStartArc - buffer));
    const neckArc0 = Math.min(totalArc, Math.max(headArc1, scuteStartArc + buffer));
    const neckArc1 = Math.min(totalArc, Math.max(neckArc0, uNeckEnd * totalArc));

    const glandTheta = Math.PI * cfg.glandThetaRatio;
    const baseSize = (cfg.headSize[0] + cfg.headSize[1]) * 0.5;
    const glands = [-1, 1].map((side) => ({
      u: cfg.glandUCenter + (rand() * 2 - 1) * 0.003,
      theta: side * glandTheta + (rand() * 2 - 1) * 0.012,
      size: baseSize * cfg.glandSizeFactor * (0.95 + rand() * 0.10),
      gland: true,
      region: 'gland'
    }));

    const targetTotal = cfg.headTarget + cfg.ventralTarget + cfg.neckTarget + glands.length;
    const regionScale = Math.min(1, budget / Math.max(1, targetTotal));
    const regions = [
      {
        kind: 'head', arc0: 0, arc1: headArc1,
        v0: -Math.PI * headR, v1: Math.PI * headR,
        r: headR, minDist: headMinDist, size: cfg.headSize,
        maxPoints: Math.max(1, Math.round(cfg.headTarget * regionScale))
      },
      {
        kind: 'neck', arc0: neckArc0, arc1: neckArc1,
        v0: -Math.PI * neckR, v1: Math.PI * neckR,
        r: neckR, minDist: neckMinDist, size: cfg.neckSize,
        maxPoints: Math.max(1, Math.round(cfg.neckTarget * regionScale))
      },
      {
        kind: 'ventral', arc0: neckArc1, arc1: totalArc,
        v0: thetaScute * ventralR + buffer, v1: Math.PI * ventralR,
        r: ventralR, minDist: ventralMinDist, size: cfg.ventralSize,
        maxPoints: Math.max(1, Math.round(cfg.ventralTarget * 0.5 * regionScale))
      },
      {
        kind: 'ventral', arc0: neckArc1, arc1: totalArc,
        v0: -Math.PI * ventralR, v1: -thetaScute * ventralR - buffer,
        r: ventralR, minDist: ventralMinDist, size: cfg.ventralSize,
        maxPoints: Math.max(1, Math.round(cfg.ventralTarget * 0.5 * regionScale))
      }
    ];

    const warts = [];
    for (const region of regions) {
      const target = region.maxPoints;
      const rawTarget = Math.max(target, Math.ceil(target * cfg.sampleOverscan));
      let minDist = region.minDist;
      let accepted = [];
      for (let attempt = 0; attempt < cfg.densityRelaxSteps; attempt++) {
        const pts = this._poissonDiskRect(
          region.arc0, region.arc1, region.v0, region.v1,
          minDist, rand, rawTarget
        );
        accepted = [];
        for (const p of pts) {
          const u = Math.max(0, Math.min(1, p.arc / totalArc));
          const theta = p.v / region.r;
          if (!this._wartClearsScutes(u, theta, buffer)) continue;
          let tooClose = false;
          for (const g of glands) {
            const du = (u - g.u) * totalArc;
            const dv = (theta - g.theta) * this.evalRadiusProfile(u);
            if (du * du + dv * dv < (g.size * 0.45) * (g.size * 0.45)) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;
          const size = region.size[0] + rand() * (region.size[1] - region.size[0]);
          accepted.push({ u, theta, size, gland: false, region: region.kind });
        }
        if (accepted.length >= target) {
          accepted = accepted.slice(0, target);
          break;
        }
        minDist *= cfg.densityRelaxFactor;
      }
      warts.push(...accepted);
    }

    warts.push(...glands);
    let selected = warts;
    if (warts.length > budget) {
      const normal = warts.filter((w) => !w.gland);
      for (let i = normal.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [normal[i], normal[j]] = [normal[j], normal[i]];
      }
      const keep = new Set(normal.slice(0, Math.max(0, budget - glands.length)));
      selected = warts.filter((w) => w.gland || keep.has(w));
    }

    if (this.partExclusions && this.partExclusions.length) selected = selected.filter((w) => !this._partExcluded(w.u, w.theta));   // STAGE X-4a
    const mesh = new MeshBuilder();
    let wartId = 0;
    for (const w of selected) {
      const basis = this.surfaceBasis(w.u, w.theta);
      const wartColor = [this._hash01(seed * 131 + 7919 + wartId), 0, 0, 1];
      wartId++;
      if (w.gland) {
        this._addWartDome(mesh, basis, w.size, cfg, {
          sides: cfg.glandSides,
          rings: cfg.glandRings,
          longAxis: cfg.glandLongAxis,
          lateral: cfg.glandLateral,
          heightFactor: cfg.glandHeightFactor,
          color: wartColor
        });
      } else {
        const heightScale = 1 + (rand() * 2 - 1) * cfg.flattenJitter;
        this._addWartDome(mesh, basis, w.size, cfg, { heightScale, color: wartColor });
      }
    }

    const geom = mesh.build();
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const counts = { head: 0, ventral: 0, neck: 0 };
    for (const w of selected) {
      if (!w.gland && counts[w.region] !== undefined) counts[w.region]++;
    }
    this.wartsV2Stats = {
      count: selected.length,
      glands: glands.length,
      counts,
      vertices: geom.vertices.length,
      faces: geom.faces.length,
      buildMs: t1 - t0
    };
    return geom;
  }

  getWartsV2(bodyGeometry, seed = 0, lodLevel = 'high') {
    const key = `${seed}|${lodLevel}|${this.partExclusionKey || ''}`;   // STAGE X-4a part exclusions
    if (this.cachedWartsV2 && this.cachedWartsV2Key === key) {
      return this.cachedWartsV2;
    }
    const geom = this.buildWartsV2(bodyGeometry, seed, lodLevel);
    this._applyVertexColorChannel(geom);
    this.cachedWartsV2 = geom;
    this.cachedWartsV2Seed = seed;
    this.cachedWartsV2Key = key;
    return geom;
  }

  invalidateWartsV2Cache() {
    this.cachedWartsV2 = null;
    this.cachedWartsV2Seed = null;
    this.cachedWartsV2Key = null;
    this.wartsV2Stats = null;
  }

  /**
   * 使本體與甲胄幾何快取失效；下次 buildBody/buildArmor 會各重建一次。
   */
  invalidateBodyCache() {
    this.cachedBodyGeometry = null;
    this.cachedBodyKey = null;
    this.cachedArmor = null;
    this.cachedArmorSeed = null;
    this.cachedArmorKey = null;
    this.invalidateScutesV2Cache();
    this.invalidateWartsV2Cache();
  }

  /**
   * 在畫布之外的 HTML 2D canvas 繪製 r(u) 弧長剖面曲線
   * @param {HTMLCanvasElement} canvas
   */
  drawRadiusProfile2D(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const padL = 34, padR = 10, padT = 18, padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const prop = this.style.proportion;
    const uNeck = prop.head;
    const uWaist = prop.head + prop.thorax;

    const samples = 512;
    const rs = new Array(samples + 1);
    let rMax = 0;
    for (let i = 0; i <= samples; i++) {
      const r = this.evalRadiusProfile(i / samples);
      rs[i] = r;
      if (r > rMax) rMax = r;
    }
    rMax = Math.max(1, rMax * 1.12);

    const xOf = (u) => padL + u * plotW;
    const yOf = (r) => padT + (1 - r / rMax) * plotH;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(15,15,15,0.9)';
    ctx.fillRect(0, 0, W, H);

    // 水平網格
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
    }

    // 頭/胸/腹邊界線
    const bounds = [
      { u: uNeck, color: SPEC.debug.axesColorX, label: '頭|胸' },
      { u: uWaist, color: SPEC.debug.axesColorY, label: '胸|腹' }
    ];
    ctx.font = '10px Consolas, monospace';
    ctx.textAlign = 'center';
    for (const b of bounds) {
      const x = xOf(b.u);
      ctx.strokeStyle = b.color;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = b.color;
      ctx.fillText(b.label, x, padT - 5);
    }

    // r(u) 曲線
    ctx.strokeStyle = SPEC.ui.accentColor;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const x = xOf(i / samples);
      const y = yOf(rs[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // 軸標
    ctx.fillStyle = '#bbbbbb';
    ctx.textAlign = 'right';
    ctx.fillText(rMax.toFixed(0), padL - 4, padT + 4);
    ctx.fillText('0', padL - 4, padT + plotH + 3);
    ctx.textAlign = 'center';
    ctx.fillText('u=0 頭', padL + 14, H - 6);
    ctx.fillText('u=1 尾', W - padR - 14, H - 6);
    ctx.fillText('r (cm)', padL + 22, padT - 5);
  }

  /**
   * 建立（或更新）畫布之外的 r(u) HTML 弧長剖面面板
   * @param {HTMLElement} [container=document.body]
   * @param {string} [positionCss=''] - 例如 'left:12px; bottom:12px;'
   * @returns {HTMLElement|null}
   */
  appendRadiusProfilePanel(container, positionCss = '') {
    if (typeof document === 'undefined') return null;
    const host = container || document.body;
    if (!host) return null;

    let panel = document.getElementById('radius-profile-panel');
    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'radius-profile-panel';
      panel.style.cssText = [
        positionCss ? 'position:fixed' : 'position:relative',
        positionCss,
        'z-index:1000',
        'background:rgba(15,15,15,0.82)',
        'color:#ffffff',
        'font:11px Consolas, monospace',
        'padding:8px 10px',
        'border-radius:8px',
        'box-shadow:0 6px 20px rgba(0,0,0,0.6)',
        'pointer-events:none',
        'white-space:normal',
        'line-height:1.4'
      ].filter(Boolean).join(';');

      const title = document.createElement('div');
      title.textContent = 'r(u) 弧長剖面｜頭 0–0.191 / 胸 0.191–0.5 / 腹 0.5–1';
      title.style.cssText = 'margin-bottom:4px;color:' + SPEC.ui.accentColor + ';';

      const canvas = document.createElement('canvas');
      canvas.width = 360;
      canvas.height = 160;
      canvas.style.display = 'block';

      panel.appendChild(title);
      panel.appendChild(canvas);
      host.appendChild(panel);
    }

    this.drawRadiusProfile2D(panel.querySelector('canvas'));
    return panel;
  }

  /**
   * 實作 buildBody(seed, lodLevel)：
   * 產生單一水密無接縫的連續 3D p5.Geometry
   * 快取 key 只依 seed 與 LOD；相位 (phaseValue) 造成的外形變化
   * 將於 2F 以 vertex shader 處理（以 uv.x 為脊線座標）。
   * @param {number} seed - 個體隨機異質微擾種子
   * @param {string} [lodLevel='high'] - 幾何細節層級
   * @returns {p5.Geometry}
   */
  buildBody(seed = 0, lodLevel = 'high') {
    // 檢查快取（key = seed | LOD）
    const cacheKey = `${seed}|${lodLevel}|${this.morphKey()}`;   // STAGE14B morph in key
    if (this.cachedBodyGeometry && this.cachedBodyKey === cacheKey) {
      return this.cachedBodyGeometry;
    }

    const totalLen = SPEC.body.length; // 120cm
    const prop = this.style.proportion; // head: 0.191, thorax: 0.309, abdomen: 0.500

    // 1. 建立 6 個 Catmull-Rom 脊線控制點（總長度 120cm）
    // 沿 X 軸分佈：+X 為頭尖 (s=0, x=+60)，-X 為尾尖 (s=1, x=-60)
    // （相位造成的背部拱起 archBoost 已移除，將於 2F vertex shader 處理）
    const headX = totalLen * 0.5;                             // +60cm
    const neckX = headX - totalLen * prop.head;               // +37.08cm
    const waistX = neckX - totalLen * prop.thorax;            // 0cm (腰部落在原點)
    const tailX = -totalLen * 0.5;                            // -60cm
    const midHeadX = (headX + neckX) * 0.5;
    const midThoraxX = (neckX + waistX) * 0.5;
    const midAbdomenX = (waistX + tailX) * 0.5;

    this.spineControlPoints = [
      createVector(headX, 0, 0),                           // CP0: 口器鼻端 (s=0.0)
      createVector(midHeadX, 3.2, 0),                      // CP1: 頭頂拱冠 (s≈0.09)
      createVector(midThoraxX, 7.8, 0),                    // CP2: 前胸背板鞍頂 (s≈0.35)
      createVector(waistX, 2.2, 0),                        // CP3: 胸腹收腰凹位 (s=0.50)
      createVector(midAbdomenX, 4.2, 0),                   // CP4: 腹背拱起 (s≈0.75)
      createVector(tailX, -2.0, 0)                         // CP5: 尾端排卵瓣尖 (s=1.0)
    ];

    // 建立脊線弧長查找表：之後所有 s 皆代表正規化弧長 u
    this.buildSpineArcTable(this.spineControlPoints);

    // 快取整條脊線點供 Debug 渲染（沿弧長均勻取樣）
    this.spineSamplePoints = [];
    const numSpineSamples = 60;
    for (let k = 0; k <= numSpineSamples; k++) {
      const u = k / numSpineSamples;
      this.spineSamplePoints.push(this.getSpinePoint(u, this.spineControlPoints).pos);
    }

    // 2. 準備放樣參數
    const morphOn = !!(SPEC.morph && SPEC.morph.body && SPEC.morph.body.enabled && SPEC.morph.chaos > 0);
    const rings = morphOn ? Math.min(80, SPEC.morph.body.rings) : this.style.loft.rings;   // STAGE14B // 64 環（保留覆瓦台階細節）
    const sides = this.style.loft.sides; // 24 邊
    const halfSides = Math.floor(sides / 2); // 12 (只建一半再鏡像)

    const nDorsal = this.style.loft.superN.dorsal;   // 2.8 (背側較圓鼓)
    const nVentral = this.style.loft.superN.ventral; // 2.0 (腹面較扁平)

    // 3. 建立 p5.Geometry 實體
    const geom = new p5.Geometry();

    // 頂點二維陣列 [ringIndex][sideIndex]
    const ringVertices = [];

    for (let i = 0; i < rings; i++) {
      const u = i / (rings - 1); // 沿弧長均勻取樣：0 (頭) ~ 1 (尾)
      const spineData = this.getSpinePoint(u, this.spineControlPoints);
      const spinePos = spineData.pos;
      const spineTangent = spineData.tangent; // 主方向切線

      // 建立剖面局部正交坐標系 (Up, Right)
      const worldUp = createVector(0, 1, 0);
      let localRight = p5.Vector.cross(spineTangent, worldUp);
      if (localRight.mag() === 0) localRight = createVector(0, 0, 1);
      localRight.normalize();
      const localUp = p5.Vector.cross(localRight, spineTangent).normalize();

      // STAGE14B: full ring sampled through surfaceFrame (morphed radius, both sides independent);
      // index j -> ringTheta = 2*PI*j/sides, signed to [-PI, PI] (same order as the old mirrored ring)
      const fullRing = [];
      for (let j = 0; j < sides; j++) {
        const ringTheta = (2 * Math.PI * j) / sides;
        fullRing.push(this.surfaceFrame(u, ringTheta > Math.PI ? ringTheta - 2 * Math.PI : ringTheta));
      }
      void halfSides; void nDorsal; void nVentral; void spineTangent; void spinePos;

      ringVertices.push(fullRing);

      // 將頂點與 UV 加入幾何體
      // shell uv = (u, signedTheta / (2 * PI) + 0.5); signedTheta in [-PI, PI]
      const shellShingle = this._shingleInfo(u);
      const shellColor = [
        this._hash01(seed * 131 + shellShingle.segment * 17),
        shellShingle.segment / 16,
        shellShingle.row / 8,
        1
      ];
      for (let j = 0; j < sides; j++) {
        geom.vertices.push(fullRing[j]);
        const ringTheta = (2 * Math.PI * j) / sides;
        const signedTheta = ringTheta > Math.PI ? ringTheta - 2 * Math.PI : ringTheta;
        const v = signedTheta / (2 * Math.PI) + 0.5;
        geom.uvs.push([u, v]);
        geom.vertexColors.push(shellColor[0], shellColor[1], shellColor[2], shellColor[3]);
      }
    }

    // 5. 連接網格面 (Faces)
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const nextJ = (j + 1) % sides;

        const v00 = i * sides + j;
        const v01 = i * sides + nextJ;
        const v10 = (i + 1) * sides + j;
        const v11 = (i + 1) * sides + nextJ;

        // 兩個三角形構成一個四邊形柱面
        geom.faces.push([v00, v10, v11]);
        geom.faces.push([v00, v11, v01]);
      }
    }

    // 6. 頭端與尾端三角扇收口 (Caps)
    // 頭部鼻端頂點
    const snoutPos = this.getSpinePoint(0, this.spineControlPoints).pos;
    const snoutIdx = geom.vertices.length;
    geom.vertices.push(snoutPos);
    geom.uvs.push([0, 0.5]);
    const snoutInfo = this._shingleInfo(0);
    geom.vertexColors.push(
      this._hash01(seed * 131 + snoutInfo.segment * 17),
      snoutInfo.segment / 16,
      snoutInfo.row / 8,
      1
    );

    for (let j = 0; j < sides; j++) {
      const nextJ = (j + 1) % sides;
      geom.faces.push([snoutIdx, nextJ, j]);
    }

    // 尾部末端頂點
    const tailPos = this.getSpinePoint(1, this.spineControlPoints).pos;
    const tailIdx = geom.vertices.length;
    geom.vertices.push(tailPos);
    geom.uvs.push([1, 0.5]);
    const tailInfo = this._shingleInfo(1);
    geom.vertexColors.push(
      this._hash01(seed * 131 + tailInfo.segment * 17),
      tailInfo.segment / 16,
      tailInfo.row / 8,
      1
    );

    const lastRingBase = (rings - 1) * sides;
    for (let j = 0; j < sides; j++) {
      const nextJ = (j + 1) % sides;
      geom.faces.push([tailIdx, lastRingBase + j, lastRingBase + nextJ]);
    }

    // 7. 計算平滑法線 (computeNormals)
    this._applyVertexColorChannel(geom);
    geom.computeNormals();

    // 更新快取（key = seed | LOD）
    this.cachedBodyGeometry = geom;
    this.cachedBodyKey = cacheKey;

    return geom;
  }

  // ─────────────────────────────────────────────────────────────────
  //  buildArmor(bodyGeometry, seed)
  //  為蜂蝗本體附加三層微觀甲胄細節，合併為少數幾個 p5.Geometry，
  //  每個頂點以頂點色 R 通道標記材質 ID：
  //    0 = 殼甲 (scute)   1 = 結晶 (crystal)
  //    2 = 科技碎片 (techFlake)   3 = 濕潤組織 (tissue)
  // ─────────────────────────────────────────────────────────────────

  /**
   * 簡易 seeded 偽隨機數（線性同餘）
   * @param {number} state - 當前狀態（整數）
   * @returns {{ val: number, next: number }} val∈[0,1)
   */
  _lcg(state) {
    const next = (state * 1664525 + 1013904223) & 0xffffffff;
    return { val: (next >>> 0) / 0x100000000, next };
  }

  /**
   * 連續呼叫 _lcg，每次從 this._rngState 取下一個隨機數
   */
  _rand() {
    const r = this._lcg(this._rngState);
    this._rngState = r.next;
    return r.val;
  }

  /**
   * 值域映射 val∈[0,1) → [lo, hi)
   */
  _rmap(lo, hi) { return lo + this._rand() * (hi - lo); }

  /**
   * 簡單 2D value-noise（用於 rimNoise 擾動）
   */
  _valueNoise2(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const h = (a, b) => ((a * 1664525 + b * 22695477 + 1013904223) & 0x7fffffff) / 0x7fffffff;
    const v00 = h(ix, iy), v10 = h(ix + 1, iy);
    const v01 = h(ix, iy + 1), v11 = h(ix + 1, iy + 1);
    return (v00 + (v10 - v00) * ux) * (1 - uy) + (v01 + (v11 - v01) * ux) * uy;
  }

  /**
   * 六角形在 XY 平面的頂點（正六邊形，外接圓半徑 r）
   * @param {number} sides - 多邊形邊數（通常 6）
   * @param {number} r - 外接圓半徑
   * @returns {Array<{x,y}>}
   */
  _hexVerts(sides, r) {
    const pts = [];
    for (let i = 0; i < sides; i++) {
      const a = (Math.PI * 2 * i) / sides;
      pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }
    return pts;
  }

  /**
   * 將一組局部 XY 點，依 (origin, localX, localY) 映射到 3D 世界座標
   */
  _localTo3D(ox, oy, oz, lxX, lxY, lxZ, lyX, lyY, lyZ, px, py) {
    return createVector(
      ox + lxX * px + lyX * py,
      oy + lxY * px + lyY * py,
      oz + lxZ * px + lyZ * py
    );
  }

  /**
   * Add one triangle to the target geometry.
   * @param {p5.Geometry} g - target layer geometry (routed by material ID at call site)
   * @param {p5.Vector} a
   * @param {p5.Vector} b
   * @param {p5.Vector} c
   * @param {number[]} [uvA]
   * @param {number[]} [uvB]
   * @param {number[]} [uvC]
   * @param {number[]} [colA]
   * @param {number[]} [colB]
   * @param {number[]} [colC]
   */
  _addTri(g, a, b, c, uvA, uvB, uvC, colA, colB, colC) {
    const base = g.vertices.length;
    g.vertices.push(a.copy(), b.copy(), c.copy());
    g.faces.push([base, base + 1, base + 2]);
    g.uvs.push(
      uvA ? [uvA[0], uvA[1]] : [0, 0],
      uvB ? [uvB[0], uvB[1]] : [1, 0],
      uvC ? [uvC[0], uvC[1]] : [0.5, 1]
    );
    const ca = colA || [1, 1, 1, 1];
    const cb = colB || ca;
    const cc = colC || ca;
    g.vertexColors.push(
      ca[0], ca[1], ca[2], ca[3],
      cb[0], cb[1], cb[2], cb[3],
      cc[0], cc[1], cc[2], cc[3]
    );
  }

  /**
   * Add one quad (two triangles) to the target geometry.
   */
  _addQuad(g, a, b, c, d, uvA, uvB, uvC, uvD, colA, colB, colC, colD) {
    this._addTri(g, a, b, c, uvA, uvB, uvC, colA, colB, colC);
    this._addTri(g, a, c, d, uvA, uvC, uvD, colA, colC, colD);
  }

  /**
   * 建立鹽結晶簇與科技化石碎片（兩個獨立 p5.Geometry）。
   * 結晶集中於覆瓦段後緣台階與背脊線；每簇 3–7 根六角柱，
   * 部分柱以 techFlakeRatio 替換為貼面的薄六角片。
   * @param {{crystals: p5.Geometry, techFlakes: p5.Geometry}} G
   * @param {number} seed
   * @param {string} lodLevel
   */
  _buildCrystalLayers(G, seed, lodLevel = 'high') {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cfg = this.style.crystals;
    const sc = this.style.scutes;
    const budget = lodLevel === 'medium'
      ? cfg.mediumClusters
      : (lodLevel === 'far' ? cfg.farClusters : cfg.clusters);

    let rngState = (Math.floor(seed) * 1664525 + 1013904223) & 0xffffffff;
    const rand = () => {
      const r = this._lcg(rngState);
      rngState = r.next;
      return r.val;
    };
    const rmap = (a, b) => a + rand() * (b - a);
    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
      }
      return arr;
    };

    const stats = {
      lod: lodLevel,
      clusters: 0,
      shafts: 0,
      flakes: 0,
      buildMs: 0
    };

    if (budget <= 0) {
      this.crystalStats = stats;
      stats.buildMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      return;
    }

    const segments = this._scuteSegmentsV2();
    const tailU = Math.min(sc.tailCutoff, 0.96);
    const uMin = this.style.proportion.head + 0.01;
    const ridgeCandidates = [];
    const rearCandidates = [];

    for (const seg of segments) {
      const uMid = (seg.u0 + seg.u1) * 0.5;
      if (uMid >= uMin && uMid <= tailU - 0.005) {
        ridgeCandidates.push({
          u: uMid + (rand() - 0.5) * 0.008,
          theta: (rand() * 2 - 1) * Math.PI * cfg.ridgeThetaJitter,
          family: 'ridge'
        });
      }

      const uRear = Math.min(seg.u1, tailU);
      if (uRear >= uMin + 0.01 && uRear <= tailU - 0.001) {
        const side = ((rearCandidates.length >> 1) % 2 === 0) ? 1 : -1;
        for (const s of [side, -side]) {
          rearCandidates.push({
            u: uRear - cfg.rearEdgeInsetU,
            theta: s * Math.PI * rmap(cfg.rearThetaMin, cfg.rearThetaMax),
            family: 'rear'
          });
        }
      }
    }

    shuffle(ridgeCandidates);
    shuffle(rearCandidates);

    const clusters = [];
    const canPlace = (c) => {
      if (Math.abs(c.theta) > Math.PI * this.style.scutesV2.thetaHalfSpan) return false;
      const pos = this.surfaceBasis(c.u, c.theta).pos;
      for (const p of clusters) {
        if (p5.Vector.dist(pos, p.pos) < cfg.clusterSpacing) return false;
      }
      c.pos = pos;
      return true;
    };
    const place = (c) => {
      const basis = this.surfaceBasis(c.u, c.theta);
      clusters.push({
        ...c,
        basis,
        pos: basis.pos,
        radius: rmap(cfg.clusterRadiusMin, cfg.clusterRadiusMax),
        shaftCount: cfg.shaftsMin + Math.floor(rand() * (cfg.shaftsMax - cfg.shaftsMin + 1))
      });
      return true;
    };

    const ridgeTarget = Math.min(
      ridgeCandidates.length,
      Math.round(budget * cfg.ridgeTargetRatio)
    );
    for (const c of ridgeCandidates) {
      if (clusters.length >= ridgeTarget) break;
      if (canPlace(c)) place(c);
    }
    for (const c of rearCandidates) {
      if (clusters.length >= budget) break;
      if (canPlace(c)) place(c);
    }
    if (clusters.length < budget) {
      for (const c of ridgeCandidates) {
        if (clusters.length >= budget) break;
        if (canPlace(c)) place(c);
      }
    }

    const orthoBasis = (dir) => {
      const temp = Math.abs(dir.y) < 0.9 ? createVector(0, 1, 0) : createVector(1, 0, 0);
      const a = p5.Vector.cross(dir, temp).normalize();
      const b = p5.Vector.cross(dir, a).normalize();
      return { a, b };
    };
    const coneDir = (baseDir, maxAngle) => {
      const { a, b } = orthoBasis(baseDir);
      const angle = Math.sqrt(rand()) * maxAngle;
      const azimuth = rand() * Math.PI * 2;
      return p5.Vector.add(
        p5.Vector.mult(baseDir, Math.cos(angle)),
        p5.Vector.add(
          p5.Vector.mult(a, Math.sin(angle) * Math.cos(azimuth)),
          p5.Vector.mult(b, Math.sin(angle) * Math.sin(azimuth))
        )
      ).normalize();
    };

    let clusterId = 0;
    for (const cluster of clusters) {
      const { basis } = cluster;
      const backTilt = rmap(cfg.backTiltMinDeg, cfg.backTiltMaxDeg) * Math.PI / 180;
      const meanDir = p5.Vector.add(
        p5.Vector.mult(basis.normal, Math.cos(backTilt)),
        p5.Vector.mult(basis.tangentU, Math.sin(backTilt))
      ).normalize();
      const spread = cfg.spreadMaxDeg * Math.PI / 180;

      const order = [];
      for (let i = 0; i < cluster.shaftCount; i++) order.push(i);
      shuffle(order);
      const exactFlakes = cluster.shaftCount * cfg.techFlakeRatio;
      let flakeCount = Math.floor(exactFlakes);
      if (rand() < exactFlakes - flakeCount) flakeCount++;
      flakeCount = Math.min(cluster.shaftCount, flakeCount);
      const flakeSet = new Set(order.slice(0, flakeCount));
      stats.clusters++;
      stats.shafts += cluster.shaftCount;
      stats.flakes += flakeCount;

      for (let si = 0; si < cluster.shaftCount; si++) {
        const crystalColor = [this._hash01(seed * 131 + 31337 + clusterId * 97 + si), 0, 0, 1];
        const baseAngle = rand() * Math.PI * 2;
        const baseRadius = cluster.radius * Math.sqrt(rand());
        const inPlane = p5.Vector.add(
          p5.Vector.mult(basis.tangentU, Math.cos(baseAngle) * baseRadius),
          p5.Vector.mult(basis.tangentTheta, Math.sin(baseAngle) * baseRadius)
        );

        if (flakeSet.has(si)) {
          const flakeR = rmap(cfg.flakeRadiusMin, cfg.flakeRadiusMax);
          const tilt = rmap(cfg.flakeTiltMinDeg, cfg.flakeTiltMaxDeg) * Math.PI / 180;
          const plateNormal = p5.Vector.add(
            p5.Vector.mult(basis.normal, Math.cos(tilt)),
            p5.Vector.mult(basis.tangentU, Math.sin(tilt))
          ).normalize();
          const plateU0 = p5.Vector.add(
            p5.Vector.mult(basis.tangentU, Math.cos(tilt)),
            p5.Vector.mult(basis.normal, -Math.sin(tilt))
          ).normalize();
          const rot = rand() * Math.PI * 2;
          const cosR = Math.cos(rot);
          const sinR = Math.sin(rot);
          const plateU = p5.Vector.add(
            p5.Vector.mult(plateU0, cosR),
            p5.Vector.mult(basis.tangentTheta, sinR)
          ).normalize();
          const plateV = p5.Vector.add(
            p5.Vector.mult(plateU0, -sinR),
            p5.Vector.mult(basis.tangentTheta, cosR)
          ).normalize();
          const lift = cfg.flakeLift + flakeR * Math.sin(tilt) + cfg.flakeThickness * 0.5;
          const center = p5.Vector.add(
            p5.Vector.add(cluster.pos, p5.Vector.mult(basis.normal, lift)),
            p5.Vector.mult(inPlane, 0.7)
          );
          const hv = this._hexVerts(cfg.flakeSides, flakeR);
          const halfT = cfg.flakeThickness * 0.5;
          const topCenter = p5.Vector.add(center, p5.Vector.mult(plateNormal, halfT));
          const botCenter = p5.Vector.add(center, p5.Vector.mult(plateNormal, -halfT));
          const top = [];
          const bot = [];
          for (const v of hv) {
            const planar = p5.Vector.add(
              p5.Vector.mult(plateU, v.x),
              p5.Vector.mult(plateV, v.y)
            );
            top.push(p5.Vector.add(p5.Vector.add(topCenter, planar), p5.Vector.mult(plateNormal, 0)));
            bot.push(p5.Vector.add(botCenter, planar));
          }
          const flakeUV = (index) => [
            0.5 + 0.5 * (hv[index].x / flakeR),
            index / cfg.flakeSides
          ];
          for (let fi = 0; fi < cfg.flakeSides; fi++) {
            const fn = (fi + 1) % cfg.flakeSides;
            const uvFi = flakeUV(fi);
            const uvFn = flakeUV(fn);
            this._addQuad(
              G.techFlakes, bot[fi], bot[fn], top[fn], top[fi],
              uvFi, uvFn, uvFn, uvFi,
              crystalColor, crystalColor, crystalColor, crystalColor
            );
            this._addTri(
              G.techFlakes, topCenter, top[fi], top[fn],
              [0.5, 0.5], uvFi, uvFn,
              crystalColor, crystalColor, crystalColor
            );
            this._addTri(
              G.techFlakes, botCenter, bot[fn], bot[fi],
              [0.5, 0.5], uvFn, uvFi,
              crystalColor, crystalColor, crystalColor
            );
          }
        } else {
          const length = rmap(cfg.lengthMin, cfg.lengthMax);
          const aspect = rmap(cfg.aspectMin, cfg.aspectMax);
          const radius = Math.max(0.05, length / aspect * 0.5);
          const tipLen = length * cfg.tipLengthRatio;
          const bodyLen = length - tipLen;
          const dir = coneDir(meanDir, spread);
          const base = p5.Vector.add(
            p5.Vector.add(cluster.pos, p5.Vector.mult(basis.normal, cfg.baseLift)),
            inPlane
          );
          const topCenter = p5.Vector.add(base, p5.Vector.mult(dir, bodyLen));
          const tipPoint = p5.Vector.add(topCenter, p5.Vector.mult(dir, tipLen));
          const { a: sideA, b: sideB } = orthoBasis(dir);
          const hv = this._hexVerts(cfg.hexSides, radius);
          const topHv = this._hexVerts(cfg.hexSides, radius * cfg.shaftTaper);
          for (let hi = 0; hi < cfg.hexSides; hi++) {
            const hn = (hi + 1) % cfg.hexSides;
            const b0 = p5.Vector.add(base, p5.Vector.add(
              p5.Vector.mult(sideA, hv[hi].x), p5.Vector.mult(sideB, hv[hi].y)
            ));
            const b1 = p5.Vector.add(base, p5.Vector.add(
              p5.Vector.mult(sideA, hv[hn].x), p5.Vector.mult(sideB, hv[hn].y)
            ));
            const t0 = p5.Vector.add(topCenter, p5.Vector.add(
              p5.Vector.mult(sideA, topHv[hi].x), p5.Vector.mult(sideB, topHv[hi].y)
            ));
            const t1 = p5.Vector.add(topCenter, p5.Vector.add(
              p5.Vector.mult(sideA, topHv[hn].x), p5.Vector.mult(sideB, topHv[hn].y)
            ));
            const uvB0 = [0, hi / cfg.hexSides];
            const uvB1 = [0, hn / cfg.hexSides];
            const uvT1 = [1, hn / cfg.hexSides];
            const uvT0 = [1, hi / cfg.hexSides];
            this._addQuad(
              G.crystals, b0, b1, t1, t0,
              uvB0, uvB1, uvT1, uvT0,
              crystalColor, crystalColor, crystalColor, crystalColor
            );
            this._addTri(
              G.crystals, tipPoint, t0, t1,
              [0.5, 1], uvT0, uvT1,
              crystalColor, crystalColor, crystalColor
            );
          }
        }
      }
      clusterId++;
    }

    stats.clusterPositions = clusters.map((c) => ({
      u: c.u,
      theta: c.theta,
      family: c.family
    }));
    stats.buildMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    this.crystalStats = stats;
  }

  /**
   * buildArmor(bodyGeometry, seed)
   *
   * 以 bodyGeometry（由 buildBody 產生）的頂點位置為基礎，
   * 依 SPEC.style 中的 scutes / warts / crystals 參數，
   * 建構三類微觀甲胄細節，並依材質 ID 拆分為 4 個獨立 p5.Geometry
   * （對應 lil-gui 圖層開關，可單獨量測與開關）：
   *   matId 0 = 鱗片甲板 (scutes)     1 = 結晶 (crystals)
   *   matId 2 = 科技碎片 (techFlakes)  3 = 疣粒 (warts)
   * 以 seed 為快取 key，同一個體只建構一次。
   *
   * @param {p5.Geometry} bodyGeometry - buildBody 產生的本體幾何
   * @param {number}      seed         - 個體種子（決定隨機差異）
   * @param {string}      [lodLevel='high'] - 幾何細節層級（crystals 簇數預算）
   * @returns {{ scutes: p5.Geometry, crystals: p5.Geometry, techFlakes: p5.Geometry, warts: p5.Geometry }}
   */
  buildArmor(bodyGeometry, seed = 0, lodLevel = 'high') {
    // 快取：同一 seed | LOD 只建構一次，避免每幀重複生成
    const cacheKey = `${seed}|${lodLevel}`;
    if (this.cachedArmor && this.cachedArmorKey === cacheKey) {
      return this.cachedArmor;
    }

    // 初始化 seeded RNG
    this._rngState = (seed * 1664525 + 1013904223) & 0xffffffff;

    const sc  = SPEC.style.scutes;    // { count, shrink, overlap, rimNoise }
    const wa  = SPEC.style.warts;     // { minDist, size:[min,max], dorsalBias }
    const bodyLen = SPEC.body.length; // 120 cm

    // 如果脊線控制點還未建立，先 buildBody 以取得它們
    if (!this.spineControlPoints || this.spineControlPoints.length === 0) {
      this.buildBody(seed, 'high');
    }
    const cp = this.spineControlPoints;

    // ── 預建脊線均勻採樣表（供快速查詢）──────────────────────────
    const SPINE_SAMPLES = 120;
    const spineTable = [];
    for (let i = 0; i <= SPINE_SAMPLES; i++) {
      const s = i / SPINE_SAMPLES;
      const { pos, tangent } = this.getSpinePoint(s, cp);
      const r = this.evalRadiusProfile(s);
      // 局部座標系
      const worldUp = createVector(0, 1, 0);
      let lR = p5.Vector.cross(tangent, worldUp);
      if (lR.mag() < 1e-6) lR = createVector(0, 0, 1);
      lR.normalize();
      const lU = p5.Vector.cross(lR, tangent).normalize();
      spineTable.push({ s, pos, tangent, r, lR, lU });
    }

    /** 在 s 處取脊線資訊（線性插值） */
    const getSpineEntry = (s) => {
      const idx = Math.min(SPINE_SAMPLES - 1, Math.max(0, Math.floor(s * SPINE_SAMPLES)));
      return spineTable[idx];
    };

    /** 把脊線局部 (θ, r_offset) 轉成 3D 世界座標
     *  θ=0 為正背（+localUp），θ=π 為正腹 */
    const spineToWorld = (entry, theta, rOffset) => {
      const { pos, lU, lR, r } = entry;
      const rad = r * (entry.r > 1e-6 ? this.evalRadius(entry.s, theta) / entry.r : 1) + rOffset;   // STAGE14B follow morphed surface
      return p5.Vector.add(
        pos,
        p5.Vector.add(
          p5.Vector.mult(lU, Math.cos(theta) * rad),
          p5.Vector.mult(lR, Math.sin(theta) * rad)
        )
      );
    };

    // ════════════════════════════════════════════════════════════════
    //  四層甲胄幾何體（各自獨立 p5.Geometry，對應 SPEC.layers 圖層）
    // ════════════════════════════════════════════════════════════════
    const G = {
      scutes:     new p5.Geometry(), // matId 0 腹甲板
      crystals:   new p5.Geometry(), // matId 1 結晶柱
      techFlakes: new p5.Geometry(), // matId 2 科技碎片
      warts:      new p5.Geometry()  // matId 3 疣粒
    };

    // ── 1. 腹部甲板 (Scutes) ────────────────────────────────────────
    // 腹部由 s=sWaist(0.5) 到 s=1.0；count 片沿脊線均分，以 shrink 遞減，
    // 相鄰片以 overlap 比例覆瓦重疊。
    // 每片為略外凸的曲面片（沿腹側 θ 區間建 quad strip）。
    {
      const prop  = SPEC.style.proportion;
      const sWaist = prop.head + prop.thorax; // 0.5

      const count   = sc.count;    // 9
      const shrink  = sc.shrink;   // 0.88
      const overlap = sc.overlap;  // 0.35

      // 腹部總 s 長度 = 0.5，每片基礎 s 寬
      const baseSWidth = (1.0 - sWaist) / count;

      // 背側角度範圍（θ: -0.6π ~ 0.6π → 上半圓；經 θ 約定驗證，
      // 原 [0.4π,1.6π] 位於腹側，整體偏移 π 後回到背側）
      const thetaMin = Math.PI * 0.4 - Math.PI;
      const thetaMax = Math.PI * 1.6 - Math.PI;
      const thetaSteps = 8; // 每片橫向分段數

      let currentScaleW = 1.0; // 寬度縮放（shrink 遞減）
      let sStart = sWaist;

      for (let sc_i = 0; sc_i < count; sc_i++) {
        // 本片 s 寬度（隨 shrink 遞減）
        const sWidth = baseSWidth * currentScaleW;
        const sEnd   = Math.min(1.0, sStart + sWidth);
        // 下一片起始（向前 overlap）
        const sNextStart = sEnd - sWidth * overlap;

        // 本片沿 s 細分（縱向 4 分段）
        const sSteps = 4;
        const convexBulge = 1.5; // 外凸量 (cm)

        // 建立四邊形格帶
        for (let si = 0; si < sSteps; si++) {
          const sA = sStart + (sEnd - sStart) * (si / sSteps);
          const sB = sStart + (sEnd - sStart) * ((si + 1) / sSteps);
          const eA = getSpineEntry(sA);
          const eB = getSpineEntry(sB);

          for (let ti = 0; ti < thetaSteps; ti++) {
            const tA = thetaMin + (thetaMax - thetaMin) * (ti / thetaSteps);
            const tB = thetaMin + (thetaMax - thetaMin) * ((ti + 1) / thetaSteps);

            // rimNoise 擾動邊緣（僅在片頭/片尾 s 邊緣施加）
            const noiseScale = sc.rimNoise;
            const nAA = (si === 0)       ? this._valueNoise2(sA * 8 + sc_i, ti) * noiseScale * eA.r : 0;
            const nBA = (si === sSteps-1)? this._valueNoise2(sB * 8 + sc_i, ti) * noiseScale * eB.r : 0;

            const p00 = spineToWorld(eA, tA, convexBulge + nAA);
            const p01 = spineToWorld(eA, tB, convexBulge + nAA);
            const p10 = spineToWorld(eB, tA, convexBulge + nBA);
            const p11 = spineToWorld(eB, tB, convexBulge + nBA);

            const uv00 = [si / sSteps, ti / thetaSteps];
            const uv01 = [si / sSteps, (ti + 1) / thetaSteps];
            const uv11 = [(si + 1) / sSteps, (ti + 1) / thetaSteps];
            const uv10 = [(si + 1) / sSteps, ti / thetaSteps];
            const plateColor = [
              this._hash01(seed * 131 + sc_i),
              sc_i / 16,
              si / 8,
              1
            ];
            this._addQuad(
              G.scutes, p00, p01, p11, p10,
              uv00, uv01, uv11, uv10,
              plateColor, plateColor, plateColor, plateColor
            ); // matId=0 鱗片甲板
          }
        }

        currentScaleW *= shrink;
        sStart = sNextStart;
        if (sStart >= 1.0) break;
      }
    }

    // ── 2. 疣粒 (Warts) — Poisson-disk 採樣 ────────────────────────
    // 在背側表面（θ: -π/2 ~ π/2）用 Poisson-disk 採樣，
    // dorsalBias 控制在背面偏多（θ=0 附近）
    {
      const minDist = wa.minDist;             // 9 cm
      const sizeMin = wa.size[0];             // 2 cm
      const sizeMax = wa.size[1];             // 5 cm
      const dorsalBias = wa.dorsalBias;       // 0.8

      // 在 (s, theta) 2D 空間做 Poisson-disk（近似版：候選-拒絕）
      const placed = []; // { s, theta }
      const maxAttempts = 400;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        // s 均勻，theta 依 dorsalBias 偏向背側
        const s = this._rand();
        // 背側 θ 範圍 -π/2 ~ π/2；前半背優先
        let theta;
        if (this._rand() < dorsalBias) {
          theta = (this._rand() - 0.5) * Math.PI; // 背側 ±π/2
        } else {
          theta = (this._rand() * 2 - 1) * Math.PI; // 全周
        }

        // 轉換為 3D 距離檢查（近似：用 s*bodyLen 和 theta*r）
        const entry = getSpineEntry(s);
        const arcDist = Math.abs(theta) * entry.r;
        const sDist   = bodyLen;

        // 拒絕採樣：檢查已放置點的 3D 距離
        let ok = true;
        for (const p of placed) {
          const eP = getSpineEntry(p.s);
          const ds = Math.abs(s - p.s) * sDist;
          const dt = Math.abs(theta - p.theta) * ((entry.r + eP.r) * 0.5);
          if (Math.sqrt(ds * ds + dt * dt) < minDist) { ok = false; break; }
        }
        if (!ok) continue;
        placed.push({ s, theta });
      }

      // 建立疣粒：每顆為小圓頂（近似為三角扇）
      const domeSegs = 6;
      let legacyWartId = 0;
      for (const wart of placed) {
        const wartColor = [this._hash01(seed * 131 + 4242 + legacyWartId), 0, 0, 1];
        legacyWartId++;
        const entry  = getSpineEntry(wart.s);
        const radius = sizeMin + this._rand() * (sizeMax - sizeMin);
        const height = radius * 0.65;

        // 疣粒中心（稍外凸）
        const center = spineToWorld(entry, wart.theta, radius * 0.5);

        // 局部法線（由 spineToWorld 推算：即 (cos θ * lU + sin θ * lR) 方向）
        const normalDir = p5.Vector.add(
          p5.Vector.mult(entry.lU, Math.cos(wart.theta)),
          p5.Vector.mult(entry.lR, Math.sin(wart.theta))
        ).normalize();
        // 局部切線（沿θ方向）
        const tangentDir = p5.Vector.add(
          p5.Vector.mult(entry.lU, -Math.sin(wart.theta)),
          p5.Vector.mult(entry.lR,  Math.cos(wart.theta))
        ).normalize();
        const bitangent = p5.Vector.cross(normalDir, tangentDir).normalize();

        // 頂點：圓頂頂點
        const apex = p5.Vector.add(center, p5.Vector.mult(normalDir, height));

        for (let di = 0; di < domeSegs; di++) {
          const a0 = (Math.PI * 2 * di)       / domeSegs;
          const a1 = (Math.PI * 2 * (di + 1)) / domeSegs;
          const rim0 = p5.Vector.add(
            center,
            p5.Vector.add(
              p5.Vector.mult(tangentDir, Math.cos(a0) * radius),
              p5.Vector.mult(bitangent,  Math.sin(a0) * radius)
            )
          );
          const rim1 = p5.Vector.add(
            center,
            p5.Vector.add(
              p5.Vector.mult(tangentDir, Math.cos(a1) * radius),
              p5.Vector.mult(bitangent,  Math.sin(a1) * radius)
            )
          );
          this._addTri(
            G.warts, apex, rim0, rim1,
            [0, 0.5], [1, 0.5], [1, 0.5],
            wartColor, wartColor, wartColor
          ); // matId=3 疣粒
        }
      }
    }

    // 3. 鹽結晶簇 + 科技化石碎片（各自獨立 geometry，依 LOD 給簇數預算）
    this._buildCrystalLayers(G, seed, lodLevel);

    // 計算四層甲胄幾何法線
    for (const geom of Object.values(G)) this._applyVertexColorChannel(geom);
    G.scutes.computeNormals();
    G.crystals.computeNormals();
    G.techFlakes.computeNormals();
    G.warts.computeNormals();

    // 更新快取（key = seed | LOD）
    this.cachedArmor = G;
    this.cachedArmorSeed = seed;
    this.cachedArmorKey = cacheKey;

    return G;
  }

  // ─────────────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────────────
  //  裝甲接線（快取存取、θ 標線、統計列印）
  //  以下皆為純接線與除錯輔助，不更動 buildArmor 內部生成邏輯
  // ─────────────────────────────────────────────────────────────────

  /**
   * 甲胄快取存取（key = seed | LOD，同一組合只建構一次）
   * 內部委託 buildArmor(bodyGeometry, seed)；供 creature.render() 於
   * 與殼體相同之 applyMatrix 座標系內以 model() 繪製
   * @param {p5.Geometry} bodyGeometry - buildBody 產生之本體幾何
   * @param {number}      seed        - 個體種子
   * @param {string}      [lodLevel='high'] - 幾何細節層級
   * @returns {{ scutes, crystals, techFlakes, warts }}
   */
  getArmor(bodyGeometry, seed = 0, lodLevel = 'high') {
    const key = `${seed}|${lodLevel}`;
    if (this.cachedArmor && this.cachedArmorKey === key) {
      return this.cachedArmor;
    }
    const armor = this.buildArmor(bodyGeometry, seed, lodLevel);
    this.cachedArmorKey = key;
    return armor;
  }

  /**
   * 計算 p5.Geometry 之軸對齊包圍盒 (AABB)
   * @param {p5.Geometry} g
   * @returns {{ min: {x,y,z}, max: {x,y,z}, size: {x,y,z}, center: {x,y,z} }}
   */
  geomBBox(g) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const v of g.vertices) {
      if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
      if (v.z < minZ) minZ = v.z; if (v.z > maxZ) maxZ = v.z;
    }
    return {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
      size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
      center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 }
    };
  }

  /**
   * 一次性列印裝甲幾何統計（頂點數、面數、包圍盒），並與殼體包圍盒對照
   * @param {p5.Geometry} bodyGeom - 殼體幾何
   * @param {{ scutes, crystals, techFlakes, warts }} armor - 甲胄幾何組
   */
  logArmorDebugStats(bodyGeom, armor) {
    if (this._armorStatsLogged) return;
    this._armorStatsLogged = true;

    const fmt = (name, g) => {
      const b = this.geomBBox(g);
      return [
        `[${name}] 頂點=${g.vertices.length} 面=${g.faces.length}`,
        `  包圍盒 min=(${b.min.x.toFixed(1)}, ${b.min.y.toFixed(1)}, ${b.min.z.toFixed(1)})`,
        `max=(${b.max.x.toFixed(1)}, ${b.max.y.toFixed(1)}, ${b.max.z.toFixed(1)})`,
        `size=(${b.size.x.toFixed(1)}, ${b.size.y.toFixed(1)}, ${b.size.z.toFixed(1)})`,
        `center=(${b.center.x.toFixed(1)}, ${b.center.y.toFixed(1)}, ${b.center.z.toFixed(1)})`
      ].join(' ');
    };

    const bb = this.geomBBox(bodyGeom);
    console.log(
      '═══ 裝甲幾何統計（與殼體對照） ═══\n' +
      fmt('殼體 shell', bodyGeom) + '\n' +
      fmt('鱗甲 scutes (shellGeom)', armor.scutes) + '\n' +
      fmt('結晶 crystals (crystalGeom)', armor.crystals) + '\n' +
      `對照：鱗甲 Y 範圍 [${this.geomBBox(armor.scutes).min.y.toFixed(1)}, ${this.geomBBox(armor.scutes).max.y.toFixed(1)}]` +
      ` vs 殼體 Y 範圍 [${bb.min.y.toFixed(1)}, ${bb.max.y.toFixed(1)}]（模型座標 +Y=背側）；` +
      `鱗甲徑向外推量對照殼體各向半徑可得內外關係`
    );
  }

  /**
   * Debug：繪製 θ 座標約定標線
   * 沿脊線在四個固定 θ 方向畫線（θ=0 紅、θ=π/2 綠、θ=π 藍、θ=3π/2 黃），
   * 半徑取 evalRadiusProfile(s) + thetaLineOffset 以浮出殼面。
   * 局部座標系推導與 buildArmor 之 spineToWorld 完全一致：
   *   θ=0 → +localUp，θ=π/2 → +localRight，θ=π → -localUp，θ=3π/2 → -localRight
   */
  renderThetaLines() {
    if (!SPEC.debug.showThetaLines) return;
    if (!this.spineControlPoints || this.spineControlPoints.length === 0) return;

    push();
    noFill();
    strokeWeight(SPEC.debug.thetaLineWeight);

    const thetas = [0, HALF_PI, Math.PI, Math.PI * 1.5];
    const colors = [
      SPEC.debug.thetaColor0,
      SPEC.debug.thetaColor90,
      SPEC.debug.thetaColor180,
      SPEC.debug.thetaColor270
    ];
    const offset = SPEC.debug.thetaLineOffset;
    const N = SPEC.debug.thetaLineSamples;

    for (let k = 0; k < thetas.length; k++) {
      stroke(colors[k]);
      beginShape();
      for (let i = 0; i <= N; i++) {
        const s = i / N;
        const { pos, tangent } = this.getSpinePoint(s, this.spineControlPoints);
        const r = this.evalRadiusProfile(s) + offset;
        const worldUp = createVector(0, 1, 0);
        let lR = p5.Vector.cross(tangent, worldUp);
        if (lR.mag() < 1e-6) lR = createVector(0, 0, 1);
        lR.normalize();
        const lU = p5.Vector.cross(lR, tangent).normalize();
        const p = p5.Vector.add(
          pos,
          p5.Vector.add(
            p5.Vector.mult(lU, Math.cos(thetas[k]) * r),
            p5.Vector.mult(lR, Math.sin(thetas[k]) * r)
          )
        );
        vertex(p.x, p.y, p.z);
      }
      endShape();
    }
    pop();
  }

  /**
   * 繪製 3D 座標軸輔助物（X: 紅, Y: 綠, Z: 藍）
   */
  renderAxesHelper() {
    if (!SPEC.debug.showAxes) return;

    push();
    strokeWeight(SPEC.debug.axesWeight);

    const len = SPEC.debug.axesLength;
    const arrowLen = len * 0.12;
    const arrowRadius = len * 0.035;

    // +X 軸：紅色 (向右)
    stroke(SPEC.debug.axesColorX);
    line(0, 0, 0, len, 0, 0);
    push();
    translate(len, 0, 0);
    rotateZ(-HALF_PI);
    fill(SPEC.debug.axesColorX);
    noStroke();
    cone(arrowRadius, arrowLen);
    pop();

    // +Y 軸：綠色 (正上方！驗證方向正確)
    stroke(SPEC.debug.axesColorY);
    line(0, 0, 0, 0, len, 0);
    push();
    translate(0, len, 0);
    fill(SPEC.debug.axesColorY);
    noStroke();
    cone(arrowRadius, arrowLen);
    pop();

    // +Z 軸：藍色 (向前)
    stroke(SPEC.debug.axesColorZ);
    line(0, 0, 0, 0, 0, len);
    push();
    translate(0, 0, len);
    rotateX(HALF_PI);
    fill(SPEC.debug.axesColorZ);
    noStroke();
    cone(arrowRadius, arrowLen);
    pop();

    pop();
  }

  /**
   * 取得目前快取中各幾何的頂點數與面數（供 HUD 效能量測顯示）
   * @returns {Array<{name: string, verts: number, faces: number}>}
   */
  getGeometryStats() {
    const out = [];
    if (this.cachedBodyGeometry) {
      out.push({
        name: '殼體',
        verts: this.cachedBodyGeometry.vertices.length,
        faces: this.cachedBodyGeometry.faces.length
      });
    }
    if (this.cachedArmor) {
      out.push({ name: '舊鱗片', verts: this.cachedArmor.scutes.vertices.length,   faces: this.cachedArmor.scutes.faces.length });
      out.push({ name: '結晶', verts: this.cachedArmor.crystals.vertices.length,   faces: this.cachedArmor.crystals.faces.length });
      out.push({ name: '碎片', verts: this.cachedArmor.techFlakes.vertices.length, faces: this.cachedArmor.techFlakes.faces.length });
      out.push({ name: '疣粒', verts: this.cachedArmor.warts.vertices.length,      faces: this.cachedArmor.warts.faces.length });
    }
    if (this.cachedScutesV2) {
      out.push({ name: '鱗片V2', verts: this.cachedScutesV2.vertices.length, faces: this.cachedScutesV2.faces.length });
    }
    if (this.cachedWartsV2) {
      out.push({ name: '疣粒V2', verts: this.cachedWartsV2.vertices.length, faces: this.cachedWartsV2.faces.length });
    }
    return out;
  }

  /**
   * 繪製蜂蝗完整流線本體（整合 buildBody 單一幾何與 Debug 視覺化模式）
   * 所有子圖層皆由 SPEC.layers 開關控制，供效能逐項量測
   * @param {p5.Color} bodyColor
   * @param {p5.Color} plateColor
   * @param {number} flapPhase
   * @param {number} [phaseRatio=0]
   */
  renderBody(bodyColor, plateColor, flapPhase, phaseRatio = 0) {
    const geom = this.buildBody(0, 'high');

    push();

    // 1. 殼體本體材質繪製（圖層：殼體）
    if (SPEC.layers.shell) {
      fill(bodyColor);
      noStroke();
      model(geom);
    }

    // 2. 甲胄微觀細節（圖層：鱗片 / 疣粒 / 結晶 / 科技碎片，可獨立開關）
    if (SPEC.layers.scutes || SPEC.layers.wartsLegacy || SPEC.layers.crystals || SPEC.layers.techFlakes) {
      const armor = this.buildArmor(geom, 0);
      noStroke();

      if (SPEC.layers.scutes) {
        fill(plateColor);
        model(armor.scutes);
      }
      if (SPEC.layers.wartsLegacy) {
        fill(bodyColor);
        model(armor.warts);
      }
      if (SPEC.layers.crystals) {
        // 結晶色隨相變由散居骨白過渡至群居暗琥珀
        const crystalColor = lerpColor(
          color(SPEC.style.palette.solitary[2]),
          color(SPEC.style.palette.swarm[2]),
          phaseRatio
        );
        fill(crystalColor);
        model(armor.crystals);
      }
      if (SPEC.layers.techFlakes) {
        fill(SPEC.style.palette.signal.glow);
        model(armor.techFlakes);
      }
    }

    // 3. 翅膀與附肢外觀裝配 (微觀特徵，圖層：翅膀與腳)
    if (SPEC.layers.wingsLegs) {
      this.renderWingsAndAppendages(plateColor, flapPhase);
    }

    // 4. Debug 模式：線框 (Wireframe)、法線 (Normals)、脊線 (Spine，圖層開關)
    if (SPEC.debug.showWireframe) {
      this.renderWireframe(geom);
    }
    if (SPEC.debug.showNormals) {
      this.renderNormals(geom);
    }
    if (SPEC.layers.spine) {
      this.renderSpine();
    }

    pop();
  }

  /**
   * 繪製動態翅膀與後肢
   */
  renderWingsAndAppendages(plateColor, flapPhase) {
    push();
    const flapAngle = Math.sin(flapPhase) * 0.65;
    fill(plateColor);
    noStroke();

    // 左前翅 (+Z)
    push();
    translate(0, SPEC.body.wingRootOffsetY, SPEC.body.wingRootOffsetX);
    rotateX(-flapAngle);
    rotateY(-0.15);
    triangle(
      0, 0, 0,
      -SPEC.body.foreWingLen * 0.6, 0, SPEC.body.foreWingWidth,
      -SPEC.body.foreWingLen, 0, 0
    );
    pop();

    // 右前翅 (-Z)
    push();
    translate(0, SPEC.body.wingRootOffsetY, -SPEC.body.wingRootOffsetX);
    rotateX(flapAngle);
    rotateY(0.15);
    triangle(
      0, 0, 0,
      -SPEC.body.foreWingLen * 0.6, 0, -SPEC.body.foreWingWidth,
      -SPEC.body.foreWingLen, 0, 0
    );
    pop();

    pop();
  }

  /**
   * Debug：繪製幾何線框 (Wireframe)
   */
  renderWireframe(geom) {
    push();
    stroke(SPEC.debug.axesColorZ);
    strokeWeight(1);
    noFill();

    for (let f = 0; f < geom.faces.length; f++) {
      const face = geom.faces[f];
      const v0 = geom.vertices[face[0]];
      const v1 = geom.vertices[face[1]];
      const v2 = geom.vertices[face[2]];

      line(v0.x, v0.y, v0.z, v1.x, v1.y, v1.z);
      line(v1.x, v1.y, v1.z, v2.x, v2.y, v2.z);
      line(v2.x, v2.y, v2.z, v0.x, v0.y, v0.z);
    }
    pop();
  }

  /**
   * Debug：繪製頂點法線 (Normals)
   */
  renderNormals(geom) {
    push();
    stroke(SPEC.debug.normalColor);
    strokeWeight(1);

    const normalLen = SPEC.debug.normalLength;
    // 依步進採樣繪製，避免畫面過密
    for (let i = 0; i < geom.vertices.length; i += 3) {
      const v = geom.vertices[i];
      const n = geom.vertexNormals[i];
      if (v && n) {
        line(
          v.x, v.y, v.z,
          v.x + n.x * normalLen, v.y + n.y * normalLen, v.z + n.z * normalLen
        );
      }
    }
    pop();
  }

  /**
   * 預建脊線控制點小球幾何（僅建構一次，以 model() 重複繪製）
   * @returns {p5.Geometry}
   */
  _getSpineCtlSphere() {
    if (this._spineCtlGeom) return this._spineCtlGeom;

    const r = SPEC.debug.spineCtlRadius;
    const lon = SPEC.debug.spineCtlLon;
    const lat = SPEC.debug.spineCtlLat;

    const g = new p5.Geometry();
    for (let i = 0; i <= lat; i++) {
      const theta = (i / lat) * Math.PI; // 0 (天頂) ~ π (地底)
      const y = Math.cos(theta);
      const s = Math.sin(theta);
      for (let j = 0; j < lon; j++) {
        const phi = (j / lon) * TWO_PI;
        g.vertices.push(createVector(r * s * Math.cos(phi), r * y, r * s * Math.sin(phi)));
        g.uvs.push([j / lon, i / lat]);
      }
    }
    for (let i = 0; i < lat; i++) {
      for (let j = 0; j < lon; j++) {
        const jn = (j + 1) % lon;
        const a = i * lon + j;
        const b = i * lon + jn;
        const c = (i + 1) * lon + j;
        const d = (i + 1) * lon + jn;
        g.faces.push([a, c, d], [a, d, b]);
      }
    }
    g.computeNormals();

    this._spineCtlGeom = g;
    return g;
  }

  /**
   * Debug：繪製金黃色 3D 脊線 (Spine Line) 與控制點
   * 效能修正：控制點改用單一預建小球以 model() 繪製（不每幀呼叫 sphere()）
   */
  renderSpine() {
    push();
    // 繪製平滑樣條曲線
    stroke(SPEC.debug.spineColor);
    strokeWeight(SPEC.debug.spineWeight);
    noFill();

    beginShape();
    for (let i = 0; i < this.spineSamplePoints.length; i++) {
      const pt = this.spineSamplePoints[i];
      vertex(pt.x, pt.y, pt.z);
    }
    endShape();

    // 繪製 6 個 Catmull-Rom 控制點（預建小球 + model()）
    fill(SPEC.debug.spineColor);
    noStroke();
    const ctlSphere = this._getSpineCtlSphere();
    for (let i = 0; i < this.spineControlPoints.length; i++) {
      const cp = this.spineControlPoints[i];
      push();
      translate(cp.x, cp.y, cp.z);
      model(ctlSphere);
      pop();
    }
    pop();
  }
}

// ═════════════════════════════════════════════════════════════════════
//  Stage 2：SpeciesGeometry — 新物種外貌（程序化解剖幾何）
//  · 所有尺寸讀自 SPEC.anatomy；本類別只寫結構（怎麼組），不寫數字（多大）
//  · 部件以「放樣 (loft)」統一建模：路徑 path(t) + 超橢圓截面 section(t) + 位移 disp
//  · 一隻蜂蝗 = 2 個 p5.Geometry：torso（頭胸腹足口器結晶，1 次 draw call）
//                                 wings（四片翅，拍翅在 vertex shader，1 次 draw call）
//  · 頂點色是資料通道（不是顏色）：
//      r = 材質 ID (id + 0.5) / SPECIES_MAT.count
//      g = 部件參數（甲片隨機色調 / 翅膀編號 / 足編號）
//      b = 甲片後緣 rim（0..1）或脈動相位
//      a = 1
//    uv：殼體 = (全身弧長 u, |θ|/π)；附肢 = (局部 t, |θ|/π)；翅 = (翅展 s, 弦向 c)
//    |θ| 讓所有紋理自動左右鏡像對稱（Haeckel 式對稱）
// ═════════════════════════════════════════════════════════════════════

const SPECIES_MAT = {
  carapace: 0, membrane: 1, eye: 2, glow: 3, crystal: 4, limb: 5, metal: 6, wing: 7,
  gold: 8, hair: 9,
  count: 10
};

// vertexColor.a：1 = 非腿部；腿部 = base + slot × step（slot = 腿對 k × 2 + 右側?1:0，0..5）
// vertex shader 依此把整條腿繞基節做剛體旋轉 → CRAWL 三腳架步態（GPU 蒙皮，不重建幾何）
const SPECIES_LEG = { base: 0.05, step: 0.07, max: 0.5, segFemur: 0.25, segTibia: 0.5, segTarsus: 0.75 };
// vertexColor.g 的部件碼（limb 材質內）
const SPECIES_G = { proboscis: 0.75, ovipositor: 0.7, tendril: 0.28 };   // tendril：口下觸鬚（b 通道 = 擺動相位）
// STAGE13 part id packed in uv.y (body parts use uv.y in [0,1]; >= 2 marks a part)
const SPECIES_UV = { cilia: 2.0 };
// vertexColor.a = 0.8：蠍尾（shader 內繞尾基旋轉 → 螫刺動作）；非腿非尾 = 1
const SPECIES_TAIL = { a: 0.8, tol: 0.05, div: 8, joints: 8 };   // g = (節編號 + 0.5) / div

// 小型 3D 向量工具（陣列 [x,y,z]，建模期大量使用，避免 p5.Vector 配置成本）
const V3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
  lerp: (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
  of: (o) => [o.x, o.y, o.z],
  // 二次貝茲
  bez2: (a, c, b, t) => {
    const u = 1 - t;
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0],
            u * u * a[1] + 2 * u * t * c[1] + t * t * b[1],
            u * u * a[2] + 2 * u * t * c[2] + t * t * b[2]];
  }
};

class SpeciesGeometry {
  constructor() {
    this.A = SPEC.anatomy;
    this.cache = new Map();     // key = variant|lod|pose → torso geometry
    this.wingCache = new Map(); // key = lod → wings geometry
    this.stats = {};
  }

  /** 參數變更後清空所有快取（下一幀自動重建） */
  invalidate() {
    this.cache.clear();
    this.wingCache.clear();
    this.stats = {};
  }

  /** 取得軀幹幾何（快取） */
  getTorso(variant, lod, pose) {
    const key = `${variant}|${lod}|${pose}`;
    let g = this.cache.get(key);
    if (!g) {
      g = this._buildTorso(variant, lod, pose);
      this.cache.set(key, g);
      this.stats[`torso ${key}`] = { verts: g.vertices.length, faces: g.faces.length };
    }
    return g;
  }

  /** 取得四翅幾何（全族群共用，依 LOD 快取） */
  getWings(lod) {
    let g = this.wingCache.get(lod);
    if (!g) {
      g = this._buildWings(lod);
      this.wingCache.set(lod, g);
      this.stats[`wings ${lod}`] = { verts: g.vertices.length, faces: g.faces.length };
    }
    return g;
  }

  // ── 基礎工具 ──────────────────────────────────────────────────────

  _rng(seed) {
    let s = (Math.imul((seed | 0) + 1, 2654435761) ^ 0x9e3779b9) >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  _hash(a, b) {
    let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /** 平滑 1D value noise，回傳 -1..1（甲片後緣擾動用） */
  _vnoise(x) {
    const i = Math.floor(x);
    const f = x - i;
    const u = f * f * (3 - 2 * f);
    return (this._hash(i, 913) * (1 - u) + this._hash(i + 1, 913) * u) * 2 - 1;
  }

  /** 口器軸向（供 shader 套筒式伸縮）：依姿態回傳 {dir, len} */
  probAxis(pose) {
    const PB = this.A.proboscis;
    const a = V3.of(PB.base);
    const b = V3.of(pose === 'crawl' ? PB.feedTip : PB.foldTip);
    const d = V3.sub(b, a);
    return { dir: V3.norm(d), len: V3.len(d) };
  }

  // ── Stage 6：金冠冕、人面、獅子牙、長髮、蠍尾 ─────────────────────────

  /** 冠冕圈帶上一點：phi = 0 為正前方；h ∈ [0,1] 為圈帶高度比例；out 為向外偏移 */
  _crownPoint(phi, h, out = 0) {
    const C = this.A.crown;
    const tilt = C.tiltDeg * Math.PI / 180;
    const x = C.rx + out;
    const z = C.rz + out;
    const lx = Math.cos(phi) * x;
    const lz = Math.sin(phi) * z;
    const y = C.y + h * C.bandH - Math.sin(tilt) * lx;   // 前傾：前方較低
    return [C.x + lx, y, lz];
  }

  _buildCrown(mb, lod) {
    const C = this.A.crown;
    const sides = lod === 'high' ? C.sides : Math.round(C.sides / 2);
    const col = [this._mat(SPECIES_MAT.gold), 0.5, 0, 1];
    const uv = [this._bodyU(C.x), 0];
    const ring = (h, out) => {
      const pts = [];
      for (let k = 0; k < sides; k++) pts.push(this._crownPoint((2 * Math.PI * k) / sides, h, out));
      return pts;
    };
    // 圈帶：內下、外下、外上、內上 四圈 → 有厚度的金屬帶
    const rings = [ring(0, -C.bandT), ring(0, 0), ring(1, 0), ring(1, -C.bandT)];
    const ctr = [C.x, C.y + C.bandH * 0.5, 0];
    for (let r = 0; r < 4; r++) {
      const A0 = rings[r];
      const A1 = rings[(r + 1) % 4];
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        // 內側面法線朝內：以 center 反向判定
        const inward = r === 3;
        const ref = inward ? V3.add(ctr, V3.mul(V3.sub(A0[k], ctr), 2)) : ctr;
        this._flatTriOut(mb, A0[k], A0[kn], A1[kn], ref, col, uv);
        this._flatTriOut(mb, A0[k], A1[kn], A1[k], ref, col, uv);
      }
    }
    // 尖角：前高後低的扁平金字塔
    for (let i = 0; i < C.points; i++) {
      const phi = (2 * Math.PI * i) / C.points;
      const k = (1 - Math.cos(phi)) * 0.5;                 // 0 = 正前、1 = 正後
      const ph = C.pointH[0] + (C.pointH[1] - C.pointH[0]) * k;
      const dphi = C.pointW / ((C.rx + C.rz) * 0.5);
      const bl = this._crownPoint(phi - dphi, 1, 0);
      const br = this._crownPoint(phi + dphi, 1, 0);
      const bli = this._crownPoint(phi - dphi, 1, -C.bandT);
      const bri = this._crownPoint(phi + dphi, 1, -C.bandT);
      const mid = this._crownPoint(phi, 1, -C.bandT * 0.5);
      const tip = [mid[0], mid[1] + ph, mid[2]];
      const c0 = [mid[0], mid[1] + ph * 0.3, mid[2]];
      this._flatTriOut(mb, bl, br, tip, this._crownPoint(phi, 1, -C.bandT * 3), col, uv);
      this._flatTriOut(mb, bli, bri, tip, this._crownPoint(phi, 1, C.bandT * 3), col, uv);
      this._flatTriOut(mb, bl, bli, tip, c0.map((v, j) => v + (br[j] - bl[j]) * 2), col, uv);
      this._flatTriOut(mb, br, bri, tip, c0.map((v, j) => v - (br[j] - bl[j]) * 2), col, uv);
    }
  }

  /** 表格餘弦插值：table = [[Y, v], ...]，Y 由大到小 */
  _interpTable(table, Y) {
    if (Y >= table[0][0]) return table[0][1];
    for (let i = 0; i < table.length - 1; i++) {
      const [y0, v0] = table[i];
      const [y1, v1] = table[i + 1];
      if (Y <= y0 && Y >= y1) {
        const t = (y0 - Y) / (y0 - y1);
        return v0 + (v1 - v0) * (1 - Math.cos(Math.PI * t)) * 0.5;
      }
    }
    return table[table.length - 1][1];
  }

  /** 人臉外輪廓半寬 (cm)：Y = 正規化高度（+1 髮際、−1 下巴） */
  _faceHalfW(Y) {
    const F = this.A.face;
    return this._interpTable(F.outline, Y) * F.halfW;
  }

  /**
   * 人臉深度：Y 正規化高度、z (cm) → 往 +X 凸出量；在輪廓外回傳 null
   * 依人類面部比例：三停、五眼、鼻寬 = 內眼角距、嘴寬 = 兩瞳距
   */
  _faceDepth(Y, z) {
    const F = this.A.face;
    const W = this._faceHalfW(Y);
    const S = z / W;
    if (Math.abs(S) > 1.0001) return null;
    const g = (v) => Math.exp(-v * v);
    const sm = (e0, e1, v) => this._smooth(e0, e1, v);
    const H = F.halfH;
    const az = Math.abs(z);
    // 側面輪廓（中線）＋ 橫向弧度 − 外緣陷回頭殼
    let d = this._interpTable(F.profile, Y) - F.wrap * (1 - Math.cos(S * Math.PI * 0.5));
    d -= F.sink * sm(0.72, 1, Math.abs(S));
    // 眉骨
    d += F.brow * g((Y - F.browY) * H / 1.1) * sm(0.95, 0.5, Math.abs(S));
    // 眼窩（五眼：眼中心在 ±0.4 半寬）
    const ez = F.eyeZ * F.halfW;
    d -= F.socket * g((Y - F.eyeY) * H / 1.7) * g((az - ez) / 2.1);
    // 鼻：鼻根 → 鼻頭，寬度漸增；鼻頭下方內收
    const tn = Math.min(1, Math.max(0, (F.noseTopY - Y) / (F.noseTopY - F.noseTipY)));
    const nw = F.noseW * F.halfW * (0.45 + 0.55 * tn);
    const ridge = F.nose * (0.25 + 0.75 * Math.pow(tn, 1.3));
    d += ridge * g(z / nw) * sm(F.noseTipY - 0.1, F.noseTipY + 0.02, Y) * sm(F.noseTopY + 0.08, F.noseTopY - 0.02, Y);
    // 上眼瞼：眼窩上緣的皮膚皺褶
    d += F.lid * g((Y - (F.eyeY + 0.075)) * H / 0.5) * g((az - ez) / 1.5);
    // 鼻翼（鼻寬 ≈ 內眼角距）＋ 鼻翼溝
    const alarZ = F.noseW * F.halfW * 0.95;
    d += F.alar * g((Y - F.alarY) * H / 0.9) * g((az - alarZ) / 0.9);
    d -= F.alarGroove * g((Y - F.alarY) * H / 1.1) * g((az - alarZ - 1.2) / 0.45);
    // 法令紋：鼻翼外側 → 嘴角的斜溝
    const tf = Math.min(1, Math.max(0, (F.alarY - Y) / (F.alarY - F.mouthY)));
    const foldZ = alarZ + 1.2 + tf * (F.mouthW * F.halfW * 1.1 - alarZ - 1.2);
    d -= F.fold * g((az - foldZ) / 0.6) * sm(F.alarY + 0.05, F.alarY - 0.05, Y) * sm(F.mouthY - 0.12, F.mouthY, Y);
    // 太陽穴凹陷
    d -= F.temple * g((Y - 0.4) * H / 2.4) * g((Math.abs(S) - 0.82) / 0.12);
    // 下顎骨稜線：沿下半部外輪廓
    d += F.jaw * g((Math.abs(S) - 0.8) / 0.1) * sm(-0.15, -0.45, Y) * sm(-1.0, -0.85, Y);
    // 顴骨
    d += F.cheek * g((Y - F.cheekY) * H / 2.2) * g((az - F.cheekZ * F.halfW) / 1.8);
    // 人中（淺溝）
    d -= F.philtrum * g(z / 0.55) * g((Y - (F.mouthY + 0.13)) * H / 0.9);
    // 嘴（嘴寬 ≈ 兩瞳距）
    const mw = F.mouthW * F.halfW;
    const inMouth = sm(mw * 1.15, mw * 0.55, az);
    d += F.lipUp * g((Y - (F.mouthY + 0.045)) * H / 0.45) * inMouth;
    d += F.lipLow * g((Y - (F.mouthY - 0.06)) * H / 0.55) * inMouth;
    d -= F.groove * g((Y - F.mouthY) * H / 0.22) * inMouth;
    // 下巴
    d += F.chin * g((Y - F.chinY) * H / 1.4) * g(z / 3.0);
    // Stage 13 崎嶇化：一側臉頰腫脹下垂 ＋ 斜貫全臉的癒合疤痕（每個變體位置不同）
    const FI = this._irr && this._irr.face;
    if (FI) {
      const IF = this.A.irregular.face;
      d += IF.swell * g((Y - FI.swellY) * H / 4.0) * g((z - FI.side * 0.55 * F.halfW) / 3.2);
      const sd = (Y * H - (FI.scarA * z + FI.scarB * H)) / Math.sqrt(1 + FI.scarA * FI.scarA);
      d += IF.scar * (0.45 * g(sd / 1.3) - g(sd / 0.35));
    }
    return d;
  }

  /** 人臉表面點（模型座標 y、z → x） */
  _facePoint(y, z) {
    const F = this.A.face;
    const d = this._faceDepth((y - F.cy) / F.halfH, z);
    return d === null ? null : [F.x0 + d, y, z];
  }

  _buildFace(mb, lod) {
    const F = this.A.face;
    const [nr, nc] = lod === 'high' ? F.grid : F.gridMid;
    const matR = this._mat(SPECIES_MAT.carapace);
    const base = mb.vertices.length;
    for (let i = 0; i <= nr; i++) {
      const Y = 1 - (2 * i) / nr;
      const W = this._faceHalfW(Y);
      for (let j = 0; j <= nc; j++) {
        const S = -1 + (2 * j) / nc;
        const z = S * W * 0.9999;
        const d = this._faceDepth(Y, z);
        const p = [F.x0 + d, F.cy + Y * F.halfH, z];
        // 紋理座標依臉的高度與寬度展開（不用深度 x → 避免斑點沿等深線排成一圈圈）
        // uv.y 落在背中線紋（< 0.055）與背側暗帶（> 0.17）之間 → 只有殼甲底色與斑點，沒有條紋
        const FU = this.A.face;
        const uvx = this._bodyU(FU.x0) - (p[1] - FU.cy) / (this.A.head.xFront - this.A.abdomen.xBack);
        const uvy = FU.uvY + FU.uvYSpan * Math.abs(z) / FU.halfW;
        mb.addVertex(createVector(p[0], p[1], p[2]), null, [uvx, uvy], [matR, 0.62, 0, 1]);
      }
    }
    const id = (i, j) => base + i * (nc + 1) + j;
    const tris = [];
    for (let i = 0; i < nr; i++) {
      for (let j = 0; j < nc; j++) {
        tris.push([id(i, j), id(i + 1, j), id(i + 1, j + 1)]);
        tris.push([id(i, j), id(i + 1, j + 1), id(i, j + 1)]);
      }
    }
    // 繞序：臉中央的面法線應朝 +X
    const t0 = tris[(Math.floor(nr / 2) * nc + Math.floor(nc / 2)) * 2];
    const v0 = mb.vertices[t0[0]];
    const v1 = mb.vertices[t0[1]];
    const v2 = mb.vertices[t0[2]];
    const nx = (v1.y - v0.y) * (v2.z - v0.z) - (v1.z - v0.z) * (v2.y - v0.y);
    const flip = nx < 0;
    for (const t of tris) flip ? mb.addTri(t[0], t[2], t[1]) : mb.addTri(t[0], t[1], t[2]);
  }

  /** 人眼：嵌在眼窩，前極微凸；shader 依 uv.x 畫虹膜與瞳孔（群居時虹膜發紅光） */
  _buildHumanEyes(mb, lod) {
    const F = this.A.face;
    const HE = this.A.humanEyes;
    const y = F.cy + F.eyeY * F.halfH;
    for (const side of [1, -1]) {
      const z = side * F.eyeZ * F.halfW;
      const sp = this._facePoint(y, z);
      if (!sp) continue;
      // 眼球前緣對齊「沒有眼窩時的皮膚高度」再內縮 inset → 眼球與眼窩邊緣交錯成杏仁形眼裂
      const front = sp[0] + F.socket - HE.inset;
      const cx = front - HE.r[0];
      this._ellipsoid(mb, [cx, y, z], HE.r,
        { rings: lod === 'high' ? 14 : 8, sides: lod === 'high' ? 20 : 10, mat: SPECIES_MAT.eye, data: () => [0.9, 0] });
    }
  }

  _buildTeeth(mb, L) {
    const F = this.A.face;
    const T = this.A.teeth;
    const M = SPECIES_MAT;
    const yM = F.cy + F.mouthY * F.halfH;
    const tooth = (z, up, len, r) => {
      const y0 = up ? yM + 0.35 : yM - 0.35;
      const sp = this._facePoint(y0, z) || [F.x0, y0, z];
      const b = [sp[0] - 0.5, y0, z];
      const dir = up ? -1 : 1;                                      // 上排向下、下排向上
      const tip = [b[0] - T.curve * len + 0.6, y0 + dir * len, z * 0.97];
      const ctrl = [b[0] + 0.7, y0 + dir * len * 0.55, z];
      this._tube(mb, (t) => V3.bez2(b, ctrl, tip, t), (t) => r * (1 - 0.92 * Math.pow(t, 0.8)),
        { rings: T.rings, sides: Math.max(4, L.limbSides - 2), mat: M.crystal, data: () => [0.95, 0],
          uv: () => [this._bodyU(b[0]), 0] });
    };
    for (const s of [1, -1]) {
      tooth(T.canineUp.z * s, true, T.canineUp.len, T.canineUp.r);       // 上犬齒（獅牙）
      tooth(T.canineLow.z * s, false, T.canineLow.len, T.canineLow.r);   // 下犬齒
    }
    for (let i = 0; i < T.incisors; i++) {
      const z = -T.incisorSpan + (2 * T.incisorSpan * i) / Math.max(1, T.incisors - 1);
      tooth(z, true, T.incisorLen, T.incisorR);
    }
  }

  /** 身體上表面高度（模型座標）：取頭、前胸背板、胸、腹在 (x, |z|) 處最高者 */
  _bodyTopAt(x, z, vScale) {
    const A = this.A;
    const az = Math.abs(z);
    let best = -Infinity;
    const sec = (cy, hd, w, n) => {
      if (az >= w) return;
      best = Math.max(best, cy + hd * Math.pow(1 - Math.pow(az / w, n), 1 / n));
    };
    const H = A.head;
    if (x <= H.xFront && x >= H.xBack) {
      const t = (H.xFront - x) / (H.xFront - H.xBack);
      const f = Math.pow(Math.sin(Math.PI * Math.pow(t, H.frontPow)), H.shapePow);
      sec(-H.drop * (1 - t) * (1 - t), H.heightD * f, H.width * 0.5 * f, H.superN);
    }
    const P = A.pronotum;
    if (x <= P.xFront && x >= P.xBack) {
      const t = (P.xFront - x) / (P.xFront - P.xBack);
      const f = this._pronotumProfile(t) * vScale;
      sec(P.y, P.heightD * f, P.width * f, P.superN);
    }
    const T = A.thorax;
    if (x <= T.xFront && x >= T.xBack) {
      const t = (T.xFront - x) / (T.xFront - T.xBack);
      const f = this._thoraxProfile(t) * vScale;
      sec(T.y, T.heightD * f, T.width * f, T.superN);
    }
    const B = A.abdomen;
    if (x <= B.xFront && x >= B.xBack) {
      const s = (x - B.xFront) / (B.xBack - B.xFront);
      const f = this._abdProfile(s) * (1 + B.flare) * vScale;
      sec(this._abdY(s), B.maxHeightD * f, B.maxWidth * f, B.superN);
    }
    // 毒腺丘
    const G = P.gland;
    const gz = Math.abs(az - G.z) / G.rz;
    const gx = (x - G.x) / G.rx;
    if (gx * gx + gz * gz < 1) best = Math.max(best, G.y * vScale + G.ry * Math.sqrt(1 - gx * gx - gz * gz));
    return best;
  }

  _buildHair(mb, lod, variant, vScale) {
    const HR = this.A.hair;
    const n = lod === 'high' ? HR.strands : HR.strandsMid;
    const rings = lod === 'high' ? HR.rings : HR.ringsMid;
    const rnd = this._rng(variant * 991 + 17);
    const lerpN = (a, b, t) => a + (b - a) * t;
    for (let s = 0; s < n; s++) {
      const side = s % 2 === 0 ? 1 : -1;
      let rx = lerpN(HR.rootX[0], HR.rootX[1], rnd());
      const H = this.A.head;
      const hw = (x) => H.width * 0.5 * Math.pow(Math.sin(Math.PI * Math.pow((H.xFront - x) / (H.xFront - H.xBack), H.frontPow)), H.shapePow);
      // 髮根必須落在頭殼上：z 限制在該處頭寬 85% 內；頭殼太窄就往前移
      while (hw(rx) < HR.rootZ[0] + 1 && rx < H.xFront - 5) rx += 0.5;
      const rz = side * Math.min(lerpN(HR.rootZ[0], HR.rootZ[1], rnd()), hw(rx) * 0.85);
      const ry = this._bodyTopAt(rx, rz, vScale) - 0.3;
      if (!isFinite(ry)) continue;
      const len = lerpN(HR.length[0], HR.length[1], rnd());
      const ph = rnd() * Math.PI * 2;
      const layer = rnd() * HR.layers;
      const pts = [];
      const N = 24;
      for (let k = 0; k <= N; k++) {
        const t = k / N;
        const x = rx - len * t;
        let z = rz + side * HR.spread * len * 0.1 * Math.pow(t, 1.5) + HR.waveAmp * Math.sin(HR.waves * 2 * Math.PI * t + ph) * t;
        z = Math.sign(z || side) * Math.min(Math.abs(z), HR.maxZ);
        if (x < HR.crestX) z = Math.sign(z) * Math.max(Math.abs(z), 3.4);   // 讓出背中線結晶脊
        let y = ry + 2.2 * Math.sin(Math.PI * Math.min(1, t * 2.5)) - HR.fall * len * 0.25 * t * t;
        const top = this._bodyTopAt(x, z, vScale);
        if (top > -Infinity) y = Math.max(y, top + HR.clearance + HR.radius + layer * Math.min(1, t * 3));
        y += HR.lift * t * t;                                              // 髮梢上飄
        pts.push([x, y, z]);
      }
      const at = (t) => {
        const f = t * N;
        const i = Math.min(N - 1, Math.floor(f));
        return V3.lerp(pts[i], pts[i + 1], f - i);
      };
      this._tube(mb, at, (t) => HR.radius + (HR.tipRadius - HR.radius) * t,
        { rings, sides: HR.sides, mat: SPECIES_MAT.hair, data: () => [rnd(), ph / (Math.PI * 2)] });
    }
  }

  _buildScorpionTail(mb, L, R, variant) {
    const TL = this.A.tail;
    const B = this.A.abdomen;
    const M = SPECIES_MAT;
    const deg = Math.PI / 180;
    const pivot = [B.xBack + 2.5, this._abdY(1) + 0.5, 0];
    this.tailPivot = pivot;
    this.tailJoints = [];                 // 各節基部關節（靜止姿態），供 shader 逐節旋轉
    const segG = (i) => (i + 0.5) / SPECIES_TAIL.div;
    const dirOf = (a) => [-Math.cos(a * deg), Math.sin(a * deg), 0];
    let p = pivot;
    const rings = R(TL.rings);
    const opts = (tint, extra = {}) => Object.assign({ rings, sides: Math.max(6, L.limbSides + 4), mat: M.carapace,
      alpha: SPECIES_TAIL.a, uv: (t, th, pos) => [this._bodyU(pos[0]), Math.abs(th) / Math.PI] }, extra);
    TL.angles.forEach((a, i) => {
      this.tailJoints.push(p);
      const d = dirOf(a);
      const q = V3.add(p, V3.mul(d, TL.lengths[i]));
      const r0 = TL.radii[i];
      const a0 = p;
      this._loft(mb, Object.assign(opts(i), {
        path: (t) => V3.lerp(a0, q, t),
        ref: [0, 0, 1],
        section: (t) => {
          const r = r0 * (0.8 + 0.2 * Math.sin(Math.PI * t)) * (1 + 0.1 * Math.pow(t, 4));
          return { w: r, hd: r, hv: r * 0.92, n: 2.2 };
        },
        data: (t) => [segG(i), Math.max(0, (t - 0.65) / 0.35)],
        capStart: true, capEnd: true
      }));
      p = V3.sub(q, V3.mul(d, TL.lengths[i] * 0.1));   // 下一節稍微插入上一節
    });
    // 毒囊
    this.tailJoints.push(p);
    const dT = dirOf(TL.telson.angle);
    const t1 = V3.add(p, V3.mul(dT, TL.telson.len));
    const tp0 = p;
    this._loft(mb, Object.assign(opts(0), {
      path: (t) => V3.lerp(tp0, t1, t),
      ref: [0, 0, 1],
      section: (t) => {
        const r = TL.telson.r * Math.pow(Math.sin(Math.PI * Math.min(0.98, 0.15 + 0.85 * t)), 0.6);
        return { w: r, hd: r, hv: r, n: 2 };
      },
      data: () => [segG(TL.angles.length), 0.4],
      capStart: true, capEnd: true
    }));
    // 毒鉤：從毒囊尖端沿原方向伸出後向下彎
    const h0 = V3.sub(t1, V3.mul(dT, 1.2));
    const h1 = V3.add(h0, V3.mul(dT, TL.hook.len * 0.7));
    const h2 = V3.add(V3.add(h0, V3.mul(dT, TL.hook.len * 0.55)), [0, -TL.hook.len * TL.hook.bend * 0.5, 0]);
    this.tailJoints.push(h0);
    this._tube(mb, (t) => V3.bez2(h0, h1, h2, t), (t) => TL.hook.r * (1 - 0.95 * t),
      { rings: rings + 2, sides: Math.max(5, L.limbSides), mat: M.limb, alpha: SPECIES_TAIL.a,
        data: () => [segG(TL.angles.length + 1), 0] });
    this.tailTip = h2;
    while (this.tailJoints.length < SPECIES_TAIL.joints) this.tailJoints.push(h0);
  }

  /** CPU 版逐節螫刺變換（與 shader 相同；測試／穿模檢查用） */
  applyTailStrike(v, seg, strike) {
    const rot = this.tailStrikeRotations();
    let x = v[0], y = v[1];
    for (let k = SPECIES_TAIL.joints - 1; k >= 0; k--) {
      if (k > seg) continue;
      const a = rot[k] * strike;
      const J = this.tailJoints[k];
      const rx = x - J[0], ry = y - J[1];
      x = J[0] + rx * Math.cos(a) - ry * Math.sin(a);
      y = J[1] + rx * Math.sin(a) + ry * Math.cos(a);
    }
    return [x, y, v[2]];
  }

  /** 螫刺時各關節的旋轉量（rad，強度 1）：讓每節方向從靜止角轉到 strikeTargetDeg；毒鉤不額外轉 */
  tailStrikeRotations() {
    const TL = this.A.tail;
    const deg = Math.PI / 180;
    const th = TL.angles.concat([TL.telson.angle]);
    const out = [];
    let prev = TL.strikeTargetDeg;
    for (let i = 0; i < th.length; i++) { out.push((th[i] - prev) * deg); prev = th[i]; }
    while (out.length < SPECIES_TAIL.joints) out.push(0);
    return out;
  }

  /** 遠景代理：單一橢球（翅膀另以平面繪製） */
  _buildProxy(vScale) {
    const A = this.A;
    const P = A.proxy;
    const mb = new MeshBuilder();
    const cx = (A.head.xFront + A.abdomen.xBack) * 0.5;
    const rx = (A.head.xFront - A.abdomen.xBack) * 0.5;
    this._ellipsoid(mb, [cx, P.yOffset, 0], [rx, P.ry * vScale, P.rz * vScale], {
      rings: P.rings, sides: A.lod.low.sides, mat: SPECIES_MAT.carapace,
      data: () => [0.5, 0],
      uv: (t, th, pos) => [this._bodyU(pos[0]), Math.abs(th) / Math.PI]
    });
    // 遠景誇張複眼：剪影層級就能看出「紅眼」（Codex：不靠文字辨識）
    const E = P.eye;
    for (const side of [1, -1]) {
      this._ellipsoid(mb, [E.x, E.y, E.z * side], [E.r, E.r, E.r * 0.8],
        { rings: E.rings, sides: E.sides, mat: SPECIES_MAT.eye, data: () => [0, 0] });
    }
    return mb.build();
  }

  /** 平面三角形（法線朝離 center 方向） */
  _flatTriOut(mb, p0, p1, p2, center, col, uv) {
    const n = V3.cross(V3.sub(p1, p0), V3.sub(p2, p0));
    const ctr = V3.mul(V3.add(V3.add(p0, p1), p2), 1 / 3);
    const i0 = mb.addVertex(createVector(p0[0], p0[1], p0[2]), null, uv, col);
    const i1 = mb.addVertex(createVector(p1[0], p1[1], p1[2]), null, uv, col);
    const i2 = mb.addVertex(createVector(p2[0], p2[1], p2[2]), null, uv, col);
    if (V3.dot(n, V3.sub(ctr, center)) >= 0) mb.addTri(i0, i1, i2); else mb.addTri(i0, i2, i1);
  }

  /** 鹽粒：背部隨機散佈的小八面體（集中在甲片後緣，平面著色） */
  _buildSaltGrains(mb, segs, variant, vScale) {
    const C = this.A.crystals;
    const rnd = this._rng(variant * 577 + 3);
    const rv = () => V3.norm([rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1]);
    for (let n = 0; n < C.grains; n++) {
      const i = Math.floor(rnd() * segs.length);
      const t = C.grainTFrom + (1 - C.grainTFrom) * 0.9 * rnd();
      const th = (rnd() * 2 - 1) * C.grainTheta * Math.PI;
      const sp = this._abdSurface(segs[i], t, th, vScale);
      const size = C.grainSize[0] + (C.grainSize[1] - C.grainSize[0]) * rnd();
      const ctr = V3.add(sp.pos, V3.mul(sp.dir, size * (0.5 - C.grainEmbed)));
      const a = rv();
      const b = V3.norm(V3.cross(a, rv()));
      const c = V3.cross(a, b);
      const ax = [V3.mul(a, size), V3.mul(b, size * (0.6 + 0.4 * rnd())), V3.mul(c, size * (0.5 + 0.5 * rnd()))];
      const col = [this._mat(SPECIES_MAT.crystal), rnd(), 0, 1];
      const uv = [this._bodyU(ctr[0]), 0];
      for (const sa of [1, -1]) for (const sb of [1, -1]) for (const sc of [1, -1]) {
        this._flatTriOut(mb,
          V3.add(ctr, V3.mul(ax[0], sa)), V3.add(ctr, V3.mul(ax[1], sb)), V3.add(ctr, V3.mul(ax[2], sc)),
          ctr, col, uv);
      }
    }
  }

  /** 表面小圓盤（氣孔、透鏡核心）：沿 dir 的扁圓柱 */
  _disc(mb, pos, dir, radius, thickness, lift, taper, sides, mat, data) {
    const a = V3.sub(pos, V3.mul(dir, thickness));
    const b = V3.add(pos, V3.mul(dir, lift));
    const u = this._bodyU(pos[0]);
    this._tube(mb, (t) => V3.lerp(a, b, t), (t) => radius * (1 - taper * t),
      { rings: 2, sides, mat, data, uv: () => [u, 0.6] });
  }

  _smooth(e0, e1, x) {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }

  _mat(id) {
    return (id + 0.5) / SPECIES_MAT.count;
  }

  /** 全身弧長座標 u：頭尖 0 → 腹末 1（供殼體紋理以 cm 取樣） */
  _bodyU(x) {
    const A = this.A;
    return (A.head.xFront - x) / (A.head.xFront - A.abdomen.xBack);
  }

  /**
   * 疣粒場（海蟾蜍皮膚）：抖動格點上的高斯丘取最大值，回傳 0..1
   * a, b 為表面 cm 座標（b 用 |θ| × 半徑 → 左右鏡像對稱）
   */
  _wartField(a, b, seed) {
    const W = this.A.warts;
    const cell = W.cell;
    const ia = Math.floor(a / cell);
    const ib = Math.floor(b / cell);
    let best = 0;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const ca = ia + di;
        const cb = ib + dj;
        const h1 = this._hash(ca * 7 + seed, cb * 13);
        const h2 = this._hash(ca * 11, cb * 17 + seed);
        const h3 = this._hash(ca * 19 + seed, cb * 23 + seed);
        const pa = (ca + h1) * cell;
        const pb = (cb + h2) * cell;
        const r = cell * W.size * (0.6 + 0.8 * h3);
        const d2 = ((a - pa) * (a - pa) + (b - pb) * (b - pb)) / (r * r);
        const bump = Math.exp(-d2) * (0.5 + 0.5 * h3);
        if (bump > best) best = bump;
      }
    }
    return best;
  }

  /**
   * 通用放樣：沿路徑掃出超橢圓截面
   * @param {MeshBuilder} mb
   * @param {Object} o
   *   rings, sides, path(t)→[x,y,z], section(t)→{w,hd,hv,n},
   *   ref [x,y,z]（截面「上」參考向量）, mat（材質 ID）,
   *   data(t,θ)→[g,b], uv(t,θ,pos)→[u,v], disp(t,θ,pos,sec)→dr,
   *   capStart, capEnd（是否封口）, xform(pos)→pos（鏡像/傾斜）
   */
  _loft(mb, o) {
    const rings = Math.max(2, Math.round(o.rings));
    const sides = Math.max(3, Math.round(o.sides));
    const base = mb.vertices.length;
    const ref = o.ref || [0, 1, 0];
    const xf = o.xform || ((p) => p);
    const matR = this._mat(o.mat);
    const alpha = o.alpha !== undefined ? o.alpha : 1;
    const eps = 1e-3;
    const centers = [];
    const tangents = [];

    for (let i = 0; i < rings; i++) {
      const t = i / (rings - 1);
      const p = o.path(t);
      const pa = o.path(Math.max(0, t - eps));
      const pb = o.path(Math.min(1, t + eps));
      const T = V3.norm(V3.sub(pb, pa));
      let R = V3.cross(T, ref);
      if (V3.len(R) < 1e-4) R = V3.cross(T, [1, 0, 0]);
      R = V3.norm(R);
      const U = V3.norm(V3.cross(R, T));
      const sec = o.section(t);
      // 半徑下限：避免兩端收尖成同一點產生退化三角形
      const minR = this.A.minRadius;
      sec.w = Math.max(minR, sec.w);
      sec.hd = Math.max(minR, sec.hd);
      sec.hv = Math.max(minR, sec.hv);
      const invN = 2 / sec.n;
      centers.push(xf(p));
      tangents.push(T);

      for (let j = 0; j < sides; j++) {
        const th = -Math.PI + (2 * Math.PI * j) / sides;
        const c = Math.cos(th);
        const s = Math.sin(th);
        const h = c >= 0 ? sec.hd : sec.hv;
        const ly = h * Math.sign(c) * Math.pow(Math.abs(c), invN);
        const lz = sec.w * Math.sign(s) * Math.pow(Math.abs(s), invN);
        let pos = V3.add(p, V3.add(V3.mul(U, ly), V3.mul(R, lz)));
        if (o.disp) {
          const dr = o.disp(t, th, pos, sec);
          if (dr !== 0) {
            const dir = V3.norm(V3.add(V3.mul(U, c), V3.mul(R, s)));
            pos = V3.add(pos, V3.mul(dir, dr));
          }
        }
        const uv = o.uv ? o.uv(t, th, pos) : [t, Math.abs(th) / Math.PI];
        const d = o.data ? o.data(t, th) : [0, 0];
        const wp = xf(pos);
        mb.addVertex(createVector(wp[0], wp[1], wp[2]), null, uv, [matR, d[0], d[1], alpha]);
      }
    }

    // 決定繞序：以中段第一個四邊形的面法線與「離心方向」比對，確保法線朝外
    const mid = Math.max(0, Math.floor(rings / 2) - 1);
    const vA = mb.vertices[base + mid * sides];
    const vC = mb.vertices[base + (mid + 1) * sides];
    const vD = mb.vertices[base + (mid + 1) * sides + 1];
    const e1 = [vC.x - vA.x, vC.y - vA.y, vC.z - vA.z];
    const e2 = [vD.x - vA.x, vD.y - vA.y, vD.z - vA.z];
    const fn = V3.cross(e1, e2);
    const out = V3.sub([vA.x, vA.y, vA.z], centers[mid]);
    const flip = V3.dot(fn, out) < 0;
    const tri = (a, b, c) => (flip ? mb.addTri(a, c, b) : mb.addTri(a, b, c));

    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const jn = (j + 1) % sides;
        const a = base + i * sides + j;
        const b = base + i * sides + jn;
        const c = base + (i + 1) * sides + j;
        const d = base + (i + 1) * sides + jn;
        tri(a, c, d);
        tri(a, d, b);
      }
    }

    // 封口（三角扇）：與側面同一繞序規則，起點反向
    const cap = (ringIdx, center, uvc) => {
      const ci = mb.vertices.length;
      mb.addVertex(createVector(center[0], center[1], center[2]), null, uvc, [matR, 0, 0, alpha]);
      for (let j = 0; j < sides; j++) {
        const jn = (j + 1) % sides;
        const a = base + ringIdx * sides + j;
        const b = base + ringIdx * sides + jn;
        if (ringIdx === 0) tri(ci, a, b); else tri(ci, b, a);
      }
    };
    if (o.capStart) cap(0, centers[0], o.uv ? o.uv(0, 0, centers[0]) : [0, 0]);
    if (o.capEnd) cap(rings - 1, centers[rings - 1], o.uv ? o.uv(1, 0, centers[rings - 1]) : [1, 0]);
  }

  /** 橢球（沿 X 軸放樣），可傾斜與鏡像 */
  _ellipsoid(mb, c, r, opts) {
    const side = opts.side || 1;
    const tilt = (opts.tiltDeg || 0) * Math.PI / 180;
    const ct = Math.cos(tilt * side);
    const st = Math.sin(tilt * side);
    // 繞 X 軸（以中心）傾斜
    const xform = (p) => {
      const y = p[1] - c[1];
      const z = p[2] - c[2];
      return [p[0], c[1] + y * ct - z * st, c[2] + y * st + z * ct];
    };
    this._loft(mb, {
      rings: opts.rings, sides: opts.sides, mat: opts.mat,
      path: (t) => [c[0] + r[0] * (1 - 2 * t), c[1], c[2]],
      section: (t) => {
        const k = Math.sqrt(Math.max(0, 1 - (2 * t - 1) * (2 * t - 1)));
        return { w: r[2] * k, hd: r[1] * k, hv: r[1] * k, n: 2 };
      },
      data: opts.data, uv: opts.uv, disp: opts.disp,
      capStart: true, capEnd: true, xform
    });
  }

  /** 錐形管（兩點或貝茲曲線，半徑由 rFn(t) 給定） */
  _tube(mb, path, rFn, opts) {
    const a = path(0);
    const b = path(1);
    const dir = V3.norm(V3.sub(b, a));
    const ref = Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    this._loft(mb, {
      rings: opts.rings, sides: opts.sides, mat: opts.mat, ref,
      path,
      section: (t) => { const r = rFn(t); return { w: r, hd: r, hv: r, n: 2 }; },
      data: opts.data, uv: opts.uv, alpha: opts.alpha,
      capStart: true, capEnd: true
    });
  }

  /** 六角柱結晶（平面著色：每面獨立頂點） */
  _crystal(mb, base, dir, len, radius, gTint) {
    const uvU = this._bodyU(base[0]);
    const C = this.A.crystals;
    const sides = C.sides;
    const D = V3.norm(dir);
    let R = V3.cross(D, [0, 1, 0]);
    if (V3.len(R) < 1e-4) R = V3.cross(D, [1, 0, 0]);
    R = V3.norm(R);
    const U = V3.cross(R, D);
    const bodyLen = len * (1 - C.tipRatio);
    const ring = (h, r) => {
      const pts = [];
      for (let k = 0; k < sides; k++) {
        const a = (2 * Math.PI * k) / sides;
        pts.push(V3.add(V3.add(base, V3.mul(D, h)),
          V3.add(V3.mul(R, Math.cos(a) * r), V3.mul(U, Math.sin(a) * r))));
      }
      return pts;
    };
    const lo = ring(0, radius);
    const hi = ring(bodyLen, radius * 0.88);
    const tip = V3.add(base, V3.mul(D, len));
    const col = [this._mat(SPECIES_MAT.crystal), gTint, 0, 1];
    const add = (p, uv) => mb.addVertex(createVector(p[0], p[1], p[2]), null, uv, col);
    const triOut = (p0, p1, p2) => {
      // 依離軸方向決定繞序，確保面法線朝外
      const n = V3.cross(V3.sub(p1, p0), V3.sub(p2, p0));
      const ctr = V3.mul(V3.add(V3.add(p0, p1), p2), 1 / 3);
      const axisPt = V3.add(base, V3.mul(D, V3.dot(V3.sub(ctr, base), D)));
      const outward = V3.sub(ctr, axisPt);
      const i0 = add(p0, [uvU, 0]);
      const i1 = add(p1, [uvU, 0]);
      const i2 = add(p2, [uvU, 0]);
      if (V3.dot(n, outward) >= 0) mb.addTri(i0, i1, i2); else mb.addTri(i0, i2, i1);
    };
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      triOut(lo[k], lo[kn], hi[kn]);
      triOut(lo[k], hi[kn], hi[k]);
      triOut(hi[k], hi[kn], tip);
    }
  }

  // ── 身體表面查詢（供結晶、氣孔、嵌片定位） ────────────────────────

  /** 腹部總體半徑剖面 f(s)：前段膨大（儲血囊）→ 尾端收細 */
  _abdProfile(s) {
    const B = this.A.abdomen;
    if (s < B.bulgeAt) {
      const k = s / B.bulgeAt;
      return B.startRadius + (1 - B.startRadius) * Math.pow(Math.sin(Math.PI * 0.5 * k), 0.8);
    }
    const k = (s - B.bulgeAt) / (1 - B.bulgeAt);
    return B.endRadius + (1 - B.endRadius) * Math.pow(Math.cos(Math.PI * 0.5 * k), 0.9);
  }

  _abdX(s) {
    const B = this.A.abdomen;
    return B.xFront + (B.xBack - B.xFront) * s;
  }

  _abdY(s) {
    const B = this.A.abdomen;
    return B.y - B.dip * s * s;
  }

  /** 腹部節段切分（等比遞減），回傳 [{s0, s1}] */
  _abdSegments() {
    const B = this.A.abdomen;
    const w = [];
    let sum = 0;
    for (let i = 0; i < B.segments; i++) {
      w.push(Math.pow(B.shrink, i));
      sum += w[i];
    }
    const out = [];
    let acc = 0;
    for (let i = 0; i < B.segments; i++) {
      const s0 = acc / sum;
      acc += w[i];
      out.push({ s0, s1: acc / sum });
    }
    return out;
  }

  /** 腹部表面點（含節段外翻）：回傳 {pos, dir} */
  _abdSurface(seg, t, th, vScale) {
    const B = this.A.abdomen;
    const span = seg.s1 - seg.s0;
    const sStart = seg.s0 - B.overlap * span;
    const s = sStart + (seg.s1 - sStart) * t;
    const f = this._abdProfile(Math.max(0, s)) * this._segFlare(t) * vScale * (seg.k || 1);
    const c = Math.cos(th);
    const sn = Math.sin(th);
    const invN = 2 / B.superN;
    const h = c >= 0 ? B.maxHeightD * f : B.maxHeightV * f;
    const ly = h * Math.sign(c) * Math.pow(Math.abs(c), invN);
    const lz = B.maxWidth * f * Math.sign(sn) * Math.pow(Math.abs(sn), invN);
    const dir = V3.norm([0, c, sn]);
    // Stage 13：節段錯位（dy、dz）＋ 隆塊沿法線位移（與網格一致 → 附加物貼合體表）
    const pos = [this._abdX(s), this._abdY(s) + ly + (seg.dy || 0), lz + (seg.dz || 0)];
    return { pos: V3.add(pos, V3.mul(dir, this._lumpAt(pos))), dir, s };
  }

  /** 節段縱向形狀：後緣外翻成唇，最後再向內收（封住不留破洞） */
  _segFlare(t) {
    const B = this.A.abdomen;
    const lipStart = 0.86;
    if (t < lipStart) return 1 + B.flare * Math.pow(t / lipStart, 3);
    const k = (t - lipStart) / (1 - lipStart);
    return (1 + B.flare) * (1 - 0.22 * k * k);
  }

  /** 某 x 位置的背中線高度（取各部件最高者），供結晶與嵌片落點 */
  _dorsalTopY(x, vScale) {
    const A = this.A;
    let best = -Infinity;
    const P = A.pronotum;
    if (x <= P.xFront && x >= P.xBack) {
      const t = (P.xFront - x) / (P.xFront - P.xBack);
      best = Math.max(best, P.y + P.heightD * this._pronotumProfile(t) * vScale);
    }
    const T = A.thorax;
    if (x <= T.xFront && x >= T.xBack) {
      const t = (T.xFront - x) / (T.xFront - T.xBack);
      best = Math.max(best, T.y + T.heightD * this._thoraxProfile(t) * vScale);
    }
    if (this._irr && best > -Infinity) best += this._lumpAt([x, best, 0]);
    return best;
  }

  _pronotumProfile(t) {
    const P = this.A.pronotum;
    const rise = Math.pow(Math.sin(Math.PI * 0.5 * Math.min(1, t / 0.3)), 0.6);
    const lipStart = 0.88;
    if (t < lipStart) return rise * (1 + P.flare * Math.pow(t / lipStart, 2));
    const k = (t - lipStart) / (1 - lipStart);
    return (1 + P.flare) * (1 - 0.3 * k * k);
  }

  _thoraxProfile(t) {
    const T = this.A.thorax;
    return 0.45 + 0.55 * Math.pow(Math.sin(Math.PI * t), T.shapePow);
  }

  // ── 軀幹組裝 ──────────────────────────────────────────────────────

  _buildTorso(variant, lod, pose) {
    const A = this.A;
    const L = A.lod[lod];
    const layers = A.layers;
    const rnd = this._rng(variant * 7919 + 13);
    const sides = L.sides;
    const R = (n) => Math.max(3, Math.round(n * L.ringMul));
    const wartsOn = L.warts && layers.warts;
    const vScale = 1 + (rnd() * 2 - 1) * 0.04;      // 變體體徑微差
    const wartSeed = variant * 101 + 7;
    const mb = new MeshBuilder();
    const M = SPECIES_MAT;
    const uvBody = (t, th, pos) => [this._bodyU(pos[0]), Math.abs(th) / Math.PI];
    this._irr = null;
    if (L.mode === 'proxy') return this._buildProxy(vScale);
    const irr = layers.irregular ? this._makeIrregular(variant, vScale) : null;

    // 1. 頭部膠囊
    const H = A.head;
    this._loft(mb, {
      rings: R(H.rings), sides, mat: M.carapace,
      path: (t) => [H.xFront + (H.xBack - H.xFront) * t, -H.drop * (1 - t) * (1 - t), 0],
      section: (t) => {
        const f = Math.pow(Math.sin(Math.PI * Math.pow(t, H.frontPow)), H.shapePow);
        return { w: H.width * 0.5 * f, hd: H.heightD * f, hv: H.heightV * f, n: H.superN };
      },
      uv: uvBody,
      data: () => [0.35, 0],
      disp: (wartsOn || irr) ? (t, th, pos, sec) => {
        // 隆塊只在頭殼後半（x < headMaxX），不碰人臉
        const dr = irr ? this._lumpAt(pos) * this._smooth(irr.headMaxX + 2, irr.headMaxX - 3, pos[0]) : 0;
        if (!wartsOn || Math.cos(th) < -0.2) return dr;
        const b = Math.abs(th) * (sec.w + sec.hd) * 0.5;
        return dr + this._wartField(pos[0], b, wartSeed) * A.warts.headHeight;
      } : null,
      capStart: true, capEnd: true
    });

    // 2. 複眼（一對）
    const E = A.eyes;
    for (const side of [1, -1]) {
      this._ellipsoid(mb, [E.center.x, E.center.y, E.center.z * side],
        [E.radius.x, E.radius.y, E.radius.z],
        { side, tiltDeg: E.tiltDeg, rings: R(E.rings), sides, mat: M.eye,
          data: () => [0.2, 0] });
    }

    // 3. 金冠冕（圈帶 + 尖角）＋ 單眼三枚 = 冠冕正面寶石（情緒色發光）
    const O = A.ocelli;
    const lowSides = Math.max(4, Math.round(sides / 3));
    if (layers.crown) this._buildCrown(mb, lod);
    const gems = layers.crown
      ? O.gemAngles.map((deg) => ({ deg }))
      : O.positions;
    gems.forEach((gm, idx) => {
      const sideList = (layers.crown ? gm.deg : gm.z) === 0 ? [1] : [1, -1];
      for (const side of sideList) {
        const g = layers.crown
          ? this._crownPoint(gm.deg * side * Math.PI / 180, 0.5, A.crown.bandT * 0.6)
          : [gm.x, gm.y, gm.z * side];
        this._ellipsoid(mb, g, [O.radius, O.radius, O.radius],
          { rings: 5, sides: lowSides, mat: M.glow, data: () => [1, idx * 0.3] });
      }
    });

    // 3b. 人面（男性輪廓浮雕）＋ 獅子牙
    if (layers.face) {
      this._buildFace(mb, lod);
      this._buildHumanEyes(mb, lod);
      if (layers.teeth) this._buildTeeth(mb, L);
    }

    // 4. 觸角（短而分節）與大顎
    const AN = A.antennae;
    for (const side of [1, -1]) {
      const b0 = [AN.base.x, AN.base.y, AN.base.z * side];
      const yaw = AN.yawDeg * Math.PI / 180;
      const pit = AN.pitchDeg * Math.PI / 180;
      const dir = [Math.cos(yaw) * Math.cos(pit), Math.sin(pit), Math.sin(yaw) * Math.cos(pit) * side];
      const tip = V3.add(b0, V3.mul(dir, AN.length));
      const ctrl = V3.add(V3.lerp(b0, tip, 0.5), [0, AN.length * AN.curve, 0]);
      this._tube(mb, (t) => V3.bez2(b0, ctrl, tip, t),
        (t) => AN.radius + (AN.tipRadius - AN.radius) * t,
        { rings: R(AN.rings), sides: L.limbSides, mat: M.limb, data: () => [0.5, 0] });
    }

    // 5. 刺吸口器（休息折收於胸下 / 爬行進食前伸）
    if (layers.proboscis) {
      const PB = A.proboscis;
      const p0 = V3.of(PB.base);
      const tip = V3.of(pose === 'crawl' ? PB.feedTip : PB.foldTip);
      // 直線針管：shader 依 uv.x（沿軸 t）沿軸向縮回 → 套筒式伸縮，不重建幾何
      this._tube(mb, (t) => V3.lerp(p0, tip, t),
        (t) => PB.radius + (PB.tipRadius - PB.radius) * Math.pow(t, 0.7),
        { rings: R(PB.rings), sides: L.limbSides, mat: M.limb, data: () => [SPECIES_G.proboscis, 0] });
    }

    // 6. 頸膜
    const N = A.neck;
    this._loft(mb, {
      rings: 4, sides, mat: M.membrane,
      path: (t) => [N.xFront + (N.xBack - N.xFront) * t, N.y, 0],
      section: () => ({ w: N.radius, hd: N.radius, hv: N.radius, n: 2 }),
      uv: uvBody, capStart: true, capEnd: true
    });

    // 7. 中後胸（飛行肌塊）
    const T = A.thorax;
    this._loft(mb, {
      rings: R(T.rings), sides, mat: M.carapace,
      path: (t) => [T.xFront + (T.xBack - T.xFront) * t, T.y, 0],
      section: (t) => {
        const f = this._thoraxProfile(t) * vScale;
        return { w: T.width * f, hd: T.heightD * f, hv: T.heightV * f, n: T.superN };
      },
      uv: uvBody,
      data: () => [0.55, 0],
      disp: (wartsOn || irr) ? (t, th, pos, sec) => {
        const dr = this._lumpAt(pos);
        if (!wartsOn || Math.cos(th) < 0) return dr;
        const b = Math.abs(th) * (sec.w + sec.hd) * 0.5;
        return dr + this._wartField(pos[0], b, wartSeed + 3) * A.warts.height * 0.6;
      } : null,
      capStart: true, capEnd: true
    });

    // 8. 前胸背板（鞍形盾，蓋住頸部）＋ 一對耳後毒腺丘
    const P = A.pronotum;
    this._loft(mb, {
      rings: R(P.rings), sides, mat: M.carapace,
      path: (t) => [P.xFront + (P.xBack - P.xFront) * t, P.y, 0],
      section: (t) => {
        const f = this._pronotumProfile(t) * vScale;
        return { w: P.width * f, hd: P.heightD * f, hv: P.heightV * f, n: P.superN };
      },
      uv: uvBody,
      data: (t) => [0.8, t > 0.8 ? (t - 0.8) / 0.2 : 0],
      disp: (wartsOn || irr) ? (t, th, pos, sec) => {
        const dr = this._lumpAt(pos);
        if (!wartsOn || Math.cos(th) < -0.1) return dr;
        const b = Math.abs(th) * (sec.w + sec.hd) * 0.5;
        return dr + this._wartField(pos[0], b, wartSeed + 5) * A.warts.height;
      } : null,
      capStart: true, capEnd: true
    });
    const G = P.gland;
    for (const side of [1, -1]) {
      this._ellipsoid(mb, [G.x, G.y * vScale, G.z * side], [G.rx, G.ry, G.rz],
        { side, tiltDeg: 20, rings: R(10), sides: Math.max(6, Math.round(sides * 0.6)), mat: M.carapace,
          data: () => [0.95, 0],
          disp: wartsOn ? (t, th, pos) => this._wartField(pos[0] * 1.6, Math.abs(th) * G.rz * 1.6, wartSeed + 9)
            * A.warts.height * 0.5 * A.warts.glandBoost * Math.max(0, Math.cos(th)) : null,
          uv: uvBody });
    }

    // 9. 蜂腰
    const PT = A.petiole;
    this._loft(mb, {
      rings: 5, sides, mat: M.membrane,
      path: (t) => [PT.xFront + (PT.xBack - PT.xFront) * t, PT.y, 0],
      section: (t) => {
        const r = PT.radius * (0.8 + 0.2 * Math.abs(2 * t - 1));
        return { w: r, hd: r, hv: r, n: 2 };
      },
      uv: uvBody, capStart: true, capEnd: true
    });

    // 10. 腹部九節覆瓦環甲
    const B = A.abdomen;
    const segs = this._abdSegments();
    if (irr) segs.forEach((g, i) => Object.assign(g, irr.seg[i]));
    const pleuraIndent = (th, sec) => {
      const k = Math.abs(th) / Math.PI;
      return (k > B.pleuraFrom && k < B.pleuraTo) ? -0.06 * sec.w : 0;
    };
    if (L.mode === 'merged') {
      // 中景：九片甲板合併為單一放樣，以節段鋸齒剖面保留覆瓦輪廓（面數約為完整版 1/4）
      const segAt = (s) => {
        for (let i = 0; i < segs.length; i++) if (s <= segs[i].s1) return i;
        return segs.length - 1;
      };
      const localT = (s) => { const g = segs[segAt(s)]; return (s - g.s0) / (g.s1 - g.s0); };
      this._loft(mb, {
        rings: Math.max(segs.length * 3, Math.round(B.ringsPerSeg * segs.length * L.ringMul)), sides, mat: M.carapace,
        path: (s) => { const g = segs[segAt(s)]; return [this._abdX(s), this._abdY(s) + (g.dy || 0), g.dz || 0]; },
        section: (s) => {
          const f = this._abdProfile(s) * (1 + B.flare * Math.pow(localT(s), 3)) * vScale * (segs[segAt(s)].k || 1);
          return { w: B.maxWidth * f, hd: B.maxHeightD * f, hv: B.maxHeightV * f, n: B.superN };
        },
        uv: uvBody,
        data: (s) => [this._hash(variant * 31 + segAt(s), 77), Math.max(0, (localT(s) - 0.6) / 0.4)],
        disp: (s, th, pos, sec) => pleuraIndent(th, sec) + this._lumpAt(pos),
        capStart: true, capEnd: true
      });
    } else segs.forEach((seg, i) => {
      const tint = this._hash(variant * 31 + i, 77);
      this._loft(mb, {
        rings: Math.max(3, Math.round(B.ringsPerSeg * Math.max(0.5, L.ringMul))), sides, mat: M.carapace,
        path: (t) => {
          const sp = this._abdSurface(seg, t, 0, vScale);
          return [sp.pos[0], this._abdY(sp.s) + (seg.dy || 0), seg.dz || 0];
        },
        section: (t) => {
          const span = seg.s1 - seg.s0;
          const sStart = seg.s0 - B.overlap * span;
          const s = sStart + (seg.s1 - sStart) * t;
          const f = this._abdProfile(Math.max(0, s)) * this._segFlare(t) * vScale * (seg.k || 1);
          return { w: B.maxWidth * f, hd: B.maxHeightD * f, hv: B.maxHeightV * f, n: B.superN };
        },
        uv: uvBody,
        data: (t) => [tint, Math.max(0, (t - 0.6) / 0.4)],
        disp: (t, th, pos, sec) => {
          const k = Math.abs(th) / Math.PI;
          // 側膜帶略為內凹（柔軟組織）＋ Stage 13 隆塊
          let dr = pleuraIndent(th, sec) + this._lumpAt(pos);
          // 後緣 noise 擾動：不規則、粗糙的甲片邊（以 |θ| 取樣 → 左右對稱）
          if (t > B.edgeNoiseFrom) {
            dr += B.edgeNoise * sec.w * this._vnoise(Math.abs(th) * B.edgeNoiseFreq + i * 17.1 + variant * 3.7)
              * this._smooth(B.edgeNoiseFrom, 1, t);
          }
          if (wartsOn && k < B.pleuraFrom && t > 0.15) {
            const b = Math.abs(th) * (sec.w + sec.hd) * 0.5;
            dr += this._wartField(pos[0], b, wartSeed + 11 + i) * A.warts.height * (1 - k);
          }
          return dr;
        },
        capStart: true, capEnd: i === segs.length - 1
      });
    });

    // 11. 氣孔（腹側成對，脈動發光：高氧代謝）
    const SP = A.spiracles;
    SP.segments.forEach((si) => {
      if (si >= segs.length) return;
      for (const side of [1, -1]) {
        const sp = this._abdSurface(segs[si], SP.along, side * SP.thetaFrac * Math.PI, vScale);
        this._disc(mb, sp.pos, sp.dir, SP.radius, SP.discThickness, SP.discLift, SP.rimTaper,
          Math.max(6, lowSides * 2), M.glow, () => [0, si / SP.segments.length]);
      }
    });

    // 11b. 透鏡核心：胸側一對以「情緒色」發光的圓盤（HZD 機械獸能源核心）
    if (lod === 'high' || lod === 'mid') {
      const LC = A.lensCores;
      const TT = A.thorax;
      const t = (TT.xFront - LC.x) / (TT.xFront - TT.xBack);
      const f = this._thoraxProfile(t) * vScale;
      const th = LC.theta * Math.PI;
      const c = Math.cos(th);
      const sn = Math.sin(th);
      const invN = 2 / TT.superN;
      for (const side of [1, -1]) {
        const pos = [LC.x, TT.y + TT.heightD * f * Math.pow(c, invN), side * TT.width * f * Math.pow(sn, invN)];
        this._disc(mb, pos, V3.norm([0, c, sn * side]), LC.radius, LC.thickness, LC.lift, 0.15,
          Math.max(8, sides), M.glow, () => [1, 0.5]);
      }
    }

    // 12. 蠍尾（5 節後腹 + 毒囊 + 毒鉤）＝ 麻痺產卵管；關閉時用原本的兩片鐮刀狀產卵瓣
    if (layers.tail) this._buildScorpionTail(mb, L, R, variant);
    else {
      const OV = A.ovipositor;
      const tailX = B.xBack;
      const lastSeg = segs[segs.length - 1];
      const tailY = this._abdY(1) + (lastSeg.dy || 0);
      const tz = lastSeg.dz || 0;
      for (const side of [1, -1]) {
        const o0 = [tailX + OV.length * 0.15, tailY, OV.spread * side + tz];
        const o2 = [tailX - OV.length * 0.85, tailY - OV.drop, OV.spread * side * 0.4 + tz];
        const o1 = [tailX - OV.length * 0.55, tailY + OV.drop * 0.1, OV.spread * side + tz];
        this._tube(mb, (t) => V3.bez2(o0, o1, o2, t), (t) => OV.radius * (1 - 0.9 * t),
          { rings: R(OV.rings), sides: L.limbSides, mat: M.limb, data: () => [SPECIES_G.ovipositor, 0] });
      }
    }

    // 12b. 長髮（披在背上，避開結晶脊與翅根）
    if (layers.hair) this._buildHair(mb, lod, variant, vScale);

    // 13. 六足
    if (layers.legs) this._buildLegs(mb, L, pose, R);

    // 14. 鹽結晶（胸背中脊 + 腹節後緣成對），尺寸沿 φ 遞減
    if (L.crystals && layers.crystals) this._buildCrystals(mb, segs, rnd, vScale);
    if (layers.grotesque) this._buildGrotesque(mb, segs, L, lod, variant, vScale);
    if (irr) this._buildIrregular(mb, segs, L, lod, variant, vScale);
    if (L.grains && layers.crystals) this._buildSaltGrains(mb, segs, variant, vScale);

    // 15. 科技化石嵌片（前胸背板中央六角金屬片）
    if (layers.techInlay && lod !== 'low') {
      const TI = A.techInlay;
      const y0 = this._dorsalTopY(TI.x, vScale) + TI.lift;
      this._loft(mb, {
        rings: 2, sides: 6, mat: M.metal,
        path: (t) => [TI.x, y0 + TI.thickness * t, 0],
        ref: [1, 0, 0],
        section: () => ({ w: TI.radius, hd: TI.radius, hv: TI.radius, n: 2 }),
        capStart: true, capEnd: true
      });
    }

    return mb.build();
  }

  /** 六足：前捕捉棘足、中步行足、後跳躍足（姿態由 SPEC.anatomy.legs.poses 決定） */
  /**
   * 腿部骨架（shader 逐關節旋轉用）：每隻腳的基節、膝、踝位置 + 屈膝軸 + 抬髖軸
   * slot = 腿對 k × 2 + 右側?1:0
   */
  legRig(pose) {
    this._rigCache = this._rigCache || {};
    if (this._rigCache[pose]) return this._rigCache[pose];
    const LG = this.A.legs;
    const P = LG.poses[pose] || LG.poses.fly;
    const deg = Math.PI / 180;
    const dirOf = (yp, side) => {
      const yaw = yp[0] * deg;
      const pit = yp[1] * deg;
      return [Math.sin(yaw) * Math.cos(pit), -Math.sin(pit), side * Math.cos(yaw) * Math.cos(pit)];
    };
    const J = [], KA = [], LA = [];
    for (let k = 0; k < 3; k++) {
      for (const side of [-1, 1]) {
        const c = LG.coxa[k];
        const p0 = [c.x, c.y, c.z * side];
        const fd = dirOf(P.femur[k], side);
        const td = dirOf(P.tibia[k], side);
        const p1 = V3.add(p0, V3.mul(fd, LG.femur[k]));
        const p2 = V3.add(p1, V3.mul(td, LG.tibia[k]));
        J.push(...p0, ...p1, ...p2);
        let ka = V3.cross(fd, td);
        if (V3.len(ka) < 1e-3) ka = V3.cross(fd, [0, 1, 0]);
        KA.push(...V3.norm(ka));
        const h = V3.norm([fd[0], 0, fd[2]]);
        LA.push(...V3.norm(V3.cross([0, 1, 0], h)));
      }
    }
    return (this._rigCache[pose] = { J, KA, LA });
  }

  _buildLegs(mb, L, pose, R) {
    const LG = this.A.legs;
    // Stage 13：單側巨鉗（一隻前足過度生長）
    const GC = this._irr ? this.A.irregular.giantClaw : null;
    const clawSide = this._irr ? this._irr.side : 0;
    const crng = this._irr ? this._rng(this._irr.variant * 389 + 17) : null;
    const P = LG.poses[pose] || LG.poses.fly;
    const M = SPECIES_MAT;
    const deg = Math.PI / 180;
    const dirOf = (yp, side) => {
      const yaw = yp[0] * deg;
      const pit = yp[1] * deg;
      return [Math.sin(yaw) * Math.cos(pit), -Math.sin(pit), side * Math.cos(yaw) * Math.cos(pit)];
    };
    const rings = Math.max(3, Math.round(LG.ringsPerSeg * Math.max(0.5, L.ringMul)));
    for (let k = 0; k < 3; k++) {
      for (const side of [1, -1]) {
        const c = LG.coxa[k];
        const p0 = [c.x, c.y, c.z * side];
        const p1 = V3.add(p0, V3.mul(dirOf(P.femur[k], side), LG.femur[k]));
        const p2 = V3.add(p1, V3.mul(dirOf(P.tibia[k], side), LG.tibia[k]));
        const p3 = V3.add(p2, V3.mul(dirOf(P.tarsus[k], side), LG.tarsus[k]));
        const isHind = k === 2;
        const claw = GC && k === 0 && side === clawSide;
        const fMul = claw ? GC.femurR : 1;
        const tMul = claw ? GC.tibiaR : 1;
        const legA = SPECIES_LEG.base + (k * 2 + (side > 0 ? 1 : 0)) * SPECIES_LEG.step;
        // 腿節：後足肥大（跳躍肌），uv.g=0.95 讓 shader 畫人字紋
        this._tube(mb, (t) => V3.lerp(p0, p1, t),
          (t) => LG.femurR[k] * fMul * (isHind ? 0.45 + 0.55 * Math.sin(Math.PI * Math.pow(t, 0.55))
                                        : 0.7 + 0.3 * Math.sin(Math.PI * t)),
          { rings: rings + (isHind ? 2 : 0), sides: L.limbSides, mat: M.limb, alpha: legA,
            data: () => [isHind ? 0.95 : 0.2, SPECIES_LEG.segFemur] });
        // 脛節（b 通道 = 節段編號：股 / 脛 / 跗，shader 逐關節旋轉用）
        this._tube(mb, (t) => V3.lerp(p1, p2, t),
          (t) => LG.tibiaR[k] * (claw ? tMul * (0.55 + 0.45 * Math.sin(Math.PI * Math.pow(t, 0.7))) + 0.3 : 1 - 0.3 * t),
          { rings: rings + (claw ? 4 : 0), sides: L.limbSides, mat: M.limb, alpha: legA, data: () => [0.3, SPECIES_LEG.segTibia] });
        // 巨鉗鋸齒刃：沿脛節內下緣一排長短不一的斷刃（跟著腿的關節動畫）
        if (claw) {
          const segDir = V3.norm(V3.sub(p2, p1));
          const edge = V3.norm(V3.add([0, -1, 0], [0, 0, -side * 0.8]));
          for (let i = 0; i < GC.blade; i++) {
            const t = (i + 0.7) / (GC.blade + 0.4);
            const rr = LG.tibiaR[k] * (tMul * (0.55 + 0.45 * Math.sin(Math.PI * Math.pow(t, 0.7))) + 0.3);
            const b0 = V3.add(V3.lerp(p1, p2, t), V3.mul(edge, rr * 0.6));
            const len = GC.bladeLen[0] + crng() * (GC.bladeLen[1] - GC.bladeLen[0]);
            this._shard(mb, b0, V3.norm(V3.add(edge, V3.mul(segDir, 0.55))), len, 0.55 + 0.4 * crng(), crng,
              { mat: M.limb, g: 0.05, b: SPECIES_LEG.segTibia, alpha: legA, sides: 4, jag: 0.3, bend: 0.25, keepB: true });
          }
        }
        // 跗節（三節串珠）
        if (L.tarsi) {
          this._tube(mb, (t) => V3.lerp(p2, p3, t),
            (t) => LG.tarsusR[k] * (0.65 + 0.35 * Math.abs(Math.sin(Math.PI * 3 * t))) * (1 - 0.4 * t),
            { rings: rings + 2, sides: Math.max(3, L.limbSides - 2), mat: M.limb, alpha: legA, data: () => [0.3, SPECIES_LEG.segTarsus] });
        }
        // 棘刺：前足內側（捕捉）、後足後緣（跳躍抓地）
        if (L.spines) {
          const n = LG.spineCount[k];
          const segDir = V3.norm(V3.sub(p2, p1));
          const inward = [0, 0, -side];
          const down = [0, -1, 0];
          const back = [-1, 0, 0];
          const spDir = V3.norm(k === 0 ? V3.add(V3.mul(inward, 1), V3.mul(down, 0.6))
            : k === 2 ? V3.add(V3.mul(back, 0.7), V3.mul(down, 0.7))
            : V3.add(down, V3.mul(segDir, 0.4)));
          for (let i = 0; i < n; i++) {
            const t = (i + 1) / (n + 1);
            const at = V3.lerp(p1, p2, t);
            const r = LG.tibiaR[k] * (claw ? tMul : 1 - 0.3 * t);
            const b0 = V3.add(at, V3.mul(spDir, r * 0.7));
            const lenS = LG.spineLen[k] * (1 - 0.35 * t);
            const tip = V3.add(b0, V3.mul(V3.norm(V3.add(spDir, V3.mul(segDir, 0.5))), lenS));
            this._tube(mb, (u) => V3.lerp(b0, tip, u), (u) => LG.spineR * (1 - 0.95 * u),
              { rings: 2, sides: 4, mat: M.limb, alpha: legA, data: () => [0.05, SPECIES_LEG.segTibia] });
          }
          // 股節倒鉤（怪誕化）：沿股節上緣、尖端朝外後方
          const fb = this.A.layers.grotesque ? (this.A.grotesque.femurBarbs[k] || 0) : 0;
          const fDir = V3.norm(V3.sub(p1, p0));
          for (let i = 0; i < fb; i++) {
            const t = (i + 1) / (fb + 1);
            const at = V3.lerp(p0, p1, t);
            const out = V3.norm([-0.5, 0.8, side * 0.4]);
            const b0 = V3.add(at, V3.mul(out, LG.femurR[k] * 0.8));
            const tip = V3.add(b0, V3.mul(V3.norm(V3.add(out, V3.mul(fDir, -0.6))), this.A.grotesque.femurBarbLen * (1 - 0.3 * t)));
            this._tube(mb, (u) => V3.lerp(b0, tip, u), (u) => LG.spineR * 1.3 * (1 - 0.95 * u),
              { rings: 2, sides: 4, mat: M.limb, alpha: legA, data: () => [0.05, SPECIES_LEG.segFemur] });
          }
        }
      }
    }
  }

  /**
   * 怪誕化（Spore 式「重複／誇張部件」＋ 非真實生物設計）：
   *  叢生副眼、外露肋骨、腹側腫瘤囊、口下觸鬚、單側過度生長的獠牙
   *  皆不對稱（左右數量與大小不同）；冠冕／長髮／獅牙／蠍尾仍維持關閉
   */
  _buildGrotesque(mb, segs, L, lod, variant, vScale) {
    const G = this.A.grotesque;
    const M = SPECIES_MAT;
    const rnd = this._rng(variant * 977 + 3);
    const mid = lod !== 'low';
    const sides = Math.max(6, Math.round(L.sides * 0.5));
    const lim = Math.max(4, L.limbSides);
    const R = (n) => Math.max(3, Math.round(n * L.ringMul));
    const poly = (pts) => (t) => {
      const f = Math.min(pts.length - 1.0001, t * (pts.length - 1));
      const i = Math.floor(f);
      return V3.lerp(pts[i], pts[i + 1], f - i);
    };
    // 1. 叢生副眼：頭側、頰、胸背，大小不一、左右不對稱
    for (const e of G.eyes) {
      if (!mid && e.r < 1.8) continue;
      const rr = e.r * (0.85 + 0.3 * rnd());
      this._ellipsoid(mb, [e.x, e.y, e.z], [rr, rr, rr * 0.85], { rings: 7, sides, mat: M.eye, data: () => [0.2, 0] });
    }
    if (!mid) return;
    // 2. 外露肋骨：自背中線沿腹節弧形向下、離開體表，末端成倒鉤
    const RB = G.ribs;
    for (let i = RB.from; i < Math.min(RB.to, segs.length); i++) {
      for (const s of [1, -1]) {
        if (s < 0 && rnd() < RB.missing) continue;                 // 一側缺肋（不對稱）
        const pts = [];
        for (let k = 0; k <= 6; k++) {
          const th = s * (0.04 + RB.arc * k / 6) * Math.PI;
          const sp = this._abdSurface(segs[i], 0.55, th, vScale);
          pts.push(V3.add(sp.pos, V3.mul(sp.dir, RB.lift * (0.3 + 0.7 * Math.sin(Math.PI * Math.min(1, k / 5))))));
        }
        const last = this._abdSurface(segs[i], 0.55, s * (0.04 + RB.arc * 1.08) * Math.PI, vScale);
        pts.push(V3.add(last.pos, V3.add(V3.mul(last.dir, RB.lift * 1.6), [-1.5, 0, 0])));
        this._tube(mb, poly(pts), (t) => RB.r * (1 - 0.65 * t), { rings: R(12), sides: lim, mat: M.limb, data: () => [0.95, 0] });
      }
    }
    // 3. 腫瘤囊：集中在一側腹部，疙瘩狀（膜質、半透）
    const TU = G.tumors;
    for (let n = 0; n < TU.count; n++) {
      const s = rnd() < TU.sideBias ? 1 : -1;
      const seg = segs[Math.floor(TU.segFrom + rnd() * (TU.segTo - TU.segFrom))];
      const sp = this._abdSurface(seg, rnd(), s * (TU.theta[0] + rnd() * (TU.theta[1] - TU.theta[0])) * Math.PI, vScale);
      const r = TU.r[0] + rnd() * (TU.r[1] - TU.r[0]);
      const ph = rnd() * 10;
      this._ellipsoid(mb, V3.add(sp.pos, V3.mul(sp.dir, r * 0.35)), [r, r * 0.85, r], {
        rings: 8, sides, mat: M.membrane, data: () => [0.6, 0],
        disp: (t, th) => r * 0.22 * Math.sin(th * 3 + ph) * Math.sin(t * 9 + ph)
      });
    }
    // 4. 口下觸鬚：自人面下巴垂落、向後捲曲（如觸手般的鬍鬚）
    const TD = G.tendrils;
    for (let k = 0; k < TD.count; k++) {
      const z = (k / (TD.count - 1) - 0.5) * 2 * TD.spread;
      const len = TD.len * (0.7 + 0.6 * rnd());
      const b = [TD.x, TD.y, z];
      const curl = (rnd() - 0.5) * 2;
      const pts = [b, V3.add(b, [1.5, -len * 0.3, z * 0.15]), V3.add(b, [-len * 0.15, -len * 0.62, z * 0.3 + curl * 2]),
        V3.add(b, [-len * 0.45, -len * 0.82, z * 0.4 + curl * 3]), V3.add(b, [-len * 0.62, -len * 0.7, z * 0.45 + curl * 4])];
      this._tube(mb, poly(pts), (t) => TD.r * (1 - 0.85 * t), { rings: R(14), sides: Math.max(4, lim - 1), mat: M.limb, data: () => [SPECIES_G.tendril, (k + 0.5) / TD.count] });
    }
    // 5. 單側過度生長的獠牙（大顎畸形：只長在一邊，向前下方彎出再上鉤）
    const TK = G.tusk;
    const s = TK.side;
    const t0 = [TK.x, TK.y, TK.z * s];
    const tusk = [t0, V3.add(t0, [TK.len * 0.5, -TK.len * 0.25, 3 * s]), V3.add(t0, [TK.len * 0.8, -TK.len * 0.6, 4 * s]),
      V3.add(t0, [TK.len * 0.7, -TK.len * 0.85, 2.5 * s]), V3.add(t0, [TK.len * 0.45, -TK.len * 0.78, 1 * s])];
    this._tube(mb, poly(tusk), (t) => TK.r * (1 - 0.9 * t), { rings: R(16), sides: lim, mat: M.carapace, data: () => [0.35, 0] });
  }

  // ── Stage 13：崎嶇化 ─────────────────────────────────────────────

  /**
   * 建立此變體的崎嶇化狀態（存在 this._irr，供 _abdSurface／_dorsalTopY／_faceDepth 共用）：
   *  腹節錯位（隨機漫步 → 像脊椎側彎）、體表隆塊／凹坑（3D 高斯丘）、人臉腫脹與疤痕
   */
  _makeIrregular(variant, vScale) {
    const I = this.A.irregular;
    const rnd = this._rng(variant * 4099 + 71);
    const r = (a) => a[0] + rnd() * (a[1] - a[0]);
    const B = this.A.abdomen;
    const SJ = I.segJitter;
    const seg = [];
    let dy = 0;
    let dz = 0;
    for (let i = 0; i < B.segments; i++) {
      const w = i === 0 ? 0 : 1;   // 第 0 節接蜂腰，不錯位
      dy = (dy * 0.5 + (rnd() * 2 - 1) * SJ.dy) * w;
      dz = (dz * 0.6 + (rnd() * 2 - 1) * SJ.dz) * w;
      seg.push({ k: 1 + (rnd() * 2 - 1) * SJ.scale * w, dy, dz });
    }
    const irr = {
      variant, seg, blobs: [], side: rnd() < 0.5 ? 1 : -1, headMaxX: I.lumps.headMaxX,
      face: { side: rnd() < 0.5 ? 1 : -1, scarA: r([-0.9, 0.9]), scarB: r([-0.25, 0.3]), swellY: r([-0.5, 0.05]) }
    };
    this._irr = irr;
    // 隆塊中心取在體表上（此時 blobs 還是空的 → 取到未變形表面）
    const LU = I.lumps;
    const segs = this._abdSegments();
    segs.forEach((g, i) => Object.assign(g, seg[i]));
    for (let n = 0; n < LU.count; n++) {
      const u = rnd();
      const head = u >= 0.85;
      const sp = u < 0.45 ? this._surfAbd(segs, rnd(), rnd(), (rnd() * 2 - 1) * 0.8 * Math.PI, vScale)
        : !head ? this._surfThorax(r([3, 37]), (rnd() * 2 - 1) * 0.75 * Math.PI, vScale)
        : this._surfHead(r([35, LU.headMaxX - 2]), (rnd() * 2 - 1) * 0.55 * Math.PI);
      const crater = rnd() < LU.craterFrac;
      const rad = (crater ? r(LU.craterR) : r(LU.bulgeR)) * (head ? 0.6 : 1);
      const amp = (crater ? r(LU.crater) : r(LU.bulge)) * (head ? 0.55 : 1);
      irr.blobs.push({ c: sp.pos, r2: rad * rad, a: amp });
    }
    return irr;
  }

  /** 隆塊場：位置 p 的法向位移（cm） */
  _lumpAt(p) {
    if (!this._irr) return 0;
    let d = 0;
    for (const b of this._irr.blobs) {
      const dx = p[0] - b.c[0];
      const dy = p[1] - b.c[1];
      const dz = p[2] - b.c[2];
      const q = (dx * dx + dy * dy + dz * dz) / b.r2;
      if (q < 9) d += b.a * Math.exp(-q);
    }
    return d;
  }

  /** 腹部表面隨機點：a ∈ [0,1) 選節、t 沿節、th 繞軸 */
  _surfAbd(segs, a, t, th, vScale) {
    const seg = segs[Math.min(segs.length - 1, Math.floor(a * segs.length))];
    return this._abdSurface(seg, t, th, vScale);
  }

  /** 胸部表面點（中後胸與前胸背板取較外側者），含隆塊 */
  _surfThorax(x, th, vScale) {
    const A = this.A;
    const T = A.thorax;
    const P = A.pronotum;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const pt = (y0, hd, hv, w, n) => {
      const inv = 2 / n;
      const h = c >= 0 ? hd : hv;
      return [x, y0 + h * Math.sign(c) * Math.pow(Math.abs(c), inv), w * Math.sign(s) * Math.pow(Math.abs(s), inv)];
    };
    const rad = (q) => Math.hypot(q[1] - T.y, q[2]);
    let best = null;
    if (x <= T.xFront && x >= T.xBack) {
      const f = this._thoraxProfile((T.xFront - x) / (T.xFront - T.xBack)) * vScale;
      best = pt(T.y, T.heightD * f, T.heightV * f, T.width * f, T.superN);
    }
    if (x <= P.xFront && x >= P.xBack) {
      const f = this._pronotumProfile((P.xFront - x) / (P.xFront - P.xBack)) * vScale;
      const q = pt(P.y, P.heightD * f, P.heightV * f, P.width * f, P.superN);
      if (!best || rad(q) > rad(best)) best = q;
    }
    if (!best) best = [x, T.y, 0];
    const dir = V3.norm([0, c, s]);
    return { pos: V3.add(best, V3.mul(dir, this._lumpAt(best))), dir };
  }

  /** 頭殼表面點（不含人臉面具） */
  _surfHead(x, th) {
    const H = this.A.head;
    const t = Math.min(1, Math.max(0, (H.xFront - x) / (H.xFront - H.xBack)));
    const f = Math.pow(Math.sin(Math.PI * Math.pow(t, H.frontPow)), H.shapePow);
    const c = Math.cos(th);
    const s = Math.sin(th);
    const inv = 2 / H.superN;
    const h = c >= 0 ? H.heightD * f : H.heightV * f;
    const pos = [x, -H.drop * (1 - t) * (1 - t) + h * Math.sign(c) * Math.pow(Math.abs(c), inv),
      H.width * 0.5 * f * Math.sign(s) * Math.pow(Math.abs(s), inv)];
    const dir = V3.norm([0, c, s]);
    return { pos: V3.add(pos, V3.mul(dir, this._lumpAt(pos) * this._smooth(this._irr ? this._irr.headMaxX + 2 : 99, this._irr ? this._irr.headMaxX - 3 : 98, x))), dir };
  }

  /**
   * 斷裂碎刺：不規則多邊截面（每個頂點半徑、角度各自抖動）、往一側彎折、尖端歪斜；平面著色
   * o = { mat, g, b, alpha, sides, jag, bend, bendDir, keepB, v }
   *  keepB：b 通道固定（腿用：節段碼）；否則 b 由根部 0 漸增到尖端 o.b（殼甲 → 尖端鹽霜／警戒色）
   */
  _shard(mb, base, dir, len, radius, rnd, o) {
    const sides = o.sides || 5;
    const D = V3.norm(dir);
    let R = V3.cross(D, [0, 1, 0]);
    if (V3.len(R) < 1e-4) R = V3.cross(D, [1, 0, 0]);
    R = V3.norm(R);
    const U = V3.cross(R, D);
    const bendDir = o.bendDir ? V3.norm(o.bendDir) : V3.norm(V3.add(V3.mul(R, rnd() * 2 - 1), V3.mul(U, rnd() * 2 - 1)));
    const bend = (o.bend || 0) * len;
    const jag = o.jag || 0;
    const axis = (h) => V3.add(V3.add(base, V3.mul(D, h * len)), V3.mul(bendDir, bend * h * h));
    const levels = [0, 0.4, 0.75];
    const radii = [1, 0.6 + 0.2 * rnd(), 0.26 + 0.15 * rnd()];
    const ph = rnd() * 6.283;
    const rings = levels.map((h, li) => {
      const c = axis(h);
      const pts = [];
      for (let k = 0; k < sides; k++) {
        const a = ph + (2 * Math.PI * k) / sides + (rnd() - 0.5) * 0.6;
        const rr = radius * radii[li] * (1 + (rnd() * 2 - 1) * jag);
        pts.push(V3.add(c, V3.add(V3.mul(R, Math.cos(a) * rr), V3.mul(U, Math.sin(a) * rr))));
      }
      return { c, pts, h };
    });
    const tip = V3.add(axis(1), V3.mul(V3.cross(D, bendDir), (rnd() - 0.5) * radius * 0.8));
    const matR = this._mat(o.mat);
    const g = o.g !== undefined ? o.g : 0.5;
    const bTip = o.b || 0;
    const alpha = o.alpha !== undefined ? o.alpha : 1;
    const uv = [this._bodyU(base[0]), o.v !== undefined ? o.v : 0.12];
    const add = (p, h) => mb.addVertex(createVector(p[0], p[1], p[2]), null, uv,
      [matR, g, o.keepB ? bTip : bTip * h, alpha]);
    const tri = (p0, h0, p1, h1, p2, h2, ctr) => {
      const n = V3.cross(V3.sub(p1, p0), V3.sub(p2, p0));
      const m = V3.mul(V3.add(V3.add(p0, p1), p2), 1 / 3);
      const i0 = add(p0, h0);
      const i1 = add(p1, h1);
      const i2 = add(p2, h2);
      if (V3.dot(n, V3.sub(m, ctr)) >= 0) mb.addTri(i0, i1, i2); else mb.addTri(i0, i2, i1);
    };
    for (let li = 0; li < rings.length - 1; li++) {
      const A0 = rings[li];
      const A1 = rings[li + 1];
      const ctr = V3.lerp(A0.c, A1.c, 0.5);
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        tri(A0.pts[k], A0.h, A0.pts[kn], A0.h, A1.pts[kn], A1.h, ctr);
        tri(A0.pts[k], A0.h, A1.pts[kn], A1.h, A1.pts[k], A1.h, ctr);
      }
    }
    const last = rings[rings.length - 1];
    const ctr = V3.lerp(last.c, tip, 0.3);
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      tri(last.pts[k], last.h, last.pts[kn], last.h, tip, 1, ctr);
    }
  }

  /**
   * Stage 13 崎嶇化附加物（皆依變體種子、左右不對稱）：
   *  斷裂碎刺簇、頭側角叢、Pilus 刺針、發光液罐＋軟管、螺栓浮動裝甲、纖毛帶、退化小腳、發光液泡、鞭毛
   */
  _buildIrregular(mb, segs, L, lod, variant, vScale) {
    const I = this.A.irregular;
    const M = SPECIES_MAT;
    const irr = this._irr;
    const S = irr.side;
    const high = lod === 'high';
    const rnd = this._rng(variant * 6151 + 5);
    const r = (a) => a[0] + rnd() * (a[1] - a[0]);
    const ri = (a) => Math.floor(a[0] + rnd() * (a[1] - a[0] + 1));
    const lim = Math.max(4, L.limbSides);
    const uvB = (t, th, pos) => [this._bodyU(pos[0]), 0.6];
    const poly = (pts) => (t) => {
      const f = Math.min(pts.length - 1.0001, t * (pts.length - 1));
      const i = Math.floor(f);
      return V3.lerp(pts[i], pts[i + 1], f - i);
    };
    // 隨機體表點：region = 'abd' | 'tho'；sideSign 指定左右（0 = 任意）；thR = |θ|/π 範圍
    const surf = (region, sideSign, thR) => {
      const sd = sideSign || (rnd() < 0.5 ? 1 : -1);
      const th = sd * r(thR) * Math.PI;
      return region === 'abd' ? this._surfAbd(segs, 0.1 + 0.85 * rnd(), 0.2 + 0.6 * rnd(), th, vScale)
        : this._surfThorax(r([3, 36]), th, vScale);
    };

    // 1. 斷裂碎刺簇（側面、腹側為主，避開翅根與後摺翅）
    const SH = I.shards;
    const nSh = high ? SH.count : SH.midCount;
    let made = 0;
    while (made < nSh) {
      const abd = rnd() < 0.55;
      const cs = surf(abd ? 'abd' : 'tho', 0, abd ? [0.25, 0.8] : [0.45, 0.85]);
      const tang = V3.norm(V3.cross(cs.dir, [1, 0, 0]));
      const k = 1 + Math.floor(rnd() * SH.cluster);
      for (let j = 0; j < k && made < nSh; j++, made++) {
        const off = V3.add(V3.mul(tang, (rnd() * 2 - 1) * 2.4), [(rnd() * 2 - 1) * 2.4, 0, 0]);
        const base = V3.sub(V3.add(cs.pos, off), V3.mul(cs.dir, 0.9));
        const dir = V3.norm(V3.add(cs.dir, [(rnd() * 2 - 1) * 0.7 - 0.35, (rnd() * 2 - 1) * 0.5, (rnd() * 2 - 1) * 0.5]));
        const kind = rnd();
        const mat = kind < 0.6 ? M.carapace : kind < 0.85 ? M.limb : M.crystal;
        this._shard(mb, base, dir, r(SH.len) * (j === 0 ? 1 : 0.6), r(SH.r) * (j === 0 ? 1 : 0.7), rnd,
          { mat, g: mat === M.limb ? 0.05 : 0.3 + 0.6 * rnd(), b: mat === M.carapace ? 0.65 : 0,
            sides: SH.sides, jag: SH.jag, bend: SH.bend });
      }
    }

    // 2. 頭側角叢（只長在畸形側，往後上方彎）
    const HO = I.horns;
    const nH = ri(HO.count);
    for (let h = 0; h < nH; h++) {
      const sp = this._surfHead(r([36, 43]), S * r([0.12, 0.42]) * Math.PI);
      const dir = V3.norm(V3.add(sp.dir, [-0.5 + rnd() * 0.5, 0.45, S * 0.2]));
      this._shard(mb, V3.sub(sp.pos, V3.mul(sp.dir, 0.6)), dir, r(HO.len) * (h === 0 ? 1 : 0.65), r(HO.r), rnd,
        { mat: M.limb, g: 0.05, sides: 6, jag: 0.2, bend: 0.7, bendDir: [-1, 0.2, S * 0.3] });
    }

    // 3. Pilus 刺針：另一側額角斜向前上方一根長刺（從人臉外側掠過）
    const PL = I.pilus;
    this._shard(mb, [45, 9.5, -S * 6], V3.norm([1, 0.6, -S * 0.6]), r(PL.len), PL.r, rnd,
      { mat: M.limb, g: 0.05, sides: 5, jag: 0.08, bend: 0.12, bendDir: [0, -1, 0] });

    // 4. 發光液罐（半埋）＋ 金屬環蓋；記下接頭位置給軟管
    const CA = I.canisters;
    const nC = ri(CA.count);
    const ends = [];
    for (let c = 0; c < nC; c++) {
      const sd = c % 2 === 0 ? S : -S;
      const sp = c === 0
        ? this._surfThorax(rnd() < 0.5 ? r([3, 9]) : r([25, 31]), sd * r([0.55, 0.72]) * Math.PI, vScale)
        : this._surfAbd(segs.slice(0, 4), rnd(), 0.5, sd * r([0.35, 0.55]) * Math.PI, vScale);
      const len = r(CA.len);
      const rad = r(CA.r);
      const tang = V3.norm(V3.cross(sp.dir, [1, 0, 0]));
      const yaw = (rnd() * 2 - 1) * 0.5;
      const ax = V3.norm(V3.add([Math.cos(yaw), 0, 0], V3.mul(tang, Math.sin(yaw))));
      const ctr = V3.add(sp.pos, V3.mul(sp.dir, rad * (1 - 2 * CA.embed)));
      const a = V3.sub(ctr, V3.mul(ax, len / 2));
      const b = V3.add(ctr, V3.mul(ax, len / 2));
      const uvU = this._bodyU(ctr[0]);
      this._tube(mb, (t) => V3.lerp(a, b, t), (t) => rad * Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.18),
        { rings: high ? 14 : 8, sides: high ? 14 : 8, mat: M.glow, data: () => [0.1, 0], uv: () => [uvU, 0.5] });
      for (const t of [0.1, 0.9]) {
        this._disc(mb, V3.lerp(a, b, t), ax, rad * 1.16, 0.5, 0.5, 0, high ? 14 : 8, M.metal, () => [0.5, 0]);
      }
      ends.push({ p: V3.add(V3.lerp(a, b, rnd() < 0.5 ? 0.05 : 0.95), V3.mul(sp.dir, rad * 0.3)), dir: sp.dir, sd });
    }

    // 5. 外露軟管（波紋管）：液罐 → 同側體表另一點，向外拱起再下垂
    if (high) {
      const HS = I.hoses;
      const nHo = ri(HS.count);
      for (let h = 0; h < nHo && ends.length; h++) {
        const e = ends[h % ends.length];
        const tgt = surf(rnd() < 0.5 ? 'abd' : 'tho', e.sd, [0.3, 0.7]);
        const p0 = e.p;
        const p2 = V3.sub(tgt.pos, V3.mul(tgt.dir, 0.4));
        const dist = V3.len(V3.sub(p2, p0));
        if (dist < 6 || dist > 42) continue;
        const p1 = V3.add(V3.add(V3.lerp(p0, p2, 0.5), V3.mul(V3.norm(V3.add(e.dir, tgt.dir)), r(HS.lift))),
          [0, -HS.sag * dist * 0.5, 0]);
        const rad = r(HS.r);
        this._tube(mb, (t) => V3.bez2(p0, p1, p2, t), (t) => rad * (1 + 0.2 * Math.max(0, Math.sin(t * dist * 2.4))),
          { rings: Math.max(14, Math.round(dist * 1.8)), sides: 6, mat: M.membrane, data: () => [0.5, 0], uv: uvB });
      }
    }

    // 6. 螺栓固定的浮動裝甲片：與殼面留縫、邊緣鋸齒、邊緣接縫發光（b 落在 seam 帶）
    const PT = I.plates;
    const nP = ri(PT.count);
    for (let p = 0; p < nP; p++) {
      const sd = rnd() < 0.7 ? S : -S;
      const onAbd = rnd() < 0.6;
      const sp = onAbd ? this._surfAbd(segs.slice(1, 7), rnd(), 0.5, sd * r([0.2, 0.5]) * Math.PI, vScale)
        : this._surfThorax(r([3, 14]), sd * r([0.3, 0.6]) * Math.PI, vScale);
      const th = Math.atan2(sp.dir[2], sp.dir[1]);
      const size = r(PT.size);
      const ctr = V3.add(sp.pos, V3.mul(sp.dir, PT.gap + 0.5));
      const jph = rnd() * 10;
      const seamB = 0.5 * (this.A.shading.seamFrom + this.A.shading.seamTo);
      this._ellipsoid(mb, ctr, [size, 0.55, size * 0.68], {
        side: 1, tiltDeg: th * 180 / Math.PI, rings: high ? 10 : 6, sides: high ? 16 : 8, mat: M.carapace,
        data: (t, a) => [0.75, Math.abs(Math.cos(a)) < 0.4 ? seamB : 0.15],
        disp: (t, a) => (Math.abs(Math.cos(a)) < 0.5 ? 0.9 * Math.sin(a * 5 + t * 13 + jph) : 0),
        uv: (t, a, pos) => [this._bodyU(pos[0]), 0.12]
      });
      if (high) {
        const tang = V3.norm(V3.cross(sp.dir, [1, 0, 0]));
        for (let k = 0; k < PT.studs; k++) {
          const ang = (2 * Math.PI * k) / PT.studs + jph;
          const off = V3.add([Math.cos(ang) * size * 0.45, 0, 0], V3.mul(tang, Math.sin(ang) * size * 0.3));
          const a = V3.add(V3.sub(sp.pos, V3.mul(sp.dir, 0.5)), off);
          const b = V3.add(a, V3.mul(sp.dir, PT.gap + 1.6));
          this._tube(mb, (t) => V3.lerp(a, b, t), () => 0.35, { rings: 2, sides: 5, mat: M.metal, data: () => [0.5, 0] });
          this._disc(mb, b, sp.dir, 0.7, 0.15, 0.3, 0.2, 6, M.metal, () => [0.5, 0]);
        }
      }
    }

    if (high) {
      // 7. 纖毛帶（Thrive cilia）：沿腹側膜帶左右各一排，shader 內行進波擺動
      const CI = I.cilia;
      const half = Math.ceil(CI.count / 2);
      for (let c = 0; c < CI.count; c++) {
        const sd = c % 2 === 0 ? 1 : -1;
        const f = (Math.floor(c / 2) + 0.5) / half;
        const seg = segs[1 + Math.floor(f * (segs.length - 2))];
        const sp = this._abdSurface(seg, 0.15 + 0.7 * rnd(), sd * r(CI.theta) * Math.PI, vScale);
        const dir = V3.norm(V3.add(sp.dir, [-0.4, -0.6, 0]));
        const b0 = V3.sub(sp.pos, V3.mul(sp.dir, 0.3));
        const tip = V3.add(b0, V3.mul(dir, r(CI.len)));
        this._tube(mb, (t) => V3.lerp(b0, tip, t), (t) => CI.r * (1 - 0.7 * t),
          { rings: 3, sides: 3, mat: M.limb, data: () => [0.3, 0], uv: (t) => [t, SPECIES_UV.cilia] });
      }
      // 8. 生物發光液泡（Thrive）：腹部另一側一簇，情緒色
      const VA = I.vacuoles;
      const nV = ri(VA.count);
      const vSeg = segs[2 + Math.floor(rnd() * 4)];
      const t0 = 0.3 + 0.4 * rnd();
      const th0 = -S * r([0.3, 0.5]);
      for (let v = 0; v < nV; v++) {
        const sp = this._abdSurface(vSeg, Math.min(0.95, Math.max(0.05, t0 + (rnd() * 2 - 1) * 0.35)),
          (th0 + (rnd() * 2 - 1) * 0.1) * Math.PI, vScale);
        const rad = r(VA.r);
        this._ellipsoid(mb, V3.add(sp.pos, V3.mul(sp.dir, rad * 0.15)), [rad, rad, rad],
          { rings: 6, sides: 8, mat: M.glow, data: () => [0.9, 0] });
      }
    }

    // 9. 退化小腳：腹下垂掛的多關節小肢，借用觸鬚的擺動動畫（隨氣流甩動）
    const LL = I.leglets;
    const nL = ri(LL.count);
    for (let l = 0; l < nL; l++) {
      const sd = rnd() < 0.6 ? S : -S;
      const sp = this._abdSurface(segs[1 + Math.floor(rnd() * 4)], 0.5, sd * r([0.72, 0.88]) * Math.PI, vScale);
      const len = r(LL.len);
      const b0 = V3.sub(sp.pos, V3.mul(sp.dir, 0.4));
      const k1 = V3.add(b0, V3.add(V3.mul(sp.dir, len * 0.35), [len * 0.05, 0, 0]));
      const k2 = V3.add(k1, [-len * 0.25, -len * 0.3, sd * len * 0.05]);
      const tip = V3.add(k2, [len * 0.12, -len * 0.25, sd * len * 0.08]);
      const ph = rnd();
      const knob = (t, c) => 0.3 * Math.exp(-Math.pow((t - c) / 0.05, 2));
      this._tube(mb, poly([b0, k1, k2, tip]), (t) => LL.r * (1 - 0.6 * t) * (0.85 + knob(t, 0.33) + knob(t, 0.66)),
        { rings: high ? 18 : 9, sides: Math.max(4, lim - 1), mat: M.limb, data: () => [SPECIES_G.tendril, ph] });
    }

    // 10. 鞭毛（flagellum）：腹末上方一條長鞭，波浪狀
    const FL = I.flagellum;
    const last = segs[segs.length - 1];
    const fb = [this._abdX(1) + 2, this._abdY(1) + (last.dy || 0) + 2, last.dz || 0];
    const fl = r(FL.len);
    const fph = rnd();
    const fpts = [fb, V3.add(fb, [-fl * 0.25, 1.5, S * 2.5]), V3.add(fb, [-fl * 0.5, -2, -S * 2.5]),
      V3.add(fb, [-fl * 0.75, -4, S * 3]), V3.add(fb, [-fl, -3, 0])];
    this._tube(mb, poly(fpts), (t) => FL.r * (1 - 0.85 * t),
      { rings: high ? 24 : 10, sides: Math.max(4, lim - 1), mat: M.limb, data: () => [SPECIES_G.tendril, fph] });
  }

  /** 鹽結晶：胸背中脊（中線 + 兩側成對）＋ 腹節後緣背側成對 */
  _buildCrystals(mb, segs, rnd, vScale) {
    const C = this.A.crystals;
    const deg = Math.PI / 180;
    const phi = SPEC.style.phi;
    const jit = () => 1 + (rnd() * 2 - 1) * C.jitter;
    const tilt = C.tiltBackDeg * deg;
    const splay = C.splayDeg * deg;
    const up = (side, extraSplay) => V3.norm([
      -Math.sin(tilt), Math.cos(tilt) * Math.cos(extraSplay), side * Math.sin(extraSplay)
    ]);
    // 胸背中脊：長度依 φ^(-k/2) 遞減，形成王冠式節律
    const cr = C.crest;
    for (let k = 0; k < cr.count; k++) {
      const x = cr.xFrom + (cr.xTo - cr.xFrom) * (k / Math.max(1, cr.count - 1));
      const y = this._dorsalTopY(x, vScale) - 0.6;
      const len = cr.lenMax * Math.pow(phi, -k * 0.5) * jit();
      this._crystal(mb, [x, y, 0], up(1, 0), len, cr.radius * jit(), rnd());
      const side = k % 2 === 0 ? 1 : 0; // 隔一根加一對側柱（節律交錯）
      if (side) {
        const lat = cr.lateral;
        const ly = this._dorsalTopY(x, vScale) - 1.2;
        for (const s of [1, -1]) {
          this._crystal(mb, [x - 1, ly, lat * s], up(s, splay), len / phi, cr.radius / phi * 1.3, rnd());
        }
      }
    }
    // 腹節後緣：每節一對（左右鏡像），尺寸沿 φ 遞減
    for (let i = 0; i < Math.min(C.tergitePairs, segs.length); i++) {
      const len = C.tergiteLen * Math.pow(phi, -i * 0.35) * jit();
      for (const s of [1, -1]) {
        const sp = this._abdSurface(segs[i], 0.9, s * C.tergiteTheta * Math.PI, vScale);
        const base = V3.sub(sp.pos, V3.mul(sp.dir, 0.4));
        const dir = V3.norm(V3.add(sp.dir, [-Math.tan(tilt) * 1.2, 0, 0]));
        this._crystal(mb, base, dir, len, C.tergiteRadius * jit(), rnd());
      }
    }
  }

  // ── 翅膀（四片合一，拍翅由 vertex shader 以 g 通道的翅編號計算） ───────

  _buildWings(lod) {
    const W = this.A.wings;
    const L = this.A.lod[lod];
    const mb = new MeshBuilder();
    const S = Math.max(4, Math.round(W.spanSegs * Math.max(0.35, L.ringMul)));
    const C = Math.max(2, Math.round(W.chordSegs * Math.max(0.5, L.ringMul)));
    const deg = Math.PI / 180;
    const sweep = W.sweepDeg * deg;
    const dih = W.dihedralDeg * deg;
    const matR = this._mat(SPECIES_MAT.wing);
    const pairs = [
      { hinge: W.foreHinge, len: W.foreLen, width: W.foreWidth, lobe: 0 },
      { hinge: W.hindHinge, len: W.hindLen, width: W.hindWidth, lobe: W.hindAnalLobe }
    ];
    const IR = W.irregular;
    pairs.forEach((pr, pi) => {
      for (const side of [-1, 1]) {
        const idx = pi * 2 + (side > 0 ? 1 : 0);
        const g = (idx + 0.5) / 4;
        const h = [pr.hinge.x, pr.hinge.y, pr.hinge.z * side];
        const spanDir = [-Math.sin(sweep), Math.sin(dih), side * Math.cos(sweep)];
        const base = mb.vertices.length;
        // 不規則翅形：每片翅膀各自的種子 → 左右不對稱
        const rnd = this._rng(IR.seed + idx * 131);
        const r = (a) => a[0] + rnd() * (a[1] - a[0]);
        const lenMul = IR.on ? 1 + (rnd() * 2 - 1) * IR.lenJit : 1;
        const widMul = IR.on ? 1 + (rnd() * 2 - 1) * IR.widthJit : 1;
        const lobes = IR.lobes + Math.floor(rnd() * 2);
        const lph = rnd();
        const tears = IR.on ? Array.from({ length: IR.tears[pi] }, () => ({ s: r(IR.tearAt), w: r(IR.tearW), d: r(IR.tearD) })) : [];
        const spikes = IR.on ? Array.from({ length: IR.spikes }, () => ({ s: r(IR.spikeAt), h: r(IR.spikeH) })) : [];
        const hook = IR.on ? r(IR.hook) * (rnd() < 0.5 ? 1 : -0.6) : 0;
        // 弦長：翅根窄（翅柄）、中段寬、翅尖圓；後翅基部臀區擴大
        //  不規則：扇貝狀後緣 = 翼指尖點之間的懸鏈弧（蝙蝠／Barlowe 翼膜），尖點即翼指末端
        const chordAt = (s) => {
          let full = pr.width * widMul * Math.max(0.12, Math.pow(this._smooth(0, 0.16, s), 0.6))
            * (1 + pr.lobe * Math.exp(-Math.pow(s / 0.25, 2)));
          if (IR.on) {
            const u = ((s * lobes + lph) % 1 + 1) % 1;
            full *= 1 - IR.scallop * Math.pow(Math.sin(Math.PI * u), IR.scallopPow)
              * this._smooth(IR.tipMin, IR.tipMin + 0.15, s) * (1 - 0.5 * this._smooth(0.88, 1, s));
            for (const t of tears) full *= 1 - t.d * Math.exp(-Math.pow((s - t.s) / t.w, 2));   // 撕裂缺口
          }
          return full * Math.sqrt(Math.max(0.03, 1 - Math.pow(s, 4)));   // 翅尖圓收
        };
        // 翼指扇形座標：翼指自翅基 root 放射到每個扇貝尖點；頂點的角度在各翼指角度之間線性內插 → 整數 = 翼指
        const MBR = W.membrane;
        const X0 = MBR.root[0] * pr.len, Y0 = MBR.root[1] * pr.width;
        const tipA = [];
        for (let k = -1; k <= lobes + 1; k++) {
          const st = (k - lph) / lobes;
          if (st > IR.tipMin && st < 0.97) tipA.push(Math.atan2(chordAt(st) - Y0, st * pr.len - X0));
        }
        if (tipA.length < 2) tipA.push(Math.atan2(-Y0, pr.len - X0), Math.PI * 0.5);
        tipA.sort((a, b) => a - b);
        const fanAt = (X, Y) => {
          const a = Math.atan2(Y - Y0, X - X0);
          const n = tipA.length;
          if (a <= tipA[0]) return (a - tipA[0]) / (tipA[1] - tipA[0]);
          if (a >= tipA[n - 1]) return n - 1 + (a - tipA[n - 1]) / (tipA[n - 1] - tipA[n - 2]);
          let k = 0;
          while (a > tipA[k + 1]) k++;
          return k + (a - tipA[k]) / (tipA[k + 1] - tipA[k]);
        };
        for (let i = 0; i <= S; i++) {
          const s = i / S;
          const chord = chordAt(s);
          const full = chord / Math.sqrt(Math.max(0.03, 1 - Math.pow(s, 4)));
          const q = chord / Math.max(1e-6, full);
          // 前緣微向前彎，翅尖處前後緣一起往中線收；不規則：翅尖鉤曲 + 前緣棘突
          let lead = pr.width * 0.06 * Math.sin(Math.PI * s) - full * (1 - q) * 0.4;
          lead += hook * pr.width * Math.pow(s, 7);
          for (const sp of spikes) lead += pr.width * sp.h * Math.exp(-Math.pow((s - sp.s) / IR.spikeW, 2));
          const spanPt = V3.add(h, V3.mul(spanDir, s * pr.len * lenMul));
          for (let j = 0; j <= C; j++) {
            const c = j / C;
            const camber = W.camber * pr.width * Math.sin(Math.PI * c) * Math.sqrt(Math.sin(Math.PI * Math.min(1, s + 0.02)));
            // 翼膜在翼指之間下垂（張力膜的波浪起伏），前緣與翅根不垂
            const f = fanAt(s * pr.len, c * chord);
            const sag = -MBR.sag * pr.width * Math.sin(Math.PI * (((f % 1) + 1) % 1))
              * this._smooth(0, 0.3, c) * this._smooth(0.04, 0.25, s);
            const p = V3.add(spanPt, [lead - c * chord, camber + sag, 0]);
            const fb = Math.min(1, Math.max(0, (f + 2) / 24));
            mb.addVertex(createVector(p[0], p[1], p[2]), null, [s, c], [matR, g, fb, 1]);
          }
        }
        for (let i = 0; i < S; i++) {
          for (let j = 0; j < C; j++) {
            const a = base + i * (C + 1) + j;
            const b = a + 1;
            const c = a + (C + 1);
            const d = c + 1;
            // 兩側翅膀鏡像 → 繞序相反，使法線皆朝上（shader 另做雙面翻轉）
            if (side > 0) { mb.addTri(a, c, d); mb.addTri(a, d, b); }
            else { mb.addTri(a, d, c); mb.addTri(a, b, d); }
          }
        }
      }
    });
    return mb.build();
  }

  /** HUD 用統計 */
  getStats() {
    return Object.entries(this.stats).map(([name, s]) => ({ name, verts: s.verts, faces: s.faces }));
  }
}

// 支援全域掛載與測試環境
if (typeof window !== 'undefined') {
  window.GeometryManager = GeometryManager;
  window.SpeciesGeometry = SpeciesGeometry;
  window.SPECIES_MAT = SPECIES_MAT;
  window.SPECIES_LEG = SPECIES_LEG;
  window.SPECIES_G = SPECIES_G;
  window.SPECIES_UV = SPECIES_UV;
  window.SPECIES_TAIL = SPECIES_TAIL;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = GeometryManager;
}
