import {
  clamp01,
  clipPolygonHalfPlane,
  computePageTurnGeometry,
  computeTheaterFrame,
  THEATER_TIMING,
  type PageTurnGeometry,
  type Point,
  type TheaterState,
} from './page-turn-geometry';

export interface StartupTheaterHandle {
  finished: Promise<void>;
  markAppReady: () => void;
  skip: () => void;
  /**
   * F1：持久化的「跳过开场动画 / 极速启动」开关命中时调用。立刻结束整个
   * 开场剧场（取消已排队的帧、完成 `finished`），不绘制任何后续画面；重复调用无害。
   */
  finishNow: () => void;
  isComplete: () => boolean;
  destroy: () => void;
}

/**
 * 萤火粒子光晕贴图：只在这里用一次 createRadialGradient 预烘焙成小尺寸离屏画布，
 * 动画期间每帧只做一次 `drawImage` + `globalAlpha`，不再为每只萤火虫新建渐变。
 * 贴图取样半径占满画布（R = size/2），绘制时按 `f.size * 4.5` 缩放。
 */
function createFireflySprite(warm: boolean): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const sprite = document.createElement('canvas');
  const size = 64;
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext('2d');
  if (!ctx) return null;
  const r = size / 2;
  const core = warm ? '255, 232, 180' : '218, 255, 232';
  const halo = warm ? '244, 194, 120' : '138, 232, 184';
  const gradient = ctx.createRadialGradient(r, r, 0, r, r, r);
  gradient.addColorStop(0, `rgba(${core}, 0.88)`);
  gradient.addColorStop(0.35, `rgba(${halo}, 0.36)`);
  gradient.addColorStop(1, `rgba(${halo}, 0)`);
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(r, r, r, 0, Math.PI * 2);
  ctx.fill();
  return sprite;
}

interface StarSeed {
  xFrac: number;
  yFrac: number;
  radius: number;
  baseAlpha: number;
  speed: number;
  phase: number;
}

interface FireflySeed {
  xFrac: number;
  yFrac: number;
  rx: number;
  ry: number;
  sx: number;
  sy: number;
  phase: number;
  size: number;
  warm: boolean;
}

interface PetalSeed {
  xFrac: number;
  yFrac: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
  spin: number;
}

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function buildStars(count: number): StarSeed[] {
  const rand = createSeededRandom(20261213);
  const stars: StarSeed[] = [];
  for (let i = 0; i < count; i++) {
    stars.push({
      xFrac: 0.04 + rand() * 0.92,
      yFrac: 0.04 + rand() * 0.62,
      radius: 0.6 + rand() * 1.25,
      baseAlpha: 0.25 + rand() * 0.55,
      speed: 0.002 + rand() * 0.0035,
      phase: rand() * Math.PI * 2,
    });
  }
  return stars;
}

function buildFireflies(count: number): FireflySeed[] {
  const rand = createSeededRandom(373707);
  const motes: FireflySeed[] = [];
  for (let i = 0; i < count; i++) {
    motes.push({
      xFrac: 0.1 + rand() * 0.8,
      yFrac: 0.2 + rand() * 0.66,
      rx: 14 + rand() * 34,
      ry: 10 + rand() * 26,
      sx: 0.0009 + rand() * 0.0012,
      sy: 0.0011 + rand() * 0.0014,
      phase: rand() * Math.PI * 2,
      size: 2.0 + rand() * 2.1,
      warm: i % 3 === 0,
    });
  }
  return motes;
}

function buildPetals(count: number): PetalSeed[] {
  const rand = createSeededRandom(909101);
  const petals: PetalSeed[] = [];
  for (let i = 0; i < count; i++) {
    petals.push({
      xFrac: 0.08 + rand() * 0.84,
      yFrac: 0.08 + rand() * 0.72,
      vx: -14 - rand() * 18,
      vy: 14 + rand() * 18,
      size: 3.5 + rand() * 3.2,
      phase: rand() * Math.PI * 2,
      spin: (rand() - 0.5) * 2.4,
    });
  }
  return petals;
}

function createGrainPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const tile = document.createElement('canvas');
  tile.width = 128;
  tile.height = 128;
  const g = tile.getContext('2d');
  if (!g) return null;
  const img = g.createImageData(128, 128);
  const data = img.data;
  const rand = createSeededRandom(112233);
  for (let i = 0; i < data.length; i += 4) {
    const shade = Math.floor(180 + (rand() - 0.5) * 140);
    data[i] = shade;
    data[i + 1] = shade;
    data[i + 2] = Math.min(255, shade + 10);
    data[i + 3] = Math.floor(rand() * 26);
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

function tracePolygon(ctx: CanvasRenderingContext2D, poly: readonly Point[]): void {
  if (poly.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x, poly[i].y);
  }
  ctx.closePath();
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawSpineGutter(ctx: CanvasRenderingContext2D, height: number): void {
  const spine = ctx.createLinearGradient(0, 0, 46, 0);
  spine.addColorStop(0, 'rgba(3, 2, 10, 0.72)');
  spine.addColorStop(0.28, 'rgba(8, 6, 20, 0.36)');
  spine.addColorStop(0.54, 'rgba(234, 212, 180, 0.05)');
  spine.addColorStop(1, 'rgba(10, 8, 22, 0)');
  ctx.fillStyle = spine;
  ctx.fillRect(0, 0, 46, height);

  ctx.strokeStyle = 'rgba(234, 212, 180, 0.1)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(22.5, 18);
  ctx.lineTo(22.5, height - 18);
  ctx.stroke();
}

function renderPage1Cover(
  width: number,
  height: number,
  dpr: number,
  grainPattern: CanvasPattern | null,
): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(width * dpr));
  off.height = Math.max(1, Math.round(height * dpr));
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const bg = ctx.createRadialGradient(width * 0.52, height * 0.44, 0, width * 0.5, height * 0.5, Math.max(width, height) * 0.78);
  bg.addColorStop(0, '#181529');
  bg.addColorStop(0.55, '#100e1c');
  bg.addColorStop(1, '#080710');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  if (grainPattern) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = grainPattern;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  drawSpineGutter(ctx, height);

  const margin = Math.max(16, Math.min(34, Math.min(width, height) * 0.045));
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(margin + 0.5, margin + 0.5, width - margin * 2 - 1, height - margin * 2 - 1);

  ctx.strokeStyle = 'rgba(234, 212, 180, 0.06)';
  ctx.strokeRect(margin + 6.5, margin + 6.5, width - margin * 2 - 13, height - margin * 2 - 13);

  const cx = width * 0.5;
  const cy = height * 0.47;
  const ringR = Math.min(92, Math.min(width, height) * 0.16);

  ctx.save();
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.2)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([2, 5]);
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.14)';
  ctx.beginPath();
  ctx.arc(cx, cy, ringR * 0.78, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = 'rgba(234, 212, 180, 0.5)';
  ctx.font = '500 11px "Palatino Linotype", "Book Antiqua", Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('P R O L O G U E   ·   K O I P A G E', cx, cy);

  ctx.fillStyle = 'rgba(234, 212, 180, 0.32)';
  ctx.font = '400 12px "Source Han Serif SC", "Noto Serif SC", "Songti SC", "Microsoft YaHei", serif';
  ctx.fillText('翻开新页', cx, cy + ringR + 24);
  ctx.restore();

  return off;
}

