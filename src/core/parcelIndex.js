/**
 * Parcel Join, Search & Cadastral Sleuth Engine:
 * - Parses BPN Excel/CSV files (.xls, .xlsx, .csv) via local SheetJS with smart header-row detection
 * - Joins PersilUnduh (.shp/.dbf) with DetailKW (.xls) via normalized NIB, with Nomor Hak fallback
 * - Preserves 100% of Excel rows INCLUDING blank-NIB KW4/KW5/KW6 Buku Tanah records
 * - Supports 5 targeted search modes: all | nib | nama | hak | su (with phonetic old-spelling support)
 * - Generic sequential sleuth for both NIB (±20) and Nomor Hak (±20) chains
 * - Polygon candidate filter by geometric/textual area (m² ±%) & Gambar Ukur shape similarity
 */

import { matchesSmartTokens, toPhoneticText } from './phoneticSearch.js';
import { computeShapeSimilarity, descriptorFromLatLonRings } from './shapeMatcher.js';

/**
 * Multi-token smart matcher (exact + Indonesian/Javanese phonetic spelling fallback).
 */
export function matchesAllTokens(haystack, query, phoneticHaystack) {
  return matchesSmartTokens(haystack, query, phoneticHaystack);
}

/**
 * Normalize NIB key for reliable joining across text ('03023', '11120408.03023') and numeric (3023) columns.
 * Returns empty string for blank or all-zero placeholders so unnumbered polygons never false-join.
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
  if (!s || s === '-' || /^0+$/.test(s)) return '';
  if (/^\d{1,5}$/.test(s)) return s.padStart(5, '0');
  return s;
}

/**
 * Extract normalized Nomor Hak entry including Hak Type code:
 * '1' = HM (Hak Milik), '3' = HGB, '4' = HP, '8' = Wakaf, '' = unspecified.
 * Examples:
 * - '11.12.04.08.1.00801' -> { key: '801',  num: 801,  hakType: '1' }
 * - '11.12.04.08.8.00031' -> { key: '31',   num: 31,   hakType: '8' }
 * - 'M.11120408103316'    -> { key: '3316', num: 3316, hakType: '1' }
 * - 'HM 00665'            -> { key: '665',  num: 665,  hakType: '1' }
 * - '00665'               -> { key: '665',  num: 665,  hakType: ''  }
 */
export function extractSingleHakEntry(raw) {
  const s = String(raw ?? '').trim().replace(/\.0+$/, '');
  if (!s || s === '-' || /^null$/i.test(s)) return null;

  const mainPart = s.split('/')[0].trim();
  let hakType = '';

  if (/^(?:s?hm|m\.?)\b/i.test(mainPart)) hakType = '1';
  else if (/^(?:s?hgb|gb\.?)\b/i.test(mainPart)) hakType = '3';
  else if (/^(?:hp|p\.?)\b/i.test(mainPart)) hakType = '4';
  else if (/^(?:wakaf|w\.?)\b/i.test(mainPart)) hakType = '8';

  if (mainPart.includes('.')) {
    const segs = mainPart.split('.').filter(Boolean);
    const tail = segs[segs.length - 1];
    if (/^\d+$/.test(tail)) {
      if (!hakType && segs.length >= 2 && /^[1-9]$/.test(segs[segs.length - 2])) {
        hakType = segs[segs.length - 2];
      }
      const key = tail.replace(/^0+/, '');
      if (!key) return null;
      return { key, num: Number(key), hakType };
    }
  }

  const digitMatch = mainPart.match(/(\d+)\s*$/);
  if (!digitMatch) return null;

  let digits = digitMatch[1];
  if (digits.length >= 13) {
    // 14-digit BPN Hak code: 8-digit wilayah + 1-digit tipe hak + 5-digit nomor hak
    if (!hakType) {
      const typeChar = digits.slice(-6, -5);
      if (/^[1-9]$/.test(typeChar)) hakType = typeChar;
    }
    digits = digits.slice(-5);
  }
  const key = digits.replace(/^0+/, '');
  if (!key) return null;
  return { key, num: Number(key), hakType };
}

