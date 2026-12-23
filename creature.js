/**
 * creature.js
 * 3D 蜂蝗活體飛行類別 (Locust)：
 * 1. 運動學：3D 向量位置、速度、加速度，實作 steering (seek / wander / pursue)
 * 2. 噪聲球面徘徊 (Wander on Sphere)：在速度前方導航球面上以 Perlin noise 動態移動目標點
 * 3. 正交基底姿態矩陣 (applyMatrix)：
 *    由速度建立 (forward, right, up) 正交基底，up 朝世界向上緩慢插值並依側向加速度傾斜 (banking)，
 *    全程使用 applyMatrix 套用矩陣，嚴禁使用歐拉角
 * 4. 動力學起伏與拍翅：沿 up 向量疊加 sin(flapPhase) 起伏與噪聲微顫，flapFreq 隨速度與能量調變
 * 5. 狀態機：FLY (飛行) / HOVER (懸停) / CRAWL (貼地爬行且限速 0.3 倍)
 * 6. 柔性邊界處理：世界邊界與高度限制施加向內柔和向心力
 * 所有數值嚴格由 SPEC 物件讀取，禁止硬編碼數值。
 */

class Creature {
  /**
   * @param {number} x - X 座標 (cm)
   * @param {number} y - Y 座標 (cm, +Y 向上)
   * @param {number} z - Z 座標 (cm)
   * @param {string} [initialPhase='solitary'] - 'solitary' | 'swarm'
   * @param {number} [seed=0] - 個體隨機異質種子（決定 buildBody/buildArmor 差異）
   */
  constructor(x, y, z, initialPhase = 'solitary', seed = 0) {
    this.pos = createVector(x, y, z);
    this.seed = seed;
    this.vel = p5.Vector.random3D().mult(SPEC.phase.solitary.maxSpeed * SPEC.flight.initSpeedRatio);
    this.vel.y *= SPEC.flight.initVertDamp; // 初始垂直速度平緩
    this.acc = createVector(0, 0, 0);

    // 姿態矩陣正交基底 (Forward, Up, Right)
    this.currentUp = createVector(0, 1, 0);
    // 初始 up 先對初速正交化，避免第一幀姿態突跳
    const fwd0 = this.vel.copy().normalize();
    this.currentUp.sub(p5.Vector.mult(fwd0, this.currentUp.dot(fwd0))).normalize();

    // 噪聲計時器
    this.wanderTimer = random(1000);
    this.jitterTimer = random(1000);

    // 拍翅與垂直起伏相位
    this.flapPhase = random(TWO_PI);
    this.currentFlapFreq = SPEC.flight.flapFreq;
    this.bobOffset = 0;
    this.energy = SPEC.energy.max;

    // 行為狀態機：'FLY' | 'HOVER' | 'CRAWL'
    this.state = 'FLY';

    // 相變屬性
    this.phaseType = initialPhase;
    this.phaseRatio = initialPhase === 'swarm' ? 1.0 : 0.0;
    this.crowdCounter = 0;

    // 歷史軌跡 (供單隻跟隨與平滑檢驗)
    this.trail = [];

    // 預先計算軌跡各位置之漸層色（避免每幀 color() 物件配置）
    this.trailStrokeColors = [];
    for (let i = 0; i <= SPEC.locomotionLab.trailLength; i++) {
      const c = color(SPEC.phase.solitary.bodyColor);
      c.setAlpha(map(i, 0, SPEC.locomotionLab.trailLength, SPEC.flight.trailAlphaMin, SPEC.flight.trailAlphaMax));
      this.trailStrokeColors.push(c);
    }
  }

  /**
   * 取得當前狀態下之最大速限
   * @returns {number}
   */
  getMaxSpeed() {
    // speedMul：族群模式的速度隨機波動（蚊群 ±40%），預設 1
    const baseSpeed = lerp(SPEC.phase.solitary.maxSpeed, SPEC.phase.swarm.maxSpeed, this.phaseRatio)
      * (this.speedMul !== undefined ? this.speedMul : 1);
    if (this.state === 'CRAWL') {
      // CRAWL 時限速為 0.3 倍
      return baseSpeed * SPEC.flight.crawlSpeedMult;
    } else if (this.state === 'HOVER') {
      return baseSpeed * SPEC.flight.hoverSpeedMult;
    }
    return baseSpeed;
  }

  /**
   * 取得最大轉向操控力
   * @returns {number}
   */
  getMaxForce() {
    return lerp(SPEC.phase.solitary.maxForce, SPEC.phase.swarm.maxForce, this.phaseRatio);
  }

  /**
   * 設定狀態 (FLY / HOVER / CRAWL)
   * @param {string} newState
   */
  setState(newState) {
    if (newState === 'FLY' || newState === 'HOVER' || newState === 'CRAWL') {
      this.state = newState;
    }
  }

  applyForce(force) {
    this.acc.add(force);
  }

  /**
   * 3D 尋標操控力 (Seek)
   * @param {p5.Vector} target
   * @returns {p5.Vector}
   */
  seek3D(target) {
    const desired = p5.Vector.sub(target, this.pos);
    const d = desired.mag();
    if (d > 0) {
      desired.setMag(this.getMaxSpeed());
      const steer = p5.Vector.sub(desired, this.vel);
      steer.limit(this.getMaxForce());
      return steer;
    }
    return createVector(0, 0, 0);
  }

  /**
   * 3D 攔截追逐操控力 (Pursue)
   * @param {p5.Vector} targetPos
   * @param {p5.Vector} targetVel
   * @returns {p5.Vector}
   */
  pursue3D(targetPos, targetVel) {
    const d = p5.Vector.dist(this.pos, targetPos);
    const predictionTime = d / this.getMaxSpeed();
    const predictedTarget = p5.Vector.add(targetPos, p5.Vector.mult(targetVel, predictionTime * SPEC.flight.pursueLead));
    return this.seek3D(predictedTarget);
  }

  /**
   * 3D 球面噪聲徘徊操控力 (Wander on Sphere)
   * 在速度前方小球面上以 noise 移動目標點
   * @param {number} [customStrength]
   * @param {number} [customNoiseScale]
   * @returns {p5.Vector}
   */
  wander3D(customStrength, customNoiseScale) {
    const strength = customStrength !== undefined ? customStrength : SPEC.flight.wanderStrength;
    const timeStep = customNoiseScale !== undefined ? customNoiseScale : SPEC.flight.noiseScale;

    this.wanderTimer += timeStep;

    const fwd = this.vel.copy().normalize();
    if (fwd.mag() === 0) fwd.set(1, 0, 0);

    // 速度前方小球中心
    const sphereCenter = p5.Vector.add(this.pos, p5.Vector.mult(fwd, SPEC.flight.wanderDistance));

    // 球面極座標角 (由 2D Perlin Noise 驅動)
    const theta = noise(this.wanderTimer) * TWO_PI;
    const phi = (noise(this.wanderTimer + 42.17) - 0.5) * PI;

    // 計算局部正交基底
    const worldUp = createVector(0, 1, 0);
    let right = p5.Vector.cross(fwd, worldUp);
    if (right.mag() === 0) right = createVector(0, 0, 1);
    right.normalize();
    const up = p5.Vector.cross(right, fwd).normalize();

    // 球面上偏移點
    const r = SPEC.flight.wanderRadius;
    const sphereTarget = sphereCenter.copy()
      .add(p5.Vector.mult(right, r * Math.cos(phi) * Math.sin(theta)))
      .add(p5.Vector.mult(up, r * Math.sin(phi)))
      .add(p5.Vector.mult(fwd, r * Math.cos(phi) * Math.cos(theta)));

    // 直接以 wanderStrength 限制轉向力（若先經 seek3D 會被 maxForce 截斷，滑桿失效）
    const desired = p5.Vector.sub(sphereTarget, this.pos).setMag(this.getMaxSpeed());
    const steer = p5.Vector.sub(desired, this.vel);
    steer.limit(strength);
    return steer;
  }

