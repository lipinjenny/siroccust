/**
 * world.js
 * 3D 空間世界環境系統：
 * 1. 座標約定：Y 軸向上為正，海平面/地表基準為 Y = SPEC.world.seaLevel (0 cm)
 * 2. 空間尺度：6000cm 立方世界 (SPEC.world.size: 6000)，地表網格線間距 60cm (SPEC.world.gridCell: 60)
 * 3. 3D 野火偶發生成與熱場驚擾球 (fireRadius: 300cm)
 * 4. 3D 空間雜湊網格 (SpatialHashGrid3D)：支援 150 隻生物 O(N) 高速鄰居查詢，維持 50+ FPS
 * 所有數值嚴格由 SPEC 物件讀取，禁止硬編碼數值。
 */

// 格線顏色快取（hex → 正規化 RGB，供 fragment shader uniform，避免每幀配置）
let _gridColorCache = null;
function _gridLineColor() {
  if (_gridColorCache) return _gridColorCache;
  const c = color(SPEC.world.colorGrid);
  _gridColorCache = [red(c) / 255, green(c) / 255, blue(c) / 255];
  return _gridColorCache;
}

class SpatialHashGrid3D {
  /**
   * @param {number} cellSize - 3D 空間網格立方體邊長 (cm)
   */
  constructor(cellSize) {
    this.cellSize = cellSize;
    this.grid = new Map();
  }

  clear() {
    this.grid.clear();
  }

  _getKey(x, y, z) {
    return this._keyOf(Math.floor(x / this.cellSize), Math.floor(y / this.cellSize), Math.floor(z / this.cellSize));
  }

  /** 由 (ix, iy, iz) 組成整數 key（各軸偏移 1024、基底 2048，雙精度內精確） */
  _keyOf(ix, iy, iz) {
    return ((ix + 1024) * 2048 + (iy + 1024)) * 2048 + (iz + 1024);
  }

  /** 每幀可依最大感知半徑重設格子大小（規格：格子大小 = perception） */
  setCellSize(size) {
    this.cellSize = size;
  }

  /**
   * 不配置陣列的鄰居走訪：對半徑 radius 內所在格子中的每個實體呼叫 fn
   * （僅掃 3×3×3 格；cellSize ≥ radius 時保證涵蓋）
   */
  forEachNear(x, y, z, radius, fn) {
    const cs = this.cellSize;
    const x0 = Math.floor((x - radius) / cs), x1 = Math.floor((x + radius) / cs);
    const y0 = Math.floor((y - radius) / cs), y1 = Math.floor((y + radius) / cs);
    const z0 = Math.floor((z - radius) / cs), z1 = Math.floor((z + radius) / cs);
    let visited = 0;
    for (let c = x0; c <= x1; c++) {
      for (let r = y0; r <= y1; r++) {
        for (let d = z0; d <= z1; d++) {
          const cell = this.grid.get(this._keyOf(c, r, d));
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) fn(cell[i]);
          visited += cell.length;
        }
      }
    }
    return visited;
  }

  insert(entity) {
    const key = this._getKey(entity.pos.x, entity.pos.y, entity.pos.z);
    if (!this.grid.has(key)) {
      this.grid.set(key, []);
    }
    this.grid.get(key).push(entity);
  }

  query(x, y, z, radius) {
    const neighbors = [];
    const minCol = Math.floor((x - radius) / this.cellSize);
    const maxCol = Math.floor((x + radius) / this.cellSize);
    const minRow = Math.floor((y - radius) / this.cellSize);
    const maxRow = Math.floor((y + radius) / this.cellSize);
    const minDep = Math.floor((z - radius) / this.cellSize);
    const maxDep = Math.floor((z + radius) / this.cellSize);

    for (let c = minCol; c <= maxCol; c++) {
      for (let r = minRow; r <= maxRow; r++) {
        for (let d = minDep; d <= maxDep; d++) {
          const cell = this.grid.get(this._keyOf(c, r, d));
          if (cell) {
            for (let i = 0; i < cell.length; i++) {
              neighbors.push(cell[i]);
            }
          }
        }
      }
    }
    return neighbors;
  }
}

// ═════════════════════════════════════════════════════════════════════
//  Stage 8：人類消失 1 億年後的溫室超大陸
//  World = 天空 + 霧 + 地形（鹽沼）+ 水面 + 植物 + 野火（細胞自動機）+ 粒子 + 地下剖面
//  theme：'greenhouse'（乳白溫室，預設）｜'apocalypse'（天啟：黑太陽、血月、火湖、熔岩裂縫、惡魔蛙、流星）
//  所有數值由 SPEC.env / SPEC.world 讀取
// ═════════════════════════════════════════════════════════════════════

/** 十六進位色 → [0..1]×3 */
function envRGB(hex) {
  const c = color(hex);
  return [red(c) / 255, green(c) / 255, blue(c) / 255];
}

/** 逐頂點烘焙顏色：fn(位置, 法線) → rgb */
function envBake(g, fn) {
  g.vertexColors.length = 0;
  for (let i = 0; i < g.vertices.length; i++) {
    const v = g.vertices[i];
    const n = g.vertexNormals[i] || { x: 0, y: 1, z: 0 };
    const c = fn([v.x, v.y, v.z], [n.x, n.y, n.z]);
    g.vertexColors.push(Math.min(1, c[0]), Math.min(1, c[1]), Math.min(1, c[2]), 1);
  }
  g.vertexColors.isDefault = false;
  return g;
}

