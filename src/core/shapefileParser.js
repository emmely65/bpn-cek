/**
 * Pure binary ESRI Shapefile (.shp) and dBASE (.dbf) parser.
 * Zero external dependencies. Preserves strict 1-to-1 record alignment between .shp and .dbf,
 * supports Polygon / PolygonZ / PolygonM / PolyLine / Point, and converts DGN95 TM-3° Zone 49.2
 * meter coordinates to WGS84 (Lat, Lon) for map rendering.
 */

import { tm3ToWgs84, wgs84ToTm3 } from './projection.js';

const SHP_FILE_CODE = 9994;

const SHAPE_TYPES = Object.freeze({
  NULL: 0,
  POINT: 1,
  POLYLINE: 3,
  POLYGON: 5,
  POINT_Z: 11,
  POLYLINE_Z: 13,
  POLYGON_Z: 15,
  POINT_M: 21,
  POLYLINE_M: 23,
  POLYGON_M: 25,
});

function createTextDecoder() {
  try {
    return new TextDecoder('windows-1252');
  } catch {
    return new TextDecoder('utf-8');
  }
}

/**
 * Compute area-weighted centroid of a 2D ring [[x, y], ...].
 * Falls back to bounding-box center if polygon area is near zero.
 */
function computeRingCentroid(ring, fallbackBox) {
  if (!ring || ring.length < 3) {
    return {
      x: (fallbackBox[0] + fallbackBox[2]) / 2,
      y: (fallbackBox[1] + fallbackBox[3]) / 2,
    };
  }

  let area2 = 0;
  let cx = 0;
  let cy = 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];

  // Shift by (x0, y0) to avoid floating-point precision loss on large TM-3 coordinates (~700,000m)
  for (let i = 0, len = ring.length; i < len; i += 1) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % len];
    const ax = p1[0] - x0;
    const ay = p1[1] - y0;
    const bx = p2[0] - x0;
    const by = p2[1] - y0;
    const cross = ax * by - bx * ay;
    area2 += cross;
    cx += (ax + bx) * cross;
    cy += (ay + by) * cross;
  }

  if (Math.abs(area2) < 1e-7) {
    return {
      x: (fallbackBox[0] + fallbackBox[2]) / 2,
      y: (fallbackBox[1] + fallbackBox[3]) / 2,
    };
  }

  return {
    x: x0 + cx / (3 * area2),
    y: y0 + cy / (3 * area2),
  };
}

/**
 * Compute signed planar area of a ring (in native coordinate units squared).
 */
function computeRingAbsArea(ring) {
  if (!ring || ring.length < 3) return 0;
  let sum = 0;
  const x0 = ring[0][0];
  const y0 = ring[0][1];
  for (let i = 0, len = ring.length; i < len; i += 1) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % len];
    sum += (p1[0] - x0) * (p2[1] - y0) - (p2[0] - x0) * (p1[1] - y0);
  }
  return Math.abs(sum) * 0.5;
}

/**
 * Parse binary .shp ArrayBuffer into raw geometry records (1-based ESRI records, 0-indexed array).
 * @param {ArrayBuffer} buffer
 */