  /**
   * 柔性邊界處理：世界邊界用柔性轉向（接近邊界時施加向內的力），並限制高度範圍
   * @param {World} world
   * @returns {p5.Vector}
   */
  avoidWorldBounds(world) {
    const halfSize = SPEC.world.size * 0.5;
    const margin = SPEC.world.boundaryMargin;
    const maxForce = SPEC.flight.boundarySteerForce;
    const steer = createVector(0, 0, 0);

    // X 軸邊界
    if (this.pos.x < -halfSize + margin) {
      const forceMag = map(this.pos.x, -halfSize, -halfSize + margin, maxForce, 0);
      steer.x += forceMag;
    } else if (this.pos.x > halfSize - margin) {
      const forceMag = map(this.pos.x, halfSize - margin, halfSize, 0, maxForce);
      steer.x -= forceMag;
    }

    // Z 軸邊界
    if (this.pos.z < -halfSize + margin) {
      const forceMag = map(this.pos.z, -halfSize, -halfSize + margin, maxForce, 0);
      steer.z += forceMag;
    } else if (this.pos.z > halfSize - margin) {
      const forceMag = map(this.pos.z, halfSize - margin, halfSize, 0, maxForce);
      steer.z -= forceMag;
    }

    // Y 軸高度範圍限制 (seaLevel ~ ceilingY)
    if (this.state === 'CRAWL') {
      // 貼地爬行：強力貼附地表，壓制垂直跳動
      const targetY = SPEC.world.seaLevel + SPEC.flight.crawlHeight;
      const diffY = targetY - this.pos.y;
      steer.y += diffY * SPEC.flight.crawlStick;
      steer.limit(maxForce);
      return steer;
    }
    if (this.pos.y < SPEC.world.seaLevel + margin) {
      const forceMag = map(this.pos.y, SPEC.world.seaLevel, SPEC.world.seaLevel + margin, maxForce * SPEC.flight.floorForceMult, 0);
      steer.y += forceMag;
    } else if (this.pos.y > SPEC.world.ceilingY - margin) {
      const forceMag = map(this.pos.y, SPEC.world.ceilingY - margin, SPEC.world.ceilingY, 0, maxForce);
      steer.y -= forceMag;
    }

    if (steer.magSq() === 0) return steer;
    // 柔性轉向（Reynolds containment）：期望速度 = 目前速度 + 向內分量，再維持原速率；
    // 轉向力 = 期望 − 目前 → 只改方向不煞車，因此不會減速到零而瞬間折返
    const speed = Math.max(this.vel.mag(), this.getMaxSpeed() * SPEC.flight.minSpeedRatio);
    const desired = p5.Vector.add(this.vel, p5.Vector.mult(steer, speed / maxForce)).setMag(speed);
    const turn = p5.Vector.sub(desired, this.vel);
    turn.limit(Math.min(steer.mag(), maxForce));
    return turn;
  }

  /**
   * 物理與動力學更新
   * @param {number} [customFlapFreq]
   * @param {number} [customBankAmount]
   */
  update(customFlapFreq, customBankAmount) {
    const bankMult = customBankAmount !== undefined ? customBankAmount : SPEC.flight.bankAmount;
    const baseFlapFreq = customFlapFreq !== undefined ? customFlapFreq : SPEC.flight.flapFreq;

    // 1. 側向加速度計算 (用於 Banking 傾斜姿態)
    const fwd = this.vel.copy().normalize();
    if (fwd.mag() === 0) fwd.set(1, 0, 0);

    const worldUp = createVector(0, 1, 0);
    let right = p5.Vector.cross(fwd, worldUp);
    if (right.mag() === 0) right = createVector(0, 0, 1);
    right.normalize();

    // 側向加速度分量
    const lateralAccel = p5.Vector.dot(this.acc, right);

    // 2. 物理積分
    this.vel.add(this.acc);
    this.vel.limit(this.getMaxSpeed());

    if (this.state === 'CRAWL') {
      this.vel.y *= SPEC.flight.crawlVertDamp; // 爬行狀態垂直阻尼
    } else {
      // 爬升/俯衝角上限：避免近乎垂直飛行（up 與 forward 平行 → 姿態退化）
      const horiz = Math.hypot(this.vel.x, this.vel.z);
      const maxVy = Math.max(horiz, 1e-6) * Math.tan(radians(SPEC.flight.maxPitchDeg));
      this.vel.y = constrain(this.vel.y, -maxVy, maxVy);
      // FLY 最低速度：速率不歸零，方向就不會瞬間翻轉
      if (this.state === 'FLY') {
        const minSpeed = this.getMaxSpeed() * SPEC.flight.minSpeedRatio;
        if (this.vel.mag() < minSpeed) {
          if (this.vel.magSq() === 0) this.vel.set(1, 0, 0);
          this.vel.setMag(minSpeed);
        }
      }
    }

    this.pos.add(this.vel);
    this.acc.mult(0);

    // 3. 姿態基底更新：Up 向量朝向世界向上插值，並依側向加速度傾斜 (Banking)
    let idealUp = p5.Vector.cross(right, fwd).normalize();

    // 側傾角計算 (弧度)
    const maxBank = radians(SPEC.flight.maxBankDeg);
    const bankAngle = constrain(-lateralAccel * bankMult, -maxBank, maxBank);
    const cosB = Math.cos(bankAngle);
    const sinB = Math.sin(bankAngle);

    // 繞 forward 軸旋轉 Up 向量實現機身側傾
    const bankedUp = p5.Vector.add(
      p5.Vector.mult(idealUp, cosB),
      p5.Vector.mult(right, -sinB)
    ).normalize();

    // 姿態平滑插值 (防止瞬間猛烈翻滾)
    this.currentUp.lerp(bankedUp, SPEC.flight.upLerpFactor);
    // Gram–Schmidt：移除 up 在 forward 上的分量，確保基底永遠正交
    const fwdNow = this.vel.copy().normalize();
    if (fwdNow.magSq() > 0) {
      this.currentUp.sub(p5.Vector.mult(fwdNow, this.currentUp.dot(fwdNow)));
    }
    if (this.currentUp.magSq() < 1e-8) this.currentUp.set(0, 1, 0);
    this.currentUp.normalize();

    // 4. 拍翅頻率：隨速度與能量變化
    const speedRatio = this.vel.mag() / this.getMaxSpeed();
    const energyRatio = this.energy / SPEC.energy.max;

    if (this.state === 'CRAWL') {
      this.currentFlapFreq = baseFlapFreq * SPEC.flight.crawlFlapMult; // 爬行微動
    } else if (this.state === 'HOVER') {
      this.currentFlapFreq = baseFlapFreq * SPEC.flight.hoverFlapMult; // 懸停高速拍動
    } else {
      this.currentFlapFreq = baseFlapFreq * (SPEC.flight.flapBase
        + SPEC.flight.flapSpeedGain * speedRatio + SPEC.flight.flapEnergyGain * energyRatio);
    }
    this.flapPhase += this.currentFlapFreq;

    // 5. 身體上下起伏：沿 up 方向 sin(flapPhase) 小幅位移 + noise 微顫
    this.jitterTimer += SPEC.body.jitterSpeed;
    //    （升力在下拍時最大 → 位移由 BodyWave.heave 給定：下拍中點最低，不是翅膀舉高時最高）
    const heave = typeof BodyWave !== 'undefined' ? BodyWave.heave(this.flapPhase) : Math.sin(this.flapPhase);
    const mainBob = heave * SPEC.body.bobAmplitude;
    const microTremble = (noise(this.jitterTimer) - 0.5) * SPEC.body.jitterStrength;
    this.bobOffset = this.state === 'CRAWL' ? 0 : (mainBob + microTremble);

    // 6. 能量微耗
    this.energy = Math.max(0, this.energy - SPEC.energy.flapCost);

    // 7. 記錄 3D 軌跡 (最新 400 幀)
    this.trail.push(this.pos.copy());
    if (this.trail.length > SPEC.locomotionLab.trailLength) {
      this.trail.shift();
    }
  }

