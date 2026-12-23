/**
 * spec.js
 * 集中管理 3D WEBGL 生態模擬中所有生物、族群、環境、幾何、相機與系統的可調參數。
 * 遵循專案規則：其他檔案僅能讀取 SPEC，嚴禁出現寫死的魔術數字（Magic Numbers）。
 * 座標約定：Y 軸向上為正，長度單位為公分 (cm)。
 */

const SPEC = {
  // 單位定義 (1 = 1 cm)
  units: {
    cm: 1
  },

  // 造型風格、黃金分割與微觀特徵參數（專供 geometry.js 與 shaders.js 讀取）
  style: {
    phi: 1.618,
    proportion: { head: 0.191, thorax: 0.309, abdomen: 0.500 },  // 1 : φ : φ² 正規化
    motif: { curveK: 0.35, ogeeBias: 0.6 },                    // 母曲線參數
    loft: { rings: 64, sides: 24,
            superN: { dorsal: 2.8, ventral: 2.0 } },             // 背部較圓鼓、腹面較扁（64 環保留覆瓦台階）
    // 半徑剖面：頭/胸/腹三隆起以 log-sum-exp 平滑取最大值，再疊加覆瓦台階
    bodyProfile: {
      centers:      [0.095, 0.345, 0.750], // 頭 / 胸 / 腹隆起中心 u（弧長）
      widths:       [0.070, 0.090, 0.170], // 高斯寬度（以 u 為單位；頭部 0.06→0.07）
      amplitudes:   [0.55,  0.85,  1.00],  // 隆起振幅（正規化）
      headScale:    1.25,                  // 頭部隆起振幅倍率（作用於 amplitudes[0]）
      smoothMaxK:   12,                    // smooth-max (log-sum-exp) 的 k
      baseRatio:    0.12,                  // 隆起外的基礎半徑比例（避免收腰斷裂）
      tailStart:    0.88,                  // 尾端收尖起始 u
      tailPower:    0.70,                  // 尾端收尖指數
      shingleDepth: 0.08,                  // 覆瓦台階深度（腹部振幅 a）
      thoraxShingleScale: 0.5,             // 胸部台階相對腹部深度
      scuteP:       2.20,                  // 台階前緣平緩、後緣陡降指數 p
      thoraxSteps:  2,                     // 胸部台階段數
      waistRatio:   0.5,                   // 收腰半徑 / 相鄰較小隆起半徑
      bodyThickness: 1.0,                  // 全體徑向厚度倍率
      arcSamples:   512                    // 脊線弧長查找表取樣數
    },
    scutes: {
      count: 9, shrink: 0.88, overlap: 0.35, rimNoise: 0.12,
      tiltAbdomen: 10,      // 腹部鱗片後傾角（度）
      tiltThorax: 6,        // 胸部鱗片後傾角（度）
      aspect: 1.3,          // 片長 = aspect × 片寬
      bluntness: 0.7,       // 寬度輪廓 w(t) = sin(π·t^bluntness)^0.75
      slopeMax: 0.8,        // |dr/du| 超過此值的列改用更小鱗片
      thoraxEnd: 0.35,      // 胸部 scutesV2 覆蓋終點 u
      thoraxScale: 0.6,     // 胸部片長/片寬縮放
      thoraxTiltMax: 6,     // 胸部後傾角上限（度）
      slopeScaleFloor: 0.65, // 高斜率列的最小縮放（維持縱向覆蓋）
      overlapRow: 0.5,      // 列距 = 0.5 × 片長（50% 縱向覆瓦）
      overlapSide: 1.25,    // 片寬 = 相鄰弧距 × 1.25（20% 橫向覆瓦）
      keelHeight: 1.0,      // 龍骨高度 / 一般鱗片高度上限
      tailCutoff: 0.93,     // u > tailCutoff 不放鱗片
      tailTiltStart: 0.85,  // u 0.85 → tailCutoff，tilt 線性降為 0
      minLengthFactor: 0.4, // 片長下限 / 一般片長
      segmentGapCm: 1.5,    // 僅在覆瓦段邊界保留的殼面縫隙 (cm)
      edgeTaper: 0.5        // |θ|=0.7π 側緣片尺寸倍率（0.55π 起漸縮）
    },
    // 新版盾形鱗片（scutesV2）：磚牆式覆瓦、單一 geometry
    scutesV2: {
      rowsPerSegment: 3,          // 每個覆瓦段 3 列
      thetaHalfSpan: 0.7,         // θ ∈ [-0.7π, +0.7π]（腹面留柔軟組織）
      edgeTaperStart: 0.55,       // |θ| 從 0.55π 起線性縮至 edgeTaper
      thickness: 0.6,             // 沿法線外推量 (cm)
      ridgeHeightFactor: 0.1,     // 中線隆起高度 / 片長
      keelScale: 1.2,             // 龍骨鱗長寬倍率（高度另受 keelHeight 限制）
      tipHeightFactor: 0.18,      // 鱗片尖端離面高度上限 / 片長
      jitterPos: 0.08,            // 位置 ±8%
      jitterRotDeg: 0.5,          // 平面偏航 ±0.5°（維持長軸與 T 夾角 <1°）
      jitterSize: 0.10,           // 大小 ±10%
      slopeSampleDu: 0.005,       // |dr/du| 中央差分取樣半步長
      maxScutes: 600,             // 近 LOD 預算；超出時優先刪側緣/腹面片
      arcSamples: 17,             // 估算覆蓋弧長的 θ 取樣數
      testSamples: 200,           // 除錯單元測試取樣數
      testThresholdFactor: 1.0,   // 距離門檻 = 1.0 × 網格邊長參考值
      testThresholdPercentile: 0.95, // 網格邊長參考值取 P95（避開頭尾長邊）
      shape: {
        t:     [0, 0.08, 0.35, 0.7, 1.0, 0.7, 0.35, 0.08],
        side:  [0, -1, -1, -1, 0, 1, 1, 1],
        ridgeT: [0.35, 0.7],
        widthExponent: 0.75         // w(t) 外層指數
      }
    },
    warts:  {
      // 舊版 armor warts 參數（僅 wartsLegacy 使用）
      minDist: 9,
      size: [2, 5],
      dorsalBias: 0.8,

      // 新版 wartsV2：頭部高密度、腹面與頸部過渡
      headMinDist: 4.5,           // 頭部 Poisson 最小間距 (cm)
      ventralMinDist: 7,          // 腹面 Poisson 最小間距 (cm)
      headSize: [1.2, 2.8],       // 頭部疣粒直徑 (cm)
      ventralSize: [1.5, 3.2],    // 腹面疣粒直徑 (cm)
      neckSize: [1.2, 2.8],       // 頸部疣粒直徑 (cm)
      neckDensityFactor: 0.5,     // 頸部密度為頭部一半
      neckEnd: 0.30,              // 頸部取樣終點 u
      scuteBufferCm: 1.5,         // 與鱗片外緣緩衝 (cm)
      headTarget: 75,             // 頭部目標顆數（60–90）
      ventralTarget: 80,          // 腹面目標顆數（左右合計）
      neckTarget: 20,             // 頸部目標顆數
      densityRelaxFactor: 0.9,    // 目標優先時逐步放寬 Poisson 間距
      densityRelaxSteps: 8,
      sampleOverscan: 1.35,       // 先取超額點，過濾緩衝後再裁到目標數
      nearBudget: 300,
      mediumBudget: 60,
      domeSides: 10,              // 一般疣粒 10 邊
      domeRings: 3,               // 一般疣粒 3 環
      heightFactor: 0.6,          // 完整橢球高度 / 直徑
      flattenJitter: 0.15,        // 垂直方向隨機壓扁 ±15%
      embedCenterFactor: 0.3,     // 中心沿法線外推 = 0.3 × 高度
      glandSizeFactor: 2.5,       // 毒腺丘為一般疣的 2.5 倍
      glandSides: 12,
      glandRings: 6,
      glandHeightFactor: 0.5,     // 毒腺丘高度 / 寬度
      glandLongAxis: 1.2,         // 長軸沿 tangentU
      glandLateral: 0.85,
      glandUCenter: 0.16,
      glandThetaRatio: 0.35,      // θ = ±0.35π
      color: '#ffa500'
    },
    // 鹽結晶簇 / 科技化石碎片：後緣台階與背脊線生長，依 LOD 分層輸出
    crystals: {
      clusters: 14,               // 近 LOD 簇數上限
      mediumClusters: 6,          // 中 LOD 簇數上限
      farClusters: 0,             // 遠 LOD 不生成
      hexSides: 6,                // 六角柱側面數
      techFlakeRatio: 0.15,       // 每簇內科技薄片比例
      shaftsMin: 3,               // 每簇最少柱數
      shaftsMax: 7,               // 每簇最多柱數
      lengthMin: 6,               // 柱長下限 (cm)
      lengthMax: 22,              // 柱長上限 (cm)
      aspectMin: 3,               // 細長比下限（長 / 直徑）
      aspectMax: 6,               // 細長比上限
      shaftTaper: 0.55,           // 柱頂六角半徑 / 柱底半徑
      tipLengthRatio: 0.18,       // 尖頂長度 / 柱總長
      baseLift: 0.25,             // 柱底離面高度 (cm)
      clusterRadiusMin: 2.4,      // 簇內基底散佈半徑下限 (cm)
      clusterRadiusMax: 3.8,      // 簇內基底散佈半徑上限 (cm)
      clusterSpacing: 8.5,        // 簇中心最小間距 (cm，避免重疊)
      backTiltMinDeg: 12,         // 朝尾端後傾角下限
      backTiltMaxDeg: 28,         // 朝尾端後傾角上限
      spreadMaxDeg: 20,           // 柱方向隨機散開角上限
      rearEdgeInsetU: 0.003,      // 後緣台階內縮弧長
      rearThetaMin: 0.12,         // 後緣簇 |θ| 下限（×π）
      rearThetaMax: 0.24,         // 後緣簇 |θ| 上限（×π）
      ridgeThetaJitter: 0.035,    // 背脊簇 θ 抖動（×π）
      ridgeTargetRatio: 0.3,      // 背脊簇佔總簇數比例
      flakeSides: 6,              // 科技薄片邊數
      flakeThickness: 0.4,        // 薄片厚度 (cm)
      flakeLift: 0.9,             // 薄片中心離面高度 (cm)
      flakeTiltMinDeg: 5,         // 薄片翹起角下限
      flakeTiltMaxDeg: 12,        // 薄片翹起角上限
      flakeRadiusMin: 2.2,        // 薄片外接圓半徑下限 (cm)
      flakeRadiusMax: 5.0         // 薄片外接圓半徑上限 (cm)
    },
    wings: { pairs: 2, longVeins: 5, cellSeeds: 60, alpha: 0.45, thinFilm: true },
    eyes:  { latticePoints: 600 },
    legs:  { count: 6, segments: 3, spines: 5 },
    pattern: { res: 256,
               solitary: { f: 0.035, k: 0.065 },   // Gray-Scott 斑點（請微調）
               swarm:   { f: 0.029, k: 0.057 } }, // 迷宮／條紋（請微調）
    palette: { solitary: ['#8a9a4b', '#c9b98a', '#e8e2cf'],
               swarm: ['#0b0b0b', '#2a2a2a', '#5a4b3a'],
               signal: { calm: '#6fa8dc', alert: '#ff1a1a', glow: '#ffb347' } },
    morph: { swarmWingScale: 1.10, swarmAbdomenScale: 0.92, swarmHeadScale: 1.05 },
    variation: { size: 0.08, platesJitter: 1, patternSeed: true }
  },

  // ─────────────────────────────────────────────────────────────────
  //  Stage 2 物種外貌 (anatomy)：SpeciesGeometry / SpeciesRenderer 專用
  //  設計語彙：
  //   · Haeckel：左右鏡像對稱、φ 等比節律（紋理以 |θ| 取樣 → 天生對稱）
  //   · 王蟲（風之谷）：覆瓦環甲腹節、發光複眼以顏色表達情緒（藍灰→紅）
  //   · Barlowe：每個器官都有功能（捕捉棘足、跳躍後腿、刺吸口器、產卵管、氣孔）
  //   · Codex Seraphinianus：不靠文字也能看懂 → 剪影優先、遠景只留剪影、近景才給細節
  //  模型座標：+X 頭、+Y 背、+Z 右；單位 cm；原點 = 胸腹交界（腰）
  // ─────────────────────────────────────────────────────────────────
  anatomy: {
    variants: 4,                 // 幾何變體數（族群共用，避免每隻重建）
    sizeJitter: 0.08,            // 個體大小 ±8%（以 scale 套用，不重建幾何）
    minRadius: 0.06,             // 放樣截面半徑下限 (cm)，避免退化三角形
    // 各 LOD 網格解析度：sides = 橫截面邊數，ringMul = 環數倍率
    lod: {
      // mode：full = 完整模型｜merged = 腹甲合併成單一放樣、腳只剩兩段圓柱｜proxy = 單一橢球 + 翅平面
      high: { mode: 'full',   sides: 36, ringMul: 1.0,  limbSides: 10, warts: true,  crystals: true,  spines: true,  tarsi: true,  grains: true  },
      mid:  { mode: 'merged', sides: 16, ringMul: 0.5,  limbSides: 6,  warts: false, crystals: true,  spines: false, tarsi: false, grains: false },
      low:  { mode: 'proxy',  sides: 12, ringMul: 0.25, limbSides: 4,  warts: false, crystals: false, spines: false, tarsi: false, grains: false }
    },
    lodHysteresis: 0.12,         // LOD 切換遲滯帶（±12% 距離），避免在門檻附近來回跳級
    proxy: { ry: 12, rz: 11, yOffset: 2, rings: 14,   // 遠景代理橢球（半高、半寬、中心上移）
             eye: { x: 50, y: 6, z: 8, r: 9, rings: 6, sides: 8 } },  // 遠景誇張複眼（剪影可辨識紅眼）
    lodNear: 900,                // < near → high (cm)
    lodFar: 2600,                // > far → low (cm)
    // 頭部（Stage 7：人類頭顱比例 — 高 ≈ 寬 × 1.2，正面整片是人臉；複眼縮小退到兩側）
    head: {
      xFront: 55.5, xBack: 33, drop: 1,      // 前後端 x（前端在人臉面具之後）
      width: 22, heightD: 13, heightV: 12.5, // 寬 22、高 25.5（頭頂 → 下巴）
      superN: 2.4, rings: 24,
      frontPow: 0.6, shapePow: 0.6
    },
    // 複眼：縮小、退到兩側（像太陽穴上的一對昆蟲眼），保留情緒色
    eyes: {
      center: { x: 44, y: 5, z: 10.2 },
      radius: { x: 3.6, y: 3.4, z: 2.6 },
      rings: 14, facetsU: 26, facetsV: 16,
      tiltDeg: 22
    },
    // 單眼三枚：冠冕關閉時位於頭頂（三角排列）；冠冕開啟時改為冠冕寶石
    ocelli: { radius: 1.0, gemAngles: [0, 32], positions: [ { x: 45, y: 13.4, z: 0 }, { x: 43.4, y: 13.1, z: 2.4 } ] },
    antennae: { base: { x: 46, y: 12, z: 6.5 }, length: 9, radius: 0.8, tipRadius: 0.25,
                yawDeg: 55, pitchDeg: 30, curve: 0.2, rings: 8, segments: 5 },
    // 人臉（依人類面部比例規則建模）
    //  · 三停：髮際(+1)／眉(+1/3)／鼻底(−1/3)／下巴(−1)，Y 以臉高一半正規化
    //  · 五眼：臉寬 = 5 個眼寬 → 眼寬 = 0.4 × 半寬，兩眼中心距 = 2 眼寬
    //  · 鼻寬 ≈ 內眼角距（= 1 眼寬）；嘴寬 ≈ 兩瞳距；嘴在下停上 1/3
    //  · 外輪廓：雞蛋形（髮際略窄、顴骨最寬、下顎角收、下巴尖圓）
    //  · 側面輪廓：額頭後傾 → 眉骨 → 鼻根凹 → 鼻頭最前 → 人中 → 唇 → 下巴前凸
    face: {
      x0: 54.5, cy: -1, halfH: 14, halfW: 10.4, grid: [56, 36], gridMid: [18, 12],
      outline: [ [1, 0.74], [0.62, 0.93], [0.08, 1.0], [-0.5, 0.88], [-0.82, 0.55], [-1, 0.22] ],   // [Y, 半寬比例]
      profile: [ [1, 0.4], [0.62, 3.2], [0.36, 4.4], [0.2, 2.9], [-0.3, 3.4], [-0.5, 3.8], [-0.66, 3.2], [-0.86, 4.6], [-1, 1.0] ], // [Y, 中線前凸 cm]（不含鼻；鼻根 0.2 凹陷更深）
      wrap: 7.4,                          // 橫向弧度：中線比邊緣凸出的量（越大越立體）
      sink: 2.2,                          // 外緣陷回頭殼
      browY: 0.35, brow: 1.9,             // 眉骨
      eyeY: 0.2, eyeZ: 0.4, socket: 2.9,  // 眼窩（Y、z 以半寬正規化）
      lid: 0.9,                           // 上眼瞼（蓋住眼球上緣）
      noseTopY: 0.22, noseTipY: -0.27, nose: 4.3, noseW: 0.19, alar: 1.3, alarY: -0.3, alarGroove: 0.7,
      cheekY: 0.02, cheekZ: 0.64, cheek: 1.7,
      temple: 1.2,                        // 太陽穴凹陷
      fold: 0.9,                          // 法令紋（鼻翼 → 嘴角）
      jaw: 1.1,                           // 下顎骨稜線（沿下半部輪廓）
      mouthY: -0.555, mouthW: 0.42, lipUp: 1.0, lipLow: 1.15, groove: 1.2,
      chinY: -0.86, chin: 1.9, philtrum: 0.5,
      uvY: 0.07, uvYSpan: 0.09            // 殼甲紋理取樣帶（避開背中線紋與背側暗帶）
    },
    // 人眼（嵌在眼窩）：前極為虹膜／瞳孔（uv.x = 由前往後的參數 t）
    humanEyes: { r: [1.6, 1.45, 2.05], inset: 0.7, irisT: 0.11, pupilT: 0.045,
                 sclera: '#e9e1cd', scleraSwarm: '#3a1814' },
    // 獅子牙：上下犬齒 + 門齒一排（象牙色，用結晶材質）
    teeth: {
      canineUp: { z: 2.9, len: 4.4, r: 0.85 }, canineLow: { z: 2.2, len: 3.0, r: 0.7 },
      incisors: 6, incisorSpan: 1.7, incisorLen: 1.4, incisorR: 0.38, curve: 0.25, rings: 5
    },
    // 金冠冕：圈帶 + 尖角（前高後低）+ 寶石（= 單眼）
    crown: {
      x: 50.5, y: 8.8, rx: 6.4, rz: 8.6, tiltDeg: 6,     // 圈帶中心與半徑（貼合頭頂、前傾）
      bandH: 2.6, bandT: 0.7, points: 9, pointH: [7, 3], pointW: 2.0,  // 尖角高度：前 → 後
      sides: 72
    },
    // 長髮（女人般長髮）：從冠冕後方頭頂生出，披在背上（不穿入身體），shader 內隨時間輕擺
    hair: {
      strands: 150, strandsMid: 40,
      rootX: [36, 45], rootZ: [0.5, 6.0],          // 髮根範圍：冠冕後方（x < 31 後才避開背中線結晶脊）
      crestX: 31,                                   // 此 x 以後頭髮分成左右兩股（讓出結晶脊）
      layers: 4.5,                                  // 層疊厚度 (cm)：每縷離身體高度隨機 → 有體積
      lift: 5,                                      // 髮梢上飄 (cm)：飛行時被風吹起
      maxZ: 6.2,                                    // 披在胸背時 |z| 上限（翅根 z=6，拍翅不穿過頭髮）
      length: [46, 66], fall: 0.35, spread: 0.45, // 長度 (cm)、下垂量、向兩側散開
      waves: 2.2, waveAmp: 1.6,                   // 波浪
      radius: 0.8, tipRadius: 0.22, rings: 16, sides: 5, ringsMid: 8,
      clearance: 1.2,                              // 與身體表面保持距離 (cm)
      sway: 1.3, swayRate: 0.0021, swayK: 2.2      // shader 擺動幅度 (cm)、速度、沿髮長相位
    },
    // 蠍尾：腹末接 5 節後腹 + 毒囊 + 毒鉤（= 麻痺產卵管）；PARALYZE 時整條尾巴揮動螫刺
    tail: {
      angles: [12, 48, 86, 122, 152],   // 各節方向（度，0 = 向後、90 = 向上）
      lengths: [9.5, 9, 8.5, 8, 7.5],
      radii: [4.4, 4.1, 3.8, 3.5, 3.2],
      telson: { len: 7.5, r: 3.9, angle: 168 },   // 毒囊
      hook: { len: 9, r: 1.5, bend: 1.9 },         // 毒鉤：彎曲程度
      rings: 9,
      // 螫刺 = 逐節伸直：每個關節各自旋轉，讓整條尾巴從捲曲伸成指向 strikeTargetDeg 的直線，毒鉤在最低點
      strikeTargetDeg: -85,                        // 伸直後尾巴方向（度，0 = 向後、負 = 向後下）：實測毒鉤刺入 3–4cm、毒囊仍在表面外
      stingPitchDeg: 0,                            // 螫刺時身體前仰角（逐節伸直已能觸及表面，預設 0）
      strikeRate: 0.09                             // 螫刺往復速度 (rad/frame)
    },
    // 前胸背板：鞍形盾、蓋過頸部，上有一對耳後毒腺丘（海蟾蜍 parotoid）
    pronotum: {
      xFront: 39, xBack: 17, y: 4.5,
      width: 15, heightD: 13.5, heightV: 6, superN: 3.2, rings: 20,
      flare: 0.22,                  // 後緣外翻比例
      gland: { x: 29, y: 13.5, z: 8.2, rx: 6.5, ry: 3.2, rz: 4.2 }
    },
    neck: { xFront: 40, xBack: 34, radius: 6.0, y: 1.5 },
    // 中後胸：方正飛行肌塊
    thorax: {
      xFront: 34, xBack: 1, y: 1.5,
      width: 13, heightD: 13, heightV: 11, superN: 3.4, rings: 22,
      shapePow: 0.55
    },
    petiole: { xFront: 3, xBack: -5, radius: 4.6, y: 1.0 },     // 蜂腰
    // 腹部：9 節覆瓦環甲，前節後緣外翻並包住後節前緣
    abdomen: {
      xFront: -3, xBack: -57, y: 1.0,
      segments: 9, shrink: 0.93,     // 節長等比遞減
      maxWidth: 13.5, maxHeightD: 13, maxHeightV: 11,
      bulgeAt: 0.32,                 // 最寬處（儲血囊）位置 0..1
      startRadius: 0.42, endRadius: 0.16,
      superN: 2.4,
      overlap: 0.28,                 // 下一節向前伸入上一節的比例
      flare: 0.12,                   // 每節後緣外翻
      ringsPerSeg: 8,
      dip: 3.0,                      // 腹部末端下彎 (cm)
      pleuraFrom: 0.58, pleuraTo: 0.70, // 側膜帶（|θ|/π）：背板與腹板之間的柔軟組織（氣孔所在）
      edgeNoise: 0.07,               // 甲片後緣 noise 擾動幅度（× 半寬）：海蟾蜍式粗糙不規則邊
      edgeNoiseFreq: 9,              // 後緣沿 |θ| 的 noise 頻率
      edgeNoiseFrom: 0.7             // 從節段 t > 此值開始擾動
    },
    ovipositor: { length: 17, radius: 1.7, drop: 9, spread: 1.0, rings: 14 },   // 麻痺產卵管（蠍尾關閉時使用）
    spiracles: { segments: [0, 1, 2, 3, 4, 5], thetaFrac: 0.64, radius: 1.5, along: 0.5,
                 discThickness: 0.7, discLift: 0.35, rimTaper: 0.3 },   // spiraclePairs = 6 對小圓盤
    // 科技化石「透鏡核心」：胸側一對發光圓盤（Horizon Zero Dawn 機械獸弱點／能源核心的語彙）
    lensCores: { x: 17, y: 1.5, theta: 0.5, radius: 3.4, thickness: 1.0, lift: 0.4 },
    // 刺吸口器（休息時折收在胸下；爬行進食時前伸）
    proboscis: {
      base: { x: 51, y: -15, z: 0 },     // 從人臉下巴底下伸出（不穿過臉）
      length: 34, radius: 1.5, tipRadius: 0.2, rings: 16,
      foldTip: { x: 20, y: -17, z: 0 },   // 折收時尖端
      feedTip: { x: 86, y: -24, z: 0 },   // 前伸時尖端
      extendFly: 0.45, extendCrawl: 1.0,  // 伸出比例（shader 內沿軸伸縮，套筒式）
      extendLerp: 0.05
    },
    // 鹽結晶：胸背中脊 + 各腹節後緣背側成對；尺寸沿 φ 遞減
    crystals: {
      crest: { xFrom: 30, xTo: 7, count: 7, lenMax: 11, radius: 1.5, lateral: 2.8 },
      tergitePairs: 3, tergiteLen: 6.5, tergiteRadius: 0.8, tergiteTheta: 0.16,
      sides: 6, tipRatio: 0.3, tiltBackDeg: 28, splayDeg: 14, jitter: 0.15,
      // 背部隨機散佈的小多面體鹽粒（八面體），集中在甲片後緣
      grains: 70, grainSize: [0.6, 1.5], grainTheta: 0.42, grainTFrom: 0.45, grainEmbed: 0.25
    },
    // 科技化石嵌片：前胸背板中央六角金屬片
    techInlay: { x: 26, radius: 3.4, thickness: 0.7, lift: 0.3 },
    // 疣粒（以位移烘進殼面，僅 high LOD）
    warts: { cell: 3.4, size: 0.42, height: 1.15, headHeight: 0.6, glandBoost: 1.6 },
    // 六足：前=捕捉棘足、中=步行足、後=跳躍足（蝗蟲肥大後腿）
    legs: {
      coxa: [ { x: 29, y: -8, z: 6 }, { x: 18, y: -9.5, z: 7 }, { x: 7, y: -9, z: 7 } ],
      femur: [ 15, 18, 30 ], tibia: [ 15, 18, 30 ], tarsus: [ 8, 9, 10 ],
      femurR: [ 2.4, 1.9, 4.8 ], tibiaR: [ 1.3, 1.2, 1.6 ], tarsusR: [ 0.7, 0.7, 0.8 ],
      spineCount: [ 10, 6, 12 ], spineLen: [ 4.4, 2.6, 3.2 ], spineR: 0.5,   // Stage 11：更多更長的倒刺
      ringsPerSeg: 7,
      // 姿態：每段方向以 [yaw, pitch]（度）；yaw 正 = 往前 (+X)，pitch 正 = 往下
      poses: {
        fly: {   // 飛行：前足螳螂式折刀（捕捉預備）、中足收攏、後腿 Z 字貼腹
          femur:  [ [ 70, 40 ], [ 15, 55 ], [ -78, -8 ] ],
          tibia:  [ [ -70, -30 ], [ -45, 25 ], [ 98, 14 ] ],
          tarsus: [ [ -40, 35 ], [ -80, 35 ], [ -70, 30 ] ]
        },
        crawl: { // 爬行：六足外張撐地，後腿 Z 字折起
          femur:  [ [ 50, -15 ], [ 5, -25 ], [ -40, -35 ] ],
          tibia:  [ [ 65, 60 ], [ 0, 65 ], [ -60, 70 ] ],
          tarsus: [ [ 70, 20 ], [ 10, 15 ], [ -45, 10 ] ]
        }
      }
    },
    // 雙對膜翅（前翅窄長、後翅基部有臀區擴大）
    wings: {
      foreHinge: { x: 25, y: 12.5, z: 6 }, hindHinge: { x: 11, y: 12.0, z: 6 },
      foreLen: 98, foreWidth: 22, hindLen: 108, hindWidth: 32,
      hindAnalLobe: 0.55,           // 後翅基部擴大比例
      sweepDeg: 8,                  // 後掠角
      dihedralDeg: 4,               // 上反角
      camber: 0.05,                 // 弦向弧度 / 翅寬
      spanSegs: 64, chordSegs: 14,         // 弦向 14：翼指之間的膜下垂需要弦向解析度
      // 不規則翅形（左右各自種子 → 不對稱）：Barlowe／蝙蝠式翼膜，後緣 = 翼指尖點之間的懸鏈弧
      irregular: { on: true, seed: 4211, lenJit: 0.2, widthJit: 0.2,      // Stage 13：左右翅長寬差更大
                   lobes: 4, scallop: 0.34, scallopPow: 0.7, tipMin: 0.12,   // 扇貝數、深度、弧形（<1 尖點更尖）、最內側翼指位置
                   tears: [2, 3], tearAt: [0.3, 0.9], tearW: [0.008, 0.02], tearD: [0.2, 0.6],    // 撕裂缺口（前翅 / 後翅）；Stage 13：更多更深
                   spikes: 3, spikeAt: [0.25, 0.8], spikeH: [0.03, 0.09], spikeW: 0.015,           // 前緣爪突（拇指爪）；Stage 13：3 根、長短不一
                   hook: [0.12, 0.25] },                                      // 翅尖鉤曲
      // 翼膜（Stage 12）：骨質翼指 + 膜厚度場 + 逆光透射
      membrane: { root: [0.06, 0.1],          // 翼指放射中心（翼展比例, 翅寬比例）
                  sag: 0.07,                  // 翼指間膜下垂深度 / 翅寬
                  sparW: 0.05, costaW: 0.07, hemW: 0.02,   // 翼指寬（扇形單位）、前緣粗細、後緣滾邊（弦向比例）
                  retic: 0.11, reticAmt: 0.45, fibres: 20, // 網狀細脈頻率 (1/cm)、強度；彈性纖維條數
                  fray: 0.045,                // 後緣毛邊深度
                  transmit: 1.1, thickVar: 0.85, bump: 1.2,  // 逆光透射強度、厚度變化、凹凸
                  thinSolitary: '#ffb35a', thinSwarm: '#c2401c',   // 透射色（散居琥珀、群居血橙）
                  sparHi: '#efe0bf', scar: '#b79a76' },            // 翼指骨白高光、癒合疤痕
      // 怪誕翅面：破洞（癒合疤痕）、瘀斑、可選眼斑
      grotesque: { holes: 0.045, holeS: 14, holeC: 4, mottle: 0.6, blot: '#3b1f1c',
                   eyespot: false, eyePos: [0.58, 0.5, 0.3], eyeIris: '#8a5a22', eyePupil: '#120806', eyeRing: '#3a120c' },
      flapAmpDeg: 38,               // 拍翅振幅
      hindLag: 0.3,                 // 後翅相位落後 (rad)（規格：前後翅相位差 0.3）
      foldBackDeg: 82,              // 爬行時翅後摺角度
      foldDownDeg: 6,               // 後摺時下貼角度
      alpha: 0.3, veinAlpha: 0.92, iridescence: 0.2   // 薄膜最低不透明度、骨架不透明度、掠角虹彩
    },
    // 配色（散居 → 群居以 uPhase 混合）
    colors: {
      solitary: { base: '#9a9a52', dark: '#5d6230', pale: '#e3d9b4', salt: '#f1ecdc',
                  membrane: '#b99a7c', limb: '#6f6a3a', wing: '#b98652', vein: '#4a2e1a' },   // 翼膜：Barlowe 赭琥珀
      swarm:    { base: '#151311', dark: '#050505', pale: '#3a332c', salt: '#c98a52',
                  membrane: '#4a2c24', limb: '#1b1917', wing: '#4c2418', vein: '#140906' },   // 翼膜：暗血褐
      eyeCalm: '#6f93b8', eyeAlert: '#ff2414', glow: '#ffb347', crystal: '#f4f0e6', metal: '#8fa3ad',
      gold: '#d9a630',                          // 金冠冕
      hairSolitary: '#5a3a22', hairSwarm: '#120c0a', hairSheen: '#c89a62'  // 長髮（散居栗色 → 群居烏黑）
    },
    shading: {
      halfCirc: 40,           // 紋理橫向展開長度 (cm，|θ|=π 對應)
      blotchScale: 0.11,      // 散居迷彩斑塊頻率 (1/cm)
      blotchAmount: 0.55,
      speckle: 0.18,
      midStripe: 0.6,         // 背中線淡色縱紋（左右對稱飾紋）
      dorsoBand: 0.45,        // 背側暗色縱帶
      rimSalt: 0.55,          // 散居甲片後緣鹽霜亮邊
      swarmRimGlow: 0.55,     // 群居甲片後緣警戒色
      eyeGlow: 1.1,           // 複眼自發光強度（phaseValue > glowFrom 才出現）
      eyeGlowFrom: 0.7,       // 規格：phaseValue > 0.7 時複眼發光
      eyeGlowTo: 0.85,        // 發光完全開啟
      eyeDiffuse: 0.55,       // 不發光時複眼漫射亮度
      seamGlow: 0.9,          // 甲片接縫光帶（HZD 機械獸光條：藍＝平靜 → 紅＝敵意）
      seamFrom: 0.72, seamTo: 0.84, // 接縫在 rim 通道中的位置帶
      spiraclePulse: 0.004,   // 氣孔呼吸脈動頻率 (rad/ms)
      shininess: 28,
      swarmShininess: 60
    },
    // 圖層（變更後需重建幾何）
    layers: { warts: true, crystals: true, legs: true, techInlay: true, wings: true, proboscis: true,
              face: true, teeth: false, crown: false, hair: false, tail: false,   // Stage 7：冠冕/長髮/獅牙/蠍尾還原（關閉）
              grotesque: true,                                                     // Stage 11：怪誕化附加物
              irregular: true },                                                   // Stage 13：崎嶇化（體表隆塊、歪斜節段、斷刺、機械殘件、纖毛）
    // Stage 11 怪誕化（Spore 式重複／誇張部件）：皆左右不對稱
    grotesque: {
      eyes: [ { x: 40, y: 9, z: 11, r: 2.2 }, { x: 37, y: 6, z: 12.5, r: 1.5 }, { x: 41, y: 2, z: 12, r: 1.2 },
              { x: 38, y: 10, z: -11, r: 1.6 },                                    // 頭側叢生（右多左少）
              { x: 28, y: 14, z: 4, r: 2.6 }, { x: 24, y: 14.5, z: -3, r: 1.9 }, { x: 20, y: 14.2, z: 6, r: 1.4 },
              { x: 16, y: 14, z: -6, r: 1.1 } ],                                    // 胸背的眼群
      ribs: { from: 1, to: 6, arc: 0.42, lift: 2.4, r: 0.75, missing: 0.35 },       // 外露肋骨（一側隨機缺失）
      tumors: { count: 7, sideBias: 0.8, segFrom: 1, segTo: 6, theta: [0.45, 0.7], r: [2, 4.8] },   // 腫瘤囊（偏一側）
      tendrils: { count: 6, x: 50, y: -10, spread: 6, len: 22, r: 0.9,             // 口下觸鬚
                  sway: 3.2, drag: 7, waveK: 3.2, flapFollow: 1.0, idleRate: 0.0015 }, // 擺幅、飛行拖曳、行進波數、隨拍翅比例、爬行時垂擺速度
      tusk: { side: 1, x: 49, y: -6, z: 6.5, len: 20, r: 1.7 },                    // 單側過度生長的獠牙
      femurBarbs: [3, 2, 5], femurBarbLen: 3.2                                     // 股節倒鉤
    },
    // Stage 13 崎嶇化：每個幾何變體（variant）各自的種子 → 4 種體型都不一樣，且全部左右不對稱
    //  參考語彙：Horizon Zero Dawn 機械獸（外露零件：發光液罐、軟管、螺栓固定的浮動裝甲、甲片接縫光）
    //            Thrive（Revolutionary Games）胞器：pilus 刺針、cilia 纖毛帶、flagellum 鞭毛、生物發光液泡
    irregular: {
      // 1. 體表大尺度隆塊／凹坑（3D 高斯丘，非鏡像）→ 剪影變得崎嶇
      lumps: { count: 26, bulge: [3, 7], bulgeR: [4, 10], crater: [-1.5, -3.5], craterR: [2.5, 5],
               craterFrac: 0.35, headMaxX: 46 },
      // 2. 腹節歪斜：每節各自縮放、上下／左右錯位（像脊椎側彎、壓碎後癒合）
      segJitter: { scale: 0.22, dy: 2.8, dz: 2.4 },
      // 3. 斷裂的甲殼碎刺：不規則截面、尖端彎折，成簇刺穿殼面
      shards: { count: 40, midCount: 12, len: [5, 18], r: [0.9, 2.6], sides: 5, jag: 0.35, bend: 0.45, cluster: 3 },
      // 4. 頭部不對稱角叢（只長在一側）
      horns: { count: [3, 5], len: [12, 30], r: [1.6, 3.2] },
      // 5. 發光液罐（HZD）：半埋在胸側／腹側，兩端金屬環蓋，液體隨呼吸發光
      canisters: { count: [2, 3], len: [9, 14], r: [2.4, 3.4], embed: 0.4 },
      // 6. 外露軟管：連接液罐與身體，懸空下垂
      hoses: { count: [2, 4], r: [0.45, 0.85], lift: [2.5, 6], sag: 0.35 },
      // 7. 螺栓固定的浮動裝甲片（與殼面留縫隙，邊緣接縫發光）
      plates: { count: [3, 5], size: [7, 12], gap: 1.6, studs: 3 },
      // 8. Thrive 纖毛帶：沿腹側膜帶的一排短纖毛，行進波擺動
      cilia: { count: 44, len: [3.5, 7], r: 0.2, theta: [0.56, 0.66], amp: 1.1, rate: 0.006, waveK: 0.35 },
      // 9. 退化小腳：腹下垂掛、隨氣流擺盪（無作用的多餘肢）
      leglets: { count: [3, 5], len: [12, 22], r: 0.9 },
      // 10. 生物發光液泡（Thrive）：成簇小泡，情緒色
      vacuoles: { count: [6, 10], r: [0.6, 1.5] },
      // 11. Pilus 刺針（Thrive）：頭側一根長刺
      pilus: { len: [28, 40], r: 1.3 },
      // 12. Flagellum 鞭毛：腹末一條長鞭（隨氣流甩動）
      flagellum: { len: [50, 70], r: 1.3 },
      // 13. 單側巨鉗：一隻前足過度生長（股節、脛節變粗＋鋸齒刃）
      giantClaw: { femurR: 2.2, tibiaR: 3.0, blade: 11, bladeLen: [3, 8] },
      // 14. 人臉：一側臉頰腫脹下垂、斜貫全臉的癒合疤痕（深度 cm）
      face: { swell: 3.5, scar: 1.3 }
    },
    // 預覽覆寫（UI 用）：phasePreview < 0 = 依個體實際相變；pose 'auto' = 依狀態機
    preview: { phasePreview: -1, pose: 'auto', strike: -1 },   // strike ≥ 0：預覽蠍尾螫刺角度比例
    // 呼吸輪廓（腹部泵氣；按鍵 1/2/3 切換）
    breath: {
      method: 2,              // 1 = CPU 頂點位移｜2 = 頂點 shader simplex｜3 = 整體 scale 基準線
      amp: 0.9,               // 位移幅度 (cm)
      rate: 0.0024,           // 呼吸角頻率 (rad/ms)
      noiseFreq: 0.08,        // 空間 noise 頻率 (1/cm)
      noiseSpeed: 0.0004,     // noise 時間流速 (1/ms)
      noiseMix: 0.45,         // noise 佔比（其餘為 sin 節律）
      scaleAmp: 0.012,        // 方法 3：整體縮放幅度
      axisY: 0,               // 腹部徑向位移的參考軸高度 (cm)
      statFrames: 60          // ms/frame 移動平均幀數
    },
    // 飛行時軀幹沿分節的律動（物理模型見 body-wave.js；只在 FLY / HOVER 姿態出現）
    bodyWave: {
      on: true,
      gain: 1.5,              // 整體幅度倍率（1 = 物理解；1.5 為了遠看也讀得出律動）
      upstroke: 0.25,         // 上拍升力 / 下拍升力（越小律動越接近單純正弦）
      thoraxPitchDeg: 1.5,    // 胸部隨拍翅的俯仰振幅（度）
      natFreq: 0.35,          // 腹部自然頻率 / 基準拍翅頻率（< 1 = 柔軟、慣性留在原位；接近 1 = 共振）
      damping: 0.2,           // 節間膜阻尼比（< 0.2 時第二振動模態變尖，頻率內插誤差會超過 2°）
      stiffPow: 3.5,            // 節間剛性 ∝ 半徑^n（越大，尾端越軟）
      jointSoft: 0.6,         // 節間彎折過渡帶 / 節長（小 = 甲片較硬、分節感較強）
      lateral: 0.3, lateralStiff: 1.4,  // 左右翅不等大 → 側向力比例；側向剛性（頻率倍率）
      twistRatio: 0.8,        // 側擺帶動的繞體軸扭轉比例
      steerGain: 12, steerMaxDeg: 26,   // 轉彎時腹部當舵：增益（每幀轉角 → 總彎角）、上限
      twistGain: 10, twistMaxDeg: 22,   // 滾轉時尾端落後：增益、上限
      headStab: 0.8, headLead: 0.35,    // 頭部抵消胸部俯仰的比例；轉彎時頭先轉向的比例
      follow: 0.12, ease: 0.06,         // 舵與扭轉的跟隨速率；起降時律動淡入淡出
      refFreq: 0.42,          // 基準拍翅頻率 (rad/frame)
      refFlapDeg: 38,         // 基準拍翅振幅：升力 ∝ 振幅²，拍得小身體就動得小
      freqRange: [0.95, 1.8]  // 預先求解的頻率範圍（÷ refFreq；懸停拍翅較快），中間內插
    },
    // CRAWL 步態（三腳架步態：左前-右中-左後 與 右前-左中-右後 交替）
    // 步態（逐關節前向運動學：髖擺、髖抬、膝彎、踝彎）
    //  CRAWL：三腳架步態（左前-右中-左後 ↔ 右前-左中-右後），擺動期抬髖屈膝、支撐期後推
    //  FLY：腳不僵住——隨拍翅節奏（較慢）輕微擺動與屈伸
    gait: { freq: 0.09, yawDeg: 24, liftDeg: 18, kneeDeg: 34, ankleRatio: 0.6, lerp: 0.06, legReach: 45,
            minSpeed: 0.55,                         // 爬行時步頻的最低等效速度（慢速也看得到踏步）
            flyYawDeg: 7, flyKneeDeg: 16, flyRate: 0.22 },  // 飛行擺動：幅度與相對拍翅的頻率
    // 渲染優化（見 Stage 3 報告：GitHub 十種技法）
    optimize: {
      instancing: true,       // GPU instancing：同幾何一次 draw call 畫一批
      instanceBatchMax: 64,   // 每批最多個體（會依 MAX_VERTEX_UNIFORM_VECTORS 自動下修）
      uniformReserve: 170,    // 保留給 p5 內建 uniform 與腿部關節陣列的 vec4 數
      frustumCull: true,      // 視錐剔除
      cullRadius: 130,        // 個體包圍球半徑 (cm)
      sortOpaque: true,       // 不透明：由近到遠（減少 overdraw）
      sortWings: true,        // 半透明翅：由遠到近 + 關閉深度寫入（避免破面）
      gpuTimer: true          // 以 EXT_disjoint_timer_query_webgl2 量 GPU 時間（若可用）
    }
  },

  // Data-channel conventions (geometry.js writes these; custom shaders read them).
  // uv:
  //   shell:           (u, theta / (2 * PI) + 0.5)
  //   scutes:          (localU along plate length 0..1, localV across plate width 0..1)
  //   warts:           (radial 0..1 from apex to base, 0.5)
  //   crystals/flakes: (along length 0..1, around 0..1)
  // vertexColors (r, g, b, a):
  //   r = per-plate random 0..1 (hashed by plate id)
  //   g = shingle segment index / 16
  //   b = row index / 8
  //   a = 1
  // vertexColors.isDefault is true on creation, so legacy fill()/model()
  // ignore the data. MaterialBatchRenderer sets it false once at init.

  // 圖層開關（全由 lil-gui 控制；效能修正後脊線/軌跡預設關閉，其餘全開）
  layers: {
    shell:      true,   // 殼體本體幾何
    scutes:     false,  // 舊版腹部鱗片甲板（buildArmor，預設關閉）
    scutesV2:   true,   // 新版盾形覆瓦鱗片（scutesV2，預設開啟）
    warts:      true,   // 新版疣粒層（Poisson-disk，預設開啟）
    wartsLegacy: false, // 舊疣粒層（armor warts，預設關閉）
    crystals:   false,  // 結晶柱（armor crystals，預設關閉）
    techFlakes: true,   // 科技碎片（armor tech-flakes）
    wingsLegs:  true,   // 翅膀與附肢
    spine:      false,  // 脊線 Catmull-Rom（效能修正：預設關）
    trail:      false,  // 飛行軌跡（效能修正：預設關）
    labTrail:   true,   // 漫步實驗室三條軌跡（簡報截圖用，預設開）
    grid:       true,   // 地面格線
    bounds:     false,  // 空間邊界線框（Stage 8：乳白天空下改預設關閉）
    dust:       true,   // 懸浮塵粒
  },

  // 生物形態與 3D 骨架尺寸（蜂蝗體長 120 單位 / cm）
  body: {
    length: 120,          // 蜂蝗體長 (cm，總長度 120)
    wingSpan: 200,        // 雙翼展開總翼展 (cm)
    thoraxR: 14,          // 胸節半徑 (cm，直徑 28cm，縱長 28cm)
    abdomenLen: 55,       // 腹部全長 (cm)
    segments: 3,          // 軀幹三大段（頭 37 + 胸 28 + 腹 55 = 120cm）
    armorPlates: 9,       // 腹部甲片背板節數
    spiraclePairs: 6,     // 腹側氣門對數 (6對)
    // 細部尺寸
    headLen: 37,          // 頭部縱長 (cm)
    headWidth: 20,        // 頭部寬度 (cm)
    headHeight: 22,       // 頭部高度 (cm)
    eyeRadius: 5.0,       // 複眼直徑 (cm)
    eyeOffsetX: 8.5,      // 複眼橫向偏移 (cm)
    eyeOffsetY: 6.5,      // 複眼垂直偏移 (cm)
    eyeOffsetZ: 8.0,      // 複眼前後偏移 (cm)
    antennaLen: 38,       // 觸鬚長度 (cm)
    antennaAngle: 0.35,   // 觸鬚張角 (rad)
    foreWingLen: 98,      // 前翅長度 (cm)
    foreWingWidth: 22,    // 前翅最大寬度 (cm)
    hindWingLen: 108,     // 後翅長度 (cm)
    hindWingWidth: 32,    // 後翅展開最大寬度 (cm)
    wingRootOffsetX: 10,  // 翅膀關節橫向間距 (cm)
    wingRootOffsetY: 12,  // 翅膀關節背側高度 (cm)
    legLen: 52,           // 後躍足節長度 (cm)
    bobAmplitude: 3.0,    // 3D 飛行身體上下起伏振幅 k (cm)（振翅加快後減半，避免抖動）
    jitterStrength: 1.5,  // 高頻微顫振幅 (cm)
    jitterSpeed: 0.2,     // 微顫採樣速度
    wingFlapSpeed: 0.18,  // 振翅頻率基礎係數
    strokeWeight: 1.0     // 線條粗細 (px)
  },

  // 雙型態相變參數（散居型 solitary vs 群居型 swarm）
  phase: {
    solitary: {
      bodyColor: '#8a9a4b', // 散居型身體色（保護色橄欖草綠）
      plateColor: '#c9b98a',// 散居型甲片色
      eyeColor: '#6fa8dc',  // 散居型複眼色
      wingColor: 'rgba(200, 220, 180, 0.65)',
      maxSpeed: 2.2,        // 最高巡航飛行速率 (cm/frame)
      maxForce: 0.05,       // 最大操控轉向力道 (cm/frame^2)
      perception: 180,      // 3D 感知視野半徑 (cm)
      w: {
        sep: 1.6,           // 3D 分離權重 (Separation)：獨居期互相排斥（散居型蝗蟲迴避同類）
        ali: 0.3,           // 3D 對齊權重 (Alignment)：弱（原地繞圈的真正原因是轉彎半徑過小，已由 flock.turn 解決）
        coh: 0.1,           // 3D 凝聚權重 (Cohesion)：幾乎不聚
        avoidMouse: 2.0     // 驚擾迴避權重
      }
    },
    swarm: {
      bodyColor: '#0b0b0b', // 群居型身體色（警戒色焦黑）
      plateColor: '#2a2a2a',// 群居型甲片色
      eyeColor: '#ff1a1a',  // 群居型複眼色（熾烈紅）
      wingColor: 'rgba(90, 80, 70, 0.75)',
      maxSpeed: 4.2,        // 最高巡航飛行速率 (cm/frame)
      maxForce: 0.14,       // 最大操控轉向力道 (cm/frame^2)
      perception: 500,      // 3D 感知視野半徑 (cm)（= presets.locust.perception × perceptionUnit）
      // 群居期三權重 = 「蜂蝗群」預設（flock.presets.locust，介於魚群與蚊群之間，見該處說明）
      w: {
        sep: 1.5,           // 3D 分離權重：翼展間距穩定（群體不塌縮成球）
        ali: 0.5,           // 3D 對齊權重：中等 → 共同航向主要來自遷徙（順風），個體間仍有角度差（不像魚群那麼整齊）
        coh: 0.8,           // 3D 凝聚權重：中等偏強 → 個體前後換位時雲團不散
        avoidMouse: 1.0     // 驚擾迴避權重（0.4 太弱，游標穿過群體幾乎看不出空洞）
      }
    }
  },

  // 相變觸發門檻 (trigger)
  trigger: {
    crowdRadius: 520,       // 擁擠感應半徑 (cm)（原 160 < 翼展分離半徑 220：鄰居永遠進不來 → 擁擠從未觸發群居）
    crowdThreshold: 6,      // 觸發群聚傾向之鄰居數量門檻
    hungerThreshold: 0.3,   // 飢餓門檻：能量低於 30% 時飢餓項超過 enterSwarm → 進入群居（能量回到 65% 以上才退出）
    fireRadius: 300,        // 野火熱場驚擾半徑 (cm)
    enterSwarm: 0.7,        // 進入群聚型態之累積相變指標閾值 (0.0 ~ 1.0)
    exitSwarm: 0.35         // 脫離群聚退回散居之遲滯閾值 (Hysteresis)
  },

  // ─────────────────────────────────────────────────────────────────
  //  Stage 4 族群 (flock)：3D boids + 群居期觸發 + 3D 游標
  // ─────────────────────────────────────────────────────────────────
  flock: {
    spawnSpread: 0.6,          // 初始散佈範圍 / 世界半寬（spawnClusters = false 時：均勻稀疏）
    spawnClusters: true,       // 初始以 migrate.groups 個雲團生成（擁擠 → 群居 → 一開場就看到族群遷徙）
    spawnClusterRadius: 650,   // 每個雲團的半徑 (cm)
    spawnClusterRing: 0.32,    // 雲團中心離世界中心 = 世界寬 × 此值
    // ── 飛行尺度（原地打轉的根因）──
    // 原本群居 maxSpeed 4.2 cm/frame、實測平均每幀轉 2.3° → 轉彎半徑 ≈ 100cm < 體長 120cm：每隻都在原地繞小圈
    speedScale: 3.5,           // 族群模式巡航速度倍率：群居 4.2 → 14.7 cm/frame（≈ 8.8 m/s；1.8 → 2.6 → 3.5，速度太慢沒有衝擊感）
    // 前瞻邊界（flock 專用；高速時原邊界緩衝不夠轉彎）：預測 lookahead 幀後位置，超出（半寬 − margin）就轉向；
    // 轉向量 = v² / (R × turnMul) × min(1, 超出量 / ramp)（隨速度縮放，衝刺時也轉得回來）
    bounds: { margin: 600, lookahead: 80, ramp: 400, turnMul: 0.5 },
    turn: {
      // 轉彎半徑下限 R：側向加速度 ≤ v² / R（boids 各力加總後才套用；縱向加減速另限 maxForce × longMul）
      radius: [340, 400],      // 依 phaseValue 插值（獨居 → 群居），單位 cm（≈ 3 個體長；速度提高後略放大）
      sideKeep: [0.6, 0.25],   // phase 模式側向保留比例（獨居 → 群居）
      longMul: 3,              // 縱向（加減速）上限 = maxForce × 此值：要能超車／被超車
      thrust: 0.06,            // 推進：每幀補足 (速限 − 目前速度) × 此值（衝刺約 0.3 秒內加速到位）
      startleRelief: 0.6       // 被游標驚擾時 R × (1 − 0.6k)：驚飛可急轉
    },
    spawnYMin: 250,            // 初始高度下限 (cm)
    spawnYMax: 1200,           // 初始高度上限 (cm)
    minCount: 10,              // 個體數量滑桿下限
    sepRadiusRatio: 0.45,      // 分離半徑 / 感知半徑
    sepForceMult: 1.5,         // 分離力上限倍率（× maxForce）
    // 規格的 perception（60 / 40）是 boid 教學尺度；本專案個體長 120cm、空間 60m，
    // 乘以此倍率換成 cm（×10 → 600 / 400cm ≈ 5 / 3.3 個體長，鄰居數約 10）
    perceptionUnit: 10,
    preset: 'phase',           // 'phase' = 依 phaseValue 插值（群居端 = 蜂蝗群）｜'locust' 蜂蝗群（L）｜'fish' 魚群式（F）｜'mosquito' 蚊群式（M）｜'blend' 魚↔蚊漸變
    blend: 0.5,                // 'blend' 模式：0 = 魚群式、1 = 蚊群式，三權重與 noise 線性插值
    // ── 巨蜂蝗化（Stage 7）──
    wingClearance: 1.1,        // 分離半徑下限 = 翼展 × 此值（翼展 200cm → 至少 220cm，翅膀不重疊）
    flatten: 0.5,              // 壓成水平飛行帶的強度 0..1（0.8 時上下層幾乎無法交換；改 0.5 讓個體能從上方／下方超越）：
                               //   垂直凝聚 × (1 + 1.5f)（往同一高度靠）、垂直分離 × (1 − 0.7f)（改往水平散開）、
                               //   垂直對齊 × (1 − 0.5f)
    collisionRadiusMul: 0.95,  // 硬性防碰撞半徑 = 翼展 × 此值（不受 sep 權重影響，翅膀不重疊）
    collisionForce: 6,         // 防碰撞推力上限 = maxForce × 此值（距離越近越強）
    // ── 三權重：魚群 → 蚊群（研究筆記見 notes.md）──
    // fish：Nature of Code 第 5 章 flocking 範例原值 sep 1.5 / ali 1.0 / coh 1.0、鄰居半徑 50px（此處 60 × 10cm）
    //       → 對齊強 = Couzin 2002 的「大定向區」→ 高度平行的魚群
    // mosquito：Couzin 2002 定向區 ≈ 0 → swarm 態；Kelley & Ouellette 2013 實驗室搖蚊群極化度近 0、
    //       個體被「拉回群中心」（加速度約與離中心距離成正比，像彈簧）→ ali ≈ 0、anchor（群中心彈簧）強、
    //       noise 大、可急轉（turnR 小）、不遷徙（停在原地盤旋）
    // locust：本物種。飛行中的沙漠蝗群整體朝順風方向遷移，但個體間方向差很大（不如魚群整齊）
    //       → ali 中等、coh 中等、少量 noise、遷徙權重最高
    // anchor：拉向小群標記點的彈簧力（全域凝聚；與 coh 的「感知範圍內局部凝聚」不同），力 = min(1, d / anchorR)
    // anchorFollow：標記點每幀追隨群中心的比例；1 = 就是群中心（蝗群邊飛邊抱團），0 = 固定（蚊群原地盤旋）
    presets: {
      fish:     { sep: 1.5, ali: 1.0,  coh: 1.0, perception: 60, noise: 0,   speedJitter: 0,    wander: 0, migrate: 0.6, anchor: 0.4,  anchorFollow: 1, turnR: 420, sideKeep: 0.25 },
      locust:   { sep: 1.5, ali: 0.5,  coh: 0.8, perception: 50, noise: 0.9, speedJitter: 0.15, wander: 0, migrate: 0.9, anchor: 0.6,  anchorFollow: 1, turnR: 400, sideKeep: 0.25 },
      mosquito: { sep: 0.5, ali: 0.05, coh: 0.6, perception: 40, noise: 2.0, speedJitter: 0.45, wander: 0, migrate: 0,   anchor: 2.2,  anchorFollow: 0, turnR: 80,  sideKeep: 1 }   // 蚊群本來就要四面亂竄
    },
    anchorR: 500,              // anchor 彈簧滿力距離 (cm)
    // ── 個體交錯（魚群內部的換位）──
    // 原本每隻都以同一個 maxSpeed 巡航、上下層固定 → 2 秒內前後／上下排名相關係數 0.93–0.98，整群像剛性方陣。
    // 依據：Katz et al. 2011 (PNAS)：魚群個體主要靠「調速度」互動——前方有鄰居就減速、後方有鄰居（自己落後）就加速，
    //       且只注意前方與兩側（後方盲區）；Partridge 1980：個體會在群內持續換位、上下層交換；
    //       burst-and-coast：魚類以「衝刺 → 滑行」交替游動，衝刺時就會超過鄰居。
    interplay: {
      enabled: true,
      cruiseNoise: 0.3,       // 每隻偏好巡航速度 = 1 ± 此值（低頻 noise，各自不同 → 有人慢慢超前、有人落後）
      cruiseFreq: 0.006,       // 偏好速度變化頻率（/frame）：約 3 秒一個起伏
      katzGain: 0.15,          // 前後調速：(後方鄰居 − 前方鄰居) / 總數 × 此值（落後者加速、領先者減速，維持群體不拉長；
                               //   實測 0.3 時把速度差抹平、前後換位反而變少，0.15 兩者平衡）
      blindDeg: 80,            // 後方盲區總角度：盲區內的鄰居不參與對齊／凝聚（只看前方與兩側）
      burstChance: 0.005,      // 每幀觸發衝刺的機率（每隻約 3.3 秒一次）
      burstGain: 0.7,          // 衝刺時速度 +70%
      burstDecay: 0.965,       // 衝刺強度每幀衰減（≈ 0.5 秒後進入滑行）
      depthAmp: 320,           // 偏好高度 = 小群中心高度 ± 此值（cm，低頻 noise）→ 一下在上層、一下在下層
      depthFreq: 0.004,
      depthForce: 0.6,         // 偏好高度彈簧（× maxForce，200cm 內線性）
      speedLerp: 0.08,         // 速度倍率平滑（避免 vel.limit 瞬間煞車）
      // ── 換位只走「前後」與「上下」，不左右搖擺 ──
      // 原本 noise（random3D）、徘徊、分離的側向分量讓每隻左右晃 → 看起來是搖擺而不是換位。
      // 側向 = 水平面上垂直於前進方向的軸；以下比例 = 保留的側向分量（預設值依 preset.sideKeep）
      passR: 2.2,              // 追上前方鄰居（距離 < 翼展 × 此值、在正前方錐內）就從上方或下方超越
      passCone: 0.8,           // 正前方錐：cos(夾角) > 此值
      passForce: 1.2           // 上下超越力（× maxForce，越近越強）
    },
    phaseNoise: [0.15, 0.9],   // phase 模式 noise（獨居 → 群居；群居端 = locust）
    phaseSpeedJitter: [0.1, 0.15],
    phaseAnchor: [0, 0.6],      // 個體速度各異後群體會拉長，群中心彈簧把它收回（群半徑 ≈ 1000 → 600 cm）
    noiseUnit: 0.2,            // 預設 noise 抖動的單位 (cm/frame²)：蚊群 1.5 → 0.3（實測：局部極化 0.1→0.69、0.2→0.49）
    phaseWander: [0.35, 0.1],  // phase 模式下徘徊權重（獨居 → 群居）；原 1.0 時徘徊力壓過三規則 → 原地打轉
    wanderClamp: 0.6,          // 徘徊力上限 = maxForce × 此值（原本 0.14 > 獨居 maxForce 0.05，三規則被淹沒）
    // 遷徙（Nature of Code Ch.5 的 seek）：族群分成數個小群，各自朝遠方航點前行；抵達後換對面的新航點 → 小群之間交錯穿越
    migrate: {
      enabled: true, groups: 3,
      weight: [0.35, 0.9],     // 遷徙權重（獨居 → 群居；群居端 = presets.locust.migrate）
      affinity: 0.2,           // 不同小群的鄰居在對齊／凝聚中的權重（< 1 → 交錯時互相穿越而不合併）
      arriveR: 900,            // 小群中心距航點 < 此值就換航點 (cm)
      margin: 900,             // 航點距世界邊界的最小距離
      minLeg: 0.55,            // 新航點至少離小群中心 世界寬 × 此值（長距離橫越）
      yBand: [450, 1300],      // 航點高度
      retargetFrames: 1800,    // 久未抵達也換航點
      vertical: 0.3,           // 遷徙力的垂直分量比例（主要水平前行）
      regroupEvery: 30, strayDist: 1600, strayRatio: 2.5   // 脫隊者改投：離本群 > 1600cm 且比到別群遠 2.5 倍
    },
    speedJitterFreq: 0.03,     // 速度波動的 noise 時間頻率
    // 群居期觸發
    contagionGain: 0.12,       // 傳染：鄰居中群居者比例 × 此值，加到 stimulus（Stage 6：0.6 → 0.12，吃飽就散開）
    phaseLerp: 0.02,           // phaseValue 每幀趨近目標的比例（緩慢過渡）
    forageGain: 0.009,         // 獨居期每幀覓食回補能量（群居期 0：遷徙中只消耗）
    forageGainHunt: 0.003,     // 啟用獵食時改用此值（能量主要來自吸血與腐屍）
    hungerDemoEnergy: 30,      // 「全體飢餓」按鈕設定的能量
    fearRadiusMul: 4,          // 恐懼感知半徑 = fireRadius × 此值
    fireDemoLife: 600,         // 「放火」按鈕的野火壽命 (frames)
    // 3D 游標（滑鼠射線 ∩ 水平面）
    cursor: {
      enabled: true,
      radius: 150,             // 游標球半徑（規格）
      influenceMul: 3,         // 推力作用半徑 = radius × 此值（個體體長 120cm，150 太小看不出散開）
      forceMult: 8,            // 推力上限 = maxForce × 此值 × avoidMouse 權重（距離 1 − d/R 線性衰減）
      startleLift: 0.6,        // 驚飛：推離方向加上向上分量（蝗蟲受威脅時往上竄）
      height: 600,             // 水平面高度 (cm)，滑鼠滾輪調整
      heightMin: 50, heightMax: 1500, wheelStep: 0.8,   // 每單位滾輪 delta 的高度變化
      color: '#48dbfb', alpha: 70, sphereDetail: 18, stemAlpha: 120
    },
    statsIntervalMs: 250       // 族群面板更新間隔
  },

  // 生理代謝與能量機制 (energy)
  energy: {
    max: 100,               // 能量最大值
    flapCost: 0.01,         // 單次振翅/每幀基礎能耗
    feedGain: 35,           // 單次進食獲得能量
    layEggCost: 40          // 單次產卵能量消耗
  },

  // 模擬長成的材質（grow-skin.js、grow-ground.js）
  grow: {
    seed: 7,
    skin: { count: 4, size: 1024, ext: [120, 80], xFront: 62,       // 張數、解析度、展開尺寸 (cm)、最前端 x
            age: 1, wear: 1, salt: 1, scars: 1, chip: 1 },          // 年齡、磨損、積鹽、疤痕、輪廓崩缺
    ground: { ext: 900, size: 300, detail: 1024, detailExt: 160, crack: 1024, sand: 1, windDeg: 24 },   // 樣品地面
    land: { size: 768, iters: 110, crack: 2048, firstCracks: 170, maxCracks: 15000, crackWidth: 3.2, res: 200, sandLift: 1,   // 主場景地面（整片不重複）
            pillarSides: [30, 12], pillarRing: [7, 26], farScale: 8, farSides: 20, farRing: 10, ruinChip: 16,
            apocalypse: { rock: ['#2a1e19', '#4a382e', '#6b5444'], sand: ['#4a352a', '#6e5342'], crust: '#978573', varnish: '#120c0a' } },
    colors: { solitary: ['#33281a', '#85734a', '#c2b289'], swarm: ['#16120f', '#4a4038'],
              metal: '#8d9294', salt: '#cfc7b4', dust: '#8f6a45',
              rock: ['#4a2f22', '#7d5136', '#a5774f'], sand: ['#8a5a36', '#b98654'], crust: '#d8cfbb', varnish: '#2c1e18' }
  },

  // 狩獵與捕食機制 (hunt)
  hunt: {
    enabled: true,          // flock 模式是否啟用獵物與獵食
    // Stage 5：獵物體長約 7m、世界 60m，原 400/600 幾乎遇不到獵物 → 放大（量測到獵物表面）
    detectRange: 1400,      // 獵物感知偵測距離 (cm，到獵物表面)
    chaseRange: 2600,       // 超過此距離放棄追逐 (cm)
    paralyzeTime: 90,       // 毒刺使獵物速度降到 0 所需影格數（單隻；群攻會更快）
    feedTime: 240,          // 吸血狀態持續影格數 (frames)
    interestEnergy: 0.8,    // 規格：能量 < 80% 才對獵物有興趣
    searchBoost: 1.0,       // PATROL：搜尋半徑 × (1 + searchBoost × 飢餓)
    scanInterval: 10,       // PATROL 每幾幀掃描一次獵物
    detectFrames: 30,       // DETECT：鎖定轉向所需幀數
    chaseSpeedMult: 1.45,   // CHASE：速度倍率
    chaseCostMult: 2,       // CHASE：能量消耗倍率（規格：加倍）
    pursueLead: 0.6,        // 攔截預測時間倍率
    landDist: 320,          // 距貼附點此距離內開始降落 (cm)
    landFrames: 45,         // 降落貼附過渡幀數
    attachClearance: 30,    // 貼附時身體中心離獵物表面高度 (cm，= 爬行姿態腳長，避免穿模)
    paralyzeDecay: 0.002,   // 無人刺擊時麻痺每幀消退
    feedRate: 0.35,         // 每幀吸取血量
    energyPerBlood: 0.9,    // 每單位血量換得能量（活體效率 100%）
    corpseEfficiency: 0.5,  // 規格：屍體食腐效率 50%
    shrinkMax: 0.15,        // 失血時獵物最多縮小 15%
    layEggEnergy: 0.7,      // 能量 ≥ 70% 且獵物未死 → LAY_EGGS
    layFrames: 90,          // 產卵動作幀數
    groupBonus: 0.35,       // 群攻加成：麻痺/吸血速度 × (1 + bonus × (攻擊者數 − 1))
    soloLimit: 1,           // 獨居期一隻獵物最多同時被幾隻攻擊（一對一）
    recruitRadius: 700,     // 群居期偵測到獵物時，招募此半徑內的群居鄰居
    cooldownFrames: 240,    // 離開獵物後多久不再鎖定
    detachSpeed: 2.5,       // 離開時沿表面法線彈出速度
    attachVel: 0.05,        // 貼附時的名目速度（只用來決定機身朝向；步態幾乎靜止）
    uphillMin: 0.15,        // 貼附點坡度小於此值時改朝獵物前方
    layEggs: false,         // 沒有獵物可寄生 → 停用產卵
    starveDeath: false,     // 停用餓死 → 族群數量穩定
    // 看不見的獵食目標（hunt-target.js）：半徑、貼附位置數與間距 (cm)、食物量、出現間隔 (秒)
    target: { radius: 520, slots: 34, spacing: 130, food: 3600, firstDelay: 8, gapSec: [10, 22] }
  },

  // 繁衍機制 (eggs)
  eggs: {
    perClutch: 12,          // 單次產卵數量 (顆)
    survivalRate: 0.01,     // 遭野火波及時的存活率 (1%)：r 策略，99% 燒毀仍有 1% 存活
    baseSurvival: 0.3,      // 未遭野火的孵化存活率（另加：解讀規格「受野火判定」）
    matureSeconds: 20,      // 幼體發育至成蟲所需時間 (秒)
    radius: 3.2,            // 卵半徑 (cm)
    spread: 0.09,           // 卵在貼附點周圍散佈（獵物區域座標比例）
    hatchEnergy: 55,        // 孵化個體初始能量
    maxEggs: 400,           // 場上卵數上限
    color: '#f3e6b4',
    burnedColor: '#3a2a20', // 遭野火波及的卵
    detail: 1               // 卵的 icosphere 細分（0 = 20 面）
  },

  // 獵物目標規格 (prey)
  prey: {
    // Stage 9：移除四腳草食獸，改為三隻惡魔蛙 + 一匹獅頭戰馬（可被獵食）；天鷹為空中掠食者
    bloodMax: 100,          // 預設生命上限（各物種可覆寫）
    roster: [],   // 初始名單；死亡（屍體消失）後依原物種再生（惡魔蛙與獅首戰馬已移除；要放回請加 'frog' / 'warhorse'）
    respawnSec: 25,         // 再生延遲（秒）
    count: 4,
    maxCount: 4,            // 族群曲線上限
    turnNoise: 0.004,       // 航向 noise 時間步進
    turnRate: 0.012,        // 每幀最大轉向 (rad)
    boundsMargin: 900,      // 距世界邊界此距離開始轉回 (cm)
    corpseMeat: 80,         // 屍體可食腐量
    corpseLife: 3600,       // 屍體存在幀數
    corpseSink: 0.45,       // 屍體身體下沉比例（相對身體中心高度）
    barWidth: 0.32, barHeight: 0.022, barLift: 0.2,  // 血量條（體長比例）
    colorCorpse: '#3a302a', colorBlood: '#d22a2a', colorParalysis: '#9b59ff', colorBarBg: '#202020',
    kinds: {
      // 惡魔蛙：黏滑壞死的暗色皮膚、發光膿皰、空洞眼窩、眉角與背棘、口吐黑霧；以「跳」移動
      frog: {
        length: 300, bloodMax: 80,
        body: { rx: 112, ryTop: 66, ryBot: 44, rz: 96, centerY: 72, superN: 2.3, rings: 30, sides: 34,
                bulges: [[0.5, 0.08, 0.3], [-0.55, 0.12, 0.3]], bellyTuck: 0, warts: 3.5, wartFreq: 0.09 },
        head: { x: 92, y: 88, rx: 64, ry: 40, rz: 82 },
        hop: { wait: [80, 220], crouchFrames: 14, crouch: 18, frames: 46, dist: 360, height: 170, pitchDeg: 20 },
        rear: { thigh: 80, shin: 82, foot: 72, r: 22, hip: [-70, 58, 76], rest: [-92, 10, 120] },   // 後腿三節（IK）
        front: { upper: 44, fore: 50, hand: 34, r: 13, shoulder: [56, 48, 60], rest: [122, 0, 96] },  // 前肢兩節（IK）
        squash: { k: 0.16, damp: 0.22, crouch: 0.14, stretch: -0.1, land: 0.09 },                    // 擠壓伸展彈簧
        throat: { rate: 0.004, amp: 0.35 },                                                          // 喉囊鼓脹
        spines: 9, teeth: 14, pustules: 70,
        // 雕塑場（SDF → Surface Nets）：格距、疣、皺褶、頸褶、眼窩、眼瞼
        sculpt: { cell: 3.0, band: 9, bmin: [-132, 12, -122], bmax: [172, 152, 122],
                  wartCell: 13, wartAmp: 3.4, wrinkleFreq: 0.05, wrinkleAmp: 1.8, folds: [44, 30], foldAmp: 3.2,
                  socketR: 15, lidR: 16, lidr: 6 },
        // 濕滑壞死皮膚（PBR 式）：底色／瘀斑／靜脈／壞死斑／腹色、凹凸、濕潤高光、清漆邊緣、次表面暖邊、膿皰光
        skin: { base: '#16140f', coat: '#3a341c', vein: '#4a1024', rot: '#57584a', belly: '#5a4636', rim: '#a8bcb0',
                sss: '#8a1e0e', glow: '#c6ff3a', bump: 2.4, wartFreq: 0.075, shine: [8, 160], clear: 0.55, sssAmt: 0.32, bellyY: 52 },
        // 口吐黑霧：兩側嘴角 + 口縫，先溢出再上升捲曲
        mist: { rate: 0.22, spill: 0.6, rise: [0.15, 0.45], size: [24, 70], life: [180, 300], curl: 0.012, curlFreq: 0.025, buoyancy: 0.0015 },
        colors: { skin: '#2e2a20', belly: '#6a5038', sick: '#6e6a26', pustule: '#b8ff3a', socket: '#050405', eyeGlow: '#4a7a5a',
                  mouth: '#ff3a12', horn: '#2a1a12', fang: '#d8cfb0' },
        slots: [ { u: 0.05, a: 0.0 }, { u: -0.25, a: 0.2 }, { u: -0.25, a: -0.2 }, { u: 0.2, a: 0.3 },
                 { u: 0.2, a: -0.3 }, { u: -0.5, a: 0.0 } ]
      },
      // 天啟戰馬：咆哮獅頭、焦黑皮甲與背甲、餘燼鬃毛與尾；四拍步行
      warhorse: {
        length: 620, bloodMax: 160,
        body: { rx: 200, ryTop: 90, ryBot: 82, rz: 84, centerY: 300, superN: 2.2, rings: 34, sides: 30,
                bulges: [[0.72, 0.16, 0.2], [-0.66, 0.14, 0.22]], bellyTuck: 0.2, ribs: 4, ribFreq: 9 },
        legs: { upper: 118, lower: 112, cannon: 64, hoof: 22, r: 30, hipX: 150, hipZ: 52, hipDrop: 30 },
        gait: { stride: 150, duty: 0.62, lift: 40, flexDeg: 75, offsets: [0.25, 0.75, 0, 0.5],   // 四拍步行：LH 0 → LF .25 → RH .5 → RF .75
                bob: 7, rollDeg: 2.2, pitchDeg: 1.2 },
        speed: 1.6,
        head: { k: 0.06, damp: 0.25, nodDeg: 4, lookDeg: 14, roarRaiseDeg: 16 },
        tail: { segs: 5, len: 46, r: 15, k: 0.08, damp: 0.2, swishDeg: 18, emberRate: 0.06 },
        roarEverySec: 5, roarFrames: 70, jawDeg: 34,
        mane: 220, plates: 7,
        colors: { hide: '#3a2a22', plate: '#5a463a', mane: '#5a220c', ember: '#ff5a1a', eye: '#ffcc33', hoof: '#0d0b0a',
                  fang: '#efe6cf', mouth: '#5a0a06' },
        slots: [ { u: 0.25, a: 0.0 }, { u: -0.1, a: 0.0 }, { u: -0.45, a: 0.0 }, { u: 0.1, a: 0.35 },
                 { u: 0.1, a: -0.35 }, { u: -0.3, a: 0.35 }, { u: -0.3, a: -0.35 } ]
      }
    },
    // 標本攝影棚（G）：暗色棚景、三點打光、轉台
    studio: { enabled: false,   // G 鍵標本攝影棚（展示惡魔蛙）；蛙已移除 → 關閉
              bg: '#0a090b', floor: '#060506', floorR: 420, camPos: [330, 150, 250], target: 62, spin: 0.006,
              ambient: [16, 14, 18],
              key: '#ffd8b0', keyDir: [-0.75, 0.5, -0.45],      // 主光：相機右上方（光行進方向，p5 座標 y 向下）
              rim: '#8fb0ff', rimDir: [0.7, 0.25, 0.65],        // 輪廓光：生物後方打回相機
              fill: '#3c3050', fillDir: [-0.2, -0.3, 0.9] },     // 補光：左下暗紫
    // 天鷹（空中掠食者）：金與火銅羽毛、神性的眼；高空盤旋，俯衝進蜂蝗群捕食
    eagle: {
      enabled: true,
      wingspan: 1400, bodyLen: 380,
      arm: 0.24, forearm: 0.36, hand: 0.4,                 // 翼骨三段占半翼展比例（肩 → 肘 → 腕 → 指尖）
      primaryLen: 320, featherScale: 1.0,
      cruiseY: 2500, circleR: 2400, speed: 7.5, diveSpeed: 15, turnRate: 0.03,
      diveEverySec: [14, 26], catchRadius: 220, maxCatch: 3, climbFrames: 220,
      threatRadius: 1100, threatForce: 10,                 // 蜂蝗感受到的威脅（推離 + 恐懼）
      flapRate: 0.07, flapAmpDeg: 30, flapAsym: 1.35, glideFrac: 0.55,   // 下拍快、上拍慢；一半時間滑翔
      foldMax: 0.55, lag: 0.55, sweepDeg: 6, dihedralDeg: 5, bodyBob: 10,
      primaries: 11, secondaries: 15, coverts: 3, tail: 13, contourRows: 16, contourAround: 14, hackles: 26,
      talons: { thigh: 62, tarsus: 72, toe: 26, claw: 22 },
      colors: { gold: '#ffd25a', bronze: '#9a3a10', deep: '#341204', beak: '#f4ead0', cere: '#e8b030', iris: '#ffe46a',
                pupil: '#120800', talon: '#e2b23a', claw: '#1a120a', glow: '#2e1a06' }
    }
  },

  // ─────────────────────────────────────────────────────────────────
  //  Stage 8 環境：人類消失 1 億年後的溫室超大陸（world.js / shaders.js）
  //  theme：'greenhouse' = 乳白溫室（預設，符合規格）｜'apocalypse' = 天啟（K 鍵切換）
  // ─────────────────────────────────────────────────────────────────
  env: {
    theme: 'greenhouse',
    sky: {
      radius: 9000, detailX: 48, detailY: 28,
      greenhouse: { zenith: '#b8702a', horizon: '#ffe2b0', ground: '#8a5a2c', cloud: '#ffe2a2', cloudDark: '#b0662a', glow: '#fff2c0' },   // 琥珀天空（Barlowe Belon）
      apocalypse: { zenith: '#1c0f0c', horizon: '#7a3018', ground: '#160a07', cloud: '#5a4038', cloudDark: '#0e0706', glow: '#ff7a30' },
      cloudScale: [1.6, 3.1, 5.7],   // 三層雲霧的空間頻率
      cloudSpeed: [0.000012, 0.000021, 0.000034],
      cloudAlpha: [0.55, 0.4, 0.3],
      cloudCover: 0.55,
      sunDir: [0.6, 0.17, -0.55], sunSize: 0.045, glowPow: 6,    // 溫室：太陽只是一團漫射亮光（不出現圓盤）
      moonDir: [-0.55, 0.3, 0.45], moonSize: 0.06,               // 天啟：黑太陽 + 血月
      corona: '#ffb060', moon: '#a8160c'
    },
    fog: {
      greenhouse: { color: '#ecd2a8', mul: 1.0 },   // 乳白偏琥珀的塵霾（Rayback／Belon 遠景）
      apocalypse: { color: '#3a1e14', mul: 1.2 }
    },
    light: {
      greenhouse: { ambient: [118, 82, 52], dir: [255, 206, 140], dirVec: [-0.6, 0.5, 0.55] },
      apocalypse: { ambient: [64, 36, 30], dir: [255, 120, 70], dirVec: [-0.3, 0.8, 0.5] }
    },
    terrain: {
      res: 160,
      salt: '#f3ede2', saltFreq: 0.0026, saltBand: [-10, 45], saltAmount: 0.85, saltEdge: [0.52, 0.62],   // 鹽結晶白斑：低窪鹽沼（Rayback 遠方的白色鹽灘）   // 鹽結晶白斑：近海平面的低地
      greenhouse: { low: '#a59a72', high: '#4f5a2c', marsh: '#6c6a44' },
      apocalypse: { low: '#2a1d18', high: '#14100e', marsh: '#3a2219' },
      ash: '#2b2622', burnGlow: '#ff6a1a',
      fissure: { freq: 0.0012, width: 0.06, color: '#ff5a10', intensity: 1.8 }   // 天啟：熔岩裂縫
    },
    water: {
      greenhouse: { shallow: '#9a6a34', deep: '#3e2412', alpha: 0.9, emissive: 0.0 },     // 泥黃硫水
      apocalypse: { shallow: '#ff6a18', deep: '#4a0804', alpha: 0.95, emissive: 1.0 },   // 火湖／血海
      fresnel: 4.0, rippleScale: 0.0045, rippleSpeed: 0.0005, rippleAmp: 0.18, glass: 0.25, extent: 9000
    },
    plants: {
      count: 40, minSpacing: 560, landMin: 8, lodDist: 3600, seed: 7, maxSlope: 0.6, cluster: 0.38,
      ventFrac: 0.18, moundFrac: 0.42,                   // 琥珀荒原：蒸氣噴口、侵蝕岩丘比例（其餘為碎岩柱）
      mound: { size: [0.22, 0.55], color: '#7e3c22' },   // Rayback 低矮渾圓的侵蝕岩丘
      shard: { height: [200, 650] },
      vent: { size: [0.16, 0.34], crust: '#d8b060', steamPerFrame: 0.22 },
      treeFern: { height: [650, 1150], trunkR: [16, 26], fronds: 11, frondLen: [360, 520], frondW: 70 },
      horsetail: { height: [450, 850], r: [12, 18], whorls: 7, needles: 10, needleLen: 90 },
      deadTree: { height: [500, 900], trunkR: [14, 24], depth: 3, branches: 3 },
      colors: { trunk: '#4a3c28', leaf: '#5b6c2c', leaf2: '#7b8a3a', horsetail: '#6f7a3a', dead: '#17120f', charred: '#1d1915' }
    },
    rocks: { count: 3, size: [90, 170], color: '#121010', seed: 11 },   // 湖中少量漂浮殼塊（真實熔岩湖幾乎沒有岩島）           // 天啟：黑色火山岩島
    frogs: { count: 3, length: 260, color: '#1a1714', pustule: '#b8ff3a', eyeGlow: '#3a5a4a', seed: 5 },  // 天啟：惡魔蛙
    meteor: { perSec: 0.35, speed: 55, length: 520, width: 26, color: '#ffb060' },  // 天啟：流星（落地點火）
    fire: {
      tickFrames: 4, burnTicks: [30, 60], spreadBase: 0.018, oxyRef: 0.21, oxyExp: 2.0,
      diagonal: 0.7, marshBand: 45, marshMoisture: 0.65, regrowTicks: 1300,
      particlesMax: 520, smokeMax: 240, updraftMax: 140, emitPerCell: 0.12,
      flameSize: [45, 120], flameRise: [1.4, 3.2], flameLife: [24, 52],
      smokeSize: [90, 220], smokeRise: [0.7, 1.5], smokeLife: [140, 260],
      flameSoft: 1.6, smokeSoft: 0.9, smokeAlpha: 55, mistAlpha: 42,   // 粒子柔邊與透明度
      updraftSize: [10, 22], updraftRise: [3, 6],
      sulfur: { greenhouse: 0.05, apocalypse: 0.35 },
      colors: { flame: '#ff6a12', core: '#ffd36a', sulfur: '#3a7bff', smoke: '#5a5048', toxic: '#8a7a1a', mist: '#4a3c58', updraft: '#fff1c8', steam: '#f2dcb8', lavaGlow: '#c8582c' },
      steamAlpha: 40,
      damage: 0.3, preyDamage: 0.12, flameHeight: 480,
      fearCell: 6, fearRadius: 1600
    },
    // 熱浪：createFramebuffer 場景 + filter shader；只扭曲地平線帶，且只扭曲深度在 hazeDepth 之外的遠景
    heat: { amp: 0.004, band: 0.07, freq: 55, speed: 0.0035, fireBoost: 0.6,
            framebuffer: true, hazeDepth: [1800, 5000], flipY: false },
    // 地下剖面（T）：垂直比例誇張；科技化石層只有幾公分厚
    section: {
      size: [240, 300, 240], lift: 420, seed: 3, distance: 650,   // 方塊在相機前方的距離 (cm)
      layers: [
        { name: '鹽殼', t: 10, color: '#efeadf', note: '溫室蒸發形成的鹽結晶殼' },
        { name: '泥炭', t: 55, color: '#3b2f22', note: '巨型蕨類堆積' },
        { name: '黏土', t: 60, color: '#8a6f52', note: '淺海鹽沼沉積' },
        { name: '科技化石層', t: 7, color: '#5d5a62', note: '人類世：塑膠微粒、鈽-239、金屬氧化物', tech: true },
        { name: '古海洋沉積', t: 80, color: '#6b6a5a', note: '人類世之前' },
        { name: '基岩', t: 88, color: '#2c2a28', note: '' }
      ],
      microplastics: 170, crystals: 16,
      plasticColors: ['#ff4f8b', '#3fc6ff', '#ffe14a', '#8cff6a', '#ffffff'],
      crystalColor: '#b5562a', pu: { color: '#7dff6a', size: 5 }
    },
    panel: { intervalMs: 300, todaySea: 0, ancientSea: 150, o2Today: 0.21 },
    pick: { radius: 160, ringColor: '#48dbfb' },

    // ── Stage 9：寫實化地形與地景區域（研究：heightmap-terrain-lab、terrain-erosion-3-ways、landscape-forge）──
    gen: {
      res: 160,                     // 高度圖解析度（遊玩區 ±world.size/2）
      warp: 900, warpFreq: 0.00022, // 域扭曲強度 (cm) 與頻率
      baseFreq: 0.00038, octaves: 5, // 旋轉八度 fBm
      ridgeAmp: 70, ridgeFreq: 0.0006, // 脊狀細節
      terraceStep: 26, terraceMix: 0.65,   // 層狀台階（Belon 層積岩台）
      droplets: 22000, dropLife: 40, inertia: 0.08, capacity: 4, deposit: 0.3, erode: 0.35, evap: 0.02, gravity: 4,
      thermalIters: 6, talus: 9,    // 熱侵蝕：相鄰格高差超過 talus (cm) 就崩落
      seed: 4242
    },
    zones: {
      glass: { x: -1550, z: -1450, r: 1150, y: 6, edge: 260, shore: { amp: 0.2, detail: 0.06, seed: 11 } },   // shore：不規則岸線     // 玻璃之海：鏡面水晶地，下方金紅火焰流動
      lake: { x: 1650, z: 1450, r: 900, y: -55, rim: 160, edge: 320, shore: { amp: 0.16, detail: 0.07, seed: 23 } },   // 火湖：火山口熔岩湖
      // 寶座：七層台基（簷口、壁柱）、正面長階、列柱環、高背王座、光環、七燈台、四角方尖碑
      throne: { x: -4300, z: -4100, base: 1500, tiers: 7, height: 1100, steps: 36, stairW: 240, columns: 14, colH: 260,
                haloR: 260, obelisk: 1500, color: '#e8b65a', glow: '#ffb02e' }
    },
    glass: { depth: 220, flowFreq: 0.0016, flowSpeed: 0.00012, gold: '#ffbf3a', crimson: '#c0121a', tint: '#d6e4ee',
             facetFreq: 0.006, reflect: 0.75 },
    // 硫磺火湖（參考 Erta Ale 熔岩湖、Ijen 藍火實拍）
    lava: {
      crust: '#1e1a17', sheen: '#6a6660',                  // 冷卻殼：暗灰黑 + 銀色光澤
      crack: '#ff5a0a', crackHot: '#fff0a0', rimGlow: '#ff7a14',   // 裂縫色階、沿岸白熱帶
      plateFreq: 0.0042, crackWidth: 0.05, warp: 0.55,     // 板塊大小、裂縫寬、邊界扭曲
      drift: 0.00002, ropeFreq: 38, hotSpots: 0.12, rimStrength: 1,   // 漂移速度、繩狀皺紋、熱點面積、沿岸白熱帶強度
      spatterPerFrame: 0.25, smokePerFrame: 0.5,
      // 硫磺藍火（Ijen）：坑緣噴口冒出、貼著坑壁往湖面流下的火舌
      sulfur: { vents: 9, flamesPerFrame: 4, flowSpeed: [1.2, 2.6], rise: 0.5, size: [50, 110], life: [40, 70], lift: 40, seed: 31, deposit: '#e8d23a' }
    },
    far: {
      res: 120, extent: 9000, inner: 2850,            // 遠景地形（遊玩區外）
      mountainAmp: 700, mountainFreq: 0.00016, terrace: 110, rampFrom: 4200, rampTo: 8000,   // 低矮層積台地（Belon 遠方地平線）
      // Belon 碎裂岩柱：錯位岩塊疊高、整群向同側傾斜
      spires: 16, spireH: [1600, 3800], spireW: [220, 420], spireRing: [3400, 7600],
      stumps: 34, stumpH: [300, 1000], stumpW: [120, 260], stumpRing: [3100, 6800],
      leanDeg: [6, 22], leanYaw: 0.5,
      // 弧形肋牆 [中心x, 中心z, 半徑, 起角, 終角, 高]
      walls: [[-900, 9200, 5200, -2.05, -1.2, 380], [2600, 9800, 6200, -2.2, -1.55, 300], [9000, -1500, 5600, 2.6, 3.4, 340]],
      ribGap: 36, wallColor: '#9a5a30',
      rock: '#8e4c2a', rockApoc: '#1c1412', seed: 99
    },
    material: {                      // 地形依坡度／高度／濕度混合
      rock: '#7a3c22', sand: '#c08848', wet: '#5a3420', moss: '#a0603a', grass: '#b8783e',   // 鏽紅／赭黃（無綠色）
      rockSlope: [0.28, 0.5], wetBand: 18, detailFreq: 0.012, macroFreq: 0.0009,
      strataFreq: 0.35, strataAmt: 0.6,                  // 層理色帶
      ripple: { freq: 0.05, amp: 0.16, angle: 0.6 },     // 風成沙紋（Rayback 地表）
      pebble: 0.35, crevice: 0.55                        // 礫石斑點、岩面暗裂隙
    },
    air: { sunCol: '#ffd88a', scatter: 0.75, fogHeight: 900 },   // 空氣透視：太陽散射與高度霧
    rays: { strength: 0.45, decay: 0.94, samples: 28, threshold: 0.78, vignette: 0.25 },
    wind: { amp: 18, rate: 0.0012 }
  },

  // 族群動態（Stage 5）
  population: {
    sampleEvery: 30,        // 每幾幀記錄一次族群曲線
    historyLen: 360,        // 曲線保留樣本數
    simSpeed: 1,            // 模擬倍速（每幀 update 次數）
    immigrateBelow: 10,     // 族群低於此數時有外來個體遷入（示範用，避免全滅）
    immigrateEverySec: 5,   // 遷入間隔（秒）
    simSpeedMax: 6
  },

  // 3D 空間世界環境與生態氣候 (world)
  world: {
    size: 6000,             // 3D 空間立方邊長 (cm, -3000 ~ +3000)
    seaLevel: 0,            // 基準海平面/地表高度 (cm，Y=0 為地表，+Y 向上為正)
    tempC: 40,              // 環境氣溫 (°C)
    oxygen: 0.30,           // 大氣含氧比率 (30%)
    fogDensity: 0.0002,     // 霧密度（所有材質共用：地形、蜂蝗、獵物、天鷹、玻璃、熔岩、粒子）；各主題再乘 env.fog[theme].mul
    fireChancePerSec: 0.02, // 環境每秒自燃/野火觸發機率
    gridCell: 60,           // 地表參考網格線間距 (cm)
    ceilingY: 1600,         // 飛行升限高度 (cm)
    boundaryMargin: 350,    // 邊界柔和避碰緩衝距 (cm)
    gridExtents: 3000,      // 地表網格邊界半徑 (cm)
    dustCount: 80,          // 大氣浮塵粒子數
    dustSpeed: 0.6,         // 浮塵微粒漂移速率 (cm/frame)
    dustSize: 3.5,          // 浮塵粒子渲染尺寸 (px)
    maxFires: 6,            // 同時存在最大野火處數
    fireDurationFrames: 240,// 野火燃燒壽命 (frames)
    colorSky: '#12100e',    // 天空背景底色
    colorFog: '#281d14',    // 荒漠熱氣霧霾色彩
    colorGround: '#1e1811', // 荒漠地表底色
    colorGrid: '#382a1d',   // 地表網格線色彩
    // Stage 5 地形：低丘 + 低於海平面處為淺鹽水（淺海鹽沼）
    terrain: {
      enabled: true,
      amp: 110,             // 起伏幅度 (cm)
      baseLift: 70,         // 整體抬升 (cm)：琥珀荒原以乾燥台地為主，只剩低窪硫水（區域盆地之外約 3%）
      seed: 1717, octaves: 3,  // 可重現的地形 noise（每次載入地形相同）
      freq: 0.00032,        // noise 空間頻率 (1/cm)
      offset: 37.1,         // noise 取樣偏移
      res: 64,              // 網格解析度
      colorLow: '#c9c0a2',  // 鹽灘
      colorHigh: '#5f5a38', // 草丘
      colorWater: '#6f8f96', waterAlpha: 110
    },
  },

  // 渲染與多層次細節 (render)
  render: {
    maxAgents: 150,         // 族群最大個體上限 (效能目標 100~150 個體維持 50+ FPS)
    appearance: 'species',  // Stage 2：'species' = 新物種外貌 | 'legacy' = 舊殼體+鱗片
    stressCount: 0,         // 外貌壓力測試：額外繪製的靜態個體數（0 = 關）
    stressSpacing: 260,     // 壓力測試個體間距 (cm)
    // Pixel-density render scale used by the UI slider and benchmark.
    renderScale: 1.0,
    renderScaleMin: 0.5,
    renderScaleMax: 1.5,
    renderScaleStep: 0.1,
    lod: {
      near: 600,            // 近景 High-LOD 距離門檻 (cm)
      far: 1800,            // 遠景 Low-LOD 距離門檻 (cm)
      mode: 'auto'          // 'auto' | 'high' | 'low'
    }
  },

  // 3D 相機系統參數 (camera)
  camera: {
    fov: 60,                // 視野垂直張角 (degrees)
    near: 1,                // 近裁剪面 (cm)
    far: 12000,             // 遠裁剪面 (cm)
    defaultMode: 'orbit',   // 預設模式：'orbit' (自由軌道) | 'follow' (跟隨個體) | 'topDown' (俯視)
    orbitDistance: 1600,    // 軌道視角預設相機距離 (cm)
    orbitElevation: 500,    // 軌道視角初始相機高度 (cm)
    followDistance: 320,    // 跟隨個體後方水平間隔 (cm)
    followElevation: 120,   // 跟隨個體上方垂直高度 (cm)
    followLerpSpeed: 0.08,  // 跟隨相機平滑追蹤插值係數
    topDownHeight: 2800,    // 俯視視角高度 (cm)
    topDownOffsetZ: 0.01,   // 俯視微量 Z 軸偏移以防止奇異點
    flockEye:    { x: 0, y: 2400, z: 4800 },   // 族群模式預設視角（世界座標）
    flockTarget: { x: 0, y: 500, z: 0 },
    // 漫步實驗室預設視角（世界座標，+Y 向上）：正對三條並排軌跡，適合直接截圖
    labEye:    { x: -150, y: 450, z: 1200 },  // x 左移 → 畫面右移，避開左側 HUD
    labTarget: { x: -150, y: 350, z: 0 }
  },

  // 3D 飛行動力學可調參數 (flight)
  flight: {
    flapFreq: 0.42,         // 基準拍翅頻率增量 (rad/frame)（Stage 6：0.18 → 0.42，約 4 Hz）
    wanderStrength: 0.14,   // 3D 球面徘徊操控力道
    noiseScale: 0.01,       // 噪聲時間步進 (t * 0.01)
    bankAmount: 2.2,        // 轉向側向加速度傾斜 (Banking) 增益係數
    wanderDistance: 80,     // 3D 徘徊前方導航球心前距 (cm)
    wanderRadius: 35,       // 3D 徘徊導航球半徑 (cm)
    crawlHeight: 30,        // 爬行狀態距離海平面高度 (cm；Stage 2 有腳後由 12 提高，避免腹部穿地)
    crawlSpeedMult: 0.3,    // 爬行狀態限速倍率 (降至 0.3 倍)
    hoverSpeedMult: 0.15,   // 懸停狀態限速倍率
    upLerpFactor: 0.08,     // 機體 Up 向量插值平滑率
    boundarySteerForce: 0.25,// 邊界柔和轉向最大作用力
    // ── Stage 1 驗收修正：防瞬間折返與姿態退化 ──
    minSpeedRatio: 0.55,    // FLY 最低速度 / 最高速度（速度不歸零 → 方向不會瞬間翻轉）
    maxPitchDeg: 35,        // 最大爬升/俯衝角（避免垂直飛行使 up ∥ forward）
    maxBankDeg: 45,         // 側傾角上限
    crawlStick: 0.15,       // 爬行貼地彈簧係數
    crawlVertDamp: 0.1,     // 爬行垂直速度阻尼
    floorForceMult: 1.8,    // 地面邊界力倍率（較天花板強）
    flapSpeedGain: 0.3,     // 拍翅頻率：速度增益
    flapEnergyGain: 0.1,    // 拍翅頻率：能量增益
    flapBase: 0.8,          // 拍翅頻率：基礎倍率
    crawlFlapMult: 0.2,     // 爬行拍翅倍率
    hoverFlapMult: 1.5,     // 懸停拍翅倍率
    pursueLead: 0.5,        // 攔截預測時間倍率
    initSpeedRatio: 0.8,    // 初始速度 / 散居最高速
    initVertDamp: 0.3,      // 初始垂直速度縮減
    trailAlphaMin: 15,      // 個體軌跡起點透明度
    trailAlphaMax: 230      // 個體軌跡末端透明度
  },

  // 3D 隨機漫步實驗室參數 (locomotionLab)
  locomotionLab: {
    trailLength: 400,       // 歷史軌跡長度 (frames，繪製最近 400 幀)
    spacingX: 400,          // X 方向並排偏移間距 (cm，x=-400, 0, +400)
    walkerSpeed: 3.2,       // 實驗體巡航速度 (cm/frame)
    randomTurnMagnitude: 1.0,// 純隨機：每幀加上的隨機單位向量長度（規格：單位向量）
    biasDir: { x: 0.77, y: 0.26, z: 0.58 }, // 帶偏向的固定方向（程式內正規化）
    biasStrength: 0.1,      // 偏置強度 bias = 0.1
    noiseLerp: 0.12,        // Noise 方向對速度的插值平滑率
    baseHeight: 350,        // 三條軌跡中心高度 (cm)
    trailAlphaMin: 25,      // 軌跡最舊點透明度
    trailAlphaMax: 255,     // 軌跡最新點透明度
    noiseTimeStep: 0.01,    // Perlin noise t 遞增步進 (t * 0.01)
    seedA: 100,             // A 軌跡隨機種子
    seedB: 200,             // B 軌跡隨機種子
    seedC_X: 12.34,         // C 軌跡 Noise X 種子
    seedC_Y: 56.78,         // C 軌跡 Noise Y 種子
    seedC_Z: 90.12,         // C 軌跡 Noise Z 種子
    boxBounds: 360,         // 各實驗區漫步活動範圍約束半徑 (cm)
    coneRadius: 10,         // 當前位置指示錐半徑 (cm)
    coneHeight: 28,         // 當前位置指示錐長度 (cm)
    trailStride: 4,         // 軌跡繪製取樣間隔（每 4 點取 1，效能修正）
    trailWeight: 1.0,       // 軌跡線條粗細 (px，效能修正：2 → 1)
    colorA: '#ff5555',      // A 純隨機色彩（紅）
    colorB: '#ffaa33',      // B 帶偏向色彩（橙黃）
    colorC: '#33ccff',      // C Perlin Noise 色彩（青藍）
    colorBounds: '#3a2e22'  // 實驗區邊界線框色
  },

  // 座標軸與除錯輔助物 (debug)
  debug: {
    showAxes: true,         // 是否顯示 RGB 座標軸指示物
    axesLength: 180,        // 座標軸長度 (cm，大於蜂蝗體長 120cm)
    axesWeight: 3.5,        // 座標軸線寬 (px)
    previewInfoKey: 'i',    // 物種預覽頁：切換左下角黑色資訊框的按鍵（網址加 ?info=0 則預設隱藏）
    showNormals: false,     // 是否顯示頂點法線
    showWireframe: false,   // 是否顯示多邊形線框
    normalLength: 6.0,      // 法線指示線段長度 (cm)
    spineWeight: 1.0,       // 脊線線粗 (px，效能修正：3 → 1)
    spineCtlRadius: 2.5,    // 脊線控制點小球半徑 (cm)
    spineCtlLon: 8,         // 控制點小球經線分段數
    spineCtlLat: 6,         // 控制點小球緯線分段數
    axesColorX: '#ff3333',  // +X 軸顏色（紅色）
    axesColorY: '#33ff33',  // +Y 軸顏色（綠色，指向正上方）
    axesColorZ: '#3388ff',  // +Z 軸顏色（藍色）
    spineColor: '#ffd700',  // 脊線色彩 (金色)
    normalColor: '#00ffff', // 法線色彩 (青藍)
    // θ 座標約定標線（裝甲接線除錯用：沿脊線四個固定 θ 方向的參考線）
    showThetaLines: false,    // 是否顯示 θ 標線（預設關閉，由除錯開關控制）
    litDebug: false,          // 甲胄除錯層改用 ambient + directional 照明
    scutesV2Test: false,      // 新版鱗片 surfaceFrame 單元測試（僅除錯 harness 開啟）
    thetaLineOffset: 2.5,     // θ 標線沿半徑外推量 (cm，避免沒入殼面)
    thetaLineWeight: 2.0,     // θ 標線線寬 (px)
    thetaLineSamples: 60,     // θ 標線沿脊線取樣數
    thetaColor0: '#ff0000',   // θ=0   標線色（紅）
    thetaColor90: '#00ff00',  // θ=π/2 標線色（綠）
    thetaColor180: '#0000ff',// θ=π   標線色（藍）
    thetaColor270: '#ffff00', // θ=3π/2 標線色（黃）
    // 裝甲除錯顯示色（noLights 不透明單色，不帶殼體材質）
    armorDebugScuteColor: '#ff00ff',   // 鱗甲板（shellGeom）洋紅
    armorDebugCrystalColor: '#00ffff', // 鹽結晶簇（crystalGeom）青色
    armorDebugTechFlakeColor: '#ffb347' // 科技化石碎片（techFlakeGeom）橘色
  },

  // 系統與效能擴充參數 (system)
  system: {
    initialPopulation: 120, // 初始生成個體數（介於 100~150 隻）
    minPopulation: 10,      // 最少個體數
    targetFps: 60,          // 目標幀率 (FPS)
    minAcceptableFps: 50,   // 效能警示門檻 (FPS)
    spatialGridCellSize: 180// 3D 空間分割網格大小 (cm)，供 O(N) 鄰居查詢加速
  },

  // 聲音（即時合成：sound-core.js / sound.js / sound-scene.js）
  sound: {
    on: true, key: 'n',                                   // N：靜音
    master: 0.95, creature: 1, swarm: 1, env: 0.5,        // 音量：總、近處蝗蜂、遠處族群、荒地
    moan: 1, scrape: 1,                                   // 低吟、刮翅的頻率倍率（0 = 不出現）
    earPull: 0.75, earMax: 4000,                          // 耳朵從鏡頭往注視點移動的比例與上限 (cm)
    huntReach: 0.4,                                       // 獵食中的個體，距離乘上這個倍率（越小傳得越遠）
    sizeSpread: 1.6                                       // 體型差異換成音高差異時的放大倍率
  },

  // 使用者介面 (ui)
  ui: {
    soundSliders: { vol: [0, 1.5, 0.05], rate: [0, 3, 0.1] },
    growSliders: { amount: [0, 2, 0.1], seed: [1, 9999, 1] },
    fontSize: 13,           // HUD 字體大小 (px)
    padding: 16,            // 畫面邊界邊距 (px)
    panelsKey: 'h',         // 切換隱藏所有黑色面板（HUD、lil-gui 設定、環境／族群／狩獵／呼吸面板）的按鍵
    panelsHidden: false,    // 啟動時是否隱藏（網址加 ?panels=0 也可預設隱藏）
    panelIds: ['hud-overlay', 'env-panel', 'flock-panel', 'hunt-panel', 'breath-panel'],
    hudBgColor: 'rgba(15, 15, 15, 0.82)', // HTML 疊加 HUD 面板背景色
    textColor: '#ffffff',   // 預設字體顏色
    accentColor: '#48dbfb', // 焦點高亮色
    warningColor: '#ff5555',// 警示色彩
    successColor: '#44ff44',// 正常指標綠色
    // 滑桿調節範圍（杜絕魔術數字）
    sliderFlapMin: 0.05,
    sliderFlapMax: 0.90,
    sliderFlapStep: 0.01,
    sliderWanderMin: 0.02,
    sliderWanderMax: 0.35,
    sliderWanderStep: 0.01,
    sliderNoiseMin: 0.001,
    sliderNoiseMax: 0.040,
    sliderNoiseStep: 0.001,
    sliderBankMin: 0.5,
    sliderBankMax: 5.0,
    sliderBankStep: 0.1,
    sliderWaistMin: 0.2,
    sliderWaistMax: 0.9,
    sliderWaistStep: 0.01,
    sliderThicknessMin: 0.5,
    sliderThicknessMax: 1.5,
    sliderThicknessStep: 0.01,
    sliderShingleMin: 0.0,
    sliderShingleMax: 0.20,
    sliderShingleStep: 0.005,
    sliderHeadScaleMin: 0.5,
    sliderHeadScaleMax: 2.0,
    sliderHeadScaleStep: 0.05,
    sliderTiltMin: 0,
    sliderTiltMax: 30,
    sliderTiltStep: 1,
    sliderAspectMin: 1.0,
    sliderAspectMax: 2.5,
    sliderAspectStep: 0.05,
    sliderBluntnessMin: 0.3,
    sliderBluntnessMax: 1.5,
    sliderBluntnessStep: 0.05,
    sliderSlopeMaxMin: 0.2,
    sliderSlopeMaxMax: 2.0,
    sliderSlopeMaxStep: 0.05,
    sliderOverlapRowMin: 0.2,
    sliderOverlapRowMax: 0.8,
    sliderOverlapRowStep: 0.05,
    sliderOverlapSideMin: 1.0,
    sliderOverlapSideMax: 1.6,
    sliderOverlapSideStep: 0.05,
    sliderKeelHeightMin: 0.4,
    sliderKeelHeightMax: 1.2,
    sliderKeelHeightStep: 0.05,
    sliderTailCutoffMin: 0.80,
    sliderTailCutoffMax: 0.98,
    sliderTailCutoffStep: 0.01,
    sliderEdgeTaperMin: 0.2,
    sliderEdgeTaperMax: 1.0,
    sliderEdgeTaperStep: 0.05,
    breathPanelIntervalMs: 250, // 呼吸量測面板更新間隔
    flockSliders: { count: [10, 150, 1], cursorHeight: [50, 1500, 10], preyCount: [0, 10, 1], simSpeed: [1, 6, 1],
                    blend: [0, 1, 0.01], flatten: [0, 1, 0.05], weight: [0, 3, 0.05], migrate: [0, 2, 0.05], affinity: [0, 1, 0.05] },
    huntChart: { w: 420, h: 120 },
    clickSlop: 6,                // 點擊判定：按下到放開移動 < 6px
    envSliders: { oxygen: [0.15, 0.4, 0.01], fireChance: [0, 0.5, 0.01], heatAmp: [0, 0.012, 0.0005] },
    // Stage 2 物種外貌滑桿範圍 [min, max, step]
    anatomySliders: {
      phasePreview: [-1, 1, 0.01],
      stressCount: [0, 149, 1],
      wingAlpha: [0.05, 0.8, 0.01],
      flapAmpDeg: [0, 70, 1],
      eyeGlow: [0, 2, 0.05],
      blotchAmount: [0, 1, 0.01],
      midStripe: [0, 1, 0.01],
      iridescence: [0, 1, 0.01],
      breathAmp: [0, 3, 0.05],
      waveGain: [0, 3, 0.05],
      waveSteer: [0, 30, 0.5],
      seamGlow: [0, 2, 0.05]
    }
  }
};