/** smoothstep（p5 未提供全域版本） */
function envSmooth(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 可重現的 2D value noise（地形用；不受 p5 noise() 每次載入隨機種子影響） */
function envHash2(i, j, seed) {
  let h = Math.imul(i | 0, 374761393) + Math.imul(j | 0, 668265263) + Math.imul(seed | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function envNoise2(x, z, seed) {
  const i = Math.floor(x), j = Math.floor(z);
  const fx = x - i, fz = z - j;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = envHash2(i, j, seed), b = envHash2(i + 1, j, seed), c = envHash2(i, j + 1, seed), d = envHash2(i + 1, j + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function envFbm2(x, z, seed, octaves) {
  let s = 0, a = 0.5, n = 0;
  for (let o = 0; o < octaves; o++) {
    s += a * envNoise2(x, z, seed + o * 31);
    n += a;
    x *= 2.03; z *= 2.03; a *= 0.5;
  }
  return s / n;
}

/** 簡單可重現亂數 */
function envRng(seed) {
  let s = (Math.imul(seed | 0, 2654435761) ^ 0x5bd1e995) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ── 野火：地面 2D 網格細胞自動機 ───────────────────────────────────────
//  狀態：0 可燃｜1 燃燒｜2 已燒（灰燼，regrowTicks 後再生）｜3 裸地（鹽灘、砂石，不可燃）
//  擴散機率 = spreadBase × (含氧 / 21%)^oxyExp × (對角 0.7) × (1 − 濕度 × marshMoisture)
const FIRE_FUEL = 0;
const FIRE_BURN = 1;
const FIRE_ASH = 2;
const FIRE_BARE = 3;

class FireField {
  constructor(world) {
    const W = SPEC.world;
    const F = SPEC.env.fire;
    this.world = world;
    this.cell = W.gridCell;
    this.half = W.size * 0.5;
    this.n = Math.ceil(W.size / this.cell);
    const N = this.n * this.n;
    this.state = new Uint8Array(N);
    this.timer = new Int16Array(N);
    this.timerMax = new Int16Array(N);
    this.regrow = new Int16Array(N);
    this.moist = new Float32Array(N);
    this.burning = [];
    this.burnedCount = 0;
    this.strikes = 0;
    this._frame = 0;
    for (let j = 0; j < this.n; j++) {
      for (let i = 0; i < this.n; i++) {
        const k = j * this.n + i;
        const c = this.center(i, j);
        const h = world.getGroundHeight(c.x, c.z) - W.seaLevel;
        if (world.inZone(c.x, c.z)) this.state[k] = FIRE_BARE;           // 鹽灘、砂石窪地：沒有可燃物
      }
    }
    // 燃燒貼圖：r = 燃燒強度、g = 灰燼（地形 shader 取樣）
    this.tex = createGraphics(this.n, this.n);
    this.tex.pixelDensity(1);
    this.fc = F.fearCell;
    this.cn = Math.ceil(this.n / this.fc);
    this.fear = new Float32Array(this.cn * this.cn);
    this._updateTexture();
  }

  center(i, j) {
    return { x: -this.half + (i + 0.5) * this.cell, z: -this.half + (j + 0.5) * this.cell };
  }

  index(x, z) {
    const i = Math.floor((x + this.half) / this.cell);
    const j = Math.floor((z + this.half) / this.cell);
    if (i < 0 || j < 0 || i >= this.n || j >= this.n) return -1;
    return j * this.n + i;
  }

  isBurningAt(p) {
    const k = this.index(p.x, p.z);
    return k >= 0 && this.state[k] === FIRE_BURN;
  }

  isAshAt(p) {
    const k = this.index(p.x, p.z);
    return k >= 0 && (this.state[k] === FIRE_ASH || this.state[k] === FIRE_BURN);
  }

  /** 點火（雷擊、流星、示範按鈕）；水面與已燒區域不會著火 */
  ignite(x, z, by = 'thunder') {
    const k = this.index(x, z);
    if (k < 0 || this.state[k] !== FIRE_FUEL) return false;
    this._light(k);
    this.burning.push(k);
    this.strikes++;
    if (by && this.world.soundHits && this.world.soundHits.length < 8) this.world.soundHits.push({ type: by, x, z });   // 給聲音
    return true;
  }

  _light(k) {
    const F = SPEC.env.fire;
    const t = Math.round(F.burnTicks[0] + Math.random() * (F.burnTicks[1] - F.burnTicks[0]));
    this.state[k] = FIRE_BURN;
    this.timer[k] = t;
    this.timerMax[k] = t;
  }

  update() {
    const F = SPEC.env.fire;
    this._frame++;
    // 雷擊：每秒 fireChancePerSec 的機率在隨機陸地格起火
    if (Math.random() < SPEC.world.fireChancePerSec / SPEC.system.targetFps) {
      for (let tries = 0; tries < 20; tries++) {
        const x = (Math.random() * 2 - 1) * this.half * 0.95;
        const z = (Math.random() * 2 - 1) * this.half * 0.95;
        if (this.ignite(x, z)) break;
      }
    }
    if (this._frame % F.tickFrames === 0) this._tick();
  }

  _tick() {
    const F = SPEC.env.fire;
    const n = this.n;
    const oxy = Math.pow(SPEC.world.oxygen / F.oxyRef, F.oxyExp);   // 含氧越高擴散越快
    const next = [];
    for (const k of this.burning) {
      if (this.state[k] !== FIRE_BURN) continue;
      const i = k % n;
      const j = (k - i) / n;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
          const q = jj * n + ii;
          if (this.state[q] !== FIRE_FUEL) continue;               // 水面、已燒、燃燒中都不再點燃
          const p = F.spreadBase * oxy * (di && dj ? F.diagonal : 1) * (1 - this.moist[q] * F.marshMoisture);
          if (Math.random() < p) { this._light(q); next.push(q); }
        }
      }
      this.timer[k]--;
      if (this.timer[k] <= 0) {
        this.state[k] = FIRE_ASH;
        this.regrow[k] = F.regrowTicks;
      } else next.push(k);
    }
    // 灰燼再生
    let ash = 0;
    for (let k = 0; k < this.state.length; k++) {
      if (this.state[k] !== FIRE_ASH) continue;
      ash++;
      if (--this.regrow[k] <= 0) this.state[k] = FIRE_FUEL;
    }
    this.burnedCount = ash;
    this.burning = next;
    this._updateFear();
    this._updateTexture();
  }

  _updateFear() {
    const fc = this.fc;
    this.fear.fill(0);
    for (const k of this.burning) {
      const i = k % this.n;
      const j = (k - i) / this.n;
      const c = Math.floor(j / fc) * this.cn + Math.floor(i / fc);
      this.fear[c] += 1 / (fc * fc);
    }
  }

  /** 恐懼值：附近燃燒格密度 × 距離衰減，0..1 */
  fearAt(pos) {
    if (!this.burning.length) return 0;
    const F = SPEC.env.fire;
    const R = F.fearRadius;
    const bs = this.cell * this.fc;
    const ci = Math.floor((pos.x + this.half) / bs);
    const cj = Math.floor((pos.z + this.half) / bs);
    const rr = Math.ceil(R / bs);
    let best = 0;
    for (let dj = -rr; dj <= rr; dj++) {
      for (let di = -rr; di <= rr; di++) {
        const a = ci + di;
        const b = cj + dj;
        if (a < 0 || b < 0 || a >= this.cn || b >= this.cn) continue;
        const v = this.fear[b * this.cn + a];
        if (v <= 0) continue;
        const cx = -this.half + (a + 0.5) * bs;
        const cz = -this.half + (b + 0.5) * bs;
        const d = Math.hypot(pos.x - cx, pos.z - cz);
        if (d >= R) continue;
        best = Math.max(best, Math.min(1, v * 4) * (1 - d / R));
      }
    }
    return best;
  }

  _updateTexture() {
    const g = this.tex;
    const F = SPEC.env.fire;
    g.loadPixels();
    const px = g.pixels;
    for (let k = 0; k < this.state.length; k++) {
      const s = this.state[k];
      const o = k * 4;
      px[o] = s === FIRE_BURN ? 120 + 135 * (this.timer[k] / Math.max(1, this.timerMax[k])) : 0;
      px[o + 1] = s === FIRE_BURN ? 255 : s === FIRE_ASH ? 255 * Math.sqrt(this.regrow[k] / F.regrowTicks) : 0;
      px[o + 2] = 0;
      px[o + 3] = 255;
    }
    g.updatePixels();
  }
}

// ── 環境粒子：火焰（加法）、熱氣流（加法）、煙霧／蛙口黑霧（半透明、由遠到近） ──
class EnvParticles {
  constructor() {
    this.flames = [];
    this.updrafts = [];
    this.smoke = [];
  }

  _rand(a) {
    return a[0] + Math.random() * (a[1] - a[0]);
  }

  /** o（可選）：{vx, vy, vz, size} 覆寫初速與尺寸（硫磺火沿坡流動用） */
  emitFlame(x, y, z, sulfur, o) {
    const F = SPEC.env.fire;
    if (this.flames.length >= F.particlesMax) return;
    const life = this._rand(F.flameLife);
    this.flames.push({ x, y, z,
      vx: o ? o.vx : (Math.random() - 0.5) * 0.6, vy: o ? o.vy : this._rand(F.flameRise), vz: o ? o.vz : (Math.random() - 0.5) * 0.6,
      life: o && o.life ? this._rand(o.life) : life, max: o && o.life ? 0 : life,
      size: o ? this._rand(o.size) : this._rand(F.flameSize), sulfur, hug: !!(o && o.hug), h: o && o.hug ? SPEC.env.lava.sulfur.lift : 0 });
    const q = this.flames[this.flames.length - 1];
    if (!q.max) q.max = q.life;
  }

  /** o（可選）：{vx, vy, vz, size:[a,b], life:[a,b]}（蛙口黑霧用） */
  emitSmoke(x, y, z, kind, o) {
    const F = SPEC.env.fire;
    if (this.smoke.length >= F.smokeMax) return;
    const life = o && o.life ? this._rand(o.life) : this._rand(F.smokeLife);
    this.smoke.push({ x, y, z,
      vx: o ? o.vx : (Math.random() - 0.5) * 0.8, vy: o ? o.vy : this._rand(F.smokeRise), vz: o ? o.vz : (Math.random() - 0.5) * 0.8,
      life, max: life, size: o && o.size ? this._rand(o.size) : this._rand(F.smokeSize), kind, ph: Math.random() * 6.28 });
  }

  emitUpdraft(x, y, z) {
    const F = SPEC.env.fire;
    if (this.updrafts.length >= F.updraftMax) return;
    const life = 60 + Math.random() * 60;
    this.updrafts.push({ x, y, z, vx: 0, vy: this._rand(F.updraftRise), vz: 0, life, max: life, size: this._rand(F.updraftSize) });
  }

  update(world) {
    const F = SPEC.env.fire;
    const fire = world.fire;
    const sulfurP = F.sulfur[SPEC.env.theme];
    // 從燃燒格發射：數量與燃燒格數成正比（有上限）
    const emit = Math.min(fire.burning.length * F.emitPerCell, F.particlesMax * 0.15);
    for (let e = 0; e < emit; e++) {
      const k = fire.burning[(Math.random() * fire.burning.length) | 0];
      const i = k % fire.n;
      const j = (k - i) / fire.n;
      const c = fire.center(i, j);
      const x = c.x + (Math.random() - 0.5) * fire.cell;
      const z = c.z + (Math.random() - 0.5) * fire.cell;
      const y = world.getGroundHeight(x, z);
      this.emitFlame(x, y, z, Math.random() < sulfurP);
      if (Math.random() < 0.18) this.emitSmoke(x, y + 120, z, SPEC.env.theme === 'apocalypse' && Math.random() < 0.4 ? 'toxic' : 'smoke');
      if (Math.random() < 0.25) this.emitUpdraft(x, y + 60, z);
    }
    // 噴口蒸氣（琥珀荒原）
    if (world.flora && SPEC.env.theme !== 'apocalypse') {
      const VP = SPEC.env.plants.vent;
      for (const it of world.flora.items) {
        if (it.type === 'vent' && Math.random() < VP.steamPerFrame) this.emitSmoke(it.x + (Math.random() - 0.5) * 60, it.y + 40, it.z + (Math.random() - 0.5) * 60, 'steam');
      }
    }
    this._step(world);
  }

  _step(world) {
    const step = (arr, drag) => {
      for (let i = arr.length - 1; i >= 0; i--) {
        const p = arr[i];
        p.x += p.vx; p.y += p.vy; p.z += p.vz;
        p.vx *= drag; p.vz *= drag;
        // 黑霧：捲曲上升（以高度為相位的旋渦擾動，近似 curl noise 的渦旋感）
        if (p.kind === 'mist') {
          const MI = SPEC.prey.kinds.frog.mist;
          p.vx += Math.sin(p.y * MI.curlFreq + p.ph) * MI.curl;
          p.vz += Math.cos(p.y * MI.curlFreq * 1.3 + p.ph) * MI.curl;
          p.vy = p.vy * 0.996 + MI.buoyancy;
        }
        // 貼地流動（Ijen 藍火）：沿地表往下坡流，高度 = 地面 + 逐漸升起的火舌
        if (p.hug) {
          p.h += p.vy;
          // 取略往下坡處的地面高度 → 火舌浮在坡面前方，不被陡壁吃掉
          p.y = Math.max(world.getGroundHeight(p.x + p.vx * 30, p.z + p.vz * 30), -1e4) + p.h;
        }
        if (--p.life <= 0) arr.splice(i, 1);
      }
    };
    step(this.flames, 0.98);
    step(this.updrafts, 1);
    step(this.smoke, 0.995);
    for (const s of this.smoke) s.size *= 1.004;   // 煙霧擴散
  }

  /** 相機面向的 billboard 基底 */
  static basis(cam) {
    const f = createVector(cam.cx - cam.x, cam.cy - cam.y, cam.cz - cam.z).normalize();
    let r = p5.Vector.cross(f, createVector(0, 1, 0));
    if (r.magSq() < 1e-6) r = createVector(1, 0, 0);
    r.normalize();
    const u = p5.Vector.cross(r, f).normalize();
    return { r, u };
  }

  /** billboard 四邊形（uv 0..1 → shader 算成柔邊圓形） */
  _quad(p, size, b, col) {
    const rx = b.r.x * size, ry = b.r.y * size, rz = b.r.z * size;
    const ux = b.u.x * size, uy = b.u.y * size, uz = b.u.z * size;
    fill(col[0], col[1], col[2], col[3]);
    vertex(p.x - rx - ux, p.y - ry - uy, p.z - rz - uz, 0, 0);
    vertex(p.x + rx - ux, p.y + ry - uy, p.z + rz - uz, 1, 0);
    vertex(p.x + rx + ux, p.y + ry + uy, p.z + rz + uz, 1, 1);
    vertex(p.x - rx - ux, p.y - ry - uy, p.z - rz - uz, 0, 0);
    vertex(p.x + rx + ux, p.y + ry + uy, p.z + rz + uz, 1, 1);
    vertex(p.x - rx + ux, p.y - ry + uy, p.z - rz + uz, 0, 1);
  }

  render(cam, world) {
    if (!cam || cam.cx === undefined) return;
    const F = SPEC.env.fire;
    const C = F.colors;
    const b = EnvParticles.basis(cam);
    const fog = world.fogParams();
    const fogK = (p) => 1 - Math.exp(-fog.density * Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z));
    const cFlame = color(C.flame), cCore = color(C.core), cSulf = color(C.sulfur), cUp = color(C.updraft);
    const gl = drawingContext;
    if (!this.shader) this.shader = makeParticleShader();
    const sh = this.shader;
    push();
    noLights();
    noStroke();
    textureMode(NORMAL);
    gl.depthMask(false);
    // 1. 加法混色：火焰、熱氣流、流星（順序無關，不寫深度 → 不會互相遮擋出破面）
    blendMode(ADD);
    shader(sh);
    sh.setUniform('uSoft', F.flameSoft);
    sh.setUniform('uAdditive', 1);
    beginShape(TRIANGLES);
    for (const p of this.flames) {
      const t = p.life / p.max;                   // 1 → 0
      const base = p.sulfur ? cSulf : lerpColor(cFlame, cCore, t * t);
      const k = (1 - fogK(p)) * Math.sin(Math.PI * Math.min(1, t * 1.2)) * 230;
      this._quad(p, p.size * (0.5 + 0.5 * t), b, [red(base), green(base), blue(base), k]);
    }
    for (const p of this.updrafts) {
      const t = p.life / p.max;
      this._quad(p, p.size, b, [red(cUp), green(cUp), blue(cUp), 40 * t * (1 - fogK(p))]);
    }
    endShape();
    world.props.renderMeteors(b, fogK);
    blendMode(BLEND);
    sh.setUniform('uSoft', F.smokeSoft);
    sh.setUniform('uAdditive', 0);
    // 2. 半透明煙霧：由遠到近繪製
    const sm = this.smoke.slice().sort((a, c) =>
      Math.hypot(c.x - cam.x, c.y - cam.y, c.z - cam.z) - Math.hypot(a.x - cam.x, a.y - cam.y, a.z - cam.z));
    const fc = fog.color.map((v) => v * 255);
    beginShape(TRIANGLES);
    for (const p of sm) {
      const t = p.life / p.max;
      const base = color(p.kind === 'toxic' ? C.toxic : p.kind === 'mist' ? C.mist : p.kind === 'steam' ? C.steam :
        p.kind === 'lavaGlow' ? C.lavaGlow : C.smoke);
      const k = fogK(p);
      const col = [lerp(red(base), fc[0], k), lerp(green(base), fc[1], k), lerp(blue(base), fc[2], k),
        (p.kind === 'mist' ? F.mistAlpha : p.kind === 'steam' ? F.steamAlpha : F.smokeAlpha) * Math.sin(Math.PI * t)];
      this._quad(p, p.size, b, col);
    }
    endShape();
    gl.depthMask(true);
    pop();
  }
}

// ── 植物：巨型樹蕨、巨木賊（溫室）／枯樹（天啟）；預先建好幾何，LOD + 數量上限 ──
class FloraField {
  constructor(world) {
    this.world = world;
    this.helper = new SpeciesGeometry();
    this.geoms = {};
    this._buildAll();
    this.place();
  }

  _tube(mb, a, b, r0, r1, sides) {
    this.helper._tube(mb, (t) => V3.lerp(a, b, t), (t) => r0 + (r1 - r0) * t, { rings: 3, sides, mat: SPECIES_MAT.limb });
  }

  /** 參考高度 1000cm 的單位植物；實例以均勻縮放套用高度 */
  _buildTreeFern(hi) {
    const P = SPEC.env.plants.treeFern;
    const H = 1000;
    const trunk = new MeshBuilder();
    const sides = hi ? 10 : 5;
    // 樹幹：微彎、底部膨大，帶葉柄殘基（小突起）
    const pts = [];
    for (let i = 0; i <= 8; i++) pts.push([Math.sin(i * 0.5) * 12, (H * i) / 8, Math.cos(i * 0.7) * 8]);
    this.helper._tube(trunk, (t) => {
      const f = t * 8;
      const k = Math.min(7, Math.floor(f));
      return V3.lerp(pts[k], pts[k + 1], f - k);
    }, (t) => 34 * (1 - 0.45 * t) * (1 + 0.6 * Math.pow(1 - t, 6)), { rings: hi ? 14 : 5, sides, mat: SPECIES_MAT.limb });
    const leaves = new MeshBuilder();
    const top = pts[8];
    const nF = hi ? P.fronds : 6;
    const segs = hi ? 18 : 6;
    for (let f = 0; f < nF; f++) {
      const a = (2 * Math.PI * f) / nF + (f % 2) * 0.2;
      const len = (P.frondLen[0] + P.frondLen[1]) * 0.5 * (0.85 + 0.3 * ((f * 37) % 10) / 10);
      const dir = [Math.cos(a), 0, Math.sin(a)];
      const side = [-Math.sin(a), 0, Math.cos(a)];
      const base = leaves.vertices.length;
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const p = V3.add(top, [dir[0] * len * t, len * (0.42 * t - 0.85 * t * t), dir[2] * len * t]);
        // 羽狀小葉：寬度沿長度呈 sin 曲線，邊緣鋸齒
        const w = Math.max(1.5, P.frondW * Math.pow(Math.sin(Math.PI * Math.min(0.97, t * 1.05)), 0.7) * (1 - 0.3 * Math.abs(Math.sin(t * 46))));
        const L = V3.add(p, V3.mul(side, w));
        const R = V3.sub(p, V3.mul(side, w));
        leaves.addVertex(createVector(L[0], L[1] - w * 0.15, L[2]), null, [t, 0], [0, 0, 0, 1]);
        leaves.addVertex(createVector(p[0], p[1] + w * 0.08, p[2]), null, [t, 0.5], [0, 0, 0, 1]);
        leaves.addVertex(createVector(R[0], R[1] - w * 0.15, R[2]), null, [t, 1], [0, 0, 0, 1]);
      }
      for (let s = 0; s < segs; s++) {
        const a0 = base + s * 3;
        const b0 = a0 + 3;
        leaves.addTri(a0, b0, a0 + 1); leaves.addTri(a0 + 1, b0, b0 + 1);
        leaves.addTri(a0 + 1, b0 + 1, a0 + 2); leaves.addTri(a0 + 2, b0 + 1, b0 + 2);
      }
    }
    return { trunk: trunk.build(), leaves: leaves.build() };
  }

  _buildHorsetail(hi) {
    const P = SPEC.env.plants.horsetail;
    const H = 1000;
    const trunk = new MeshBuilder();
    const leaves = new MeshBuilder();
    const nodes = P.whorls;
    for (let k = 0; k < nodes; k++) {
      const y0 = (H * k) / nodes;
      const y1 = (H * (k + 1)) / nodes;
      const r = 30 * (1 - 0.5 * k / nodes);
      this._tube(trunk, [0, y0, 0], [0, y1 + 4, 0], r * 1.08, r * 0.92, hi ? 12 : 6);   // 節：上下略收
      if (!hi && k % 2) continue;
      const n = hi ? P.needles : 5;
      for (let i = 0; i < n; i++) {
        const a = (2 * Math.PI * i) / n + k * 0.3;
        const p0 = [Math.cos(a) * r, y1, Math.sin(a) * r];
        const p1 = V3.add(p0, [Math.cos(a) * P.needleLen * 0.9, -P.needleLen * 0.35, Math.sin(a) * P.needleLen * 0.9]);
        this._tube(leaves, p0, p1, 3.2, 0.6, 3);
      }
    }
    // 頂端孢子穗
    this.helper._ellipsoid(trunk, [0, H + 40, 0], [26, 60, 26], { rings: 6, sides: hi ? 10 : 5, mat: SPECIES_MAT.limb });
    return { trunk: trunk.build(), leaves: leaves.build() };
  }

  _buildDeadTree(hi, seed) {
    const P = SPEC.env.plants.deadTree;
    const rnd = envRng(seed);
    const mb = new MeshBuilder();
    const branch = (p0, dir, len, r, depth) => {
      const p1 = V3.add(p0, V3.mul(dir, len));
      this._tube(mb, p0, p1, r, r * 0.62, hi ? 7 : 4);
      if (depth <= 0) return;
      for (let i = 0; i < P.branches; i++) {
        const a = rnd() * Math.PI * 2;
        const d = V3.norm(V3.add(V3.mul(dir, 0.75), [Math.cos(a) * 0.8, 0.25 + rnd() * 0.3, Math.sin(a) * 0.8]));
        branch(V3.lerp(p0, p1, 0.6 + rnd() * 0.4), d, len * (0.55 + rnd() * 0.2), r * 0.55, depth - 1);
      }
    };
    branch([0, 0, 0], [0.05, 1, 0.02], 520, 30, P.depth);
    return { trunk: mb.build(), leaves: null };
  }

  /** 碎岩柱群（單位高 1000）：3–5 根傾斜的長方岩塊疊柱 */
  _buildShard(hi) {
    const mb = new MeshBuilder();
    const rnd = envRng(55);
    const col = envRGB(SPEC.env.far.rock);
    const n = hi ? 5 : 3;
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, r = i === 0 ? 0 : 90 + rnd() * 160;
      const h = i === 0 ? 1000 : 300 + rnd() * 500;
      belonSpire(mb, Math.cos(a) * r, -40, Math.sin(a) * r, h, 110 + rnd() * 80, SPEC.env.far.leanYaw + (rnd() - 0.5) * 0.8,
        radians(6 + rnd() * 18), rnd, col);
    }
    return { trunk: buildColored(mb), leaves: null };
  }

  /** 侵蝕岩丘（Rayback）：3–5 塊低矮渾圓、表面有溝槽皺褶的紅褐岩，單位寬約 1000 */
  _buildMound(hi) {
    const mb = new MeshBuilder();
    const rnd = envRng(71);
    const n = hi ? 5 : 3;
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, r = i === 0 ? 0 : 220 + rnd() * 200;
      const R = i === 0 ? 420 : 160 + rnd() * 180;
      const H = R * (0.45 + rnd() * 0.25);
      const ph = rnd() * 10;
      this.helper._ellipsoid(mb, [Math.cos(a) * r, H * 0.3, Math.sin(a) * r], [R, H, R * (0.8 + rnd() * 0.3)], {
        rings: hi ? 14 : 7, sides: hi ? 20 : 10, mat: SPECIES_MAT.carapace,
        disp: (t, th) => R * (0.16 * (envNoise2(th * 2 + ph, t * 5, 9) - 0.5) - 0.05 * Math.abs(Math.sin(th * 6 + t * 9 + ph)))
      });
    }
    const base = envRGB(SPEC.env.plants.mound.color), dark = V3.mul(base, 0.45);
    const g = mb.build();
    envBake(g, (p, nrm) => V3.lerp(dark, base, envSmooth(-0.6, 0.7, nrm[1]) * (0.75 + 0.25 * envNoise2(p[0] * 0.02, p[2] * 0.02, 4))));
    return { trunk: g, leaves: null };
  }

  /** 蒸氣噴口：低矮的硫磺結殼錐丘 + 中央黑洞（單位寬約 1000） */
  _buildVent(hi) {
    const mb = new MeshBuilder();
    this.helper._loft(mb, {
      rings: hi ? 8 : 4, sides: hi ? 18 : 8, mat: SPECIES_MAT.carapace,
      path: (t) => [0, 120 * Math.sin(Math.PI * 0.5 * t) - 20, 0], ref: [1, 0, 0],
      section: (t) => { const r = 500 * (1 - 0.82 * t); return { w: r, hd: r, hv: r, n: 2 }; },
      disp: (t, th) => 40 * (envNoise2(th * 2, t * 4, 3) - 0.5), capStart: false, capEnd: false
    });
    const crust = envRGB(SPEC.env.plants.vent.crust), dark = envRGB('#1a0e08');
    const g = mb.build();
    envBake(g, (p) => V3.lerp(crust, dark, envSmooth(60, 100, p[1])));
    return { trunk: g, leaves: null };
  }

  _buildAll() {
    for (const hi of [true, false]) {
      const k = hi ? 'hi' : 'lo';
      this.geoms[`treeFern_${k}`] = this._buildTreeFern(hi);
      this.geoms[`horsetail_${k}`] = this._buildHorsetail(hi);
      this.geoms[`deadTree_${k}`] = this._buildDeadTree(hi, 21);
      this.geoms[`shard_${k}`] = this._buildShard(hi);
      this.geoms[`vent_${k}`] = this._buildVent(hi);
      this.geoms[`mound_${k}`] = this._buildMound(hi);
    }
  }

  /** 依主題在陸地上散佈（最小間距、數量上限） */
  place() {
    const P = SPEC.env.plants;
    const rnd = envRng(P.seed + (SPEC.env.theme === 'apocalypse' ? 100 : 0));
    const half = SPEC.world.size * 0.5 * 0.94;
    this.items = [];
    for (let tries = 0; tries < P.count * 40 && this.items.length < P.count; tries++) {
      const x = (rnd() * 2 - 1) * half;
      const z = (rnd() * 2 - 1) * half;
      const g = this.world.getGroundHeight(x, z);
      if (g - SPEC.world.seaLevel < P.landMin) continue;
      if (this.world.inZone(x, z)) continue;
      // 坡度遮罩：太陡不長；群落遮罩：低頻 noise 讓植物成片聚集
      const e = 60;
      const slope = Math.hypot(this.world.getGroundHeight(x + e, z) - g, this.world.getGroundHeight(x, z + e) - g) / e;
      if (slope > P.maxSlope) continue;
      if (envFbm2(x * 0.0007 + 3, z * 0.0007 + 9, 31, 2) < P.cluster) continue;
      if (this.items.some((p) => Math.hypot(p.x - x, p.z - z) < P.minSpacing)) continue;
      // 琥珀荒原（Barlowe Belon）：無植被，只有碎岩柱與冒蒸氣的噴口；天啟：枯樹
      const q = rnd();
      const type = SPEC.env.theme === 'apocalypse' ? 'deadTree' : (q < P.ventFrac ? 'vent' : q < P.ventFrac + P.moundFrac ? 'mound' : 'shard');
      const hr = type === 'shard' ? P.shard.height : type === 'vent' ? P.vent.size : type === 'mound' ? P.mound.size : P.deadTree.height;
      const h = hr[0] + rnd() * (hr[1] - hr[0]);
      this.items.push({ x, z, y: g, type, s: h / 1000, rot: rnd() * Math.PI * 2 });
    }
  }

  render(cam, fogMat) {
    const P = SPEC.env.plants;
    const C = P.colors;
    const W = SPEC.env.wind;
    const fire = this.world.fire;
    if (fogMat) {
      fogMat.setUniform('uWind', W.amp);
      fogMat.setUniform('uWindTime', millis() * W.rate);
    }
    for (const it of this.items) {
      if (fogMat) {
        fogMat.setUniform('uWindPhase', it.rot * 3.1);
        fogMat.setUniform('uWind', it.type === 'shard' || it.type === 'vent' || it.type === 'mound' ? 0 : W.amp);
      }
      const d = cam ? Math.hypot(it.x - cam.x, it.z - cam.z) : 0;
      const g = this.geoms[`${it.type}_${d < P.lodDist ? 'hi' : 'lo'}`];
      const burnt = fire.isAshAt(it);
      push();
      translate(it.x, it.y - 10, it.z);
      rotateY(it.rot);
      scale(it.s);
      fill(burnt ? C.charred : it.type === 'deadTree' ? C.dead : C.trunk);
      if (it.type === 'shard' || it.type === 'vent' || it.type === 'mound') specularMaterial(6);
      model(g.trunk);
      if (g.leaves && !burnt) {
        fill(it.type === 'treeFern' ? C.leaf : C.horsetail);
        model(g.leaves);
      }
      pop();
    }
    if (fogMat) fogMat.setUniform('uWind', 0);
  }
}

