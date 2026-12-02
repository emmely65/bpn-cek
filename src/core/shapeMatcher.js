/**
 * Pure geometric polygon shape & North-orientation matcher.
 *
 * Compares a user-traced Surat Ukur polygon (canvas pixels, North = UP)
 * against SHP candidate polygons (WGS84 rings -> local [East, North] meters):
 * - Immune to scale differences (sketch pixels vs real-world meters)
 * - Immune to collinear split vertices along shared neighbor borders (via 64-point equidistant perimeter resampling)
 * - Immune to CW vs CCW click order and starting corner choice
 * - Forgives slight camera tilt (±18°) while penalizing wrong compass orientation (e.g. 90° rotated)
 */

const SAMPLE_COUNT = 64;
const MAX_TILT_RAD = (18 * Math.PI) / 180;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Remove consecutive duplicate points and closing duplicate vertex.
 * @param {Array<[number, number]>} pts
 * @returns {Array<[number, number]>}
 */
function cleanOpenRing(pts) {
  if (!Array.isArray(pts)) return [];
  const out = [];
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i];
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (out.length > 0) {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 1e-7) continue;
    }
    out.push([p[0], p[1]]);
  }
  if (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-7) {
      out.pop();
    }
  }
  return out;
}

/**
 * Signed shoelace area (positive = CCW in right-handed [East, North] plane).
 */
function signedArea(pts) {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

/**
 * Resample closed polygon boundary into K equidistant points, normalized to:
 * - Counter-Clockwise (CCW) winding
 * - Centroid at (0, 0)
 * - Unit RMS radius = 1
 *
 * @param {Array<[number, number]>} rawRing Points in [East, North] Cartesian coordinates
 * @returns {{ contour: Array<[number, number]>, compactness: number, ewNsRatio: number } | null}
 */
export function buildShapeDescriptor(rawRing) {
  let ring = cleanOpenRing(rawRing);
  if (ring.length < 3) return null;

  const sArea = signedArea(ring);
  if (Math.abs(sArea) < 1e-8) return null;

  // Enforce CCW winding so CW vs CCW click order never affects matching
  if (sArea < 0) {
    ring = [...ring].reverse();
  }

  const n = ring.length;
  const segLengths = new Float64Array(n);
  let perimeter = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segLengths[i] = len;
    perimeter += len;
    if (a[0] < minX) minX = a[0];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[1] > maxY) maxY = a[1];
  }

  if (perimeter <= 1e-7) return null;

  const compactness = Math.min(1, (4 * Math.PI * Math.abs(sArea)) / (perimeter * perimeter));
  const ewSpan = Math.max(1e-6, maxX - minX);
  const nsSpan = Math.max(1e-6, maxY - minY);
  const ewNsRatio = ewSpan / nsSpan;

  // Resample SAMPLE_COUNT equidistant points along perimeter
  const step = perimeter / SAMPLE_COUNT;
  const sampled = [];
  let segIdx = 0;
  let segAccum = 0;

  for (let k = 0; k < SAMPLE_COUNT; k += 1) {
    const targetDist = k * step;
    while (segIdx < n - 1 && segAccum + segLengths[segIdx] < targetDist) {
      segAccum += segLengths[segIdx];
      segIdx += 1;
    }
    const segLen = segLengths[segIdx];
    const t = segLen > 1e-9 ? (targetDist - segAccum) / segLen : 0;
    const p1 = ring[segIdx];
    const p2 = ring[(segIdx + 1) % n];
    sampled.push([p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t]);
  }

  // Center at mean (0, 0) and scale to unit RMS radius
  let cx = 0;
  let cy = 0;
  for (let k = 0; k < SAMPLE_COUNT; k += 1) {
    cx += sampled[k][0];
    cy += sampled[k][1];
  }
  cx /= SAMPLE_COUNT;
  cy /= SAMPLE_COUNT;

  let sumSq = 0;
  for (let k = 0; k < SAMPLE_COUNT; k += 1) {
    sampled[k][0] -= cx;
    sampled[k][1] -= cy;
    sumSq += sampled[k][0] * sampled[k][0] + sampled[k][1] * sampled[k][1];
  }

  const rms = Math.sqrt(sumSq / SAMPLE_COUNT);
  if (rms <= 1e-8) return null;

  for (let k = 0; k < SAMPLE_COUNT; k += 1) {
    sampled[k][0] /= rms;
    sampled[k][1] /= rms;
  }

  return {
    contour: sampled,
    compactness,
    ewNsRatio,
  };
}

