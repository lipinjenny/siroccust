/**
 * sound-scene.js
 * 把主場景的真實狀態（族群、相機、地面、噴口、野火、流星）轉給 SoundDirector。只讀取，不改變行為。
 */
class SoundScene {
  constructor(get) {
    this.get = get;                        // () => { creatures, cam, world, renderer, quiet }
    this.engine = new SoundEngine(); this.dir = null; this.t = 0; this.frame = 0; this.silent = true; this.cost = 0; this.nextTwig = 9;
    this.traits = new Map(); this.floor = new Map();
    this._button();
    const first = (e) => { if (e.target && e.target.closest && e.target.closest('#soundBtn')) return; if (SPEC.sound.on && !(e.type === 'keydown' && String(e.key).toLowerCase() === SPEC.sound.key)) this.open(); off(); };
    const off = () => { document.removeEventListener('click', first, true); document.removeEventListener('keydown', first, true); };
    document.addEventListener('click', first, true); document.addEventListener('keydown', first, true);
  }

  async open() {
    if (this.engine.node || this._opening) return;
    this._opening = true; const ok = await this.engine.start(Date.now() & 0xffff); this._opening = false;
    if (ok) { this.dir = new SoundDirector(this.engine, { huntReach: SPEC.sound.huntReach }); this.engine.mute(!SPEC.sound.on); this.volume(); this.t = 0; }
    this._label();
  }
  toggle() { if (!this.engine.node) { SPEC.sound.on = true; return this.open(); } SPEC.sound.on = !SPEC.sound.on; this.engine.mute(!SPEC.sound.on); this._label(); }
  volume() { const S = SPEC.sound; this.engine.send({ vol: { master: S.master, creature: S.creature, swarm: S.swarm, env: S.env } }); if (this.engine.node) this.engine.mute(!S.on); this._label(); }

  _button() {
    const b = this.btn = document.createElement('button'); b.id = 'soundBtn'; b.type = 'button';
    b.onclick = (e) => { e.stopPropagation(); this.toggle(); b.blur(); };
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup']) b.addEventListener(t, (e) => e.stopPropagation());
    document.body.appendChild(b); this._label();
  }
  _label() {
    const e = this.engine, k = SPEC.sound.key.toUpperCase();
    this.btn.textContent = e.error ? '無法播放聲音：' + e.error : !e.node ? '點一下畫面開啟聲音' : SPEC.sound.on ? `聲音：開（${k}）` : `聲音：關（${k}）`;
  }

  /** 每隻固定的特徵，直接取自牠的材質（體型、磨損、積鹽） */
  _trait(c, R) {
    const id = c.seed || 0; let q = this.traits.get(id);
    if (!q || q.rev !== SPEC.grow.skin.age) { const sk = R ? R._skinOf(id) : [0, 1, 0.9], h = R ? R._hash01(id) : 0.5; q = { rev: SPEC.grow.skin.age, size: 1 + (h * 2 - 1) * SPEC.anatomy.sizeJitter * SPEC.sound.sizeSpread, wear: Math.min(1, sk[1] / 1.5), salt: Math.min(1, sk[2] / 1.45) }; this.traits.set(id, q); }
    return q;
  }
  _ground(c, W, i) {
    let g = this.floor.get(c.seed);
    if (!g || (this.frame + i) % 6 === 0) { g = { y: W.getGroundHeight(c.pos.x, c.pos.z), s: this._surface(W, c.pos.x, c.pos.z) }; this.floor.set(c.seed, g); }
    return g;
  }
  _surface(W, x, z) { return (W.land && W.land.surfaceAt(x, z)) || { sand: 0.8, salt: 0.1, gravel: 0.2 }; }

