/**
 * Parcel Join, Search & Cadastral Sleuth Engine:
 * - Parses BPN Excel/CSV files (.xls, .xlsx, .csv) via local SheetJS with smart header-row detection
 * - Joins PersilUnduh (.shp/.dbf) with DetailKW (.xls) using normalized NIB keys ('03023' <-> 3023)
 * - Tracks mapped parcels (joined & unjoined/orphan polygons) and unmapped XLS records (KW4/5/6)
 * - Supports phonetic Indonesian/Javanese spelling search (e.g. radjo <-> rajo, jepriyanto <-> jefrianto)
 * - Sleuth #1: Sequential NIB neighbor finder (±range) to locate hamparan of missing NIBs
 * - Sleuth #2: Polygon candidate filter by geometric/textual area (m² ±%) & unjoined status
 */

import { matchesSmartTokens, toPhoneticText } from './phoneticSearch.js';
import { computeShapeSimilarity, descriptorFromLatLonRings } from './shapeMatcher.js';

/**
 * Multi-token smart matcher (exact + Indonesian/Javanese phonetic spelling fallback).
 * @param {string} haystack
 * @param {string} query
 * @param {string} [phoneticHaystack]
 * @returns {boolean}
 */
export function matchesAllTokens(haystack, query, phoneticHaystack) {
  return matchesSmartTokens(haystack, query, phoneticHaystack);
}

/**
 * Normalize NIB key for reliable joining across text ('03023', '11120408.03023') and numeric (3023) columns.
 * Returns empty string for blank or all-zero placeholders so unnumbered polygons never false-join.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeNibJoinKey(raw) {
  if (raw === null || raw === undefined) return '';
  let str = String(raw).trim();
  if (!str || str === '-' || /^null$/i.test(str)) return '';

  str = str.replace(/\.0+$/, '');

  if (str.includes('.') || str.includes('-') || str.includes('/')) {
    const parts = str.split(/[.\-/]/).filter(Boolean);
    str = parts[parts.length - 1] || str;
  }

  if (/^\d{13,14}$/.test(str)) {
    str = str.slice(-5);
  }

  const stripped = str.replace(/^0+/, '');
  if (!stripped) return '';
  return stripped.toUpperCase();
}

/**
 * Format NIB nicely as 5-digit BPN string when purely numeric (e.g. 951 -> '00951').
 */
export function formatDisplayNib(raw) {
  const s = String(raw ?? '').trim().replace(/\.0+$/, '');
  if (!s) return '';
  if (/^\d{1,5}$/.test(s)) return s.padStart(5, '0');
  return s;
}

/**
 * Parse numeric area string safely (handles "2365", "331,5", "1.250,5" carefully).
 */
export function parseFlexibleArea(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }
  const s = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return 0;

  let normalized = s;
  if (s.includes(',') && s.includes('.')) {
    // e.g. "1.250,5" -> "1250.5"
    normalized = s.replace(/\./g, '').replace(',', '.');
  } else if (s.includes(',')) {
    normalized = s.replace(',', '.');
  }
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * Detect semantic BPN column names from a list of column headers.
 * @param {string[]} headers
 */
export function detectBpnColumns(headers) {
  const norm = headers.map((h) => ({
    raw: h,
    clean: String(h).toLowerCase().replace(/[^a-z0-9]/g, ''),
  }));

  function pick(predicates) {
    for (const pred of predicates) {
      const found = norm.find((c) => pred(c.clean));
      if (found) return found.raw;
    }
    return null;
  }

  return {
    nib: pick([
      (c) => c === 'nib',
      (c) => c.endsWith('nib') && !c.includes('validator'),
      (c) => c.includes('nib'),
    ]),
    nama: pick([
      (c) => c === 'pemilik' || c === 'namapemilik' || c === 'nama',
      (c) => c.includes('pemilik') || c.includes('pemegang') || c.includes('subjek'),
      (c) => c.includes('nama') && !c.includes('kecamatan') && !c.includes('kelurahan') && !c.includes('desa'),
    ]),
    nomorHak: pick([
      (c) => c === 'nomorhak' || c === 'nohak' || c === 'hak',
      (c) => c === 'produk',
      (c) => c.includes('nomorhak') || c.includes('nohak') || c === 'tipehak',
    ]),
    suratUkur: pick([
      (c) => c === 'nosu' || c === 'suratukur' || c === 'nomorsu',
      (c) => c.includes('suratukur') || c.startsWith('nosu'),
    ]),
    luas: pick([
      (c) => c === 'luastertul' || c === 'luastertulis' || c === 'luas',
      (c) => c === 'luaspeta' || c === 'shapearea',
      (c) => c.includes('luas'),
    ]),
    kw: pick([
      (c) => c === 'kw' || c === 'kualitas' || c === 'kategorikw',
      (c) => c.startsWith('kw'),
    ]),
    desa: pick([
      (c) => c === 'kelurahan' || c === 'desa' || c === 'namadesa',
      (c) => c.includes('kelurahan') || c.includes('desa'),
    ]),
  };
}

