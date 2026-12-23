/**
 * sound.js
 *  · SoundEngine：把 sound-core.js 送進獨立的音訊執行緒（file:// 也能用，所以走 data: 網址）
 *  · SoundDirector：看族群的實際狀態，決定誰出聲、何時屏息、刮翅如何一隻傳一隻
 * 樣品頁與主場景共用同一份。
 */
class SoundEngine {
  constructor() { this.ctx = null; this.node = null; this.load = 0; this.error = ''; this.muted = false; this._auto = () => this._apply(); }

  /** 必須在使用者點擊或按鍵時呼叫 */
  async start(seed = 1) {
    if (this.node) { this._apply(); return true; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !window.AudioWorkletNode) throw new Error('瀏覽器不支援即時聲音合成');
      this.ctx = new AC({ latencyHint: 'interactive', sampleRate: 32000 });
      const src = `const Synth=(${swarmSynthCore.toString()})();
registerProcessor('swarm-synth',class extends AudioWorkletProcessor{
constructor(){super();this.s=new Synth(sampleRate,${seed | 0});this.n=0;this.ms=0;this.mm=24;this.port.onmessage=(e)=>this.s.msg(e.data)}
process(_,out){const o=out[0],t=Date.now();this.s.render(o[0],o[1]||o[0]);this.ms+=Date.now()-t;
if(++this.n>=750){const l=this.ms/(this.n*128/sampleRate*1000);if(l>0.36)this.mm=Math.max(4,this.mm-5);else if(l<0.28)this.mm=Math.min(24,this.mm+2);this.s.maxMid=this.mm;this.port.postMessage({load:l,mid:this.mm,ph:this.s.near.map(x=>[x.id,x.ph])});this.n=0;this.ms=0}
return true}})`;
      await this.ctx.audioWorklet.addModule('data:application/javascript;charset=utf-8,' + encodeURIComponent(src));
      this.node = new AudioWorkletNode(this.ctx, 'swarm-synth', { numberOfInputs: 0, outputChannelCount: [2] });
      this.node.port.onmessage = (e) => { this.load = e.data.load; this.mid = e.data.mid; if (this.onReport) this.onReport(e.data); };
      this.node.onprocessorerror = () => { this.error = '聲音執行緒停止了'; };
      this.gain = this.ctx.createGain(); this.node.connect(this.gain).connect(this.ctx.destination);
      document.addEventListener('visibilitychange', this._auto);
      this._apply();
      return true;
    } catch (e) { this.error = e.message; if (this.ctx) this.ctx.close(); this.ctx = this.node = null; return false; }
  }
  _apply() { if (!this.ctx) return; if (document.hidden || this.muted) this.ctx.suspend(); else this.ctx.resume(); }
  mute(on) { this.muted = on; this._apply(); }
  get on() { return !!this.node && this.ctx.state === 'running'; }
  send(m) { if (this.node) this.node.port.postMessage(m); }
}

class SoundDirector {
  constructor(engine, opt = {}) {
    this.engine = engine; this.o = { moan: 1, scrape: 1, huntReach: 1, ...opt };
    this.t = 0; this.q = []; this.mem = new Map(); this.near = new Array(6).fill(null); this.mid = new Array(24).fill(null);
    this.nextMoan = this._r(6, 14); this.nextScrape = this._r(1, 4); this.hunt = -99; this.busy = -99; this.sent = [];
  }
  _r(a, b) { return a + (b - a) * Math.random(); }
  static hash(n) { const x = Math.sin(n * 127.1 + 31.7) * 43758.5453; return x - Math.floor(x); }
  static gain(d) { return Math.pow(300 / (300 + Math.max(0, d - 120)), 1.25); }

