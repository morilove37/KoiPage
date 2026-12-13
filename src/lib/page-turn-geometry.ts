export interface Point {
  x: number;
  y: number;
}

export interface PageTurnGeometry {
  active: boolean;
  progress: number;
  eased: number;
  nx: number;
  ny: number;
  d: number;
  foldMidX: number;
  foldMidY: number;
  curlWidth: number;
  shadowWidth: number;
  frontPoly: Point[];
  backPoly: Point[];
}

export interface TheaterState {
  startTimeMs: number;
  appReady: boolean;
  appReadyAtMs: number | null;
  skipRequested: boolean;
  skipRequestedAtMs: number | null;
  act3StartMs: number | null;
  act3DurationMs: number;
}

export interface TheaterFrame {
  elapsedMs: number;
  act1Progress: number;
  colophonReveal: number;
  act3Progress: number;
  showSkipHint: boolean;
  done: boolean;
}

export const THEATER_TIMING = {
  ACT1_START_MS: 110,
  ACT1_DURATION_MS: 780,
  ACT2_COLOPHON_START_MS: 460,
  ACT2_COLOPHON_DURATION_MS: 680,
  ACT3_EARLIEST_START_MS: 1720,
  ACT3_DURATION_MS: 740,
  SKIP_TURN_DURATION_MS: 300,
  SKIP_HINT_SHOW_MS: 380,
} as const;

const POLY_EPSILON = 1e-6;
const VERTEX_DEDUP_EPSILON = 1e-4;

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Physically weighted page-turn easing: gentle anticipation lift, fluid sweep
 * across the middle, and poised deceleration as the corner settles off-screen.
 */
export function easePageTurn(raw: number): number {
  const t = clamp01(raw);
  if (t === 0 || t === 1) return t;
  const cubic = t < 0.5
    ? 3.2 * t * t * t
    : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const sine = 0.5 - 0.5 * Math.cos(Math.PI * t);
  return clamp01(cubic * 0.65 + sine * 0.35);
}

/**
 * Sutherland-Hodgman half-plane clipper for `x * nx + y * ny - d`.
 * When `keepNegative` is true, retains `<= 0` (the unturned front sheet);
 * otherwise retains `>= 0` (the lifted corner reflected into the back flap).
 */
export function clipPolygonHalfPlane(
  polygon: readonly Point[],
  nx: number,
  ny: number,
  d: number,
  keepNegative: boolean,
): Point[] {
  if (polygon.length < 3) return [];

  const isInside = (p: Point): boolean => {
    const dist = p.x * nx + p.y * ny - d;
    return keepNegative ? dist <= POLY_EPSILON : dist >= -POLY_EPSILON;
  };

  const intersect = (a: Point, b: Point): Point => {
    const da = a.x * nx + a.y * ny - d;
    const db = b.x * nx + b.y * ny - d;
    const denom = da - db;
    if (Math.abs(denom) <= 1e-9) {
      return { x: a.x, y: a.y };
    }
    const t = da / denom;
    return {
      x: a.x + t * (b.x - a.x),
      y: a.y + t * (b.y - a.y),
    };
  };

  const output: Point[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const current = polygon[i];
    const prev = polygon[(i + polygon.length - 1) % polygon.length];
    const currIn = isInside(current);
    const prevIn = isInside(prev);

    if (currIn) {
      if (!prevIn) {
        output.push(intersect(prev, current));
      }
      output.push({ x: current.x, y: current.y });
    } else if (prevIn) {
      output.push(intersect(prev, current));
    }
  }

  const deduped: Point[] = [];
  for (const pt of output) {
    const last = deduped[deduped.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > VERTEX_DEDUP_EPSILON) {
      deduped.push(pt);
    }
  }
  if (deduped.length >= 2) {
    const first = deduped[0];
    const last = deduped[deduped.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= VERTEX_DEDUP_EPSILON) {
      deduped.pop();
    }
  }
  return deduped.length >= 3 ? deduped : [];
}

/** Reflect a point across the fold line `x * nx + y * ny = d`. */
export function reflectPointAcrossLine(point: Point, nx: number, ny: number, d: number): Point {
  const s = point.x * nx + point.y * ny - d;
  return {
    x: point.x - 2 * s * nx,
    y: point.y - 2 * s * ny,
  };
}

/**
 * Compute full-viewport page-turn polygons, fold basis vectors, and shadow/curl
 * spans for a normalized progress `0..1` lifting from bottom-right to top-left.
 */