export function parseShpBuffer(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 100) {
    throw new Error('Berkas .shp tidak valid atau terlalu kecil.');
  }

  const view = new DataView(buffer);
  const fileCode = view.getInt32(0, false);
  if (fileCode !== SHP_FILE_CODE) {
    throw new Error('Header berkas .shp tidak dikenali (bukan ESRI Shapefile).');
  }

  const headerBbox = [
    view.getFloat64(36, true),
    view.getFloat64(44, true),
    view.getFloat64(52, true),
    view.getFloat64(60, true),
  ];

  const records = [];
  let offset = 100;

  while (offset + 8 <= view.byteLength) {
    const contentLengthWords = view.getInt32(offset + 4, false);
    const contentBytes = contentLengthWords * 2;
    const recStart = offset + 8;

    if (contentBytes <= 0 || recStart + contentBytes > view.byteLength) {
      break;
    }

    const shapeType = view.getInt32(recStart, true);

    if (shapeType === SHAPE_TYPES.NULL) {
      records.push(null);
      offset = recStart + contentBytes;
      continue;
    }

    const isPolygon =
      shapeType === SHAPE_TYPES.POLYGON ||
      shapeType === SHAPE_TYPES.POLYGON_Z ||
      shapeType === SHAPE_TYPES.POLYGON_M;

    const isPolyLine =
      shapeType === SHAPE_TYPES.POLYLINE ||
      shapeType === SHAPE_TYPES.POLYLINE_Z ||
      shapeType === SHAPE_TYPES.POLYLINE_M;

    const isPoint =
      shapeType === SHAPE_TYPES.POINT ||
      shapeType === SHAPE_TYPES.POINT_Z ||
      shapeType === SHAPE_TYPES.POINT_M;

    if (isPolygon || isPolyLine) {
      if (contentBytes < 44) {
        records.push(null);
        offset = recStart + contentBytes;
        continue;
      }

      const bbox = [
        view.getFloat64(recStart + 4, true),
        view.getFloat64(recStart + 12, true),
        view.getFloat64(recStart + 20, true),
        view.getFloat64(recStart + 28, true),
      ];
      const numParts = view.getInt32(recStart + 36, true);
      const numPoints = view.getInt32(recStart + 40, true);

      const partsStart = recStart + 44;
      const pointsStart = partsStart + numParts * 4;

      if (numParts <= 0 || numPoints <= 0 || pointsStart + numPoints * 16 > recStart + contentBytes) {
        records.push(null);
        offset = recStart + contentBytes;
        continue;
      }

      const partIndices = new Int32Array(numParts);
      for (let p = 0; p < numParts; p += 1) {
        partIndices[p] = view.getInt32(partsStart + p * 4, true);
      }

      const rings = [];
      let largestRing = null;
      let largestArea = -1;

      for (let p = 0; p < numParts; p += 1) {
        const startPt = partIndices[p];
        const endPt = p + 1 < numParts ? partIndices[p + 1] : numPoints;
        const ring = [];

        for (let i = startPt; i < endPt; i += 1) {
          const ptOffset = pointsStart + i * 16;
          const x = view.getFloat64(ptOffset, true);
          const y = view.getFloat64(ptOffset + 8, true);
          ring.push([x, y]);
        }

        if (ring.length > 0) {
          rings.push(ring);
          const area = computeRingAbsArea(ring);
          if (area > largestArea) {
            largestArea = area;
            largestRing = ring;
          }
        }
      }

      const centroid = computeRingCentroid(largestRing, bbox);
      records.push({
        kind: isPolygon ? 'polygon' : 'polyline',
        rings,
        bbox,
        centroid,
        planarArea: isPolygon ? largestArea : 0,
      });
    } else if (isPoint) {
      const x = view.getFloat64(recStart + 4, true);
      const y = view.getFloat64(recStart + 12, true);
      records.push({
        kind: 'point',
        rings: [[[x, y]]],
        bbox: [x, y, x, y],
        centroid: { x, y },
        planarArea: 0,
      });
    } else {
      records.push(null);
    }

    offset = recStart + contentBytes;
  }

  return { headerBbox, records };
}

/**
 * Parse binary dBASE (.dbf) ArrayBuffer into field descriptors and row objects.
 * @param {ArrayBuffer} buffer
 */
export function parseDbfBuffer(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 32) {
    throw new Error('Berkas .dbf tidak valid atau rusak.');
  }

  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = createTextDecoder();

  const numRecords = view.getUint32(4, true);
  const headerBytes = view.getUint16(8, true);
  const recordBytes = view.getUint16(10, true);

  const fields = [];
  let pos = 32;
  while (pos + 32 <= headerBytes && bytes[pos] !== 0x0d) {
    let nameEnd = pos;
    while (nameEnd < pos + 11 && bytes[nameEnd] !== 0x00) {
      nameEnd += 1;
    }
    const rawName = decoder.decode(bytes.subarray(pos, nameEnd)).trim();
    const type = String.fromCharCode(bytes[pos + 11]);
    const length = bytes[pos + 16];
    const decimals = bytes[pos + 17];

    if (rawName) {
      fields.push({ name: rawName, type, length, decimals });
    }
    pos += 32;
  }

  const rows = [];
  let recOffset = headerBytes;

  for (let r = 0; r < numRecords; r += 1) {
    if (recOffset + recordBytes > bytes.length) break;

    const deleted = bytes[recOffset] === 0x2a;
    let fieldPos = recOffset + 1;
    const row = {};

    for (let f = 0; f < fields.length; f += 1) {
      const fd = fields[f];
      const rawVal = decoder
        .decode(bytes.subarray(fieldPos, fieldPos + fd.length))
        .replace(/\0/g, '')
        .trim();

      if ((fd.type === 'N' || fd.type === 'F') && fd.decimals > 0) {
        const num = rawVal ? Number(rawVal) : null;
        row[fd.name] = Number.isFinite(num) ? num : rawVal;
      } else {
        row[fd.name] = rawVal;
      }

      fieldPos += fd.length;
    }

    rows.push({ deleted, attributes: row });
    recOffset += recordBytes;
  }

  return {
    fields: fields.map((f) => f.name),
    rows,
  };
}