export function extractSingleHakKey(raw) {
  return extractSingleHakEntry(raw)?.key || '';
}

/**
 * Extract all unique Nomor Hak entries from a potentially semicolon-joined string.
 */
export function extractHakEntries(raw) {
  const parts = String(raw ?? '').split(/[;,]+/);
  const entries = [];
  const seen = new Set();
  for (const part of parts) {
    const entry = extractSingleHakEntry(part);
    if (!entry) continue;
    const sig = `${entry.hakType}:${entry.key}`;
    if (!seen.has(sig)) {
      seen.add(sig);
      entries.push(entry);
    }
  }
  return entries;
}

export function extractHakKeys(raw) {
  const entries = extractHakEntries(raw);
  return [...new Set(entries.map((e) => e.key))];
}

export function hakTypeToLabel(hakType) {
  if (hakType === '1') return 'HM';
  if (hakType === '3') return 'HGB';
  if (hakType === '4') return 'HP';
  if (hakType === '8') return 'Wakaf';
  return 'No. HM';
}

/**
 * Extract normalized Surat Ukur / GS number and optional 4-digit year.
 * Examples:
 * - "SU.03434/Wado/2018"     -> { num: "3434", year: "2018" }
 * - "SU.1112040803010/2018"  -> { num: "3010", year: "2018" }
 * - "00125/2003"             -> { num: "125",  year: "2003" }
 * - "3434/2018"              -> { num: "3434", year: "2018" }
 * - "3434"                   -> { num: "3434", year: "" }
 */
export function extractSingleSuPart(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '-' || /^null$/i.test(s)) return null;

  const yearMatch = s.match(/(?:^|[/\-\s])((?:19|20)\d{2})(?:\s*$)/);
  const year = yearMatch ? yearMatch[1] : '';

  // Primary number lives before the first '/' (e.g. "SU.03434" or "00125")
  const beforeSlash = s.split('/')[0].trim();
  const numMatch = beforeSlash.match(/(\d+)/g);
  if (!numMatch || numMatch.length === 0) {
    return year ? { num: '', year } : null;
  }

  let digits = numMatch[numMatch.length - 1];
  if (digits.length >= 12) {
    digits = digits.slice(-5);
  }
  const num = digits.replace(/^0+/, '');
  if (!num && !year) return null;
  return { num, year };
}

export function extractSuParts(raw) {
  const segments = String(raw ?? '').split(/[;,]+/);
  const out = [];
  for (const seg of segments) {
    const parsed = extractSingleSuPart(seg);
    if (parsed) out.push(parsed);
  }
  return out;
}

/**
 * Parse numeric area string safely (handles "2365", "331,5", "1.250,5").
 */
