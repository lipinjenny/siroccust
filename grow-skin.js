/**
 * grow-skin.js
 * 模擬長成的材質：開啟時依序模擬「生長 → 拉扯 → 打鬥 → 風砂 → 積鹽 → 褪色」，結果存成貼圖。
 *  · 後一步讀前一步的高度場與痕跡，紋路因此有前因後果，疏密由過程決定，不是重複的圖樣
 *  · 在自己的 WebGL2 畫布上計算（不影響 p5 的狀態），完成後把位元組交給 p5 當貼圖（含 mipmap）
 *  · 皮的展開：橫向 = 頭→尾（公分），縱向 = 繞身體一圈（上下相接，接縫在腹部中線；左右不鏡像）
 *  · 同一個種子永遠長出同一張皮
 * 輸出（每張皮 RGBA8 × 2）：
 *   A = 高度、磨損（露出金屬）、鹽、色素　　B = 高度梯度 x、y、溝縫、疤痕
 * 參數：SPEC.grow
 */
const GROW_VERT = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

const GROW_COMMON = `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
uniform vec2 uRes;    // 像素
uniform vec2 uExt;    // 公分
uniform float uSeed;
uvec3 pcg(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 h3(ivec3 p) { return vec3(pcg(uvec3(p + 20000))) / 4294967295.0; }
// 週期性梯度噪聲（兩個方向都接得起來），f = 每公分幾個起伏；回傳約 -1..1
float ns(vec2 cm, vec2 f, float s) {
  vec2 cells = max(vec2(1.0), floor(uExt * f + 0.5));
  vec2 q = cm / uExt * cells;
  ivec2 i = ivec2(floor(q));
  vec2 w = fract(q);
  vec2 u = w * w * w * (w * (w * 6.0 - 15.0) + 10.0);
  ivec2 c = ivec2(cells);
  float v[4];
  for (int k = 0; k < 4; k++) {
    ivec2 d = ivec2(k & 1, k >> 1);
    ivec2 g = ((i + d) % c + c) % c;
    float a = h3(ivec3(g, int(s * 17.0 + uSeed * 101.0))).x * 6.28318;
    v[k] = dot(vec2(cos(a), sin(a)), w - vec2(d));
  }
  return mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y) * 1.5;
}
float fb(vec2 cm, vec2 f, float s, int oct) {
  float a = 0.5, r = 0.0;
  for (int i = 0; i < oct; i++) { r += a * ns(cm, f, s + float(i) * 3.7); f *= 2.03; a *= 0.5; }
  return r;
}
vec2 dl(vec2 a, vec2 b) { vec2 d = a - b; return d - uExt * round(d / uExt); }   // 週期距離
`;

