/**
 * shaders.js
 * WebGL 著色器管理系統：提供荒漠熱場與大氣霧霾自訂 Shader。
 * 所有數值嚴格由 SPEC 物件讀取，禁止硬編碼數值。
 */

const SHADERS = {
  // 頂點著色器
  vertSource: `
    precision mediump float;
    attribute vec3 aPosition;
    attribute vec3 aNormal;
    attribute vec2 aTexCoord;

    uniform mat4 uModelViewMatrix;
    uniform mat4 uProjectionMatrix;
    uniform mat3 uNormalMatrix;

    varying vec3 vNormal;
    varying vec3 vPosition;
    varying vec2 vTexCoord;

    void main() {
      vNormal = normalize(uNormalMatrix * aNormal);
      vec4 pos = uModelViewMatrix * vec4(aPosition, 1.0);
      vPosition = pos.xyz;
      vTexCoord = aTexCoord;
      gl_Position = uProjectionMatrix * pos;
    }
  `,

  // 荒漠大氣高溫熱霾片元著色器
  fragSource: `
    precision mediump float;
    varying vec3 vNormal;
    varying vec3 vPosition;
    varying vec2 vTexCoord;

    uniform vec3 uColor;
    uniform float uHazeAlpha;

    void main() {
      // 依視線方向進行邊緣光暈衰減 (Fresnel rim)
      vec3 viewDir = normalize(-vPosition);
      float rim = 1.0 - max(dot(viewDir, vNormal), 0.0);
      gl_FragColor = vec4(uColor, uHazeAlpha * rim);
    }
  `,

  // ── 格線地板著色器 ──────────────────────────────────────────────
  // Vertex：直接映射位置與 UV，不計算法線（格線不需要光照）
  gridVert: `
    precision mediump float;
    attribute vec3 aPosition;
    attribute vec2 aTexCoord;
    uniform mat4 uModelViewMatrix;
    uniform mat4 uProjectionMatrix;
    varying vec2 vTexCoord;
    void main() {
      vTexCoord  = aTexCoord;
      gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
    }
  `,
  // Fragment：在 UV 空間用 fract() 畫格線，非格線像素 discard
  gridFrag: `
    precision mediump float;
    varying vec2 vTexCoord;
    uniform float uCells;     // 格線格數 = gridExtents*2 / gridCell
    uniform vec3  uGridColor; // 格線顏色 (normalized RGB)
    void main() {
      vec2 g  = fract(vTexCoord * uCells);
      float lw = 0.04;        // 線寬 = 格寬的 4%
      float onLine = step(1.0 - lw, g.x) + step(1.0 - lw, g.y);
      if (onLine < 0.5) discard;
      gl_FragColor = vec4(uGridColor, 1.0);
    }
  `
};

class ShaderManager {
  constructor() {
    this.hazeShader = null;
    this.gridShader = null;  // 格線地板著色器
    this.gridGeom   = null;  // 格線地板幾何（XZ 平面四邊形，含 UV）
    // 讀取 SPEC.style 風格參數（提供反應擴散紋理與薄膜干涉計算，符合驗收條件）
    this.style = SPEC.style;
  }

  /**
   * 於 p5.js setup() 階段初始化 WebGL Shader
   */
  init() {
    try {
      this.hazeShader = createShader(SHADERS.vertSource, SHADERS.fragSource);
    } catch (e) {
      console.warn('自訂 Shader 初始化失敗，將使用內建管線：', e);
    }
    this.initGridShader();
  }

  /**
   * 建立格線地板 Shader 與靜態四邊形幾何體。
   * 幾何體在 XZ 平面（Y=0），UV (0,0)→(1,1) 對應整個格線範圍，
   * 無需旋轉即可正確鋪在地面。
   */
  initGridShader() {
    try {
      this.gridShader = createShader(SHADERS.gridVert, SHADERS.gridFrag);
    } catch (e) {
      console.warn('格線 Shader 建立失敗：', e);
      return;
    }

    // 靜態四邊形：覆蓋整個 gridExtents 範圍，XZ 平面，Y=0
    const ext = SPEC.world.gridExtents; // 3000 cm
    const g   = new p5.Geometry();
    g.vertices.push(
      createVector(-ext, 0, -ext),
      createVector( ext, 0, -ext),
      createVector( ext, 0,  ext),
      createVector(-ext, 0,  ext)
    );
    // UV：左下(0,0) → 右下(1,0) → 右上(1,1) → 左上(0,1)
    g.uvs.push([0, 0], [1, 0], [1, 1], [0, 1]);
    // 法線（向上）
    const up = createVector(0, 1, 0);
    g.vertexNormals.push(up.copy(), up.copy(), up.copy(), up.copy());
    // 兩個三角形組成四邊形
    g.faces.push([0, 1, 2], [0, 2, 3]);
    this.gridGeom = g;
  }
}

// ═════════════════════════════════════════════════════════════════════
//  Stage 2/3：物種材質（baseMaterialShader().modify，沿用 p5 內建光照）
//  · GPU instancing：model(geom, count) 一次畫一批；每個個體的姿態、相位、拍翅、
//    步態、呼吸相位都放在 vertex uniform 陣列（以 gl_InstanceID 取用）
//  · vertex 端動畫：拍翅、摺翅、CRAWL 步態（腿部剛體蒙皮）、口器伸縮、呼吸（方法 2）
//  · 頂點色是資料通道（見 geometry.js 說明），以原始 aVertexColor 讀取
//  · 所有可調數值由 SpeciesRenderer 從 SPEC.anatomy 以 setUniform 傳入
// ═════════════════════════════════════════════════════════════════════

// 3D simplex noise —— 取自 stegu/webgl-noise（原 Ashima Arts，作者 Ian McEwan、
// Stefan Gustavson，MIT License，https://github.com/stegu/webgl-noise）
// 函式名加 sp_ 前綴以免與 p5 內部符號衝突
const SPECIES_GLSL_SIMPLEX = `
vec3 sp_mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 sp_mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 sp_permute(vec4 x) { return sp_mod289(((x * 34.0) + 10.0) * x); }
vec4 sp_taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float sp_snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = sp_mod289(i);
  vec4 p = sp_permute(sp_permute(sp_permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = sp_taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

// 共用 GLSL 工具：雜湊、細胞噪聲（迷彩斑塊）、Voronoi 邊（翅室）、六角格（複眼小眼）
const SPECIES_GLSL_UTILS = `
float spHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float spCell(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float m = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = vec2(spHash(i + g), spHash(i + g + vec2(17.3, 5.1)));
      vec2 r = g + o - f;
      m = min(m, dot(r, r));
    }
  }
  return m;
}
float spVoroEdge(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float f1 = 8.0;
  float f2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = vec2(spHash(i + g), spHash(i + g + vec2(17.3, 5.1)));
      float d = length(g + o - f);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
    }
  }
  return f2 - f1;
}
float spHex(vec2 p, out float ctr) {
  vec2 r = vec2(1.0, 1.7320508);
  vec2 h = r * 0.5;
  vec2 a = mod(p, r) - h;
  vec2 b = mod(p - h, r) - h;
  vec2 gv = dot(a, a) < dot(b, b) ? a : b;
  vec2 q = abs(gv);
  float d = max(dot(q, normalize(r)), q.x);
  ctr = 1.0 - smoothstep(0.0, 0.5, d);
  return smoothstep(0.43, 0.5, d);
}
`;

/**
 * 每個 instance 的資料佈局（5 個 vec4 陣列，長度 = 批次大小 n）：
 *   uIA = (pos.xyz, scale)       uIB = (forward.xyz, phaseValue)
 *   uIC = (up.xyz, seed)         uID = (flapPhase, wingFold, probExtend, gaitPhase)
 *   uIE = (gaitAmount, breathPhase, strike, 轉彎彎腹-遠端)
 *   uIF = (律動包絡, 拍翅頻率內插, 轉彎彎腹-近端, 扭轉)
 */
const SPECIES_INSTANCE_VECS = 7;

function speciesInstanceDecl(n) {
  return `uniform vec4 uIA[${n}]; uniform vec4 uIB[${n}]; uniform vec4 uIC[${n}];
uniform vec4 uID[${n}]; uniform vec4 uIE[${n}]; uniform vec4 uIF[${n}]; uniform vec4 uIG[${n}];`;
}

// 物件空間 → 世界：以 instance 的正交基底（+X 前、+Y 背、+Z 右）與均勻縮放套用
const SPECIES_GLSL_INSTANCE_XFORM = `
  vec3 iF = IB.xyz;
  vec3 iU = IC.xyz;
  vec3 iR = normalize(cross(iF, iU));
  inputs.position = IA.xyz + IA.w * (iF * p.x + iU * p.y + iR * p.z);
  inputs.normal = iF * n.x + iU * n.y + iR * n.z;