/**
 * Parse an Excel (.xls, .xlsx) or CSV ArrayBuffer using bundled SheetJS.
 * Automatically detects the real header row (skipping KKP title banners if present).
 * @param {ArrayBuffer} buffer
 */
export function parseSpreadsheetBuffer(buffer) {
  const XLSX = window.XLSX;
  if (!XLSX) {
    throw new Error('Pustaka pembaca Excel (SheetJS) belum termuat.');
  }

  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('Berkas Excel tidak memiliki lembar kerja (sheet).');
  }

  const sheet = workbook.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    raw: false,
  });

  if (!Array.isArray(matrix) || matrix.length === 0) {
    return { sheetName, headers: [], rows: [] };
  }

  let headerRowIdx = 0;
  let bestScore = -1;
  const scanLimit = Math.min(matrix.length, 15);

  for (let r = 0; r < scanLimit; r += 1) {
    const row = matrix[r];
    if (!Array.isArray(row)) continue;
    let score = 0;
    for (const cell of row) {
      const clean = String(cell ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!clean) continue;
      if (clean === 'nib') score += 10;
      else if (clean.includes('nib')) score += 5;
      if (clean.includes('luas')) score += 4;
      if (clean.includes('pemilik') || clean === 'nama') score += 4;
      if (clean.includes('hak') || clean === 'produk') score += 3;
      if (clean.includes('kelurahan') || clean.includes('desa')) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      headerRowIdx = r;
    }
  }

  const rawHeaders = matrix[headerRowIdx].map((h, idx) => {
    const label = String(h ?? '').trim();
    return label || `Kolom_${idx + 1}`;
  });

  const seen = new Map();
  const headers = rawHeaders.map((h) => {
    const count = seen.get(h) || 0;
    seen.set(h, count + 1);
    return count === 0 ? h : `${h}_${count + 1}`;
  });

  const rows = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
    const cells = matrix[r];
    if (!Array.isArray(cells)) continue;

    let hasValue = false;
    const obj = {};
    for (let c = 0; c < headers.length; c += 1) {
      const val = String(cells[c] ?? '').trim();
      if (val !== '') hasValue = true;
      obj[headers[c]] = val;
    }
    if (hasValue) rows.push(obj);
  }

  return { sheetName, headers, rows };
}

function joinUniqueValues(rows, colName) {
  if (!colName) return '';
  const vals = [];
  const seen = new Set();
  for (const r of rows) {
    const v = String(r[colName] ?? '').trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      vals.push(v);
    }
  }
  return vals.join('; ');
}

/**
 * Create unified village dataset from parsed Shapefile features and optional Excel rows.
 */