// ── 天啟道具：流星 ─────────────────────────────────────
class ApocalypseProps {
  constructor(world) {
    this.world = world;
    this.meteors = [];
  }

  update() {
    if (SPEC.env.theme !== 'apocalypse') { this.meteors.length = 0; return; }
    const MT = SPEC.env.meteor;
    if (Math.random() < MT.perSec / SPEC.system.targetFps) {
      const half = SPEC.world.size * 0.5;
      const a = Math.random() * Math.PI * 2;
      const v = createVector(Math.cos(a) * 0.6, -1, Math.sin(a) * 0.6).normalize().mult(MT.speed);
      const target = createVector((Math.random() * 2 - 1) * half * 0.8, 0, (Math.random() * 2 - 1) * half * 0.8);
      const start = p5.Vector.sub(target, p5.Vector.mult(v, 6000 / MT.speed));
      this.meteors.push({ p: start, v });
    }
    for (let i = this.meteors.length - 1; i >= 0; i--) {
      const m = this.meteors[i];
      m.p.add(m.v);
      const g = this.world.getGroundHeight(m.p.x, m.p.z);
      if (m.p.y <= g) {
        this.world.fire.ignite(m.p.x, m.p.z, '');            // 流星落地點火
        if (this.world.soundHits.length < 8) this.world.soundHits.push({ type: 'meteor', x: m.p.x, z: m.p.z });
        for (let k = 0; k < 12; k++) this.world.particles.emitFlame(m.p.x, g, m.p.z, Math.random() < 0.3);
        this.meteors.splice(i, 1);
      }
    }
  }

