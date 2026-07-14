(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const homeScreen = $('#homeScreen');
  const simulator = $('#simulator');
  const world = $('#world');
  const worldCtx = world.getContext('2d');
  const mirrorCanvas = { left: $('#mirrorLeft'), right: $('#mirrorRight') };
  const mirrorCtx = {
    left: mirrorCanvas.left.getContext('2d'),
    right: mirrorCanvas.right.getContext('2d')
  };
  const godCanvas = $('#godCanvas');
  const godCtx = godCanvas.getContext('2d');
  const godSize = { w: 1, h: 1 };

  // The road runs along the z axis. The bay opens on the vehicle's right side,
  // so its long edges run across x and are perpendicular to the start vehicle.
  const bay = { mouth: 2.7, back: 8.7, lower: 5.0, upper: 8.4 };
  const turnCueZ = 11.75;
  const startCar = {
    x: 0,
    z: 14.35,
    yaw: 0,
    speed: 0,
    wheel: 0,
    gear: 'P',
    length: 4.45,
    width: 1.78,
    wheelbase: 2.65,
    rearAxleToCenter: 1.27,
    wheelTrack: 1.52,
    tireWidth: 0.2
  };
  const car = { ...startCar };
  const viewSize = { world: { w: 1, h: 1 }, left: { w: 1, h: 1 }, right: { w: 1, h: 1 } };

  const state = {
    mode: 'guide',
    brake: true,
    throttle: false,
    throttleUsed: false,
    handbrake: true,
    seatbelt: false,
    leftSignal: false,
    rightSignal: false,
    running: false,
    paused: false,
    godView: false,
    godPausedHere: false,
    done: false,
    failed: false,
    looks: 0,
    lookSides: new Set(),
    startAt: 0,
    pauseAt: 0,
    pausedTime: 0,
    elapsed: 0,
    lastFrame: performance.now(),
    accumulator: 0,
    toastTimer: 0,
    trace: [],
    traceClock: 0,
    stationaryInBay: 0,
    corrections: 0,
    lastSteerSign: 0,
    lastContact: null,
    chosenMode: 'guide'
  };

  function baySegments() {
    return [
      [[bay.mouth, bay.lower], [bay.back, bay.lower]],
      [[bay.back, bay.lower], [bay.back, bay.upper]],
      [[bay.back, bay.upper], [bay.mouth, bay.upper]]
    ];
  }

  function resizeCanvas(canvas, key) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = key === 'world' ? worldCtx : mirrorCtx[key];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    viewSize[key] = { w, h };
  }

  function resize() {
    resizeCanvas(world, 'world');
    resizeCanvas(mirrorCanvas.left, 'left');
    resizeCanvas(mirrorCanvas.right, 'right');
    if (!$('#godView').hidden) resizeGodCanvas();
  }
  addEventListener('resize', resize);

  function toCarSpace(wx, wz, cameraYaw = car.yaw, cameraX = car.x, cameraZ = car.z) {
    const dx = wx - cameraX;
    const dz = wz - cameraZ;
    const c = Math.cos(cameraYaw);
    const s = Math.sin(cameraYaw);
    return { side: dx * c - dz * s, depth: dx * s + dz * c };
  }

  function drawWorld() {
    const { w, h } = viewSize.world;
    const g = worldCtx;
    const sky = g.createLinearGradient(0, 0, 0, h * 0.58);
    sky.addColorStop(0, '#79a9bd');
    sky.addColorStop(0.68, '#d9ded0');
    sky.addColorStop(1, '#e5d5b5');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h * 0.56);

    g.fillStyle = '#314d3d';
    g.fillRect(0, h * 0.40, w, h * 0.11);
    g.fillStyle = '#53635b';
    g.fillRect(0, h * 0.50, w, h * 0.50);

    g.fillStyle = 'rgba(255,255,255,.46)';
    for (let i = 0; i < 6; i++) {
      const x = ((i * 223 + 70) % (w + 160)) - 80;
      const y = h * (0.12 + (i % 3) * 0.06);
      g.beginPath();
      g.ellipse(x, y, 65 + (i % 2) * 25, 10 + (i % 3) * 4, 0, 0, Math.PI * 2);
      g.fill();
    }

    g.fillStyle = '#223b30';
    for (let i = 0; i < 26; i++) {
      const x = i * (w / 25) - 10;
      const top = h * 0.385 - (i % 4) * 3;
      g.fillRect(x, top, w / 19, h * 0.035 + (i % 3) * 2);
    }

    // Keep the training ground visually clean. The only painted ground marks
    // are the three lines of the single parking bay rendered in the mirrors.
  }

  function mirrorCameraSpace(wx, wz, side) {
    const sign = side === 'left' ? -1 : 1;
    const c = Math.cos(car.yaw);
    const s = Math.sin(car.yaw);
    const cameraX = car.x + sign * car.width * 0.53 * c + car.length * 0.27 * s;
    const cameraZ = car.z - sign * car.width * 0.53 * s + car.length * 0.27 * c;
    const cameraYaw = car.yaw + Math.PI - sign * 0.14;
    return toCarSpace(wx, wz, cameraYaw, cameraX, cameraZ);
  }

  function projectMirrorSpace(p, side) {
    const { w, h } = viewSize[side];
    if (p.depth < 0.16) return null;
    const k = h * 0.9 / (p.depth + 0.72);
    // A mirror reverses the camera image horizontally. This also keeps the
    // vehicle flank on the inner edge and the bay on the outer side.
    return { x: w / 2 - p.side * k, y: h * 0.3 + 1.15 * k, k };
  }

  function clipMirrorSegment(a, b, side) {
    let start = { ...a };
    let end = { ...b };
    const near = 0.18;
    const halfFov = side === 'left' ? 25 : 28;
    const tangent = Math.tan(halfFov * Math.PI / 180);
    const planes = [
      (p) => p.depth - near,
      (p) => p.depth * tangent - p.side,
      (p) => p.depth * tangent + p.side
    ];

    for (const plane of planes) {
      const startDistance = plane(start);
      const endDistance = plane(end);
      if (startDistance < 0 && endDistance < 0) return null;
      if (startDistance < 0 || endDistance < 0) {
        const ratio = startDistance / (startDistance - endDistance);
        const clipped = {
          side: start.side + (end.side - start.side) * ratio,
          depth: start.depth + (end.depth - start.depth) * ratio
        };
        if (startDistance < 0) start = clipped;
        else end = clipped;
      }
    }
    return [start, end];
  }

  function drawMirror(side) {
    const g = mirrorCtx[side];
    const { w, h } = viewSize[side];
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#8fb6c4');
    bg.addColorStop(0.31, '#d4ded4');
    bg.addColorStop(0.34, '#334b3e');
    bg.addColorStop(1, '#59635e');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);

    const segment = (a, b, color = '#fff9dd', width = 0.1) => {
      const clipped = clipMirrorSegment(
        mirrorCameraSpace(a[0], a[1], side),
        mirrorCameraSpace(b[0], b[1], side),
        side
      );
      if (!clipped) return;
      const [aSpace, bSpace] = clipped;
      const p1 = projectMirrorSpace(aSpace, side);
      const p2 = projectMirrorSpace(bSpace, side);
      if (!p1 || !p2) return;
      g.strokeStyle = color;
      g.lineWidth = Math.max(1, (p1.k + p2.k) * width / 2);
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(p1.x, p1.y);
      g.lineTo(p2.x, p2.y);
      g.stroke();
    };

    baySegments().forEach(([a, b]) => segment(a, b));

    const innerEdge = side === 'left' ? 1 : -1;
    const body = g.createLinearGradient(side === 'left' ? w : 0, 0, side === 'left' ? w * 0.63 : w * 0.37, 0);
    body.addColorStop(0, '#b7f044');
    body.addColorStop(0.42, '#486323');
    body.addColorStop(1, '#18211d');
    g.fillStyle = body;
    g.beginPath();
    if (innerEdge === 1) {
      g.moveTo(w, h); g.lineTo(w, h * 0.28); g.lineTo(w * 0.87, h * 0.47); g.lineTo(w * 0.63, h);
    } else {
      g.moveTo(0, h); g.lineTo(0, h * 0.28); g.lineTo(w * 0.13, h * 0.47); g.lineTo(w * 0.37, h);
    }
    g.closePath();
    g.fill();

    const wheelX = side === 'left' ? w * 0.88 : w * 0.12;
    g.fillStyle = '#090d0b';
    g.beginPath();
    g.ellipse(wheelX, h * 0.78, w * 0.055, h * 0.19, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#647069';
    g.lineWidth = 2;
    g.beginPath();
    g.ellipse(wheelX, h * 0.78, w * 0.026, h * 0.1, 0, 0, Math.PI * 2);
    g.stroke();

    g.fillStyle = 'rgba(255,255,255,.09)';
    g.beginPath();
    g.ellipse(w * 0.35, h * 0.18, w * 0.28, h * 0.05, -0.2, 0, Math.PI * 2);
    g.fill();
  }

  function carCorners(target = car) {
    const c = Math.cos(target.yaw);
    const s = Math.sin(target.yaw);
    const halfLength = target.length / 2;
    const halfWidth = target.width / 2;
    return [
      [-halfWidth, -halfLength], [halfWidth, -halfLength],
      [halfWidth, halfLength], [-halfWidth, halfLength]
    ].map(([side, forward]) => ({
      x: target.x + side * c + forward * s,
      z: target.z - side * s + forward * c
    }));
  }

  function wheelPositions(target = car) {
    const forward = { x: Math.sin(target.yaw), z: Math.cos(target.yaw) };
    const right = { x: Math.cos(target.yaw), z: -Math.sin(target.yaw) };
    const rear = {
      x: target.x - forward.x * target.rearAxleToCenter,
      z: target.z - forward.z * target.rearAxleToCenter
    };
    const front = {
      x: rear.x + forward.x * target.wheelbase,
      z: rear.z + forward.z * target.wheelbase
    };
    const halfTrack = target.wheelTrack / 2;
    return [
      { id: 'leftRear', label: '左后轮', x: rear.x - right.x * halfTrack, z: rear.z - right.z * halfTrack },
      { id: 'rightRear', label: '右后轮', x: rear.x + right.x * halfTrack, z: rear.z + right.z * halfTrack },
      { id: 'leftFront', label: '左前轮', x: front.x - right.x * halfTrack, z: front.z - right.z * halfTrack },
      { id: 'rightFront', label: '右前轮', x: front.x + right.x * halfTrack, z: front.z + right.z * halfTrack }
    ];
  }

  function pointToSegmentDistance(point, start, end) {
    const dx = end.x - start.x;
    const dz = end.z - start.z;
    const lengthSquared = dx * dx + dz * dz;
    const ratio = lengthSquared
      ? clamp(((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared, 0, 1)
      : 0;
    const closestX = start.x + dx * ratio;
    const closestZ = start.z + dz * ratio;
    return Math.hypot(point.x - closestX, point.z - closestZ);
  }

  function bayLineContact(target = car) {
    const lines = baySegments().map(([a, b]) => [
      { x: a[0], z: a[1] },
      { x: b[0], z: b[1] }
    ]);
    const contactDistance = target.tireWidth / 2 + 0.045;
    for (const wheel of wheelPositions(target)) {
      for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        if (pointToSegmentDistance(wheel, lines[lineIndex][0], lines[lineIndex][1]) <= contactDistance) {
          return { ...wheel, lineIndex };
        }
      }
    }
    return null;
  }

  function fullyInBay() {
    return carCorners().every((p) =>
      p.x > bay.mouth + 0.04 && p.x < bay.back - 0.04 &&
      p.z > bay.lower + 0.04 && p.z < bay.upper - 0.04
    );
  }

  function bayAlignmentError() {
    const targetYaw = -Math.PI / 2;
    return Math.abs(Math.atan2(Math.sin(car.yaw - targetYaw), Math.cos(car.yaw - targetYaw)));
  }

  function rightRearToCornerDistance() {
    const rightRear = carCorners()[1];
    return Math.hypot(rightRear.x - bay.mouth, rightRear.z - bay.upper);
  }

  function outsideTrainingArea() {
    return carCorners().some((p) => p.x < -4.5 || p.x > 9.15 || p.z < -1 || p.z > 17.0);
  }

  function addTrace(dt) {
    state.traceClock += dt;
    if (state.traceClock < 0.11) return;
    state.traceClock = 0;
    state.trace.push({ x: car.x, z: car.z, yaw: car.yaw });
    if (state.trace.length > 800) state.trace.shift();
  }

  function advanceVehiclePose(target, speed, wheel, dt) {
    const steerAngle = (wheel / 540) * (35 * Math.PI / 180);
    const oldYaw = target.yaw;
    const rearX = target.x - Math.sin(oldYaw) * target.rearAxleToCenter;
    const rearZ = target.z - Math.cos(oldYaw) * target.rearAxleToCenter;
    const newYaw = oldYaw + (speed / target.wheelbase) * Math.tan(steerAngle) * dt;
    const midYaw = (oldYaw + newYaw) / 2;
    const movedRearX = rearX + Math.sin(midYaw) * speed * dt;
    const movedRearZ = rearZ + Math.cos(midYaw) * speed * dt;
    target.yaw = newYaw;
    target.x = movedRearX + Math.sin(newYaw) * target.rearAxleToCenter;
    target.z = movedRearZ + Math.cos(newYaw) * target.rearAxleToCenter;
  }

  function physicsStep(dt) {
    if (!state.running || state.paused || state.done || state.failed) return;
    const direction = car.gear === 'R' ? -1 : car.gear === 'D' ? 1 : 0;
    const crawlSpeed = state.throttle ? 1.0 : 0.58;
    const target = direction * crawlSpeed;
    const blocked = state.brake || state.handbrake || car.gear === 'P' || car.gear === 'N';
    const response = blocked ? 7.8 : 2.4;
    car.speed += ((blocked ? 0 : target) - car.speed) * Math.min(1, dt * response);
    if (Math.abs(car.speed) < 0.006) car.speed = 0;

    advanceVehiclePose(car, car.speed, car.wheel, dt);

    state.elapsed = state.startAt ? (performance.now() - state.startAt - state.pausedTime) / 1000 : 0;
    addTrace(dt);

    const lineContact = bayLineContact();
    if (Math.abs(car.speed) > 0.04 && lineContact) {
      state.lastContact = lineContact;
      finish(false, `${lineContact.label}压线`, `${lineContact.label}已经接触库位标线。本次训练终止，请结合后视镜中的轮胎与库线距离重新调整。`);
      return;
    }
    if (outsideTrainingArea()) {
      finish(false, '驶出训练区', '车辆已经超出训练场边界。控制好怠速，并更早观察后视镜。');
      return;
    }
    if (state.elapsed > 120) {
      finish(false, '训练超时', '两分钟内未完成入库。建议先使用引导练习熟悉关键步骤。');
      return;
    }

    const alignedForParking = bayAlignmentError() < 9 * Math.PI / 180 && Math.abs(car.wheel) < 85;
    if (fullyInBay() && alignedForParking && state.brake && Math.abs(car.speed) < 0.035) {
      state.stationaryInBay += dt;
      if (state.stationaryInBay > 0.45) finish(true, '倒库完成', '车辆已完整进入库位，并在库内平稳停车。');
    } else {
      state.stationaryInBay = 0;
    }
  }

  function coachMessage() {
    let step = 1;
    let title = '完成上车准备';
    let text = '先系好安全带，再踩住刹车挂入 R 挡。';
    if (state.seatbelt) {
      step = 2; title = '踩刹车，挂 R 挡'; text = '保持刹车踩下，点击挡位区的 R。';
    }
    if (car.gear === 'R') {
      step = 3; title = '松开手刹'; text = '保持刹车状态，解除驻车制动。';
    }
    if (car.gear === 'R' && !state.handbrake) {
      step = 4; title = '先看右后视镜'; text = '点击右镜，确认车身与右侧库角的位置。';
    }
    if (state.lookSides.has('right') && !state.handbrake) {
      step = 5; title = '松刹车，直线后退'; text = '先保持方向回正，观察右镜中的库角位置。';
    }
    if (car.z < turnCueZ + 0.18 || Math.abs(car.yaw) > 0.08) {
      step = 6; title = '到参考位，向右打方向'; text = '车尾到达参考位置，连续向右转向并保持怠速。';
    }
    if (rightRearToCornerDistance() < 0.72 || Math.abs(car.yaw) > 0.58) {
      step = 7; title = '接近库角，开始回方向'; text = '右后轮接近库角，不要继续满舵，逐步向中间回。';
    }
    if (car.x > 1.9 || Math.abs(car.yaw) > 1.08) {
      step = 8; title = '交替看镜，继续回正'; text = '让车身转到与库线平行，方向回正后直线后退。';
    }
    if (fullyInBay()) {
      step = 9; title = '踩刹车停车'; text = '车身已完整入库，踩住刹车完成训练。';
    }
    $('#coachNo').textContent = step;
    $('#coachTitle').textContent = title;
    $('#coachText').textContent = text;
  }

  function formatTime(seconds) {
    const whole = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
  }

  function updateHud() {
    $('#speed').textContent = (Math.abs(car.speed) * 3.6).toFixed(1);
    $('#hudGear').textContent = car.gear;
    $('#clusterGear').textContent = car.gear;
    $('#timer').textContent = formatTime(state.elapsed);
    const degrees = Math.round(car.wheel);
    $('#steeringWheel').style.transform = `rotate(${degrees}deg)`;
    $('#steeringWheel').setAttribute('aria-valuenow', degrees);
    $('#steerReadout').textContent = Math.abs(degrees) < 8 ? '方向已回正' : `${degrees < 0 ? '向左' : '向右'} ${Math.abs(degrees)}°`;
    $('#signalDisplay').textContent = state.leftSignal ? '←' : state.rightSignal ? '→' : '—';
    if (state.mode === 'guide') coachMessage();
  }

  function resizeGodCanvas() {
    const rect = godCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    if (godSize.w === width && godSize.h === height && godCanvas.width === Math.round(width * dpr)) return;
    godSize.w = width;
    godSize.h = height;
    godCanvas.width = Math.round(width * dpr);
    godCanvas.height = Math.round(height * dpr);
    godCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawGodView() {
    resizeGodCanvas();
    const g = godCtx;
    const { w, h } = godSize;
    const bounds = { minX: -4.5, maxX: 9.2, minZ: -1, maxZ: 17 };
    const padding = Math.max(24, Math.min(w, h) * 0.06);
    const scale = Math.min(
      (w - padding * 2) / (bounds.maxX - bounds.minX),
      (h - padding * 2) / (bounds.maxZ - bounds.minZ)
    );
    const fieldWidth = (bounds.maxX - bounds.minX) * scale;
    const fieldHeight = (bounds.maxZ - bounds.minZ) * scale;
    const offsetX = (w - fieldWidth) / 2;
    const offsetY = (h - fieldHeight) / 2;
    const map = (x, z) => ({
      x: offsetX + (x - bounds.minX) * scale,
      y: h - offsetY - (z - bounds.minZ) * scale
    });

    const ground = g.createRadialGradient(w * 0.42, h * 0.48, 10, w * 0.42, h * 0.48, Math.max(w, h) * 0.75);
    ground.addColorStop(0, '#1c3027');
    ground.addColorStop(1, '#0c1712');
    g.fillStyle = ground;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.035)';
    for (let x = offsetX + 9; x < offsetX + fieldWidth; x += 22) {
      for (let y = offsetY + 9; y < offsetY + fieldHeight; y += 22) {
        g.fillRect(x, y, 1, 1);
      }
    }

    g.strokeStyle = '#f0f2e7';
    g.lineWidth = Math.max(3, scale * 0.1);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    baySegments().forEach(([a, b]) => {
      const p1 = map(a[0], a[1]);
      const p2 = map(b[0], b[1]);
      g.moveTo(p1.x, p1.y);
      g.lineTo(p2.x, p2.y);
    });
    g.stroke();

    if (state.trace.length > 1) {
      g.strokeStyle = '#b9f443';
      g.lineWidth = 3;
      g.setLineDash([]);
      g.beginPath();
      state.trace.forEach((point, index) => {
        const p = map(point.x, point.z);
        if (index === 0) g.moveTo(p.x, p.y);
        else g.lineTo(p.x, p.y);
      });
      g.stroke();
    }

    const direction = car.gear === 'R' ? -1 : car.gear === 'D' ? 1 : 0;
    if (direction) {
      const prediction = { ...car };
      const predictionSpeed = direction * 0.58;
      g.strokeStyle = '#ffcc67';
      g.lineWidth = 2;
      g.setLineDash([7, 6]);
      g.beginPath();
      let point = map(prediction.x, prediction.z);
      g.moveTo(point.x, point.y);
      for (let index = 0; index < 82; index++) {
        advanceVehiclePose(prediction, predictionSpeed, prediction.wheel, 0.08);
        point = map(prediction.x, prediction.z);
        g.lineTo(point.x, point.y);
        if (prediction.x < bounds.minX || prediction.x > bounds.maxX || prediction.z < bounds.minZ || prediction.z > bounds.maxZ) break;
      }
      g.stroke();
      g.setLineDash([]);
    }

    const shape = carCorners(car).map((point) => map(point.x, point.z));
    g.fillStyle = '#eef4ee';
    g.strokeStyle = '#07100d';
    g.lineWidth = 2;
    g.beginPath();
    shape.forEach((point, index) => index ? g.lineTo(point.x, point.y) : g.moveTo(point.x, point.y));
    g.closePath();
    g.fill();
    g.stroke();

    wheelPositions().forEach((wheel) => {
      const point = map(wheel.x, wheel.z);
      g.fillStyle = '#07100d';
      g.strokeStyle = '#aebbb4';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    });

    const center = map(car.x, car.z);
    const forward = { x: Math.sin(car.yaw), z: Math.cos(car.yaw) };
    const rear = map(
      car.x - forward.x * car.rearAxleToCenter,
      car.z - forward.z * car.rearAxleToCenter
    );
    g.strokeStyle = '#142019';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(rear.x - Math.cos(car.yaw) * car.width * scale * 0.42, rear.y - Math.sin(car.yaw) * car.width * scale * 0.42);
    g.lineTo(rear.x + Math.cos(car.yaw) * car.width * scale * 0.42, rear.y + Math.sin(car.yaw) * car.width * scale * 0.42);
    g.stroke();
    g.fillStyle = '#b9f443';
    g.beginPath();
    g.arc(center.x, center.y, 3.5, 0, Math.PI * 2);
    g.fill();

    const travelled = state.trace.reduce((total, point, index) => {
      if (!index) return total;
      const previous = state.trace[index - 1];
      return total + Math.hypot(point.x - previous.x, point.z - previous.z);
    }, 0);
    $('#godGear').textContent = car.gear;
    $('#godSteer').textContent = Math.abs(car.wheel) < 8 ? '已回正' : `${car.wheel < 0 ? '左' : '右'} ${Math.abs(Math.round(car.wheel))}°`;
    $('#godDistance').textContent = `${travelled.toFixed(1)} m`;
  }

  function frame(now) {
    const delta = Math.min(0.1, Math.max(0, (now - state.lastFrame) / 1000));
    state.lastFrame = now;
    state.accumulator += delta;
    while (state.accumulator >= 1 / 60) {
      physicsStep(1 / 60);
      state.accumulator -= 1 / 60;
    }
    if (!simulator.hidden) {
      if (state.godView) {
        drawGodView();
      } else {
        drawWorld();
        drawMirror('left');
        drawMirror('right');
        updateHud();
      }
    }
    requestAnimationFrame(frame);
  }

  function toast(message) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => element.classList.remove('show'), 1600);
  }

  function setBrake(value) {
    state.brake = value;
    $('#brake').classList.toggle('pressed', value);
  }

  function setThrottle(value) {
    state.throttle = value;
    if (value) state.throttleUsed = true;
    $('#throttle').classList.toggle('pressed', value);
  }

  function setGear(gear) {
    if (Math.abs(car.speed) > 0.035 || !state.brake) return toast('请先踩住刹车再换挡');
    if (!state.seatbelt && gear !== 'P') return toast('请先系好安全带');
    car.gear = gear;
    $$('[data-gear]').forEach((button) => button.classList.toggle('active', button.dataset.gear === gear));
    if ((gear === 'R' || gear === 'D') && !state.startAt) state.startAt = performance.now();
    updateHud();
  }

  function renderActions() {
    const update = (id, value, onText, offText) => {
      const button = $(id);
      button.classList.toggle('on', value);
      button.setAttribute('aria-pressed', String(value));
      const small = button.querySelector('small');
      if (small) small.textContent = value ? onText : offText;
    };
    update('#seatbelt', state.seatbelt, '已系好', '未系');
    update('#handbrake', state.handbrake, '已拉起', '已松开');
    update('#leftSignal', state.leftSignal, '闪烁中', '关闭');
    update('#rightSignal', state.rightSignal, '闪烁中', '关闭');
  }

  function toggleHandbrake() {
    if (state.handbrake && !state.brake) return toast('踩住刹车后再松手刹');
    state.handbrake = !state.handbrake;
    renderActions();
  }

  function toggleSignal(side) {
    if (side === 'left') {
      state.leftSignal = !state.leftSignal;
      if (state.leftSignal) state.rightSignal = false;
    } else {
      state.rightSignal = !state.rightSignal;
      if (state.rightSignal) state.leftSignal = false;
    }
    renderActions();
  }

  function registerSteer(previous, next) {
    const sign = Math.abs(next) < 80 ? 0 : Math.sign(next);
    if (sign && state.lastSteerSign && sign !== state.lastSteerSign) state.corrections++;
    if (sign) state.lastSteerSign = sign;
    car.wheel = clamp(next, -540, 540);
    updateHud();
  }

  function adjustSteer(amount) {
    registerSteer(car.wheel, car.wheel + amount);
  }

  function observeMirror(side, focus = true) {
    const button = $(`[data-mirror="${side}"]`);
    const wasFocused = button.classList.contains('focus');
    $$('.mirror').forEach((mirror) => mirror.classList.remove('focus'));
    if (focus && !wasFocused) {
      button.classList.add('focus');
      state.looks++;
      state.lookSides.add(side);
    }
  }

  function scoreResult(success) {
    if (!success) return Math.max(35, 66 - Math.min(20, state.elapsed / 6 | 0));
    let score = 100;
    if (state.elapsed > 55) score -= Math.min(15, Math.round((state.elapsed - 55) / 4));
    if (state.looks < 2) score -= 12;
    if (state.lookSides.size < 2) score -= 8;
    if (state.corrections > 4) score -= Math.min(10, state.corrections - 4);
    if (state.throttleUsed) score -= 2;
    return clamp(score, 60, 100);
  }

  function resultAdvice(success) {
    if (!success && state.lastContact) return `${state.lastContact.label}接近库线时仍在延续当前转向。复盘中已高亮该轮，请以对应后视镜中的轮胎与库线距离为准。`;
    if (!success) return '先把车速稳定在怠速范围，再通过右镜判断库角距离。慢下来，才有修正空间。';
    if (state.lookSides.size < 2) return '入库后要交替观察左右后视镜，单看一侧容易忽略另一侧车身距离。';
    if (state.corrections > 4) return '方向修正次数偏多。右后轮通过库角后逐步回正，轨迹会更平顺。';
    if (state.elapsed > 60) return '动作已经准确。下一次可在保持低速的前提下，让看镜与转向衔接得更连贯。';
    return '观察与转向衔接稳定。继续保持低速，并记住判断车身关系比死记点位更重要。';
  }

  function drawReview() {
    const canvas = $('#reviewCanvas');
    const g = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#101d17';
    g.fillRect(0, 0, w, h);
    const map = (x, z) => ({ x: 42 + (x + 4.5) / 14 * (w - 84), y: 25 + (15.5 - z) / 17 * (h - 50) });
    const mouthLower = map(bay.mouth, bay.lower);
    const backUpper = map(bay.back, bay.upper);
    g.strokeStyle = '#dfe8dc';
    g.lineWidth = 4;
    g.beginPath();
    g.moveTo(mouthLower.x, mouthLower.y); g.lineTo(backUpper.x, mouthLower.y);
    g.lineTo(backUpper.x, backUpper.y); g.lineTo(mouthLower.x, backUpper.y);
    g.stroke();
    if (state.trace.length > 1) {
      g.strokeStyle = state.failed ? '#ff685e' : '#b9f443';
      g.lineWidth = 4;
      g.lineCap = 'round';
      g.beginPath();
      state.trace.forEach((point, index) => {
        const p = map(point.x, point.z);
        if (index === 0) g.moveTo(p.x, p.y); else g.lineTo(p.x, p.y);
      });
      g.stroke();
    }

    const center = map(car.x, car.z);
    const shape = carCorners().map((point) => map(point.x, point.z));
    g.fillStyle = state.failed ? '#ff685e' : '#eef4ee';
    g.shadowColor = '#000'; g.shadowBlur = 12;
    g.beginPath();
    shape.forEach((point, index) => index ? g.lineTo(point.x, point.y) : g.moveTo(point.x, point.y));
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
    g.fillStyle = '#1b2721';
    g.beginPath();
    shape.forEach((point, index) => {
      const inset = { x: center.x + (point.x - center.x) * 0.52, y: center.y + (point.y - center.y) * 0.48 };
      if (index) g.lineTo(inset.x, inset.y); else g.moveTo(inset.x, inset.y);
    });
    g.closePath();
    g.fill();

    wheelPositions().forEach((wheel) => {
      const point = map(wheel.x, wheel.z);
      const isContact = state.lastContact?.id === wheel.id;
      g.fillStyle = isContact ? '#ffcc67' : '#09100d';
      g.strokeStyle = isContact ? '#ff685e' : '#9aa9a1';
      g.lineWidth = isContact ? 4 : 2;
      g.beginPath();
      g.arc(point.x, point.y, isContact ? 7 : 4.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    });
  }

  function finish(success, title, text) {
    if (state.done || state.failed) return;
    state.done = success;
    state.failed = !success;
    car.speed = 0;
    state.brake = true;
    const score = scoreResult(success);
    $('#resultBadge').textContent = success ? '训练完成' : '本次未通过';
    $('#resultBadge').style.color = success ? 'var(--lime)' : 'var(--red)';
    $('#resultTitle').textContent = title;
    $('#resultText').textContent = text;
    $('#resultScore').textContent = score;
    $('#resultScore').style.color = success ? 'var(--lime)' : 'var(--red)';
    $('#resultTime').textContent = formatTime(state.elapsed);
    $('#resultLooks').textContent = `${state.looks} 次`;
    $('#resultCorrections').textContent = `${state.corrections} 次`;
    $('#resultAdvice').querySelector('p').textContent = resultAdvice(success);
    if (success) {
      const oldBest = Number(localStorage.getItem('c2-best-score') || 0);
      if (score > oldBest) localStorage.setItem('c2-best-score', String(score));
    }
    updateBestScore();
    drawReview();
    setTimeout(() => {
      if (!$('#resultDialog').open) $('#resultDialog').showModal();
    }, 250);
  }

  function updateBestScore() {
    const best = Number(localStorage.getItem('c2-best-score') || 0);
    $('#bestScore').textContent = best ? `${best}分` : '—';
  }

  function resetGame() {
    $('#godView').hidden = true;
    Object.assign(car, startCar);
    Object.assign(state, {
      brake: true,
      throttle: false,
      throttleUsed: false,
      handbrake: true,
      seatbelt: false,
      leftSignal: false,
      rightSignal: false,
      running: true,
      paused: false,
      godView: false,
      godPausedHere: false,
      done: false,
      failed: false,
      looks: 0,
      lookSides: new Set(),
      startAt: 0,
      pauseAt: 0,
      pausedTime: 0,
      elapsed: 0,
      lastFrame: performance.now(),
      accumulator: 0,
      trace: [{ x: startCar.x, z: startCar.z, yaw: startCar.yaw }],
      traceClock: 0,
      stationaryInBay: 0,
      corrections: 0,
      lastSteerSign: 0,
      lastContact: null
    });
    $$('[data-gear]').forEach((button) => button.classList.toggle('active', button.dataset.gear === 'P'));
    $$('.mirror').forEach((mirror) => mirror.classList.remove('focus'));
    setBrake(true);
    setThrottle(false);
    renderActions();
    updateHud();
  }

  function openModeDialog() {
    if (!$('#modeDialog').open) $('#modeDialog').showModal();
  }

  function enterSimulator() {
    state.mode = state.chosenMode;
    $('#modeDialog').close();
    homeScreen.hidden = true;
    simulator.hidden = false;
    $('#coach').hidden = state.mode !== 'guide';
    $('#examNotice').hidden = state.mode === 'guide';
    requestAnimationFrame(() => {
      resize();
      resetGame();
    });
  }

  function goHome() {
    state.running = false;
    state.paused = false;
    state.godView = false;
    state.godPausedHere = false;
    $('#godView').hidden = true;
    car.speed = 0;
    ['pauseDialog', 'resultDialog'].forEach((id) => { if ($(`#${id}`).open) $(`#${id}`).close(); });
    simulator.hidden = true;
    homeScreen.hidden = false;
    updateBestScore();
    scrollTo({ top: 0, behavior: 'smooth' });
  }

  function pauseGame() {
    if (state.done || state.failed || state.paused) return;
    state.paused = true;
    state.pauseAt = performance.now();
    $('#pauseDialog').showModal();
  }

  function enterGodView() {
    if (state.godView || state.done || state.failed) return;
    state.godView = true;
    state.godPausedHere = !state.paused;
    if (state.godPausedHere) {
      state.paused = true;
      state.pauseAt = performance.now();
    }
    $('#godView').hidden = false;
    requestAnimationFrame(() => {
      resizeGodCanvas();
      drawGodView();
    });
  }

  function exitGodView() {
    if (!state.godView) return;
    $('#godView').hidden = true;
    state.godView = false;
    if (state.godPausedHere) {
      if (state.startAt) state.pausedTime += performance.now() - state.pauseAt;
      state.paused = false;
      state.lastFrame = performance.now();
    }
    state.godPausedHere = false;
  }

  function resumeGame() {
    if (!state.paused) return;
    if (state.startAt) state.pausedTime += performance.now() - state.pauseAt;
    state.paused = false;
    state.lastFrame = performance.now();
    $('#pauseDialog').close();
  }

  function bindWheel() {
    const element = $('#steeringWheel');
    let active = false;
    let lastAngle = 0;
    const pointerAngle = (event) => {
      const rect = element.getBoundingClientRect();
      return Math.atan2(event.clientY - rect.top - rect.height / 2, event.clientX - rect.left - rect.width / 2) * 180 / Math.PI;
    };
    element.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      active = true;
      lastAngle = pointerAngle(event);
      element.setPointerCapture(event.pointerId);
    });
    element.addEventListener('pointermove', (event) => {
      if (!active) return;
      const current = pointerAngle(event);
      let delta = current - lastAngle;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      registerSteer(car.wheel, car.wheel + delta);
      lastAngle = current;
    });
    ['pointerup', 'pointercancel'].forEach((eventName) => element.addEventListener(eventName, () => { active = false; }));
  }

  function bindHoldButton(id, amount) {
    const button = $(id);
    let interval = 0;
    const stop = () => { clearInterval(interval); interval = 0; };
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      adjustSteer(amount);
      interval = setInterval(() => adjustSteer(amount), 80);
      button.setPointerCapture(event.pointerId);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => button.addEventListener(name, stop));
  }

  function bindPedal(id, setter) {
    const button = $(id);
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      setter(true);
      button.setPointerCapture(event.pointerId);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => button.addEventListener(name, () => setter(false)));
  }

  bindWheel();
  bindHoldButton('#steerLeft', -28);
  bindHoldButton('#steerRight', 28);
  bindPedal('#brake', setBrake);
  bindPedal('#throttle', setThrottle);

  $('#steerCenter').addEventListener('click', () => registerSteer(car.wheel, 0));
  $$('[data-gear]').forEach((button) => button.addEventListener('click', () => setGear(button.dataset.gear)));
  $('#seatbelt').addEventListener('click', () => { state.seatbelt = !state.seatbelt; renderActions(); });
  $('#handbrake').addEventListener('click', toggleHandbrake);
  $('#leftSignal').addEventListener('click', () => toggleSignal('left'));
  $('#rightSignal').addEventListener('click', () => toggleSignal('right'));
  $$('.mirror').forEach((button) => button.addEventListener('click', () => observeMirror(button.dataset.mirror)));

  ['#startPrimary', '#startCard'].forEach((id) => $(id).addEventListener('click', openModeDialog));
  ['#showRules', '#openHelp'].forEach((id) => $(id).addEventListener('click', () => $('#rulesDialog').showModal()));
  $$('.dialog-close').forEach((button) => button.addEventListener('click', () => $(`#${button.dataset.close}`).close()));
  $$('.mode-option').forEach((button) => button.addEventListener('click', () => {
    state.chosenMode = button.dataset.mode;
    $$('.mode-option').forEach((option) => option.classList.toggle('selected', option === button));
  }));
  $('#confirmMode').addEventListener('click', enterSimulator);
  $('#restart').addEventListener('click', resetGame);
  $('#backHome').addEventListener('click', goHome);
  $('#godViewToggle').addEventListener('click', enterGodView);
  $('#exitGodView').addEventListener('click', exitGodView);
  $('#pause').addEventListener('click', pauseGame);
  $('#resume').addEventListener('click', resumeGame);
  $('#pauseRestart').addEventListener('click', () => { $('#pauseDialog').close(); resetGame(); });
  $('#pauseHome').addEventListener('click', goHome);
  $('#tryAgain').addEventListener('click', () => { $('#resultDialog').close(); resetGame(); });
  $('#resultHome').addEventListener('click', goHome);

  addEventListener('keydown', (event) => {
    if (simulator.hidden || event.repeat) return;
    const key = event.key.toLowerCase();
    if ([' ', 'arrowleft', 'arrowright', 'a', 'd', 'w', 'q', 'e', 'v'].includes(key)) event.preventDefault();
    if (key === 'v') {
      if (state.godView) exitGodView();
      else enterGodView();
      return;
    }
    if (key === 'escape' && state.godView) {
      exitGodView();
      return;
    }
    if (state.godView) return;
    if (key === ' ' || key === 's' || key === 'arrowdown') setBrake(true);
    if (key === 'w' || key === 'arrowup') setThrottle(true);
    if (key === 'a' || key === 'arrowleft') adjustSteer(-35);
    if (key === 'd' || key === 'arrowright') adjustSteer(35);
    if (key === 'q') observeMirror('left');
    if (key === 'e') observeMirror('right');
    if (key === 'r') setGear('R');
    if (key === 'p') setGear('P');
    if (key === 'n') setGear('N');
    if (key === 'escape') pauseGame();
  });
  addEventListener('keyup', (event) => {
    if (state.godView) return;
    const key = event.key.toLowerCase();
    if (key === ' ' || key === 's' || key === 'arrowdown') setBrake(false);
    if (key === 'w' || key === 'arrowup') setThrottle(false);
  });

  updateBestScore();
  resize();
  renderActions();
  requestAnimationFrame(frame);
})();
