/**
 * demo.js：全螢幕觀看族群遷移。畫面上沒有任何文字、面板、游標。
 *  拖曳＝轉動視角　滾輪＝遠近　連點兩下＝切換狀態（散居 → 群居遷移 → 獵食 → 散居）
 *  備用鍵：1 散居、2 遷移、3 獵食、N 靜音、F 全螢幕
 */
let mainCam, world = null, spr, swarm, fx, land, director, sound, ready = false;
const Q = new URLSearchParams(location.search);
const view = { yaw: 2.35, pitch: 0.2, dist: 880, y: 2.35, p: 0.2, d: 880, f: null, fv: null, th: 0 };
let lastT = 0, slow = 0, fast = 0, dens = 1, frameMs = 33;

class DemoSound extends SoundScene {
  _button() {} _label() {}
  async open() { await super.open(); if (this.dir) this.dir.o.huntReach = 0.7; }
  /** 號令：先全體屏息，領頭的吼叫，其他此起彼伏地回應 */
  command(e) {
    const D = this.dir; if (!D) return; const t = D.t; D.hunt = D.busy = t; D.q = D.q.filter((q) => q.kind !== 'moan' && q.kind !== 'scrape'); D.nextMoan = D.nextScrape = t + 14;
    const by = new Map(e.replies.map((r) => [r.id, r])); for (const [id, m] of D.mem) { m.hushAt = t + D._r(0, 0.25); m.hushTo = id === e.id ? t + 1 : t + 3.2 + D._r(0, 0.9); }
    D._at(e.id, 'howl', 1.0, { g: 1.6, len: 2.9 }); D._at(e.id, 'howl', e.again, { g: 1.3, len: 1.9 });
    for (const r of by.values()) D._at(r.id, r.kind, r.wait, { g: r.g * (r.kind === 'howl' ? 1.1 : 0.8) });
  }
}

function setup() {
  p5.disableFriendlyErrors = true;
  createCanvas(windowWidth, windowHeight, WEBGL); pixelDensity(dens);
  SPEC.camera.near = 6; SPEC.camera.far = 30000; SPEC.env.sky.radius = 27000; SPEC.env.sky.greenhouse.ground = SPEC.env.fog.greenhouse.color;
  Object.assign(SPEC.world, { size: DEMO.tile + 2 * DEMO.margin }); Object.assign(SPEC.env.plants, { count: 95, minSpacing: 520 }); SPEC.sound.earPull = 0.55; SPEC.anatomy.optimize.gpuTimer = false;
  mainCam = createCamera(); setCamera(mainCam); mainCam.perspective(radians(SPEC.camera.fov), width / height, SPEC.camera.near, SPEC.camera.far);
  world = new World(); spr = new SpeciesRenderer(); director = new GrowDirector(world, spr); land = world.land = new DemoLand(director.grower, world, DEMO.tile, DEMO.margin);
  director._show = (k) => document.getElementById('load').style.setProperty('--k', `${Math.round(k * 100)}%`);
  director.onDone = () => {
    if (director.state !== 'ready') { document.getElementById('load').textContent = '這個瀏覽器無法生成場景，請改用 Chrome 或 Edge'; return; }
    swarm = new DemoSwarm(land); fx = new DemoFx(land); land.gather(0, 0, 4500); view.th = swarm.th;
    sound = new DemoSound(() => ({ creatures: swarm.all, cam: camPos(), world: soundWorld, renderer: spr, hunting: true, quiet: false }));
    if (Q.has('mode')) swarm.set(Q.get('mode')); ready = true; lastT = performance.now(); document.getElementById('load').classList.add('done'); document.getElementById('hint').classList.add('on');
  };
  director.run(); controls();
}
const soundWorld = { soundHits: [], fire: null, get land() { return land; }, get flora() { return { items: land.near }; }, getGroundHeight: (x, z) => land.heightAt(x, z) };

function camPos() { return { x: mainCam.eyeX, y: -mainCam.eyeY, z: mainCam.eyeZ, cx: mainCam.centerX, cy: -mainCam.centerY, cz: mainCam.centerZ, fov: radians(SPEC.camera.fov), aspect: width / height }; }

function follow(dt) {
  const h = swarm.hero, v = view, s = swarm.site, p = h.pos, k = 1 - Math.exp(-dt * 3.2), vx = h.seat >= 0 ? 0 : h.v[0], vz = h.seat >= 0 ? 0 : h.v[2], vy = h.seat >= 0 ? 0 : h.v[1];
  if (!v.f) { v.f = [p.x, p.y, p.z]; v.fv = [vx, vy, vz]; }
  // 目標與鏡頭同速前進，只對偏差做平滑 → 生物不會被甩出畫面，也不會黏死在正中央
  [vx, vy * 0.5, vz].forEach((q, i) => { v.fv[i] += (q - v.fv[i]) * (1 - Math.exp(-dt * 2)); }); const g = [p.x, p.y + (h.seat >= 0 ? 45 : 0), p.z]; for (let i = 0; i < 3; i++) { v.f[i] += v.fv[i] * dt; v.f[i] += (g[i] - v.f[i]) * k; }
  let e = swarm.th - v.th; e = Math.atan2(Math.sin(e), Math.cos(e)); v.th += e * (1 - Math.exp(-dt * 0.7));
  const q = 1 - Math.exp(-dt * 9); v.yaw += (v.y - v.yaw) * q; v.pitch += (v.p - v.pitch) * q; v.dist += (v.d - v.dist) * q;
  const a = v.th + v.yaw, cp = Math.cos(v.pitch), dir = [Math.cos(a) * cp, Math.sin(v.pitch), Math.sin(a) * cp]; let d = v.dist;
  // 岩柱擋在中間時把鏡頭拉近
  for (const o of land.near) for (const c of o.obs) { const ox = c.x - v.f[0], oz = c.z - v.f[2], t = ox * dir[0] / cp + oz * dir[2] / cp, l = Math.abs(-ox * dir[2] / cp + oz * dir[0] / cp), r = c.r * 1.25 + 25; if (t > 0 && l < r && v.f[1] + dir[1] * t / cp < c.top) d = Math.min(d, Math.max(130, (t - Math.sqrt(r * r - l * l)) / cp)); }
  v.dc = v.dc === undefined ? d : v.dc + (d - v.dc) * (1 - Math.exp(-dt * (d < v.dc ? 14 : 2)));
  const x = v.f[0] + dir[0] * v.dc, z = v.f[2] + dir[2] * v.dc; let y = v.f[1] + dir[1] * v.dc; const lo = Math.max(land.heightAt(x, z), land.heightAt((x + v.f[0]) / 2, (z + v.f[2]) / 2)) + 38; y = Math.max(y, lo);
  mainCam.camera(x, -y, z, v.f[0], -v.f[1], v.f[2], 0, 1, 0);
}