  renderMeteors(b, fogK) {
    if (!this.meteors.length) return;
    const MT = SPEC.env.meteor;
    const c = color(MT.color);
    beginShape(TRIANGLES);
    for (const m of this.meteors) {
      const dir = m.v.copy().normalize();
      const tail = p5.Vector.sub(m.p, p5.Vector.mult(dir, MT.length));
      const side = p5.Vector.cross(dir, p5.Vector.cross(b.r, b.u)).normalize().mult(MT.width);
      const k = 255 * (1 - fogK(m.p) * 0.6);
      fill(red(c), green(c), blue(c), k);
      vertex(m.p.x - side.x, m.p.y - side.y, m.p.z - side.z, 0.5, 0.15);
      vertex(m.p.x + side.x, m.p.y + side.y, m.p.z + side.z, 0.5, 0.15);
      fill(red(c), green(c), blue(c), 0);
      vertex(tail.x, tail.y, tail.z, 0.5, 0.5);
    }
    endShape();
  }
}

// ── 地下剖面（T）：懸浮剖面方塊，含幾公分厚的科技化石層 ─────────────────────
class CrossSection {
  constructor() {
    this.active = false;
    this.labels = [];
    this._build();
  }

  _build() {
    const S = SPEC.env.section;
    const rnd = envRng(S.seed);
    const total = S.layers.reduce((a, l) => a + l.t, 0);
    let y = total * 0.5;
    this.layerY = [];
    for (const l of S.layers) {
      this.layerY.push({ top: y, bot: y - l.t, layer: l });
      y -= l.t;
    }
    const tech = this.layerY.find((l) => l.layer.tech);
    const [w, , d] = S.size;
    // 科技化石層內的塑膠微粒、金屬氧化物結晶（預先組好一個幾何）
    this.techGeom = buildGeometry(() => {
      noStroke();
      for (let i = 0; i < S.microplastics; i++) {
        push();
        fill(S.plasticColors[i % S.plasticColors.length]);
        translate((rnd() - 0.5) * w * 0.98, tech.bot + rnd() * tech.layer.t, (rnd() - 0.5) * d * 0.98);
        rotateY(rnd() * 3); rotateX(rnd() * 3);
        box(1.2 + rnd() * 2.4, 0.6 + rnd(), 0.8 + rnd() * 1.6);
        pop();
      }
      for (let i = 0; i < S.crystals; i++) {
        push();
        fill(S.crystalColor);
        translate((rnd() - 0.5) * w * 0.95, (tech.top + tech.bot) * 0.5, (rnd() - 0.5) * d * 0.95);
        rotateZ(rnd() * 3); rotateY(rnd() * 3);
        cone(1.8 + rnd() * 1.5, 4 + rnd() * 3, 4, 1);
        pop();
      }
    });
    this.tech = tech;
    this.puLocal = [w * 0.18, (tech.top + tech.bot) * 0.5, d * 0.5];
    this.total = total;
  }

  toggle() {
    this.active = !this.active;
  }

  /** 方塊位置：視線正前方 distance（含俯仰，畫面置中）；至少離地 lift */
  anchor(cam, world) {
    const f = createVector(cam.cx - cam.x, cam.cy - cam.y, cam.cz - cam.z).normalize();
    const p = createVector(cam.x, cam.y, cam.z).add(f.mult(SPEC.env.section.distance));
    const minY = world.getGroundHeight(p.x, p.z) + SPEC.env.section.lift + this.total * 0.5;
    p.y = Math.max(p.y, minY);
    return p;
  }

  render(cam, world) {
    this.labels = [];
    if (!this.active || !cam || cam.cx === undefined) return;
    const S = SPEC.env.section;
    const [w, , d] = S.size;
    const a = this.anchor(cam, world);
    const yaw = Math.atan2(cam.x - a.x, cam.z - a.z);
    push();
    translate(a.x, a.y, a.z);
    rotateY(yaw);
    noStroke();
    for (const L of this.layerY) {
      push();
      translate(0, (L.top + L.bot) * 0.5, 0);
      fill(L.layer.color);
      specularMaterial(20);
      box(w, L.top - L.bot, d);
      pop();
    }
    model(this.techGeom);
    // 鈽-239 標記：發光小方塊
    push();
    translate(this.puLocal[0], this.puLocal[1], this.puLocal[2] + S.pu.size * 0.5);
    fill(S.pu.color);
    emissiveMaterial(S.pu.color);
    box(S.pu.size);
    emissiveMaterial(0);
    pop();
    // HTML 標籤位置（不在畫布內畫字）
    for (const L of this.layerY) {
      const s = worldToScreen(createVector(w * 0.5 + 6, (L.top + L.bot) * 0.5, d * 0.5));
      this.labels.push({ x: s.x, y: s.y, layer: L.layer });
    }
    const ps = worldToScreen(createVector(this.puLocal[0], this.puLocal[1], this.puLocal[2] + S.pu.size));
    this.labels.push({ x: ps.x, y: ps.y, pu: true });
    pop();
  }
}


// ═════════════════════════════════════════════════════════════════════
//  Stage 9：寫實化地形（十種環境建模技法中的 1–4、8）
//   1. 域扭曲 fBm（旋轉八度，避免格狀紋）   2. 脊狀多重分形細節
//   3. 粒子（水滴）水力侵蝕                  4. 熱侵蝕（安息角崩落）
//   8. 遊玩區外的遠景：梯田化脊狀山脈、Barlowe 式岩柱與天然拱門、遠方寶座階梯
//  參考：heightmap-terrain-lab（域扭曲 + 旋轉八度 + 水力侵蝕）、terrain-erosion-3-ways
// ═════════════════════════════════════════════════════════════════════
/**
 * 不規則岸線：沿圓周取週期性 fBm（在單位圓上取樣 → 首尾相接）+ 細碎鋸齒
 * 回傳該方位角的岸線半徑（玻璃之海、火湖的地形雕刻、圓盤網格、區域判定共用）
 */
function zoneShoreR(Zn, x, z) {
  const S = Zn.shore;
  const a = Math.atan2(z - Zn.z, x - Zn.x);
  const c = Math.cos(a), s = Math.sin(a);
  const big = envFbm2(c * 1.4 + S.seed, s * 1.4 + S.seed * 2, S.seed, 3);
  const fine = envNoise2(c * 7 + S.seed, s * 7 - S.seed, S.seed + 3);
  return Zn.r * (1 + S.amp * (big - 0.5) * 2 + S.detail * (fine - 0.5) * 2);
}

class TerrainGen {
  constructor() {
    const G = SPEC.env.gen;
    this.n = G.res;
    this.half = SPEC.world.size * 0.5;
    this.cell = SPEC.world.size / (this.n - 1);
    this.h = new Float32Array(this.n * this.n);
    for (let j = 0; j < this.n; j++) {
      for (let i = 0; i < this.n; i++) {
        this.h[j * this.n + i] = this.baseHeight(-this.half + i * this.cell, -this.half + j * this.cell);
      }
    }
    const t0 = performance.now();
    this._erode();
    this._thermal();
    this._terrace();
    this._carveZones();
    this.buildMs = performance.now() - t0;
  }

