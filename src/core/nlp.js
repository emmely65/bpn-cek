/**
 * BPN Nomor Lembar Peta (NLP) calculator for DGN95 TM-3 Zone 49.2.
 * Origin: X0 = 32,000 m, Y0 = 282,000 m.
 */

import { EPSG_23836 } from './projection.js';

export const BPN_GRID_ORIGIN = Object.freeze({
  x0: 32000,
  y0: 282000,
});

export const SHEET_SIZES = Object.freeze({
  s10000: 6000,
  s2500: 1500,
  s1000: 500,
  s500: 250,
});

/**
 * Always-non-negative Euclidean modulo to prevent JS negative remainder bugs.
 * @param {number} value
 * @param {number} divisor
 * @returns {number}
 */
function euclideanMod(value, divisor) {
  return ((value % divisor) + divisor) % divisor;
}

/**
 * Pad non-negative integer with leading zeros, preserving sign if negative.
 * @param {number} num
 * @param {number} width
 * @returns {string}
 */
function padInt(num, width) {
  const sign = num < 0 ? '-' : '';
  return sign + String(Math.abs(num)).padStart(width, '0');
}

/**
 * Calculate BPN NLP codes across all 4 scales from TM-3 Zone 49.2 (X, Y) meters.
 * @param {number} x Easting in meters
 * @param {number} y Northing in meters
 */
export function calculateNlp(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError('Koordinat TM-3° (X, Y) tidak valid.');
  }

  const dx = x - BPN_GRID_ORIGIN.x0;
  const dy = y - BPN_GRID_ORIGIN.y0;

  // 1. Scale 1:10.000 (6,000 m x 6,000 m)
  const col10k = Math.floor(dx / SHEET_SIZES.s10000) + 1;
  const row10k = Math.floor(dy / SHEET_SIZES.s10000) + 1;
  const nlp10000 = `${EPSG_23836.zonePrefix}-${padInt(col10k, 2)}.${padInt(row10k, 3)}`;

  // 2. Scale 1:2.500 (4 x 4 grid, 1,500 m x 1,500 m, index 01..16 bottom-left to top-right)
  const x10k = euclideanMod(dx, SHEET_SIZES.s10000);
  const y10k = euclideanMod(dy, SHEET_SIZES.s10000);
  const idx2500 =
    Math.floor(y10k / SHEET_SIZES.s2500) * 4 +
    Math.floor(x10k / SHEET_SIZES.s2500) +
    1;
  const nlp2500 = `${nlp10000}-${padInt(idx2500, 2)}`;

  // 3. Scale 1:1.000 (3 x 3 grid, 500 m x 500 m, index 1..9 bottom-left to top-right)
  const x2500 = euclideanMod(x10k, SHEET_SIZES.s2500);
  const y2500 = euclideanMod(y10k, SHEET_SIZES.s2500);
  const idx1000 =
    Math.floor(y2500 / SHEET_SIZES.s1000) * 3 +
    Math.floor(x2500 / SHEET_SIZES.s1000) +
    1;
  const nlp1000 = `${nlp2500}-${idx1000}`;

  // 4. Scale 1:500 (2 x 2 grid, 250 m x 250 m, index 1..4 bottom-left to top-right)
  const x1000 = euclideanMod(x2500, SHEET_SIZES.s1000);
  const y1000 = euclideanMod(y2500, SHEET_SIZES.s1000);
  const idx500 =
    Math.floor(y1000 / SHEET_SIZES.s500) * 2 +
    Math.floor(x1000 / SHEET_SIZES.s500) +
    1;
  const nlp500 = `${nlp1000}-${idx500}`;

  // Exact 1:1.000 sheet bounding box in TM-3 meters (useful for map overlay)
  const minX = BPN_GRID_ORIGIN.x0 + Math.floor(dx / SHEET_SIZES.s1000) * SHEET_SIZES.s1000;
  const minY = BPN_GRID_ORIGIN.y0 + Math.floor(dy / SHEET_SIZES.s1000) * SHEET_SIZES.s1000;

  return {
    outOfOrigin: dx < 0 || dy < 0,
    s10000: nlp10000,
    s2500: nlp2500,
    s1000: nlp1000,
    s500: nlp500,
    sheet1000Bounds: {
      minX,
      minY,
      maxX: minX + SHEET_SIZES.s1000,
      maxY: minY + SHEET_SIZES.s1000,
    },
  };
}

const NEIGHBOR_LAYOUT = Object.freeze([
  // Top row (North: dy = +500)
  { dx: -500, dy: 500, dir: 'BL', label: 'Barat Laut', isCenter: false },
  { dx: 0, dy: 500, dir: 'U', label: 'Utara', isCenter: false },
  { dx: 500, dy: 500, dir: 'TL', label: 'Timur Laut', isCenter: false },
  // Middle row (Center: dy = 0)
  { dx: -500, dy: 0, dir: 'B', label: 'Barat', isCenter: false },
  { dx: 0, dy: 0, dir: 'PUSAT', label: 'Lembar Utama', isCenter: true },
  { dx: 500, dy: 0, dir: 'T', label: 'Timur', isCenter: false },
  // Bottom row (South: dy = -500)
  { dx: -500, dy: -500, dir: 'BD', label: 'Barat Daya', isCenter: false },
  { dx: 0, dy: -500, dir: 'S', label: 'Selatan', isCenter: false },
  { dx: 500, dy: -500, dir: 'TG', label: 'Tenggara', isCenter: false },
]);

/**
 * Build 3x3 matrix of 1:1.000 sheets (center + 8 neighbors) ordered North-to-South, West-to-East.
 * @param {number} x Easting in meters
 * @param {number} y Northing in meters
 */
export function buildNeighborMatrix(x, y) {
  return NEIGHBOR_LAYOUT.map((cell) => {
    const nx = x + cell.dx;
    const ny = y + cell.dy;
    const nlp = calculateNlp(nx, ny);
    return {
      ...cell,
      code: nlp.s1000,
      bounds: nlp.sheet1000Bounds,
    };
  });
}