const GROW_PASS = {
  // 邊界彎曲用的位移（先算好，搶地盤每一輪都要用）
  warp: `
uniform float uWarp;
void main() { vec2 cm = gl_FragCoord.xy / uRes * uExt; o = vec4(uWarp * vec2(fb(cm, vec2(0.35), 11.0, 4), fb(cm, vec2(0.35), 23.0, 4)), 0.0, 1.0); }`,
  // 種子搶地盤：到達時間 = 萌發時間 + 距離 / 生長速度 → 大小懸殊、邊界彎曲；RG = 最先與次先到達者
  jfa: `
uniform sampler2D uPrev; uniform sampler2D uSd; uniform sampler2D uSe; uniform sampler2D uWp; uniform float uStep;
float cost(float id, vec2 cm) {
  ivec2 t = ivec2(int(id) % 128, int(id) / 128);
  vec4 s = texelFetch(uSd, t, 0), e = texelFetch(uSe, t, 0);
  vec2 d = dl(cm, s.xy);
  float c = cos(e.x), n = sin(e.x);
  d = vec2(c * d.x + n * d.y, (c * d.y - n * d.x) * e.y);
  return s.z + length(d) / s.w;
}
void main() {
  vec2 cm = gl_FragCoord.xy / uRes * uExt;
  cm += texelFetch(uWp, ivec2(gl_FragCoord.xy), 0).xy;
  float i1 = -1.0, i2 = -1.0, c1 = 1e9, c2 = 1e9;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 r = ivec2(uRes);
    ivec2 p = ((ivec2(gl_FragCoord.xy) + ivec2(x, y) * int(uStep)) % r + r) % r;
    vec2 ids = texelFetch(uPrev, p, 0).xy;
    for (int k = 0; k < 2; k++) {
      float id = k == 0 ? ids.x : ids.y;
      if (id < 0.0 || id == i1 || id == i2) continue;
      float c = cost(id, cm);
      if (c < c1) { i2 = i1; c2 = c1; i1 = id; c1 = c; } else if (c < c2) { i2 = id; c2 = c; }
    }
  }
  o = vec4(i1, i2, c1, c2);
}`,
  // 1 生長
  body: `
uniform sampler2D uCell; uniform sampler2D uSd; uniform sampler2D uSe;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 cm = uv * uExt;
  vec4 c = texelFetch(uCell, ivec2(gl_FragCoord.xy), 0);
  ivec2 t = ivec2(int(c.x) % 128, int(c.x) / 128);
  vec4 s = texelFetch(uSd, t, 0), e = texelFetch(uSe, t, 0);
  float dorsal = 0.5 - 0.5 * cos(uv.y * 6.28318);                          // 1 = 背脊、0 = 腹中線
  // 角質長不長得出來：整片光滑、整片密集、以及半途而廢的過渡
  float g = fb(cm, vec2(0.045, 0.06), 31.0, 5) + 0.28 * (dorsal - 0.45);
  float grow = smoothstep(-0.16, 0.2, g + 0.1 * (e.z - 0.5));
  float edge = (c.w - c.z) * s.w;                                          // 到交界的距離 (cm)
  // 相鄰兩塊有時長在一起：交界幾乎消失
  float lo = min(c.x, c.y), hi = max(c.x, c.y);
  vec3 pr = h3(ivec3(int(lo), int(hi), 5));
  float fused = smoothstep(0.52, 0.8, pr.x);
  float w = mix(0.12, 0.75, pr.y * pr.y) * (0.6 + 0.8 * s.w);
  float dome = 1.0 - exp(-edge / w);
  float size = clamp(s.w, 0.2, 2.6);
  float lift = mix(0.03, 0.34, e.z * e.z) * size;                          // 多數很薄，少數厚
  float h = grow * lift * mix(dome, 0.85 + 0.15 * dome, fused);
  h -= grow * (1.0 - fused) * (0.035 + 0.08 * pr.z) * exp(-edge / 0.07);
  // 年輪：角質一層層往外加，厚薄不定
  float ring = sin(c.z * (9.0 + 8.0 * e.z) + 4.0 * fb(cm, vec2(0.5), 41.0, 3));
  h += grow * 0.016 * ring * smoothstep(0.1, 0.6, edge) * e.z;
  // 個別鱗片歪斜，高低不平
  vec2 d = dl(cm, s.xy);
  h += grow * dot(d, vec2(cos(e.x * 5.0), sin(e.x * 5.0))) * 0.05 * (e.z - 0.3) * dome;
  // 皮下起伏與毛孔
  h += 0.34 * fb(cm, vec2(0.07, 0.09), 51.0, 5);
  float pore = ns(cm + 0.8 * vec2(ns(cm, vec2(0.5), 59.0), ns(cm, vec2(0.5), 60.0)), vec2(2.4, 1.7), 61.0) - 0.25 + 0.9 * fb(cm, vec2(0.12), 63.0, 3);
  h -= (1.0 - grow) * 0.05 * smoothstep(0.35, 0.8, pore) + 0.02 * fb(cm, vec2(1.6), 67.0, 3);
  o = vec4(h, 0.0, 0.0, grow);
}`,
  // 2 拉扯
  strain: `
uniform sampler2D uS; uniform sampler2D uMarks; uniform float uJoint[12];
void main() {
  vec2 uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  vec4 s = texture(uS, uv);
  float h = s.x;
  {
    // 2 拉扯：靠近關節的橫向皺褶，深淺與間距不一
    float j = 0.0;
    for (int k = 0; k < 12; k++) {
      float x = (uv.x - uJoint[k]) * uExt.x + 1.1 * fb(cm, vec2(0.02, 0.12), 71.0, 3) * 2.0;
      float wd = 1.3 + 1.6 * h3(ivec3(k, int(uSeed), 9)).x;
      j = max(j, exp(-x * x / (wd * wd)));
    }
    j *= smoothstep(-0.35, 0.3, fb(cm, vec2(0.06, 0.1), 79.0, 3) + 0.12);
    float fold = abs(ns(cm + vec2(1.2 * fb(cm, vec2(0.1, 0.16), 83.0, 4), 0.0), vec2(0.7, 0.075), 87.0));
    float fold2 = abs(ns(cm + vec2(0.7 * fb(cm, vec2(0.3), 89.0, 3), 0.0), vec2(1.7, 0.2), 97.0));
    h = mix(h, h * 0.45, j);
    h -= j * (0.22 * exp(-fold * 9.0) + 0.1 * exp(-fold2 * 8.0));
    // 全身都有很淡的鬆弛紋，方向隨部位偏
    float slack = abs(ns(cm + 2.0 * vec2(fb(cm, vec2(0.05), 101.0, 3), 0.0), vec2(0.33, 0.11), 103.0));
    h -= 0.07 * exp(-slack * 12.0) * smoothstep(0.0, 0.4, fb(cm, vec2(0.05), 107.0, 3) + 0.1);
    h -= texture(uMarks, uv).r * 0.16;
  }
  o = vec4(h, s.yzw);
}`,
  // 3 打鬥
  scar: `
uniform sampler2D uS; uniform sampler2D uMarks;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  vec4 s = texture(uS, uv);
  float h = s.x, scar;
  {
    // 3 打鬥：切口、抓痕、穿孔；癒合後邊緣隆起、原本的鱗片被抹平
    vec3 m = texture(uMarks, uv).rgb;
    float rag = 0.75 + 0.5 * fb(cm, vec2(0.9), 109.0, 3);
    scar = clamp(m.b * rag, 0.0, 1.0);
    float cut = clamp(m.g * rag, 0.0, 1.0);
    h = mix(h, 0.34 * fb(cm, vec2(0.07, 0.09), 51.0, 5) + 0.1 * scar + 0.05 * fb(cm, vec2(0.8, 0.5), 113.0, 3), scar * 0.85);
    h -= cut * 0.3;
    scar = max(scar, cut);
  }
  o = vec4(h, 0.0, scar, s.w);
}`,
  // 不隨迭代改變的分布圖先算好：x = 風砂帶、y = 刮痕、z = 鹽水來源
  mask: `
void main() {
  vec2 uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  float dorsal = 0.5 - 0.5 * cos(uv.y * 6.28318);
  o = vec4(smoothstep(-0.12, 0.42, fb(cm, vec2(0.03, 0.05), 131.0, 5) + 0.16 * dorsal + 0.1 * (1.0 - uv.x) - 0.1),
    max(0.0, 0.6 + 0.8 * ns(cm, vec2(0.5, 3.2), 137.0)) * 0.7,
    smoothstep(0.12, 0.5, fb(cm, vec2(0.05, 0.08), 151.0, 4)) * smoothstep(0.1, 0.7, fb(cm, vec2(0.5, 0.25), 157.0, 3) + 0.3), 1.0);
}`,
  // 4 風砂：沙從頭往尾打；凸出且沒有被前方擋住的地方先被磨掉
  wind: `
uniform sampler2D uS; uniform sampler2D uM; uniform float uR; uniform float uRate;
void main() {
  vec2 px = 1.0 / uRes, uv = gl_FragCoord.xy / uRes;
  vec4 s = texture(uS, uv), m = texture(uM, uv);
  float avg = 0.0;
  for (int k = 0; k < 8; k++) { float a = float(k) * 0.7854 + uR; avg += texture(uS, uv + vec2(cos(a), sin(a)) * uR * px).x; }
  avg *= 0.125;
  float tx = uExt.x / uRes.x, shade = 0.0;
  for (int k = 1; k <= 6; k++) { float d = float(k * k); shade = max(shade, texture(uS, vec2(max(uv.x - d * px.x, 0.0), uv.y)).x - s.x - d * tx * 0.12); }
  float zone = m.x, grit = m.y / 0.7;                                      // grit：沙粒順風刮出的細痕
  float a = uRate * zone * smoothstep(0.0, 0.05, s.x - avg) * (1.0 - smoothstep(0.0, 0.06, shade)) * max(grit, 0.0);
  s.x = mix(s.x - a * 0.5, avg, 0.05 * zone * s.y);
  s.y = min(1.0, s.y + a * 5.5 * (1.0 - s.y));
  o = s;
}`,
  // 5 積鹽：鹽水沿重力與溝縫流，邊流邊乾，把鹽留在走過的地方；x = 水、y = 鹽、z = 水痕
  water: `
uniform sampler2D uS; uniform sampler2D uW; uniform sampler2D uM; uniform float uIter;
void main() {
  vec2 px = 1.0 / uRes, uv = gl_FragCoord.xy / uRes;
  vec2 gr = vec2(texture(uS, uv + vec2(px.x, 0.0)).x - texture(uS, uv - vec2(px.x, 0.0)).x,
                 texture(uS, uv + vec2(0.0, px.y)).x - texture(uS, uv - vec2(0.0, px.y)).x) * 0.5 * uRes / uExt;
  float dn = sin((uv.y - 0.5) * 6.28318);                                  // 往腹部的方向
  vec2 v = vec2(0.0, dn * 1.1) - gr * 1.5;
  v = v / max(1.0, length(v) / 1.7);
  vec4 w = texture(uW, uv);
  float wet = texture(uW, uv - v * px).x;
  if (uIter < 14.0) wet += texture(uM, uv).z * 0.12;
  float evap = wet * 0.03;
  wet -= evap;
  float slow = 1.0 - clamp(length(v) / 1.7, 0.0, 1.0);
  w.y += evap * (0.35 + 1.9 * slow);
  w.z = max(w.z * 0.995, smoothstep(0.02, 0.07, wet) * (1.0 - smoothstep(0.07, 0.16, wet)) * 0.8);   // 水窪邊緣的痕跡
  o = vec4(wet, w.yz, 1.0);
}`,
  // 6 褪色 ＋ 收尾：輸出 A
  outA: `
uniform sampler2D uS; uniform sampler2D uW; uniform sampler2D uCell; uniform sampler2D uSe; uniform float uStage; uniform float uSaltAmt;
void main() {
  vec2 px = 1.0 / uRes, uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  vec4 s = texture(uS, uv);
  vec4 w = texture(uW, uv);
  float id = texelFetch(uCell, ivec2(gl_FragCoord.xy), 0).x;
  float r = texelFetch(uSe, ivec2(int(id) % 128, int(id) / 128), 0).z;
  float dorsal = 0.5 - 0.5 * cos(uv.y * 6.28318);
  float avg = 0.0;
  for (int k = 0; k < 8; k++) { float a = float(k) * 0.7854; avg += texture(uS, uv + vec2(cos(a), sin(a)) * 5.0 * px).x; }
  float cav = clamp((avg * 0.125 - s.x) * 9.0, 0.0, 1.0);
  float salt = 0.0;
  if (uStage > 4.5) {
    float crust = smoothstep(0.1, 0.62, w.y * uSaltAmt * (0.55 + 0.9 * cav + 0.5 * s.z) + 0.16 * fb(cm, vec2(0.6), 167.0, 4));
    salt = clamp(crust * (0.7 + 0.6 * ns(cm, vec2(3.0), 173.0)) + 0.28 * w.z * uSaltAmt, 0.0, 1.0) * (1.0 - 0.8 * s.y);
  }
  float pig = 0.5;
  if (uStage > 5.5) {
    vec2 q = cm + 9.0 * vec2(fb(cm, vec2(0.03), 179.0, 4), fb(cm, vec2(0.03), 181.0, 4));
    pig = 0.5 + 0.75 * fb(q, vec2(0.05, 0.08), 191.0, 5) + 0.2 * (r - 0.5) * s.w + 0.14 * fb(cm, vec2(0.9), 193.0, 3);
    pig += 0.2 * dorsal * smoothstep(-0.1, 0.35, fb(cm, vec2(0.035), 197.0, 3) + 0.06) - 0.12;           // 日曬褪色
    pig += 0.22 * s.z - 0.22 * cav - 0.16 * w.z;
  }
  float h = s.x + salt * 0.05;
  o = vec4(clamp(h * 0.7 + 0.5, 0.0, 1.0), clamp(s.y, 0.0, 1.0), salt, clamp(pig, 0.0, 1.0));
}`,
  // 輸出 B：高度梯度（公分/公分）、溝縫、疤
  outB: `
uniform sampler2D uS; uniform sampler2D uA;
float H(vec2 uv) { return texture(uS, uv).x + texture(uA, uv).z * 0.05; }
void main() {
  vec2 px = 1.0 / uRes, uv = gl_FragCoord.xy / uRes;
  vec2 g = vec2(H(uv + vec2(px.x, 0.0)) - H(uv - vec2(px.x, 0.0)), H(uv + vec2(0.0, px.y)) - H(uv - vec2(0.0, px.y))) * 0.5 * uRes / uExt;
  float h = H(uv), a1 = 0.0, a2 = 0.0;
  for (int k = 0; k < 8; k++) {
    float a = float(k) * 0.7854 + 0.3; vec2 d = vec2(cos(a), sin(a)) * px;
    a1 += max(0.0, H(uv + d * 3.0) - h); a2 += max(0.0, H(uv + d * 9.0) - h);
  }
  o = vec4(clamp(g / 5.0 + 0.5, 0.0, 1.0), clamp(a1 * 0.7 + a2 * 0.45, 0.0, 1.0), texture(uS, uv).z);
}`,
  // 地面近景：大小不一的碎石與沙粒（貼圖四邊相接；由著色器隨機旋轉混合避免重複）
  gravel: `
uniform sampler2D uCell; uniform sampler2D uSd; uniform sampler2D uSe;
void main() {
  vec2 cm = gl_FragCoord.xy / uRes * uExt;
  vec4 c = texelFetch(uCell, ivec2(gl_FragCoord.xy), 0);
  ivec2 t = ivec2(int(c.x) % 128, int(c.x) / 128);
  vec4 s = texelFetch(uSd, t, 0), e = texelFetch(uSe, t, 0);
  vec2 d = dl(cm, s.xy);
  float r = s.w, q = c.z * (0.9 + 0.35 * fb(cm, vec2(0.7 / max(r, 0.4)), e.z * 7.0, 3));
  float dome = r * 0.62 * sqrt(max(0.0, 1.0 - q * q));
  // 隨機切面：碎裂的稜角，不是圓球
  for (int k = 0; k < 4; k++) {
    vec3 u = h3(ivec3(int(c.x), k, 77));
    float a = u.x * 6.28318;
    dome = min(dome, r * (0.18 + 0.4 * u.y) - dot(d, vec2(cos(a), sin(a))) * (0.25 + 0.9 * u.z));
  }
  float stone = smoothstep(1.0, 0.86, q);
  float bury = r * 0.34 * e.w;
  float sand = 0.10 * fb(cm, vec2(0.5), 211.0, 3) + 0.055 * ns(cm, vec2(2.6), 223.0) + 0.045 * ns(cm, vec2(4.6), 227.0);
  float hs = max(dome, 0.0) - bury + 0.02 * r * fb(cm, vec2(1.6), 229.0, 3);
  float h = max(sand, stone > 0.0 ? hs : -9.0);
  float is = smoothstep(-0.02, 0.06, hs - sand) * stone;
  o = vec4(h, is, e.z, 0.5 + 0.5 * ns(cm, vec2(4.0), 233.0));
}`,
  gravelA: `
uniform sampler2D uS;
void main() { vec4 s = texture(uS, gl_FragCoord.xy / uRes); o = clamp(vec4(s.x * 0.22 + 0.25, s.yzw), 0.0, 1.0); }`,
  // 地面大尺度：風把沙吹起，在障礙物與坑洞的背風面放下；x = 岩床高、y = 沙厚、z = 空中的沙、w = 障礙
  dune: `
uniform sampler2D uS; uniform vec2 uWind; uniform float uK;
float H(vec2 uv) { vec4 s = texture(uS, uv); return s.x + s.y + s.w * 160.0; }
void main() {
  vec2 px = 1.0 / uRes, uv = gl_FragCoord.xy / uRes; float tx = uExt.x / uRes.x;
  vec4 s = texture(uS, uv);
  float h = s.x + s.y, sh = 0.0;
  for (int k = 1; k <= 14; k++) { float d = float(k) * (1.0 + 0.1 * float(k)); sh = max(sh, H(uv - uWind * d * px) - h - d * tx * 0.24); }
  float lee = smoothstep(0.0, 5.0, sh);
  float gust = 0.55 + 0.9 * ns(uv * uExt, vec2(0.006), 241.0);
  float curv = 0.25 * (H(uv + vec2(px.x, 0.0)) + H(uv - vec2(px.x, 0.0)) + H(uv + vec2(0.0, px.y)) + H(uv - vec2(0.0, px.y))) - H(uv);
  float load = texture(uS, uv - uWind * px * 2.0).z;
  float up = min(s.y, 0.16 * uK * max(gust, 0.1) * (1.0 - lee) * clamp(1.0 - curv * 0.4, 0.2, 2.0));
  float down = load * (0.05 + 0.4 * lee + 0.06 * clamp(curv, 0.0, 3.0));
  s.y += down - up;
  s.z = load + up - down;
  // 沙堆太陡就滑下來
  float a = 0.0;
  for (int k = 0; k < 4; k++) { vec2 d = vec2(k < 2 ? (k == 0 ? 1.0 : -1.0) : 0.0, k > 1 ? (k == 2 ? 1.0 : -1.0) : 0.0) * px;
    vec4 n = texture(uS, uv + d); float df = n.x + n.y - h; float lim = tx * 0.55;
    if (n.w < 0.5) a += df > lim ? min((df - lim) * 0.2, n.y * 0.2) : (df < -lim ? max((df + lim) * 0.2, -s.y * 0.2) : 0.0); }
  s.y = max(0.0, s.y + a);
  o = s;
}`,
  duneInit: `
uniform sampler2D uObs;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  float b = 34.0 * fb(cm, vec2(0.0022), 251.0, 6) + 7.0 * abs(fb(cm, vec2(0.012), 257.0, 4));
  o = vec4(b, 3.2 + 3.0 * ns(cm, vec2(0.004), 263.0), 0.0, texture(uObs, vec2(uv.x, uv.y)).r);
}`,
  // 整個場景：底 = 現有地形（r 高度、g 曾積水、b 額外積砂），a = 岩柱等障礙
  landInit: `
uniform sampler2D uBase;
void main() {
  vec4 b = texelFetch(uBase, ivec2(gl_FragCoord.xy), 0);
  vec2 cm = gl_FragCoord.xy / uRes * uExt;
  float r = 16.0 * fb(cm, vec2(0.0016), 251.0, 6) + 5.0 * abs(fb(cm, vec2(0.006), 257.0, 4));
  o = vec4(b.x + r, max(0.0, 7.0 + 9.0 * fb(cm, vec2(0.0011), 263.0, 4) + b.z * 22.0 - b.y * 6.0), 0.0, b.w);
}`,
  landOut: `
uniform sampler2D uS; uniform sampler2D uBase;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  vec4 s = texture(uS, uv), b = texelFetch(uBase, ivec2(gl_FragCoord.xy), 0);
  float n = fb(cm, vec2(0.0045), 269.0, 5), n2 = fb(cm, vec2(0.02), 271.0, 4);
  float salt = smoothstep(0.3, 0.75, b.y + 0.55 * n + 0.2 * n2) * smoothstep(15.0, 4.0, s.y + 5.0 * n2);
  float herd = 0.5 + 0.75 * fb(cm, vec2(0.0028), 281.0, 5) + 0.3 * n2;            // 碎石成堆的地方
  o = vec4(clamp(s.y / 60.0, 0.0, 1.0), clamp(s.y / 26.0, 0.0, 1.0), salt, clamp(herd, 0.0, 1.0));
}`,
  duneOut: `
uniform sampler2D uS;
void main() {
  vec2 px = 1.0 / uRes, uv = gl_FragCoord.xy / uRes, cm = uv * uExt;
  vec4 s = texture(uS, uv);
  float low = smoothstep(2.0, -9.0, s.x + 5.0 * fb(cm, vec2(0.008), 269.0, 4));                      // 低地：曾經積水
  float salt = low * smoothstep(5.5, 0.6, s.y + 3.0 * fb(cm, vec2(0.02), 271.0, 4));
  float wake = texture(uS, uv - vec2(0.0, 0.0)).w;
  o = vec4(clamp((s.x + s.y) / 90.0 + 0.5, 0.0, 1.0), clamp(s.y / 14.0, 0.0, 1.0), salt, wake);
}`
};