/**
 * Determine if native coordinates are geographic WGS84 degrees or TM-3° Zone 49.2 meters.
 */
function isGeographicCoordinateSystem(bbox, prjText = '') {
  const [minX, minY, maxX, maxY] = bbox;
  const looksLikeDegrees =
    Math.abs(minX) <= 180 &&
    Math.abs(maxX) <= 180 &&
    Math.abs(minY) <= 90 &&
    Math.abs(maxY) <= 90;

  if (!looksLikeDegrees) return false;

  if (prjText && /PROJCS|Transverse_Mercator|TM-3|DGN95/i.test(prjText) && !/^GEOGCS/i.test(prjText.trim())) {
    return false;
  }
  return true;
}

/**
 * Combine parsed .shp and .dbf into normalized WGS84 + TM-3° parcel features.
 * @param {{ shpBuffer: ArrayBuffer, dbfBuffer?: ArrayBuffer, prjText?: string }} input
 */
export function buildShapefileFeatures({ shpBuffer, dbfBuffer, prjText = '' }) {
  const shp = parseShpBuffer(shpBuffer);
  const dbf = dbfBuffer ? parseDbfBuffer(dbfBuffer) : { fields: [], rows: [] };
  const isWgs84 = isGeographicCoordinateSystem(shp.headerBbox, prjText);

  const features = [];
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;

  const count = shp.records.length;
  for (let i = 0; i < count; i += 1) {
    const geom = shp.records[i];
    if (!geom) continue;

    const dbfRow = dbf.rows[i];
    if (dbfRow?.deleted) continue;

    const attrs = dbfRow ? dbfRow.attributes : {};

    let latLonRings;
    let centroidLatLon;
    let centroidTm3;

    if (isWgs84) {
      latLonRings = geom.rings.map((ring) =>
        ring.map(([lon, lat]) => {
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          return [lat, lon];
        })
      );
      centroidLatLon = { lat: geom.centroid.y, lon: geom.centroid.x };
      centroidTm3 = wgs84ToTm3(centroidLatLon.lat, centroidLatLon.lon);
    } else {
      latLonRings = geom.rings.map((ring) =>
        ring.map(([x, y]) => {
          const pt = tm3ToWgs84(x, y);
          if (pt.lat < minLat) minLat = pt.lat;
          if (pt.lat > maxLat) maxLat = pt.lat;
          if (pt.lon < minLon) minLon = pt.lon;
          if (pt.lon > maxLon) maxLon = pt.lon;
          return [pt.lat, pt.lon];
        })
      );
      centroidTm3 = { x: geom.centroid.x, y: geom.centroid.y };
      centroidLatLon = tm3ToWgs84(centroidTm3.x, centroidTm3.y);
    }

    features.push({
      index: i,
      kind: geom.kind,
      latLonRings,
      centroidLat: centroidLatLon.lat,
      centroidLon: centroidLatLon.lon,
      tm3X: centroidTm3.x,
      tm3Y: centroidTm3.y,
      planarArea: geom.planarArea,
      shpAttrs: attrs,
    });
  }

  const bounds =
    Number.isFinite(minLat) && Number.isFinite(minLon)
      ? [
          [minLat, minLon],
          [maxLat, maxLon],
        ]
      : null;

  return {
    crsType: isWgs84 ? 'WGS84' : 'TM3_49_2',
    shpFields: dbf.fields,
    features,
    bounds,
  };
}