  /** 1 + 2：域扭曲、旋轉八度 fBm ＋ 脊狀細節 */
  baseHeight(x, z) {
    const G = SPEC.env.gen;
    const T = SPEC.world.terrain;
    const wx = x + G.warp * (envFbm2(x * G.warpFreq + 5.2, z * G.warpFreq + 1.3, G.seed, 3) - 0.5) * 2;
    const wz = z + G.warp * (envFbm2(x * G.warpFreq + 9.1, z * G.warpFreq + 7.7, G.seed + 1, 3) - 0.5) * 2;
    let s = 0, a = 0.5, nrm = 0;
    let px = wx * G.baseFreq, pz = wz * G.baseFreq;
    const c = Math.cos(0.62), sn = Math.sin(0.62);
    for (let o = 0; o < G.octaves; o++) {
      s += a * envNoise2(px, pz, G.seed + o * 13);
      nrm += a;
      const nx = (px * c - pz * sn) * 2.03;
      const nz = (px * sn + pz * c) * 2.03;
      px = nx; pz = nz;
      a *= 0.5;
    }
    const ridge = 1 - Math.abs(envNoise2(wx * G.ridgeFreq, wz * G.ridgeFreq, G.seed + 77) * 2 - 1);
    return SPEC.world.seaLevel + T.baseLift + (s / nrm - 0.5) * 2 * T.amp + G.ridgeAmp * (ridge * ridge - 0.35);
  }

  _sample(fx, fz) {
    const n = this.n;
    const i = Math.min(n - 2, Math.max(0, Math.floor(fx)));
    const j = Math.min(n - 2, Math.max(0, Math.floor(fz)));
    const u = fx - i, v = fz - j;
    const k = j * n + i;
    const a = this.h[k], b = this.h[k + 1], c = this.h[k + n], d = this.h[k + n + 1];
    return { h: a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v,
             gx: (b - a) * (1 - v) + (d - c) * v, gz: (c - a) * (1 - u) + (d - b) * u, i, j, u, v };
  }

  _add(i, j, u, v, amt) {
    const n = this.n;
    const k = j * n + i;
    this.h[k] += amt * (1 - u) * (1 - v);
    this.h[k + 1] += amt * u * (1 - v);
    this.h[k + n] += amt * (1 - u) * v;
    this.h[k + n + 1] += amt * u * v;
  }

  /** 3：水滴侵蝕——沿坡流下、帶走沉積、在緩處堆積 → 溝谷與沖積扇 */
  _erode() {
    const G = SPEC.env.gen;
    const rnd = envRng(G.seed + 5);
    const n = this.n;
    for (let d = 0; d < G.droplets; d++) {
      let x = 1 + rnd() * (n - 3), z = 1 + rnd() * (n - 3);
      let dx = 0, dz = 0, speed = 1, water = 1, sed = 0;
      for (let life = 0; life < G.dropLife; life++) {
        const s0 = this._sample(x, z);
        dx = dx * G.inertia - s0.gx * (1 - G.inertia);
        dz = dz * G.inertia - s0.gz * (1 - G.inertia);
        const len = Math.hypot(dx, dz);
        if (len < 1e-6) break;
        dx /= len; dz /= len;
        const nx = x + dx, nz = z + dz;
        if (nx < 1 || nz < 1 || nx > n - 2 || nz > n - 2) break;
        const dh = this._sample(nx, nz).h - s0.h;
        const cap = Math.max(-dh * speed * water * G.capacity, 0.01);
        if (sed > cap || dh > 0) {
          const amt = dh > 0 ? Math.min(dh, sed) : (sed - cap) * G.deposit;
          sed -= amt;
          this._add(s0.i, s0.j, s0.u, s0.v, amt);
        } else {
          const amt = Math.min((cap - sed) * G.erode, -dh);
          sed += amt;
          this._add(s0.i, s0.j, s0.u, s0.v, -amt);
        }
        speed = Math.sqrt(Math.max(0.01, speed * speed - dh * G.gravity * 0.01));
        water *= 1 - G.evap;
        x = nx; z = nz;
      }
    }
  }

  /** 4：熱侵蝕——高差超過安息角就向鄰格崩落 */
  _thermal() {
    const G = SPEC.env.gen;
    const n = this.n;
    for (let it = 0; it < G.thermalIters; it++) {
      for (let j = 1; j < n - 1; j++) {
        for (let i = 1; i < n - 1; i++) {
          const k = j * n + i;
          for (const q of [k + 1, k - 1, k + n, k - n]) {
            const diff = this.h[k] - this.h[q];
            if (diff > G.talus) {
              const m = (diff - G.talus) * 0.25;
              this.h[k] -= m;
              this.h[q] += m;
            }
          }
        }
      }
    }
  }

  /** 層狀台階：把高度往等距台階吸附（保留部分原坡度）→ Belon 的層積岩台地 */
  _terrace() {
    const G = SPEC.env.gen;
    if (!G.terraceStep) return;
    for (let k = 0; k < this.h.length; k++) {
      const q = this.h[k] / G.terraceStep;
      const f = Math.floor(q);
      const tq = (f + envSmooth(0.62, 1, q - f)) * G.terraceStep;
      this.h[k] = lerp(this.h[k], tq, G.terraceMix);
    }
  }

  /** 地景區域：乾鹽灘、砂石窪地 */
  _carveZones() {
    const Z = SPEC.env.zones;
    const n = this.n;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -this.half + i * this.cell;
        const z = -this.half + j * this.cell;
        const k = j * n + i;
        // 乾鹽灘：不規則邊緣
        const dg = Math.hypot(x - Z.glass.x, z - Z.glass.z);
        const Rg = zoneShoreR(Z.glass, x, z);
        const eg = Z.glass.edge * (0.6 + 0.8 * envNoise2(x * 0.003, z * 0.003, 17));
        if (dg < Rg + eg) {
          const t = envSmooth(Rg + eg, Rg, dg);
          // 乾鹽灘：淺而平，底部留一點起伏
          this.h[k] = lerp(this.h[k], Z.glass.y - 14 + 10 * envFbm2(x * 0.004, z * 0.004, 41, 3), t);
        }
        // 砂石窪地：低矮、高低不一的殘緣
        const dl = Math.hypot(x - Z.lake.x, z - Z.lake.z);
        const Rl = zoneShoreR(Z.lake, x, z);
        if (dl < Rl + Z.lake.edge) {
          const inner = envSmooth(Rl + 60, Rl * 0.45, dl);
          const rimN = 0.45 + 0.75 * envFbm2(x * 0.004 + 3, z * 0.004 + 1, 3, 3);
          const rim = Math.exp(-Math.pow((dl - Rl - 70) / 110, 2)) * Z.lake.rim * 0.35 * rimN;
          // 砂石窪地：坑口被風砂填到剩一片淺窪
          this.h[k] = lerp(this.h[k] + rim, Z.lake.y + 30 + 26 * envFbm2(x * 0.003 + 8, z * 0.003, 43, 4), inner);
        }
      }
    }
  }

  /** 遊玩區內：雙線性取樣侵蝕後的高度圖 */
  heightAt(x, z) {
    const fx = (x + this.half) / this.cell;
    const fz = (z + this.half) / this.cell;
    if (fx < 0 || fz < 0 || fx > this.n - 1 || fz > this.n - 1) return null;
    return this._sample(fx, fz).h;
  }

  /** 遊玩區外：基礎地形 + 隨距離升起的梯田化脊狀山脈（台地／懸崖帶）＋ 寶座平台 */
  farHeight(x, z) {
    const F = SPEC.env.far;
    let h = this.baseHeight(x, z);
    const r = Math.max(Math.abs(x), Math.abs(z));
    const ramp = envSmooth(F.rampFrom, F.rampTo, r);
    if (ramp > 0) {
      let s = 0, a = 0.5, nrm = 0, px = x * F.mountainFreq, pz = z * F.mountainFreq;
      for (let o = 0; o < 4; o++) {
        const rv = 1 - Math.abs(envNoise2(px, pz, F.seed + o) * 2 - 1);
        s += a * rv * rv;
        nrm += a;
        px *= 2.1; pz *= 2.1; a *= 0.5;
      }
      let m = (s / nrm) * F.mountainAmp * ramp;
      const st = F.terrace;
      const q = m / st;
      m = (Math.floor(q) + envSmooth(0.78, 1, q - Math.floor(q))) * st;   // 梯田／懸崖帶（HZD 與 Barlowe 的層狀岩壁）
      h += m;
    }
    const T = SPEC.env.zones.throne;
    const dt = Math.hypot(x - T.x, z - T.z);
    if (dt < T.base * 1.4) h = lerp(h, 260, envSmooth(T.base * 1.4, T.base * 0.8, dt));
    return h;
  }
}

/**
 * 方塊（每面獨立頂點 → 平面著色的切割岩面）
 * 旋轉：先繞 Z 傾斜 tilt、再繞 Y 轉 yaw；col = [r,g,b]（0..1）
 */
function mbBox(mb, c, sx, sy, sz, yaw, tilt, col) {
  const cy = Math.cos(yaw || 0), sy_ = Math.sin(yaw || 0);
  const ct = Math.cos(tilt || 0), st = Math.sin(tilt || 0);
  const rot = (p) => {
    const x1 = p[0] * ct - p[1] * st, y1 = p[0] * st + p[1] * ct;
    return [c[0] + x1 * cy + p[2] * sy_, c[1] + y1, c[2] - x1 * sy_ + p[2] * cy];
  };
  const h = [sx / 2, sy / 2, sz / 2];
  const faces = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]
  ];
  const cc = col || [1, 1, 1];
  for (const [n, u, v] of faces) {
    const b = mb.vertices.length;
    const shade = n[1] > 0 ? 1.08 : n[1] < 0 ? 0.6 : 0.9;      // 頂面亮、底面暗
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const p = [0, 1, 2].map((i) => (n[i] + u[i] * su + v[i] * sv) * h[i]);
      mb.addVertex(createVector(...rot(p)), null, [su * 0.5 + 0.5, sv * 0.5 + 0.5], [cc[0] * shade, cc[1] * shade, cc[2] * shade, 1]);
    }
    mb.addTri(b, b + 1, b + 2);
    mb.addTri(b, b + 2, b + 3);
  }
}

function buildColored(mb) {
  const g = mb.build();
  g.vertexColors.isDefault = false;
  return g;
}

/**
 * Belon 式碎裂岩柱（Barlowe《Inferno》Belon 平原）：
 *  一疊錯位的長方岩塊沿傾斜軸堆高，側面附著剝落的細長碎片，頂端斷裂成尖片
 */
function belonSpire(mb, x, y0, z, H, W, yaw, lean, rnd, col) {
  const n = 6 + Math.floor(rnd() * 5);
  const ax = [-Math.sin(lean) * Math.cos(yaw), Math.cos(lean), Math.sin(lean) * Math.sin(yaw)];
  const side = [Math.sin(yaw), 0, Math.cos(yaw)];
  let acc = -W * 0.4;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const h = (H / n) * (0.7 + rnd() * 0.6);
    const w = W * (1 - 0.35 * t) * (0.85 + rnd() * 0.3);
    const d = W * (0.55 + rnd() * 0.4) * (1 - 0.35 * t);
    const off = (rnd() - 0.5) * W * 0.14;
    const c = [x + ax[0] * (acc + h / 2) + side[0] * off, y0 + ax[1] * (acc + h / 2), z + ax[2] * (acc + h / 2) + side[2] * off];
    const k = 0.75 + 0.35 * t + (rnd() - 0.5) * 0.15;              // 越高越亮（受光）、塊與塊色差
    mbBox(mb, c, w, h * 1.04, d, yaw + (rnd() - 0.5) * 0.25, lean + (rnd() - 0.5) * 0.12, V3.mul(col, k));
    // 剝落碎片：貼在塊側、細長、角度略偏
    if (rnd() < 0.7) {
      const sgn = rnd() < 0.5 ? -1 : 1;
      const sh = h * (0.8 + rnd() * 1.4);
      const so = [side[0] * sgn * (w * 0.55), 0, side[2] * sgn * (w * 0.55)];
      mbBox(mb, V3.add(c, V3.add(so, V3.mul(ax, (rnd() - 0.3) * h))), w * 0.18, sh, d * 0.4,
        yaw + (rnd() - 0.5) * 0.4, lean + (rnd() - 0.5) * 0.3, V3.mul(col, k * 0.85));
    }
    acc += h;
  }
  // 斷裂的頂端尖片
  const top = [x + ax[0] * acc, y0 + ax[1] * acc, z + ax[2] * acc];
  mbBox(mb, V3.add(top, V3.mul(ax, W * 0.6)), W * 0.22, W * 1.6, W * 0.3, yaw + 0.3, lean + 0.15, V3.mul(col, 1.15));
}