// 確保在瀏覽器環境掛載於 window 物件
// STAGE14 morph controls + parts catalogue (new fields only; existing fields untouched)
// zone: u = arc length 0 (head) .. 1 (tail); theta = 0 dorsal .. PI ventral (per side)
SPEC.morph = {
  seed: 42,
  chaos: 0.6,        // 0 = regular, 1 = extremely irregular
  asymmetry: 0.5,    // left / right difference
  mismatch: 0.5,     // part size disharmony
  redundancy: 0.4,   // number of surplus parts
  damage: 0.3,       // breaks and healed scars
  age: 0.5,          // wear and crystal crust
  // STAGE14B body radius modulation (legacy buildBody / surfaceFrame); every strength x chaos
  body: {
    enabled: true,
    rings: 80,                                                    // loft rings while morph is active
    ridges:      { on: true, amp: 0.06, freqU: 0.025, freqTheta: 0.11 },   // ridged multifractal, ~6% radius
    terrace:     { on: true, amp: 0.07, freq: 0.035, soft: 0.25 },        // 3..5 steps (seeded)
    cracks:      { on: true, depth: 0.02, cell: 7, width: 0.9 },         // voronoi grooves (cm)
    lumps:       { on: true, count: [5, 9], height: [0.35, 0.65], k: 0.15 },  // smooth-max k = 0.15 r
    mirrorBreak: { on: true, amount: 1.0 }                         // x asymmetry
  }
};
SPEC.morphSliders = {
  seed: [0, 9999, 1], chaos: [0, 1, 0.01], asymmetry: [0, 1, 0.01], mismatch: [0, 1, 0.01],
  redundancy: [0, 1, 0.01], damage: [0, 1, 0.01], age: [0, 1, 0.01]
};
(function () {
  const PI = Math.PI;
  const always = { state: 'ALWAYS', poseRest: 0, poseActive: 1 };
  const on = (state) => ({ state, poseRest: 0, poseActive: 1 });
  const lod = (mid) => ({ near: true, mid, far: false });
  // STAGE X-4a: module names now refer to parts-geometry.js modules; params.midline = single part on theta 0 / PI
  const P = (id, module, uMin, uMax, tMin, tMax, countRange, sideRule, reveal, colorTag, mid, params) => ({
    id, module, enabled: true, zone: { uMin, uMax, thetaMin: tMin * PI, thetaMax: tMax * PI },
    countRange, sideRule, params: params || {}, reveal, colorTag, lod: lod(mid)
  });
  SPEC.parts = [
    P('dorsalSpines', 'spine',       0.22, 0.88, 0.22, 0.48, [3, 5], 'mirror',      always,     'plate', true,  { mod: { length: 9 } }),
    P('headHorns',    'spine',       0.05, 0.16, 0.15, 0.50, [2, 3], 'oneSideOnly', always,     'plate', true,  { mod: { length: 16 }, yawBase: Math.PI }),   // horns sweep forward, clear of the thorax hump
    P('foreBlades',   'blade',       0.22, 0.30, 0.62, 0.80, [1, 1], 'mirror',      on('HUNT'), 'amber', true,  { extra: 0 }),
    P('backPlumes',   'plume',       0.28, 0.46, 0.10, 0.35, [1, 1], 'independent', on('HUNT'), 'plate', true,  { mod: { curve: 0.12 }, yawBase: Math.PI * 0.5 }),
    P('airSacs',      'sac',         0.55, 0.85, 0.40, 0.65, [1, 2], 'independent', on('HEAT'), 'membrane', true),
    P('chimneys',     'stack',       0.33, 0.60, 0.15, 0.45, [1, 1], 'independent', on('HEAT'), 'amber', true),
    P('hooks',        'hook',        0.60, 0.95, 0.30, 0.70, [2, 4], 'independent', always,     'dark',  false),
    P('dorsalSail',   'sail',        0.55, 0.78, 0.00, 0.00, [1, 1], 'mirror',      on('HUNT'), 'membrane', true,  { midline: 'dorsal', extra: 0 }),
    P('eyeClusters',  'eyeCluster',  0.12, 0.28, 0.30, 0.60, [1, 1], 'oneSideOnly', always,     'cyan',  true),
    P('algae',        'algaeMat',    0.06, 0.95, 0.72, 0.95, [2, 3], 'independent', always,     'green', false),
    P('crystals',     'crystalMass', 0.25, 0.90, 0.15, 0.60, [1, 2], 'independent', always,     'white', true),
    P('ovipositor',   'ratchetOvi',  0.95, 0.99, 1.00, 1.00, [1, 1], 'mirror',      on('HUNT'), 'dark',  true,  { midline: 'ventral', extra: 0 }),
    P('bellyWindow',  'window',      0.58, 0.78, 1.00, 1.00, [1, 1], 'mirror',      always,     'membrane', false, { midline: 'ventral', extra: 0 }),
    P('tailSpines',   'spine',       0.80, 0.96, 0.20, 0.60, [1, 3], 'independent', always,     'dark',  true,  { mod: { length: 9 } }),
    P('mouthNeedle',  'spine',       0.004, 0.012, 0.00, 0.00, [1, 1], 'mirror',     on('HUNT'), 'amber', true,  { midline: 'dorsal', extra: 0, mod: { length: 22, radius: 1.1, curve: 0.04 } })
  ];
  // STAGE X-4b pose metadata: type = SPEC.partsPose channel; rest / active = module params at pose 0 / 1
  const pose = (type, rest, active) => ({ type, rest, active });
  const byId = Object.fromEntries(SPEC.parts.map((p) => [p.id, p]));
  byId.foreBlades.params.pose  = pose('fold',    { foldAngle: 1.35 }, { foldAngle: 0 });
  byId.airSacs.params.pose     = pose('inflate', { inflate: 0.15 },   { inflate: 1 });
  byId.dorsalSail.params.pose  = pose('erect',   { spread: 0.2 },     { spread: 1 });
  byId.chimneys.params.pose    = pose('flare',   { flare: 0 },        { flare: 1 });
  byId.backPlumes.params.pose  = pose('spread',  { spread: 0.15 },    { spread: 1 });
  byId.mouthNeedle.params.pose = pose('extend',  { extend: 0.1 },     { extend: 1 });
  byId.ovipositor.params.pose  = pose('sheath',  { extend: 0.15 },    { extend: 1 });
  byId.bellyWindow.params.pose = pose('feed',    null,                null);   // colour only (red flush)
})();
// STAGE X-4b state-driven part poses (vertex shader morph; no geometry rebuild)
SPEC.partsPose = {
  state: 'auto',          // 'auto' = from creature.huntMode when present, else WANDER; or a manual state below
  states: ['auto', 'WANDER', 'CURIOUS', 'HUNT', 'STRIKE', 'RECOVER', 'FEED', 'LAY_EGGS'],
  // target 0..1 per pose channel and state (missing = 0)
  targets: {
    WANDER: {}, CURIOUS: {},
    HUNT:     { inflate: 1, fold: 1, spread: 0.7 },            // windup: sacs inflate, blades unfold
    STRIKE:   { extend: 1, fold: 1, inflate: 0.5 },            // proboscis needle fully extended
    RECOVER:  { erect: 1, inflate: 0.3, spread: 0.5 },         // sail raised to dump heat
    FEED:     { feed: 1, flare: 1 },                           // belly window flushes red, salt gland drips
    LAY_EGGS: { sheath: 1 }
  },
  // per channel spring: delay (s) before reacting, overshoot fraction (0.16 -> zeta ~ 0.5), omega (rad/s)
  spring: {
    fold:    { delay: 0.15, overshoot: 0.20, omega: 9 },
    inflate: { delay: 0.00, overshoot: 0.16, omega: 5 },
    erect:   { delay: 0.35, overshoot: 0.12, omega: 6 },
    flare:   { delay: 0.20, overshoot: 0.16, omega: 7 },
    spread:  { delay: 0.25, overshoot: 0.25, omega: 8 },
    extend:  { delay: 0.05, overshoot: 0.18, omega: 14 },
    sheath:  { delay: 0.40, overshoot: 0.10, omega: 5 },
    feed:    { delay: 0.10, overshoot: 0.05, omega: 4 }
  },
  drip: { rate: 0.7, len: 4 }   // salt drip: cycles per second, fall length (cm)
};
// STAGE X-6 bestiary: mutation + silhouette gate
SPEC.bestiary = {
  count: 12, maxCandidates: 60,           // accepted specimens, generation attempts
  sigma: 0.08, structuralChance: 0.6,     // gaussian sigma (8 %), chance of one structural mutation
  fbSize: 256, viewHalf: 85,              // silhouette framebuffer px, orthographic half extent (cm)
  minPartWidth: 0.6,                      // cm
  maxComplexityRatio: 2.0,                // full-silhouette P^2/A over the body-only P^2/A (mean of 3 views)
  minPrimaryShare: 0.7,                   // body shell (+ scutes, warts) area / full silhouette area (mean of 3 views)
  penetrationTol: 0.4,                    // cm inside the shell beyond the embedded root counts as penetration
  paper: '#f1ece0', grid: [4, 3], cell: [170, 125],
  stateColor: { WANDER: '#8c8c8c', CURIOUS: '#6f93b8', HUNT: '#e09a30', STRIKE: '#d2402a', RECOVER: '#c9b27a', FEED: '#b3263a', LAY_EGGS: '#7a5a9a', auto: '#8c8c8c' },
  tagColor: { dark: '#8a9a4b', plate: '#e6dcc2', amber: '#f0a030', cyan: '#3fb6c8', green: '#2f5a2a', white: '#f7f5ee', membrane: '#c88a6a' }
};
// STAGE X-4a layer colours (one fill per layer; rgba arrays for translucent layers)
SPEC.partsRender = {
  opaque: '#3a2c22', glow: '#ffb347', glowEmissive: '#c06010',
  membrane: [200, 120, 70, 140], decal: [90, 150, 80, 170],
  // STAGE X-5 material rules: tag codes used by the parts material (uTag[partId])
  tagCode: { dark: 0, plate: 1, amber: 2, cyan: 3, green: 4, white: 5, membrane: 6 },
  amberMaxFrac: 0.08          // amber glow area <= 8 % of the creature's visible surface (geometric estimate)
};

if (typeof window !== 'undefined') {
  window.SPEC = SPEC;
}

// 支援 CommonJS / 模組環境
if (typeof module !== 'undefined' && module.exports) {
  module.exports = SPEC;
}