/**
 * Build shape descriptor from canvas pixel coordinates (where +X = East, +Y = Down/South).
 * Flips Y -> -Y so North is +Y, matching real-world map coordinates.
 * @param {Array<{ x: number, y: number }>} pixelPoints
 */
export function descriptorFromCanvasPoints(pixelPoints) {
  if (!Array.isArray(pixelPoints) || pixelPoints.length < 3) return null;
  const cartesian = pixelPoints.map((p) => [p.x, -p.y]);
  return buildShapeDescriptor(cartesian);
}

/**
 * Build shape descriptor from a SHP parcel's outer [lat, lon] ring.
 * Projects locally around first vertex to planar [East, North] meters.
 * @param {Array<Array<[number, number]>>} latLonRings
 */
export function descriptorFromLatLonRings(latLonRings) {
  if (!Array.isArray(latLonRings) || latLonRings.length === 0) return null;
  const outer = latLonRings[0];
  if (!Array.isArray(outer) || outer.length < 3) return null;

  const lat0 = outer[0][0];
  const lon0 = outer[0][1];
  const cosLat = Math.cos(lat0 * DEG_TO_RAD);

  const planar = outer.map(([lat, lon]) => [
    (lon - lon0) * 111319.49 * cosLat,
    (lat - lat0) * 110574.27,
  ]);

  return buildShapeDescriptor(planar);
}

/**
 * Compute similarity score (0..100) between sketch descriptor and parcel descriptor.
 * Tests all cyclic starting-point shifts along the 64-point CCW contour and allows
 * up to ±18° rotation to forgive camera tilt while enforcing North-up orientation.
 */
export function computeShapeSimilarity(sketchDesc, parcelDesc) {
  if (!sketchDesc || !parcelDesc) return null;

  const A = sketchDesc.contour;
  const B = parcelDesc.contour;
  let bestMeanSqErr = Infinity;

  for (let shift = 0; shift < SAMPLE_COUNT; shift += 2) {
    // Compute optimal 2D Procrustes angle for this cyclic alignment
    let dot = 0;
    let cross = 0;
    for (let k = 0; k < SAMPLE_COUNT; k += 1) {
      const ak = A[k];
      const bk = B[(k + shift) % SAMPLE_COUNT];
      dot += ak[0] * bk[0] + ak[1] * bk[1];
      cross += ak[0] * bk[1] - ak[1] * bk[0];
    }

    // Angle to rotate A toward B, clamped to ±MAX_TILT_RAD so North orientation still matters
    const rawAngle = Math.atan2(cross, dot);
    const clampedAngle = Math.max(-MAX_TILT_RAD, Math.min(MAX_TILT_RAD, rawAngle));
    const cosA = Math.cos(clampedAngle);
    const sinA = Math.sin(clampedAngle);

    let sumSqErr = 0;
    for (let k = 0; k < SAMPLE_COUNT; k += 1) {
      const ak = A[k];
      const bk = B[(k + shift) % SAMPLE_COUNT];
      const rx = ak[0] * cosA - ak[1] * sinA;
      const ry = ak[0] * sinA + ak[1] * cosA;
      const dx = rx - bk[0];
      const dy = ry - bk[1];
      sumSqErr += dx * dx + dy * dy;
    }

    const mse = sumSqErr / SAMPLE_COUNT;
    if (mse < bestMeanSqErr) {
      bestMeanSqErr = mse;
    }
  }

  // Combine Procrustes contour error with compactness difference
  const compactDiff = Math.abs(sketchDesc.compactness - parcelDesc.compactness);
  const combinedPenalty = bestMeanSqErr * 2.6 + compactDiff * 1.4;
  const rawScore = 100 * Math.exp(-combinedPenalty);

  return Math.max(0, Math.min(100, Math.round(rawScore)));
}