export function buildVillageParcelIndex({ shpData, xlsData = null, shpName = '', xlsName = '' }) {
  const shpCols = detectBpnColumns(shpData.shpFields);
  const xlsCols = xlsData ? detectBpnColumns(xlsData.headers) : null;

  const xlsByNib = new Map();
  if (xlsData && xlsCols?.nib) {
    for (const row of xlsData.rows) {
      const key = normalizeNibJoinKey(row[xlsCols.nib]);
      if (!key) continue;
      const bucket = xlsByNib.get(key);
      if (bucket) bucket.push(row);
      else xlsByNib.set(key, [row]);
    }
  }

  const matchedNibKeys = new Set();
  let joinedParcelCount = 0;
  let orphanPolygonCount = 0;
  let detectedDesa = '';

  const mappedParcels = shpData.features.map((feat, idx) => {
    const rawShpNib = shpCols.nib ? feat.shpAttrs[shpCols.nib] : '';
    const nibKey = normalizeNibJoinKey(rawShpNib);
    const nibNumeric = /^\d+$/.test(nibKey) ? Number(nibKey) : null;
    const matchedXlsRows = nibKey && xlsByNib.has(nibKey) ? xlsByNib.get(nibKey) : null;

    const isUnjoined = xlsData ? !matchedXlsRows : !nibKey;
    if (matchedXlsRows) {
      joinedParcelCount += 1;
      matchedNibKeys.add(nibKey);
    } else {
      orphanPolygonCount += 1;
    }

    const nibDisplay = formatDisplayNib(
      rawShpNib || (matchedXlsRows && xlsCols?.nib ? matchedXlsRows[0][xlsCols.nib] : '')
    );

    const nama =
      (matchedXlsRows && xlsCols?.nama ? joinUniqueValues(matchedXlsRows, xlsCols.nama) : '') ||
      (shpCols.nama ? String(feat.shpAttrs[shpCols.nama] ?? '').trim() : '');

    const nomorHak =
      (matchedXlsRows && xlsCols?.nomorHak ? joinUniqueValues(matchedXlsRows, xlsCols.nomorHak) : '') ||
      (shpCols.nomorHak ? String(feat.shpAttrs[shpCols.nomorHak] ?? '').trim() : '');

    const suratUkur =
      (matchedXlsRows && xlsCols?.suratUkur ? joinUniqueValues(matchedXlsRows, xlsCols.suratUkur) : '') ||
      (shpCols.suratUkur ? String(feat.shpAttrs[shpCols.suratUkur] ?? '').trim() : '');

    const geomAreaM2 = feat.planarArea > 0 ? Math.round(feat.planarArea * 10) / 10 : 0;
    const rawTextLuas =
      (matchedXlsRows && xlsCols?.luas ? matchedXlsRows[0][xlsCols.luas] : '') ||
      (shpCols.luas ? feat.shpAttrs[shpCols.luas] : '');
    const textAreaM2 = parseFlexibleArea(rawTextLuas);
    const displayLuas = String(rawTextLuas ?? '').trim() || (geomAreaM2 > 0 ? String(geomAreaM2) : '');

    const kw =
      (matchedXlsRows && xlsCols?.kw ? joinUniqueValues(matchedXlsRows, xlsCols.kw) : '') ||
      (shpCols.kw ? String(feat.shpAttrs[shpCols.kw] ?? '').trim() : '');

    const desa =
      (shpCols.desa ? String(feat.shpAttrs[shpCols.desa] ?? '').trim() : '') ||
      (matchedXlsRows && xlsCols?.desa ? joinUniqueValues(matchedXlsRows, xlsCols.desa) : '');

    if (!detectedDesa && desa) detectedDesa = desa;

    const searchBlob = [nibDisplay, nibKey, nama, nomorHak, suratUkur, kw, desa]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const phoneticBlob = toPhoneticText([nama, desa].filter(Boolean).join(' '));

    return {
      id: `shp-${idx}`,
      mapped: true,
      isUnjoined,
      nib: nibDisplay,
      nibKey,
      nibNumeric,
      nama,
      nomorHak,
      suratUkur,
      luas: displayLuas,
      textAreaM2,
      geomAreaM2,
      kw,
      desa,
      lat: feat.centroidLat,
      lon: feat.centroidLon,
      tm3X: feat.tm3X,
      tm3Y: feat.tm3Y,
      latLonRings: feat.latLonRings,
      shpAttrs: feat.shpAttrs,
      xlsRows: matchedXlsRows || [],
      searchBlob,
      phoneticBlob,
    };
  });

  // Collect XLS rows that have no matching polygon in SHP (KW4/KW5/KW6 textual records)
  const unmappedRecords = [];
  if (xlsData && xlsCols?.nib) {
    for (const [nibKey, rows] of xlsByNib.entries()) {
      if (matchedNibKeys.has(nibKey)) continue;
      const rawNib = rows[0][xlsCols.nib];
      const nibDisplay = formatDisplayNib(rawNib);
      const nibNumeric = /^\d+$/.test(nibKey) ? Number(nibKey) : null;
      const nama = xlsCols.nama ? joinUniqueValues(rows, xlsCols.nama) : '';
      const nomorHak = xlsCols.nomorHak ? joinUniqueValues(rows, xlsCols.nomorHak) : '';
      const suratUkur = xlsCols.suratUkur ? joinUniqueValues(rows, xlsCols.suratUkur) : '';
      const luas = xlsCols.luas ? String(rows[0][xlsCols.luas] ?? '').trim() : '';
      const kw = xlsCols.kw ? joinUniqueValues(rows, xlsCols.kw) : '';
      const desa = xlsCols.desa ? joinUniqueValues(rows, xlsCols.desa) : detectedDesa;

      const searchBlob = [nibDisplay, nibKey, nama, nomorHak, suratUkur, kw, desa]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      unmappedRecords.push({
        id: `xls-${nibKey}`,
        mapped: false,
        nib: nibDisplay,
        nibKey,
        nibNumeric,
        nama,
        nomorHak,
        suratUkur,
        luas,
        textAreaM2: parseFlexibleArea(luas),
        kw,
        desa,
        xlsRows: rows,
        searchBlob,
        phoneticBlob: toPhoneticText([nama, desa].filter(Boolean).join(' ')),
      });
    }
  }

  return {
    shpName,
    xlsName,
    desaName: detectedDesa,
    bounds: shpData.bounds,
    shpCols,
    xlsCols,
    stats: {
      totalPolygons: mappedParcels.length,
      joinedPolygons: joinedParcelCount,
      orphanPolygons: orphanPolygonCount,
      unmappedXlsRecords: unmappedRecords.length,
      hasXls: Boolean(xlsData),
    },
    mappedParcels,
    unmappedRecords,

    /**
     * Search both mapped SHP parcels and unmapped XLS records (exact + phonetic).
     */
    search(query, limit = 10) {
      const q = String(query ?? '').trim();
      if (!q) return { mapped: [], unmapped: [], totalMapped: 0, totalUnmapped: 0 };

      const qNibKey = /^\d+$/.test(q) ? normalizeNibJoinKey(q) : '';

      const mappedHits = [];
      for (const p of mappedParcels) {
        if ((qNibKey && p.nibKey === qNibKey) || matchesSmartTokens(p.searchBlob, q, p.phoneticBlob)) {
          mappedHits.push(p);
        }
      }

      mappedHits.sort((a, b) => {
        const aExact = qNibKey && a.nibKey === qNibKey ? 1 : 0;
        const bExact = qNibKey && b.nibKey === qNibKey ? 1 : 0;
        return bExact - aExact;
      });

      const unmappedHits = [];
      for (const u of unmappedRecords) {
        if ((qNibKey && u.nibKey === qNibKey) || matchesSmartTokens(u.searchBlob, q, u.phoneticBlob)) {
          unmappedHits.push(u);
        }
      }

      unmappedHits.sort((a, b) => {
        const aExact = qNibKey && uNibEq(a, qNibKey) ? 1 : 0;
        const bExact = qNibKey && uNibEq(b, qNibKey) ? 1 : 0;
        return bExact - aExact;
      });

      return {
        mapped: mappedHits.slice(0, limit),
        unmapped: unmappedHits.slice(0, limit),
        totalMapped: mappedHits.length,
        totalUnmapped: unmappedHits.length,
      };
    },

    /**
     * Sleuth #1: Find mapped SHP parcels whose numeric NIB is closest (±maxDiff) to targetNib.
     * In BPN PRONA/Ajudikasi/Sporadik archives, sequential NIBs sit in the same block/hamparan!
     */
    findSequentialNibs(targetNibRaw, maxDiff = 20, maxResults = 10) {
      const key = normalizeNibJoinKey(targetNibRaw);
      if (!/^\d+$/.test(key)) return null;
      const targetNum = Number(key);
      if (!Number.isFinite(targetNum) || targetNum <= 0) return null;

      // Check if exact NIB is already mapped
      const exactMapped = mappedParcels.some((p) => p.nibNumeric === targetNum);

      const neighbors = [];
      for (const p of mappedParcels) {
        if (p.nibNumeric === null || p.nibNumeric === targetNum) continue;
        const diff = p.nibNumeric - targetNum;
        const absDiff = Math.abs(diff);
        if (absDiff <= maxDiff) {
          neighbors.push({
            parcel: p,
            diff,
            absDiff,
          });
        }
      }

      neighbors.sort((a, b) => a.absDiff - b.absDiff);
      const closest = neighbors.slice(0, maxResults);
      if (closest.length === 0) return { targetNum, exactMapped, items: [], centerPoint: null };

      // Estimate dominant cluster center (pick point with most neighbors within 350m)
      let bestAnchor = closest[0].parcel;
      let bestLocalCount = -1;

      for (const item of closest) {
        let localCount = 0;
        for (const other of closest) {
          const dist = Math.hypot(
            item.parcel.tm3X - other.parcel.tm3X,
            item.parcel.tm3Y - other.parcel.tm3Y
          );
          if (dist <= 350) localCount += 1;
        }
        if (localCount > bestLocalCount) {
          bestLocalCount = localCount;
          bestAnchor = item.parcel;
        }
      }

      // Average coordinates of members within 350m of bestAnchor
      let sumX = 0;
      let sumY = 0;
      let count = 0;
      for (const item of closest) {
        const dist = Math.hypot(
          item.parcel.tm3X - bestAnchor.tm3X,
          item.parcel.tm3Y - bestAnchor.tm3Y
        );
        if (dist <= 350) {
          sumX += item.parcel.tm3X;
          sumY += item.parcel.tm3Y;
          count += 1;
        }
      }

      return {
        targetNum,
        targetFormatted: formatDisplayNib(targetNum),
        exactMapped,
        items: closest,
        centerPoint:
          count > 0
            ? { tm3X: sumX / count, tm3Y: sumY / count }
            : { tm3X: bestAnchor.tm3X, tm3Y: bestAnchor.tm3Y },
      };
    },

    /**
     * Sleuth #2: Find SHP polygons matching target area (m² ± tolerancePct),
     * optionally ranked by shape & North-orientation similarity against a traced Gambar Ukur.
     */
    findPolygonsByArea({
      targetArea,
      tolerancePct = 10,
      onlyUnjoined = true,
      refPoint = null,
      maxRadiusM = 0,
      sketchDescriptor = null,
    }) {
      const area = parseFlexibleArea(targetArea);
      if (area <= 0) return [];

      const tol = Number.isFinite(Number(tolerancePct)) ? Math.max(0, Number(tolerancePct)) : 10;
      const minArea = area * (1 - tol / 100);
      const maxArea = area * (1 + tol / 100);

      const results = [];

      for (const p of mappedParcels) {
        if (onlyUnjoined && !p.isUnjoined) continue;

        const gMatch = p.geomAreaM2 >= minArea && p.geomAreaM2 <= maxArea;
        const tMatch = p.textAreaM2 > 0 && p.textAreaM2 >= minArea && p.textAreaM2 <= maxArea;
        if (!gMatch && !tMatch) continue;

        let distanceM = null;
        if (refPoint && Number.isFinite(refPoint.tm3X) && Number.isFinite(refPoint.tm3Y)) {
          distanceM = Math.round(
            Math.hypot(p.tm3X - refPoint.tm3X, p.tm3Y - refPoint.tm3Y)
          );
          if (maxRadiusM > 0 && distanceM > maxRadiusM) continue;
        }

        const effectiveArea = p.geomAreaM2 > 0 ? p.geomAreaM2 : p.textAreaM2;
        const areaDiffPct = Math.abs(((effectiveArea - area) / area) * 100);

        let shapeScore = null;
        if (sketchDescriptor) {
          if (!p._shapeDesc) {
            p._shapeDesc = descriptorFromLatLonRings(p.latLonRings);
          }
          shapeScore = computeShapeSimilarity(sketchDescriptor, p._shapeDesc);
        }

        results.push({
          parcel: p,
          effectiveArea,
          areaDiffPct,
          distanceM,
          shapeScore,
        });
      }

      results.sort((a, b) => {
        // Primary sort when Gambar Ukur shape is traced: highest shape similarity first!
        if (a.shapeScore !== null && b.shapeScore !== null && a.shapeScore !== b.shapeScore) {
          return b.shapeScore - a.shapeScore;
        }
        if (maxRadiusM > 0 && a.distanceM !== null && b.distanceM !== null) {
          return a.distanceM - b.distanceM;
        }
        return a.areaDiffPct - b.areaDiffPct;
      });

      return results;
    },
  };
}

function uNibEq(record, qNibKey) {
  return record.nibKey === qNibKey;
}
