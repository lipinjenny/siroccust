/**
 * body-wave.js
 * 飛行時軀幹沿分節的律動（拍翅 → 胸部 → 腹部 9 節 → 尾端）
 *
 * 物理模型（小角度線性化，週期穩態解）：
 *  1. 升力 ∝ 翅速²：下拍強、上拍只剩 upstroke 倍 → 傅立葉展開取 1、2 次諧波
 *       拍翅角 = A sin φ → 下拍中點在 φ = π
 *       L(φ) ≈ −a1 cos φ + a2 cos 2φ，a1 = (1 − u)·4/(3π)，a2 = (1 + u)/4
 *  2. 胸部位移 = 升力加速度積分兩次：y = Y (cos φ − (a2 / 4a1) cos 2φ)
 *       → 下拍中點身體在最低點並開始被往上推（不是翅膀舉高時身體也跟著高）
 *       升力作用點在質心前方 → 胸部俯仰與 y 同相
 *  3. 腹部 = 9 根有質量的剛性節段，節間膜 = 彈簧 + 阻尼，根部被胸部帶著動（受迫振動）：
 *       (−ω²M + K(1 + iωc)) Θ = ω² g y根 + k0 (1 + iωc) θ胸
 *       各節振幅與相位落後都由此解出，不是手調的 sin(φ − i·lag)
 *  4. 側擺：左右翅不等大 → 側向力；側向剛性較高 → 相位不同 → 尾端畫出橢圓而不是直線
 *  5. 轉彎：腹部向內側彎當舵（蝗蟲的轉向行為），近端先動、遠端跟上；滾轉時尾端慣性落後 → 扭轉
 *
 * 角度正負（模型座標 +X 頭、+Y 背、+Z 右）：腹部 Θ 正 = 尾端上翹；側向正 = 尾端向右
 */
class BodyWave {
  constructor() {
    this._key = '';
    this.joints = [];
    this.coef = null;
  }

  /** 升力諧波造成的胸部位移（單位振幅）；φ = 拍翅相位 */
  static heave(phase) {
    return Math.cos(phase) - BodyWave.h2() * Math.cos(2 * phase);
  }

  /** 二次諧波的位移比例 a2 / (4 a1) */
  static h2() {
    const u = Math.min(0.9, SPEC.anatomy.bodyWave.upstroke);
    return ((1 + u) / 4) / (4 * (1 - u) * 4 / (3 * Math.PI));
  }

  /** 腹部節段（與 SpeciesGeometry._abdSegments 同一組切分）：關節 x、節長、半徑 */
  static segments() {
    const B = SPEC.anatomy.abdomen;
    const w = Array.from({ length: B.segments }, (_, i) => Math.pow(B.shrink, i));
    const sum = w.reduce((a, b) => a + b, 0);
    const len = B.xFront - B.xBack;
    let s = 0;
    return w.map((wi) => {
      const ds = wi / sum;
      const mid = s + ds / 2;
      const r = mid < B.bulgeAt
        ? B.startRadius + (1 - B.startRadius) * Math.pow(Math.sin(Math.PI * 0.5 * mid / B.bulgeAt), 0.8)
        : B.endRadius + (1 - B.endRadius) * Math.pow(Math.cos(Math.PI * 0.5 * (mid - B.bulgeAt) / (1 - B.bulgeAt)), 0.9);
      const seg = { x: B.xFront - len * s, y: B.y - B.dip * s * s, l: ds * len, r };
      s += ds;
      return seg;
    });
  }