/** 遠景：遠方台地、Belon 岩柱、弧形肋牆、寶座（全部預先建好） */
class FarLand {
  constructor(world) {
    this.world = world;
    this.helper = new SpeciesGeometry();
    this._buildTerrain();
    this._buildSpires();
    this._buildWalls();
    this._buildThrone();
  }

  _buildTerrain() {
    const F = SPEC.env.far;
    const n = F.res;
    const ext = F.extent;
    const g = new p5.Geometry();
    const tg = this.world.gen;
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const x = -ext + (2 * ext * i) / n;
        const z = -ext + (2 * ext * j) / n;
        g.vertices.push(createVector(x, tg.farHeight(x, z), z));
        g.uvs.push(i / n, j / n);
        g.vertexColors.push(1, 1, 1, 1);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        const b = a + 1;
        const c = a + (n + 1);
        const d = c + 1;
        const xs = [a, b, c, d].map((k) => g.vertices[k]);
        if (xs.every((v) => Math.abs(v.x) < F.inner && Math.abs(v.z) < F.inner)) continue;   // 遊玩區由高解析網格負責
        g.faces.push([a, c, b], [b, c, d]);
      }
    }
    g.computeNormals();
    this.terrainGeom = g;
  }

  _farY(x, z) {
    return this.world.gen.farHeight(x, z);
  }

  _buildSpires() {
    const F = SPEC.env.far;
    const T = SPEC.env.zones.throne;
    const rnd = envRng(F.seed);
    const col = envRGB(F.rock);
    const mb = new MeshBuilder();
    this.spires = [];
    const place = (count, ring, Hr, Wr) => {
      for (let s = 0; s < count; s++) {
        const a = rnd() * Math.PI * 2;
        const rr = ring[0] + rnd() * (ring[1] - ring[0]);
        const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        if (Math.hypot(x - T.x, z - T.z) < T.base * 1.6) continue;
        const H = Hr[0] + rnd() * (Hr[1] - Hr[0]);
        const W = Wr[0] + rnd() * (Wr[1] - Wr[0]);
        // 同一方向的傾斜（畫面中岩柱整群朝一側傾倒）+ 個別偏差
        const lean = radians(F.leanDeg[0] + rnd() * (F.leanDeg[1] - F.leanDeg[0]));
        belonSpire(mb, x, this._farY(x, z) - 30, z, H, W, F.leanYaw + (rnd() - 0.5) * 0.7, lean, rnd, col);
        this.spires.push({ x, z, H });
      }
    };
    place(F.spires, F.spireRing, F.spireH, F.spireW);
    place(F.stumps, F.stumpRing, F.stumpH, F.stumpW);       // 低矮斷柱群（中景）
    this.spireGeom = buildColored(mb);
  }

  /** 弧形肋牆：長弧形橫樑 + 下方密排細肋（Belon 畫面中央的弧形結構） */
  _buildWalls() {
    const F = SPEC.env.far;
    const rnd = envRng(F.seed + 7);
    const col = envRGB(F.wallColor);
    const mb = new MeshBuilder();
    for (const Wd of F.walls) {
      const [cx, cz, R, a0, a1, Hw] = Wd;
      const len = R * Math.abs(a1 - a0);
      let ySum = 0, cnt = 0;
      for (let k = 0; k <= 20; k++) {
        const a = a0 + (a1 - a0) * k / 20;
        ySum += this._farY(cx + Math.cos(a) * R, cz + Math.sin(a) * R); cnt++;
      }
      const beamY = ySum / cnt + Hw;
      const nb = Math.ceil(len / 110);
      for (let k = 0; k < nb; k++) {
        const a = a0 + (a1 - a0) * (k + 0.5) / nb;
        const x = cx + Math.cos(a) * R, z = cz + Math.sin(a) * R;
        const yaw = -a;     // 切線方向
        mbBox(mb, [x, beamY, z], 70, 60, 118 * (len / nb) / 110, yaw, 0, V3.mul(col, 1.05));
        mbBox(mb, [x, beamY + 38, z], 46, 18, 118 * (len / nb) / 110, yaw, 0, V3.mul(col, 1.18));   // 頂緣
      }
      const nr = Math.floor(len / F.ribGap);
      for (let k = 0; k < nr; k++) {
        const a = a0 + (a1 - a0) * (k + 0.5) / nr;
        const x = cx + Math.cos(a) * R, z = cz + Math.sin(a) * R;
        const g = this._farY(x, z) - 20;
        const h = beamY - 30 - g;
        if (h < 20) continue;
        mbBox(mb, [x, g + h / 2, z], 34, h, 9, -a, (rnd() - 0.5) * 0.05, V3.mul(col, 0.7 + rnd() * 0.15));
      }
    }
    this.wallGeom = buildColored(mb);
  }

  /**
   * 寶座（啟示錄 4 章意象）：七層有簷口與壁柱的金色台基、正面長階、頂部列柱環、
   *  高背王座、王座後方的光環（虹）、座前七盞燈台、四角方尖碑
   */
  _buildThrone() {
    const T = SPEC.env.zones.throne;
    const H = this.helper;
    const M = SPECIES_MAT.carapace;
    const stone = envRGB(T.color);
    const dark = V3.mul(stone, 0.55);
    const mb = new MeshBuilder();
    const glow = new MeshBuilder();
    const tierH = T.height / T.tiers;
    let y = 0;
    let topW = 0;
    for (let i = 0; i < T.tiers; i++) {
      const w = T.base * (1 - (i / T.tiers) * 0.72);
      const k = 0.72 + 0.28 * (i / (T.tiers - 1));
      const c = V3.mul(stone, k);
      mbBox(mb, [0, y + tierH * 0.04, 0], w * 1.03, tierH * 0.08, w * 1.03, 0, 0, V3.mul(c, 0.8));      // 基座線腳
      mbBox(mb, [0, y + tierH * 0.48, 0], w, tierH * 0.84, w, 0, 0, c);                               // 台身
      mbBox(mb, [0, y + tierH * 0.93, 0], w * 1.06, tierH * 0.1, w * 1.06, 0, 0, V3.mul(c, 1.12));      // 簷口
      mbBox(glow, [0, y + tierH * 0.86, 0], w * 1.012, tierH * 0.035, w * 1.012, 0, 0, [1, 1, 1]);     // 簷下金光帶
      // 壁柱：四面等距的浮凸柱
      const np = Math.max(3, Math.round(w / 180));
      for (let side = 0; side < 4; side++) {
        const yaw = (side * Math.PI) / 2;
        for (let p = 0; p < np; p++) {
          const o = (p / (np - 1) - 0.5) * w * 0.86;
          const lx = o, lz = w / 2 + 6;
          const x = lx * Math.cos(yaw) + lz * Math.sin(yaw), z = -lx * Math.sin(yaw) + lz * Math.cos(yaw);
          mbBox(mb, [x, y + tierH * 0.48, z], 26, tierH * 0.8, 14, yaw, 0, V3.mul(c, 1.05));
        }
      }
      y += tierH;
      topW = w;
    }
    // 正面長階（+Z 面向遊玩區，render 時旋轉）
    const steps = T.steps;
    const run = T.base * 0.5;
    const zTop = topW / 2, zBot = T.base / 2 + run;
    const dz = (zBot - zTop) / steps;
    for (let s = 0; s < steps; s++) {
      const t = (s + 1) / steps;
      const sy = T.height * t;
      mbBox(mb, [0, sy / 2, zBot - dz * (s + 0.5)], T.stairW, sy, dz * 1.02, 0, 0, V3.mul(stone, 0.7 + 0.3 * t));
    }
    for (const sx of [-1, 1]) {                                                                     // 階梯兩側欄牆
      for (let s = 0; s < steps; s += 2) {
        const t = (s + 1) / steps;
        mbBox(mb, [sx * (T.stairW / 2 + 16), T.height * t + 30, zBot - dz * (s + 0.5)], 26, 70, dz * 2, 0, 0, V3.mul(stone, 0.85));
      }
    }
    // 頂部列柱環 + 環形額枋
    const R = topW * 0.42;
    const colH = T.colH;
    for (let i = 0; i < T.columns; i++) {
      const a = (2 * Math.PI * i) / T.columns;
      const x = Math.cos(a) * R, z = Math.sin(a) * R;
      if (z > R * 0.75) continue;                                                                    // 正面留出入口
      H._tube(mb, (t) => [x, y + colH * t, z], (t) => 24 * (1 - 0.15 * t), {
        rings: 6, sides: 16, mat: M, disp: (t, th) => -2.5 * Math.max(0, Math.cos(th * 8))           // 凹槽（fluting）
      });
      mbBox(mb, [x, y + 8, z], 64, 16, 64, a, 0, stone);
      mbBox(mb, [x, y + colH + 8, z], 70, 18, 70, a, 0, V3.mul(stone, 1.1));
    }
    H._tube(mb, (t) => {
      const a = Math.PI / 2 + 0.72 + t * (Math.PI * 2 - 1.44);      // 環形額枋（正面開口）
      return [Math.cos(a) * R, y + colH + 30, Math.sin(a) * R];
    }, () => 24, { rings: 48, sides: 8, mat: M });
    // 王座：三階座台 + 座 + 扶手 + 高聳尖背
    const ty = y;
    for (let i = 0; i < 3; i++) mbBox(mb, [0, ty + 14 + i * 28, -20 + i * 6], 340 - i * 70, 28, 300 - i * 60, 0, 0, V3.mul(stone, 0.9 + i * 0.05));
    const sy = ty + 84;
    mbBox(mb, [0, sy + 30, 0], 150, 60, 130, 0, 0, V3.mul(stone, 1.1));
    for (const sx of [-1, 1]) {
      mbBox(mb, [sx * 82, sy + 70, 0], 22, 80, 130, 0, 0, stone);
      mbBox(mb, [sx * 82, sy + 115, 60], 34, 34, 34, 0, 0, V3.mul(stone, 1.15));
    }
    mbBox(mb, [0, sy + 230, -58], 160, 400, 26, 0, 0, V3.mul(stone, 1.05));
    for (const sx of [-1, 0, 1]) mbBox(mb, [sx * 58, sy + 470 - Math.abs(sx) * 90, -58], 34, 180 - Math.abs(sx) * 60, 30, 0, sx * 0.12, V3.mul(stone, 1.2));
    // 光環（虹，如綠寶石）：王座後方直立圓環 + 內環
    H._tube(glow, (t) => [Math.cos(t * Math.PI * 2) * T.haloR, sy + 330 + Math.sin(t * Math.PI * 2) * T.haloR, -110], () => 16, { rings: 64, sides: 8, mat: M });
    H._tube(glow, (t) => [Math.cos(t * Math.PI * 2) * T.haloR * 0.8, sy + 330 + Math.sin(t * Math.PI * 2) * T.haloR * 0.8, -112], () => 7, { rings: 64, sides: 6, mat: M });
    // 七盞燈台：座前弧形排列
    for (let i = 0; i < 7; i++) {
      const a = Math.PI / 2 + (i - 3) * 0.22;
      const x = Math.cos(a) * R * 0.62, z = Math.sin(a) * R * 0.62;
      mbBox(mb, [x, ty + 90, z], 22, 180, 22, a, 0, V3.mul(stone, 0.95));
      mbBox(mb, [x, ty + 185, z], 46, 12, 46, a, 0, stone);
      H._ellipsoid(glow, [x, ty + 215, z], [22, 30, 22], { rings: 8, sides: 10, mat: M });
    }
    // 四角方尖碑（金頂）
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = sx * T.base * 0.62, z = sz * T.base * 0.62;
      mbBox(mb, [x, T.obelisk / 2, z], 90, T.obelisk, 90, 0, 0, dark);
      mbBox(glow, [x, T.obelisk + 50, z], 60, 100, 60, Math.PI / 4, 0, [1, 1, 1]);
    }
    this.throneGeom = buildColored(mb);
    this.throneGlow = glow.build();
    const toC = Math.atan2(-T.x, -T.z);                   // 正面（+Z）朝向世界中心
    this.throne = { x: T.x, z: T.z, y: this._farY(T.x, T.z) - 10, yaw: toC };
  }

  /** grown = true：岩柱、肋牆、寶座本體由 grow-land.js 繪製，這裡只畫發光處 */
  render(world, grown) {
    specularMaterial(8);
    if (!grown) { model(this.spireGeom); model(this.wallGeom); }
    const T = SPEC.env.zones.throne;
    const th = this.throne;
    push();
    translate(th.x, th.y, th.z);
    rotateY(th.yaw);
    specularMaterial(120);
    shininess(30);
    if (!grown) model(this.throneGeom);
    fill(T.glow);
    emissiveMaterial(T.glow);
    model(this.throneGlow);
    emissiveMaterial(0);
    pop();
  }
}

