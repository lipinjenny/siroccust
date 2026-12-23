/**
 * demo-swarm.js
 * 遷移中的族群。以秒計時（畫面慢不會變慢動作），真的在荒地上前進。
 *  散居 drift → 群居遷移 swarm → 獵食 hunt（號令 → 此起彼伏的回應 → 追擊 → 降落 → 進食）→ 散居
 * 單位：公分、秒
 */
const DEMO = {
  count: 120, tile: 8000, margin: 800,
  drift: { v: 430, slot: [1900, 1700, 330], alt: 560, roam: 1.0, flap: 1.55 },
  swarm: { v: 780, slot: [1050, 560, 240], alt: 430, roam: 0.5, flap: 2.0 },
  chase: { v: 1180, flap: 2.9 },
  seats: 36, feedSec: 42
};

class DemoSwarm {
  constructor(land) {
    this.land = land; this.t = 0; this.mode = 'drift'; this.modeT = 0; this.th = 0.62; this.dth = 0; this.a = { x: 0, z: 0 }; this.v = DEMO.drift.v; this.events = []; this.puffs = [];
    this.all = Array.from({ length: DEMO.count }, (_, i) => this._make(i)); this.hero = this.all[0];
    this.hero.slot = [0, 0, -0.25]; for (const c of this.all) { const d = this._want(c); c.pos.set(d[0], d[1], d[2]); }
  }
  _r(a, b) { return a + (b - a) * Math.random(); }
  _g() { return (Math.random() + Math.random() + Math.random() - 1.5) * 0.9; }

  _make(i) {
    const c = { seed: i * 7 + 3, i, pos: createVector(0, 500, 0), vel: createVector(1, 0, 0), currentUp: createVector(0, 1, 0), bobOffset: 0, state: 'FLY', huntMode: 'free', hs: { state: 'PATROL' }, phaseRatio: 0, flapPhase: this._r(0, 6.28), currentFlapFreq: 0.4, energy: 50, getMaxSpeed: () => 4 };
    Object.assign(c, { v: [Math.cos(this.th) * 400, 0, Math.sin(this.th) * 400], ac: [0, 0, 0], slot: [this._g(), this._g(), this._g()], ds: [0, 0, 0], w: this._r(0.88, 1.13), j: this._r(0, 50), group: 0, seat: -1, tm: 0, say: -1, go: -1, mul: 1, glide: 0, orb: this._r(0, 6.28), or: this._r(650, 1700), oa: this._r(260, 900) });
    return c;
  }

  // ── 切換 ──
  next() { this.set(this.mode === 'drift' ? 'swarm' : this.mode === 'swarm' ? 'hunt' : 'drift'); }
  set(m) {
    if (m === this.mode) return;
    const was = this.mode; this.mode = m; this.modeT = 0;
    if (m === 'hunt') this._command();
    else for (const c of this.all) { c.say = c.go = -1; if (c.seat >= 0) { c.leave = this.t + this._r(0, 2.6); } else c.hs.state = 'PATROL'; c.turn = this.t + this._r(0, was === 'drift' ? 5 : 3.5); }
    if (was === 'hunt') { this.site = null; }
  }

  /** 號令：一隻先叫，其他安靜；接著由近到遠此起彼伏地回應，回應過的才進入獵食 */
  _command() {
    const h = this.hero, t = this.t, reps = []; h.hs.state = 'DETECT'; h.say = t + 1.0; h.go = t + 8.5; h.called = 0; h.turn = t;
    const list = this.all.filter((c) => c !== h).map((c) => [Math.hypot(c.pos.x - h.pos.x, c.pos.y - h.pos.y, c.pos.z - h.pos.z), c]).sort((a, b) => a[0] - b[0]);
    list.forEach(([d, c], k) => {
      const wave = 3.4 + d / 900 + Math.pow(Math.random(), 1.4) * 5.2; c.say = t + wave; c.go = c.say + this._r(0.7, 2.4); c.turn = c.say;
      const voice = k < 3 ? 'howl' : Math.random() < (d < 1500 ? 0.4 : 0.16) ? 'howl' : Math.random() < 0.3 ? 'scrape' : Math.random() < 0.2 ? 'burst' : '';
      if (voice) reps.push({ id: c.seed, wait: wave, kind: voice, g: this._r(0.55, 1) });
    });
    this.events.push({ type: 'command', id: h.seed, replies: reps, again: 5.6 }); this.site = null;
  }