  /** 複數高斯消去（A、b 的元素為 [re, im]） */
  static solve(A, b) {
    const n = b.length;
    const mul = (p, q) => [p[0] * q[0] - p[1] * q[1], p[0] * q[1] + p[1] * q[0]];
    const div = (p, q) => {
      const d = q[0] * q[0] + q[1] * q[1];
      return [(p[0] * q[0] + p[1] * q[1]) / d, (p[1] * q[0] - p[0] * q[1]) / d];
    };
    const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
    A = A.map((r) => r.slice());
    b = b.slice();
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.hypot(...A[r][c]) > Math.hypot(...A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]];
      [b[c], b[p]] = [b[p], b[c]];
      for (let r = c + 1; r < n; r++) {
        const f = div(A[r][c], A[c][c]);
        for (let k = c; k < n; k++) A[r][k] = sub(A[r][k], mul(f, A[c][k]));
        b[r] = sub(b[r], mul(f, b[c]));
      }
    }
    const x = new Array(n);
    for (let r = n - 1; r >= 0; r--) {
      let v = b[r];
      for (let k = r + 1; k < n; k++) v = sub(v, mul(A[r][k], x[k]));
      x[r] = div(v, A[r][r]);
    }
    return x;
  }

  /** 質量矩陣 M、慣性驅動 g、節間剛性 k（已縮放成最低自然頻率 = 1） */
  static chain(segs, stiffPow) {
    const n = segs.length;
    const m = segs.map((s) => s.l * s.r * s.r);
    const arm = (k, j) => (j < k ? segs[j].l : j === k ? segs[k].l / 2 : 0);
    const M = segs.map((_, i) => segs.map((_, j) => {
      let v = i === j ? m[i] * segs[i].l * segs[i].l / 12 : 0;
      for (let k = Math.max(i, j); k < n; k++) v += m[k] * arm(k, i) * arm(k, j);
      return v;
    }));
    const g = segs.map((_, i) => m.reduce((v, mk, k) => v + mk * arm(k, i), 0));
    let k = segs.map((s) => Math.pow(s.r, stiffPow));
    // 反冪法求最低自然頻率 → 剛性除以 ω1²
    let v = segs.map(() => 1);
    let w2 = 1;
    for (let it = 0; it < 40; it++) {
      const rhs = M.map((row) => [row.reduce((a, mij, j) => a + mij * v[j], 0), 0]);
      const x = BodyWave.solve(BodyWave.stiffness(k), rhs).map((c) => c[0]);
      const norm = Math.max(...x.map(Math.abs));
      w2 = 1 / norm;
      v = x.map((c) => c / norm);
    }
    k = k.map((c) => c / w2);
    return { M, g, k };
  }

  /** 串聯彈簧的三對角剛性矩陣（複數元素） */
  static stiffness(k) {
    const n = k.length;
    return k.map((_, i) => k.map((_, j) => [
      i === j ? k[i] + (i + 1 < n ? k[i + 1] : 0) : j === i + 1 ? -k[j] : j === i - 1 ? -k[i] : 0, 0]));
  }

  /**
   * 穩態受迫響應：回傳各關節的「相對」轉角複振幅（Re(c·e^{iωt})，rad）
   * @param {number} w 激振頻率 / 自然頻率
   * @param {number} Y 根部位移振幅 (cm)
   * @param {number} base 胸部轉角（腹部座標，尾端上翹為正，rad）
   */
  static response(ch, w, zeta, Y, base) {
    const c = [1, 2 * zeta * w];                       // 1 + iωc（ω1 = 1）
    const K = BodyWave.stiffness(ch.k);
    const A = K.map((row, i) => row.map((e, j) => [e[0] * c[0] - w * w * ch.M[i][j], e[0] * c[1]]));
    const b = ch.g.map((gi, i) => {
      const d = i === 0 ? ch.k[0] * base : 0;
      return [w * w * gi * Y + d * c[0], d * c[1]];
    });
    const th = BodyWave.solve(A, b);
    return th.map((t, i) => (i ? [t[0] - th[i - 1][0], t[1] - th[i - 1][1]] : [t[0] - base, t[1]]));
  }

  /** 參數變動時才重算；結果攤平成 shader uniform */
  update() {
    const W = SPEC.anatomy.bodyWave;
    const B = SPEC.anatomy.abdomen;
    const key = JSON.stringify([W, B, SPEC.body.bobAmplitude]);
    if (key === this._key) return this;
    this._key = key;
    const segs = BodyWave.segments();
    const ch = BodyWave.chain(segs, W.stiffPow);
    const Y = SPEC.body.bobAmplitude;
    const P = W.thoraxPitchDeg * Math.PI / 180;        // 胸部仰角與 y 同相 → 腹部座標為 −P
    const h2 = -BodyWave.h2();
    const x0 = B.xFront;
    const g = W.gain;
    const at = (f, harm) => BodyWave.response(ch, harm * f / W.natFreq, W.damping, Y + P * x0, -P);
    const lat = (f) => BodyWave.response(ch, f / (W.natFreq * W.lateralStiff), W.damping, Y * W.lateral, 0);
    const [f0, f1] = W.freqRange;
    const [a0, a1, b0, b1, l0, l1] = [at(f0, 1), at(f1, 1), at(f0, 2), at(f1, 2), lat(f0), lat(f1)];
    const n = segs.length;
    // 每關節 3 個 vec4：(低頻, 高頻) × {俯仰 1 次, 俯仰 2 次, 側擺 1 次}
    this.wave1 = []; this.wave2 = []; this.waveL = [];
    for (let i = 0; i < n; i++) {
      this.wave1.push(a0[i][0] * g, a0[i][1] * g, a1[i][0] * g, a1[i][1] * g);
      this.wave2.push(b0[i][0] * h2 * g, b0[i][1] * h2 * g, b1[i][0] * h2 * g, b1[i][1] * h2 * g);
      this.waveL.push(l0[i][0] * g, l0[i][1] * g, l1[i][0] * g, l1[i][1] * g);
    }
    // 關節：(x, y, 過渡半寬)；過渡帶只佔節長一部分 → 甲片近乎剛性、彎折集中在節間膜
    this.joints = [];
    segs.forEach((s) => this.joints.push(s.x, s.y, s.l * W.jointSoft * 0.5));
    this.count = n;
    return this;
  }

  /** 關節 i 在相位 phase 的轉角 [俯仰, 側擺]（CPU 版，與 shader 相同；測試用） */
  angles(i, phase, freq = 1) {
    this.update();
    const mix = (a, o) => a[i * 4 + o] + (a[i * 4 + 2 + o] - a[i * 4 + o]) * this.freqT(freq);
    const h = (a, k) => mix(a, 0) * Math.cos(k * phase) - mix(a, 1) * Math.sin(k * phase);
    return [h(this.wave1, 1) + h(this.wave2, 2), h(this.waveL, 1)];
  }

  /** 拍翅頻率（÷ refFreq）→ 低頻／高頻響應的插值比例 */
  freqT(ratio) {
    const [f0, f1] = SPEC.anatomy.bodyWave.freqRange;
    return Math.min(1, Math.max(0, (ratio - f0) / (f1 - f0)));
  }

  /**
   * 每隻個體每幀的狀態：包絡、轉彎舵、滾轉扭轉（一階串接：近端先動，遠端跟上）
   * @param {object} c 個體
   * @param {{fwd,up}} b 未加胸部俯仰的姿態基底
   */
  step(c, b, flying) {
    const W = SPEC.anatomy.bodyWave;
    const lim = (v, m) => Math.max(-m, Math.min(m, v));
    const s = c._wave || (c._wave = { amp: flying && W.on ? 1 : 0, y0: 0, y1: 0, r0: 0, r1: 0, frame: -1 });
    if (s.frame === frameCount) return s;
    let yaw = 0;
    let roll = 0;
    if (s.f && s.frame === frameCount - 1) {           // 被剔除過（中斷）就不拿舊姿態算角速度
      const right = p5.Vector.cross(b.fwd, b.up);
      yaw = p5.Vector.dot(p5.Vector.sub(b.fwd, s.f), right);
      roll = p5.Vector.dot(p5.Vector.sub(b.up, s.u), right);
    }
    s.f = b.fwd.copy();
    s.u = b.up.copy();
    s.frame = frameCount;
    const on = flying && W.on;
    const rad = Math.PI / 180;
    const lift = Math.min(1.5, (SPEC.anatomy.wings.flapAmpDeg / W.refFlapDeg) ** 2);
    s.amp += ((on ? lift : 0) - s.amp) * W.ease;
    const ty = on ? lim(yaw * W.steerGain, W.steerMaxDeg * rad) : 0;
    // up 偏向右 = 右滾（繞 +X 為正）；尾端慣性落後 → 相對扭轉反向
    const tr = on ? -lim(roll * W.twistGain, W.twistMaxDeg * rad) : 0;
    s.y0 += (ty - s.y0) * W.follow;
    s.y1 += (s.y0 - s.y1) * W.follow;
    s.r0 += (tr - s.r0) * W.follow;
    s.r1 += (s.r0 - s.r1) * W.follow;
    s.t = this.freqT((c.currentFlapFreq || W.refFreq) / W.refFreq);
    return s;
  }

  /** 胸部仰角（rad）：翅膀與軀幹共用同一個基底，因此翅根不會脫離 */
  thoraxPitch(phase, amp) {
    const W = SPEC.anatomy.bodyWave;
    return amp * W.gain * W.thoraxPitchDeg * Math.PI / 180 * BodyWave.heave(phase);
  }
}

if (typeof window !== 'undefined') window.BodyWave = BodyWave;
if (typeof module !== 'undefined' && module.exports) module.exports = BodyWave;