class World {
  constructor() {
    this.gen = new TerrainGen();          // 先建高度圖（之後所有系統都用 getGroundHeight）
    this.spatialGrid = new SpatialHashGrid3D(SPEC.system.spatialGridCellSize);
    this.dustParticles = [];
    this.initDustParticles();
    this.terrainGeom = null;
    this.mats = null;
    this.soundHits = [];                 // 雷擊與流星落點（sound-scene.js 取走）
    this.fire = new FireField(this);
    this.particles = new EnvParticles();
    this.flora = new FloraField(this);
    this.props = new ApocalypseProps(this);
    this.section = new CrossSection();
    this.far = new FarLand(this);
    this.view = { sunView: [0, 1, 0], upView: [0, 1, 0], camY: 0 };
    this.horizonY = 0.5;
    this._theme = SPEC.env.theme;
  }

  /** 著色器（需 WEBGL 畫布已建立） */
  _materials() {
    if (!this.mats) {
      this.mats = {
        fog: makeFogMaterial(),
        terrain: makeTerrainMaterial(),
        sky: makeSkyShader(),
        blit: makeBlitShader(),
        heat: makeHeatFilter()
      };
    }
    return this.mats;
  }

  get theme() {
    return SPEC.env.theme;
  }

  /** 切換場景主題：重建地形頂點色、植物配置 */
  setTheme(t) {
    SPEC.env.theme = t;
    this._theme = t;
    this.terrainGeom = null;
    this.flora.place();
    if (this.land && this.land.active) {          // 換主題：岩石配置不同，荒地另算一張（算過就直接用）
      const c = this.land.cache[t];
      if (c) { this.land.cur = c; this.land.map = c.map; }
      else { this.land.active = false; if (this.onNeedLand) this.onNeedLand(); }
    }
  }

  fogParams() {
    const f = SPEC.env.fog[this.theme];
    return { color: envRGB(f.color), density: SPEC.world.fogDensity * f.mul };
  }

  initDustParticles() {
    this.dustParticles = [];
    const halfSize = SPEC.world.size * 0.5;
    for (let i = 0; i < SPEC.world.dustCount; i++) {
      this.dustParticles.push({
        pos: createVector(random(-halfSize, halfSize), random(SPEC.world.seaLevel, SPEC.world.ceilingY), random(-halfSize, halfSize)),
        vel: createVector(random(-SPEC.world.dustSpeed, SPEC.world.dustSpeed), random(-SPEC.world.dustSpeed * 0.3, SPEC.world.dustSpeed * 0.5),
          random(-SPEC.world.dustSpeed, SPEC.world.dustSpeed)),
        size: SPEC.world.dustSize
      });
    }
  }

  update() {
    if (this._theme !== SPEC.env.theme) this.setTheme(SPEC.env.theme);   // GUI 改主題
    const halfSize = SPEC.world.size * 0.5;
    for (const p of this.dustParticles) {
      p.pos.add(p.vel);
      if (p.pos.x < -halfSize) p.pos.x = halfSize;
      if (p.pos.x > halfSize) p.pos.x = -halfSize;
      if (p.pos.y < SPEC.world.seaLevel) p.pos.y = SPEC.world.ceilingY;
      if (p.pos.y > SPEC.world.ceilingY) p.pos.y = SPEC.world.seaLevel;
      if (p.pos.z < -halfSize) p.pos.z = halfSize;
      if (p.pos.z > halfSize) p.pos.z = -halfSize;
    }
    this.fire.update();
    this.props.update();
    this.particles.update(this);
  }

  // ── 對生物的影響 ──

  /** 恐懼值介面（flock.js 群居觸發、hunt.js 卵）：附近野火強度 0..1 */
  getFireFear(pos) {
    return this.fire.fearAt(pos);
  }

  /** 火焰區域：個體受傷 */
  applyFireEffects(creatures) {
    const F = SPEC.env.fire;
    if (!this.fire.burning.length) return;
    for (const c of creatures) {
      if (!this.fire.isBurningAt(c.pos)) continue;
      if (c.pos.y - this.getGroundHeight(c.pos.x, c.pos.z) > F.flameHeight) continue;
      c.energy -= F.damage;
      c._burnT = 30;
    }
  }

  /** 示範按鈕 / 舊介面：在 (x, z) 點火 */
  igniteAt(x, z) {
    for (let i = 0; i < 6; i++) this.fire.ignite(x + (Math.random() - 0.5) * 300, z + (Math.random() - 0.5) * 300);
  }

  getGroundHeight(x, z) {
    if (!SPEC.world.terrain.enabled) return SPEC.world.seaLevel;
    if (!this.gen) return SPEC.world.seaLevel;
    const h = this.gen.heightAt(x, z);
    if (h === null) return this.gen.farHeight(x, z);
    return this.land ? h + this.land.sandAt(x, z) : h;
  }

  /** 是否位於鹽灘或砂石窪地（不可燃、不長植物） */
  inZone(x, z) {
    const Z = SPEC.env.zones;
    return Math.hypot(x - Z.glass.x, z - Z.glass.z) < zoneShoreR(Z.glass, x, z) ||
      Math.hypot(x - Z.lake.x, z - Z.lake.z) < zoneShoreR(Z.lake, x, z) + 60;
  }

  // ── 地形 ──