  /**
   * agents：[{ id, size, wear, salt, x, y, z, phase, breath, fly, state, group(0 散居..1 群居), speed(0..1), twist, h(離地), ground }]
   * ear：{ x, y, z, rx, ry, rz }（位置與右方向量）　env：直接傳給環境層
   */
  update(agents, ear, env, dt) {
    if (!(dt > 0)) return;
    this.t += dt; const t = this.t, shots = [], live = new Set();
    for (const a of agents) {
      live.add(a.id); let m = this.mem.get(a.id);
      if (!m) { m = { ph: a.phase, br: a.breath, rate: 7, brate: 2.4, state: a.state, hush: 0, exert: 0, feed: 0, hushAt: 0, hushTo: 0, burst: 0 }; this.mem.set(a.id, m); }
      const dx = a.x - ear.x, dy = a.y - ear.y, dz = a.z - ear.z; m.d = Math.hypot(dx, dy, dz) || 1; m.pan = (dx * ear.rx + dy * ear.ry + dz * ear.rz) / m.d; m.dy = dy; m.a = a;
      // 獵食中的個體傳得更遠（huntReach < 1）：注意力會被拉向獵殺處
      const rc = a.state === 'PATROL' ? 1 : this.o.huntReach; m.rc = m.rc === undefined ? 1 : m.rc + (rc - m.rc) * Math.min(1, dt * 1.5); m.d *= m.rc;
      const k = Math.min(1, dt * 3), dp = a.phase - m.ph, db = a.breath - m.br;                       // 量「實際看到」的拍翅速度
      if (dp >= 0 && dp < 4) m.rate += (dp / dt - m.rate) * k; if (db >= 0 && db < 2) m.brate += (db / dt - m.brate) * k;
      m.up = Math.sin(m.br) <= 0 && Math.sin(a.breath) > 0; m.ph = a.phase; m.br = a.breath;
      if (a.state !== m.state) { this._change(a, m, agents); m.state = a.state; }
      const ex = a.state === 'CHASE' ? 1 : t < m.burst ? 0.85 : 0.2 * a.speed * a.group;
      m.exert += (ex - m.exert) * Math.min(1, dt * 2.5); m.feed += ((a.state === 'FEED' ? 1 : 0) - m.feed) * Math.min(1, dt * 1.5);
      m.hush += ((t > m.hushAt && t < m.hushTo ? 1 : 0) - m.hush) * Math.min(1, dt * (t < m.hushTo ? 9 : 2));
    }
    if (agents.some((a) => a.state === 'CHASE' || a.state === 'PARALYZE' || a.state === 'FEED')) this.busy = t;
    for (const id of this.mem.keys()) if (!live.has(id)) this.mem.delete(id);
    this._idle(agents);
    // 排定的一次性聲音：發出時才算位置
    this.q = this.q.filter((e) => { if (e.at > t) return true; const m = this.mem.get(e.id); if (m && (!e.need || m.state === e.need) && this._room(e.kind, m)) { shots.push(this._shot(e, m)); this.sent.push([t, e.kind, e.id]); if (this.sent.length > 300) this.sent.shift(); } return false; });
    this._layers(agents, env, shots);
  }

  _shot(e, m) { const a = m.a; return { kind: e.kind, size: a.size, wear: a.wear, gain: SoundDirector.gain(m.d) * (e.g || 1), pan: m.pan, dist: m.d, ground: a.ground, f0: 70 + 40 * SoundDirector.hash(a.id), syl: e.syl, slow: e.slow, len: e.len }; }
  /** 同一瞬間同類聲音太多會糊成噪音：近的優先，其餘交給遠層 */
  _room(kind, m) { const gap = { burst: 0.16, sting: 0.22, land: 0.07, scrape: 0.05 }[kind] || 0, l = this.lastOf || (this.lastOf = {}); if (gap && this.t - (l[kind] ?? -9) < gap * (m.d < 500 ? 0.5 : 1)) return false; l[kind] = this.t; return true; }
  _at(id, kind, wait, o) { if (this.q.length < 160) this.q.push({ id, kind, at: this.t + wait, ...o }); }