  /** 前方找一塊平坦、沒有岩柱的地方降落 */
  _site() {
    let best = null; const L = this.land;
    for (let i = 0; i < 26; i++) {
      const a = this.th + this._r(-0.5, 0.5), d = this._r(5200, 7600), x = this.a.x + Math.cos(a) * d, z = this.a.z + Math.sin(a) * d; let s = 0; const y = L.heightAt(x, z);
      for (let k = 0; k < 8; k++) s += Math.abs(L.heightAt(x + Math.cos(k * 0.785) * 500, z + Math.sin(k * 0.785) * 500) - y);
      for (const o of L.gather(x, z, 900)) for (const q of o.obs) s += Math.max(0, 1300 - Math.hypot(q.x - x, q.z - z) + q.r) * 2;
      if (!best || s < best.s) best = { x, z, s };
    }
    this.site = { ...best, seats: Array.from({ length: DEMO.seats }, (_, i) => { const r = 112 * Math.sqrt(i + 0.6) * this._r(0.9, 1.12), a = i * 2.39996 + this._r(-0.25, 0.25); return { x: best.x + Math.cos(a) * r, z: best.z + Math.sin(a) * r, who: null }; }) };
  }

  // ── 每格 ──
  update(dt) {
    let n = Math.max(1, Math.ceil(dt / 0.034)); const h = dt / n; while (n--) this._step(h);
    for (const c of this.all) this._pose(c, dt);
  }

  _step(dt) {
    this.t += dt; this.modeT += dt; const t = this.t, D = DEMO, hunt = this.mode === 'hunt', S = this.mode === 'drift' ? D.drift : D.swarm;
    // 遷移方向：緩慢蜿蜒，不會折返
    this.dth += (this._r(-1, 1) * 0.12 - this.dth * 0.25) * dt * 2; const near = this.land.near; let push = 0; const fx = Math.cos(this.th), fz = Math.sin(this.th);
    for (const o of near) for (const q of o.obs) { if (q.top - this.land.heightAt(q.x, q.z) < 700) continue; const dx = q.x - this.a.x, dz = q.z - this.a.z, a = dx * fx + dz * fz, l = -dx * fz + dz * fx, w = q.r + 450; if (a > 0 && a < 3200 && Math.abs(l) < w) push += (l > 0 ? -1 : 1) * (1 - a / 3200) * (1 - Math.abs(l) / w); }
    let tv = S.v;
    if (this.site) { const dx = this.site.x - this.a.x, dz = this.site.z - this.a.z, d = Math.hypot(dx, dz); let e = Math.atan2(dz, dx) - this.th; e = Math.atan2(Math.sin(e), Math.cos(e)); if (d > 500) this.th += e * Math.min(1, dt * 0.9); tv = Math.min(D.chase.v, d * 0.9); if (d < 60) tv = 0; }
    else this.th += (this.dth + Math.max(-0.35, Math.min(0.35, push * 0.5))) * dt;
    this.v += (tv - this.v) * Math.min(1, dt * 0.8); this.a.x += Math.cos(this.th) * this.v * dt; this.a.z += Math.sin(this.th) * this.v * dt;
    if (hunt && !this.site && t > this.hero.go) this._site();
    if (hunt && this.site && this.modeT > 24 + D.feedSec) this.set('drift');                  // 吃完自然散去
    // 互相讓開
    const A = this.all, N = A.length;
    for (const c of A) { c.sx = c.sy = c.sz = 0; }
    for (let i = 0; i < N; i++) { const p = A[i].pos; for (let j = i + 1; j < N; j++) { const q = A[j].pos, dx = p.x - q.x; if (dx > 240 || dx < -240) continue; const dz = p.z - q.z; if (dz > 240 || dz < -240) continue; const dy = p.y - q.y, d2 = dx * dx + dy * dy * 1.6 + dz * dz; if (d2 > 57600 || d2 < 1) continue; const d = Math.sqrt(d2), k = (1 - d / 240) * 900 / d; A[i].sx += dx * k; A[i].sy += dy * k; A[i].sz += dz * k; A[j].sx -= dx * k; A[j].sy -= dy * k; A[j].sz -= dz * k; } }
    for (const c of A) this._move(c, dt, S, hunt);
  }

