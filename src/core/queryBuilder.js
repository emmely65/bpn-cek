/**
 * ArcGIS Desktop (ArcMap) Select by Attributes SQL query generator.
 * Supports Shapefile (.shp), File Geodatabase (.gdb), and Joined Excel Tables (text LIKE vs numeric =).
 */

export const DEFAULT_FIELD_CONFIG = Object.freeze({
  nib: 'NIB',
  nama: 'NAMA',
  namaPertama: '',
  area: 'Shape_Area',
  nlp: 'NLP',
});

/**
 * Escape SQL single quote literal (' -> '') so names like SYAFI'I never break ArcMap Verify.
 * @param {string} value
 * @returns {string}
 */
export function escapeSqlString(value) {
  return String(value).replace(/'/g, "''");
}

/**
 * Sanitize ArcGIS identifier (field name) for double-quoted usage.
 * Supports joined table field names such as DetailKW$.NIB -> "DetailKW$.NIB".
 * @param {string} fieldName
 * @param {string} fallback
 * @returns {string}
 */
function quoteField(fieldName, fallback) {
  const clean = String(fieldName || fallback).trim().replace(/"/g, '');
  return `"${clean || fallback}"`;
}

/**
 * Strip leading zeros from NIB while preserving a single zero if all zeros.
 * @param {string} rawNib
 * @returns {string}
 */
export function normalizeNib(rawNib) {
  const trimmed = String(rawNib ?? '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/^0+(?=\d)/, '');
}

/**
 * Parse numeric area input safely (handles spaces or comma decimals).
 * @param {string|number} rawArea
 * @returns {number|null}
 */
export function parseNumericArea(rawArea) {
  if (typeof rawArea === 'number') {
    return Number.isFinite(rawArea) && rawArea > 0 ? rawArea : null;
  }
  const str = String(rawArea ?? '').trim();
  if (!str) return null;
  const normalized = str.replace(/\s+/g, '').replace(',', '.');
  const val = Number(normalized);
  return Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Format float without thousand separators for ArcGIS SQL.
 * @param {number} num
 * @returns {string}
 */
function formatSqlNumber(num) {
  return Number(num.toFixed(2)).toString();
}

/**
 * Generate all ArcGIS Select by Attributes SQL expressions.
 * @param {{
 *   nib?: string,
 *   nama?: string,
 *   area?: string | number,
 *   tolerancePct?: number,
 *   nlpCode?: string,
 *   neighborCodes?: string[],
 *   caseInsensitiveName?: boolean,
 *   numericNib?: boolean,
 *   fields?: typeof DEFAULT_FIELD_CONFIG
 * }} params
 */
export function buildArcGisQueries(params) {
  const fields = { ...DEFAULT_FIELD_CONFIG, ...(params.fields || {}) };

  const fNib = quoteField(fields.nib, DEFAULT_FIELD_CONFIG.nib);
  const fNama = quoteField(fields.nama, DEFAULT_FIELD_CONFIG.nama);
  const fArea = quoteField(fields.area, DEFAULT_FIELD_CONFIG.area);
  const fNlp = quoteField(fields.nlp, DEFAULT_FIELD_CONFIG.nlp);

  // (a) Filter NIB (supports Text LIKE '%951' or Numeric = 951 for Excel joins)
  const cleanNib = normalizeNib(params.nib);
  let nibSql = '';
  if (cleanNib) {
    if (params.numericNib && /^\d+$/.test(cleanNib)) {
      nibSql = `${fNib} = ${Number(cleanNib)}`;
    } else {
      nibSql = `${fNib} LIKE '%${escapeSqlString(cleanNib)}'`;
    }
  }

  // (b) Filter Nama Pemilik (supports optional Pemilik Pertama + Pemilik Akhir dual search)
  const cleanNama = String(params.nama ?? '').trim();
  const rawNamaPertama = String(fields.namaPertama ?? '').trim();
  let namaSql = '';
  if (cleanNama) {
    const buildLike = (quotedCol) =>
      params.caseInsensitiveName
        ? `UPPER(${quotedCol}) LIKE '%${escapeSqlString(cleanNama.toUpperCase())}%'`
        : `${quotedCol} LIKE '%${escapeSqlString(cleanNama)}%'`;

    if (rawNamaPertama) {
      const fNamaPertama = quoteField(rawNamaPertama, rawNamaPertama);
      namaSql = `(${buildLike(fNamaPertama)} OR ${buildLike(fNama)})`;
    } else {
      namaSql = buildLike(fNama);
    }
  }

  // (c) Filter Rentang Luas (± tolerance%)
  const areaVal = parseNumericArea(params.area);
  const rawTol = Number(params.tolerancePct);
  const tolerance = Number.isFinite(rawTol) && rawTol >= 0 && rawTol <= 100 ? rawTol : 5;

  let areaSql = '';
  let areaRange = null;
  if (areaVal !== null) {
    const min = areaVal * (1 - tolerance / 100);
    const max = areaVal * (1 + tolerance / 100);
    areaRange = { min, max, tolerance };
    areaSql = `${fArea} >= ${formatSqlNumber(min)} AND ${fArea} <= ${formatSqlNumber(max)}`;
  }

  // (d) Filter Kode NLP (utama & 9 lembar 3x3)
  const cleanNlp = String(params.nlpCode ?? '').trim();
  const nlpSql = cleanNlp ? `${fNlp} = '${escapeSqlString(cleanNlp)}'` : '';

  const uniqueNeighbors = Array.isArray(params.neighborCodes)
    ? [...new Set(params.neighborCodes.filter(Boolean))]
    : [];
  const nlpMatrixSql =
    uniqueNeighbors.length > 0
      ? `${fNlp} IN (${uniqueNeighbors.map((c) => `'${escapeSqlString(c)}'`).join(', ')})`
      : '';

  // Combined query (only includes filled attribute filters)
  const parts = [];
  if (nibSql) parts.push(`(${nibSql})`);
  if (namaSql) parts.push(`(${namaSql})`);
  if (areaSql) parts.push(`(${areaSql})`);
  const combinedSql = parts.length > 1 ? parts.join(' AND ') : parts[0] || '';

  return {
    nib: nibSql,
    nama: namaSql,
    area: areaSql,
    areaRange,
    nlp: nlpSql,
    nlpMatrix: nlpMatrixSql,
    combined: combinedSql,
  };
}