function drawMoonStamp(size: number): HTMLCanvasElement {
  const stamp = document.createElement('canvas');
  stamp.width = size;
  stamp.height = size;
  const ctx = stamp.getContext('2d');
  if (!ctx) return stamp;

  const cx = size * 0.5;
  const cy = size * 0.5;
  const r = size * 0.36;

  ctx.fillStyle = '#fbf0dc';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.arc(cx + r * 0.38, cy - r * 0.24, r * 0.86, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';

  return stamp;
}

function drawSakuraBranch(
  ctx: CanvasRenderingContext2D,
  startX: number,
  startY: number,
  cp1X: number,
  cp1Y: number,
  cp2X: number,
  cp2Y: number,
  endX: number,
  endY: number,
  thickness: number,
  twig: { t: number; dx: number; dy: number },
  blossoms: readonly { t: number; dx: number; dy: number; r: number; rot: number }[],
): void {
  ctx.save();
  ctx.strokeStyle = '#080712';
  ctx.lineCap = 'round';
  ctx.lineWidth = thickness;
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.bezierCurveTo(cp1X, cp1Y, cp2X, cp2Y, endX, endY);
  ctx.stroke();

  const cubicAt = (t: number): Point => {
    const mt = 1 - t;
    return {
      x: mt * mt * mt * startX + 3 * mt * mt * t * cp1X + 3 * mt * t * t * cp2X + t * t * t * endX,
      y: mt * mt * mt * startY + 3 * mt * mt * t * cp1Y + 3 * mt * t * t * cp2Y + t * t * t * endY,
    };
  };

  // Secondary delicate twig fork
  const forkBase = cubicAt(twig.t);
  ctx.lineWidth = Math.max(1.4, thickness * 0.45);
  ctx.beginPath();
  ctx.moveTo(forkBase.x, forkBase.y);
  ctx.quadraticCurveTo(
    forkBase.x + twig.dx * 0.55,
    forkBase.y + twig.dy * 0.3,
    forkBase.x + twig.dx,
    forkBase.y + twig.dy,
  );
  ctx.stroke();

  for (const b of blossoms) {
    const anchor = cubicAt(b.t);
    const bx = anchor.x + b.dx;
    const by = anchor.y + b.dy;
    ctx.strokeStyle = 'rgba(18, 14, 28, 0.72)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(anchor.x, anchor.y);
    ctx.lineTo(bx, by);
    ctx.stroke();

    // Soft lunar bloom behind blossom
    const halo = ctx.createRadialGradient(bx, by, 0, bx, by, b.r * 2.1);
    halo.addColorStop(0, 'rgba(248, 224, 232, 0.28)');
    halo.addColorStop(1, 'rgba(218, 174, 198, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(bx, by, b.r * 2.1, 0, Math.PI * 2);
    ctx.fill();

    // 5-petal crisp blossom silhouette
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(b.rot);
    ctx.fillStyle = 'rgba(246, 222, 232, 0.72)';
    for (let p = 0; p < 5; p++) {
      ctx.save();
      ctx.rotate((p * Math.PI * 2) / 5);
      ctx.beginPath();
      ctx.ellipse(0, -b.r * 0.52, b.r * 0.34, b.r * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = 'rgba(255, 224, 168, 0.78)';
    ctx.beginPath();
    ctx.arc(0, 0, b.r * 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function renderPage2Backdrop(
  width: number,
  height: number,
  dpr: number,
  grainPattern: CanvasPattern | null,
): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(width * dpr));
  off.height = Math.max(1, Math.round(height * dpr));
  const ctx = off.getContext('2d');
  if (!ctx) return off;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. Twilight nocturne sky
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#070914');
  sky.addColorStop(0.54, '#131630');
  sky.addColorStop(0.84, '#241b39');
  sky.addColorStop(1, '#120e1e');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // 2. Lunar atmospheric halo & diagonal volumetric moonlight beams
  const moonX = width * 0.75;
  const moonY = height * 0.22;
  const moonRadius = Math.max(22, Math.min(36, Math.min(width, height) * 0.055));

  const moonGlow = ctx.createRadialGradient(moonX, moonY, moonRadius * 0.2, moonX, moonY, Math.max(width, height) * 0.56);
  moonGlow.addColorStop(0, 'rgba(252, 240, 214, 0.28)');
  moonGlow.addColorStop(0.18, 'rgba(214, 198, 240, 0.13)');
  moonGlow.addColorStop(0.55, 'rgba(130, 120, 195, 0.05)');
  moonGlow.addColorStop(1, 'rgba(15, 14, 30, 0)');
  ctx.fillStyle = moonGlow;
  ctx.fillRect(0, 0, width, height);

  // Soft feather-tapered diagonal volumetric moonlight beams (zero hard caps)
  const beams = [
    { angle: 2.24, widthFrac: 0.24, alpha: 0.055 },
    { angle: 2.12, widthFrac: 0.34, alpha: 0.038 },
    { angle: 2.38, widthFrac: 0.18, alpha: 0.035 },
  ];
  const rayLen = Math.hypot(width, height) * 1.05;
  for (const beam of beams) {
    ctx.save();
    ctx.translate(moonX, moonY);
    ctx.rotate(beam.angle);
    const halfSpread = Math.min(width, height) * beam.widthFrac;
    const beamGrad = ctx.createRadialGradient(0, 0, moonRadius * 0.4, 0, 0, rayLen);
    beamGrad.addColorStop(0, 'rgba(246, 232, 208, 0)');
    beamGrad.addColorStop(0.14, `rgba(246, 232, 208, ${beam.alpha})`);
    beamGrad.addColorStop(0.55, `rgba(186, 176, 230, ${(beam.alpha * 0.36).toFixed(4)})`);
    beamGrad.addColorStop(1, 'rgba(186, 176, 230, 0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(rayLen, -halfSpread);
    ctx.lineTo(rayLen, halfSpread);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Concentric gossamer lunar rings & crisp crescent moon
  ctx.save();
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonRadius * 1.9, -0.3, Math.PI * 1.25);
  ctx.stroke();

  ctx.setLineDash([1.5, 4]);
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.14)';
  ctx.beginPath();
  ctx.arc(moonX, moonY, moonRadius * 2.55, 0.4, Math.PI * 1.75);
  ctx.stroke();
  ctx.setLineDash([]);

  const stampSize = Math.round(moonRadius * 3.2);
  const moonStamp = drawMoonStamp(stampSize);
  ctx.shadowColor = 'rgba(255, 242, 214, 0.55)';
  ctx.shadowBlur = 18;
  ctx.drawImage(moonStamp, moonX - stampSize * 0.5, moonY - stampSize * 0.5);
  ctx.restore();

  // 3. Layered Paper-Cut Silhouettes (剪纸光影箱)
  // Layer 1: Far mountain ridge
  ctx.save();
  ctx.shadowColor = 'rgba(3, 2, 10, 0.45)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = -4;
  ctx.fillStyle = '#17152c';
  ctx.beginPath();
  ctx.moveTo(0, height * 0.8);
  ctx.bezierCurveTo(width * 0.2, height * 0.72, width * 0.34, height * 0.81, width * 0.52, height * 0.76);
  ctx.bezierCurveTo(width * 0.72, height * 0.71, width * 0.86, height * 0.79, width, height * 0.73);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(218, 210, 245, 0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // Layer 2: Mid-ground ridge + crisp upturned pavilion eaves & lantern on lower-left
  ctx.save();
  ctx.shadowColor = 'rgba(3, 2, 10, 0.55)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = -5;
  ctx.fillStyle = '#0f0f20';
  ctx.beginPath();
  ctx.moveTo(0, height * 0.86);
  ctx.quadraticCurveTo(width * 0.09, height * 0.835, width * 0.145, height * 0.842);
  // Crisp upturned Japanese eaves silhouette
  const roofCenterX = width * 0.185;
  const roofBaseY = height * 0.822;
  ctx.lineTo(roofCenterX - 24, roofBaseY + 11);
  ctx.lineTo(roofCenterX - 38, roofBaseY - 2);
  ctx.quadraticCurveTo(roofCenterX - 14, roofBaseY + 1, roofCenterX, roofBaseY - 12);
  ctx.quadraticCurveTo(roofCenterX + 14, roofBaseY + 1, roofCenterX + 38, roofBaseY - 2);
  ctx.lineTo(roofCenterX + 24, roofBaseY + 11);
  ctx.lineTo(width * 0.228, height * 0.846);
  ctx.bezierCurveTo(width * 0.38, height * 0.86, width * 0.6, height * 0.81, width * 0.78, height * 0.855);
  ctx.quadraticCurveTo(width * 0.9, height * 0.88, width, height * 0.825);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.18)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Delicate hanging eave lantern ember
  const lanternX = roofCenterX + 22;
  const lanternY = roofBaseY + 10;
  ctx.strokeStyle = 'rgba(234, 212, 180, 0.26)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(lanternX, roofBaseY + 2);
  ctx.lineTo(lanternX, lanternY - 3);
  ctx.stroke();

  const lanternGlow = ctx.createRadialGradient(lanternX, lanternY, 0, lanternX, lanternY, 15);
  lanternGlow.addColorStop(0, 'rgba(255, 228, 166, 0.92)');
  lanternGlow.addColorStop(0.28, 'rgba(242, 154, 92, 0.42)');
  lanternGlow.addColorStop(1, 'rgba(242, 154, 92, 0)');
  ctx.fillStyle = lanternGlow;
  ctx.beginPath();
  ctx.arc(lanternX, lanternY, 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Layer 3: Foreground ground silhouette
  ctx.save();
  ctx.shadowColor = 'rgba(2, 1, 8, 0.65)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = -4;
  ctx.fillStyle = '#070711';
  ctx.beginPath();
  ctx.moveTo(0, height * 0.91);
  ctx.bezierCurveTo(width * 0.24, height * 0.945, width * 0.48, height * 0.895, width * 0.72, height * 0.93);
  ctx.quadraticCurveTo(width * 0.88, height * 0.95, width, height * 0.905);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(210, 200, 238, 0.13)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // Foreground Weeping Sakura Branches framing top-left and lower-right
  drawSakuraBranch(
    ctx,
    -10, height * 0.07,
    width * 0.08, height * 0.15,
    width * 0.18, height * 0.13,
    width * 0.26, height * 0.23,
    4.5,
    { t: 0.48, dx: 48, dy: -22 },
    [
      { t: 0.32, dx: 10, dy: 16, r: 5.5, rot: 0.2 },
      { t: 0.56, dx: -6, dy: 20, r: 5, rot: 1.1 },
      { t: 0.78, dx: 14, dy: 14, r: 6.2, rot: 2.3 },
      { t: 0.96, dx: 7, dy: 10, r: 4.8, rot: 0.7 },
    ],
  );
  drawSakuraBranch(
    ctx,
    width + 10, height * 0.83,
    width * 0.9, height * 0.78,
    width * 0.81, height * 0.8,
    width * 0.73, height * 0.72,
    4.2,
    { t: 0.45, dx: -44, dy: 18 },
    [
      { t: 0.4, dx: -10, dy: -15, r: 5.4, rot: 0.5 },
      { t: 0.68, dx: 6, dy: -17, r: 5, rot: 1.9 },
      { t: 0.94, dx: -12, dy: -9, r: 5.8, rot: 2.8 },
    ],
  );

  // Subtle paper grain & left book-spine fold crease
  if (grainPattern) {
    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = grainPattern;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
  drawSpineGutter(ctx, height);

  return off;
}

function drawColophon(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  reveal: number,
  emblemImage: HTMLImageElement | null,
  emblemLoaded: boolean,
): void {
  const eased = 1 - Math.pow(1 - clamp01(reveal), 3);
  if (eased <= 0.005) return;

  const scale = Math.max(0.66, Math.min(1, Math.min(width / 600, height / 460)));
  const cx = width * 0.5;
  const cy = height * 0.44 + (1 - eased) * 16;

  ctx.save();
  ctx.globalAlpha = eased;

  // Cameo medallion
  const emblemSize = 86 * scale;
  const bezelPad = 6 * scale;
  const outerSize = emblemSize + bezelPad * 2;
  const ox = cx - outerSize * 0.5;
  const oy = cy - emblemSize * 0.95;

  ctx.save();
  ctx.shadowColor = 'rgba(6, 4, 16, 0.65)';
  ctx.shadowBlur = 28 * scale;
  ctx.shadowOffsetY = 10 * scale;
  const bezelGrad = ctx.createLinearGradient(ox, oy, ox + outerSize, oy + outerSize);
  bezelGrad.addColorStop(0, 'rgba(236, 214, 180, 0.26)');
  bezelGrad.addColorStop(1, 'rgba(34, 26, 54, 0.72)');
  ctx.fillStyle = bezelGrad;
  traceRoundedRect(ctx, ox, oy, outerSize, outerSize, 26 * scale);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = 'rgba(236, 214, 180, 0.5)';
  ctx.lineWidth = 1;
  traceRoundedRect(ctx, ox, oy, outerSize, outerSize, 26 * scale);
  ctx.stroke();

  const ix = ox + bezelPad;
  const iy = oy + bezelPad;
  ctx.save();
  traceRoundedRect(ctx, ix, iy, emblemSize, emblemSize, 20 * scale);
  ctx.clip();
  ctx.fillStyle = '#473766';
  ctx.fillRect(ix, iy, emblemSize, emblemSize);
  if (emblemImage && emblemLoaded) {
    ctx.drawImage(emblemImage, ix, iy, emblemSize, emblemSize);
  }
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  traceRoundedRect(ctx, ix + 0.5, iy + 0.5, emblemSize - 1, emblemSize - 1, 20 * scale);
  ctx.stroke();

  // Chinese editorial title: 恋  页
  const titleY = oy + outerSize + 36 * scale;
  const titleGrad = ctx.createLinearGradient(0, titleY - 22 * scale, 0, titleY + 20 * scale);
  titleGrad.addColorStop(0, '#fffbf3');
  titleGrad.addColorStop(1, '#e4cfa9');

  ctx.fillStyle = titleGrad;
  ctx.font = `500 ${Math.round(42 * scale)}px "Source Han Serif SC", "Noto Serif SC", "Songti SC", "STZhongsong", "FangSong", "Microsoft YaHei", serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('恋  页', cx, titleY);

  // Hand-carved Vermilion Hanko Seal (恋) beside the title
  const sealProgress = clamp01((eased - 0.25) / 0.75);
  if (sealProgress > 0.02) {
    const sealSize = 20 * scale;
    const sealScale = 1 + (1 - sealProgress) * 0.18;
    const sx = cx + 68 * scale;
    const sy = titleY - 11 * scale;

    ctx.save();
    ctx.globalAlpha = eased * sealProgress;
    ctx.translate(sx, sy);
    ctx.rotate(-0.07);
    ctx.scale(sealScale, sealScale);
    ctx.fillStyle = '#c93b4b';
    traceRoundedRect(ctx, -sealSize * 0.5, -sealSize * 0.5, sealSize, sealSize, 3 * scale);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 240, 232, 0.55)';
    ctx.lineWidth = 0.9;
    traceRoundedRect(ctx, -sealSize * 0.5 + 1.8, -sealSize * 0.5 + 1.8, sealSize - 3.6, sealSize - 3.6, 2 * scale);
    ctx.stroke();
    ctx.fillStyle = '#fff5ee';
    ctx.font = `600 ${Math.round(12 * scale)}px "Source Han Serif SC", "Noto Serif SC", "Songti SC", "Microsoft YaHei", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('恋', 0, 0.5);
    ctx.restore();
  }

  // English title + tapered hairlines
  const enY = titleY + 34 * scale;
  ctx.fillStyle = '#e0c7a4';
  ctx.font = `italic 500 ${Math.round(14.5 * scale)}px "Palatino Linotype", "Book Antiqua", Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('K o i P a g e', cx, enY);

  const ruleSpan = 28 * scale;
  const ruleGap = 54 * scale;
  const leftRule = ctx.createLinearGradient(cx - ruleGap - ruleSpan, enY, cx - ruleGap, enY);
  leftRule.addColorStop(0, 'rgba(224, 199, 164, 0)');
  leftRule.addColorStop(1, 'rgba(224, 199, 164, 0.65)');
  ctx.strokeStyle = leftRule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - ruleGap - ruleSpan, enY);
  ctx.lineTo(cx - ruleGap, enY);
  ctx.stroke();

  const rightRule = ctx.createLinearGradient(cx + ruleGap, enY, cx + ruleGap + ruleSpan, enY);
  rightRule.addColorStop(0, 'rgba(224, 199, 164, 0.65)');
  rightRule.addColorStop(1, 'rgba(224, 199, 164, 0)');
  ctx.strokeStyle = rightRule;
  ctx.beginPath();
  ctx.moveTo(cx + ruleGap, enY);
  ctx.lineTo(cx + ruleGap + ruleSpan, enY);
  ctx.stroke();

  // Tagline
  const tagProgress = clamp01((eased - 0.35) / 0.65);
  if (tagProgress > 0.01) {
    ctx.save();
    ctx.globalAlpha = eased * tagProgress * 0.78;
    ctx.fillStyle = '#ece4f4';
    ctx.font = `400 ${Math.round(12.5 * scale)}px "Source Han Serif SC", "Noto Serif SC", "Songti SC", "Microsoft YaHei", serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('收 藏 相 遇 ， 续 写 下 一 页', cx, enY + 26 * scale);
    ctx.restore();
  }

  ctx.restore();
}

function paintCurledPage(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  geom: PageTurnGeometry,
  drawFront: (target: CanvasRenderingContext2D) => void,
  backStyle: 'vellum' | 'parchment',
  grainPattern: CanvasPattern | null,
): void {
  if (!geom.active) {
    if (geom.frontPoly.length >= 3) {
      drawFront(ctx);
    }
    return;
  }

  const rect: Point[] = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];

  // 1. Cast shadow falling onto the revealed surface (Page 2 or live app)
  const revealedPoly = clipPolygonHalfPlane(rect, geom.nx, geom.ny, geom.d, false);
  if (revealedPoly.length >= 3 && geom.shadowWidth > 1) {
    ctx.save();
    tracePolygon(ctx, revealedPoly);
    ctx.clip();
    const shadowGrad = ctx.createLinearGradient(
      geom.foldMidX,
      geom.foldMidY,
      geom.foldMidX + geom.nx * geom.shadowWidth,
      geom.foldMidY + geom.ny * geom.shadowWidth,
    );
    shadowGrad.addColorStop(0, 'rgba(3, 2, 10, 0.62)');
    shadowGrad.addColorStop(0.35, 'rgba(6, 4, 16, 0.26)');
    shadowGrad.addColorStop(1, 'rgba(6, 4, 16, 0)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 2. Unturned front portion of the turning sheet
  if (geom.frontPoly.length >= 3) {
    ctx.save();
    tracePolygon(ctx, geom.frontPoly);
    ctx.clip();
    drawFront(ctx);

    const creaseShade = ctx.createLinearGradient(
      geom.foldMidX - geom.nx * 36,
      geom.foldMidY - geom.ny * 36,
      geom.foldMidX,
      geom.foldMidY,
    );
    creaseShade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    creaseShade.addColorStop(1, 'rgba(5, 3, 14, 0.28)');
    ctx.fillStyle = creaseShade;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // 3. Curled-back reverse flap with cylindrical paper sheen
  if (geom.backPoly.length >= 3) {
    // Drop shadow cast by the curled flap onto the unturned page
    ctx.save();
    tracePolygon(ctx, geom.backPoly);
    ctx.shadowColor = 'rgba(3, 2, 10, 0.56)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetX = -geom.nx * 5;
    ctx.shadowOffsetY = -geom.ny * 5;
    ctx.fillStyle = '#0d0b18';
    ctx.fill();
    ctx.restore();

    // Cylindrical paper curvature shading
    ctx.save();
    tracePolygon(ctx, geom.backPoly);
    ctx.clip();

    const span = Math.max(24, geom.curlWidth);
    const curlGrad = ctx.createLinearGradient(
      geom.foldMidX,
      geom.foldMidY,
      geom.foldMidX - geom.nx * span,
      geom.foldMidY - geom.ny * span,
    );
    if (backStyle === 'vellum') {
      curlGrad.addColorStop(0, '#0c0918');
      curlGrad.addColorStop(0.18, '#211a37');
      curlGrad.addColorStop(0.38, '#53476d');
      curlGrad.addColorStop(0.66, '#28203d');
      curlGrad.addColorStop(1, '#151125');
    } else {
      curlGrad.addColorStop(0, '#120e1e');
      curlGrad.addColorStop(0.16, '#2e2545');
      curlGrad.addColorStop(0.32, '#716189');
      curlGrad.addColorStop(0.42, '#a795b0');
      curlGrad.addColorStop(0.68, '#41345c');
      curlGrad.addColorStop(1, '#1c172d');
    }
    ctx.fillStyle = curlGrad;
    ctx.fillRect(0, 0, width, height);

    if (grainPattern) {
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = grainPattern;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();

    // Gilded paper edge highlight
    ctx.save();
    tracePolygon(ctx, geom.backPoly);
    ctx.strokeStyle = backStyle === 'parchment'
      ? 'rgba(242, 224, 196, 0.44)'
      : 'rgba(234, 212, 180, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Mount and drive the full-viewport physical page-turn theater inside `#startup-splash`.
 */
export function startStartupTheater(
  splash: HTMLElement | null,
  options: { reducedMotion: boolean },
): StartupTheaterHandle {
  let complete = false;
  let destroyed = false;
  let resolveFinished!: () => void;
  const finished = new Promise<void>(resolve => { resolveFinished = resolve; });

  const finishOnce = () => {
    if (complete) return;
    complete = true;
    resolveFinished();
  };

  if (!splash || options.reducedMotion) {
    finishOnce();
    return {
      finished,
      markAppReady: () => {},
      skip: () => {},
      finishNow: () => {},
      isComplete: () => complete,
      destroy: () => { destroyed = true; },
    };
  }

  const canvas = splash.querySelector<HTMLCanvasElement>('#startup-canvas');
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) {
    finishOnce();
    return {
      finished,
      markAppReady: () => {},
      skip: () => {},
      finishNow: () => {},
      isComplete: () => complete,
      destroy: () => { destroyed = true; },
    };
  }

  const startTimeMs = performance.now();
  const state: TheaterState = {
    startTimeMs,
    appReady: false,
    appReadyAtMs: null,
    skipRequested: false,
    skipRequestedAtMs: null,
    act3StartMs: null,
    act3DurationMs: THEATER_TIMING.ACT3_DURATION_MS,
  };

  const stars = buildStars(46);
  const fireflies = buildFireflies(16);
  const petals = buildPetals(10);
  const grainPattern = createGrainPattern(ctx);
  const fireflySprites = { warm: createFireflySprite(true), cool: createFireflySprite(false) };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let page1Cache: HTMLCanvasElement | null = null;
  let page2BackdropCache: HTMLCanvasElement | null = null;
  let page2BackdropKey = '';
  let colophonSprite: HTMLCanvasElement | null = null;
  let colophonSpriteKey = '';

  const emblemImage = new Image();
  let emblemLoaded = false;
  emblemImage.onload = () => { emblemLoaded = true; };
  emblemImage.src = '/brand/koipage-192.png';

  /**
   * 只重画第一页封面缓存（体积小、mount 前需要它做首帧底图）。第二页的
   * 全屏夜景（含逐像素噪点与多组 shadowBlur）不再在这里同步绘制：把它留给
   * `ensurePage2Backdrop()`，等 React 挂载完成、第一页开始翻起后再按需生成，
   * 避免阻塞 mount()。尺寸变化时先丢弃旧缓存，下一帧实际需要时再重建。
   */
  const rebuildBuffers = () => {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    page1Cache = renderPage1Cover(width, height, dpr, grainPattern);
    page2BackdropCache = null;
    page2BackdropKey = '';
  };

  rebuildBuffers();

  const ensurePage2Backdrop = () => {
    const key = `${width}x${height}@${dpr}`;
    if (page2BackdropCache && page2BackdropKey === key) return;
    page2BackdropCache = renderPage2Backdrop(width, height, dpr, grainPattern);
    page2BackdropKey = key;
  };

  /**
   * 尾页徽章（含 shadowBlur 与多组渐变）预渲染成一张整屏透明贴图，动画期间
   * 只按 `colophonReveal` 的缓动值设置 `globalAlpha` 后 drawImage 复用；
   * 尺寸或徽标加载状态变化时自动重建。避免每帧重跑阴影模糊与文字排版。
   */
  const ensureColophonSprite = (): HTMLCanvasElement | null => {
    const key = `${width}x${height}@${dpr}:${emblemLoaded ? 'emblem' : 'plain'}`;
    if (colophonSprite && colophonSpriteKey === key) return colophonSprite;
    try {
      const off = document.createElement('canvas');
      off.width = Math.round(width * dpr);
      off.height = Math.round(height * dpr);
      const offCtx = off.getContext('2d');
      if (!offCtx) return null;
      offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawColophon(offCtx, width, height, 1, emblemImage, emblemLoaded);
      colophonSprite = off;
      colophonSpriteKey = key;
      return off;
    } catch {
      return null;
    }
  };

  const drawPage1 = (target: CanvasRenderingContext2D) => {
    if (page1Cache) {
      target.drawImage(page1Cache, 0, 0, width, height);
    }
  };

  const drawPage2Composite = (target: CanvasRenderingContext2D, elapsedMs: number, colophonReveal: number) => {
    if (page2BackdropCache) {
      target.drawImage(page2BackdropCache, 0, 0, width, height);
    }

    // Twinkling stars
    for (const s of stars) {
      const alpha = s.baseAlpha * (0.55 + 0.45 * Math.sin(elapsedMs * s.speed + s.phase));
      target.fillStyle = `rgba(244, 238, 255, ${alpha.toFixed(3)})`;
      target.beginPath();
      target.arc(s.xFrac * width, s.yFrac * height, s.radius, 0, Math.PI * 2);
      target.fill();
    }

    // Drifting sakura petals
    for (const p of petals) {
      const tSec = elapsedMs * 0.001;
      const px = ((p.xFrac * width + p.vx * tSec + Math.sin(tSec * 1.4 + p.phase) * 14) % width + width) % width;
      const py = ((p.yFrac * height + p.vy * tSec) % height + height) % height;
      const rot = p.phase + tSec * p.spin;
      target.save();
      target.translate(px, py);
      target.rotate(rot);
      target.fillStyle = 'rgba(248, 218, 228, 0.68)';
      target.beginPath();
      target.ellipse(0, 0, p.size, p.size * 0.54, 0, 0, Math.PI * 2);
      target.fill();
      target.restore();
    }

    // Organic glowing fireflies: pre-baked glow sprites scaled + alpha-pulsed per
    // frame (no per-frame createRadialGradient / shadowBlur).
    for (const f of fireflies) {
      const cx = f.xFrac * width;
      const cy = f.yFrac * height;
      const fx = cx + Math.sin(elapsedMs * f.sx + f.phase) * f.rx;
      const fy = cy + Math.cos(elapsedMs * f.sy + f.phase * 1.3) * f.ry;
      const pulse = 0.55 + 0.45 * Math.sin(elapsedMs * 0.004 + f.phase);

      const sprite = f.warm ? fireflySprites.warm : fireflySprites.cool;
      if (!sprite) continue;
      const radius = f.size * 4.5;
      target.save();
      target.globalAlpha = clamp01(pulse);
      target.drawImage(sprite, fx - radius, fy - radius, radius * 2, radius * 2);
      target.restore();
    }

    // Colophon medallion is shadow-blurred + gradient heavy: render once into a
    // transparent sprite and fade it with globalAlpha instead of redrawing per frame.
    const easedReveal = 1 - Math.pow(1 - clamp01(colophonReveal), 3);
    if (easedReveal > 0.005) {
      const sprite = ensureColophonSprite();
      if (sprite) {
        target.save();
        target.globalAlpha = easedReveal;
        target.drawImage(sprite, 0, 0, width, height);
        target.restore();
      } else {
        drawColophon(target, width, height, colophonReveal, emblemImage, emblemLoaded);
      }
    }
  };

  let rafId = 0;
  let theaterMarkedReady = false;

  const latchAct3 = (nowMs: number) => {
    if (state.act3StartMs !== null || !state.appReady) return;
    // F1：移除 1720ms 硬锁。appReady 一旦为真，下一帧就进入第三幕翻页；
    // 用户点跳过时仍沿用更短的 SKIP_TURN_DURATION_MS。
    state.act3StartMs = nowMs;
    state.act3DurationMs = state.skipRequested
      ? THEATER_TIMING.SKIP_TURN_DURATION_MS
      : THEATER_TIMING.ACT3_DURATION_MS;
  };

  const renderFrame = (nowMs: number) => {
    if (destroyed) return;
    latchAct3(nowMs);
    const frame = computeTheaterFrame(state, nowMs);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Act 1 开始（或用户已请求跳过、或第三幕已接管）之前，第一页封面完整盖住
    // 画面：不绘制第二页、也不生成第二页夜景缓存，只做一次整页 blit。
    const finaleStarted = frame.act1Progress > 0 || frame.act3Progress > 0 || frame.done;
    if (frame.act3Progress <= 0 && !finaleStarted) {
      drawPage1(ctx);
    } else if (frame.act3Progress <= 0) {
      // 第一页开始卷起：此刻才按需绘制第二页夜景底图，随后叠加粒子与卷页。
      ensurePage2Backdrop();
      drawPage2Composite(ctx, frame.elapsedMs, frame.colophonReveal);
      if (frame.act1Progress < 1) {
        const act1Geom = computePageTurnGeometry(width, height, frame.act1Progress);
        paintCurledPage(ctx, width, height, act1Geom, drawPage1, 'vellum', grainPattern);
      }
    } else if (!frame.done) {
      // 跳过路径可能跳过 act1Progress<1 的帧，这里同样保证夜景底图就绪。
      ensurePage2Backdrop();
      const act3Geom = computePageTurnGeometry(width, height, frame.act3Progress);
      paintCurledPage(
        ctx,
        width,
        height,
        act3Geom,
        target => drawPage2Composite(target, frame.elapsedMs, frame.colophonReveal),
        'parchment',
        grainPattern,
      );
    }

    if (!theaterMarkedReady) {
      theaterMarkedReady = true;
      splash.dataset.theaterReady = '';
    }

    if (frame.act3Progress > 0 || frame.done) {
      splash.dataset.skipHidden = '';
    }

    if (frame.done) {
      finishOnce();
      return;
    }

    rafId = window.requestAnimationFrame(renderFrame);
  };

  const onPointerDown = () => {
    if (!state.skipRequested) {
      state.skipRequested = true;
      state.skipRequestedAtMs = performance.now();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      onPointerDown();
    }
  };

  const onResize = () => {
    if (!destroyed) rebuildBuffers();
  };

  splash.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onResize);

  rafId = window.requestAnimationFrame(renderFrame);

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    splash.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onResize);
    page1Cache = null;
    page2BackdropCache = null;
    page2BackdropKey = '';
    colophonSprite = null;
    colophonSpriteKey = '';
  };

  const finishNow = () => {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    finishOnce();
  };

  return {
    finished,
    markAppReady: () => {
      if (!state.appReady) {
        state.appReady = true;
        state.appReadyAtMs = performance.now();
      }
    },
    skip: onPointerDown,
    finishNow,
    isComplete: () => complete,
    destroy,
  };
}
