/**
 * sound-core.js
 * 蝗蜂與荒地的即時合成核心（純運算，不碰瀏覽器）。
 *  · swarmSynthCore() 整個函式會被轉成文字送進 AudioWorklet，所以內部不可引用外部變數
 *  · 每個聲音都對應一個構造：翼膜、氣孔、倒刺、甲片、鹽粒、爪、口器、嘴
 *  · 所有細節由亂數決定；不使用錄音
 * 單位：公分、秒、弧度
 */
function swarmSynthCore() {
  const PI = Math.PI, TAU = PI * 2, BLK = 32;
  let SR = 48000, rs = 0x1234567;
  // 時間常數以 48 kHz 調音；其他取樣率時換算成同樣的秒數
  let NG = 1, SG = 1, kPan, kLift, kEs, kEa, kEg, kStep, kShake, kFade, kFar, kNe, kStq, kLa, kLr, kGust, kRoll, kHush, kFeed, kLv, kDuck, kEnv, kVol;
  const tune = () => {
    const K = 48000 / SR, sm = (a) => 1 - Math.pow(1 - a, K), dk = (a) => Math.pow(a, K); NG = Math.sqrt(1 / K); SG = 1 / K;
    kPan = sm(0.0006); kLift = sm(0.0004); kEs = dk(0.99991); kEa = dk(0.99992); kEg = dk(0.99995); kStep = dk(0.9992); kShake = dk(0.99985); kFade = sm(0.0012); kFar = sm(0.004); kNe = dk(0.9955); kStq = dk(0.9998);
    kLa = sm(0.05); kLr = sm(0.00003); kGust = sm(0.0009); kRoll = dk(0.9985); kHush = sm(0.02); kFeed = sm(0.004); kLv = sm(0.006); kDuck = sm(0.01); kEnv = sm(0.004); kVol = sm(0.02);
  };
  const rnd = () => { rs ^= rs << 13; rs ^= rs >>> 17; rs ^= rs << 5; return (rs >>> 0) / 4294967296; };
  const nz = () => rnd() * 2 - 1;
  const rr = (a, b) => a + (b - a) * rnd();
  const cl = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
  const pw = (e, max) => Math.min(max, Math.pow(1 - rnd(), -e)) / max;       // 冪次分布：小的極多、大的極少
  const poisson = (rate, n) => rnd() < rate * n / SR;

  /** 模態：敲一下就依自己的音高衰減 */
  class Mode {
    constructor() { this.y1 = 0; this.y2 = 0; this.b = 0; this.c = 0; this.g = 0; }
    set(f, q) { f = Math.min(f, SR * 0.45); const w = TAU * f / SR, a = Math.exp(-PI * f / (q * SR)); this.c = 2 * a * Math.cos(w); this.b = a * a; this.g = Math.sin(w); return this; }
    tick(x) { const y = x * this.g + 1e-18 + this.c * this.y1 - this.b * this.y2; this.y2 = this.y1; this.y1 = y; return y; }
  }
  class Bank {
    constructor(n) { this.m = Array.from({ length: n }, () => new Mode()); this.a = new Float32Array(n); this.z = 0; }
    set(fs, qs, as, k = 1) { for (let i = 0; i < this.m.length; i++) { this.m[i].set(fs[i] * k, qs[i]); this.a[i] = as[i]; } return this; }
    tick(x) {
      if (x === 0) { if (this.z > 900) return 0; } else this.z = 0;
      const m = this.m, a = this.a, n = m.length; let s = 0; for (let i = 0; i < n; i++) s += m[i].tick(x) * a[i];
      if (s < 2e-6 && s > -2e-6) this.z++; else this.z = 0; return s;
    }
  }
  /** 狀態變數濾波器：可以每段改變頻率而不爆音 */
  class Svf {
    constructor() { this.s1 = 0; this.s2 = 0; this.set(1000, 1); }
    set(f, q) { this.g = Math.tan(PI * Math.min(f, SR * 0.45) / SR); this.k = 1 / q; this.d = 1 / (1 + this.g * (this.g + this.k)); return this; }
    _t(x) { x += 1e-18; const h = (x - (this.g + this.k) * this.s1 - this.s2) * this.d, b = this.g * h + this.s1; this.s1 = this.g * h + b; const l = this.g * b + this.s2; this.s2 = this.g * b + l; this.l = l; this.h = h; this.b = b * this.k; }
    bp(x) { this._t(x); return this.b; }
    lp(x) { this._t(x); return this.l; }
    hp(x) { this._t(x); return this.h; }
  }
  class Pole { constructor(f = 1000) { this.y = 0; this.set(f); } set(f) { this.a = 1 - Math.exp(-TAU * f / SR); return this; } tick(x) { return (this.y += this.a * (x + 1e-18 - this.y)); } }
  class Pink { constructor() { this.a = 0; this.b = 0; this.c = 0; } tick() { const w = nz(); this.a = 0.99765 * this.a + w * 0.099046; this.b = 0.963 * this.b + w * 0.2965164; this.c = 0.57 * this.c + w * 1.0526913; return (this.a + this.b + this.c + w * 0.1848) * 0.28; } }

  /** 翅膀的氣流底稿：共用一段噪聲，每隻每次拍翅都從隨機位置開始讀，所以不會重複 */
  const FL = 1 << 16, flow = new Float32Array(FL);
  const fillFlow = () => { const p = new Pink(); for (let i = 0; i < 4000; i++) p.tick(); for (let i = 0; i < FL; i++) flow[i] = p.tick(); };

  /** 位置：左右音量、雙耳時間差、距離造成的高頻衰減 */
  class Place {
    constructor() { this.buf = new Float32Array(64); this.i = 0; this.gl = 0; this.gr = 0; this.tl = 0; this.tr = 0; this.dl = 0; this.dr = 0; this.lp = new Pole(12000); this.lp2 = new Pole(12000); this.snap = true; }
    set(gain, pan, dist) {
      const p = cl(pan, -1, 1) * 0.85, a = (p + 1) * PI / 4;
      this.tl = gain * Math.cos(a) * 1.2; this.tr = gain * Math.sin(a) * 1.2;
      this.dl = Math.max(0, p) * 0.00062 * SR; this.dr = Math.max(0, -p) * 0.00062 * SR;
      const f = 900 + 15000 * Math.exp(-dist / 1900); this.lp.set(f); this.lp2.set(f * 1.4);
      if (this.snap) { this.gl = this.tl; this.gr = this.tr; this.snap = false; }
    }
    put(x, L, R, i) {
      x = this.lp2.tick(this.lp.tick(x));
      this.gl += (this.tl - this.gl) * kPan; this.gr += (this.tr - this.gr) * kPan;
      this.i = (this.i + 1) & 63; this.buf[this.i] = x;
      L[i] += this.buf[(this.i - (this.dl | 0)) & 63] * this.gl; R[i] += this.buf[(this.i - (this.dr | 0)) & 63] * this.gr;
    }
  }

  /** 一次事件裡的一串不規則小撞擊（揉皺、鹽殼、碎石共用） */
  class Burst {
    constructor() { this.e = 0; this.rate = 0; this.dec = 0; this.amp = 0; }
    fire(rate, sec, amp) { this.rate = rate; this.dec = Math.exp(-1 / (sec * SR)); this.e = 1; this.amp = amp; }
    tick() { if (this.e < 0.004) return 0; this.e *= this.dec; return rnd() < this.rate * this.e / SR ? (rnd() < 0.5 ? -1 : 1) * pw(0.6, 9) * this.amp * (0.4 + 0.6 * this.e) : 0; }
  }

  /** 地面：被風壓掀起、被爪子踩到時的聲音；砂＝細密、鹽＝脆亮、碎石＝一顆一顆 */
  class Ground {
    constructor() {
      this.sf = new Svf(); this.sf2 = new Svf(); this.salt = new Bank(4); this.stone = new Bank(4); this.es = 0; this.ea = 0; this.eg = 0; this.lift = 0; this.gx = 0; this.stepE = 0; this.cr = new Burst(); this.mix = { sand: 1, salt: 0, gravel: 0 }; this.saltOn = false; this.stOn = false;
      this.salt.set([3700, 5400, 7600, 10100], [14, 18, 16, 12], [0.7, 1, 0.8, 0.5]); this.stone.set([640, 1130, 1870, 3050], [9, 12, 12, 10], [0.8, 1, 0.7, 0.4]);
      this.sf.set(2600, 0.7); this.sf2.set(700, 0.6);
    }
    kick(e, s) { this.es += e * s.sand; this.ea += e * s.salt; this.eg += e * s.gravel; this.lift = 0; this.sf.set(rr(1900, 3300), 0.6); }
    step(e, s) {                                    // 爪子落下
      const k = rr(0.8, 1.25);
      this.stepE = e * (0.35 + 0.65 * s.sand);
      this.cr.fire(60 + 900 * s.salt + 160 * s.gravel, 0.035 + 0.07 * s.salt, e * (0.25 + 1.1 * s.salt + 0.9 * s.gravel));
      this.mix = s; this.stone.set([640 * k, 1130 * k, 1870 * k, 3050 * k], [9, 12, 12, 10], [0.8, 1, 0.7, 0.4]);
    }
    tick() {
      let y = 0;
      this.lift += (1 - this.lift) * kLift;          // 掀起需要一點時間
      if (this.es > 1e-4) { this.es *= kEs; y += this.sf.bp(nz() * NG) * this.es * this.lift * 0.9 * (0.75 + 0.5 * rnd()); }
      let x = 0;
      if (this.ea > 1e-4) { this.ea *= kEa; if (rnd() < 900 * this.ea / SR) x = nz() * (0.3 + 2.4 * pw(0.5, 6)); }
      { const c = this.cr.tick(), m = this.mix; if (c) { x += c * (0.25 + m.salt) * 2.2; this.gx = c * (0.4 + m.gravel) * 1.6; } }
      if (x || this.saltOn) { const q = this.salt.tick(x * 0.6); y += q; this.saltOn = Math.abs(q) > 1e-6; }
      let g = this.gx || 0; this.gx = 0;
      if (this.eg > 1e-4) { this.eg *= kEg; if (rnd() < 26 * this.eg / SR) { g += nz() * (0.5 + 3 * pw(0.5, 5)); const k = rr(0.6, 1.7); this.stone.set([640 * k, 1130 * k, 1870 * k, 3050 * k], [9, 12, 12, 10], [0.8, 1, 0.7, 0.4]); } }
      if (g || this.stOn) { const q = this.stone.tick(g); y += q; this.stOn = Math.abs(q) > 1e-6; }
      if (this.stepE > 1e-4) { this.stepE *= kStep; y += this.sf2.lp(nz() * NG) * this.stepE * 1.3; }
      return y;
    }
  }

  // ── 近處的一隻：持續發出的聲音 ──────────────────────────────
  class Near {
    constructor() {
      this.id = -1; this.place = new Place(); this.fade = 0; this.next = null; this.p = null;
      this.fp = 0; this.air = new Svf(); this.air2 = new Svf(); this.push = new Svf(); this.hole = new Svf(); this.hiss1 = new Svf(); this.hiss2 = new Svf(); this.hissN = new Svf();
      this.skin = new Bank(4); this.leather = new Bank(4); this.plate = new Bank(5); this.salt = new Bank(3); this.crk = [new Burst(), new Burst()];
      this.ground = new Ground(); this.suck = new Svf(); this.suck2 = new Svf(); this.pouch = new Bank(2);
      this.ph = 0; this.br = 0; this.v = 0; this.hv = 0; this.shake = 0; this.stick = 0; this.hush = 0; this.fg = 0; this.thump = 0; this.kickE = 0; this.flp = 0; this.fla = 0.6; this.rp = 0; this.ra = 0.5; this.sk = 0; this.skT = 0; this.skD = 0.4; this.skF = 400; this.skG = 1; this.gulp = 0;
      this.asym = 1; this.rasp = 50; this.f1 = 1750; this.f2 = 4300; this.flut = 20; this.amp0 = 1; this.snapAt = 0.3; this.quiet = 0;
    }
    take(p) {
      this.id = p.id; this.ph = p.phase; this.br = p.breath; this.place.snap = true;
      rs ^= (p.id * 2654435761) | 0; if (!rs) rs = 7;
      const k = 1 / p.size, j = () => rr(0.93, 1.07);
      // 每隻固定的身體音色：體型越大越低；磨損越多越沙啞
      this.skin.set([71 * j(), 113 * j(), 164 * j(), 232 * j()], [5, 6, 6, 5], [1, 0.9, 0.7, 0.6], k);
      this.leather.set([330 * j(), 610 * j(), 1080 * j(), 1900 * j()], [3, 3, 2.6, 2.2], [0.9, 1, 0.75, 0.45 + 0.3 * p.wear], k);
      this.plate.set([390 * j(), 720 * j(), 1240 * j(), 2060 * j(), 3300 * j()], [16, 20, 18, 14, 10], [0.7, 1, 0.8, 0.5, 0.3], k);
      this.salt.set([5200 * j(), 7400 * j(), 9800 * j()], [22, 20, 16], [1, 0.8, 0.5]);
      this.pouch.set([128 * j(), 214 * j()], [7, 6], [1, 0.7], k);
      this.asym = rr(0.85, 1.15); this.rasp = rr(38, 64); this.f1 = 1750 * k * j(); this.f2 = 4300 * k * j(); this.flut = rr(17, 29);
      this.amp0 = rr(0.85, 1.15); this.snapAt = rr(0.2, 0.55);
    }
    update(p) {
      if (p.id !== this.id) { this.next = p; if (this.fade < 0.01 || this.id < 0) { this.take(p); this.p = p; this.next = null; } else return; }
      this.p = p; this.next = null;
      let e = (p.phase - this.ph) % TAU; if (e > PI) e -= TAU; else if (e < -PI) e += TAU;
      this.ph += Math.abs(e) > 1.2 ? e : e * 0.35;                                  // 跟上畫面，但不跳動
      this.br = p.breath;
      this.place.set(p.gain, p.pan, p.dist);
    }
    render(L, R, o) {
      const p = this.p; if (!p) return;
      const tgt = this.next ? 0 : 1;
      if (this.next && this.fade < 0.01) { const q = this.next; this.take(q); this.p = q; this.next = null; this.place.set(q.gain, q.pan, q.dist); return; }
      const dt = BLK / SR, w = p.rate;
      const p0 = this.ph; this.ph += w * dt; this.br += p.breathRate * dt;
      this.hush += (p.hush - this.hush) * kHush; this.fg += (p.feed - this.fg) * kFeed;
      const act = p.fly * (1 - 0.6 * this.hush) * this.amp0;
      // 翅膀角速度：下拍重、上拍輕；後翅慢 0.3 弧度
      const vel = (f) => { const c = -Math.cos(f); return c > 0 ? c : -0.42 * c; };
      const v1 = vel(this.ph) * act, h1 = vel(this.ph - 0.3 - 0.08 * this.asym) * act;
      const strong = 0.8 + 0.45 * p.exert, inv = 1 / p.size;
      // 翼膜繃緊：下拍初段（前翅、後翅各一次）、上拍初段（很輕）
      const cross = (a) => { const x = (a - p0) / TAU; return Math.floor(x) !== Math.floor((a - this.ph) / TAU); };
      for (let q = 0; q < 2; q++) {
        if (cross(PI / 2 + this.snapAt + q * 0.36)) {
          const e = act * strong * rr(0.6, 1.25) * (q ? 0.65 : 1);
          this.crk[q].fire(rr(420, 900) * (0.8 + 0.7 * p.wear), rr(0.028, 0.06), 1.5 * e); this.shake += 0.8 * e;
          this.thump = 2.2 * e;
          if (!q && p.h < 330) this.kickE = e * 1.5 * Math.pow(1 - p.h / 330, 1.3);
          this.snapAt = cl(this.snapAt + rr(-0.12, 0.12), 0.15, 0.7);
        }
        if (cross(PI * 1.5 + 0.35 + q * 0.4)) { this.crk[q].fire(rr(200, 460), rr(0.02, 0.045), 0.55 * act * rr(0.5, 1.2)); this.shake += 0.3 * act; }
      }
      if (this.kickE) { this.ground.kick(this.kickE * 1.1, p.ground); this.kickE = 0; }
      const a0 = Math.pow(this.v, 2.1), a1 = Math.pow(v1, 2.1), b0 = Math.pow(this.hv, 2.1), b1 = Math.pow(h1, 2.1);
      this.fp += BLK; if (this.v < 0.12 && v1 < 0.12 && this.hv < 0.12 && h1 < 0.12) this.fp = (rnd() * FL) | 0;      // 翅膀轉向、氣流幾乎停住時換位置
      this.v = v1; this.hv = h1;
      const vm = (v1 + h1) * 0.5, gust = rr(0.9, 1.1);
      this.air.set((150 + 420 * v1) * inv * gust, 0.75); this.air2.set((230 + 760 * h1) * inv * gust, 0.9); this.push.set((84 + 90 * vm) * inv, 0.9);
      this.hole.set((520 + 1250 * vm) * inv * gust, 9);
      // 呼吸：呼氣長、吸氣短；屏息時全停；追擊時急促沙啞
      const s = Math.sin(this.br), ex = s > 0 ? Math.pow(s, 0.7) : 0, inh = s < 0 ? Math.pow(-s, 2.2) * 0.35 : 0;
      const hs = (ex + inh) * (1 - this.hush) * (0.16 + 0.22 * p.exert + 0.05 * this.fg);
      this.hiss1.set(this.f1 * (s > 0 ? 1 : 1.5) * gust, 2.4); this.hiss2.set(this.f2 * (s > 0 ? 1 : 1.25) * gust, 1.6);
      // 甲片：身體扭動越快，黏滑越密
      const tw = (p.twist * (1 - 0.8 * this.hush) + 0.3 * this.fg) * (0.75 + 0.5 * Math.abs(Math.sin(this.ph * 1.0 + 0.7)));
      const holeA = 0.5 * p.wear * p.wear, saltN = p.salt, wings = Math.max(a0, a1, b0, b1) > 1e-4, holes = wings && holeA > 0.02;
      if (this.fg > 0.02 && !this.sk && poisson(1.1, BLK)) { this.sk = 1; this.skT = 0; this.skD = rr(0.25, 0.7); this.skF = rr(300, 520); this.skG = rr(0.5, 1); }
      let flutter = 1;
      for (let i = 0; i < BLK; i++) {
        const t = i / BLK, pk = flow[(this.fp + i) & (FL - 1)], wh = nz() * NG;
        const A = a0 + (a1 - a0) * t, B = b0 + (b1 - b0) * t, S = A + B * 0.8;
        // 破碎邊緣的抖動：頻率不穩
        this.flp = (this.flp || 0) + this.flut * (0.7 + 0.8 * vm) * (1 + 0.5 * wh) / SR; if (this.flp > 1) { this.flp -= 1; this.fla = rr(0.35, 1); }
        if (!(i & 7)) flutter = 1 - (0.35 + 0.35 * p.wear) * this.fla * (0.5 + 0.5 * Math.cos(TAU * this.flp));
        let y = 0;
        if (wings) y = ((this.air.bp(pk) * 2.5 * A + this.air2.bp(pk) * 2.0 * B) * flutter + this.push.bp(pk) * S * 1.25) * strong + (holes ? this.hole.bp(wh) * S * holeA * 0.35 : 0);
        const c = this.crk[0].tick() + this.crk[1].tick();
        const th = this.thump; this.thump = 0;
        y += this.leather.tick(c + (th || 0) * 0.35) * 0.8 + this.skin.tick((th || 0) + c * 0.5) * 0.5;
        // 鹽粒
        this.shake *= kShake;
        const sx = rnd() < this.shake * saltN * 210 / SR ? nz() * pw(0.5, 5) * 2 : 0;
        y += this.salt.tick(sx) * 0.2;
        // 甲片黏滑
        this.stick -= tw * (28 + 120 * tw) / SR;
        let pl = 0;
        if (this.stick < 0 && tw > 0.05) { this.stick = rr(0.35, 1.9); pl = (0.25 + 1.3 * pw(0.55, 7)) * (0.3 + 0.8 * tw); if (rnd() < 0.05) pl *= 2.6; }
        y += this.plate.tick(pl * (1 + 0.7 * p.wear * wh)) * 0.17;
        // 氣孔
        if (hs > 1e-4) {
          this.rp = (this.rp || 0) + this.rasp * (1 + 0.35 * wh) / SR; if (this.rp > 1) { this.rp -= 1; this.ra = rr(0.2, 1); }
          const g = 1 - (0.25 + 0.4 * p.wear) * (this.ra || 0.5) * (this.rp < 0.4 ? 1 : 0);
          y += (this.hiss1.bp(wh) * 1.5 + this.hiss2.bp(wh) * 0.9) * hs * g;
        }
        // 進食：吸一口、氣泡、吞嚥、囊袋晃
        if (this.sk) {
          this.skT += 1 / SR; const u = this.skT / this.skD;
          if (u >= 1) { this.sk = 0; this.gulp = this.skG * this.fg; }
          else { const e = Math.sin(PI * u) * this.fg * this.skG; if (!(i & 15)) { this.suck.set(this.skF * (1 + 1.1 * u) * inv, 5); this.suck2.set(this.skF * 3.1 * (1 + 0.6 * u), 4); }
            const wet = rnd() < 95 / SR ? pw(0.6, 6) * 9 : 0; y += (this.suck.bp(wh + wet) * 1.0 + this.suck2.bp(wh * 0.5 + wet) * 0.55) * e; }
        }
        const gp = this.gulp || 0; this.gulp = 0;
        y += this.pouch.tick(gp * 1.5 + (this.fg > 0.05 ? wh * 0.012 * this.fg : 0)) * 0.6;
        y += this.ground.tick() * 1.15;
        this.fade += (tgt - this.fade) * kFade;
        this.place.put(y * this.fade * 0.5, L, R, o + i);
      }
    }
  }

  // ── 中距離：只有拍翅 ──
  class Mid {
    constructor() { this.id = -1; this.place = new Place(); this.f = new Svf(); this.f2 = new Svf(); this.fp = 0; this.fade = 0; this.v = 0; this.ph = 0; this.k = 1; this.p = null; this.next = null; this.at = 0.3; this.c = new Burst(); this.l = new Bank(2); }
    update(p) {
      if (p.id !== this.id) { if (this.fade > 0.02 && this.id >= 0) { this.next = p; return; } this.id = p.id; this.ph = p.phase; this.k = 1 / p.size; this.place.snap = true; this.at = rr(0.2, 0.6); this.l.set([300 * rr(0.8, 1.2), 720 * rr(0.8, 1.2)], [3, 2.5], [1, 0.7], this.k); }
      this.p = p; this.next = null;
      let e = (p.phase - this.ph) % TAU; if (e > PI) e -= TAU; else if (e < -PI) e += TAU;
      this.ph += Math.abs(e) > 1.2 ? e : e * 0.35; this.place.set(p.gain, p.pan, p.dist);
    }
    render(L, R, o) {
      const p = this.p; if (!p) return;
      if ((p.gain <= 0 && this.fade < 0.001) || (p.fly < 0.01 && this.v < 0.001)) { this.ph += p.rate * BLK / SR; return; }
      const tgt = this.next || p.gain <= 0 ? 0 : 1, p0 = this.ph; this.ph += p.rate * BLK / SR;
      const c = -Math.cos(this.ph), v = (c > 0 ? c : -0.4 * c) * p.fly * (0.8 + 0.4 * p.exert), a0 = this.v * this.v, a1 = v * v; this.fp += BLK; if (this.v < 0.12 && v < 0.12) this.fp = (rnd() * FL) | 0; this.v = v;
      const x = PI / 2 + this.at; if (Math.floor((x - p0) / TAU) !== Math.floor((x - this.ph) / TAU)) { this.c.fire(rr(250, 600), 0.04, 1.4 * p.fly * rr(0.6, 1.2)); this.at = rr(0.2, 0.6); }
      this.f.set((130 + 420 * v) * this.k, 0.7);
      for (let i = 0; i < BLK; i++) {
        const a = a0 + (a1 - a0) * i / BLK; this.fade += (tgt - this.fade) * kFade;
        this.place.put((this.f.bp(flow[(this.fp + i) & (FL - 1)]) * 4.2 * a + this.l.tick(this.c.tick()) * 0.7) * this.fade * 0.5, L, R, o + i);
      }
    }
  }

  // ── 遠處：幾十隻不同步的拍翅疊成滾動的低吼 ──
  class Far {
    constructor() {
      this.n = 44; this.a = Array.from({ length: this.n }, () => ({ ph: rnd() * TAU, r: rr(0.82, 1.2), pan: nz(), g: Math.pow(rnd(), 1.5) + 0.25, dr: nz() }));
      this.pk = [new Pink(), new Pink()]; this.b = [0, 1].map(() => [new Svf().set(95, 0.7), new Svf().set(230, 0.8), new Svf().set(560, 0.8), new Svf().set(1500, 0.7)]);
      this.g = [[0, 0, 0, 0], [0, 0, 0, 0]]; this.t = [[0, 0, 0, 0], [0, 0, 0, 0]]; this.lv = 0; this.duck = 0; this.sw = 0; this.p = { n: 0, level: 0, pan: 0, spread: 1, rate: 8, exert: 0, over: 0, bright: 0.3 };
    }
    render(L, R, o, duck) {
      const p = this.p, dt = BLK / SR; this.lv += (p.level - this.lv) * kLv; this.duck += (duck - this.duck) * kDuck;
      if (this.lv < 1e-5) return;
      const N = Math.min(this.n, Math.ceil(p.n)), T = this.t; for (const q of T) q.fill(0);
      this.sw += nz() * 0.02 - this.sw * 0.0015;                                                    // 整群的緩慢起伏
      for (let i = 0; i < N; i++) {
        const c = this.a[i]; c.dr += nz() * 0.03 - c.dr * 0.004; c.ph += p.rate * c.r * (1 + 0.12 * c.dr) * dt;
        const s = -Math.cos(c.ph), v = s > 0 ? s : -0.35 * s, e = v * v * c.g, pn = cl(p.pan + c.pan * p.spread, -1, 1) * 0.8, l = Math.sqrt(0.5 - 0.5 * pn) * e, r = Math.sqrt(0.5 + 0.5 * pn) * e;
        const k0 = 0.8 + 0.9 * p.over, k2 = v * (0.5 + 0.7 * p.exert), k3 = v * v * p.bright;
        T[0][0] += l * k0; T[0][1] += l; T[0][2] += l * k2; T[0][3] += l * k3; T[1][0] += r * k0; T[1][1] += r; T[1][2] += r * k2; T[1][3] += r * k3;
      }
      const nm = this.lv * (1 + cl(this.sw, -0.5, 0.6)) / Math.sqrt(Math.max(4, N)), dk = [1, 1 - 0.45 * this.duck, 1 - 0.5 * this.duck, 1];
      for (let ch = 0; ch < 2; ch++) {
        const G = this.g[ch], Q = T[ch], B = this.b[ch], P = this.pk[ch], out = ch ? R : L, gain = [0.7, 1.25, 1.5, 1.3];
        for (let k = 0; k < 4; k++) Q[k] *= nm * dk[k] * gain[k];
        for (let i = 0; i < BLK; i++) { const x = P.tick(); let y = 0; for (let k = 0; k < 4; k++) { G[k] += (Q[k] - G[k]) * kFar; y += B[k].bp(x) * G[k]; } out[o + i] += y; }
      }
    }
  }

  // ── 一次性的聲音 ──────────────────────────────────────────
  class Shot {
    constructor() { this.on = false; this.place = new Place(); this.bk = new Bank(6); this.f = new Svf(); this.f2 = new Svf(); this.f3 = new Svf(); this.pk = new Pink(); this.gd = new Ground(); this.tube = new Float32Array(1024); }
    start(e) {
      this.on = true; this.e = e; this.t = 0; this.q = 0; this.place.snap = true; this.place.set(e.gain, e.pan, e.dist); this.kind = e.kind; const k = 1 / (e.size || 1), j = () => rr(0.92, 1.08);
      if (e.kind === 'scrape') {
        // 倒刺刮前翅：17 根刺，間距不均、有缺；刺之間還有翅脈的細紋
        this.bk.set([285 * j(), 498 * j(), 830 * j(), 1370 * j(), 2240 * j(), 3500 * j()], [13, 17, 20, 18, 14, 10], [0.7, 1, 0.9, 0.75, 0.45, 0.25], k);
        const syl = e.syl || 1 + Math.floor(rnd() * 3); this.hits = []; let t = 0;
        for (let s = 0; s < syl; s++) {
          const D = rr(0.2, 0.42) * (e.slow || 1), up = rnd() < 0.35, a = rr(0.6, 1.1) * (up ? 0.55 : 1); let x = 0;
          for (let i = 0; i < 17; i++) {
            x += rr(0.55, 1.5); if (rnd() < 0.08 + 0.2 * (e.wear || 0)) continue;
            const u = cl(x / 17.5, 0, 1), tt = t + D * (0.5 - Math.asin(1 - 2 * u) / PI) + rr(-0.002, 0.002), am = a * (0.35 + 0.65 * Math.sin(PI * cl(u, 0.05, 0.95))) * rr(0.45, 1.2);
            this.hits.push([tt, am]); const m = 1 + Math.floor(rnd() * 4); for (let q = 0; q < m; q++) this.hits.push([tt + rr(0.002, 0.015), am * rr(0.05, 0.22)]);
          }
          t += D + rr(0.05, 0.2);
        }
        this.hits.sort((a, b) => a[0] - b[0]); this.len = t + 0.25; this.hi = 0; this.f.set(2600 * k, 0.8); this.ne = 0;
      } else if (e.kind === 'burst') { this.len = rr(0.55, 1.2); this.f.set(1500 * k * j(), 1.8); this.f2.set(3900 * k * j(), 1.3); this.f3.set(7200, 1.2); this.rate = rr(45, 85); }
      else if (e.kind === 'land') {
        this.hits = Array.from({ length: 6 }, (_, i) => [i < 2 ? rr(0, 0.05) : rr(0.05, 0.32), rr(0.5, 1.15) * (i < 2 ? 1.2 : 0.8)]).sort((a, b) => a[0] - b[0]); if (rnd() < 0.6) this.hits.push([rr(0.36, 0.7), rr(0.2, 0.5)]);
        this.hi = 0; this.len = 1.6; this.bk.set([170 * j(), 420 * j(), 880 * j(), 1540 * j(), 2600 * j(), 4100 * j()], [5, 9, 12, 11, 8, 6], [1, 0.7, 0.6, 0.45, 0.3, 0.2], k);
      } else if (e.kind === 'sting') { this.len = 0.9; { const w = () => rr(0.76, 1.3); this.bk.set([210 * w(), 460 * w(), 930 * w(), 1700 * w(), 2900 * w(), 4600 * w()], [4, 5, 6, 6, 5, 4], [rr(0.5, 1), rr(0.4, 1), rr(0.3, 0.9), rr(0.2, 0.8), rr(0.1, 0.6), rr(0.05, 0.4)], k); } this.cr = new Burst(); this.jab = Array.from({ length: 3 + Math.floor(rnd() * 4) }, (_, i) => [i ? rr(0.001, 0.03) : 0, nz() * 1.1 + (i ? 0 : 0.5)]).sort((a, b) => a[0] - b[0]); this.hi = 0; this.out = rr(0.17, 0.34); this.f.set(520, 3); this.did = 0; }
      else if (e.kind === 'moan' || e.kind === 'howl') {
        this.hw = e.kind === 'howl' ? 1 : 0; this.len = e.len || (this.hw ? rr(1.2, 2.4) : rr(1.3, 2.7)); this.f0 = (e.f0 || 88) * rr(0.95, 1.05) * (this.hw ? rr(1.45, 1.8) : 1); this.gp = 0; this.ga = 0.6; this.gr = rr(27, 44); this.rise = rr(0.25, 0.6); this.vb = rr(3.5, 6); this.hq = 0; this.ha = 1 - Math.exp(-TAU * 330 / SR); this.ph = 0; this.sub = 0; this.brk = rr(0.35, 0.8); this.d0 = rr(-0.05, 0.12); this.d1 = rr(0.1, 0.3); this.jt = 0; this.ti = 0; this.r1 = 0; this.v0 = rnd(); this.v1 = rnd();
        this.tube.fill(0); this.tl = Math.round(SR / (2 * 205 * k)); this.nl = new Pole(2600); this.hl = new Pole(330); this.bk.set([158 * k, 262 * k, 2050, 2900, 3700, 5200], [3, 4, 7, 7, 6, 5], [0.12, 0.2, 0, 0, 0, 0]); this.pr = 0; this.fr = new Svf().set(2350 * k, 5);
      } else if (e.kind === 'thunder') { this.len = 7; this.arr = Array.from({ length: 9 }, (_, i) => [i ? Math.pow(rnd(), 1.4) * 4 : 0, i ? rr(0.15, 0.7) : 1, rr(0.12, 0.9)]); this.f.set(70, 0.7); this.f2.set(230, 0.5); }
      else if (e.kind === 'meteor') { this.len = 5; this.f.set(48, 0.9); this.f2.set(300, 0.6); this.cr = new Burst(); this.cr.fire(300, 0.6, 1.2); this.bk.set([52, 88, 146, 310, 720, 1700], [4, 5, 5, 6, 7, 6], [0.5, 0.8, 1, 0.8, 0.5, 0.3]); this.pr = 1; }
      else if (e.kind === 'twig') { this.len = 0.6; this.cr = new Burst(); this.cr.fire(260, 0.05, 1.5); this.bk.set([480 * j(), 930 * j(), 1650 * j(), 2700 * j(), 4100 * j(), 6100], [9, 11, 11, 10, 8, 6], [0.8, 1, 0.8, 0.5, 0.3, 0.2]); this.pr = 1; }
    }
    render(L, R, o) {
      const e = this.e, k = this.kind, dt = 1 / SR, t0 = this.t;
      if (k === 'burst') { const u = this.t / this.len; this.f.set((1900 - 700 * u) / (e.size || 1) * rr(0.95, 1.05), 1.7); }
      if (k === 'moan' || k === 'howl') this._vowel();
      for (let i = 0; i < BLK; i++, this.t += dt) {
        const t = this.t; let y = 0;
        if (k === 'scrape') {
          let x = 0; while (this.hi < this.hits.length && this.hits[this.hi][0] <= t) { const h = this.hits[this.hi++]; x += h[1] * (rnd() < 0.5 ? 1 : -1) * 1.8; this.ne = Math.max(this.ne, h[1]); }
          this.ne *= kNe; y = this.bk.tick(x) * 0.5 + this.f.bp(nz() * NG) * this.ne * 0.32;
        } else if (k === 'burst') {
          const u = t / this.len, a = Math.min(1, t / 0.018) * Math.pow(Math.max(0, 1 - u), 1.6), w = nz() * NG; this.q += this.rate * (1 - 0.4 * u) * (1 + 0.4 * w) * dt; if (this.q > 1) { this.q -= 1; this.ra = rr(0.25, 1); }
          y = (this.f.bp(w) * 1.5 + this.f2.bp(w) * 1.1 + this.f3.bp(w) * 0.35) * a * (1 - 0.6 * (this.ra || 0.5) * (this.q < 0.45 ? 1 : 0)) * 0.8;
        } else if (k === 'land') {
          let x = 0; while (this.hi < this.hits.length && this.hits[this.hi][0] <= t) { const h = this.hits[this.hi++][1]; x += h; this.gd.step(h * (0.8 + 0.3 * (e.size || 1)), e.ground); if (rnd() < 0.5) this.gd.kick(h * 0.25, e.ground); }
          y = this.bk.tick(x * (0.35 + 0.65 * Math.max(e.ground.gravel, e.ground.salt * 0.7)) * 1.4) * 0.6 + this.gd.tick() * (0.42 + 1.9 * e.ground.sand + 0.25 * e.ground.gravel);
        } else if (k === 'sting') {
          let x = 0; if (!this.did) { this.did = 1; this.cr.fire(rr(300, 750), rr(0.03, 0.08), 1.3); } while (this.hi < this.jab.length && this.jab[this.hi][0] <= t) x += this.jab[this.hi++][1];
          if (this.did === 1 && t > this.out) { this.did = 2; this.cr.fire(300, 0.12, 0.7); this.q = 1; } this.q *= kStq;
          y = this.bk.tick(x + this.cr.tick()) * 0.6 + this.f.bp(nz() * NG) * this.q * 0.3 * (0.5 + 0.5 * Math.sin(t * 95 + 3 * Math.sin(t * 31)));
        } else if (k === 'moan' || k === 'howl') y = this._moan(t);
        else if (k === 'thunder') { let a = 0; for (const q of this.arr) if (t > q[0]) a += q[1] * Math.exp(-(t - q[0]) / q[2]) * Math.min(1, (t - q[0]) / 0.012); const n = this.pk.tick(); y = (this.f.lp(n) * 1.5 + this.f2.bp(n) * 2.6 * Math.exp(-t / 2.2)) * a * Math.min(1, (this.len - t)); }
        else if (k === 'meteor') { const x = this.pr; this.pr = 0; y = this.bk.tick(x * 2.6 + this.cr.tick()) * 0.8 + (this.f.lp(this.pk.tick()) * 0.9 * Math.exp(-t / 1.3) + this.f2.bp(this.pk.tick()) * 3.2 * Math.exp(-t / 0.55)) * Math.min(1, t / 0.01) * Math.min(1, this.len - t); }
        else if (k === 'twig') { const x = this.pr; this.pr = 0; y = this.bk.tick(x * 1.6 + this.cr.tick()) * 0.5; }
        this.place.put(y * 0.5, L, R, o + i);
      }
      if (this.t > this.len + 0.15) this.on = false;
    }
    /** 喉音：聲帶不規則地打顫，起頭與結尾最粗 */
    _growl(w, u) { this.gp += this.gr * (1 + 0.5 * w) / SR; if (this.gp > 1) { this.gp -= 1; this.ga = rr(0.15, 1); } return 1.9 * (1 - (0.35 + 0.4 * Math.abs(2 * u - 1)) * this.ga * (0.5 + 0.5 * Math.cos(TAU * this.gp))); }
    /** 口形在「嗚」與「呃」之間緩慢移動；嘴幾乎不張 */
    _vowel() { const u = cl(this.t / this.len), v = this.v0 + (this.v1 - this.v0) * u, k = 1 / (this.e.size || 1), op = Math.sin(PI * Math.pow(u, 0.7)); if (this.hw) { this.f.set((360 + 120 * v + 330 * op) * k, 4); this.f2.set((900 + 260 * v + 420 * op) * k, 5); return; } this.f.set((330 + 190 * v + 110 * op) * k, 5); this.f2.set((720 + 430 * v + 150 * op) * k, 7); }
    /** 唇褶振動：開合的脈衝 ＋ 管腔反射回來影響下一次開合 ＋ 從縫隙漏出的氣 */
    _moan(t) {
      const u = t / this.len; if (u >= 1) return 0;
      const env = Math.pow(Math.sin(PI * Math.pow(u, 0.62)), 1.15), w = nz() * NG; this.jt += w * 0.004 - this.jt * 0.0009; this.slow = (this.slow || 0) + nz() * 0.0008 - (this.slow || 0) * 0.00012;
      const f = this.f0 * (1 + this.d0 * Math.sin(PI * u) - this.d1 * u * u + 0.35 * this.jt + 0.6 * this.slow) * (1 + 0.05 * this.r1) * (this.hw ? 1 + this.rise * Math.sin(PI * Math.pow(u, 0.55)) + 0.03 * Math.sin(TAU * this.vb * t) * u : 1);
      this.ph += f / SR; if (this.ph >= 1) { this.ph -= 1; this.sub ^= 1; this.amp = rr(0.82, 1.1) * (this.sub ? 1 - 0.55 * cl((u - this.brk) * 5) : 1); }
      const x = this.ph, g = x < 0.42 ? 0.5 - 0.5 * Math.cos(PI * x / 0.42) : x < 0.55 ? Math.cos(PI / 2 * (x - 0.42) / 0.13) : 0, src = (g - (this.pg || 0)) * 17 * SG * (this.amp || 1); this.pg = g;
      const air = this.nl.tick(w) * (0.1 + 0.55 * g) * (0.8 + 0.8 * Math.abs(u - 0.5));
      const inp = src + air * 0.8; this.ti = (this.ti + 1) & 1023; const back = this.tube[(this.ti - this.tl) & 1023]; this.r1 = this.r1 * 0.55 + back * -0.45; this.tube[this.ti] = inp + this.r1 * 0.62;
      const s0 = inp + this.r1, s = (s0 - this.hl.tick(s0)) * 1.9; if (this.hw) { const q = this.f.bp(s) * 1.5 + this.f2.bp(s) * 3.4 + this.fr.bp(s) * 1.1 + this.bk.tick(s) * 0.2 + air * 0.4; this.hq = (this.hq || 0) + (q - (this.hq || 0)) * this.ha; return (q - this.hq * 0.8) * env * 1.05 * this._growl(w, u); } return (this.f.bp(s) * 1.7 + this.f2.bp(s) * 1.5 + this.fr.bp(s) * 0.55 + this.bk.tick(s) * 0.2 + air * 0.16) * env * 0.8 * (this.hw ? this._growl(w, u) : 1);
    }
  }

  // ── 荒地 ──────────────────────────────────────────────────
  class Env {
    constructor() {
      this.pk = [new Pink(), new Pink()]; this.lo = [new Svf(), new Svf()]; this.md = [new Svf(), new Svf()]; this.hw = [new Svf(), new Svf()]; this.hw2 = new Svf(); this.sd = [new Svf(), new Svf()]; this.st = [new Svf(), new Svf()]; this.rf = new Svf().set(170, 0.6);
      this.salt = [new Bank(3), new Bank(3)]; this.stone = [new Bank(3), new Bank(3)]; this.fire = new Bank(3).set([700, 1500, 3100], [4, 5, 4], [0.8, 1, 0.7]);
      for (const b of this.salt) b.set([4100 * rr(0.9, 1.1), 6300, 9100], [18, 18, 14], [1, 0.8, 0.5]); for (const b of this.stone) b.set([760, 1500, 2700], [10, 12, 10], [1, 0.7, 0.4]);
      this.gust = 0.3; this.gt = 0.3; this.T = 0; this.slow = 0; this.g = {}; this.p = { wind: 0.6, sand: 0.5, salt: 0, gravel: 0.3, pillar: 0, vent: 0, ventPan: 0, fire: 0, firePan: 0, apoc: 0 }; this.roll = 0; this.pan = 0.5;
    }
    render(L, R, o) {
      const p = this.p, G = this.g; for (const k in p) G[k] = (G[k] === undefined ? p[k] : G[k] + (p[k] - G[k]) * kEnv);
      this.T -= BLK / SR; if (this.T < 0) { this.T = rr(0.5, 4.5); this.gt = rnd() < 0.3 ? rr(0.6, 1) : rr(0.08, 0.5); }                 // 陣風：來去不定，常常幾乎停住
      this.gust += (this.gt - this.gust) * kGust; this.slow += nz() * 0.01 - this.slow * 0.001; const w = G.wind * cl(this.gust + 0.15 * this.slow, 0.03, 1.2);
      const dk = 1 - 0.35 * G.apoc;
      for (let c = 0; c < 2; c++) { this.lo[c].set((130 + 150 * w) * dk, 0.6); this.md[c].set((300 + 520 * w + 60 * c) * dk, 0.55); this.hw[c].set((105 + 85 * w + 9 * c) * dk, 9); this.sd[c].set(3600 + 2600 * w, 0.7); this.st[c].set(2300, 0.6); }
      this.hw2.set((208 + 150 * w) * dk, 13);
      const sl = w * w * G.sand * (1 - 0.5 * G.apoc);
      if (poisson(0.1 * G.gravel * (0.3 + w * 2), BLK)) { this.roll = rr(0.4, 1); this.pan = rnd(); }
      this.roll *= kRoll; const pil = G.pillar > 0.01, dst = sl > 1e-4, ven = G.vent > 0.01;
      for (let i = 0; i < BLK; i++) {
        const a0 = this.pk[0].tick(), a1 = this.pk[1].tick(), hh = pil ? this.hw2.bp((a0 + a1) * 0.5) * G.pillar * w * w * 1.5 : 0, fr = (rnd() < G.fire * 38 / SR ? nz() * 5 * pw(0.6, 8) : 0), ff = this.fire.tick(fr) * 0.35 + (G.fire > 0.01 ? this.rf.lp(a0) * G.fire * 0.5 : 0);
        for (let c = 0; c < 2; c++) {
          const n = nz() * NG, out = c ? R : L; const ac = c ? a1 : a0; let y = this.lo[c].bp(ac) * 0.6 * w + this.md[c].bp(ac) * 0.95 * w * w + (pil ? this.hw[c].bp(ac) * G.pillar * w * 1.7 : 0) + hh;
          if (dst) y += this.sd[c].bp(n) * sl * 0.3;
          const sx = rnd() < G.salt * (2 + 60 * w * w) / SR ? nz() * (0.3 + 2.6 * pw(0.6, 8)) : 0; y += this.salt[c].tick(sx) * 0.1;
          const pn = c ? this.pan : 1 - this.pan, gx = rnd() < this.roll * 13 / SR ? nz() * pw(0.5, 5) * 2.2 * pn : 0; y += this.stone[c].tick(gx) * 0.16;
          if (ven) y += this.st[c].bp(n) * G.vent * 0.22 * (0.5 + (c ? G.ventPan : -G.ventPan) * 0.45) * (0.85 + 0.3 * rnd());
          y += ff * (0.5 + (c ? G.firePan : -G.firePan) * 0.45);
          out[o + i] += y;
        }
      }
    }
  }

  class SwarmSynth {
    constructor(sr, seed = 1) {
      SR = sr; tune(); rs = (Math.imul(seed + 1, 2654435761) | 0) || 1; fillFlow();
      this.near = Array.from({ length: 6 }, () => new Near()); this.mid = Array.from({ length: 24 }, () => new Mid()); this.far = new Far(); this.env = new Env(); this.shots = Array.from({ length: 20 }, () => new Shot());
      this.vol = { master: 0.8, creature: 1, swarm: 1, env: 1 }; this.sv = { ...this.vol }; this.maxMid = 24;
      const n = this.eN = SR > 34000 ? 1 << 17 : 1 << 16; this.el = new Float32Array(n); this.er = new Float32Array(n); this.ei = 0;
      this.taps = Array.from({ length: 9 }, () => [Math.floor(rr(0.21, 1.9) * SR), Math.floor(rr(0.21, 1.9) * SR), rr(0.3, 1) * (rnd() < 0.5 ? -1 : 1)]);           // 遠處岩壁：稀疏的回聲
      this.elp = [new Pole(1500), new Pole(1300)]; this.hp = [new Svf().set(30, 0.7), new Svf().set(30, 0.7)]; this.lim = 1;
      this.A = [0, 1, 2].map(() => [new Float32Array(BLK), new Float32Array(BLK)]);
      this.peak = 0;
    }
    msg(m) {
      if (m.near) { for (let i = 0; i < 6; i++) { const p = m.near[i]; if (p) this.near[i].update(p); else if (this.near[i].p) { this.near[i].place.tl = 0; this.near[i].place.tr = 0; } } }
      if (m.mid) for (let i = 0; i < 24; i++) { const p = m.mid[i]; if (p && i < this.maxMid) this.mid[i].update(p); else if (this.mid[i].p) this.mid[i].p.gain = 0; }
      if (m.far) Object.assign(this.far.p, m.far);
      if (m.env) Object.assign(this.env.p, m.env);
      if (m.vol) Object.assign(this.vol, m.vol);
      if (m.shot) for (const e of m.shot) { let s = this.shots.find((x) => !x.on); if (!s) s = this.shots.reduce((a, b) => (a.t / a.len > b.t / b.len ? a : b)); s.start(e); }
      if (m.maxMid !== undefined) this.maxMid = m.maxMid;
      if (m.solo !== undefined) this.solo = m.solo;
    }
    /** L、R 長度須為 32 的倍數 */
    render(L, R) {
      const v = this.vol, s = this.sv, [C, S, E] = this.A;
      for (let o = 0; o < L.length; o += BLK) {
        for (const b of this.A) { b[0].fill(0); b[1].fill(0); }
        for (const x of this.near) x.render(C[0], C[1], 0);
        let moan = 0; for (const x of this.shots) if (x.on) { x.render(C[0], C[1], 0); if (x.kind === 'moan' || x.kind === 'howl') moan = 1; }
        for (const x of this.mid) x.render(S[0], S[1], 0);
        this.far.render(S[0], S[1], 0, moan); this.env.render(E[0], E[1], 0);
        for (const k in s) s[k] += (v[k] - s[k]) * kVol;
        for (let i = 0; i < BLK; i++) {
          let l = C[0][i] * s.creature * 0.6 + S[0][i] * s.swarm * 0.55, r = C[1][i] * s.creature * 0.6 + S[1][i] * s.swarm * 0.55;
          const ei = this.ei = (this.ei + 1) & (this.eN - 1); this.el[ei] = l; this.er[ei] = r; let wl = 0, wr = 0;
          for (const q of this.taps) { wl += this.er[(ei - q[0]) & (this.eN - 1)] * q[2]; wr += this.el[(ei - q[1]) & (this.eN - 1)] * q[2]; }
          l += this.elp[0].tick(wl) * 0.055 + E[0][i] * s.env; r += this.elp[1].tick(wr) * 0.055 + E[1][i] * s.env;
          l = this.hp[0].hp(l) * s.master * 0.95; r = this.hp[1].hp(r) * s.master * 0.95;
          const pk = Math.max(Math.abs(l), Math.abs(r)) * this.lim; this.lim += pk > 0.8 ? (0.8 / (pk / this.lim) - this.lim) * kLa : (1 - this.lim) * kLr;     // 壓限：大聲時收、慢慢放
          l *= this.lim; r *= this.lim; L[o + i] = l > 0.7 || l < -0.7 ? Math.sign(l) * (0.7 + 0.28 * Math.tanh((Math.abs(l) - 0.7) / 0.28)) : l; R[o + i] = r > 0.7 || r < -0.7 ? Math.sign(r) * (0.7 + 0.28 * Math.tanh((Math.abs(r) - 0.7) / 0.28)) : r;
        }
      }
    }
  }
  return SwarmSynth;
}
if (typeof module !== 'undefined' && module.exports) module.exports = swarmSynthCore;