export function computePageTurnGeometry(width: number, height: number, rawProgress: number): PageTurnGeometry {
  const progress = clamp01(rawProgress);
  const rect: Point[] = width > 0 && height > 0
    ? [
        { x: 0, y: 0 },
        { x: width, y: 0 },
        { x: width, y: height },
        { x: 0, y: height },
      ]
    : [];

  if (rect.length === 0 || progress <= 0) {
    return {
      active: false,
      progress: 0,
      eased: 0,
      nx: 1,
      ny: 0,
      d: width,
      foldMidX: width,
      foldMidY: height,
      curlWidth: 0,
      shadowWidth: 0,
      frontPoly: rect,
      backPoly: [],
    };
  }

  if (progress >= 1) {
    return {
      active: false,
      progress: 1,
      eased: 1,
      nx: 1,
      ny: 0,
      d: 0,
      foldMidX: 0,
      foldMidY: 0,
      curlWidth: 0,
      shadowWidth: 0,
      frontPoly: [],
      backPoly: [],
    };
  }

  const eased = easePageTurn(progress);
  const theta = 0.62 * Math.pow(1 - eased, 1.15) + 0.14 * eased;
  const nx = Math.cos(theta);
  const ny = Math.sin(theta);

  const sMax = width * nx + height * ny;
  const shadowMargin = Math.min(120, Math.max(64, width * 0.085));
  const d = sMax * (1 - eased) - shadowMargin * eased;

  const frontPoly = clipPolygonHalfPlane(rect, nx, ny, d, true);
  const liftedPoly = clipPolygonHalfPlane(rect, nx, ny, d, false);
  const backPoly = liftedPoly.length >= 3
    ? liftedPoly.map(pt => reflectPointAcrossLine(pt, nx, ny, d))
    : [];

  const sCenter = width * 0.5 * nx + height * 0.5 * ny - d;
  const foldMidX = width * 0.5 - sCenter * nx;
  const foldMidY = height * 0.5 - sCenter * ny;

  const minDim = Math.min(width, height);
  const curlWidth = Math.max(36, minDim * (0.16 + 0.24 * Math.sin(Math.PI * eased)));
  const shadowWidth = Math.max(12, Math.min(130, width * 0.11) * Math.sin(Math.PI * Math.min(1, eased * 1.04)));

  return {
    active: true,
    progress,
    eased,
    nx,
    ny,
    d,
    foldMidX,
    foldMidY,
    curlWidth,
    shadowWidth,
    frontPoly,
    backPoly,
  };
}

/**
 * Evaluate the 3-act theater state at `nowMs`. Act 3 never begins before
 * `state.appReady` is true so the transparent finale turn never reveals an
 * unmounted application root.
 */
export function computeTheaterFrame(state: TheaterState, nowMs: number): TheaterFrame {
  const elapsedMs = Math.max(0, nowMs - state.startTimeMs);

  let act3StartMs = state.act3StartMs;
  let act3DurationMs = state.act3DurationMs;

  if (act3StartMs === null && state.appReady) {
    if (state.skipRequested) {
      act3StartMs = Math.max(
        state.skipRequestedAtMs ?? nowMs,
        state.appReadyAtMs ?? nowMs,
      );
      act3DurationMs = THEATER_TIMING.SKIP_TURN_DURATION_MS;
    } else if (elapsedMs >= THEATER_TIMING.ACT3_EARLIEST_START_MS) {
      act3StartMs = Math.max(
        state.startTimeMs + THEATER_TIMING.ACT3_EARLIEST_START_MS,
        state.appReadyAtMs ?? nowMs,
      );
      act3DurationMs = THEATER_TIMING.ACT3_DURATION_MS;
    }
  }

  const rawAct1 = clamp01(
    (elapsedMs - THEATER_TIMING.ACT1_START_MS) / THEATER_TIMING.ACT1_DURATION_MS,
  );
  const rawColophon = clamp01(
    (elapsedMs - THEATER_TIMING.ACT2_COLOPHON_START_MS) / THEATER_TIMING.ACT2_COLOPHON_DURATION_MS,
  );

  const act3Progress = act3StartMs !== null
    ? clamp01((nowMs - act3StartMs) / Math.max(1, act3DurationMs))
    : 0;

  const fastSkipActive = state.skipRequested && state.appReady;
  const act1Progress = fastSkipActive || act3Progress > 0 ? 1 : rawAct1;
  const colophonReveal = fastSkipActive || act3Progress > 0 ? 1 : rawColophon;
  const done = act3StartMs !== null && act3Progress >= 1;
  const showSkipHint = elapsedMs >= THEATER_TIMING.SKIP_HINT_SHOW_MS && act3Progress === 0 && !done;

  return {
    elapsedMs,
    act1Progress,
    colophonReveal,
    act3Progress,
    showSkipHint,
    done,
  };
}