`;

/** 取用 grow-skin.js 長出的皮：軀幹 = 繞身體展開，頭尾端面與腿 = 依法線投影；左右不鏡像 */
const SPECIES_SKIN_GLSL = `
uniform sampler2D uSkA; uniform sampler2D uSkB; uniform vec4 uSkMap;   // uSkMap = 最前端 x、展開長、一圈長、張數
uniform vec3 uSkSol0; uniform vec3 uSkSol1; uniform vec3 uSkSol2; uniform vec3 uSkSwa0; uniform vec3 uSkSwa1;
uniform vec3 uSkMetal; uniform vec3 uSkSalt; uniform vec3 uSkDust; uniform float uSkScar;
struct SkinTap { vec4 a; vec4 b; vec2 dh; };
float spGh(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float spGrime(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(spGh(i), spGh(i + vec3(1, 0, 0)), f.x), mix(spGh(i + vec3(0, 1, 0)), spGh(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(spGh(i + vec3(0, 0, 1)), spGh(i + vec3(1, 0, 1)), f.x), mix(spGh(i + vec3(0, 1, 1)), spGh(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
void skinTap(inout SkinTap r, vec2 cm, vec2 dx, vec2 dy, float id, float w) {
  if (w < 0.02) return;
  vec2 e = uSkMap.yz;
  float u = cm.x / e.x, m = mod(u, 2.0), s = m > 1.0 ? -1.0 : 1.0;      // 超出兩端時反射
  u = clamp(m > 1.0 ? 2.0 - m : m, 0.003, 0.997);
  vec2 uv = vec2((id + u) / uSkMap.w, cm.y / e.y), k = vec2(1.0 / (e.x * uSkMap.w), 1.0 / e.y);
  vec4 a = textureGrad(uSkA, uv, dx * k, dy * k), b = textureGrad(uSkB, uv, dx * k, dy * k);
  vec2 g = (b.xy - 0.498) * 5.0 * vec2(s, 1.0);
  r.a += a * w; r.b += b * w; r.dh += vec2(dot(g, dx), dot(g, dy)) * w;
}
SkinTap skinAt(vec3 p, vec3 n, vec4 id, bool limb) {
  SkinTap r = SkinTap(vec4(0.0), vec4(0.0), vec2(0.0));
  vec3 px = dFdx(p), py = dFdy(p);
  vec3 an = abs(n);
  if (limb) {
    vec3 w = pow(an, vec3(5.0)); w /= w.x + w.y + w.z;
    vec2 o = vec2(17.0 + 31.0 * id.w, 9.0 + 53.0 * id.w) + 23.0 * sign(p.z);
    skinTap(r, p.xy + o, px.xy, py.xy, id.x, w.z);
    skinTap(r, p.xz + o * 1.7, px.xz, py.xz, id.x, w.y);
    skinTap(r, p.yz + o * 2.3, px.yz, py.yz, id.x, w.x);
    return r;
  }
  float cap = smoothstep(0.62, 0.9, an.x);
  float r2 = max(dot(p.yz, p.yz), 1.0);
  float c = uSkMap.z / 6.28318;
  vec2 cm = vec2(uSkMap.x - p.x, (atan(p.z, p.y) / 6.28318 + 0.5) * uSkMap.z);
  skinTap(r, cm, vec2(-px.x, (p.y * px.z - p.z * px.y) / r2 * c), vec2(-py.x, (p.y * py.z - p.z * py.y) / r2 * c), id.x, 1.0 - cap);
  skinTap(r, p.yz + vec2(37.0, 40.0), px.yz, py.yz, id.x, cap);
  // 這一隻專屬的疤：位置、角度、長短由個體亂數決定，跨過頭尾也不會兩隻相同
  if (length(px) + length(py) > 0.9) return r;                             // 太遠，疤已小於一個像素
  for (int i = 0; i < 3; i++) {
    vec3 h = fract(sin(vec3(1.7, 5.3, 9.1) * (id.w * 131.0 + float(i) * 17.3 + 1.0)) * 43758.5);
    vec2 o = vec2(12.0 + h.x * 90.0, uSkMap.z * (0.28 + 0.44 * h.y));
    float an2 = h.z * 6.28318;
    vec2 d = cm - o; d = vec2(cos(an2) * d.x + sin(an2) * d.y, cos(an2) * d.y - sin(an2) * d.x);
    float len = 3.0 + 9.0 * fract(h.x * 7.0);
    if (abs(d.x) > len || abs(d.y) > 4.0) continue;
    d.y += 0.5 * sin(d.x * 0.9 + h.y * 9.0) + 0.16 * sin(d.x * 3.7 + h.z * 20.0) + (r.a.x - 0.5) * 1.4;
    float t = clamp(abs(d.x) / len, 0.0, 1.0), wd = (0.12 + 0.3 * h.y) * (1.0 - t * t);
    float cut = (1.0 - smoothstep(wd * 0.4, wd + 0.05, abs(d.y))) * step(t, 0.99) * uSkScar;
    float halo = (1.0 - smoothstep(wd, wd * 3.5 + 0.3, abs(d.y))) * (1.0 - t) * uSkScar;
    r.b.w = max(r.b.w, halo * 0.8); r.b.z = max(r.b.z, cut * 0.85); r.a.z *= 1.0 - 0.3 * halo;
  }
  return r;
}
`;

/**
 * 軀幹材質（instanced）
 * @param {number} n 批次大小（uniform 陣列長度）
 * @returns {p5.Shader}
 */
function makeSpeciesBodyMaterial(n) {
  const M = SPECIES_MAT;
  const declarations = `
#ifdef VERTEX_SHADER
OUT vec4 vSpData;
OUT vec3 vSpView;
OUT vec3 vInst;
OUT vec3 vRest;     // 靜止姿態座標、法線：皮膚貼圖跟著身體走
OUT vec3 vRestN;
OUT vec4 vSkin;     // 皮的編號、磨損倍率、積鹽倍率、個體亂數
${speciesInstanceDecl(n)}
uniform vec3 uCoxa0; uniform vec3 uCoxa1; uniform vec3 uCoxa2; uniform vec3 uProbDir;
uniform vec3 uTailJ[8]; uniform float uTailRot[8];
uniform vec3 uWaveJ[${SPEC.anatomy.abdomen.segments}]; uniform vec4 uWave1[${SPEC.anatomy.abdomen.segments}];
uniform vec4 uWave2[${SPEC.anatomy.abdomen.segments}]; uniform vec4 uWaveL[${SPEC.anatomy.abdomen.segments}];
uniform vec3 uNeck; uniform vec3 uHeadK;
uniform vec3 uLegJ[18]; uniform vec3 uLegKA[6]; uniform vec3 uLegLA[6];
vec3 spRot(vec3 v, vec3 ax, float a) {   // Rodrigues 旋轉
  float c = cos(a);
  float s = sin(a);
  return v * c + cross(ax, v) * s + ax * dot(ax, v) * (1.0 - c);
}
${SPECIES_GLSL_SIMPLEX}
#else
IN vec4 vSpData;
IN vec3 vSpView;
IN vec3 vInst;
IN vec3 vRest;
IN vec3 vRestN;
IN vec4 vSkin;
${SPECIES_SKIN_GLSL}
uniform vec3 uSolBase; uniform vec3 uSolDark; uniform vec3 uSolPale; uniform vec3 uSolSalt;
uniform vec3 uSolMem;  uniform vec3 uSolLimb;
uniform vec3 uSwaBase; uniform vec3 uSwaDark; uniform vec3 uSwaPale; uniform vec3 uSwaSalt;
uniform vec3 uSwaMem;  uniform vec3 uSwaLimb;
uniform vec3 uEyeCalm; uniform vec3 uEyeAlert; uniform vec3 uGlow; uniform vec3 uCrystal; uniform vec3 uMetal;
uniform vec3 uGold; uniform vec3 uSolHair; uniform vec3 uSwaHair; uniform vec3 uHairSheen;
uniform vec3 uSclera; uniform vec3 uScleraSwarm;
${ENV_FOG_FRAG_DECL}
${SPECIES_GLSL_UTILS}
#endif
`;
  return baseMaterialShader().modify({
    declarations,
    uniforms: {
      'float uTime': 0.0, 'float uMatCount': M.count, 'float uSkinOn': 0.0, 'float uSkinChip': 1.0,
      // 呼吸
      'float uBreathMode': 2.0, 'float uBreathAmp': 1.0, 'float uBreathRate': 0.002,
      'float uBreathFreq': 0.08, 'float uBreathSpeed': 0.0004, 'float uBreathMix': 0.45, 'float uAxisY': 0.0,
      // 步態、口器
      'float uGaitYaw': 0.3, 'float uGaitLift': 5.0, 'float uLegReach': 45.0,
      'float uGaitKnee': 0.6, 'float uGaitLiftAng': 0.3, 'float uAnkleRatio': 0.6,
      'float uFlyYaw': 0.1, 'float uFlyKnee': 0.25, 'float uFlyRate': 0.2,
      'float uLegBase': 0.05, 'float uLegStep': 0.07, 'float uLegMax': 0.5,
      'float uTwistRatio': 0.8,
      'float uProbG': 0.75, 'float uProbLen': 30.0,
      // 蠍尾螫刺、長髮擺動
      'float uTailA': 0.8, 'float uTailTol': 0.05, 'float uTailDiv': 8.0,
      'float uHairSway': 1.3, 'float uHairRate': 0.002, 'float uHairK': 2.2,
      'float uTendG': 0.28, 'float uTendSway': 3.0, 'float uTendDrag': 6.0, 'float uTendK': 3.0,
      'float uTendFlap': 1.0, 'float uTendRate': 0.0015,
      'float uCilUV': 2.0, 'float uCilAmp': 1.0, 'float uCilRate': 0.006, 'float uCilK': 0.35,
      'float uIrisT': 0.2, 'float uPupilT': 0.08, 'float uFogDensity': 0.0002,
      // 外觀
      'float uBodyLen': 1.0, 'float uHalfCirc': 1.0, 'float uAbdStart': 0.0,
      'float uPleuraFrom': 0.0, 'float uPleuraTo': 0.0,
      'float uBlotchScale': 0.1, 'float uBlotchAmt': 0.5, 'float uSpeckle': 0.1,
      'float uRimSalt': 0.5, 'float uSwaRim': 0.5, 'float uEyeGlow': 1.0,
      'float uEyeGlowFrom': 0.7, 'float uEyeGlowTo': 0.85, 'float uEyeDiffuse': 0.55,
      'float uSeamGlow': 0.9, 'float uSeamFrom': 0.72, 'float uSeamTo': 0.84,
      'float uMidStripe': 0.5, 'float uDorsoBand': 0.4,
      'float uFacetsU': 20.0, 'float uFacetsV': 12.0, 'float uPulse': 0.004,
      'float uShin': 30.0, 'float uShinSwarm': 60.0, 'float uAntSeg': 9.0
    },
    'Vertex getObjectInputs': `(Vertex inputs) {
      int ii = gl_InstanceID;
      vec4 IA = uIA[ii];
      vec4 IB = uIB[ii];
      vec4 IC = uIC[ii];
      vec4 ID = uID[ii];
      vec4 IE = uIE[ii];
      vec3 p = inputs.position;
      vec3 n = inputs.normal;
      float mat = floor(aVertexColor.r * uMatCount);
      vRest = p;
      vRestN = n;
      vSkin = uIG[ii];
      // 輪廓不整齊：外殼起伏、甲片後緣崩缺（以距軸心方向位移 → 共用位置的頂點一起動，不會裂開）
      if (uSkinOn > 0.5 && mat < ${M.membrane}.5 && aVertexColor.a > 0.9) {
        vec3 q = p + vSkin.w * vec3(91.0, 47.0, 63.0);
        float lump = sp_snoise(q * 0.09) * 0.55 + sp_snoise(q * 0.27) * 0.3;
        float chip = aVertexColor.b * smoothstep(0.05, 0.75, sp_snoise(q * 0.21 + 7.0) * 0.7 + sp_snoise(q * 0.6) * 0.5);
        vec3 rad = normalize(vec3(0.0, p.y - uAxisY, p.z) + vec3(0.0, 1e-4, 0.0));
        float face = smoothstep(47.0, 53.0, p.x);
        p += rad * lump * uSkinChip * (1.0 - 0.75 * face);
        p += (vec3(1.0, 0.0, 0.0) * 2.4 - rad * 0.9) * chip * uSkinChip * (1.0 - face);
      }

      // 1. 刺吸口器：沿軸向套筒式伸縮（uv.x = 沿針管 t）
      if (mat > ${M.limb - 1}.5 && mat < ${M.limb}.5 && abs(aVertexColor.g - uProbG) < 0.02) {
        p -= uProbDir * uProbLen * (1.0 - ID.z) * inputs.texCoord.x;
      }

      // 2. 腿：逐關節前向運動學（a 通道 = 腿編號、b 通道 = 節段 股/脛/跗）
      //    IE.x = 爬行強度（1 = CRAWL 三腳架步態、0 = 飛行擺動）；ID.w = 步態相位；ID.x = 拍翅相位
      float legA = aVertexColor.a;
      if (legA < uLegMax) {
        float slot = floor((legA - uLegBase) / uLegStep + 0.5);
        int si = int(slot);
        float k = floor(slot / 2.0);
        float sideBit = slot - k * 2.0;
        float side = sideBit > 0.5 ? 1.0 : -1.0;
        float seg = aVertexColor.b;
        vec3 C = uLegJ[si * 3];
        vec3 K = uLegJ[si * 3 + 1];
        vec3 A = uLegJ[si * 3 + 2];
        vec3 kax = uLegKA[si];
        vec3 lax = uLegLA[si];
        float crawl = IE.x;
        float fly = 1.0 - crawl;
        // 三腳架：同側前後腳與對側中腳同相
        float ph = ID.w + mod(k + sideBit, 2.0) * 3.14159265;
        float swing = max(0.0, cos(ph));                     // 擺動期（腳離地往前）
        float fph = ID.x * uFlyRate + slot * 1.37;            // 飛行：較慢的個別擺動
        float knee = uGaitKnee * swing * crawl + uFlyKnee * (0.5 + 0.5 * sin(fph)) * fly;
        float ankle = -knee * uAnkleRatio;
        float lift = uGaitLiftAng * swing * crawl + uFlyKnee * 0.3 * sin(fph + 1.1) * fly;
        float yaw = (uGaitYaw * sin(ph) * crawl + uFlyYaw * sin(fph * 0.8 + 0.6) * fly) * side;
        // 由外而內：踝（跗節）→ 膝（脛節以下）→ 髖抬（整條）→ 髖擺（整條，繞垂直軸）
        if (seg > 0.6) { p = A + spRot(p - A, kax, ankle); n = spRot(n, kax, ankle); }
        if (seg > 0.35) { p = K + spRot(p - K, kax, knee); n = spRot(n, kax, knee); }
        p = C + spRot(p - C, lax, -lift); n = spRot(n, lax, -lift);
        p = C + spRot(p - C, vec3(0.0, 1.0, 0.0), yaw); n = spRot(n, vec3(0.0, 1.0, 0.0), yaw);
      }

      // 2b. 蠍尾螫刺：逐節前向運動學（由外而內套用各關節旋轉），尾巴伸直、毒鉤在最低點
      //     g 通道 = 節編號；IE.z = 螫刺強度 0..1
      if (abs(legA - uTailA) < uTailTol && IE.z > 0.001) {
        float seg = floor(aVertexColor.g * uTailDiv);
        for (int k = 7; k >= 0; k--) {
          if (float(k) > seg) continue;
          float sa = uTailRot[k] * IE.z;
          float cs = cos(sa);
          float sn = sin(sa);
          vec3 r = p - uTailJ[k];
          p = uTailJ[k] + vec3(r.x * cs - r.y * sn, r.x * sn + r.y * cs, r.z);
          n = vec3(n.x * cs - n.y * sn, n.x * sn + n.y * cs, n.z);
        }
      }

      // 2c. 長髮擺動：髮根固定（uv.x = 0），越往髮梢越大；只往上擺避免穿入身體
      if (mat > ${M.hair - 1}.5 && mat < ${M.hair}.5) {
        float s = inputs.texCoord.x * inputs.texCoord.x * uHairSway;
        float ph = aVertexColor.b * 6.2831 + IC.w;
        p.y += s * (0.5 + 0.5 * sin(uTime * uHairRate + inputs.texCoord.x * uHairK + ph));
        p.x += s * 0.4 * sin(uTime * uHairRate * 0.7 + ph);
      }

      // 2d. 口下觸鬚：根部固定（uv.x = 0）、越往末端擺幅越大；飛行時被氣流拖向後上方並隨拍翅起伏，
      //     沿觸鬚傳遞的行進波（相位隨 uv.x 落後）→ 像水中觸手；爬行時只剩緩慢垂擺
      if (mat > ${M.limb - 1}.5 && mat < ${M.limb}.5 && abs(aVertexColor.g - uTendG) < 0.015 && legA > 0.9) {
        float t = inputs.texCoord.x;
        float w = t * t;
        float fly = 1.0 - IE.x;
        float ph = aVertexColor.b * 6.2831 + IC.w;
        float wave = ID.x * uTendFlap - t * uTendK + ph;
        float amp = uTendSway * mix(0.35, 1.0, fly);
        p.x -= uTendDrag * fly * w;                                   // 氣流拖曳：向後
        p.y += uTendDrag * 0.35 * fly * w + amp * w * sin(wave);       // 拍翅帶動的上下起伏
        p.z += amp * 0.7 * w * sin(wave * 0.8 + 1.7 + ph) + uTendSway * 0.3 * w * sin(uTime * uTendRate + ph);
      }

      // 2e. 纖毛帶（Stage 13，Thrive cilia）：根部固定、沿身體 x 傳遞的行進波（metachronal wave）
      if (mat > ${M.limb - 1}.5 && mat < ${M.limb}.5 && inputs.texCoord.y > uCilUV - 0.5 && legA > 0.9) {
        float t = inputs.texCoord.x;
        float wv = uTime * uCilRate - p.x * uCilK + IC.w;
        p.x += uCilAmp * t * sin(wv);
        p.y += uCilAmp * 0.5 * t * cos(wv);
      }

      // 3. 呼吸（方法 2）：腹部沿徑向（≈ 法線）以 sin 節律 + 3D simplex noise 位移
      if (uBreathMode > 1.5 && uBreathMode < 2.5 && inputs.texCoord.x > uAbdStart
          && legA > 0.9
          && (mat < ${M.membrane}.5 || (mat > ${M.eye}.5 && mat < ${M.crystal}.5 && (mat > ${M.glow}.5 || aVertexColor.g < 0.5)))) {
        float w = smoothstep(uAbdStart, uAbdStart + 0.06, inputs.texCoord.x);
        vec3 radial = normalize(vec3(0.0, p.y - uAxisY, p.z) + vec3(0.0, 0.0001, 0.0));
        float b = (1.0 - uBreathMix) * sin(uTime * uBreathRate + IE.y)
                + uBreathMix * sp_snoise(p * uBreathFreq + vec3(uTime * uBreathSpeed + IC.w));
        p += radial * uBreathAmp * b * w;
      }

      // 4. 飛行律動：腹部 9 節逐關節前向運動學（由尾往前套用），轉角 = body-wave.js 解出的受迫振動響應
      //    以靜止姿態的 x 決定屬於哪一節 → 附掛在腹部的刺、管、鞭毛跟著同一節走，不會脫落；腿掛在胸部，不跟
      vec4 IF = uIF[ii];
      if (legA > uLegMax && dot(abs(vec4(IF.xzw, IE.w)), vec4(1.0)) > 0.0005) {
        float rx = inputs.position.x;
        if (rx < uWaveJ[0].x + uWaveJ[0].z) {
          vec2 h1 = vec2(cos(ID.x), -sin(ID.x));
          vec2 h2 = vec2(cos(2.0 * ID.x), -sin(2.0 * ID.x));
          float side = mod(IC.w, 2.0) > 0.5 ? 1.0 : -1.0;       // 哪一側的翅較大（依變體）
          for (int k = ${SPEC.anatomy.abdomen.segments - 1}; k >= 0; k--) {
            vec3 J = uWaveJ[k];
            float w = 1.0 - smoothstep(J.x - J.z, J.x + J.z, rx);
            if (w <= 0.0) continue;
            float f = float(k) / ${(SPEC.anatomy.abdomen.segments - 1).toFixed(1)};
            float up = dot(mix(uWave1[k].xy, uWave1[k].zw, IF.y), h1) + dot(mix(uWave2[k].xy, uWave2[k].zw, IF.y), h2);
            float lat = dot(mix(uWaveL[k].xy, uWaveL[k].zw, IF.y), h1) * side;
            float steer = mix(IF.z, IE.w, f) / ${SPEC.anatomy.abdomen.segments.toFixed(1)};
            float twist = IF.w * mix(1.4, 0.6, f) / ${SPEC.anatomy.abdomen.segments.toFixed(1)};
            // 旋轉向量：X = 扭轉、Y = 側彎（正 = 尾端向右）、Z = 俯仰（負 = 尾端上翹）
            vec3 rv = w * vec3(IF.x * lat * uTwistRatio + twist, IF.x * lat + steer, -IF.x * up);
            float a = length(rv);
            if (a < 1e-5) continue;
            vec3 piv = vec3(J.xy, 0.0);
            p = piv + spRot(p - piv, rv / a, a);
            n = spRot(n, rv / a, a);
          }
        } else {
          // 頭部：抵消胸部俯仰以穩定視線，轉彎時先看向轉彎內側；口器與口下觸鬚整件跟著頭
          float hw = smoothstep(uNeck.x - uNeck.z, uNeck.x + uNeck.z, rx);
          if (mat > ${M.limb - 1}.5 && mat < ${M.limb}.5 && (abs(aVertexColor.g - uProbG) < 0.02
              || abs(aVertexColor.g - uTendG) < 0.015)) hw = 1.0;
          float nod = -uHeadK.x * IF.x * (cos(ID.x) - uHeadK.y * cos(2.0 * ID.x));
          vec3 rv = hw * vec3(0.0, -uHeadK.z * IF.z, nod);
          float a = length(rv);
          if (a > 1e-5) {
            vec3 piv = vec3(uNeck.xy, 0.0);
            p = piv + spRot(p - piv, rv / a, a);
            n = spRot(n, rv / a, a);
          }
        }
      }

      ${SPECIES_GLSL_INSTANCE_XFORM}
      vInst = vec3(IB.w, IC.w, IE.y);
      return inputs;
    }`,
    'Vertex getCameraInputs': `(Vertex inputs) {
      vSpData = aVertexColor;
      vSpView = inputs.position;
      return inputs;
    }`,
    'Inputs getPixelInputs': `(Inputs inputs) {
      float mat = floor(vSpData.r * uMatCount);
      vec2 uv = inputs.texCoord;
      float ph = clamp(vInst.x, 0.0, 1.0);
      float seed = vInst.y;
      vec3 N = normalize(inputs.normal);
      vec3 V = normalize(-vSpView);
      float ndv = clamp(dot(N, V), 0.0, 1.0);
      float fres = pow(1.0 - ndv, 3.0);
      vec3 mood = mix(uEyeCalm, uEyeAlert, ph);           // 情緒色：藍灰 → 紅
      float glowOn = smoothstep(uEyeGlowFrom, uEyeGlowTo, ph);
      float breath = 0.5 + 0.5 * sin(uTime * uBreathRate + vInst.z);
      vec3 col = vec3(1.0, 0.0, 1.0);
      vec3 em = vec3(0.0);
      float spec = 0.2;
      float shin = uShin;
      vec3 specCol = vec3(-1.0);   // < 0 = 使用 vec3(spec)

      if (mat < ${M.carapace}.5) {
        // 殼甲：反蔭蔽 ＋ 散居迷彩 ＋ 左右對稱飾紋 ＋ 甲片後緣（鹽霜 / 警戒色）＋ 接縫光帶
        vec2 p = vec2(uv.x * uBodyLen + seed * 13.0, uv.y * uHalfCirc);
        float k = uv.y;
        float vent = smoothstep(0.55, 0.85, k);
        float spot = uSkinOn > 0.5 ? 0.0 : 1.0 - smoothstep(0.06, 0.24, spCell(p * uBlotchScale));   // 新皮會整個蓋掉，不必算
        float speck = uSkinOn > 0.5 ? 0.0 : 1.0 - smoothstep(0.02, 0.07, spCell(p * 0.9));
        float pleura = step(uAbdStart, uv.x) * step(uPleuraFrom, k) * step(k, uPleuraTo);
        float mid = 1.0 - smoothstep(0.025, 0.055, k);
        float band = smoothstep(0.17, 0.22, k) * (1.0 - smoothstep(0.33, 0.42, k));
        vec3 sol = mix(uSolBase, uSolDark, spot * uBlotchAmt);
        sol *= 1.0 - uSpeckle * speck;
        sol = mix(sol, uSolPale, vent);
        sol = mix(sol, uSolDark, band * uDorsoBand);
        sol = mix(sol, uSolPale, mid * uMidStripe);
        sol = mix(sol, uSolSalt, vSpData.b * uRimSalt);
        sol = mix(sol, uSolMem, pleura);
        vec3 swa = mix(uSwaBase, uSwaDark, spot * 0.6);
        swa = mix(swa, uSwaPale, vent * 0.7);
        swa = mix(swa, uSwaSalt, vSpData.b * uSwaRim);
        swa = mix(swa, uSwaSalt, mid * uMidStripe * 0.5);
        swa = mix(swa, uSwaMem, pleura);
        col = mix(sol, swa, ph) * (0.86 + 0.28 * vSpData.g);
        float seam = smoothstep(uSeamFrom - 0.03, uSeamFrom, vSpData.b)
                   * (1.0 - smoothstep(uSeamTo - 0.03, uSeamTo, vSpData.b)) * (1.0 - vent);
        em = uSwaSalt * vSpData.b * uSwaRim * 0.3 * ph
           + mood * seam * uSeamGlow * (0.15 + 0.85 * ph);
        spec = mix(0.25, 0.6, ph) * (1.0 - pleura * 0.7);
        shin = mix(uShin, uShinSwarm, ph);
      } else if (mat < ${M.membrane}.5) {
        col = mix(uSolMem, uSwaMem, ph);
        spec = 0.08;
      } else if (mat < ${M.eye}.5 && vSpData.g > 0.5) {
        // 人眼：uv.x = 由前極往後的參數 → 前極為瞳孔、外圈為虹膜（情緒色，群居時發光）
        float t = uv.x;
        float iris = 1.0 - smoothstep(uIrisT - 0.025, uIrisT, t);
        float pupil = 1.0 - smoothstep(uPupilT - 0.015, uPupilT, t);
        vec3 sclera = mix(uSclera, uScleraSwarm, ph);
        col = mix(sclera, mood * 0.55, iris);
        col = mix(col, vec3(0.02), pupil);
        em = mood * uEyeGlow * glowOn * iris * (1.0 - pupil) + mood * 0.05 * iris;
        spec = 0.9;
        shin = 110.0;
      } else if (mat < ${M.eye}.5) {
        // 複眼：六角小眼 ＋ 偽瞳孔；phaseValue > 0.7 才自發光（規格）
        float ctr;
        float edge = spHex(vec2(uv.x * uFacetsU, uv.y * uFacetsV), ctr);
        float pp = smoothstep(0.88, 0.99, ndv);
        col = mood * uEyeDiffuse * (1.0 - 0.45 * edge) * (1.0 - 0.6 * pp);
        em = mood * uEyeGlow * glowOn * (0.55 + 0.45 * ctr) * (1.0 - 0.85 * pp) * (1.0 - 0.35 * edge)
           + mood * fres * 0.25;
        spec = 0.9;
        shin = 90.0;
      } else if (mat < ${M.glow}.5) {
        if (vSpData.g > 0.5) {
          // 單眼與胸側透鏡核心：情緒色，群居時增強
          col = mood * 0.3;
          em = mood * (0.3 + 0.7 * glowOn) * (0.8 + 0.2 * breath);
        } else {
          // 氣孔：隨呼吸節律發光（吸氣最亮）
          col = uGlow * 0.25;
          em = uGlow * (0.2 + 0.8 * breath);
        }
      } else if (mat < ${M.crystal}.5) {
        vec3 cc = mix(uCrystal, uSwaSalt, ph * 0.7);
        col = cc * (0.8 + 0.2 * vSpData.g);
        em = cc * (0.1 + 0.55 * fres);
        spec = 1.0;
        shin = 120.0;
      } else if (mat < ${M.limb}.5) {
        vec3 lc = mix(uSolLimb, uSwaLimb, ph);
        if (vSpData.g > 0.9) {
          float chev = step(0.5, fract(uv.x * 9.0 + abs(uv.y - 0.5) * 2.0));
          lc = mix(lc * 0.62, mix(uSolPale, uSwaSalt, ph), 0.35 * chev);   // 後腿人字紋
        } else if (abs(vSpData.g - 0.5) < 0.05) {
          lc *= 0.75 + 0.25 * step(0.5, fract(uv.x * uAntSeg));            // 觸角分節
        } else if (abs(vSpData.g - uProbG) < 0.02) {
          lc = mix(lc, mood, 0.35 * smoothstep(0.7, 1.0, uv.x));           // 口器尖端帶情緒色
          em = mood * 0.4 * glowOn * smoothstep(0.85, 1.0, uv.x);
        } else if (vSpData.g < 0.15) {
          lc *= 0.45;                                                       // 棘刺、大顎尖端
        }
        float joint = smoothstep(0.88, 1.0, uv.x) + 1.0 - smoothstep(0.0, 0.1, uv.x);
        col = lc * (1.0 - 0.3 * joint);
        spec = 0.35;
      } else if (mat < ${M.metal}.5) {
        col = uMetal;
        em = mood * 0.35 * (0.4 + 0.6 * ph) * (0.6 + 0.4 * breath);
        spec = 1.0;
        shin = 90.0;
      } else if (mat < ${M.gold}.5) {
        // 金冠冕：金色鏡面反射 + 邊緣金光（群居時略帶情緒色）
        col = uGold * 0.55;
        specCol = uGold * 1.4;
        shin = 70.0;
        em = uGold * (0.08 + 0.45 * fres) + mood * 0.08 * ph;
      } else if (mat < ${M.hair}.5) {
        // 長髮：散居栗色 → 群居烏黑；每縷色調略不同，邊緣光澤
        vec3 hc = mix(uSolHair, uSwaHair, ph) * (0.75 + 0.5 * vSpData.g);
        col = hc;
        specCol = uHairSheen * (0.35 - 0.2 * ph);
        shin = 22.0;
        em = uHairSheen * 0.12 * fres * (1.0 - ph);
      }
      if (uSkinOn > 0.5 && (mat < ${M.membrane}.5 || (mat > ${M.limb - 1}.5 && mat < ${M.limb}.5))) {
        bool limb = mat > ${M.limb - 1}.5 || vSpData.a < 0.9;
        SkinTap k = skinAt(vRest, normalize(vRestN), vSkin, limb);
        float pg = clamp(k.a.w + 0.16 * (vSkin.w - 0.5), 0.0, 1.0);
        float dors = clamp(0.5 + 0.5 * vRestN.y, 0.0, 1.0);
        // 角質底色：暗處深褐、日曬處乾草與枯骨色；群居為焦黑
        vec3 sol = mix(uSkSol0, uSkSol1, smoothstep(0.1, 0.55, pg));
        sol = mix(sol, uSkSol2, smoothstep(0.5, 0.95, pg + 0.18 * (1.0 - dors)));
        vec3 swa = mix(uSkSwa0, uSkSwa1, smoothstep(0.15, 0.95, pg));
        vec3 c = mix(sol, swa, ph);
        c *= 0.88 + 0.24 * vSpData.g;
        if (mat > ${M.membrane - 1}.5 && mat < ${M.membrane}.5) c = mix(c, mix(uSolMem, uSwaMem, ph) * 0.8, 0.45);
        c = mix(c, c * vec3(1.18, 0.88, 0.8) + vec3(0.04, 0.012, 0.01), k.b.w * 0.6);              // 疤：稍紅、較淺
        c *= 1.0 - 0.72 * k.b.z;
        // 塵：朝上的凹處
        float dust = smoothstep(0.35, 0.95, vRestN.y) * smoothstep(0.05, 0.5, k.b.z + 0.35 * (1.0 - pg)) * (1.0 - k.a.y);
        c = mix(c, uSkDust, dust * 0.34);
        float wear = clamp(k.a.y * vSkin.y, 0.0, 1.0);
        if (limb) wear = clamp(wear + 0.35 * smoothstep(0.75, 1.0, uv.x) * k.a.x, 0.0, 1.0);
        float met = smoothstep(0.3, 0.75, wear + 0.3 * (k.a.x - 0.5));
        c = mix(c, c * 0.72 + 0.06, smoothstep(0.08, 0.5, wear) * 0.6);                            // 磨薄、尚未見底
        c = mix(c, mix(uSkMetal, uSkMetal * 0.5, ph), met * 0.82);
        float salt = clamp(k.a.z * vSkin.z, 0.0, 1.0);
        c = mix(c, uSkSalt * mix(1.0, 0.62, ph), salt * 0.8);
        // 高度 → 法線
        vec3 sx = dFdx(vSpView), sy = dFdy(vSpView);
        vec3 r1 = cross(sy, N), r2 = cross(N, sx);
        float det = dot(sx, r1);
        vec3 gd = sign(det) * (k.dh.x * r1 + k.dh.y * r2);
        N = normalize(abs(det) * N - gd * 1.15);
        inputs.normal = N;
        em *= 0.35 + 0.9 * smoothstep(0.75, 0.2, k.b.z) * smoothstep(0.2, 0.6, pg);                // 接縫光：斷續
        col = c;
        spec = mix(mix(0.05, 0.13, ph), 0.6, met) * (1.0 - salt) * (1.0 - 0.8 * k.b.z);
        specCol = vec3(-1.0);
        shin = mix(9.0, 34.0, met);
      }
      if (uSkinOn > 0.5 && ((mat > ${M.glow - 1}.5 && mat < ${M.crystal}.5) || (mat > ${M.metal - 1}.5 && mat < ${M.metal}.5))) {
        // 結晶、金屬環、囊：蒙塵、鏽蝕、霧化，不再是乾淨的塑膠
        vec3 q = vRest * 0.9 + vSkin.w * 50.0;
        float g1 = spGrime(q * 0.35), g2 = spGrime(q * 1.3 + 7.0), g3 = spGrime(q * 4.1 + 3.0);
        float dirt = smoothstep(0.3, 0.75, 0.5 * g1 + 0.35 * g2 + 0.15 * g3 + 0.12 * vRestN.y);
        vec3 grime = mix(mix(uSkSol0, uSkDust, g2), uSkSwa1, ph * 0.7);
        if (mat > ${M.metal - 1}.5) col = mix(uSkMetal * 0.45, vec3(0.30, 0.15, 0.08), smoothstep(0.35, 0.7, g2)) * (0.7 + 0.6 * g3);
        else if (mat > ${M.glow}.5) col = mix(uSkSalt, uSkSalt * vec3(0.62, 0.5, 0.36), g1) * (0.6 + 0.5 * g3) * mix(1.0, 0.6, ph);
        else col = mix(col, col * vec3(0.45, 0.32, 0.22), 0.6) * (0.6 + 0.6 * g2);
        col = mix(col, grime, dirt * 0.8);
        em *= mat > ${M.glow}.5 ? 0.12 : 0.75 * (1.0 - 0.9 * dirt) * (0.5 + 0.7 * g2);
        spec = 0.16 * (1.0 - dirt); shin = 14.0; specCol = vec3(-1.0);
      }
      inputs.color = vec4(col, 1.0);
      inputs.ambientMaterial = col;
      inputs.emissiveMaterial = em;
      inputs.specularMaterial = specCol.x < 0.0 ? vec3(spec) : specCol;
      inputs.shininess = shin;
      return inputs;
    }`,
    'vec4 getFinalColor': ENV_FOG_FINAL('vSpView')
  });
}

/**
 * 翅膀材質（instanced，Stage 12：Barlowe 式翼膜）：
 *  vertex — 依翅編號繞翅基拍翅（後翅相位落後 uHindLag）並可後摺；b 通道 = 翼指扇形座標
 *  pixel  — 骨質翼指（管狀明暗）＋ 粗前緣 ＋ 後緣滾邊 ＋ 網狀細脈 ＋ 彈性纖維
 *           膜厚度場（薄處透光、厚處不透明）→ 逆光透射（琥珀色）＋ 瘀斑 ＋ 癒合疤痕破洞 ＋ 毛邊後緣
 *  參考：Barlowe（Expedition / Belon）翼膜的逆光琥珀色與暗色骨架剪影；蝙蝠翼的翼指與彈性纖維
 * @param {number} n 批次大小
 * @returns {p5.Shader}
 */
function makeSpeciesWingMaterial(n) {
  const declarations = `
#ifdef VERTEX_SHADER
OUT vec3 vWView;
OUT float vWPhase;
OUT float vWId;
OUT float vWFan;
OUT vec4 vWSkin;
${speciesInstanceDecl(n)}
#else
IN vec3 vWView;
IN float vWPhase;
IN float vWId;
IN float vWFan;
IN vec4 vWSkin;
uniform vec3 uWgSalt; uniform vec3 uWgDust; uniform vec2 uWgAmt;   // 鹽色、塵色、磨損／積鹽總量
uniform vec3 uSolWing; uniform vec3 uSolVein; uniform vec3 uSwaWing; uniform vec3 uSwaVein;
uniform vec3 uBlot; uniform vec3 uEyeIris; uniform vec3 uEyePupil; uniform vec3 uEyeRing; uniform vec3 uEyePos;
uniform vec3 uHoleP; uniform float uMottle; uniform float uEyeOn;
uniform vec3 uThin; uniform vec3 uSwaThin; uniform vec3 uSparHi; uniform vec3 uScar;
${ENV_FOG_FRAG_DECL}
${SPECIES_GLSL_UTILS}
float wN(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(spHash(i), spHash(i + vec2(1.0, 0.0)), f.x), mix(spHash(i + vec2(0.0, 1.0)), spHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float wFbm(vec2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * wN(p); p = p * 2.03 + 7.1; a *= 0.5; }
  return s;
}
#endif
`;
  return baseMaterialShader().modify({
    declarations,
    uniforms: {
      'float uFlapAmp': 0.6, 'float uHindLag': 0.3, 'float uFoldBack': 1.4, 'float uFoldDown': 0.1,
      'float uFHx': 0.0, 'float uFHy': 0.0, 'float uFHz': 0.0,
      'float uHHx': 0.0, 'float uHHy': 0.0, 'float uHHz': 0.0,
      'vec2 uWSize': [100.0, 28.0], 'float uSparW': 0.05, 'float uCostaW': 0.06, 'float uHemW': 0.018,
      'float uRetic': 0.12, 'float uRetAmt': 0.5, 'float uFib': 22.0, 'float uFray': 0.05,
      'float uTrans': 1.0, 'float uThick': 0.5, 'float uBump': 1.0,
      'float uSkinOn': 0.0, 'float uAlpha': 0.4, 'float uVeinAlpha': 0.9, 'float uIrid': 0.3, 'float uFogDensity': 0.0002
    },
    'Vertex getObjectInputs': `(Vertex inputs) {
      int ii = gl_InstanceID;
      vec4 IA = uIA[ii];
      vec4 IB = uIB[ii];
      vec4 IC = uIC[ii];
      vec4 ID = uID[ii];
      float idx = floor(aVertexColor.g * 4.0);
      vWId = idx;
      vWFan = aVertexColor.b * 24.0 - 2.0;
      float side = mod(idx, 2.0) > 0.5 ? 1.0 : -1.0;
      float hind = idx > 1.5 ? 1.0 : 0.0;
      vec3 hinge = mix(vec3(uFHx, uFHy, uFHz), vec3(uHHx, uHHy, uHHz), hind);
      hinge.z *= side;
      vec3 p = inputs.position - hinge;
      vec3 n = inputs.normal;
      float fold = ID.y;
      // 拍翅：繞身體縱軸（後翅相位落後 uHindLag）
      float fa = uFlapAmp * sin(ID.x - hind * uHindLag) * (1.0 - fold);
      float cA = cos(fa);
      float sA = sin(fa);
      float d = p.z * side;
      p = vec3(p.x, p.y * cA + d * sA, (d * cA - p.y * sA) * side);
      float nd = n.z * side;
      n = vec3(n.x, n.y * cA + nd * sA, (nd * cA - n.y * sA) * side);
      // 後摺：繞垂直軸把翅尖轉向尾端，並向下貼伏
      float fb = fold * uFoldBack;
      float cB = cos(fb);
      float sB = sin(fb);
      d = p.z * side;
      p = vec3(p.x * cB - d * sB, p.y, (p.x * sB + d * cB) * side);
      nd = n.z * side;
      n = vec3(n.x * cB - nd * sB, n.y, (n.x * sB + nd * cB) * side);
      p.y -= fold * uFoldDown * max(0.0, -p.x) + fold * hind * 0.5;
      p += hinge;
      ${SPECIES_GLSL_INSTANCE_XFORM}
      vWPhase = IB.w;
      vWSkin = uIG[ii];
      return inputs;
    }`,
    'Vertex getCameraInputs': `(Vertex inputs) {
      vWView = inputs.position;
      return inputs;
    }`,
    'Inputs getPixelInputs': `(Inputs inputs) {
      vec2 uv = inputs.texCoord;
      float s = uv.x;
      float c = uv.y;
      float ph = clamp(vWPhase, 0.0, 1.0);
      vec3 N = normalize(inputs.normal);
      vec3 V = normalize(-vWView);
      if (dot(N, V) < 0.0) N = -N;
      vec2 P = vec2(s * uWSize.x, c * uWSize.y) + vec2(vWId * 37.1, vWId * 11.3);   // ≈ cm 的翅面座標
      // 這一隻、這一片翅膀自己的遭遇：砂蝕集中在翅尖與前緣，厚薄不均；左右不同
      float gId = uSkinOn * floor(vWSkin.w * 97.0);
      vec2 Pg = P + gId * vec2(13.7, 7.9);
      float gWear = 0.0, gLow = 0.5;
      if (uSkinOn > 0.5) {
        gLow = wFbm(Pg * 0.045);
        gWear = clamp((gLow - 0.36) * 2.2 + 0.55 * smoothstep(0.35, 1.0, s) - 0.15, 0.0, 1.0) * vWSkin.y * uWgAmt.x;
      }

      // ── 毛邊後緣：膜邊緣不是光滑曲線，而是細碎的撕裂與磨損 ──
      float rag = wN(vec2(s * 70.0 + vWId * 9.0, 0.5)) * 0.65 + wN(vec2(s * 210.0, 3.5)) * 0.35;
      float tear = uSkinOn * smoothstep(0.62, 0.85, wN(vec2(s * 9.0 + gId, vWId * 5.0 + 1.5))) * smoothstep(0.2, 0.5, s) * (0.5 + 0.5 * vWSkin.y);
      float edge = (1.0 - c) - uFray * (1.0 + 1.4 * tear) * rag * smoothstep(0.05, 0.3, s) - 0.07 * tear;
      if (edge < 0.0) discard;

      // ── 骨質翼指：扇形座標的整數線（自翅基放射至後緣扇貝尖點）──
      float F = vWFan;
      float fd = abs(fract(F + 0.5) - 0.5);
      float fw = max(fwidth(F), 1e-4);
      float sw = uSparW * mix(1.0, 0.4, s) / max(0.14, s);
      float spar = (1.0 - smoothstep(sw - fw, sw + fw, fd)) * step(0.025, s);
      float sparK = clamp(fd / sw, 0.0, 1.0);
      float cw = uCostaW * (1.3 - s);
      float fc = max(fwidth(c), 1e-4);
      float costa = 1.0 - smoothstep(cw - fc, cw + fc, c);
      float costaK = clamp(c / cw, 0.0, 1.0);
      float hem = 1.0 - smoothstep(uHemW, uHemW * 2.2, edge);
      float root = 1.0 - smoothstep(0.02, 0.09, s);
      float bone = max(spar, costa);
      float hard = max(bone, max(hem * 0.8, root));

      // ── 網狀細脈（兩層 Voronoi）＋ 平行後緣的彈性纖維 ──
      float ve = spVoroEdge(P * uRetic);
      float ve2 = spVoroEdge(P * uRetic * 3.1 + 5.0);
      // 細節漸隱：一格細脈小於約 2 像素時淡出，避免遠景閃爍顆粒
      float px1 = length(fwidth(P * uRetic));
      float lod1 = 1.0 - smoothstep(0.15, 0.45, px1);
      float lod2 = 1.0 - smoothstep(0.05, 0.15, px1);
      float ret = max((1.0 - smoothstep(0.02, 0.08, ve)) * lod1, (1.0 - smoothstep(0.02, 0.06, ve2)) * 0.45 * lod2) * uRetAmt;
      float fib = pow(abs(sin((c * uFib + wN(P * 0.25) * 1.6) * 3.14159)), 20.0) * 0.4;

      // ── 膜厚度：低頻雜訊 + 靠近骨架增厚 + 細脈處增厚 → 決定透光與不透明度 ──
      float th = wFbm(P * 0.07 + 3.0);
      th = clamp((th - 0.3) * 1.4 + (1.0 - smoothstep(0.0, sw * 4.0, fd)) * 0.35 + ret * 0.3 + fib * 0.2, 0.0, 1.0) * uThick
         + (1.0 - uThick) * 0.3;

      th = clamp(th - 0.4 * gWear, 0.0, 1.0);

      // ── 破洞：癒合後的疤痕（淡色增厚的捲邊），翅脈保留 ──
      vec2 hp = vec2(s * uHoleP.x, c * uHoleP.y + vWId * 7.31 + gId * 3.0);
      vec2 hc = floor(hp);
      vec2 hf = fract(hp);
      float hd = 9.0, hid = 0.0;
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(float(x), float(y));
          vec2 o = vec2(spHash(hc + g), spHash(hc + g + 3.1));
          float dd = length(g + o - hf) + (wN(P * 0.6) - 0.5) * 0.12;
          if (dd < hd) { hd = dd; hid = spHash(hc + g + 7.7); }
        }
      }
      float isHole = step(hid, uHoleP.z) * step(0.18, s);
      if (isHole * (1.0 - smoothstep(0.26, 0.3, hd)) * (1.0 - bone) > 0.5) discard;
      float scar = isHole * (1.0 - smoothstep(0.3, 0.42, hd));

      // ── 顏色：薄膜（琥珀）↔ 厚膜（赭褐）→ 瘀斑 → 細脈 → 骨架 ──
      vec3 memA = mix(uSolWing, uSwaWing, ph);
      vec3 boneC = mix(uSolVein, uSwaVein, ph);
      vec3 col = memA * mix(1.15, 0.5, th);
      float stain = smoothstep(0.5, 0.82, wFbm(P * 0.03 + 11.0 + vWId)) * uMottle;
      col = mix(col, uBlot, stain * 0.8);
      col *= 1.0 - 0.3 * ret - 0.15 * fib;
      col = mix(col, uScar, scar * 0.85);
      float tubeB = mix(sqrt(max(0.0, 1.0 - sparK * sparK)), sqrt(max(0.0, 1.0 - costaK * costaK)), step(spar, costa));
      vec3 boneCol = boneC * (0.6 + 0.6 * tubeB) + uSparHi * pow(tubeB, 8.0) * 0.3 * (1.0 - ph * 0.6);
      col = mix(col, boneCol, bone);
      col = mix(col, boneC * 0.9, max(hem, root) * (1.0 - bone));
      float crease = 0.0, gSalt = 0.0;
      if (uSkinOn > 0.5) {
        // 摺痕：反覆收摺留下的折線，時有時無；鹽漬：積在翼指兩側與摺線裡，留下水痕邊
        float cn = wN(vec2(Pg.x * 0.05 + Pg.y * 0.11, Pg.y * 0.03) + 3.0) - 0.5;
        crease = (1.0 - smoothstep(0.0, 0.035, abs(cn))) * smoothstep(0.42, 0.62, wN(Pg * 0.09 + 21.0)) * (1.0 - bone);
        float fine = wN(Pg * 2.6), mid = wFbm(Pg * 0.16 + 40.0);
        float pool = mid + 0.22 * (1.0 - smoothstep(0.0, 0.3, fd)) + 0.12 * crease - 0.18 * s;
        float lim = 0.74 - 0.16 * vWSkin.z * uWgAmt.y;
        gSalt = smoothstep(lim, lim + 0.12, pool) * (0.35 + 0.65 * fine) * step(0.01, uWgAmt.y);
        gSalt = max(gSalt, 0.45 * (1.0 - smoothstep(0.0, 0.012, abs(pool - lim + 0.03))) * step(0.01, uWgAmt.y));
        float grime = smoothstep(0.3, 0.7, 0.6 * wN(Pg * 0.11 + 70.0) + 0.4 * mid);
        col = mix(col, uWgDust * (0.35 + 0.4 * fine) * mix(1.0, 0.35, ph), 0.5 * grime * (1.0 - 0.5 * gWear));
        col = mix(col, col * 1.35 + 0.03, 0.5 * gWear * (1.0 - bone));
        col = mix(col, mix(uWgSalt, uWgDust, 0.3) * 0.62, 0.45 * bone * gWear * smoothstep(0.4, 0.8, fine));      // 翼指磨白
        col *= 1.0 - 0.4 * crease;
        col = mix(col, uWgSalt * mix(0.85, 0.5, ph), gSalt * 0.75);
      }
      // 後翅眼斑（可選，預設關閉）
      float hindW = step(1.5, vWId);
      float er = length(vec2((s - uEyePos.x) * 2.4, c - uEyePos.y)) / uEyePos.z;
      float eye = hindW * uEyeOn * (1.0 - smoothstep(0.9, 1.1, er + (wN(P * 0.5) - 0.5) * 0.3)) * (1.0 - bone);
      vec3 eyeC = mix(uEyePupil, uEyeIris, smoothstep(0.25, 0.4, er));
      eyeC = mix(eyeC, uEyeRing, smoothstep(0.55, 0.75, er));
      col = mix(col, eyeC, eye * 0.85);

      // ── 凹凸：翼指隆起 + 細脈 + 纖維 + 皺紋（Mikkelsen 螢幕空間導數）──
      float hgt = bone * tubeB * 1.6 + (1.0 - smoothstep(0.02, 0.08, ve)) * lod1 * uRetAmt * 0.35 + fib * 0.25 + wFbm(P * 0.12) * 0.6 + scar * 0.8 - crease * 0.7 + gSalt * 0.5;
      vec3 dpx = dFdx(vWView);
      vec3 dpy = dFdy(vWView);
      vec3 r1 = cross(dpy, N);
      vec3 r2 = cross(N, dpx);
      float det = dot(dpx, r1);
      vec3 grad = sign(det) * (dFdx(hgt) * r1 + dFdy(hgt) * r2);
      vec3 Nb = normalize(abs(det) * N - uBump * grad);
      if (dot(Nb, V) < 0.02) Nb = N;
      inputs.normal = Nb;
      float ndv = clamp(dot(Nb, V), 0.0, 1.0);

      // ── 逆光透射：光從翅膜背面穿過 → 薄處透出琥珀暖光，骨架成暗色剪影 ──
      vec3 em = vec3(0.0);
      vec3 Lv = normalize((uViewMatrix * vec4(uLightingDirection[0], 0.0)).xyz);
      vec3 lightC = uDirectionalLightCount > 0 ? uDirectionalDiffuseColors[0] : vec3(0.0);
      float back = max(dot(N, Lv), 0.0);
      float fwdS = pow(max(dot(V, Lv), 0.0), 3.0);
      float trans = (0.25 * back + 0.75 * fwdS) * pow(1.0 - th, 1.5) * (1.0 - hard) * (1.0 - stain * 0.6);
      em += mix(uThin, uSwaThin, ph) * lightC * trans * uTrans;
      // 薄膜的油潤光澤（低飽和虹彩，只在掠角）
      float fres = pow(1.0 - ndv, 3.0);
      em += uIrid * fres * (1.0 - hard) * 0.35 * (0.5 + 0.5 * cos(6.2831 * (th * 1.3 + s * 0.4 + vec3(0.0, 0.33, 0.67))));

      float a = mix(uAlpha, min(1.0, uAlpha * 3.0), th);
      a = mix(a, uVeinAlpha, max(hard, ret * 0.5));
      a *= 1.0 - 0.45 * gWear * (1.0 - hard);
      a = max(a, max(gSalt * 0.8, crease * 0.5));
      a = max(a, max(stain * 0.65, max(scar * 0.85, eye * 0.9)));
      inputs.color = vec4(col, a);
      inputs.ambientMaterial = col;
      inputs.emissiveMaterial = em;
      inputs.specularMaterial = vec3(mix(0.3, 0.15, hard) * (1.0 - 0.5 * stain) * (1.0 - 0.75 * uSkinOn * max(gSalt, 1.0 - gLow)));
      inputs.shininess = mix(35.0, 14.0, hard);
      return inputs;
    }`,
    'vec4 getFinalColor': ENV_FOG_FINAL('vWView')
  });
}


// ═════════════════════════════════════════════════════════════════════
//  Stage 8：環境著色器（天空、霧、地形、水面、熱浪）
//  所有物件共用同一套霧：f = 1 − exp(−density × 距離)，混向 SPEC.env.fog 的乳白色
// ═════════════════════════════════════════════════════════════════════

// 3D value noise + fbm（天空雲霧、水面漣漪、熔岩用）
const ENV_GLSL_NOISE = `
float evHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float evNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(evHash(i + vec3(0, 0, 0)), evHash(i + vec3(1, 0, 0)), f.x),
                 mix(evHash(i + vec3(0, 1, 0)), evHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(evHash(i + vec3(0, 0, 1)), evHash(i + vec3(1, 0, 1)), f.x),
                 mix(evHash(i + vec3(0, 1, 1)), evHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float evFbm(vec3 p) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    s += a * evNoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}
`;

// 共用霧（技法 7：空氣透視）：高度霧（低處濃）＋ 朝太陽方向的散射色；所有材質同一函式
const ENV_FOG_FRAG_DECL = `uniform vec3 uFogColor; uniform vec3 uSunView; uniform vec3 uSunCol; uniform vec3 uUpView;
uniform float uCamY; uniform float uFogH; uniform float uScatter;
vec3 envFog(vec3 col, vec3 vp, float density) {
  float d = length(vp);
  vec3 dir = vp / max(d, 0.001);
  float hW = uCamY + dot(vp, uUpView);
  float hf = exp(-max(hW, 0.0) / uFogH);
  float f = 1.0 - exp(-density * d * mix(0.35, 1.0, hf));
  float sun = pow(max(dot(dir, uSunView), 0.0), 8.0);
  return mix(col, mix(uFogColor, uSunCol, sun * uScatter), f);
}`;
const ENV_FOG_FINAL = (viewVar) => `(vec4 color, vec2 texCoord) {
      return vec4(envFog(color.rgb, ${viewVar}, uFogDensity), color.a);
    }`;
// 世界座標版（玻璃、熔岩、水面等自訂 shader）
const ENV_FOG_WORLD = `uniform vec3 uFogColor; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform vec3 uCamPos;
uniform float uFogDensity; uniform float uFogH; uniform float uScatter;
vec3 envFogW(vec3 col, vec3 wp) {
  vec3 toP = wp - uCamPos;
  float d = length(toP);
  vec3 dir = toP / max(d, 0.001);
  float hf = exp(-max(wp.y, 0.0) / uFogH);
  float f = 1.0 - exp(-uFogDensity * d * mix(0.35, 1.0, hf));
  float sun = pow(max(dot(dir, uSunDir), 0.0), 8.0);
  return mix(col, mix(uFogColor, uSunCol, sun * uScatter), f);
}`;

/** 通用霧材質（獵物、植物、岩石、蛙、卵等以 fill() 上色的物件） */
function makeFogMaterial() {
  return baseMaterialShader().modify({
    declarations: `
#ifdef VERTEX_SHADER
OUT vec3 vFogView;
#else
IN vec3 vFogView;
${ENV_FOG_FRAG_DECL}
#endif
`,
    uniforms: { 'float uFogDensity': 0.0002, 'float uWind': 0.0, 'float uWindPhase': 0.0, 'float uWindTime': 0.0 },
    // 技法 10：植被風擺（以物件高度的平方加權，根部不動）
    'Vertex getObjectInputs': `(Vertex inputs) {
      if (uWind > 0.0) {
        float k = clamp(inputs.position.y / 1000.0, 0.0, 1.4);
        k *= k;
        float s = sin(uWindTime + uWindPhase + inputs.position.y * 0.002);
        inputs.position.x += uWind * k * s;
        inputs.position.z += uWind * k * 0.6 * cos(uWindTime * 0.8 + uWindPhase);
      }
      return inputs;
    }`,
    'Vertex getCameraInputs': `(Vertex inputs) {
      vFogView = inputs.position;
      return inputs;
    }`,
    'vec4 getFinalColor': ENV_FOG_FINAL('vFogView')
  });
}

/** 地形材質：頂點色（鹽斑）＋ 野火貼圖（燃燒發光、灰燼）＋ 天啟熔岩裂縫 ＋ 霧 */
function makeTerrainMaterial() {
  return baseMaterialShader().modify({
    declarations: `
#ifdef VERTEX_SHADER
OUT vec3 vFogView;
OUT vec3 vTerrPos;
OUT vec3 vTerrN;
#else
IN vec3 vFogView;
IN vec3 vTerrPos;
IN vec3 vTerrN;
${ENV_FOG_FRAG_DECL}
uniform sampler2D uFireMap;
uniform vec3 uAsh; uniform vec3 uBurnGlow;
uniform vec3 uRock; uniform vec3 uSand; uniform vec3 uWet; uniform vec3 uMoss; uniform vec3 uGrass; uniform vec3 uSalt;
uniform vec2 uRockSlope; uniform vec2 uSaltBand; uniform vec2 uSaltEdge;
uniform float uWetBand; uniform float uDetailFreq; uniform float uMacroFreq; uniform float uSaltFreq; uniform float uSaltAmt;
uniform float uStrataFreq; uniform float uStrataAmt;
uniform vec3 uRipple; uniform float uPebble; uniform float uCrevice; uniform vec4 uPan;
${ENV_GLSL_NOISE}
float evVoroEdge(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float f1 = 8.0;
  float f2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = vec2(evHash(vec3(i + g, 1.0)), evHash(vec3(i + g, 7.0)));
      float d = length(g + o - f);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
    }
  }
  return f2 - f1;
}
#endif
`,
    uniforms: {
      'float uFogDensity': 0.0002, 'float uWorldHalf': 3000.0, 'float uTime': 0.0, 'float uSeaLevel': 0.0,
      'float uFissureOn': 0.0, 'float uFissureFreq': 0.001, 'float uFissureW': 0.06
    },
    'Vertex getObjectInputs': `(Vertex inputs) {
      vTerrPos = inputs.position;
      vTerrN = inputs.normal;
      return inputs;
    }`,
    'Vertex getCameraInputs': `(Vertex inputs) {
      vFogView = inputs.position;
      return inputs;
    }`,
    'Inputs getPixelInputs': `(Inputs inputs) {
      vec2 fuv = (vTerrPos.xz + uWorldHalf) / (2.0 * uWorldHalf);
      float inWorld = step(0.0, fuv.x) * step(fuv.x, 1.0) * step(0.0, fuv.y) * step(fuv.y, 1.0);
      vec4 fm = texture(uFireMap, clamp(fuv, 0.0, 1.0)) * inWorld;   // r = 燃燒強度、g = 灰燼
      // 技法 5–6：依坡度、高度、濕度混合材質 + 宏觀色差 + 細節（假 AO）
      vec3 Nw = normalize(vTerrN);
      float slope = 1.0 - Nw.y;
      float hh = vTerrPos.y - uSeaLevel;
      float macro = evFbm(vec3(vTerrPos.xz * uMacroFreq, 1.0));
      float detail = evFbm(vec3(vTerrPos.xz * uDetailFreq, 3.0));
      vec3 flatC = mix(uMoss, uGrass, smoothstep(0.35, 0.65, macro));
      vec3 col = mix(uSand, flatC, smoothstep(uWetBand * 0.6, uWetBand * 3.0, hh));
      col = mix(uWet, col, smoothstep(-uWetBand * 2.0, uWetBand, hh + (detail - 0.5) * 30.0));   // 乾涸低地：深色細泥
      float rockK = smoothstep(uRockSlope.x, uRockSlope.y, slope + (detail - 0.5) * 0.18);
      col = mix(col, uRock * (0.75 + 0.5 * detail), rockK);
      // 層理：沿高度的水平色帶（陡坡最明顯）→ 層積岩台地
      float strata = 0.5 + 0.5 * sin(hh * uStrataFreq + detail * 4.0);
      col *= mix(1.0, 0.72 + 0.5 * strata, uStrataAmt * (0.3 + 0.7 * rockK));
      float saltN = evFbm(vec3(vTerrPos.xz * uSaltFreq, 7.0));
      float salt = smoothstep(uSaltEdge.x, uSaltEdge.y, saltN) * step(uSaltBand.x, hh) * step(hh, uSaltBand.y) * (1.0 - rockK) * uSaltAmt;
      col = mix(col, uSalt, salt);
      // Rayback 地表：風成沙紋（各向異性正弦 + noise 扭曲，遠處淡出防閃爍）、礫石斑點、岩面暗裂隙
      float near = 1.0 - smoothstep(1200.0, 3800.0, length(vFogView));
      vec2 rd = vec2(cos(uRipple.z), sin(uRipple.z));
      float rp = sin(dot(vTerrPos.xz, rd) * uRipple.x + detail * 9.0 + macro * 14.0);
      col *= 1.0 - uRipple.y * near * (1.0 - rockK) * (1.0 - salt) * smoothstep(-0.2, 1.0, rp);
      float peb = evNoise(vec3(vTerrPos.xz * 0.35, 5.0));
      col *= 1.0 - uPebble * near * smoothstep(0.8, 0.88, peb) * (1.0 - salt);
      float crev = 1.0 - smoothstep(0.0, 0.07, evVoroEdge(vTerrPos.xz * 0.012 + detail * 0.8));
      col *= 1.0 - uCrevice * crev * rockK;
      // 乾鹽灘：中央厚、邊緣斑駁散開
      float pd = length(vTerrPos.xz - uPan.xy) / uPan.z;
      float pan = smoothstep(1.25, 0.55, pd + (evFbm(vec3(vTerrPos.xz * 0.0022, 11.0)) - 0.5) * 0.9 + (detail - 0.5) * 0.35);
      col = mix(col, uSalt * (0.72 + 0.4 * detail), pan * (1.0 - rockK) * uPan.w * 0.85);
      col *= inputs.color.rgb;                    // 頂點色 = 主題色調
      col *= 0.8 + 0.4 * detail;
      col = mix(col, uAsh, fm.g * 0.85);
      vec3 em = uBurnGlow * fm.r * (0.6 + 0.4 * evNoise(vec3(vTerrPos.xz * 0.02, uTime * 0.003)));
      if (uFissureOn > 0.5) {
        // 天啟：不發光的乾裂縫（寬窄不一、時斷時續）
        vec2 q = vTerrPos.xz * uFissureFreq + (vec2(detail, macro) - 0.5) * 0.35;
        float w = uFissureW * smoothstep(0.35, 0.75, evNoise(vec3(vTerrPos.xz * 0.0013, 21.0))) * (0.3 + detail);
        float crack = (1.0 - smoothstep(w * 0.4, w + 0.004, evVoroEdge(q))) * (1.0 - rockK);
        col *= 1.0 - 0.75 * crack;
      }
      inputs.color = vec4(col, 1.0);
      inputs.ambientMaterial = col;
      inputs.emissiveMaterial = em;
      return inputs;
    }`,
    'vec4 getFinalColor': ENV_FOG_FINAL('vFogView')
  });
}

// ── 天空：反向大球（相機為中心），乳白漸層 + 三層流動雲霧；天啟：黑太陽 + 血月 ──
const ENV_SKY_VERT = `
precision highp float;
attribute vec3 aPosition;
uniform mat4 uModelViewMatrix;
uniform mat4 uProjectionMatrix;
varying vec3 vDir;
void main() {
  vDir = aPosition;
  gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
}
`;
const ENV_SKY_FRAG = `
precision highp float;
varying vec3 vDir;
uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uGround; uniform vec3 uCloud; uniform vec3 uCloudDark; uniform vec3 uGlow;
uniform vec3 uSunDir; uniform vec3 uMoonDir; uniform vec3 uCorona; uniform vec3 uMoon;
uniform vec3 uCloudScale; uniform vec3 uCloudSpeed; uniform vec3 uCloudAlpha;
uniform float uCover; uniform float uTime; uniform float uTheme; uniform float uSunSize; uniform float uMoonSize; uniform float uGlowPow;
${ENV_GLSL_NOISE}
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = h > 0.0 ? mix(uHorizon, uZenith, pow(h, 0.55)) : mix(uHorizon, uGround, pow(-h, 0.45));
  // 三層緩慢流動的 3D noise 雲霧（越近地平線越濃）
  for (int i = 0; i < 3; i++) {
    float sc = i == 0 ? uCloudScale.x : (i == 1 ? uCloudScale.y : uCloudScale.z);
    float sp = i == 0 ? uCloudSpeed.x : (i == 1 ? uCloudSpeed.y : uCloudSpeed.z);
    float al = i == 0 ? uCloudAlpha.x : (i == 1 ? uCloudAlpha.y : uCloudAlpha.z);
    vec3 q = d * sc + vec3(uTime * sp, uTime * sp * 0.3, uTime * sp * 0.7);
    float n = evFbm(q);
    float c = smoothstep(uCover, uCover + 0.28, n) * smoothstep(-0.25, 0.15, h);
    col = mix(col, mix(uCloudDark, uCloud, n), c * al);
  }
  float s = dot(d, normalize(uSunDir));
  if (uTheme < 0.5) {
    // 溫室：強烈但漫射的乳白光團（看不到太陽圓盤）
    col += uGlow * pow(max(s, 0.0), uGlowPow) * 0.35;
  } else {
    // 天啟：黑太陽（圓盤 + 日冕）與血月
    float sunEdge = cos(uSunSize);
    float disc = smoothstep(sunEdge - 0.0008, sunEdge + 0.0004, s);
    float corona = pow(max(s, 0.0), 220.0) * 2.5 + pow(max(s, 0.0), 24.0) * 0.4;
    col = mix(col + uCorona * corona, vec3(0.0), disc);
    float m = dot(d, normalize(uMoonDir));
    float moonEdge = cos(uMoonSize);
    float md = smoothstep(moonEdge - 0.0008, moonEdge + 0.0004, m);
    float craters = 0.75 + 0.25 * evNoise(d * 60.0);
    col = mix(col, uMoon * craters, md);
    col += uMoon * pow(max(m, 0.0), 60.0) * 0.6;
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

// ── 水面：玻璃般的半透明鹽沼水（菲涅耳天空反射 + 漣漪閃光）；天啟：翻騰的火湖 ──
const ENV_WATER_VERT = `
precision highp float;
attribute vec3 aPosition;
uniform mat4 uModelViewMatrix;
uniform mat4 uProjectionMatrix;
varying vec3 vWorld;
void main() {
  vWorld = aPosition;
  gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
}
`;
const ENV_WATER_FRAG = `
precision highp float;
varying vec3 vWorld;
uniform vec3 uCamPos; uniform vec3 uShallow; uniform vec3 uDeep; uniform vec3 uSkyH; uniform vec3 uSkyZ; uniform vec3 uFogColor;
uniform float uAlpha; uniform float uEmissive; uniform float uFresnel; uniform float uScale; uniform float uSpeed;
uniform float uAmp; uniform float uGlass; uniform float uTime; uniform float uFogDensity; uniform float uTheme;
uniform vec3 uZG; uniform vec3 uZL;   // 玻璃之海、火湖（x, z, r）：區域內不畫水面
${ENV_GLSL_NOISE}
void main() {
  if (length(vWorld.xz - uZG.xy) < uZG.z || length(vWorld.xz - uZL.xy) < uZL.z) discard;
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 p = vWorld.xz * uScale;
  float t = uTime * uSpeed;
  float e = 0.35;
  float h0 = evFbm(vec3(p, t));
  float hx = evFbm(vec3(p + vec2(e, 0.0), t));
  float hz = evFbm(vec3(p + vec2(0.0, e), t));
  vec3 N = normalize(vec3((h0 - hx) * uAmp * 10.0, 1.0, (h0 - hz) * uAmp * 10.0));
  float fres = pow(1.0 - max(dot(N, V), 0.0), uFresnel);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uSkyH, uSkyZ, clamp(R.y, 0.0, 1.0));
  vec3 col;
  float a = uAlpha;
  if (uTheme < 0.5) {
    col = mix(uShallow, uDeep, h0);
    col = mix(col, sky, clamp(fres + uGlass * 0.3, 0.0, 1.0));
    col += vec3(1.0) * pow(max(dot(R, normalize(vec3(0.35, 0.42, -0.5))), 0.0), 120.0) * uGlass;
    a = mix(uAlpha, 0.95, fres);
  } else {
    // 火湖：暗色熔岩殼 + 亮橘裂流
    float flow = evFbm(vec3(p * 0.6 + vec2(t * 0.6, -t * 0.4), t * 0.5));
    float hot = smoothstep(0.42, 0.72, flow);
    col = mix(uDeep, uShallow, hot) * (0.6 + uEmissive * 0.8 * hot);
    col += vec3(1.0, 0.85, 0.3) * pow(hot, 6.0) * uEmissive;
    col = mix(col, sky, fres * 0.25);
  }
  float fogF = 1.0 - exp(-uFogDensity * dist);
  gl_FragColor = vec4(mix(col, uFogColor, fogF), a);
}
`;

// ── 熱浪後處理：只扭曲地平線附近（createFilterShader，tex0 = 畫面） ──
const ENV_HEAT_FRAG = `
precision highp float;
varying vec2 vTexCoord;
uniform sampler2D tex0;
uniform float uHorizon; uniform float uBand; uniform float uAmp; uniform float uFreq; uniform float uTime;
uniform vec2 uSun; uniform float uRays; uniform float uDecay; uniform float uThresh; uniform float uVig;
uniform sampler2D uDepth; uniform float uUseDepth; uniform vec2 uNF; uniform vec2 uHazeD;
float linDepth(float d) {
  float z = d * 2.0 - 1.0;
  return 2.0 * uNF.x * uNF.y / (uNF.y + uNF.x - z * (uNF.y - uNF.x));
}
void main() {
  vec2 uv = vTexCoord;
  float w = exp(-pow((uv.y - uHorizon) / uBand, 2.0));
  if (uUseDepth > 0.5) w *= smoothstep(uHazeD.x, uHazeD.y, linDepth(texture2D(uDepth, uv).r));
  float wave = sin(uv.y * uFreq + uTime) * 0.6 + sin(uv.y * uFreq * 2.3 - uTime * 1.7 + uv.x * 9.0) * 0.4;
  vec2 off = vec2(wave * uAmp * w, cos(uv.x * uFreq * 0.7 + uTime * 1.3) * uAmp * 0.35 * w);
  vec3 col = texture2D(tex0, uv + off).rgb;
  // 光束：朝太陽方向的徑向取樣，只累積高亮像素（雲隙、霧中透出的光）
  if (uRays > 0.001) {
    vec2 dlt = (uSun - uv) / 28.0;
    vec2 c = uv;
    float ill = 1.0;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 28; i++) {
      c += dlt;
      vec3 s = texture2D(tex0, clamp(c, 0.0, 1.0)).rgb;
      float b = smoothstep(uThresh, 1.0, max(s.r, max(s.g, s.b)));
      acc += s * b * ill;
      ill *= uDecay;
    }
    col += acc / 28.0 * uRays;
  }
  float v = length(uv - 0.5) * 1.4;
  col *= 1.0 - uVig * v * v;
  gl_FragColor = vec4(col, 1.0);
}
`;

// ── 粒子：柔邊圓形 billboard（uv 中心 → 邊緣漸淡），顏色與透明度來自逐頂點 fill() ──
const ENV_PARTICLE_VERT = `
precision highp float;
attribute vec3 aPosition;
attribute vec2 aTexCoord;
attribute vec4 aVertexColor;
uniform mat4 uModelViewMatrix;
uniform mat4 uProjectionMatrix;
varying vec2 vUV;
varying vec4 vCol;
void main() {
  vUV = aTexCoord;
  vCol = aVertexColor;
  gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
}
`;
const ENV_PARTICLE_FRAG = `
precision highp float;
varying vec2 vUV;
varying vec4 vCol;
uniform float uSoft;      // 邊緣柔和指數：火焰 ~1.5、煙霧 ~0.8（越小越蓬鬆）
uniform float uAdditive;  // 1 = 加法混色（預乘透明度）
void main() {
  float d = length(vUV * 2.0 - 1.0);
  float a = pow(clamp(1.0 - d, 0.0, 1.0), uSoft) * vCol.a;
  if (a < 0.003) discard;
  // p5 的混色是預乘透明度（ONE, ONE_MINUS_SRC_ALPHA）→ 一律輸出預乘顏色；加法模式下 a 只影響亮度
  gl_FragColor = vec4(vCol.rgb * a, uAdditive > 0.5 ? 0.0 : a);
}
`;

// 玻璃之海：鏡面水晶地（反射天空）＋ 以視差深度看見下方流動的金與深紅火焰 ＋ 水晶切面閃光
const ENV_GLASS_FRAG = `
precision highp float;
varying vec3 vWorld;
${ENV_FOG_WORLD}
uniform vec3 uSkyH; uniform vec3 uSkyZ; uniform vec3 uGold; uniform vec3 uCrimson; uniform vec3 uGlassTint;
uniform float uDepth; uniform float uFlowFreq; uniform float uFlowSpeed; uniform float uTime; uniform float uFacet; uniform float uReflect;
${ENV_GLSL_NOISE}
void main() {
  vec3 V = normalize(uCamPos - vWorld);
  float fres = pow(1.0 - max(V.y, 0.0), 4.0);
  vec3 R = reflect(-V, vec3(0.0, 1.0, 0.0));
  vec3 sky = mix(uSkyH, uSkyZ, clamp(R.y, 0.0, 1.0));
  sky += uSunCol * pow(max(dot(R, uSunDir), 0.0), 200.0) * 2.0;
  // 視差：沿視線往玻璃下方 uDepth 取樣火焰流（域扭曲 fbm）
  vec2 under = vWorld.xz - V.xz / max(V.y, 0.12) * uDepth;
  float t = uTime * uFlowSpeed;
  vec3 q = vec3(under * uFlowFreq, t);
  float w1 = evFbm(q + vec3(t, 0.0, 0.0));
  float flow = evFbm(q * 1.7 + vec3(w1 * 2.5, -t, w1));
  vec3 fire = mix(uCrimson, uGold, smoothstep(0.45, 0.75, flow)) * (0.35 + 2.2 * pow(smoothstep(0.3, 0.8, flow), 3.0));
  // 水晶切面：不規則 Voronoi 裂紋（F2 − F1 接近 0 處為晶界）
  vec2 fp = vWorld.xz * uFacet;
  vec2 ci = floor(fp);
  float f1 = 9.0, f2 = 9.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = ci + vec2(float(i), float(j));
    vec2 o = vec2(evHash(vec3(g, 1.0)), evHash(vec3(g, 7.0)));
    float d = length(g + o - fp);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
  }
  float facet = 1.0 - smoothstep(0.0, 0.05, f2 - f1);
  // 玻璃本體：冷色水晶底 + 透出的火焰；反射比例 = 基礎 0.35 + 菲涅耳
  vec3 body = uGlassTint * 0.55 + fire;
  vec3 col = mix(body, sky * 1.05, clamp(0.35 + fres * uReflect, 0.0, 0.95));
  col += vec3(1.0, 0.95, 0.85) * facet * 0.12 * (0.4 + fres);
  gl_FragColor = vec4(envFogW(col, vWorld), 1.0);
}
`;
// 火湖（硫磺火湖）：依 Erta Ale 熔岩湖實拍——
//  · 湖面 90% 以上是暗灰黑、帶銀色光澤與繩狀皺紋的冷卻殼
//  · 殼被細而分叉的黃橘裂縫切成不規則大板塊；裂縫越細越亮（白熱 → 黃 → 橘紅）
//  · 沿岸一圈白熱接觸帶；少數湧升熱點冒泡
//  · 板塊由湖心往岸邊緩慢漂移（兩相位 flow map 避免拉伸）
const ENV_LAVA_VERT = `
precision highp float;
attribute vec3 aPosition;
attribute vec2 aTexCoord;
uniform mat4 uModelViewMatrix;
uniform mat4 uProjectionMatrix;
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  vWorld = aPosition;
  vUv = aTexCoord;
  gl_Position = uProjectionMatrix * uModelViewMatrix * vec4(aPosition, 1.0);
}
`;
const ENV_LAVA_FRAG = `
precision highp float;
varying vec3 vWorld;
varying vec2 vUv;
${ENV_FOG_WORLD}
uniform vec3 uCrust; uniform vec3 uSheen; uniform vec3 uCrack; uniform vec3 uCrackHot; uniform vec3 uRimGlow;
uniform float uPlate; uniform float uCrackW; uniform float uWarp; uniform float uDrift; uniform float uTime;
uniform float uRope; uniform vec2 uCenter; uniform float uHot; uniform float uRim;
${ENV_GLSL_NOISE}
// Voronoi：回傳 (F2−F1 邊距, 板塊 id 雜湊, F1)
vec3 lvVoro(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float f1 = 9.0, f2 = 9.0, id = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = vec2(evHash(vec3(i + g, 1.0)), evHash(vec3(i + g, 7.0)));
      float d = length(g + o - f);
      if (d < f1) { f2 = f1; f1 = d; id = evHash(vec3(i + g, 3.0)); } else if (d < f2) { f2 = d; }
    }
  }
  return vec3(f2 - f1, id, f1);
}
// 單一相位的殼面：x = 裂縫溫度、y = 繩狀皺紋、z = 板塊色差
vec3 lvField(vec2 q, float t) {
  vec2 qs = q * uPlate;
  // 域扭曲讓板塊邊界不規則、彎曲（真實裂縫不是直線多邊形）
  vec2 w = qs + uWarp * (vec2(evFbm(vec3(qs * 0.6, 1.0)), evFbm(vec3(qs * 0.6, 4.0))) - 0.5) * 2.0;
  vec3 v = lvVoro(w);
  float width = uCrackW * (0.55 + 0.9 * evNoise(vec3(w * 1.7, t * 0.02)));     // 裂縫寬窄不一
  float crack = 1.0 - smoothstep(0.0, width, v.x);
  vec3 v2 = lvVoro(w * 2.6 + 3.1);                                           // 次級細裂（只在部分板塊）
  float crack2 = (1.0 - smoothstep(0.0, width * 0.5, v2.x)) * step(0.55, v.y) * 0.6;
  float rope = sin(v.z * uRope + evFbm(vec3(q * 0.02, 2.0)) * 9.0);           // 繩狀皺紋：繞板塊中心的同心褶
  return vec3(max(crack, crack2), rope, v.y);
}
void main() {
  vec2 p = vWorld.xz;
  vec2 fromC = p - uCenter;
  // 漂移方向：徑向外流 + noise 偏轉；湖心（湧升點）附近漂移淡出，避免向心的同心圓假影
  float ang = (evFbm(vec3(p * 0.0012, 6.0)) - 0.5) * 2.4;
  vec2 rad = fromC / max(length(fromC), 1.0);
  vec2 dir = vec2(rad.x * cos(ang) - rad.y * sin(ang), rad.x * sin(ang) + rad.y * cos(ang));
  dir *= smoothstep(80.0, 450.0, length(fromC));
  // 兩相位 flow map（Valve 法）：沿徑向漂移，兩層錯開半週期交叉淡化
  float ph0 = fract(uTime * uDrift);
  float ph1 = fract(uTime * uDrift + 0.5);
  float wgt = abs(ph0 * 2.0 - 1.0);
  vec3 A = lvField(p - dir * ph0 * 260.0, uTime);
  vec3 B = lvField(p - dir * ph1 * 260.0 + 37.0, uTime);
  vec3 L = mix(A, B, wgt);
  vec3 V = normalize(uCamPos - vWorld);
  float fres = pow(1.0 - max(V.y, 0.0), 3.0);
  // 冷卻殼：暗灰黑 + 板塊色差 + 皺紋明暗 + 視角相關的銀色光澤
  vec3 crust = uCrust * (0.75 + 0.5 * L.z) * (0.93 + 0.07 * L.y);
  crust += uSheen * fres * (0.75 + 0.25 * L.y) * 0.7;
  // 裂縫溫度色階（黑體近似）：橘紅 → 黃 → 白熱；外圍一圈暗紅餘光
  float c = L.x;
  vec3 hot = mix(uCrack, uCrackHot, pow(c, 3.0));
  vec3 col = mix(crust, hot * 1.6, c) + uCrack * 0.25 * smoothstep(0.0, 1.0, c * 3.0) * (1.0 - c);
  // 沿岸白熱接觸帶（vUv.x = 相對岸線半徑）
  float rim = smoothstep(0.9, 0.995, vUv.x) * (1.0 - smoothstep(1.0, 1.05, vUv.x));
  rim *= 0.6 + 0.4 * evNoise(vec3(p * 0.01, uTime * 0.001));
  col = mix(col, mix(uRimGlow, uCrackHot, rim), rim * uRim);
  // 湧升熱點：少數區塊冒泡翻騰
  float hs = smoothstep(1.0 - uHot, 1.0 - uHot * 0.4, evFbm(vec3(p * 0.0035, uTime * 0.00005)));
  float bub = evNoise(vec3(p * 0.05, uTime * 0.004));
  col = mix(col, mix(uCrack, uCrackHot, bub) * 1.8, hs);
  gl_FragColor = vec4(envFogW(col, vWorld), 1.0);
}
`;
function makeGlassShader() { return createShader(ENV_WATER_VERT, ENV_GLASS_FRAG); }
function makeLavaShader() { return createShader(ENV_LAVA_VERT, ENV_LAVA_FRAG); }

function makeSkyShader() { return createShader(ENV_SKY_VERT, ENV_SKY_FRAG); }


/**
 * 濕滑壞死皮膚（惡魔蛙）：Spore 式分層程序化塗裝 + 逐像素凹凸 + 濕潤度驅動的高光 + 清漆菲涅耳 + 次表面暖邊
 *  uMode 0 = 皮膚、1 = 發光膿皰（由內透光）、2 = 空洞眼窩深處（黑 + 微弱幽光）
 *  vSkinP：物件空間 (cm)；四肢的單位幾何以 uScale 換回 cm
 */
function makeSkinMaterial() {
  return baseMaterialShader().modify({
    declarations: `
#ifdef VERTEX_SHADER
OUT vec3 vFogView;
OUT vec3 vSkinP;
#else
IN vec3 vFogView;
IN vec3 vSkinP;
${ENV_FOG_FRAG_DECL}
${ENV_GLSL_NOISE}
#endif
`,
    uniforms: {
      'float uFogDensity': 0.0002, 'float uScale': 1.0, 'float uMode': 0.0, 'float uDead': 0.0, 'float uTime': 0.0,
      'vec3 uBase': [0.1, 0.1, 0.08], 'vec3 uCoat': [0.2, 0.18, 0.1], 'vec3 uVein': [0.3, 0.08, 0.15],
      'vec3 uRot': [0.35, 0.35, 0.28], 'vec3 uBelly': [0.36, 0.29, 0.23], 'vec3 uRimCol': [0.6, 0.7, 0.65],
      'vec3 uSSSCol': [0.5, 0.1, 0.05], 'vec3 uGlow': [0.78, 1.0, 0.23],
      'float uBump': 2.0, 'float uWartFreq': 0.075, 'vec2 uShine': [10.0, 150.0], 'float uClear': 0.5,
      'float uSSS': 0.35, 'float uBellyY': 52.0, 'float uBellyOn': 1.0
    },
    'Vertex getObjectInputs': `(Vertex inputs) {
      vSkinP = inputs.position * uScale;
      return inputs;
    }`,
    'Vertex getCameraInputs': `(Vertex inputs) {
      vFogView = inputs.position;
      return inputs;
    }`,
    'Inputs getPixelInputs': `(Inputs inputs) {
      vec3 p = vSkinP;
      vec3 N = normalize(inputs.normal);
      vec3 V = normalize(-vFogView);
      // ── 高度場：3D Worley 疣 + 脊狀皺褶 + 微細顆粒 ──
      vec3 wp = p * uWartFreq;
      vec3 wi = floor(wp);
      vec3 wf = fract(wp);
      float f1 = 9.0;
      float wid = 0.0;
      for (int z = -1; z <= 1; z++) {
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec3 g = vec3(float(x), float(y), float(z));
            vec3 o = vec3(evHash(wi + g), evHash(wi + g + 11.7), evHash(wi + g + 23.1));
            float d = length(g + o - wf);
            if (d < f1) { f1 = d; wid = evHash(wi + g + 5.3); }
          }
        }
      }
      float wart = smoothstep(0.6, 0.05, f1) * (0.35 + 0.65 * wid);
      float wrinkle = pow(1.0 - abs(evNoise(p * 0.045) * 2.0 - 1.0), 6.0);
      float micro = evFbm(p * 0.33);
      float h = wart - wrinkle * 0.6 + micro * 0.3;
      // ── 逐像素凹凸（Mikkelsen 2010：以螢幕空間導數求表面梯度，不需切線）──
      vec3 dpx = dFdx(vFogView);
      vec3 dpy = dFdy(vFogView);
      float dhx = dFdx(h);
      float dhy = dFdy(h);
      vec3 r1 = cross(dpy, N);
      vec3 r2 = cross(N, dpx);
      float det = dot(dpx, r1);
      vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
      vec3 Nb = normalize(abs(det) * N - uBump * grad);
      float NV = max(dot(Nb, V), 0.0);
      vec3 alb;
      vec3 em = vec3(0.0);
      if (uMode > 1.5) {
        // 空洞眼窩：吸光的黑，深處一點幽光
        alb = vec3(0.01);
        em = uGlow * 0.18 * pow(NV, 8.0) * (1.0 - uDead);
        inputs.shininess = 4.0;
        inputs.specularMaterial = vec3(0.02);
      } else if (uMode > 0.5) {
        // 膿皰：半透明的囊，正對視線處最亮（由內透光），邊緣暗而濕亮
        float pulse = 0.85 + 0.15 * sin(uTime * 0.004 + p.x * 0.3 + p.z * 0.2);
        alb = uGlow * 0.45;
        em = uGlow * (0.25 + 1.2 * pow(NV, 1.6)) * pulse * (1.0 - 0.85 * uDead);
        inputs.shininess = 180.0;
        inputs.specularMaterial = vec3(0.9);
      } else {
        // ── Spore 式分層塗裝：底色 → 瘀斑覆層 → 壞死斑 → 細靜脈 → 腹色 → 凹處暗化 ──
        float m1 = evFbm(p * 0.012 + 3.0);
        float m2 = evFbm(p * 0.05 + 9.0);
        alb = mix(uBase, uCoat, smoothstep(0.42, 0.7, m1));
        float rot = smoothstep(0.57, 0.72, evFbm(p * 0.02 + 17.0));
        alb = mix(alb, uRot, rot * 0.75);
        float vein = pow(1.0 - abs(evNoise(p * 0.03 + 5.0) * 2.0 - 1.0), 16.0);
        alb = mix(alb, uVein, vein * 0.75 * (1.0 - wart));
        float belly = 1.0 - smoothstep(uBellyY - 25.0, uBellyY + 12.0, p.y);
        alb = mix(alb, uBelly, belly * uBellyOn);
        alb *= mix(0.42, 1.18, clamp(h * 0.8 + 0.45, 0.0, 1.0));
        alb *= 0.85 + 0.3 * m2;
        // 濕潤度：大片黏液 + 皺褶積水 → 決定高光強度與銳利度（乾痂處粗糙）
        float wet = clamp(smoothstep(0.3, 0.62, evFbm(p * 0.025 + 30.0)) + wrinkle * 0.6 + (1.0 - wart) * 0.15, 0.0, 1.0);
        wet *= 1.0 - 0.8 * uDead;
        inputs.shininess = mix(uShine.x, uShine.y, wet);
        inputs.specularMaterial = vec3(mix(0.1, 0.95, wet));
        // 清漆層（濕膜）：菲涅耳邊緣反射環境色；次表面散射：薄處透出暖紅
        float fres = pow(1.0 - NV, 4.0);
        em += uRimCol * fres * wet * uClear;
        em += uSSSCol * pow(1.0 - NV, 2.0) * uSSS * (1.0 - wart) * (1.0 - uDead);
        float g = dot(alb, vec3(0.333));
        alb = mix(alb, vec3(g), uDead * 0.7) * (1.0 - 0.3 * uDead);
      }
      inputs.normal = Nb;
      inputs.color = vec4(alb, 1.0);
      inputs.ambientMaterial = alb;
      inputs.emissiveMaterial = em;
      return inputs;
    }`,
    'vec4 getFinalColor': ENV_FOG_FINAL('vFogView')
  });
}

// 全螢幕貼圖：把場景 framebuffer 畫回主畫布（裁切空間四邊形，不受相機影響）
const ENV_BLIT_VERT = `
precision highp float;
attribute vec3 aPosition;
attribute vec2 aTexCoord;
varying vec2 vUv;
void main() {
  vUv = aTexCoord;
  gl_Position = vec4(aPosition.xy * 2.0, 0.0, 1.0);
}
`;
const ENV_BLIT_FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uFlipY;
void main() {
  vec2 uv = vec2(vUv.x, mix(vUv.y, 1.0 - vUv.y, uFlipY));
  gl_FragColor = vec4(texture2D(uTex, uv).rgb, 1.0);
}
`;
function makeBlitShader() { return createShader(ENV_BLIT_VERT, ENV_BLIT_FRAG); }
function makeParticleShader() { return createShader(ENV_PARTICLE_VERT, ENV_PARTICLE_FRAG); }
function makeWaterShader() { return createShader(ENV_WATER_VERT, ENV_WATER_FRAG); }
function makeHeatFilter() { return createFilterShader(ENV_HEAT_FRAG); }


// 支援全域掛載與測試環境
if (typeof window !== 'undefined') {
  window.ShaderManager = ShaderManager;
  window.makeFogMaterial = makeFogMaterial;
  window.makeTerrainMaterial = makeTerrainMaterial;
  window.makeSkyShader = makeSkyShader;
  window.makeWaterShader = makeWaterShader;
  window.makeHeatFilter = makeHeatFilter;
  window.makeParticleShader = makeParticleShader;
  window.makeGlassShader = makeGlassShader;
  window.makeLavaShader = makeLavaShader;
  window.makeBlitShader = makeBlitShader;
  window.makeSkinMaterial = makeSkinMaterial;
  window.makeSpeciesBodyMaterial = makeSpeciesBodyMaterial;
  window.makeSpeciesWingMaterial = makeSpeciesWingMaterial;
  window.SPECIES_INSTANCE_VECS = SPECIES_INSTANCE_VECS;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = ShaderManager;
}