  _want(c) {
    const S = c.group > 0.5 ? DEMO.swarm : DEMO.drift, f = [Math.cos(this.th), Math.sin(this.th)], t = this.t, r = S.roam, k = c === this.hero ? 0.25 : 1;
    const al = c.slot[0] * S.slot[0] + (Math.sin(t * 0.11 * c.w + c.j) * 420 + Math.sin(t * 0.37 + c.j * 3) * 110) * r * k, la = c.slot[1] * S.slot[1] + (Math.sin(t * 0.13 * c.w + c.j * 2) * 480 + Math.sin(t * 0.43 + c.j * 5) * 120) * r * k;
    const x = this.a.x + f[0] * al - f[1] * la, z = this.a.z + f[1] * al + f[0] * la, alt = S.alt + c.slot[2] * S.slot[2] * 1.5 + Math.sin(t * 0.23 * c.w + c.j * 4) * 130 * (0.5 + r) * (c === this.hero ? 0.6 : 1);
    return [x, this.land.heightAt(x + f[0] * 250, z + f[1] * 250) + Math.max(95, alt), z];
  }

  _move(c, dt, S, hunt) {
    const t = this.t, L = this.land, p = c.pos, st = c.hs.state;
    if (c.turn !== undefined && t > c.turn) { c.group = this.mode === 'drift' ? 0 : 1; c.turn = undefined; }
    c.phaseRatio += ((this.mode === 'drift' && !(t < c.turn) ? 0 : c.group) - c.phaseRatio) * Math.min(1, dt * 0.55);
    // 號令與回應
    if (hunt && c.say > 0 && t > c.say) { c.say = -1; c.rear = t; if (st === 'PATROL') c.hs.state = 'DETECT'; }
    if (hunt && c.go > 0 && t > c.go && this.site) { c.go = -1; c.hs.state = 'CHASE'; }
    // ── 已在地上 ──
    if (c.seat >= 0) {
      const q = c.q; c.tm += dt;
      if (st === 'PARALYZE') {
        const u = Math.min(1, c.tm / 0.95), e = u * u * (3 - 2 * u), g = L.heightAt(q.x, q.z) + SPEC.flight.crawlHeight, nr = L.normalAt(q.x, q.z);
        p.set(c.from[0] + (q.x - c.from[0]) * e, c.from[1] + (g - c.from[1]) * Math.min(1, e * 1.15) + Math.sin(u * 3.14) * 45, c.from[2] + (q.z - c.from[2]) * e);
        if (u > 0.55 && c.state !== 'CRAWL') { c.state = 'CRAWL'; this._dust(q.x, q.z, 1.5, 9, 210); }
        const f = c.face, dt4 = Math.min(1, dt * 5); c.vel.set(c.vel.x + (f[0] * 0.5 - c.vel.x) * dt4, c.vel.y * (1 - dt4), c.vel.z + (f[1] * 0.5 - c.vel.z) * dt4); c.currentUp.lerp(createVector(nr[0], nr[1], nr[2]), dt4);
        c._strike = u >= 1 ? 0.5 - 0.5 * Math.cos((c.tm - 0.95) * 6) : 0;
        if (c.tm > 0.95 + c.stab) { c.hs.state = 'FEED'; c.tm = 0; c._strike = 0; c._probTarget = SPEC.anatomy.proboscis.extendCrawl; c.huntMode = 'attached'; }
      } else {
        const k = Math.sin(t * 2.1 * c.w + c.j) * 0.35 + Math.sin(t * 5.3 + c.j) * 0.1, f = c.face, a = k * 0.35, nr = L.normalAt(p.x, p.z);          // 低頭撕扯、左右扭動
        c.vel.set((f[0] * Math.cos(a) - f[1] * Math.sin(a)) * 0.5, -0.05 + 0.05 * k, (f[1] * Math.cos(a) + f[0] * Math.sin(a)) * 0.5); p.y = L.heightAt(p.x, p.z) + SPEC.flight.crawlHeight + 2 * k; c.currentUp.lerp(createVector(nr[0], nr[1], nr[2]), 0.1);
        if (Math.random() < dt * 0.25) this._dust(p.x, p.z, 0.4, 2, 70);
        if (t > c.leave || (hunt && c.tm > c.meal)) this._takeoff(c, hunt);
      }
      if (c.seat >= 0) { if (st === 'PARALYZE' && t > c.leave) this._takeoff(c, hunt); return; }
    }
    // ── 飛行 ──
    let want, cruise = this.v * c.w, gain = 0.55, top = S.v * 1.75;
    if (hunt && c.hs.state === 'CHASE' && this.site) {
      const s = this.site, dx = s.x - p.x, dz = s.z - p.z, d = Math.hypot(dx, dz); top = DEMO.chase.v * 1.15;
      if (d > c.or + 500 && !c.arrived) { const y = L.heightAt(p.x + dx / d * 300, p.z + dz / d * 300) + Math.max(130, 200 + c.slot[2] * 190 + Math.min(1, d / 4000) * 160); want = [s.x + c.slot[1] * 500, y, s.z + c.slot[0] * 500]; const k = DEMO.chase.v * c.w / d; return this._fly(c, dt, [dx * k, (y - p.y) * 1.1, dz * k], top); }
      c.arrived = true;
      const seat = (c === this.hero || t > (c.wait || 0)) && s.seats.findIndex((q) => !q.who);
      if (seat !== false && seat >= 0 && Math.random() < dt * (c === this.hero ? 6 : 0.9)) { const q = s.seats[seat]; q.who = c; c.seat = seat; c.q = q; c.from = [p.x, p.y, p.z]; c.tm = 0; c.hs.state = 'PARALYZE'; c.stab = this._r(1.1, 2.4); c.meal = c === this.hero ? 30 : this._r(8, 20); c.leave = Infinity; const a = Math.atan2(s.z - q.z, s.x - q.x) + this._r(-0.7, 0.7); c.face = [Math.cos(a), Math.sin(a)]; return; }
      const om = 620 / c.or; c.orb += om * dt * (c.i % 5 ? 1 : 1.25); const ta = c.orb + 0.35, x = s.x + Math.cos(ta) * c.or, z = s.z + Math.sin(ta) * c.or;      // 沒位置的在上方盤旋，輪流下去
      want = [x, L.heightAt(x, z) + c.oa + Math.sin(t * 0.5 + c.j) * 90, z]; return this._fly(c, dt, [-Math.sin(c.orb) * 620 + (want[0] - p.x) * 0.8, (want[1] - p.y) * 1.0, Math.cos(c.orb) * 620 + (want[2] - p.z) * 0.8], top);
    }
    c.arrived = false; want = this._want(c);
    if (hunt && this.site) { cruise = Math.max(cruise, 420); }
    const cl = (v, m) => Math.max(-m, Math.min(m, v)), m = S.v * 0.55 + 90, dx = cl((want[0] - p.x) * gain, m), dz = cl((want[2] - p.z) * gain, m); let dy = cl((want[1] - p.y) * 0.8, 260);
    if (c.rear) { const u = (t - c.rear) / 1.6; if (u > 1) c.rear = 0; else { dy += 210 * Math.sin(u * 3.14); cruise *= 1 - 0.3 * Math.sin(u * 3.14); } }                      // 叫的時候昂起身
    // 散居：各走各的，方向互相不一致
    const wob = (1 - c.group) * 0.75 * Math.sin(t * 0.21 * c.w + c.j * 7), a = this.th + wob; this._fly(c, dt, [Math.cos(a) * cruise + dx, dy, Math.sin(a) * cruise + dz], top);
  }

