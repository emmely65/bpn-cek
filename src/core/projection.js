/**
 * Pure analytical Transverse Mercator projection for:
 * DGN95 / Indonesia TM-3 Zone 49.2 (EPSG:23836)
 *
 * Proj4 definition:
 * +proj=tmerc +lat_0=0 +lon_0=112.5 +k=0.9999 +x_0=200000 +y_0=1500000
 * +ellps=WGS84 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const E2 = 2 * WGS84_F - WGS84_F * WGS84_F;
const E4 = E2 * E2;
const E6 = E4 * E2;
const EP2 = E2 / (1 - E2);
const E1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));

export const EPSG_23836 = Object.freeze({
  code: 'EPSG:23836',
  name: 'DGN95 / TM-3° Zona 49.2',
  zonePrefix: '49.2',
  lon0Deg: 112.5,
  k0: 0.9999,
  falseEasting: 200000.0,
  falseNorthing: 1500000.0,
});

// Approximate geographic envelope for Kabupaten Blora (used for non-blocking warnings)
export const BLORA_BOUNDS = Object.freeze({
  minLat: -7.45,
  maxLat: -6.80,
  minLon: 111.10,
  maxLon: 111.70,
});

// Valid TM-3 Zone 49.2 longitude range (111°E – 114°E)
export const ZONE_49_2_BOUNDS = Object.freeze({
  minLon: 111.0,
  maxLon: 114.0,
  minLat: -11.0,
  maxLat: 6.0,
});

/**
 * Convert WGS84 geographic coordinates (degrees) to DGN95 TM-3 Zone 49.2 (meters).
 * @param {number} latDeg Latitude in decimal degrees
 * @param {number} lonDeg Longitude in decimal degrees
 * @returns {{ x: number, y: number }}
 */
export function wgs84ToTm3(latDeg, lonDeg) {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) {
    throw new RangeError('Koordinat Lat/Lon harus berupa angka valid.');
  }

  const phi = latDeg * DEG_TO_RAD;
  const lam = lonDeg * DEG_TO_RAD;
  const lam0 = EPSG_23836.lon0Deg * DEG_TO_RAD;

  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const tanPhi = Math.tan(phi);

  const N = WGS84_A / Math.sqrt(1 - E2 * sinPhi * sinPhi);
  const T = tanPhi * tanPhi;
  const C = EP2 * cosPhi * cosPhi;
  const A = cosPhi * (lam - lam0);

  const M =
    WGS84_A *
    ((1 - E2 / 4 - (3 * E4) / 64 - (5 * E6) / 256) * phi -
      ((3 * E2) / 8 + (3 * E4) / 32 + (45 * E6) / 1024) * Math.sin(2 * phi) +
      ((15 * E4) / 256 + (45 * E6) / 1024) * Math.sin(4 * phi) -
      ((35 * E6) / 3072) * Math.sin(6 * phi));

  const A2 = A * A;
  const A3 = A2 * A;
  const A4 = A2 * A2;
  const A5 = A4 * A;
  const A6 = A4 * A2;

  const x =
    EPSG_23836.falseEasting +
    EPSG_23836.k0 *
      N *
      (A +
        ((1 - T + C) * A3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * EP2) * A5) / 120);

  const y =
    EPSG_23836.falseNorthing +
    EPSG_23836.k0 *
      (M +
        N *
          tanPhi *
          (A2 / 2 +
            ((5 - T + 9 * C + 4 * C * C) * A4) / 24 +
            ((61 - 58 * T + T * T + 600 * C - 330 * EP2) * A6) / 720));

  return { x, y };
}

/**
 * Inverse projection: DGN95 TM-3 Zone 49.2 (meters) to WGS84 (degrees).
 * Used to render exact 500m x 500m NLP grid polygons on the map.
 * @param {number} x Easting in meters
 * @param {number} y Northing in meters
 * @returns {{ lat: number, lon: number }}
 */
export function tm3ToWgs84(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError('Koordinat X/Y harus berupa angka valid.');
  }

  const lam0 = EPSG_23836.lon0Deg * DEG_TO_RAD;
  const M = (y - EPSG_23836.falseNorthing) / EPSG_23836.k0;
  const mu = M / (WGS84_A * (1 - E2 / 4 - (3 * E4) / 64 - (5 * E6) / 256));

  const e1_2 = E1 * E1;
  const e1_3 = e1_2 * E1;
  const e1_4 = e1_2 * e1_2;

  const phi1 =
    mu +
    ((3 * E1) / 2 - (27 * e1_3) / 32) * Math.sin(2 * mu) +
    ((21 * e1_2) / 16 - (55 * e1_4) / 32) * Math.sin(4 * mu) +
    ((151 * e1_3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1_4) / 512) * Math.sin(8 * mu);

  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);

  const sin1Sq = sin1 * sin1;
  const C1 = EP2 * cos1 * cos1;
  const T1 = tan1 * tan1;
  const N1 = WGS84_A / Math.sqrt(1 - E2 * sin1Sq);
  const R1 = (WGS84_A * (1 - E2)) / Math.pow(1 - E2 * sin1Sq, 1.5);
  const D = (x - EPSG_23836.falseEasting) / (N1 * EPSG_23836.k0);

  const D2 = D * D;
  const D3 = D2 * D;
  const D4 = D2 * D2;
  const D5 = D4 * D;
  const D6 = D4 * D2;

  const latRad =
    phi1 -
    ((N1 * tan1) / R1) *
      (D2 / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D6) / 720);

  const lonRad =
    lam0 +
    (D -
      ((1 + 2 * T1 + C1) * D3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D5) / 120) /
      cos1;

  return {
    lat: latRad * RAD_TO_DEG,
    lon: lonRad * RAD_TO_DEG,
  };
}

/**
 * Evaluate geographic position against Blora & Zone 49.2 bounds.
 * @param {number} lat
 * @param {number} lon
 * @returns {{ inZone: boolean, inBlora: boolean, warning: string | null }}
 */
export function checkGeographicBounds(lat, lon) {
  const inZone =
    lat >= ZONE_49_2_BOUNDS.minLat &&
    lat <= ZONE_49_2_BOUNDS.maxLat &&
    lon >= ZONE_49_2_BOUNDS.minLon &&
    lon <= ZONE_49_2_BOUNDS.maxLon;

  if (!inZone) {
    return {
      inZone: false,
      inBlora: false,
      warning: 'Koordinat berada di luar cakupan Zona TM-3° 49.2 (111°E–114°E). Periksa kembali nilai Lat/Lon.',
    };
  }

  const inBlora =
    lat >= BLORA_BOUNDS.minLat &&
    lat <= BLORA_BOUNDS.maxLat &&
    lon >= BLORA_BOUNDS.minLon &&
    lon <= BLORA_BOUNDS.maxLon;

  if (!inBlora) {
    return {
      inZone: true,
      inBlora: false,
      warning: 'Titik berada di Zona 49.2 namun di luar batas umum Kabupaten Blora.',
    };
  }

  return { inZone: true, inBlora: true, warning: null };
}