export function parseFlexibleArea(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  }
  const s = String(raw ?? '').trim().replace(/\s+/g, '');
  if (!s) return 0;

  let normalized = s;
  if (s.includes(',') && s.includes('.')) {
    normalized = s.replace(/\./g, '').replace(',', '.');
  } else if (s.includes(',')) {
    normalized = s.replace(',', '.');
  }
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * Detect semantic BPN column names from a list of column headers.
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
    pemilikPertama: pick([
      (c) =>
        c === 'pemilikpertama' ||
        c === 'namapemilikpertama' ||
        c === 'pemilikawal' ||
        c === 'namapertama',
      (c) =>
        (c.includes('pemilik') || c.includes('pemegang') || c.includes('nama')) &&
        (c.includes('pertama') || c.includes('awal') || c.endsWith('1')),
    ]),
    pemilikAkhir: pick([
      (c) =>
        c === 'pemilikakhir' ||
        c === 'namapemilikakhir' ||
        c === 'pemilikterakhir' ||
        c === 'namaakhir',
      (c) =>
        (c.includes('pemilik') || c.includes('pemegang') || c.includes('nama')) &&
        (c.includes('akhir') || c.includes('terakhir') || c.includes('sekarang') || c.endsWith('2')),
    ]),
    nama: pick([
      (c) => c === 'pemilik' || c === 'namapemilik' || c === 'nama',
      (c) => c.includes('pemilik') || c.includes('pemegang') || c.includes('subjek'),
      (c) => c.includes('nama') && !c.includes('kecamatan') && !c.includes('kelurahan') && !c.includes('desa'),
    ]),
    nomorHak: pick([
      (c) => c === 'nomorhak' || c === 'nohak' || c === 'hak' || c === 'produk',
      (c) =>
        c === 'nomorhakmilik' ||
        c === 'noshm' ||
        c === 'nomorshm' ||
        c === 'nosertipikat' ||
        c === 'nomorsertipikat',
      (c) => (c.includes('nomorhak') || c.includes('nohak')) && !c.includes('tipe'),
      (c) => c === 'tipehak',
    ]),
    suratUkur: pick([
      (c) => c === 'su' || c === 'nosu' || c === 'nomorsu' || c === 'suratukur',
      (c) => c === 'gs' || c === 'nogs' || c === 'nomorgs' || c === 'sugs' || c === 'nosuratukur' || c === 'nomorsuratukur',
      (c) => c.includes('suratukur') || c.includes('gambarsituasi') || c.startsWith('nosu') || c.startsWith('nogs'),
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
      if (clean.includes('hak') || clean === 'produk') score += 4;
      if (clean === 'su' || clean === 'nosu' || clean.includes('suratukur') || clean === 'gs') score += 4;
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

function computeLatLonBbox(latLonRings) {
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  for (let r = 0; r < latLonRings.length; r += 1) {
    const ring = latLonRings[r];
    for (let i = 0; i < ring.length; i += 1) {
      const lat = ring[i][0];
      const lon = ring[i][1];
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
  }
  return [minLat, minLon, maxLat, maxLon];
}

/**
 * Format compact owner label combining Pemilik Pertama & Pemilik Akhir without duplication.
 */
export function formatOwnerSummary(record) {
  const first = String(record?.pemilikPertama ?? '').trim();
  const last = String(record?.pemilikAkhir ?? '').trim();
  if (first && last) {
    if (first.toLowerCase() === last.toLowerCase()) {
      return first;
    }
    return `1: ${first} → Akhir: ${last}`;
  }
  return last || first || String(record?.nama ?? '').trim();
}

/**
 * Evaluate how strongly a parcel/record matches a query under a specific search mode.
 * Returns: 0 (no match), 1 (partial match), 2 (exact key match).
 */
function scoreRecordMatch(record, query, mode, parsedQuery) {
  if (mode === 'nib') {
    if (!record.nibKey && !record.nib) return 0;
    if (parsedQuery.nibKey && record.nibKey === parsedQuery.nibKey) return 2;
    if (record.nib && record.nib.toLowerCase().includes(parsedQuery.lower)) return 1;
    return 0;
  }

  if (mode === 'nama') {
    if (!record.ownerBlob) return 0;
    return matchesSmartTokens(record.ownerBlob, query, record.phoneticBlob) ? 1 : 0;
  }

  if (mode === 'hak') {
    if (!record.nomorHak && record.hakKeys.length === 0) return 0;
    if (parsedQuery.hakKey && record.hakKeys.includes(parsedQuery.hakKey)) return 2;
    if (record.hakBlob && matchesSmartTokens(record.hakBlob, query)) return 1;
    return 0;
  }

  if (mode === 'su') {
    if (!record.suratUkur && record.suParts.length === 0) return 0;
    const qSu = parsedQuery.suPart;
    if (qSu) {
      for (const sp of record.suParts) {
        if (qSu.num && qSu.year && sp.num === qSu.num && sp.year === qSu.year) return 2;
        if (qSu.num && !qSu.year && sp.num === qSu.num) return 2;
        if (!qSu.num && qSu.year && sp.year === qSu.year) return 1;
      }
    }
    if (record.suBlob && matchesSmartTokens(record.suBlob, query)) return 1;
    return 0;
  }

  // Default mode: 'all'
  if (parsedQuery.nibKey && record.nibKey === parsedQuery.nibKey) return 2;
  if (parsedQuery.hakKey && record.hakKeys.includes(parsedQuery.hakKey)) return 2;
  if (parsedQuery.suPart?.num && parsedQuery.suPart?.year) {
    for (const sp of record.suParts) {
      if (sp.num === parsedQuery.suPart.num && sp.year === parsedQuery.suPart.year) return 2;
    }
  }
  if (matchesSmartTokens(record.searchBlob, query, record.phoneticBlob)) return 1;
  return 0;
}

/**
 * Create unified village dataset from one or more parsed Shapefile layers and optional shared Excel rows.
 */
export function buildVillageParcelIndex({
  shpLayers = null,
  shpData = null,
  xlsData = null,
  shpName = '',
  xlsName = '',
}) {
  const normalizedLayers =
    Array.isArray(shpLayers) && shpLayers.length > 0
      ? shpLayers
      : shpData
        ? [{ id: 'layer-1', fileName: shpName, shpData, isOverlay: false }]
        : [];

  const xlsCols = xlsData ? detectBpnColumns(xlsData.headers) : null;

  // Index ALL Excel rows by NIB and by Nomor Hak (including blank-NIB KW4/KW5/KW6 rows)
  const allXlsRows = [];
  const xlsByNib = new Map();
  const xlsByHak = new Map();

  if (xlsData) {
    for (let i = 0; i < xlsData.rows.length; i += 1) {
      const row = xlsData.rows[i];
      const nibKey = xlsCols?.nib ? normalizeNibJoinKey(row[xlsCols.nib]) : '';
      const hakKey = xlsCols?.nomorHak ? extractSingleHakKey(row[xlsCols.nomorHak]) : '';
      const entry = { row, nibKey, hakKey, rowIdx: i };
      allXlsRows.push(entry);

      if (nibKey) {
        const bucket = xlsByNib.get(nibKey);
        if (bucket) bucket.push(entry);
        else xlsByNib.set(nibKey, [entry]);
      }
      if (hakKey) {
        const hBucket = xlsByHak.get(hakKey);
        if (hBucket) hBucket.push(entry);
        else xlsByHak.set(hakKey, [entry]);
      }
    }
  }

  const matchedXlsRowIdxs = new Set();
  let joinedParcelCount = 0;
  let orphanPolygonCount = 0;
  let basePolygonCount = 0;
  let overlayPolygonCount = 0;
  let detectedDesa = '';
  let firstShpCols = detectBpnColumns([]);

  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;

  const mappedParcels = [];

  for (let layerIdx = 0; layerIdx < normalizedLayers.length; layerIdx += 1) {
    const layer = normalizedLayers[layerIdx];
    const layerData = layer.shpData;
    if (!layerData) continue;

    const layerShpCols = detectBpnColumns(layerData.shpFields || []);
    if (layerIdx === 0) firstShpCols = layerShpCols;

    const isOverlayLayer = Boolean(layer.isOverlay ?? layerIdx > 0);
    const layerId = layer.id || `layer-${layerIdx + 1}`;
    const sourceLayerName = layer.fileName || shpName || `Layer ${layerIdx + 1}`;

    if (layerData.bounds) {
      const [[s, w], [n, e]] = layerData.bounds;
      if (s < minLat) minLat = s;
      if (w < minLon) minLon = w;
      if (n > maxLat) maxLat = n;
      if (e > maxLon) maxLon = e;
    }

    for (let idx = 0; idx < layerData.features.length; idx += 1) {
      const feat = layerData.features[idx];
      const rawShpNib = layerShpCols.nib ? feat.shpAttrs[layerShpCols.nib] : '';
      const nibKey = normalizeNibJoinKey(rawShpNib);
      const nibNumeric = /^\d+$/.test(nibKey) ? Number(nibKey) : null;

      let matchedEntries = null;
      if (nibKey && xlsByNib.has(nibKey)) {
        matchedEntries = xlsByNib.get(nibKey);
      } else if (layerShpCols.nomorHak && xlsByHak.size > 0) {
        // Fallback join via Nomor Hak when polygon lacks NIB match (e.g. KW4/5/6 digitasi baru)
        const shpHakKey = extractSingleHakKey(feat.shpAttrs[layerShpCols.nomorHak]);
        if (shpHakKey && xlsByHak.has(shpHakKey)) {
          matchedEntries = xlsByHak.get(shpHakKey);
        }
      }

      const matchedXlsRows = matchedEntries ? matchedEntries.map((e) => e.row) : null;
      if (matchedEntries) {
        for (const e of matchedEntries) matchedXlsRowIdxs.add(e.rowIdx);
      }

      const isUnjoined = xlsData ? !matchedXlsRows : !nibKey;
      if (matchedXlsRows) {
        joinedParcelCount += 1;
      } else {
        orphanPolygonCount += 1;
      }

      if (isOverlayLayer) overlayPolygonCount += 1;
      else basePolygonCount += 1;

      const nibDisplay = formatDisplayNib(
        rawShpNib || (matchedXlsRows && xlsCols?.nib ? matchedXlsRows[0][xlsCols.nib] : '')
      );

      const pemilikPertama =
        (matchedXlsRows && xlsCols?.pemilikPertama
          ? joinUniqueValues(matchedXlsRows, xlsCols.pemilikPertama)
          : '') ||
        (layerShpCols.pemilikPertama
          ? String(feat.shpAttrs[layerShpCols.pemilikPertama] ?? '').trim()
          : '');

      const pemilikAkhir =
        (matchedXlsRows && xlsCols?.pemilikAkhir
          ? joinUniqueValues(matchedXlsRows, xlsCols.pemilikAkhir)
          : '') ||
        (layerShpCols.pemilikAkhir
          ? String(feat.shpAttrs[layerShpCols.pemilikAkhir] ?? '').trim()
          : '');

      const nama =
        pemilikAkhir ||
        pemilikPertama ||
        (matchedXlsRows && xlsCols?.nama ? joinUniqueValues(matchedXlsRows, xlsCols.nama) : '') ||
        (layerShpCols.nama ? String(feat.shpAttrs[layerShpCols.nama] ?? '').trim() : '');

      const nomorHak =
        (matchedXlsRows && xlsCols?.nomorHak
          ? joinUniqueValues(matchedXlsRows, xlsCols.nomorHak)
          : '') ||
        (layerShpCols.nomorHak ? String(feat.shpAttrs[layerShpCols.nomorHak] ?? '').trim() : '');

      const suratUkur =
        (matchedXlsRows && xlsCols?.suratUkur
          ? joinUniqueValues(matchedXlsRows, xlsCols.suratUkur)
          : '') ||
        (layerShpCols.suratUkur ? String(feat.shpAttrs[layerShpCols.suratUkur] ?? '').trim() : '');

      const geomAreaM2 = feat.planarArea > 0 ? Math.round(feat.planarArea * 10) / 10 : 0;
      const rawTextLuas =
        (matchedXlsRows && xlsCols?.luas ? matchedXlsRows[0][xlsCols.luas] : '') ||
        (layerShpCols.luas ? feat.shpAttrs[layerShpCols.luas] : '');
      const textAreaM2 = parseFlexibleArea(rawTextLuas);
      const displayLuas =
        String(rawTextLuas ?? '').trim() || (geomAreaM2 > 0 ? String(geomAreaM2) : '');

      const kw =
        (matchedXlsRows && xlsCols?.kw ? joinUniqueValues(matchedXlsRows, xlsCols.kw) : '') ||
        (layerShpCols.kw ? String(feat.shpAttrs[layerShpCols.kw] ?? '').trim() : '');

      const desa =
        (layerShpCols.desa ? String(feat.shpAttrs[layerShpCols.desa] ?? '').trim() : '') ||
        (matchedXlsRows && xlsCols?.desa ? joinUniqueValues(matchedXlsRows, xlsCols.desa) : '');

      if (!detectedDesa && desa) detectedDesa = desa;

      const hakEntries = extractHakEntries(nomorHak);
      const hakKeys = [...new Set(hakEntries.map((e) => e.key))];
      const hakNumeric = hakEntries.length > 0 ? hakEntries[0].num : null;
      const suParts = extractSuParts(suratUkur);

      const ownerBlob = [pemilikPertama, pemilikAkhir, nama].filter(Boolean).join(' ').toLowerCase();
      const hakBlob = [nomorHak, ...hakKeys].filter(Boolean).join(' ').toLowerCase();
      const suBlob = [suratUkur, ...suParts.map((s) => `${s.num} ${s.year}`)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const searchBlob = [nibDisplay, nibKey, ownerBlob, hakBlob, suBlob, kw, desa]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const phoneticBlob = toPhoneticText(
        [pemilikPertama, pemilikAkhir, nama, desa].filter(Boolean).join(' ')
      );

      mappedParcels.push({
        id: `${layerId}-${idx}`,
        layerId,
        sourceLayerName,
        isOverlayLayer,
        mapped: true,
        hasNib: Boolean(nibKey),
        isUnjoined,
        nib: nibDisplay,
        nibKey,
        nibNumeric,
        pemilikPertama,
        pemilikAkhir,
        nama,
        nomorHak,
        hakEntries,
        hakKeys,
        hakNumeric,
        suratUkur,
        suParts,
        luas: displayLuas,
        textAreaM2,
        geomAreaM2,
        kw,
        desa,
        lat: feat.centroidLat,
        lon: feat.centroidLon,
        tm3X: feat.tm3X,
        tm3Y: feat.tm3Y,
        bbox: computeLatLonBbox(feat.latLonRings),
        latLonRings: feat.latLonRings,
        shpAttrs: feat.shpAttrs,
        xlsRows: matchedXlsRows || [],
        ownerBlob,
        hakBlob,
        suBlob,
        searchBlob,
        phoneticBlob,
      });
    }
  }

  const combinedBounds =
    Number.isFinite(minLat) && Number.isFinite(maxLat)
      ? [
          [minLat, minLon],
          [maxLat, maxLon],
        ]
      : null;

  // Helper to construct unmapped XLS record cleanly
  function buildUnmappedRecord(id, nibKey, rawNib, rows) {
    const nibDisplay = formatDisplayNib(rawNib);
    const nibNumeric = nibKey && /^\d+$/.test(nibKey) ? Number(nibKey) : null;
    const pemilikPertama = xlsCols?.pemilikPertama ? joinUniqueValues(rows, xlsCols.pemilikPertama) : '';
    const pemilikAkhir = xlsCols?.pemilikAkhir ? joinUniqueValues(rows, xlsCols.pemilikAkhir) : '';
    const nama =
      pemilikAkhir ||
      pemilikPertama ||
      (xlsCols?.nama ? joinUniqueValues(rows, xlsCols.nama) : '');
    const nomorHak = xlsCols?.nomorHak ? joinUniqueValues(rows, xlsCols.nomorHak) : '';
    const suratUkur = xlsCols?.suratUkur ? joinUniqueValues(rows, xlsCols.suratUkur) : '';
    const luas = xlsCols?.luas ? String(rows[0][xlsCols.luas] ?? '').trim() : '';
    const kw = xlsCols?.kw ? joinUniqueValues(rows, xlsCols.kw) : '';
    const desa = (xlsCols?.desa ? joinUniqueValues(rows, xlsCols.desa) : '') || detectedDesa;

    // Skip completely empty non-identifying footer rows in Excel
    if (!nibDisplay && !nama && !nomorHak && !suratUkur) return null;

    const hakEntries = extractHakEntries(nomorHak);
    const hakKeys = [...new Set(hakEntries.map((e) => e.key))];
    const hakNumeric = hakEntries.length > 0 ? hakEntries[0].num : null;
    const suParts = extractSuParts(suratUkur);

    const ownerBlob = [pemilikPertama, pemilikAkhir, nama].filter(Boolean).join(' ').toLowerCase();
    const hakBlob = [nomorHak, ...hakKeys].filter(Boolean).join(' ').toLowerCase();
    const suBlob = [suratUkur, ...suParts.map((s) => `${s.num} ${s.year}`)].filter(Boolean).join(' ').toLowerCase();
    const searchBlob = [nibDisplay, nibKey, ownerBlob, hakBlob, suBlob, kw, desa]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return {
      id,
      mapped: false,
      hasNib: Boolean(nibKey),
      nib: nibDisplay,
      nibKey,
      nibNumeric,
      pemilikPertama,
      pemilikAkhir,
      nama,
      nomorHak,
      hakEntries,
      hakKeys,
      hakNumeric,
      suratUkur,
      suParts,
      luas,
      textAreaM2: parseFlexibleArea(luas),
      kw,
      desa,
      xlsRows: rows,
      ownerBlob,
      hakBlob,
      suBlob,
      searchBlob,
      phoneticBlob: toPhoneticText([pemilikPertama, pemilikAkhir, nama, desa].filter(Boolean).join(' ')),
    };
  }

  // Collect remaining unmapped XLS records (excluding rows already matched by any SHP layer)
  const unmappedRecords = [];
  let noNibXlsCount = 0;

  if (xlsData) {
    const unmappedByNib = new Map();
    const unmappedNoNib = [];

    for (const entry of allXlsRows) {
      if (matchedXlsRowIdxs.has(entry.rowIdx)) continue;
      if (entry.nibKey) {
        const bucket = unmappedByNib.get(entry.nibKey);
        if (bucket) bucket.push(entry.row);
        else unmappedByNib.set(entry.nibKey, [entry.row]);
      } else {
        unmappedNoNib.push(entry);
      }
    }

    for (const [nibKey, rows] of unmappedByNib.entries()) {
      const rec = buildUnmappedRecord(`xls-${nibKey}`, nibKey, rows[0][xlsCols.nib], rows);
      if (rec) unmappedRecords.push(rec);
    }

    for (const entry of unmappedNoNib) {
      const rec = buildUnmappedRecord(`xls-nonib-${entry.rowIdx}`, '', '', [entry.row]);
      if (rec) {
        unmappedRecords.push(rec);
        noNibXlsCount += 1;
      }
    }
  }

  /**
   * Generic sequential neighbor sleuth for both NIB and Nomor Hak (HM/HGB/HP/Wakaf).
   * Uses adaptive window expansion (±20 -> ±50 -> ±100) when immediate neighbors are also unmapped.
   */
  function findSequentialNeighbors(targetRaw, { field = 'nib', maxDiff = 20, maxResults = 8 } = {}) {
    let targetNum = null;
    let targetKey = '';
    let targetHakType = '';

    if (field === 'hak') {
      const parsed = extractSingleHakEntry(targetRaw);
      if (!parsed || !Number.isFinite(parsed.num) || parsed.num <= 0) return null;
      targetKey = parsed.key;
      targetNum = parsed.num;
      // Default to Hak Milik ('1') when plain number is entered, to avoid mixing with Wakaf ('8') / HP ('4')
      targetHakType = parsed.hakType || '1';
    } else {
      targetKey = normalizeNibJoinKey(targetRaw);
      if (!/^\d+$/.test(targetKey)) return null;
      targetNum = Number(targetKey);
      if (!Number.isFinite(targetNum) || targetNum <= 0) return null;
    }

    const exactMapped = mappedParcels.some((p) => {
      if (field === 'nib') return p.nibNumeric === targetNum;
      return p.hakEntries.some(
        (e) => e.key === targetKey && (!e.hakType || e.hakType === targetHakType)
      );
    });

    const windows = maxDiff >= 100 ? [maxDiff] : [maxDiff, 50, 100];
    let neighbors = [];
    let usedWindow = maxDiff;

    for (const win of windows) {
      usedWindow = win;
      neighbors = [];

      for (const p of mappedParcels) {
        if (field === 'nib') {
          if (p.nibNumeric === null || p.nibNumeric === targetNum) continue;
          const diff = p.nibNumeric - targetNum;
          const absDiff = Math.abs(diff);
          if (absDiff <= win) {
            neighbors.push({
              parcel: p,
              diff,
              absDiff,
              seqLabel: p.nib || formatDisplayNib(p.nibNumeric),
            });
          }
        } else {
          // Check all Hak entries on this parcel, matching same Hak Type (or untyped fallback)
          let bestEntry = null;
          let bestAbs = Infinity;
          for (const entry of p.hakEntries) {
            if (entry.hakType && entry.hakType !== targetHakType) continue;
            if (entry.num === targetNum) continue;
            const absDiff = Math.abs(entry.num - targetNum);
            if (absDiff <= win && absDiff < bestAbs) {
              bestAbs = absDiff;
              bestEntry = entry;
            }
          }
          if (bestEntry) {
            neighbors.push({
              parcel: p,
              diff: bestEntry.num - targetNum,
              absDiff: bestAbs,
              seqLabel: formatDisplayNib(bestEntry.num),
            });
          }
        }
      }

      if (neighbors.length >= 3) break;
    }

    neighbors.sort((a, b) => a.absDiff - b.absDiff);
    const closest = neighbors.slice(0, maxResults);
    const hakTypeLabel = field === 'hak' ? hakTypeToLabel(targetHakType) : 'NIB';

    if (closest.length === 0) {
      return {
        field,
        hakTypeLabel,
        usedWindow,
        targetNum,
        targetFormatted: formatDisplayNib(targetNum),
        exactMapped,
        items: [],
        centerPoint: null,
      };
    }

    // Dominant spatial cluster center within 350m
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
      field,
      hakTypeLabel,
      usedWindow,
      targetNum,
      targetFormatted: formatDisplayNib(targetNum),
      exactMapped,
      items: closest,
      centerPoint:
        count > 0
          ? { tm3X: sumX / count, tm3Y: sumY / count }
          : { tm3X: bestAnchor.tm3X, tm3Y: bestAnchor.tm3Y },
    };
  }

  return {
    shpName: shpName || normalizedLayers[0]?.fileName || '',
    xlsName,
    desaName: detectedDesa,
    bounds: combinedBounds,
    shpCols: firstShpCols,
    xlsCols,
    stats: {
      totalPolygons: mappedParcels.length,
      basePolygons: basePolygonCount,
      overlayPolygons: overlayPolygonCount,
      joinedPolygons: joinedParcelCount,
      orphanPolygons: orphanPolygonCount,
      unmappedXlsRecords: unmappedRecords.length,
      noNibXlsRecords: noNibXlsCount,
      layerCount: normalizedLayers.length,
      hasXls: Boolean(xlsData),
    },
    mappedParcels,
    unmappedRecords,

    /**
     * Search mapped SHP parcels & unmapped XLS records (including blank-NIB records).
     * @param {string} query
     * @param {{ mode?: 'all'|'nib'|'nama'|'hak'|'su', limit?: number }} [options]
     */
    search(query, { mode = 'all', limit = 10 } = {}) {
      const q = String(query ?? '').trim();
      if (!q) return { mapped: [], unmapped: [], totalMapped: 0, totalUnmapped: 0 };

      const parsedQuery = {
        lower: q.toLowerCase(),
        nibKey: /^\d+$/.test(q) ? normalizeNibJoinKey(q) : '',
        hakKey: extractSingleHakKey(q),
        suPart: extractSingleSuPart(q),
      };

      const mappedScored = [];
      for (const p of mappedParcels) {
        const score = scoreRecordMatch(p, q, mode, parsedQuery);
        if (score > 0) mappedScored.push({ item: p, score });
      }
      mappedScored.sort((a, b) => b.score - a.score);

      const unmappedScored = [];
      for (const u of unmappedRecords) {
        const score = scoreRecordMatch(u, q, mode, parsedQuery);
        if (score > 0) unmappedScored.push({ item: u, score });
      }
      unmappedScored.sort((a, b) => b.score - a.score);

      return {
        mapped: mappedScored.slice(0, limit).map((x) => x.item),
        unmapped: unmappedScored.slice(0, limit).map((x) => x.item),
        totalMapped: mappedScored.length,
        totalUnmapped: unmappedScored.length,
      };
    },

    findSequentialNeighbors,

    findSequentialNibs(targetNibRaw, maxDiff = 20, maxResults = 8) {
      return findSequentialNeighbors(targetNibRaw, { field: 'nib', maxDiff, maxResults });
    },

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