  _takeoff(c, hunt) { if (c.q) c.q.who = null; c.seat = -1; c.q = null; c.state = 'FLY'; c.huntMode = 'free'; c._strike = 0; c._probTarget = undefined; c.leave = Infinity; c.wait = this.t + this._r(6, 16); c.hs.state = hunt ? 'CHASE' : 'PATROL'; const f = c.face; c.v = [f[0] * 260, 330, f[1] * 260]; c.orb = Math.atan2(c.pos.z - (this.site ? this.site.z : 0), c.pos.x - (this.site ? this.site.x : 0)); this._dust(c.pos.x, c.pos.z, 1.7, 10, 240); }

  _fly(c, dt, d, top) {
    const L = this.land, p = c.pos, v = c.v, sp = Math.hypot(v[0], v[1], v[2]) || 1;
    d[0] += c.sx * 1.2; d[1] += c.sy * 0.9; d[2] += c.sz * 1.2;
    const hx = v[0] / sp, hz = v[2] / sp;
    for (const o of L.near) for (const q of o.obs) { if (p.y > q.top + 160) continue; const dx = q.x - p.x, dz = q.z - p.z, a = dx * hx + dz * hz; if (a < -q.r || a > 1500 + q.r) continue; const l = -dx * hz + dz * hx, w = q.r + 170; if (Math.abs(l) > w) continue; const k = (1 - Math.max(0, a) / (1500 + q.r)) * 1500 * (1 - 0.5 * Math.abs(l) / w), s = l > 0 ? 1 : -1; if (q.top - p.y < 260) d[1] += k * 0.7; else { d[0] += hz * k * s; d[2] -= hx * k * s; } }
    const g = L.heightAt(p.x + hx * 200, p.z + hz * 200); if (p.y - g < 95) d[1] += (95 - (p.y - g)) * 6;
    const ax = (d[0] - v[0]) * 1.7, ay = (d[1] - v[1]) * 2.0, az = (d[2] - v[2]) * 1.7, al = Math.hypot(ax, ay, az), lim = 1500, k = al > lim ? lim / al : 1;
    for (const [i, a] of [[0, ax], [1, ay], [2, az]]) { c.ac[i] += (a * k - c.ac[i]) * Math.min(1, dt * 6); v[i] += c.ac[i] * dt; }
    let s = Math.hypot(v[0], v[1], v[2]) || 1; const hs = Math.hypot(v[0], v[2]) || 1, my = hs * 0.75; if (Math.abs(v[1]) > my) v[1] = Math.sign(v[1]) * my; const lo = 230; if (s > top || s < lo) { const q = (s > top ? top : lo) / s; v[0] *= q; v[1] *= q; v[2] *= q; }
    p.x += v[0] * dt; p.y += v[1] * dt; p.z += v[2] * dt; const f = L.heightAt(p.x, p.z) + 62; if (p.y < f) { p.y = f; if (v[1] < 0) v[1] *= -0.2; }
  }