  /**
   * 渲染 3D 個體：正交基底矩陣變換 (applyMatrix) + 簡單流線錐體代表個體
   * @param {GeometryManager} geomManager
   * @param {number} distanceToCamera
   */
  /**
   * STAGE X-4b: advance this creature's part pose springs once per frame (no allocations) and return uPose.
   * State: SPEC.partsPose.state, or with 'auto' mapped from this.huntMode (no behaviour module -> WANDER).
   */
  _updatePartPose() {
    if (typeof PartPoseState === 'undefined') return null;
    if (!this.partPose) { this.partPose = new PartPoseState(); this.partPose.cpuMs = 0; }
    if (this._poseFrame === frameCount) return this.partPose.out;
    this._poseFrame = frameCount;
    let st = SPEC.partsPose.state;
    if (st === 'auto') {
      const hm = this.huntMode;
      st = hm === 'CHASE' ? 'HUNT' : hm === 'PARALYZE' ? 'STRIKE' : hm === 'FEED' ? 'FEED'
        : hm === 'LAY_EGGS' ? 'LAY_EGGS' : hm === 'DETECT' ? 'CURIOUS' : 'WANDER';
    }
    const t0 = performance.now();
    const out = this.partPose.update(deltaTime / 1000, st);
    this.partPose.cpuMs = this.partPose.cpuMs * 0.95 + (performance.now() - t0) * 0.05;
    return out;
  }

  render(geomManager, distanceToCamera) {
    push();

    // 1. 計算正交基底 (Forward, Up, Right)
    const fwd = this.vel.copy().normalize();
    if (fwd.mag() === 0) fwd.set(1, 0, 0);

    const right = p5.Vector.cross(fwd, this.currentUp).normalize();
    const up = p5.Vector.cross(right, fwd).normalize();

    // 沿 up 方向施加起伏位移
    const renderPos = p5.Vector.add(this.pos, p5.Vector.mult(up, this.bobOffset));

    // 2. 套用 4x4 正交變換矩陣 (applyMatrix，不使用歐拉角)
    // Model 空間約定：+X 為前進尖端方向, +Y 為背側上方, +Z 為右側翼展
    applyMatrix(
      fwd.x, fwd.y, fwd.z, 0,
      up.x, up.y, up.z, 0,
      right.x, right.y, right.z, 0,
      renderPos.x, renderPos.y, renderPos.z, 1
    );

    // 3. 繪製個體外形：簡單流線錐體代表個體 (長 120cm, 胸徑 28cm)
    const solCol = color(SPEC.phase.solitary.bodyColor);
    const swaCol = color(SPEC.phase.swarm.bodyColor);
    const currentBodyColor = lerpColor(solCol, swaCol, this.phaseRatio);

    const solPlate = color(SPEC.phase.solitary.plateColor);
    const swaPlate = color(SPEC.phase.swarm.plateColor);
    const currentPlateColor = lerpColor(solPlate, swaPlate, this.phaseRatio);

    // 依視距或 LOD 設定選用簡單錐體或完整高模
    const isHighLOD = SPEC.render.lod.mode === 'high' || (SPEC.render.lod.mode === 'auto' && distanceToCamera < SPEC.render.lod.near);

    if (isHighLOD) {
      // 裝甲接線：與殼體同一個座標系（applyMatrix 模型空間，+X 頭、+Y 背、+Z 右）
      // 1) 殼體幾何（buildBody，快取 key = seed | LOD）
      const lod = 'high';
      const bodyGeom = geomManager.buildBody(this.seed, lod);
      // STAGE X-4a parts: placement first so scutes / warts see the exclusion list
      const partsLod = distanceToCamera < SPEC.render.lod.near * 0.5 ? 'near' : 'mid';
      const partLayers = (typeof partsPlacer !== 'undefined' && partsPlacer) ? partsPlacer.get(geomManager, this.seed, partsLod) : null;

      // 2) 甲胄幾何（buildArmor(bodyGeom, seed)，快取 key = seed | LOD，只建一次）
      const armor = geomManager.getArmor(bodyGeom, this.seed, lod);

      // 3) 殼體本體（維持 bodyColor 填色，作為裝甲內外與對稱對照基準）
      if (SPEC.layers.shell) {
        fill(currentBodyColor);
        noStroke();
        model(bodyGeom);
      }

      // 4) 翅膀與附肢（維持圖層開關）
      if (SPEC.layers.wingsLegs) {
        geomManager.renderWingsAndAppendages(currentPlateColor, this.flapPhase);
      }
      if (partLayers) partsPlacer.draw(partLayers, this._updatePartPose(), this.phaseRatio, currentBodyColor);   // STAGE X-4a/b: max 4 model() calls, posed in shader

      // 5) 甲胄除錯顯示：新版盾形鱗片、舊版鱗甲、青色結晶
      //    預設 noLights 單色；litDebug 開啟時沿用 ambient + directional 顯現明暗
      if (SPEC.layers.scutesV2 || SPEC.layers.scutes || SPEC.layers.warts || SPEC.layers.crystals || SPEC.layers.techFlakes) {
        if (!SPEC.debug.litDebug) noLights();
        noStroke();
        if (SPEC.layers.scutesV2) {
          fill(SPEC.debug.armorDebugScuteColor);
          const scutesV2 = geomManager.getScutesV2(bodyGeom, this.seed, lod);
          model(scutesV2);
          if (window.__benchmarkFlags && window.__benchmarkFlags.doubleScutes) {
            model(scutesV2);
          }
        }
        if (SPEC.layers.warts) {
          fill(SPEC.style.warts.color);
          model(geomManager.getWartsV2(bodyGeom, this.seed, lod));
        }
        if (SPEC.layers.scutes) {
          fill(SPEC.debug.armorDebugScuteColor);
          model(armor.scutes);
        }
        if (SPEC.layers.crystals) {
          fill(SPEC.debug.armorDebugCrystalColor);
          model(armor.crystals);
        }
        if (SPEC.layers.techFlakes) {
          fill(SPEC.debug.armorDebugTechFlakeColor);
          model(armor.techFlakes);
        }
      }

      // 6) θ 座標約定標線（θ=0 紅、θ=π/2 綠、θ=π 藍、θ=3π/2 黃）
      geomManager.renderThetaLines();

      // 7) 一次性列印裝甲統計（頂點數、面數、包圍盒，與殼體對照）
      geomManager.logArmorDebugStats(bodyGeom, armor);

      // 8) Debug 模式：線框與法線（沿用 SPEC.debug 開關）
      if (SPEC.debug.showWireframe) {
        geomManager.renderWireframe(bodyGeom);
      }
      if (SPEC.debug.showNormals) {
        geomManager.renderNormals(bodyGeom);
      }
      if (SPEC.layers.spine) {
        geomManager.renderSpine();
      }
    } else {
      // 目標階段主要表現：簡單流線錐體 (Cone，尖端朝向 +X 前方)
      push();
      rotateZ(-HALF_PI); // 將錐體尖端旋轉對齊 +X 前進方向
      fill(currentBodyColor);
      noStroke();
      cone(SPEC.body.thoraxR, SPEC.body.length);
      pop();
      if (typeof partsPlacer !== 'undefined' && partsPlacer && geomManager.spineArc) {   // STAGE X-4a far: silhouettes
        partsPlacer.draw(partsPlacer.get(geomManager, this.seed, 'far'), this._updatePartPose(), this.phaseRatio, currentBodyColor);
      }

      // 拍翅翼片示意 (翼展 200cm)
      const flapAngle = Math.sin(this.flapPhase) * 0.65;
      fill(currentPlateColor);
      noStroke();
      // 左翼 (+Z)
      push();
      translate(0, SPEC.body.wingRootOffsetY * 0.4, SPEC.body.wingRootOffsetX);
      rotateX(-flapAngle);
      triangle(0, 0, 0, -SPEC.body.foreWingLen * 0.7, 0, SPEC.body.foreWingWidth, -SPEC.body.foreWingLen, 0, 0);
      pop();
      // 右翼 (-Z)
      push();
      translate(0, SPEC.body.wingRootOffsetY * 0.4, -SPEC.body.wingRootOffsetX);
      rotateX(flapAngle);
      triangle(0, 0, 0, -SPEC.body.foreWingLen * 0.7, 0, -SPEC.body.foreWingWidth, -SPEC.body.foreWingLen, 0, 0);
      pop();
    }

    pop();
  }