  _change(a, m, all) {
    const t = this.t, to = a.state;
    if (to === 'DETECT') {
      const first = t - this.busy > 4 && t - this.hunt > 15;                    // 一場獵食只在開始時屏息一次
      let left = 14;
      if (first) {
        // 發現：附近的同伴突然屏息，只剩風沙；接著發現者刮一聲，再一隻傳一隻
        this.hunt = t; const call = this._r(1.1, 1.8);
        this._at(a.id, 'scrape', call, { g: 1.3, syl: 1, slow: 1.7 });
        for (const b of all) {
          const n = this.mem.get(b.id); if (!n || b.state === 'FEED' || b.state === 'PARALYZE') continue; const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z); if (d > 4500) continue;
          const lag = d / 9000 + this._r(0, 0.22), reply = call + 0.35 + d / 1500 + this._r(0, 0.35);
          n.hushAt = t + lag; n.hushTo = t + reply + this._r(0, 0.3);
          if (b !== a && left > 0 && Math.random() < (0.25 + 0.5 * b.group) * (0.2 + SoundDirector.gain(d)) && left--) this._at(b.id, 'scrape', reply, { g: this._r(0.5, 1.1), syl: Math.random() < 0.6 ? 1 : 2, slow: this._r(0.8, 1.3) });
        }
        this.q = this.q.filter((e) => e.kind !== 'moan');
      }
    } else if (to === 'CHASE') { m.hushTo = Math.min(m.hushTo, t + this._r(0.05, 0.4)); if (Math.random() < 0.4) this._at(a.id, 'burst', this._r(0, 0.9), { g: this._r(0.6, 1.1) }); }
    else if (to === 'PARALYZE') { this._at(a.id, 'land', this._r(0.1, 0.35)); if (m.d < 1500) for (let i = 0, w = this._r(0.6, 1.3); i < 3; i++, w += this._r(1, 2.4)) this._at(a.id, 'sting', w, { need: i ? 'PARALYZE' : '', g: this._r(0.6, 1) }); }
    else if (to === 'PATROL' && (m.state === 'FEED' || m.state === 'PARALYZE')) m.burst = t + this._r(1.2, 2.2);       // 用力離地
  }

  /** 平時：偶爾刮翅（群居時會有同伴回應）；低吟很少，只在呼氣開始時 */
  _idle(agents) {
    const t = this.t; if (!agents.length) return;
    const pick = (f) => { let s = null, w = 0; for (const a of agents) { if (!f(a)) continue; const m = this.mem.get(a.id); if (m.hush > 0.2) continue; const g = SoundDirector.gain(m.d) + 0.05; w += g; if (Math.random() * w < g) s = a; } return s; };
    if (t > this.nextScrape) {
      const a = pick((x) => x.state === 'PATROL' || x.state === 'FEED'); this.nextScrape = t + this._r(1.2, 7) / Math.max(0.05, this.o.scrape);
      if (a && this.o.scrape > 0) {
        this._at(a.id, 'scrape', 0, { g: this._r(0.35, 0.8) }); let n = 0;
        for (const b of agents) if (b !== a && n < 3 && Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 700 && Math.random() < 0.3 * b.group) { this._at(b.id, 'scrape', this._r(0.5, 1.6), { g: this._r(0.3, 0.6), syl: 1 }); n++; }
      }
    }
    const feeding = agents.filter((a) => a.state === 'FEED').length;
    if (feeding && this.nextMoan - t > 9) this.nextMoan = t + this._r(1.5, 5);
    if (t > this.nextMoan && this.o.moan > 0) {
      const a = pick((x) => this.mem.get(x.id).up && (feeding ? x.state === 'FEED' : x.state === 'PATROL'));
      if (a) { this._at(a.id, 'moan', this._r(0, 0.15), { g: feeding ? this._r(0.45, 0.8) : this._r(0.6, 1) }); this.nextMoan = t + (feeding ? this._r(3, 8) : this._r(20, 40)) / this.o.moan; }
    }
  }

  _layers(agents, env, shots) {
    const M = this.mem, nearIds = new Set(this.near), midIds = new Set(this.mid);
    const key = (a) => M.get(a.id).d * (nearIds.has(a.id) ? 0.78 : midIds.has(a.id) ? 0.9 : 1);        // 留一點遲滯，避免在邊界反覆切換
    const s = agents.map((a) => [key(a), a]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    const seat = (slots, list) => { const ids = new Set(list.map((a) => a.id)), have = new Set(); for (let i = 0; i < slots.length; i++) if (ids.has(slots[i])) have.add(slots[i]); else slots[i] = null; for (const a of list) if (!have.has(a.id)) { const i = slots.indexOf(null); if (i >= 0) slots[i] = a.id; } };
    seat(this.near, s.slice(0, 6)); seat(this.mid, s.slice(6, 30)); const rest = s.slice(30);
    const near = this.near.map((id) => { if (id === null) return null; const m = M.get(id), a = m.a; return { id, size: a.size, wear: a.wear, salt: a.salt, phase: a.phase, rate: m.rate, fly: a.fly, exert: m.exert, breath: a.breath, breathRate: m.brate, hush: m.hush, feed: m.feed, twist: a.twist, h: a.h, ground: a.ground, gain: SoundDirector.gain(m.d), pan: m.pan, dist: m.d }; });
    const mid = this.mid.map((id) => { if (id === null) return null; const m = M.get(id), a = m.a; return { id, size: a.size, phase: a.phase, rate: m.rate, fly: a.fly * (1 - 0.7 * m.hush), exert: m.exert, gain: SoundDirector.gain(m.d) * 0.8, pan: m.pan, dist: m.d }; });
    // 遠層：由真實的族群算出音量、方向、寬度、頭頂壓迫感
    let e = 0, pn = 0, pp = 0, rt = 0, ex = 0, ov = 0, fl = 0, br = 0, n = 0; const mids = s.slice(6);
    for (const a of mids) { const m = M.get(a.id), g = SoundDirector.gain(m.d), w = g * g * a.fly * (1 - 0.94 * m.hush); n++; e += w; pn += m.pan * w; pp += m.pan * m.pan * w; rt += m.rate; ex += m.exert; fl += a.fly; br += w * Math.exp(-m.d / 1900); if (m.dy > 0 && m.d < 1400) ov += (m.dy / m.d) * (1 - m.d / 1400); }
    const W = e || 1, pan = pn / W;
    const far = { n: Math.min(44, fl), level: 0.34 * Math.sqrt(e) * (0.75 + 1.1 * (n ? ex / n : 0)), pan, spread: Math.min(1, Math.sqrt(Math.max(0, pp / W - pan * pan)) * 1.6 + 0.15), rate: n ? rt / n : 7, exert: n ? ex / n : 0, over: Math.min(1, ov / 14), bright: 0.12 + 0.6 * br / W };
    const msg = { near, mid, far, env }; if (shots.length) msg.shot = shots; this.last = msg; this.engine.send(msg);
  }
  /** 全部安靜（換頁、停止時） */
  silence() { this.q = []; this.near.fill(null); this.mid.fill(null); this.mem.clear(); this.engine.send({ near: [], mid: [], far: { level: 0 }, env: { wind: 0, sand: 0, salt: 0, gravel: 0, pillar: 0, vent: 0, fire: 0 } }); }
}
if (typeof module !== 'undefined' && module.exports) module.exports = { SoundEngine, SoundDirector };
