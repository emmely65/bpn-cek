/**
 * Import/Export utilities for JSON and Excel-safe CSV (UTF-8 BOM, RFC 4180,
 * and spreadsheet formula-injection protection).
 */

import { generateId, validateDictionaryEntry } from './storage.js';

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

/**
 * Escape a single CSV cell per RFC 4180 and neutralize spreadsheet formula injection.
 * Numbers (including negative coordinates like -7.207895) are kept numeric.
 * @param {unknown} value
 * @returns {string}
 */
function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);

  // Neutralize formula injection for non-numeric strings
  const isPureNumber = /^-?\d+(?:\.\d+)?$/.test(str.trim());
  if (!isPureNumber && FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serialize rows to UTF-8 BOM CSV string for clean Microsoft Excel compatibility.
 * @param {string[]} headers
 * @param {Array<Array<unknown>>} rows
 * @returns {string}
 */
export function toExcelCsv(headers, rows) {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * RFC 4180 CSV parser supporting quoted fields, embedded commas, and CRLF/LF.
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv(text) {
  const cleaned = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

/**
 * Trigger browser file download without any external library.
 * @param {string} filename
 * @param {string} content
 * @param {string} mimeType
 */
export function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Build dated filename suffix (YYYYMMDD).
 */
export function todayStamp() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

/**
 * Export Kamus Blok Lokal to JSON.
 */
export function exportDictionaryJson(items) {
  const payload = {
    app: 'BPN Blora NLP & ArcGIS Helper',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    items: items.map(({ desa, namaBlok, lat, lon, catatan }) => ({
      desa,
      namaBlok,
      lat,
      lon,
      catatan,
    })),
  };
  downloadFile(
    `kamus-blok-bpn-blora-${todayStamp()}.json`,
    JSON.stringify(payload, null, 2),
    'application/json;charset=utf-8'
  );
}

/**
 * Export Kamus Blok Lokal to Excel-safe CSV.
 */
export function exportDictionaryCsv(items) {
  const headers = ['Desa', 'Nama Blok', 'Latitude', 'Longitude', 'Catatan'];
  const rows = items.map((i) => [i.desa, i.namaBlok, i.lat, i.lon, i.catatan]);
  downloadFile(
    `kamus-blok-bpn-blora-${todayStamp()}.csv`,
    toExcelCsv(headers, rows),
    'text/csv;charset=utf-8'
  );
}

/**
 * Parse imported JSON or CSV text into validated dictionary entries.
 * @param {string} filename
 * @param {string} content
 * @returns {{ entries: Array<object>, skipped: number }}
 */
export function parseImportedDictionary(filename, content) {
  const isJson = filename.toLowerCase().endsWith('.json') || content.trim().startsWith('{') || content.trim().startsWith('[');
  let rawItems = [];

  if (isJson) {
    const parsed = JSON.parse(content);
    rawItems = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [];
  } else {
    const rows = parseCsv(content);
    if (rows.length < 2) {
      throw new Error('Berkas CSV kosong atau tidak memiliki baris data.');
    }
    const header = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const idxDesa = header.findIndex((h) => h.includes('desa'));
    const idxBlok = header.findIndex((h) => h.includes('blok') || h.includes('dukuh') || h.includes('nama'));
    const idxLat = header.findIndex((h) => h.includes('lat'));
    const idxLon = header.findIndex((h) => h.includes('lon') || h.includes('lng'));
    const idxNote = header.findIndex((h) => h.includes('catatan') || h.includes('ket') || h.includes('note'));

    if (idxDesa === -1 || idxBlok === -1 || idxLat === -1 || idxLon === -1) {
      throw new Error('Header CSV harus memuat kolom: Desa, Nama Blok, Latitude, Longitude.');
    }

    rawItems = rows.slice(1).map((cols) => ({
      desa: cols[idxDesa] ?? '',
      namaBlok: cols[idxBlok] ?? '',
      lat: cols[idxLat] ?? '',
      lon: cols[idxLon] ?? '',
      catatan: idxNote !== -1 ? cols[idxNote] ?? '' : '',
    }));
  }

  const entries = [];
  let skipped = 0;

  for (const item of rawItems) {
    const valid = validateDictionaryEntry({
      ...item,
      id: generateId('blok'),
    });
    if (valid) {
      entries.push(valid);
    } else {
      skipped += 1;
    }
  }

  return { entries, skipped };
}

/**
 * Export Log Berkas Tertunda (Pending) to Excel-safe CSV.
 */
export function exportPendingCsv(items) {
  const headers = [
    'Nomor Hak',
    'NIB',
    'Blok',
    'Luas (m2)',
    'Nomor Warkah',
    'Keterangan Tindak Lanjut',
    'Waktu Catat',
  ];
  const rows = items.map((i) => [
    i.nomorHak,
    i.nib,
    i.blok,
    i.luas,
    i.nomorWarkah,
    i.keterangan,
    i.createdAt ? new Date(i.createdAt).toLocaleString('id-ID') : '',
  ]);
  downloadFile(
    `berkas-pending-kw456-${todayStamp()}.csv`,
    toExcelCsv(headers, rows),
    'text/csv;charset=utf-8'
  );
}