  update() {
    const now = performance.now(), dt = this.t ? Math.min(0.3, (now - this.t) / 1000) : 0; this.t = now;
    const s = this.get(), W = s.world, hits = W ? W.soundHits.splice(0) : [];
    if (!this.dir || !this.engine.on || !(dt > 0)) return;
    if (s.quiet || !s.cam) { if (!this.silent) { this.dir.silence(); this.silent = true; } return; }
    this.silent = false; this.frame++;
    const S = SPEC.sound, cam = s.cam, fx = (cam.cx ?? cam.x) - cam.x, fy = (cam.cy ?? cam.y) - cam.y, fz = (cam.cz ?? cam.z - 1) - cam.z, hl = Math.hypot(fx, fz) || 1;
    // 耳朵放在鏡頭與注視點之間：鏡頭常在數十公尺外，放在鏡頭上會什麼都聽不到
    const fl = Math.hypot(fx, fy, fz) || 1, pull = Math.min(1, S.earMax / fl) * S.earPull, ear = { x: cam.x + fx * pull, y: cam.y + fy * pull, z: cam.z + fz * pull, rx: -fz / hl, ry: 0, rz: fx / hl };
    const list = s.creatures, agents = new Array(list.length);
    for (let i = 0; i < list.length; i++) {
      const c = list[i], id = c.seed || 0, q = this._trait(c, s.renderer), g = this._ground(c, W, i), att = c.huntMode === 'attached', crawl = c.state === 'CRAWL', sp = Math.min(1, c.vel.mag() / Math.max(0.01, c.getMaxSpeed()));
      const v = c.vel, o = c._sv || v; const turn = Math.min(1, Math.hypot(v.x - o.x, v.y - o.y, v.z - o.z) / Math.max(0.05, v.mag()) * 3); c._sv = { x: v.x, y: v.y, z: v.z }; c._st = (c._st || 0) + (turn - (c._st || 0)) * 0.2;
      agents[i] = { id, size: q.size, wear: q.wear, salt: q.salt, x: c.pos.x, y: c.pos.y, z: c.pos.z, phase: c.flapPhase || 0, breath: millis() * SPEC.anatomy.breath.rate + id * 1.7, fly: crawl || att ? 0 : 1, state: c.hs && s.hunting ? c.hs.state : 'PATROL', group: c.phaseRatio || 0, speed: sp, twist: att ? 0.25 : 0.25 + 0.5 * c._st, h: att ? 0 : Math.max(0, c.pos.y - g.y), ground: g.s };
    }
    if (this.traits.size > list.length + 200) { this.traits.clear(); this.floor.clear(); }
    this.dir.o.moan = S.moan; this.dir.o.scrape = S.scrape;
    this.dir.update(agents, ear, this._env(W, ear), dt);
    this._events(W, ear, hits, dt);
    this.cost += (performance.now() - now - this.cost) * 0.05;
  }

  _near(items, type, ear, r) { let k = 0, pan = 0; for (const it of items) { if (it.type !== type) continue; const dx = it.x - ear.x, dz = it.z - ear.z, d = Math.hypot(dx, dz), g = Math.pow(r / (r + d), 1.6); if (g > k) { k = g; pan = (dx * ear.rx + dz * ear.rz) / (d || 1); } } return [k, pan]; }
  _env(W, ear) {
    const apoc = SPEC.env.theme === 'apocalypse', g = this._surface(W, ear.x, ear.z), items = W.flora ? W.flora.items : [];
    const P = this._near(items, 'shard', ear, 500), V = apoc ? [0, 0] : this._near(items, 'vent', ear, 300), F = W.fire, B = F ? F.burning : []; let e = 0, pan = 0; const st = Math.max(1, Math.ceil(B.length / 60));
    for (let i = 0; i < B.length; i += st) { const k = B[i], ix = k % F.n, c = F.center(ix, (k - ix) / F.n), dx = c.x - ear.x, dz = c.z - ear.z, d = Math.hypot(dx, dz) || 1, w = Math.pow(400 / (400 + d), 2) * st; e += w; pan += w * (dx * ear.rx + dz * ear.rz) / d; }
    const up = Math.max(0.35, 1 - Math.max(0, ear.y - W.getGroundHeight(ear.x, ear.z)) / 2500);            // 離地越高，地面的沙鹽聲越小
    return { wind: apoc ? 0.75 : 0.62, sand: g.sand * up, salt: g.salt * up, gravel: g.gravel * up, pillar: P[0], vent: V[0], ventPan: V[1], fire: Math.min(1, Math.sqrt(e) * 0.8), firePan: e ? pan / e : 0, apoc: apoc ? 1 : 0 };
  }
  _events(W, ear, hits, dt) {
    const at = (kind, x, z, g) => { const dx = x - ear.x, dz = z - ear.z, d = Math.hypot(dx, dz) || 1; return { kind, size: 1, gain: g * Math.pow(900 / (900 + d), 0.7) * SPEC.sound.env, pan: (dx * ear.rx + dz * ear.rz) / d, dist: d }; }, shot = hits.slice(0, 3).map((h) => at(h.type, h.x, h.z, 0.95));
    if (SPEC.env.theme === 'apocalypse' && (this.nextTwig -= dt) < 0) { this.nextTwig = 8 + Math.random() * 22; const tr = (W.flora ? W.flora.items : []).filter((i) => i.type === 'deadTree' && Math.hypot(i.x - ear.x, i.z - ear.z) < 1800); if (tr.length) { const i = tr[(Math.random() * tr.length) | 0]; shot.push(at('twig', i.x, i.z, 0.5)); } }
    if (shot.length) this.engine.send({ shot });
  }
}