/** 可重現的亂數 */
function growRng(seed) {
  let s = (Math.imul((seed | 0) + 1, 2654435761) ^ 0x9e3779b9) >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** 軀幹各節的位置（0..1，沿展開長度），皺褶長在這裡 */
function growJoints() {
  const A = SPEC.anatomy, G = SPEC.grow.skin, j = [A.neck.xFront, A.neck.xBack, 14, 0];
  let x = A.abdomen.xFront, len = 0;
  for (let i = 0; i < A.abdomen.segments; i++) len += Math.pow(A.abdomen.shrink, i);
  for (let i = 0; i < A.abdomen.segments; i++) { j.push(x); x -= (A.abdomen.xFront - A.abdomen.xBack) * Math.pow(A.abdomen.shrink, i) / len; }
  return j.slice(0, 12).map((v) => (G.xFront - v) / G.ext[0]);
}

class GrowSkin {
  constructor() {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 4;
    const gl = this.gl = cv.getContext('webgl2', { antialias: false, depth: false, alpha: true });
    this.ok = !!gl && !!gl.getExtension('EXT_color_buffer_float');
    if (!this.ok) return;
    gl.getExtension('OES_texture_float_linear');
    this.linear = !!gl.getExtension('OES_texture_float_linear');
    this.progs = {};
    this.tex = [];
    gl.bindVertexArray(gl.createVertexArray());
    this.fbo = gl.createFramebuffer();
    gl.getExtension('KHR_parallel_shader_compile');
    for (const k of Object.keys(GROW_PASS)) this._start(k);
  }

  /** 先把全部程式送去編譯（瀏覽器會平行處理），用到時才檢查結果 */
  _start(name) {
    const gl = this.gl;
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram(), vs = mk(gl.VERTEX_SHADER, GROW_VERT), fs = mk(gl.FRAGMENT_SHADER, GROW_COMMON + GROW_PASS[name]);
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    this.progs[name] = { p, fs, checked: false };
  }

  _prog(name) {
    const gl = this.gl;
    if (!this.progs[name]) this._start(name);
    const q = this.progs[name];
    if (!q.checked) {
      if (!gl.getProgramParameter(q.p, gl.LINK_STATUS)) throw new Error(`grow ${name}: ${gl.getShaderInfoLog(q.fs)} ${gl.getProgramInfoLog(q.p)}`);
      q.checked = true;
    }
    return q.p;
  }

  /** kind: 'f32'（查表、編號）｜'f16'（高度場，可線性取樣）｜'u8' */
  _tex(w, h, kind, data = null, wrapS = 'REPEAT') {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    const F = { f32: [gl.RGBA32F, gl.FLOAT], f16: [gl.RGBA16F, gl.HALF_FLOAT], u8: [gl.RGBA8, gl.UNSIGNED_BYTE] }[kind];
    gl.texImage2D(gl.TEXTURE_2D, 0, F[0], w, h, 0, gl.RGBA, F[1], data);
    const f = kind === 'f32' ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl[wrapS]);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this.tex.push(t);
    return t;
  }

  _canvasTex(cv) {
    const gl = this.gl;
    const t = this._tex(1, 1, 'u8');
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    return t;
  }

  _run(name, out, U) {
    const gl = this.gl;
    const p = this._prog(name);
    gl.useProgram(p);
    let unit = 0;
    const all = { uRes: [this.w, this.h], uExt: this.ext, uSeed: this.seed, ...U };
    for (const [k, v] of Object.entries(all)) {
      const loc = gl.getUniformLocation(p, k === 'uJoint' ? 'uJoint[0]' : k);
      if (!loc) continue;
      if (v instanceof WebGLTexture) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v); gl.uniform1i(loc, unit++); }
      else if (k === 'uJoint') gl.uniform1fv(loc, v);
      else if (Array.isArray(v)) gl.uniform2f(loc, v[0], v[1]);
      else gl.uniform1f(loc, v);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
    gl.viewport(0, 0, this.w, this.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  _read(t) {
    const gl = this.gl;
    const a = new Uint8Array(this.w * this.h * 4);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, a);
    return a;
  }

  _free() { for (const t of this.tex) this.gl.deleteTexture(t); this.tex = []; }

  _begin(w, h, ext, seed) { this.w = w; this.h = h; this.ext = ext; this.seed = seed % 97; }

  /** 種子清單 [{x,y,t,v,a,k,r,b}] → 兩張查表 + 搶地盤 */
  _compete(seeds, warp) {
    const rows = Math.ceil(seeds.length / 128);
    const A = new Float32Array(128 * rows * 4), B = new Float32Array(128 * rows * 4);
    const init = new Float32Array(this.w * this.h * 4).fill(-1);
    seeds.forEach((s, i) => {
      A.set([s.x, s.y, s.t, s.v], i * 4);
      B.set([s.a, s.k, s.r, s.b || 0], i * 4);
      const px = Math.min(this.w - 1, Math.floor(s.x / this.ext[0] * this.w)), py = Math.min(this.h - 1, Math.floor(s.y / this.ext[1] * this.h));
      const o = (py * this.w + px) * 4;
      init[o + 1] = init[o]; init[o] = i;
    });
    const uSd = this._tex(128, rows, 'f32', A), uSe = this._tex(128, rows, 'f32', B);
    let a = this._tex(this.w, this.h, 'f32', init), b = this._tex(this.w, this.h, 'f32');
    const uWp = this._tex(this.w, this.h, 'f16');
    this._run('warp', uWp, { uWarp: warp });
    const steps = [];
    for (let s = Math.max(this.w, this.h) >> 1; s >= 1; s >>= 1) steps.push(s);
    steps.push(2, 1);
    for (const s of steps) { this._run('jfa', b, { uPrev: a, uSd, uSe, uWp, uStep: s }); [a, b] = [b, a]; }
    return { uCell: a, uSd, uSe };
  }

  /** 皮膚的生長點：密度相差百倍以上，成群、成片，也有整片空白 */
  _skinSeeds(rnd, ext) {
    const [L, C] = ext;
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(6.28318 * rnd());
    const out = [];
    const add = (x, y, v, t) => {
      if (x < 0 || x >= L) return;
      out.push({ x, y: ((y % C) + C) % C, t, v, a: rnd() * 3.1416, k: 1 + rnd() * rnd() * 1.6, r: rnd() });
    };
    for (let i = 0; i < 420; i++) add(rnd() * L, rnd() * C, Math.exp(gauss() * 0.45 + 0.35), rnd() * rnd() * 1.6);      // 大塊，稀疏
    for (let i = 0; i < 150; i++) {                                                                                 // 成群的小鱗
      const cx = rnd() * L, cy = C * (0.5 + gauss() * 0.26), spread = 1 + rnd() * rnd() * 7;
      const n = 6 + Math.floor(rnd() * rnd() * 70), v0 = Math.exp(gauss() * 0.4 - 0.55), st = 0.4 + rnd() * 2.2;
      for (let k = 0; k < n; k++) add(cx + gauss() * spread * st, cy + gauss() * spread / st, v0 * Math.exp(gauss() * 0.4), rnd() * 0.8);
    }
    for (let i = 0; i < 1300; i++) add(rnd() * L, rnd() * C, Math.exp(gauss() * 0.5 - 0.7), 0.4 + rnd() * 2.4);           // 晚長的，填縫
    return out;
  }

  /** 手繪痕跡：R 細裂、G 切口、B 癒合區；沿路線隨機轉向、粗細改變、中途停止 */
  _marks(rnd, joints, amount) {
    const cv = document.createElement('canvas');
    cv.width = this.w; cv.height = this.h;
    const g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, this.w, this.h);
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    const sx = this.w / this.ext[0], sy = this.h / this.ext[1];
    const walk = (x, y, dir, len, w0, col, wobble, branch, depth = 0) => {
      const step = 0.35; let d = dir;
      for (let s = 0; s < len; s += step) {
        d += (rnd() - 0.5) * wobble;
        const nx = x + Math.cos(d) * step, ny = y + Math.sin(d) * step;
        g.strokeStyle = col; g.lineWidth = Math.max(0.5, w0 * sx * (1 - s / len) * (0.5 + rnd()));
        for (const o of [-1, 0, 1]) { g.beginPath(); g.moveTo(x * sx, y * sy + o * this.h); g.lineTo(nx * sx, ny * sy + o * this.h); g.stroke(); }
        x = nx; y = ny;
        if (depth < 2 && rnd() < branch) walk(x, y, d + (rnd() < 0.5 ? 1 : -1) * (0.5 + rnd() * 0.8), len * (0.2 + 0.4 * rnd()), w0 * 0.6, col, wobble, branch, depth + 1);
        if (rnd() < 0.012) return;
      }
    };
    const [L, C] = this.ext;
    for (const j of joints) {                                       // 關節疲勞裂紋：大致橫向
      const n = Math.floor(rnd() * 9);
      for (let i = 0; i < n; i++) walk(j * L + (rnd() - 0.5) * 3.5, rnd() * C, Math.PI / 2 + (rnd() - 0.5) * 0.9, 1 + rnd() * 6, 0.05 + rnd() * 0.09, 'rgb(170,0,0)', 0.7, 0.05);
    }
    for (let i = 0; i < 16; i++) walk(rnd() * L, rnd() * C, rnd() * 6.283, 1 + rnd() * rnd() * 14, 0.04 + rnd() * 0.08, 'rgb(130,0,0)', 0.9, 0.06);   // 零星乾裂
    const nS = Math.round((3 + rnd() * 5) * amount);
    for (let i = 0; i < nS; i++) {
      const x = rnd() * L, y = C * (0.5 + (rnd() - 0.5) * 0.8), dir = rnd() * 6.283, len = 2 + rnd() * rnd() * 17;
      const m = rnd() < 0.45 ? 2 + Math.floor(rnd() * 3) : 1;      // 抓痕：幾道不等長、不等距
      for (let k = 0; k < m; k++) {
        const o = k * (0.9 + rnd() * 1.2), px = x - Math.sin(dir) * o, py = y + Math.cos(dir) * o;
        const st = rnd() * 2, l2 = len * (0.35 + 0.75 * rnd()), save = rnd;
        g.filter = 'blur(3px)';
        walk(px + Math.cos(dir) * st, py + Math.sin(dir) * st, dir, l2, 0.45 + rnd() * 0.6, 'rgb(0,0,70)', 0.16, 0);
        g.filter = 'none';
        walk(px + Math.cos(dir) * st, py + Math.sin(dir) * st, dir, l2 * 0.9, 0.08 + rnd() * 0.16, 'rgb(0,200,60)', 0.16, 0.01);
      }
    }
    const nB = Math.round(rnd() * 3 * amount);                     // 咬痕：不規則的一圈穿孔
    for (let i = 0; i < nB; i++) {
      const x = rnd() * L, y = C * (0.3 + rnd() * 0.4), R = 1.2 + rnd() * 2.6, n = 4 + Math.floor(rnd() * 6), a0 = rnd() * 6.28;
      for (let k = 0; k < n; k++) {
        const a = a0 + k * (0.35 + rnd() * 0.4), r = R * (0.8 + rnd() * 0.4), q = (0.12 + rnd() * 0.3) * sx;
        const cx = (x + Math.cos(a) * r) * sx, cy = (y + Math.sin(a) * r) * sy;
        g.fillStyle = 'rgb(0,0,120)'; g.beginPath(); g.ellipse(cx, cy, q * 2, q * 1.6, a, 0, 6.3); g.fill();
        g.fillStyle = 'rgb(0,230,60)'; g.beginPath(); g.ellipse(cx, cy, q, q * 0.7, a, 0, 6.3); g.fill();
      }
    }
    return cv;
  }

  /**
   * 長出 count 張皮
   * @param {{seed:number,count:number,size:number,ext:number[],joints:number[],stage?:number,salt?:number,wear?:number,scars?:number,onProgress?:(k:number,text:string)=>void}} o
   * @returns {Promise<{size:number,count:number,a:Uint8Array,b:Uint8Array,ms:number}|null>} 不支援時回傳 null
   */
  async grow(o) {
    if (!this.ok) return null;
    const t0 = performance.now();
    const n = o.size, N = o.count, stage = o.stage || 6;
    const A = new Uint8Array(n * N * n * 4), B = new Uint8Array(n * N * n * 4);
    const tick = (k, s) => { if (o.onProgress) o.onProgress(k, s); return new Promise((r) => setTimeout(r, 0)); };
    const joints = new Float32Array(12).fill(-9);
    o.joints.slice(0, 12).forEach((v, i) => { joints[i] = v; });
    for (let q = 0; q < N; q++) {
      const sd = o.seed * 31 + q * 7 + 1;
      const rnd = growRng(sd);
      this._begin(n, n, o.ext, sd);
      await tick(q / N, `第 ${q + 1} 張皮：生長`);
      const cell = this._compete(this._skinSeeds(rnd, o.ext), 0.55);
      const marks = this._canvasTex(this._marks(rnd, o.joints, o.scars === undefined ? 1 : o.scars));
      let s = this._tex(n, n, 'f16', null, 'CLAMP_TO_EDGE'), s2 = this._tex(n, n, 'f16', null, 'CLAMP_TO_EDGE');
      this._run('body', s, cell);
      if (stage > 1) { this._run('strain', s2, { uS: s, uMarks: marks, uJoint: joints }); [s, s2] = [s2, s]; }
      if (stage > 2) { this._run('scar', s2, { uS: s, uMarks: marks }); [s, s2] = [s2, s]; }
      const uM = this._tex(n, n, 'u8');
      this._run('mask', uM, {});
      // body 的 z = 疤、w = 是否長出角質；y 留給磨損
      if (stage > 3) {
        await tick((q + 0.35) / N, `第 ${q + 1} 張皮：風砂`);
        const wear = o.wear === undefined ? 1 : o.wear;
        for (let i = 0; i < 44; i++) { this._run('wind', s2, { uS: s, uM, uR: [1.5, 3, 6, 11][i % 4], uRate: 0.011 * wear }); [s, s2] = [s2, s]; }
      }
      let w = this._tex(n, n, 'f16', null, 'CLAMP_TO_EDGE'), w2 = this._tex(n, n, 'f16', null, 'CLAMP_TO_EDGE');
      if (stage > 4) {
        await tick((q + 0.6) / N, `第 ${q + 1} 張皮：積鹽`);
        for (let i = 0; i < 110; i++) { this._run('water', w2, { uS: s, uW: w, uM, uIter: i }); [w, w2] = [w2, w]; }
      }
      await tick((q + 0.85) / N, `第 ${q + 1} 張皮：褪色`);
      const a = this._tex(n, n, 'u8'), b = this._tex(n, n, 'u8');
      this._run('outA', a, { uS: s, uW: w, ...cell, uStage: stage, uSaltAmt: o.salt === undefined ? 1 : o.salt });
      this._run('outB', b, { uS: s, uA: a });
      const pa = this._read(a), pb = this._read(b);
      for (let y = 0; y < n; y++) {
        A.set(pa.subarray(y * n * 4, (y + 1) * n * 4), (y * n * N + q * n) * 4);
        B.set(pb.subarray(y * n * 4, (y + 1) * n * 4), (y * n * N + q * n) * 4);
      }
      this._free();
    }
    await tick(1, '完成');
    return { size: n, count: N, a: A, b: B, ms: performance.now() - t0 };
  }

  /** 地面近景貼圖：碎石與沙 */
  async gravel({ seed, size, ext }) {
    if (!this.ok) return null;
    const rnd = growRng(seed + 500);
    this._begin(size, size, [ext, ext], seed);
    const seeds = [];
    const clumps = Array.from({ length: 26 }, () => [rnd() * ext, rnd() * ext, 3 + rnd() * 16]);
    for (let i = 0; i < 9000; i++) {
      const r = Math.min(5.5, 0.2 * Math.pow(1 - rnd(), -0.6));          // 冪次分布：小的極多、大的極少
      const c = clumps[Math.floor(rnd() * clumps.length)];
      const near = rnd() < 0.6;
      const m = (v) => ((v % ext) + ext) % ext;
      seeds.push({ x: m(near ? c[0] + (rnd() + rnd() - 1) * c[2] : rnd() * ext), y: m(near ? c[1] + (rnd() + rnd() - 1) * c[2] : rnd() * ext),
        t: 0, v: r, a: rnd() * 3.14, k: 1 + rnd() * 0.9, r: rnd(), b: rnd() });
    }
    const cell = this._compete(seeds, 0);
    const s = this._tex(size, size, 'f16');
    this._run('gravel', s, cell);
    const a = this._tex(size, size, 'u8'), b = this._tex(size, size, 'u8');
    this._run('gravelA', a, { uS: s });
    const pa = this._read(a);
    const zero = this._tex(size, size, 'u8');
    this._run('outB', b, { uS: s, uA: zero });
    const pb = this._read(b);
    this._free();
    return { size, a: pa, b: pb };
  }

  /** 地面大尺度：風吹砂；obstacles = [{x, y, r}]（公分） */
  async dunes({ seed, size, ext, wind, obstacles, iters = 170 }) {
    if (!this.ok) return null;
    this._begin(size, size, [ext, ext], seed);
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
    g.fillStyle = '#fff';
    for (const q of obstacles) { g.beginPath(); g.arc(q.x / ext * size, q.y / ext * size, q.r / ext * size, 0, 7); g.fill(); }
    let s = this._tex(size, size, 'f16'), s2 = this._tex(size, size, 'f16');
    this._run('duneInit', s, { uObs: this._canvasTex(cv) });
    for (let i = 0; i < iters; i++) { this._run('dune', s2, { uS: s, uWind: wind, uK: 1 }); [s, s2] = [s2, s]; }
    const a = this._tex(size, size, 'u8');
    this._run('duneOut', a, { uS: s });
    const pa = this._read(a);
    this._free();
    return { size, a: pa };
  }

  /** 整個場景的地面；base = Float32Array(size*size*4)：高度、曾積水、額外積砂、障礙 */
  async land({ seed, size, ext, wind, base, iters, onProgress }) {
    if (!this.ok) return null;
    this._begin(size, size, [ext, ext], seed);
    const uBase = this._tex(size, size, 'f32', base);
    let s = this._tex(size, size, 'f16', null, 'CLAMP_TO_EDGE'), s2 = this._tex(size, size, 'f16', null, 'CLAMP_TO_EDGE');
    this._run('landInit', s, { uBase });
    for (let i = 0; i < iters; i++) {
      this._run('dune', s2, { uS: s, uWind: wind, uK: 3.5 }); [s, s2] = [s2, s];
      if (i % 20 === 19) { this.gl.flush(); await new Promise((r) => setTimeout(r, 0)); if (onProgress) onProgress(i / iters); }
    }
    const a = this._tex(size, size, 'u8');
    this._run('landOut', a, { uS: s, uBase });
    const pa = this._read(a);
    this._free();
    return { size, a: pa };
  }

  /**
   * 乾裂：裂縫一條一條長出來，碰到先前的裂縫就停（真實泥裂的 T 字交會），後長的較細
   * mask(x01, y01) → 0..1，越高越容易裂；回傳單通道裂縫深度
   */
  mudCracks({ seed, size, ext, mask, first = 46, max = 5200, width = 1 }) {
    const rnd = growRng(seed + 900);
    const occ = new Uint16Array(size * size), out = new Uint8Array(size * size * 4);
    const px = size / ext;
    const put = (x, y, w, k) => {
      const r = Math.ceil(w) + 1;
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
        const X = Math.floor(x) + i, Y = Math.floor(y) + j;
        if (X < 0 || Y < 0 || X >= size || Y >= size) continue;
        const v = Math.min(1, Math.max(0, w + 0.5 - Math.hypot(X + 0.5 - x, Y + 0.5 - y))) * k * 255, o = (Y * size + X) * 4;
        if (v > out[o]) out[o] = v;
      }
    };
    let id = 1;
    const starts = [];
    // 一段一段地裂：大致直行、偶爾折一個角；碰到別條裂縫就停在那裡
    const run = (x, y, dir, w0, maxLen) => {
      const me = id++, mine = [];
      let d = dir, next = 4 + rnd() * 14, w = w0, kink = 0;
      for (let s = 0; s < maxLen; s++) {
        if (--next < 0) { next = 3 + rnd() * rnd() * 30; kink = (rnd() - 0.5) * 1.1; d = d * 0.55 + dir * 0.45 + kink; }
        w += (w0 * (1 - 0.7 * s / maxLen) * (0.45 + 1.1 * rnd()) - w) * 0.16;
        const jx = (rnd() - 0.5) * 0.7, jy = (rnd() - 0.5) * 0.7;
        x += Math.cos(d); y += Math.sin(d);
        const X = Math.floor(x), Y = Math.floor(y);
        if (X < 2 || Y < 2 || X >= size - 2 || Y >= size - 2) break;
        const m = mask(X / size, Y / size);
        if (m < 0.05 + rnd() * 0.12) break;
        put(x + jx, y + jy, w * (0.35 + 0.65 * m), 0.35 + 0.65 * m);
        if (s > 6) { let hit = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const q = occ[(Y + j) * size + X + i]; if (q && q !== me) hit = q; } if (hit) break; }
        mine.push([X, Y]);
        if (rnd() < 0.06) starts.push([x, y, d + (rnd() < 0.5 ? 1 : -1) * (1.1 + rnd() * 0.8), w]);
      }
      for (const q of mine) occ[q[1] * size + q[0]] = me;
    };
    for (let i = 0, n = 0; i < first * 90 && n < first; i++) {
      const x = rnd() * size, y = rnd() * size;
      if (mask(x / size, y / size) > 0.3) { n++; const a = rnd() * 6.283; run(x, y, a, (0.35 + 0.6 * rnd() * rnd()) * px * width, 90 + rnd() * 330); }
    }
    for (let n = 0; starts.length && n < max; n++) {              // 從既有裂縫側邊長出下一代
      const q = starts.splice(Math.floor(rnd() * starts.length), 1)[0];
      const g = 0.45 + 0.5 * rnd();
      run(q[0], q[1], q[2], Math.max(0.28, q[3] * g), 14 + rnd() * rnd() * 190);
    }
    return out;
  }

  /** 位元組 → p5 可用的貼圖（含 mipmap；不經過 premultiply） */
  static toTexture(w, h, bytes, wrapS = 'REPEAT') {
    const img = createImage(2, 2);
    img.loadPixels(); img.updatePixels();
    const R = p5.instance ? p5.instance._renderer : _renderer;
    const tex = R.getTexture(img), gl = R.GL || drawingContext;
    tex.update();
    tex.bindTexture();
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl[wrapS]);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameteri(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 3);
    return img;
  }
}

if (typeof window !== 'undefined') { window.GrowSkin = GrowSkin; window.growRng = growRng; }