function draw() {
  if (!ready) { background(0); return; }
  const now = performance.now(), raw = now - lastT, dt = Math.min(0.12, raw / 1000); lastT = now;
  sound.update(); for (const e of swarm.events.splice(0)) if (e.type === 'command') sound.command(e);
  swarm.update(dt);
  recenter();
  land.gather(swarm.hero.pos.x, swarm.hero.pos.z, 4500);
  world.beginFrame(); background(world.clearColor()); world.applyLights(); follow(dt); const cam = camPos(); cam.fx = view.f[0]; cam.fz = view.f[2]; fx.update(dt, swarm, cam);
  push(); scale(1, -1, 1);
  world._materials(); world.updateView(); world.renderSky(cam);
  land.renderRocks(cam); land.renderGround(cam);
  fx.view = viewMat(); fx.shadows(swarm, cam);
  spr.render(swarm.all, cam);
  fx.render(swarm, cam);
  world.computeHorizon(cam); pop(); world.applyHeatHaze();
  adapt(raw);
}
/** 原點跟著族群走：座標不會越來越大，地塊編號往前推 */
function recenter() {
  const P = DEMO.tile, sx = Math.round(swarm.hero.pos.x / P), sz = Math.round(swarm.hero.pos.z / P);
  if (Math.abs(swarm.hero.pos.x) > P * 0.6 || Math.abs(swarm.hero.pos.z) > P * 0.6) { const dx = -sx * P, dz = -sz * P; swarm.shift(dx, dz); fx.shift(dx, dz); land.shift(sx, sz); view.f[0] += dx; view.f[2] += dz; }
}
/** 世界 → 視圖矩陣（y 已翻轉過的 p5 座標） */
function viewMat() { return new Float32Array(mainCam.cameraMatrix.mat4); }

/** 電腦跑不動時降低解析度，保持動作流暢 */
function adapt(ms) {
  if (ms > 400) return; frameMs += (ms - frameMs) * 0.05; if (Q.has('dens')) return;
  if (frameMs > 42) slow += ms; else slow = 0; if (slow > 2500 && dens > 0.55) { dens = Math.max(0.55, dens - 0.15); pixelDensity(dens); slow = 0; frameMs = 33; }
}

// 開場提示：點過一下收起聲音那行；切換過狀態（或再過 12 秒）收起另一行，之後畫面保持乾淨
const hintOff = (k) => document.getElementById('hint-' + k).classList.add('off');

function controls() {
  const pts = new Map(); let down = null, tap = null, pinch = 0, begun = false;
  const begin = () => { if (sound && !sound.engine.node) { sound.open(); hintOff('sound'); setTimeout(hintOff, 12000, 'state'); } if (begun) return; begun = true; if (!Q.has('win') && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); };
  addEventListener('pointerdown', (e) => { pts.set(e.pointerId, [e.screenX, e.screenY]); if (pts.size === 1) down = { x: e.screenX, y: e.screenY, t: performance.now(), m: 0 }; else down = null; });
  addEventListener('pointermove', (e) => { const p = pts.get(e.pointerId); if (!p) return; const dx = e.screenX - p[0], dy = e.screenY - p[1]; pts.set(e.pointerId, [e.screenX, e.screenY]); if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(pinch / d); pinch = d; return; } if (down) down.m += Math.abs(dx) + Math.abs(dy); view.y += dx * 0.0055; view.p = Math.max(-0.35, Math.min(1.45, view.p + dy * 0.0045)); });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = 0; if (e.type === 'pointercancel' || !down) return; const now = performance.now(), quick = down.m < 14 && now - down.t < 350; begin(); if (quick && tap && now - tap.t < 420 && Math.hypot(tap.x - e.screenX, tap.y - e.screenY) < 40) { tap = null; if (ready) { swarm.next(); hintOff('state'); } } else tap = quick ? { t: now, x: e.screenX, y: e.screenY } : null; down = null; };
  addEventListener('pointerup', up); addEventListener('pointercancel', up);
  const zoom = (k) => { view.d = Math.max(170, Math.min(6000, view.d * k)); };
  addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.001)); }, { passive: false }); addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('keydown', (e) => { const k = e.key.toLowerCase(); begin(); if (!ready) return; if ('123'.includes(k)) hintOff('state'); if (k === '1') swarm.set('drift'); if (k === '2') swarm.set('swarm'); if (k === '3') swarm.set('hunt'); if (k === 'n') sound.toggle(); if (k === 'f') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); });
}
function windowResized() { resizeCanvas(windowWidth, windowHeight); mainCam.perspective(radians(SPEC.camera.fov), width / height, SPEC.camera.near, SPEC.camera.far); }