  /**
   * 繪製 3D 飛行平滑軌跡線
   * 效能修正：每 trailStride 點取 1、權重 1、單一 beginShape(LINES) 提交
   * 圖層開關：SPEC.layers.trail
   */
  renderTrail() {
    if (!SPEC.layers.trail) return;

    push();
    noFill();
    strokeWeight(SPEC.locomotionLab.trailWeight);

    const stride = SPEC.locomotionLab.trailStride;
    beginShape(LINES);
    for (let i = stride; i < this.trail.length; i += stride) {
      const p1 = this.trail[i - stride];
      const p2 = this.trail[i];
      if (p5.Vector.dist(p1, p2) < SPEC.world.boundaryMargin) {
        stroke(this.trailStrokeColors[i]);
        vertex(p1.x, p1.y, p1.z);
        vertex(p2.x, p2.y, p2.z);
      }
    }
    endShape();
    pop();
  }
}

// ═════════════════════════════════════════════════════════════════════
//  SpeciesRenderer — 新物種外貌的族群渲染（Stage 3：十項優化）
//   1. GPU instancing：model(geom, count)，每批 n 隻只要 1 次 draw call
//   2. 幾何共用：(變體, LOD, 姿態) 快取，族群共用同一份 GPU buffer
//   3. 材質批次：先畫完所有軀幹、再畫所有翅膀（shader 只切換兩次）
//   4. 三級 LOD 鏈：完整 / 合併甲板 / 單一橢球代理（各級獨立頂點資料）
//   5. LOD 遲滯：門檻 ±lodHysteresis，避免在門檻附近閃跳
//   6. 視錐剔除：包圍球在視錐外就不送 GPU
//   7. 排序：不透明由近到遠（降低 overdraw）；半透明翅由遠到近
//   8. 半透明翅關閉深度寫入：翅膀互相重疊時不會互相遮擋出破面
//   9. 頂點 shader 動畫：拍翅、摺翅、步態、口器伸縮、呼吸都不重建幾何
//  10. 無貼圖程序化紋理：迷彩、翅脈、小眼、simplex noise 全在 shader 算
// ═════════════════════════════════════════════════════════════════════
class SpeciesRenderer {
  constructor() {
    this.geo = new SpeciesGeometry();
    this.wave = new BodyWave();
    const O = SPEC.anatomy.optimize;
    const gl = drawingContext;
    this.maxVertexUniforms = gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS);
    const fit = Math.floor((this.maxVertexUniforms - O.uniformReserve) / SPECIES_INSTANCE_VECS);
    this.batch = O.instancing ? Math.max(1, Math.min(O.instanceBatchMax, fit)) : 1;
    this.bodyShader = makeSpeciesBodyMaterial(this.batch);
    this.wingShader = makeSpeciesWingMaterial(this.batch);
    this.buf = ['uIA', 'uIB', 'uIC', 'uID', 'uIE', 'uIF', 'uIG'].map((name) => ({ name, data: new Float32Array(this.batch * 4) }));
    this.drawCalls = 0;
    this.culled = 0;
    this.visible = 0;
    this.lodCounts = { high: 0, mid: 0, low: 0 };
    this._rgbCache = new Map();
    this._cpuBreathGeoms = new Set();
    // 呼吸方法量測：目前方法的移動平均 + 每種方法最後一次的結果
    this._ring = { cpu: [], breath: [], gpu: [] };
    this._ringMethod = SPEC.anatomy.breath.method;
    this.methodStats = { 1: null, 2: null, 3: null };
    this._initGpuTimer(gl);
  }

  invalidate() {
    this._restoreCpuBreath();
    this.geo.invalidate();
  }

  // ── GPU 計時（EXT_disjoint_timer_query_webgl2；不支援時回報 null） ──
  _initGpuTimer(gl) {
    this.gl = gl;
    this.timerExt = SPEC.anatomy.optimize.gpuTimer ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    this._queries = [];
    this._activeQuery = null;
  }

  _gpuBegin() {
    if (!this.timerExt) return;
    if (typeof benchmarkRunner !== 'undefined' && benchmarkRunner && benchmarkRunner.active) return;
    const gl = this.gl;
    const q = gl.createQuery();
    gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
    this._activeQuery = q;
  }

  _gpuEnd() {
    if (!this._activeQuery) return;
    const gl = this.gl;
    gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
    this._queries.push(this._activeQuery);
    this._activeQuery = null;
    // 讀取已完成的查詢（非同步，通常落後 1–3 幀）
    const disjoint = gl.getParameter(this.timerExt.GPU_DISJOINT_EXT);
    while (this._queries.length) {
      const q = this._queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      if (!disjoint) this._push('gpu', ns / 1e6);
      gl.deleteQuery(q);
      this._queries.shift();
    }
  }

  _push(key, v) {
    const r = this._ring[key];
    r.push(v);
    if (r.length > SPEC.anatomy.breath.statFrames) r.shift();
  }

  _avg(key) {
    const r = this._ring[key];
    return r.length ? r.reduce((a, b) => a + b, 0) / r.length : null;
  }

  /** 呼吸量測結果（供 HTML 面板） */
  getBreathStats() {
    return {
      method: SPEC.anatomy.breath.method,
      cpu: this._avg('cpu'), breath: this._avg('breath'), gpu: this._avg('gpu'),
      samples: this._ring.cpu.length,
      gpuAvailable: !!this.timerExt,
      perMethod: this.methodStats,
      batch: this.batch, drawCalls: this.drawCalls, visible: this.visible, culled: this.culled
    };
  }

  // ── 工具 ──────────────────────────────────────────────────────────

  _rgb(hex) {
    let v = this._rgbCache.get(hex);
    if (!v) {
      const c = color(hex);
      v = [red(c) / 255, green(c) / 255, blue(c) / 255];
      this._rgbCache.set(hex, v);
    }
    return v;
  }

  _basis(c) {
    const fwd = c.vel.copy().normalize();
    if (fwd.mag() === 0) fwd.set(1, 0, 0);
    const right = p5.Vector.cross(fwd, c.currentUp).normalize();
    const up = p5.Vector.cross(right, fwd).normalize();
    const pos = p5.Vector.add(c.pos, p5.Vector.mult(up, c.bobOffset || 0));
    return { fwd, up, pos };
  }

  /** LOD 選擇（含遲滯帶） */
  _lod(c, dist) {
    const mode = SPEC.render.lod.mode;
    if (mode === 'high' || mode === 'mid' || mode === 'low') return mode;
    const A = SPEC.anatomy;
    const h = A.lodHysteresis;
    const prev = c._spLod;
    const near = A.lodNear * (prev === 'high' ? 1 + h : 1 - h);
    const far = A.lodFar * (prev === 'low' ? 1 - h : 1 + h);
    const lod = dist < near ? 'high' : (dist < far ? 'mid' : 'low');
    c._spLod = lod;
    return lod;
  }

  _pose(c) {
    const p = SPEC.anatomy.preview.pose;
    if (p !== 'auto') return p;
    return c.state === 'CRAWL' ? 'crawl' : 'fly';
  }

  _phase(c) {
    const pp = SPEC.anatomy.preview.phasePreview;
    return pp >= 0 ? pp : (c.phaseRatio || 0);
  }

  _variant(c) {
    const n = SPEC.anatomy.variants;
    return ((Math.floor(Math.abs(c.seed || 0)) % n) + n) % n;
  }

  _hash01(seed) {
    return Math.abs(Math.sin(seed * 12.9898 + 78.233) * 43758.5453) % 1;
  }

  /** 套用 grow-skin.js 的結果（null = 舊材質） */
  setSkins(res) {
    this.skins = res ? {
      count: res.count,
      a: GrowSkin.toTexture(res.size * res.count, res.size, res.a, 'CLAMP_TO_EDGE'),
      b: GrowSkin.toTexture(res.size * res.count, res.size, res.b, 'CLAMP_TO_EDGE')
    } : null;
  }

  /** 每一隻的皮：[第幾張, 磨損倍率, 積鹽倍率, 個體亂數]；年紀越大磨得越多 */
  _skinOf(seed) {
    const age = this._hash01(seed + 3.1), r = this._hash01(seed + 11.7);
    const n = this.skins ? this.skins.count : 1;
    return [Math.floor(this._hash01(seed + 23.9) * n) % n, (0.55 + 0.95 * age) * SPEC.grow.skin.age, 0.35 + 1.1 * r, this._hash01(seed + 41.3)];
  }

  _setSkin(sh) {
    sh.setUniform('uSkinOn', this.skins ? 1 : 0);
    if (!this.skins) return;
    const G = SPEC.grow, C = G.colors;
    sh.setUniform('uSkA', this.skins.a);
    sh.setUniform('uSkB', this.skins.b);
    sh.setUniform('uSkMap', [G.skin.xFront, G.skin.ext[0], G.skin.ext[1], this.skins.count]);
    sh.setUniform('uSkinChip', G.skin.chip);
    sh.setUniform('uSkScar', G.skin.scars > 0 ? 1 : 0);
    sh.setUniform('uSkSol0', this._rgb(C.solitary[0]));
    sh.setUniform('uSkSol1', this._rgb(C.solitary[1]));
    sh.setUniform('uSkSol2', this._rgb(C.solitary[2]));
    sh.setUniform('uSkSwa0', this._rgb(C.swarm[0]));
    sh.setUniform('uSkSwa1', this._rgb(C.swarm[1]));
    sh.setUniform('uSkMetal', this._rgb(C.metal));
    sh.setUniform('uSkSalt', this._rgb(C.salt));
    sh.setUniform('uSkDust', this._rgb(C.dust));
  }

  /** 視錐剔除用參數（相機需提供視線中心 cx/cy/cz） */
  _frustum(cam) {
    const O = SPEC.anatomy.optimize;
    if (!O.frustumCull || !cam || cam.cx === undefined) return null;
    const vd = [cam.cx - cam.x, cam.cy - cam.y, cam.cz - cam.z];
    const l = Math.hypot(vd[0], vd[1], vd[2]) || 1;
    const halfDiag = Math.atan(Math.tan(cam.fov * 0.5) * Math.sqrt(1 + cam.aspect * cam.aspect));
    return { vd: [vd[0] / l, vd[1] / l, vd[2] / l], halfDiag, r: O.cullRadius };
  }

  _isCulled(fr, cam, pos, dist, scale) {
    if (!fr) return false;
    const r = fr.r * scale;
    if (dist <= r) return false;
    const dot = ((pos.x - cam.x) * fr.vd[0] + (pos.y - cam.y) * fr.vd[1] + (pos.z - cam.z) * fr.vd[2]) / dist;
    const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
    return ang > fr.halfDiag + Math.asin(Math.min(1, r / dist));
  }

  // ── 呼吸方法 1：CPU 端沿徑向（≈ 法線）位移頂點並重新上傳 geometry ──

  _breathMaskBuild(geom) {
    const A = SPEC.anatomy;
    const abdStart = (A.head.xFront - A.abdomen.xFront) / (A.head.xFront - A.abdomen.xBack);
    const M = SPECIES_MAT;
    const idx = [];
    const rest = [];
    const dir = [];
    const w = [];
    const vc = geom.vertexColors;
    for (let i = 0; i < geom.vertices.length; i++) {
      const uv = geom.uvs[i];
      const u = Array.isArray(uv) ? uv[0] : geom.uvs[i * 2];
      const mat = Math.floor(vc[i * 4] * M.count);
      const g = vc[i * 4 + 1];
      const a = vc[i * 4 + 3];
      const ok = u > abdStart && a > 0.9 &&
        (mat <= M.membrane || mat === M.crystal || (mat === M.glow && g < 0.5));
      if (!ok) continue;
      const v = geom.vertices[i];
      const dy = v.y - A.breath.axisY;
      const l = Math.hypot(dy, v.z) || 1;
      idx.push(i);
      rest.push(v.x, v.y, v.z);
      dir.push(dy / l, v.z / l);
      w.push(this.geo._smooth(abdStart, abdStart + 0.06, u));
    }
    geom._spBreath = { idx, rest, dir, w };
  }

  _cpuBreath(geoms, now) {
    const B = SPEC.anatomy.breath;
    const s = Math.sin(now * B.rate);
    for (const geom of geoms) {
      if (!geom._spBreath) this._breathMaskBuild(geom);
      const d = geom._spBreath;
      const t = now * B.noiseSpeed;
      for (let k = 0; k < d.idx.length; k++) {
        const v = geom.vertices[d.idx[k]];
        const rx = d.rest[k * 3];
        const ry = d.rest[k * 3 + 1];
        const rz = d.rest[k * 3 + 2];
        const nz = noise(rx * B.noiseFreq, ry * B.noiseFreq, rz * B.noiseFreq + t) * 2 - 1;
        const b = (1 - B.noiseMix) * s + B.noiseMix * nz;
        const dr = B.amp * b * d.w[k];
        v.x = rx;
        v.y = ry + d.dir[k * 2] * dr;
        v.z = rz + d.dir[k * 2 + 1] * dr;
      }
      freeGeometry(geom);   // 丟棄 GPU buffer → 下次 model() 重新上傳（方法 1 的主要成本）
      this._cpuBreathGeoms.add(geom);
    }
  }

  _restoreCpuBreath() {
    for (const geom of this._cpuBreathGeoms) {
      const d = geom._spBreath;
      if (!d) continue;
      for (let k = 0; k < d.idx.length; k++) {
        const v = geom.vertices[d.idx[k]];
        v.x = d.rest[k * 3];
        v.y = d.rest[k * 3 + 1];
        v.z = d.rest[k * 3 + 2];
      }
      freeGeometry(geom);
    }
    this._cpuBreathGeoms.clear();
  }

  // ── uniform 設定 ──────────────────────────────────────────────────

  _setBodyStatics(sh, now) {
    const A = SPEC.anatomy;
    const C = A.colors;
    const S = A.shading;
    const B = A.breath;
    const G = A.gait;
    const LG = A.legs;
    this._setSkin(sh);
    sh.setUniform('uTime', now);
    sh.setUniform('uMatCount', SPECIES_MAT.count);
    sh.setUniform('uBreathMode', B.method);
    sh.setUniform('uBreathAmp', B.amp);
    sh.setUniform('uBreathRate', B.rate);
    sh.setUniform('uBreathFreq', B.noiseFreq);
    sh.setUniform('uBreathSpeed', B.noiseSpeed);
    sh.setUniform('uBreathMix', B.noiseMix);
    sh.setUniform('uAxisY', B.axisY);
    sh.setUniform('uGaitYaw', radians(G.yawDeg));
    sh.setUniform('uGaitLift', G.lift);
    sh.setUniform('uLegReach', G.legReach);
    sh.setUniform('uGaitKnee', radians(G.kneeDeg));
    sh.setUniform('uGaitLiftAng', radians(G.liftDeg));
    sh.setUniform('uAnkleRatio', G.ankleRatio);
    sh.setUniform('uFlyYaw', radians(G.flyYawDeg));
    sh.setUniform('uFlyKnee', radians(G.flyKneeDeg));
    sh.setUniform('uFlyRate', G.flyRate);
    sh.setUniform('uLegBase', SPECIES_LEG.base);
    sh.setUniform('uLegStep', SPECIES_LEG.step);
    sh.setUniform('uLegMax', SPECIES_LEG.max);
    sh.setUniform('uCoxa0', [LG.coxa[0].x, LG.coxa[0].y, LG.coxa[0].z]);
    sh.setUniform('uCoxa1', [LG.coxa[1].x, LG.coxa[1].y, LG.coxa[1].z]);
    sh.setUniform('uCoxa2', [LG.coxa[2].x, LG.coxa[2].y, LG.coxa[2].z]);
    sh.setUniform('uProbG', SPECIES_G.proboscis);
    const WV = this.wave.update();
    const BW = A.bodyWave;
    sh.setUniform('uWaveJ', WV.joints);
    sh.setUniform('uWave1', WV.wave1);
    sh.setUniform('uWave2', WV.wave2);
    sh.setUniform('uWaveL', WV.waveL);
    sh.setUniform('uTwistRatio', BW.twistRatio);
    sh.setUniform('uNeck', [(A.neck.xFront + A.neck.xBack) / 2, A.neck.y, (A.neck.xFront - A.neck.xBack) / 2]);
    sh.setUniform('uHeadK', [BW.headStab * BW.gain * radians(BW.thoraxPitchDeg), BodyWave.h2(), BW.headLead]);
    const TD = SPEC.anatomy.grotesque.tendrils;
    sh.setUniform('uTendG', SPECIES_G.tendril);
    sh.setUniform('uTendSway', TD.sway);
    sh.setUniform('uTendDrag', TD.drag);
    sh.setUniform('uTendK', TD.waveK);
    sh.setUniform('uTendFlap', TD.flapFollow);
    sh.setUniform('uTendRate', TD.idleRate);
    const CI = SPEC.anatomy.irregular.cilia;
    sh.setUniform('uCilUV', SPECIES_UV.cilia);
    sh.setUniform('uCilAmp', CI.amp);
    sh.setUniform('uCilRate', CI.rate);
    sh.setUniform('uCilK', CI.waveK);
    sh.setUniform('uTailA', SPECIES_TAIL.a);
    sh.setUniform('uTailTol', SPECIES_TAIL.tol);
    sh.setUniform('uTailDiv', SPECIES_TAIL.div);
    if (this.geo.tailJoints) {
      sh.setUniform('uTailJ', [].concat(...this.geo.tailJoints));
      sh.setUniform('uTailRot', this.geo.tailStrikeRotations());
    }
    sh.setUniform('uHairSway', A.hair.sway);
    sh.setUniform('uHairRate', A.hair.swayRate);
    sh.setUniform('uHairK', A.hair.swayK);
    sh.setUniform('uGold', this._rgb(C.gold));
    sh.setUniform('uSolHair', this._rgb(C.hairSolitary));
    sh.setUniform('uSwaHair', this._rgb(C.hairSwarm));
    sh.setUniform('uHairSheen', this._rgb(C.hairSheen));
    this._setFog(sh);
    sh.setUniform('uIrisT', A.humanEyes.irisT);
    sh.setUniform('uPupilT', A.humanEyes.pupilT);
    sh.setUniform('uSclera', this._rgb(A.humanEyes.sclera));
    sh.setUniform('uScleraSwarm', this._rgb(A.humanEyes.scleraSwarm));
    sh.setUniform('uBodyLen', A.head.xFront - A.abdomen.xBack);
    sh.setUniform('uHalfCirc', S.halfCirc);
    sh.setUniform('uAbdStart', (A.head.xFront - A.abdomen.xFront) / (A.head.xFront - A.abdomen.xBack));
    sh.setUniform('uPleuraFrom', A.abdomen.pleuraFrom);
    sh.setUniform('uPleuraTo', A.abdomen.pleuraTo);
    sh.setUniform('uBlotchScale', S.blotchScale);
    sh.setUniform('uBlotchAmt', S.blotchAmount);
    sh.setUniform('uSpeckle', S.speckle);
    sh.setUniform('uRimSalt', S.rimSalt);
    sh.setUniform('uSwaRim', S.swarmRimGlow);
    sh.setUniform('uEyeGlow', S.eyeGlow);
    sh.setUniform('uEyeGlowFrom', S.eyeGlowFrom);
    sh.setUniform('uEyeGlowTo', S.eyeGlowTo);
    sh.setUniform('uEyeDiffuse', S.eyeDiffuse);
    sh.setUniform('uSeamGlow', S.seamGlow);
    sh.setUniform('uSeamFrom', S.seamFrom);
    sh.setUniform('uSeamTo', S.seamTo);
    sh.setUniform('uMidStripe', S.midStripe);
    sh.setUniform('uDorsoBand', S.dorsoBand);
    sh.setUniform('uFacetsU', A.eyes.facetsU);
    sh.setUniform('uFacetsV', A.eyes.facetsV);
    sh.setUniform('uPulse', S.spiraclePulse);
    sh.setUniform('uShin', S.shininess);
    sh.setUniform('uShinSwarm', S.swarmShininess);
    sh.setUniform('uAntSeg', A.antennae.segments);
    const so = C.solitary;
    const sw = C.swarm;
    sh.setUniform('uSolBase', this._rgb(so.base));
    sh.setUniform('uSolDark', this._rgb(so.dark));
    sh.setUniform('uSolPale', this._rgb(so.pale));
    sh.setUniform('uSolSalt', this._rgb(so.salt));
    sh.setUniform('uSolMem', this._rgb(so.membrane));
    sh.setUniform('uSolLimb', this._rgb(so.limb));
    sh.setUniform('uSwaBase', this._rgb(sw.base));
    sh.setUniform('uSwaDark', this._rgb(sw.dark));
    sh.setUniform('uSwaPale', this._rgb(sw.pale));
    sh.setUniform('uSwaSalt', this._rgb(sw.salt));
    sh.setUniform('uSwaMem', this._rgb(sw.membrane));
    sh.setUniform('uSwaLimb', this._rgb(sw.limb));
    sh.setUniform('uEyeCalm', this._rgb(C.eyeCalm));
    sh.setUniform('uEyeAlert', this._rgb(C.eyeAlert));
    sh.setUniform('uGlow', this._rgb(C.glow));
    sh.setUniform('uCrystal', this._rgb(C.crystal));
    sh.setUniform('uMetal', this._rgb(C.metal));
  }

  /** 與環境共用的霧（world 不存在時（預覽頁）不加霧） */
  _setFog(sh) {
    if (typeof world !== 'undefined' && world && world.setFogUniforms) { world.setFogUniforms(sh); return; }
    sh.setUniform('uFogColor', [1, 1, 1]);
    sh.setUniform('uFogDensity', 0);
    sh.setUniform('uFogH', 1);
  }

  _setWingStatics(sh) {
    const W = SPEC.anatomy.wings;
    const C = SPEC.anatomy.colors;
    sh.setUniform('uFlapAmp', radians(W.flapAmpDeg));
    sh.setUniform('uHindLag', W.hindLag);
    sh.setUniform('uFoldBack', radians(W.foldBackDeg));
    sh.setUniform('uFoldDown', Math.tan(radians(W.foldDownDeg)));
    sh.setUniform('uFHx', W.foreHinge.x);
    sh.setUniform('uFHy', W.foreHinge.y);
    sh.setUniform('uFHz', W.foreHinge.z);
    sh.setUniform('uHHx', W.hindHinge.x);
    sh.setUniform('uHHy', W.hindHinge.y);
    sh.setUniform('uHHz', W.hindHinge.z);
    sh.setUniform('uSkinOn', this.skins ? 1 : 0);
    sh.setUniform('uWgSalt', this._rgb(SPEC.grow.colors.salt));
    sh.setUniform('uWgDust', this._rgb(SPEC.grow.colors.dust));
    sh.setUniform('uWgAmt', [SPEC.grow.skin.wear, SPEC.grow.skin.salt]);
    const MB = W.membrane;
    sh.setUniform('uWSize', [W.foreLen, W.foreWidth]);
    sh.setUniform('uSparW', MB.sparW);
    sh.setUniform('uCostaW', MB.costaW);
    sh.setUniform('uHemW', MB.hemW);
    sh.setUniform('uRetic', MB.retic);
    sh.setUniform('uRetAmt', MB.reticAmt);
    sh.setUniform('uFib', MB.fibres);
    sh.setUniform('uFray', MB.fray);
    sh.setUniform('uTrans', MB.transmit);
    sh.setUniform('uThick', MB.thickVar);
    sh.setUniform('uBump', MB.bump);
    sh.setUniform('uThin', this._rgb(MB.thinSolitary));
    sh.setUniform('uSwaThin', this._rgb(MB.thinSwarm));
    sh.setUniform('uSparHi', this._rgb(MB.sparHi));
    sh.setUniform('uScar', this._rgb(MB.scar));
    const WG = W.grotesque;
    sh.setUniform('uBlot', this._rgb(WG.blot));
    sh.setUniform('uEyeIris', this._rgb(WG.eyeIris));
    sh.setUniform('uEyePupil', this._rgb(WG.eyePupil));
    sh.setUniform('uEyeRing', this._rgb(WG.eyeRing));
    sh.setUniform('uEyePos', WG.eyePos);
    sh.setUniform('uEyeOn', WG.eyespot ? 1 : 0);
    sh.setUniform('uHoleP', [WG.holeS, WG.holeC, WG.holes]);
    sh.setUniform('uMottle', WG.mottle);
    sh.setUniform('uAlpha', W.alpha);
    sh.setUniform('uVeinAlpha', W.veinAlpha);
    sh.setUniform('uIrid', W.iridescence);
    this._setFog(sh);
    sh.setUniform('uSolWing', this._rgb(C.solitary.wing));
    sh.setUniform('uSolVein', this._rgb(C.solitary.vein));
    sh.setUniform('uSwaWing', this._rgb(C.swarm.wing));
    sh.setUniform('uSwaVein', this._rgb(C.swarm.vein));
  }

  /** 把一組個體分批寫進 uniform 陣列並以 instancing 繪製 */
  _drawInstanced(sh, geom, list) {
    const [IA, IB, IC, ID, IE, IF, IG] = this.buf.map((b) => b.data);
    for (let off = 0; off < list.length; off += this.batch) {
      const n = Math.min(this.batch, list.length - off);
      for (let i = 0; i < n; i++) {
        const it = list[off + i];
        const j = i * 4;
        const { fwd, up, pos } = it.b;
        IA[j] = pos.x; IA[j + 1] = pos.y; IA[j + 2] = pos.z; IA[j + 3] = it.scale;
        IB[j] = fwd.x; IB[j + 1] = fwd.y; IB[j + 2] = fwd.z; IB[j + 3] = it.phase;
        IC[j] = up.x; IC[j + 1] = up.y; IC[j + 2] = up.z; IC[j + 3] = it.variant;
        ID[j] = it.flap; ID[j + 1] = it.fold; ID[j + 2] = it.probExt; ID[j + 3] = it.gaitPhase;
        IE[j] = it.gaitAmt; IE[j + 1] = it.breathPhase; IE[j + 2] = it.strike; IE[j + 3] = it.wave.y1;
        IF[j] = it.wave.amp; IF[j + 1] = it.wave.t; IF[j + 2] = it.wave.y0; IF[j + 3] = it.wave.r1;
        IG[j] = it.skin[0]; IG[j + 1] = it.skin[1]; IG[j + 2] = it.skin[2]; IG[j + 3] = it.skin[3];
      }
      for (const b of this.buf) sh.setUniform(b.name, b.data);
      model(geom, n);
      this.drawCalls++;
    }
  }

  _group(items, keyFn) {
    const m = new Map();
    for (const it of items) {
      const k = keyFn(it);
      let g = m.get(k);
      if (!g) { g = []; m.set(k, g); }
      g.push(it);
    }
    return m;
  }

  /**
   * 繪製一群個體
   * @param {Creature[]} creatures
   * @param {{x,y,z,cx?,cy?,cz?,fov?,aspect?}} cam 相機世界座標（+Y 向上）；有 cx 才做視錐剔除
   */
  render(creatures, cam) {
    const t0 = performance.now();
    const A = SPEC.anatomy;
    const O = A.optimize;
    const B = A.breath;
    const PB = A.proboscis;
    const now = millis();
    if (B.method !== this._ringMethod) {
      this._ring = { cpu: [], breath: [], gpu: [] };
      this._ringMethod = B.method;
      if (B.method !== 1) this._restoreCpuBreath();
    }
    this.drawCalls = 0;
    this.culled = 0;
    this.lodCounts = { high: 0, mid: 0, low: 0 };
    const fr = this._frustum(cam);
    const items = [];

    for (const c of creatures) {
      const b = this._basis(c);
      const dist = cam ? Math.hypot(b.pos.x - cam.x, b.pos.y - cam.y, b.pos.z - cam.z) : 0;
      const seed = c.seed || 0;
      let scale = 1 + (this._hash01(seed) * 2 - 1) * A.sizeJitter;
      if (this._isCulled(fr, cam, b.pos, dist, scale)) { this.culled++; continue; }
      const lod = this._lod(c, dist);
      const pose = this._pose(c);
      const crawl = pose === 'crawl' ? 1 : 0;
      // 平滑過渡：摺翅、口器伸縮、步態強度
      const k = SPEC.flight.upLerpFactor;
      c._wingFold = c._wingFold === undefined ? crawl : c._wingFold + (crawl - c._wingFold) * k;
      const extT = c._probTarget !== undefined ? c._probTarget : (crawl ? PB.extendCrawl : PB.extendFly);
      c._probExt = c._probExt === undefined ? extT : c._probExt + (extT - c._probExt) * PB.extendLerp;
      c._gaitAmt = c._gaitAmt === undefined ? crawl : c._gaitAmt + (crawl - c._gaitAmt) * A.gait.lerp;
      // 爬行時步頻至少對應 minSpeed（慢速也看得到踏步）；貼附在獵物上時幾乎靜止
      const gSpeed = crawl && c.huntMode !== 'attached' ? Math.max(c.vel.mag(), A.gait.minSpeed) : c.vel.mag();
      c._gaitPhase = (c._gaitPhase || 0) + gSpeed * A.gait.freq;
      const breathPhase = seed * 1.7;
      // 軀幹律動狀態；胸部俯仰直接轉動姿態基底 → 翅膀、腿與軀幹一起動
      const wave = this.wave.step(c, b, !crawl && c.huntMode !== 'attached');
      const pitch = this.wave.thoraxPitch(c.flapPhase || 0, wave.amp);
      if (pitch !== 0) {
        const f0 = b.fwd;
        b.fwd = p5.Vector.add(p5.Vector.mult(f0, Math.cos(pitch)), p5.Vector.mult(b.up, Math.sin(pitch)));
        b.up = p5.Vector.sub(p5.Vector.mult(b.up, Math.cos(pitch)), p5.Vector.mult(f0, Math.sin(pitch)));
      }
      // 蠍尾螫刺強度由 hunt.js 計算（c._strike）；預覽可覆寫
      if (A.preview.strike >= 0) c._strike = A.preview.strike;
      if (B.method === 3) {
        // 方法 3：整體 scale（sin + noise），最便宜的基準線
        scale *= 1 + B.scaleAmp * ((1 - B.noiseMix) * Math.sin(now * B.rate + breathPhase)
          + B.noiseMix * (noise(now * B.noiseSpeed + seed) * 2 - 1));
      }
      const variant = this._variant(c);
      this.lodCounts[lod]++;
      items.push({
        b, dist, lod, pose, variant, scale, breathPhase, wave,
        phase: this._phase(c), flap: c.flapPhase || 0, fold: c._wingFold,
        skin: this._skinOf(seed),
        probExt: c._probExt, gaitPhase: c._gaitPhase, gaitAmt: c._gaitAmt, strike: c._strike || 0,
        torso: this.geo.getTorso(variant, lod, pose)
      });
    }
    this.visible = items.length;

    // 呼吸方法 1：CPU 位移（只處理本幀用到的共用幾何）
    const tb = performance.now();
    if (B.method === 1) this._cpuBreath(new Set(items.map((it) => it.torso)), now);
    this._push('breath', performance.now() - tb);

    this._gpuBegin();

    // 1. 軀幹（不透明，由近到遠）
    push();
    noStroke();
    fill(255);
    specularMaterial(255);
    shininess(A.shading.shininess);
    shader(this.bodyShader);
    this._setBodyStatics(this.bodyShader, now);
    const torsoGroups = this._group(items, (it) => `${it.variant}|${it.lod}|${it.pose}`);
    for (const list of torsoGroups.values()) {
      if (O.sortOpaque) list.sort((a, b) => a.dist - b.dist);
      const ax = this.geo.probAxis(list[0].pose);
      const rig = this.geo.legRig(list[0].pose);
      this.bodyShader.setUniform('uLegJ', rig.J);
      this.bodyShader.setUniform('uLegKA', rig.KA);
      this.bodyShader.setUniform('uLegLA', rig.LA);
      this.bodyShader.setUniform('uProbDir', ax.dir);
      this.bodyShader.setUniform('uProbLen', ax.len);
      this._drawInstanced(this.bodyShader, list[0].torso, list);
    }
    pop();

    // 2. 翅膀（半透明，由遠到近、不寫深度）
    if (A.layers.wings && items.length) {
      const gl = this.gl;
      push();
      noStroke();
      fill(255);
      specularMaterial(255);
      shader(this.wingShader);
      this._setWingStatics(this.wingShader);
      if (O.sortWings) gl.depthMask(false);
      const wingGroups = [...this._group(items, (it) => it.lod).entries()];
      if (O.sortWings) {
        const meanD = (l) => l.reduce((s, it) => s + it.dist, 0) / l.length;
        wingGroups.sort((a, b) => meanD(b[1]) - meanD(a[1]));
      }
      for (const [lod, list] of wingGroups) {
        if (O.sortWings) list.sort((a, b) => b.dist - a.dist);
        this._drawInstanced(this.wingShader, this.geo.getWings(lod), list);
      }
      if (O.sortWings) gl.depthMask(true);
      pop();
    }

    this._gpuEnd();
    this._push('cpu', performance.now() - t0);
    this.methodStats[B.method] = {
      cpu: this._avg('cpu'), breath: this._avg('breath'), gpu: this._avg('gpu'), n: items.length
    };
  }

  getStats() {
    return this.geo.getStats();
  }
}

// 支援全域掛載與測試環境
if (typeof window !== 'undefined') {
  window.Creature = Creature;
  window.SpeciesRenderer = SpeciesRenderer;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = Creature;
}