  /** 姿態、拍翅、掀起地面 */
  _pose(c, dt) {
    if (c.seat >= 0) { if (c.state === 'FLY') c.flapPhase += dt * 6.283 * 2.6; c.bobOffset = 0; return; }
    const v = c.v, s = Math.hypot(v[0], v[1], v[2]) || 1, a = c.ac, hx = v[0] / s, hz = v[2] / s, lat = a[2] * hx - a[0] * hz, q = Math.max(-1.0, Math.min(1.0, lat / 1100)), up = createVector(-hz * q, 1, hx * q).normalize();
    c.currentUp.lerp(up, Math.min(1, dt * 4)).normalize(); c.vel.set(v[0] / 300, v[1] / 300, v[2] / 300);
    const chase = c.hs.state === 'CHASE', climb = Math.max(0, a[1]) / 900 + Math.max(0, v[1]) / 500, hush = this.mode === 'hunt' && this.modeT > 0.15 && (c.say > this.t) && this.modeT < 1.3; c.mul += ((hush ? 0.3 : 1) - c.mul) * Math.min(1, dt * (hush ? 5 : 2.5));          // 屏息：幾乎不拍翅，滑翔
    const f = ((chase ? DEMO.chase.flap : c.group ? DEMO.swarm.flap : DEMO.drift.flap) + Math.min(0.9, climb * 0.7)) * c.w * (1 + 0.1 * Math.sin(this.t * 0.9 + c.j)) * c.mul, p0 = c.flapPhase;
    c.flapPhase += dt * 6.283 * f; c.currentFlapFreq = 0.42 * f / 2.1; c.bobOffset = BodyWave.heave(c.flapPhase) * SPEC.body.bobAmplitude * 1.6;
    if (Math.floor((c.flapPhase - 2.2) / 6.283) !== Math.floor((p0 - 2.2) / 6.283)) { const h = c.pos.y - this.land.heightAt(c.pos.x, c.pos.z); if (h < 420) { const e = Math.pow(1 - h / 420, 1.4); this._dust(c.pos.x - hx * 40, c.pos.z - hz * 40, e * 1.25, 3 + Math.round(5 * e), 130, v); } }
  }

  /** 掀起的沙鹽：往外、往後捲，再被風帶走 */
  _dust(x, z, e, n, R, v) {
    const L = this.land, s = L.surfaceAt(x, z), y = L.heightAt(x, z), k = Math.min(1, 0.45 + 0.6 * s.sand + 0.3 * s.salt);
    for (let i = 0; i < n && this.puffs.length < 900; i++) { const a = Math.random() * 6.283, r = R * Math.sqrt(Math.random()), o = this._r(60, 190) * (0.5 + 0.6 * e); this.puffs.push({ x: x + Math.cos(a) * r, y: y + 6, z: z + Math.sin(a) * r, vx: Math.cos(a) * o + (v ? v[0] * 0.13 : 0), vy: this._r(25, 120) * (0.35 + e), vz: Math.sin(a) * o + (v ? v[2] * 0.13 : 0), t: 0, l: this._r(1.3, 3.6), s: this._r(14, 34) * (0.8 + 0.5 * e), g: this._r(38, 85), a: this._r(0.2, 0.42) * Math.min(1, 0.35 + e) * k, w: s.salt, r: Math.random() }); }
  }

  shift(dx, dz) { for (const c of this.all) { c.pos.x += dx; c.pos.z += dz; if (c.from) { c.from[0] += dx; c.from[2] += dz; } } this.a.x += dx; this.a.z += dz; for (const p of this.puffs) { p.x += dx; p.z += dz; } if (this.site) { this.site.x += dx; this.site.z += dz; for (const q of this.site.seats) { q.x += dx; q.z += dz; } } }
}