  _buildTerrain() {
    const E = SPEC.env.terrain;
    const T = SPEC.world.terrain;
    const pal = E[this.theme];
    const half = SPEC.world.size * 0.5;
    const n = this.land && this.land.active ? SPEC.grow.land.res : E.res;
    const g = new p5.Geometry();
    const lo = color(pal.low), hi = color(pal.high), marsh = color(pal.marsh), salt = color(E.salt);
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        const x = -half + (2 * half * i) / n;
        const z = -half + (2 * half * j) / n;
        const y = this.getGroundHeight(x, z);
        const h = y - SPEC.world.seaLevel;
        // 頂點色只帶主題色調；岩／沙／苔／鹽依坡度與高度在 shader 混合
        const c = this.theme === 'apocalypse' ? lerpColor(lo, hi, constrain(h / T.amp * 0.5 + 0.5, 0, 1)) : color(255);
        g.vertices.push(createVector(x, y, z));
        g.uvs.push(i / n, j / n);
        g.vertexColors.push(red(c) / 255, green(c) / 255, blue(c) / 255, 1);
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        const b = a + 1;
        const c = a + (n + 1);
        const d = c + 1;
        g.faces.push([a, c, b], [b, c, d]);
      }
    }
    g.computeNormals();
    this.terrainGeom = g;
  }

  /** 光照：乳白漫射主光（溫室）／暗紅（天啟） */
  applyLights() {
    const L = SPEC.env.light[this.theme];
    ambientLight(L.ambient[0], L.ambient[1], L.ambient[2]);
    directionalLight(L.dir[0], L.dir[1], L.dir[2], L.dirVec[0], L.dirVec[1], L.dirVec[2]);
  }

  clearColor() {
    return SPEC.env.fog[this.theme].color;
  }

  _skyColors() {
    return SPEC.env.sky[this.theme];
  }

  renderSky(cam) {
    const M = this._materials();
    const S = SPEC.env.sky;
    const C = this._skyColors();
    const sh = M.sky;
    push();
    noStroke();
    drawingContext.depthMask(false);
    shader(sh);
    sh.setUniform('uZenith', envRGB(C.zenith));
    sh.setUniform('uHorizon', envRGB(C.horizon));
    sh.setUniform('uGround', envRGB(C.ground));
    sh.setUniform('uCloud', envRGB(C.cloud));
    sh.setUniform('uCloudDark', envRGB(C.cloudDark));
    sh.setUniform('uGlow', envRGB(C.glow));
    sh.setUniform('uSunDir', S.sunDir);
    sh.setUniform('uMoonDir', S.moonDir);
    sh.setUniform('uCorona', envRGB(S.corona));
    sh.setUniform('uMoon', envRGB(S.moon));
    sh.setUniform('uCloudScale', S.cloudScale);
    sh.setUniform('uCloudSpeed', S.cloudSpeed);
    sh.setUniform('uCloudAlpha', S.cloudAlpha);
    sh.setUniform('uCover', S.cloudCover);
    sh.setUniform('uTime', millis());
    sh.setUniform('uTheme', this.theme === 'apocalypse' ? 1 : 0);
    sh.setUniform('uSunSize', S.sunSize);
    sh.setUniform('uMoonSize', S.moonSize);
    sh.setUniform('uGlowPow', S.glowPow);
    translate(cam.x, cam.y, cam.z);
    sphere(S.radius, S.detailX, S.detailY);
    drawingContext.depthMask(true);
    pop();
  }

  /** 每幀：相機視圖空間中的太陽方向、世界上方向、相機高度（空氣透視霧用） */
  updateView() {
    if (typeof mainCam === 'undefined' || !mainCam) return;
    const e = [mainCam.eyeX, mainCam.eyeY, mainCam.eyeZ];
    const c = [mainCam.centerX, mainCam.centerY, mainCam.centerZ];
    let zc = V3.norm(V3.sub(e, c));
    const xc = V3.norm(V3.cross([mainCam.upX, mainCam.upY, mainCam.upZ], zc));
    const yc = V3.cross(zc, xc);
    const toView = (w) => { const p = [w[0], -w[1], w[2]]; return [V3.dot(p, xc), V3.dot(p, yc), V3.dot(p, zc)]; };
    const sun = V3.norm(SPEC.env.sky.sunDir);
    this.view = { sunView: V3.norm(toView(sun)), upView: V3.norm(toView([0, 1, 0])), camY: -e[1], sunWorld: sun, cam: [e[0], -e[1], e[2]] };
  }

  /** 視圖空間霧（fog / terrain / 蜂蝗材質） */
  setFogUniforms(sh) {
    const f = this.fogParams();
    const A = SPEC.env.air;
    sh.setUniform('uFogColor', f.color);
    sh.setUniform('uFogDensity', f.density);
    sh.setUniform('uSunView', this.view.sunView);
    sh.setUniform('uUpView', this.view.upView);
    sh.setUniform('uCamY', this.view.camY);
    sh.setUniform('uSunCol', envRGB(A.sunCol));
    sh.setUniform('uFogH', A.fogHeight);
    sh.setUniform('uScatter', A.scatter);
  }

  _fogUniforms(sh) {
    this.setFogUniforms(sh);
  }

  renderTerrain() {
    if (!SPEC.world.terrain.enabled) return;
    if (!this.terrainGeom) this._buildTerrain();
    if (this.land && this.land.active) { this.land.renderGround(); return; }
    const M = this._materials();
    const E = SPEC.env.terrain;
    const sh = M.terrain;
    push();
    noStroke();
    shader(sh);
    this._fogUniforms(sh);
    sh.setUniform('uFireMap', this.fire.tex);
    sh.setUniform('uWorldHalf', SPEC.world.size * 0.5);
    sh.setUniform('uTime', millis());
    sh.setUniform('uSeaLevel', SPEC.world.seaLevel);
    sh.setUniform('uAsh', envRGB(E.ash));
    sh.setUniform('uBurnGlow', envRGB(E.burnGlow));
    sh.setUniform('uFissureOn', this.theme === 'apocalypse' ? 1 : 0);
    sh.setUniform('uFissureFreq', E.fissure.freq);
    sh.setUniform('uFissureW', E.fissure.width);
    const MT = SPEC.env.material;
    const apoc = this.theme === 'apocalypse';
    sh.setUniform('uRock', envRGB(apoc ? '#2a201b' : MT.rock));
    sh.setUniform('uSand', envRGB(apoc ? '#3a2a22' : MT.sand));
    sh.setUniform('uWet', envRGB(apoc ? '#1a1210' : MT.wet));
    sh.setUniform('uMoss', envRGB(apoc ? '#2a1c16' : MT.moss));
    sh.setUniform('uGrass', envRGB(apoc ? '#33221a' : MT.grass));
    sh.setUniform('uSalt', envRGB(E.salt));
    sh.setUniform('uRockSlope', MT.rockSlope);
    sh.setUniform('uSaltBand', E.saltBand);
    sh.setUniform('uSaltEdge', E.saltEdge);
    sh.setUniform('uWetBand', MT.wetBand);
    sh.setUniform('uDetailFreq', MT.detailFreq);
    sh.setUniform('uMacroFreq', MT.macroFreq);
    sh.setUniform('uSaltFreq', E.saltFreq);
    sh.setUniform('uSaltAmt', apoc ? 0 : E.saltAmount);
    sh.setUniform('uStrataFreq', MT.strataFreq);
    sh.setUniform('uRipple', [MT.ripple.freq, MT.ripple.amp, MT.ripple.angle]);
    sh.setUniform('uPebble', MT.pebble);
    sh.setUniform('uCrevice', MT.crevice);
    const ZG = SPEC.env.zones.glass;
    sh.setUniform('uPan', [ZG.x, ZG.z, ZG.r, apoc ? 0.45 : 1]);       // 乾鹽灘
    sh.setUniform('uStrataAmt', MT.strataAmt);
    model(this.terrainGeom);
    model(this.far.terrainGeom);           // 遠景山脈與台地（同一材質）
    pop();
  }

  /** 以霧材質包住一段繪製（植物、岩石、蛙、獵物、卵…） */
  withFog(fn) {
    const M = this._materials();
    push();
    noStroke();
    shader(M.fog);
    this._fogUniforms(M.fog);
    fn();
    pop();
  }

  /** 不透明背景：天空 → 地形 → 植物 → 天啟道具 → 剖面方塊 → 浮塵 */
  renderBackdrop(cam) {
    this._materials();
    this.updateView();
    if (cam) this.renderSky(cam);
    const grown = this.land && this.land.active;
    if (grown) this.land.renderRocks(cam);        // 先畫岩石：被擋住的地面就不必計算
    this.renderTerrain();
    this.withFog(() => {
      this.far.render(this, grown);
      if (!grown) this.flora.render(cam, this._materials().fog);
      this.section.render(cam, this);
    });
    if (SPEC.layers.bounds) {
      push();
      translate(0, (SPEC.world.ceilingY + SPEC.world.seaLevel) * 0.5, 0);
      noFill();
      stroke(SPEC.world.colorGrid);
      box(SPEC.world.size, SPEC.world.ceilingY - SPEC.world.seaLevel, SPEC.world.size);
      pop();
    }
    if (SPEC.layers.dust) {
      push();
      const dc = this.theme === 'apocalypse' ? [255, 120, 60, 150] : [255, 255, 245, 140];
      stroke(dc[0], dc[1], dc[2], dc[3]);
      strokeWeight(SPEC.world.dustSize);
      for (const p of this.dustParticles) point(p.pos.x, p.pos.y, p.pos.z);
      pop();
    }
  }

  renderParticles(cam) {
    this.particles.render(cam, this);
  }

  /** 計算地平線在畫面中的位置（需在世界座標翻轉的 push 內呼叫） */
  computeHorizon(cam) {
    if (!cam || cam.cx === undefined) return;
    const f = createVector(cam.cx - cam.x, 0, cam.cz - cam.z);
    if (f.magSq() < 1e-6) return;
    f.normalize().mult(SPEC.env.sky.radius * 0.8);
    const s = worldToScreen(createVector(cam.x + f.x, SPEC.world.seaLevel, cam.z + f.z));
    this.horizonY = constrain(s.y / height, -0.5, 1.5);
    const sun = V3.norm(SPEC.env.sky.sunDir);
    const vd = V3.norm([cam.cx - cam.x, cam.cy - cam.y, cam.cz - cam.z]);
    const facing = V3.dot(vd, sun);
    const sp = worldToScreen(createVector(cam.x + sun[0] * 8000, cam.y + sun[1] * 8000, cam.z + sun[2] * 8000));
    this.sunScreen = [sp.x / width, 1 - sp.y / height];
    this.sunVis = envSmooth(0.05, 0.45, facing);
  }

  /**
   * 每幀開始：把整個 3D 場景畫進 createFramebuffer()（含深度貼圖）
   * 之後 applyHeatHaze() 在該 framebuffer 上執行 filter shader，再貼回主畫布
   */
  beginFrame() {
    if (!SPEC.env.heat.framebuffer) return;
    if (!this.sceneFB) this.sceneFB = createFramebuffer();
    if (this._fbOn) { this.sceneFB.end(); this._fbOn = false; }
    this.sceneFB.begin();
    this._fbOn = true;
    if (typeof mainCam !== 'undefined' && mainCam) setCamera(mainCam);   // framebuffer 預設用自己的相機，改回主相機
  }

  /** 熱浪後處理（畫面最後一步）：只扭曲地平線附近、且只扭曲遠處（深度 > hazeNear） */
  applyHeatHaze() {
    const M = this._materials();
    const useFB = !!(this._fbOn && this.sceneFB);
    M.heat.setUniform('uUseDepth', useFB ? 1 : 0);
    if (useFB) {
      M.heat.setUniform('uDepth', this.sceneFB.depth);
      M.heat.setUniform('uNF', [SPEC.camera.near, SPEC.camera.far]);
      M.heat.setUniform('uHazeD', SPEC.env.heat.hazeDepth);
    }
    const H = SPEC.env.heat;
    const boost = 1 + H.fireBoost * Math.min(1, this.fire.burning.length / 200);
    M.heat.setUniform('uHorizon', 1 - this.horizonY);
    M.heat.setUniform('uBand', H.band);
    M.heat.setUniform('uAmp', H.amp * boost);
    M.heat.setUniform('uFreq', H.freq);
    M.heat.setUniform('uTime', millis() * H.speed);
    const RY = SPEC.env.rays;
    M.heat.setUniform('uSun', this.sunScreen || [0.5, 1.2]);
    M.heat.setUniform('uRays', RY.strength * (this.sunVis || 0));
    M.heat.setUniform('uDecay', RY.decay);
    M.heat.setUniform('uThresh', RY.threshold);
    M.heat.setUniform('uVig', RY.vignette);
    filter(M.heat);                                   // framebuffer 啟用中 → filter 作用在場景 framebuffer
    if (useFB) {
      this._blitFB();
    }
  }

  /** 攝影棚等不需熱浪的畫面：結束 framebuffer 並貼回 */
  finishFrameNoFilter() {
    if (this._fbOn && this.sceneFB) this._blitFB();
  }

  _blitFB() {
    const M = this._materials();
    {
      this.sceneFB.end();
      this._fbOn = false;
      // 貼回主畫布（裁切空間全螢幕四邊形）
      clear();
      push();
      noStroke();
      shader(M.blit);
      M.blit.setUniform('uTex', this.sceneFB);
      M.blit.setUniform('uFlipY', SPEC.env.heat.flipY ? 1 : 0);
      plane(1, 1);
      pop();
    }
  }

  getBoundaryAvoidForce(pos, vel, maxSpeed, maxForce) {
    const halfSize = SPEC.world.size * 0.5;
    const margin = SPEC.world.boundaryMargin;
    const steer = createVector(0, 0, 0);
    if (pos.x < -halfSize + margin) steer.x += map(pos.x, -halfSize, -halfSize + margin, maxForce, 0);
    else if (pos.x > halfSize - margin) steer.x -= map(pos.x, halfSize - margin, halfSize, 0, maxForce);
    if (pos.y < SPEC.world.seaLevel + margin) steer.y += map(pos.y, SPEC.world.seaLevel, SPEC.world.seaLevel + margin, maxForce * 1.5, 0);
    else if (pos.y > SPEC.world.ceilingY - margin) steer.y -= map(pos.y, SPEC.world.ceilingY - margin, SPEC.world.ceilingY, 0, maxForce);
    if (pos.z < -halfSize + margin) steer.z += map(pos.z, -halfSize, -halfSize + margin, maxForce, 0);
    else if (pos.z > halfSize - margin) steer.z -= map(pos.z, halfSize - margin, halfSize, 0, maxForce);
    steer.limit(maxForce);
    return steer;
  }

  /** 舊介面相容：一次畫完背景（lab / 單隻模式用） */
  render(shaderManager, cam) {
    this.renderBackdrop(cam);
  }
}

// 支援全域掛載與測試環境
if (typeof window !== 'undefined') {
  window.World = World;
  window.FireField = FireField;
  window.FloraField = FloraField;
  window.CrossSection = CrossSection;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = World;
}
