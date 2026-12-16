/**
 * Safe versioned localStorage repository for Kamus Blok Lokal,
 * Log Berkas Tertunda (Pending), and ArcGIS field settings.
 */

import { DEFAULT_SETTINGS, SEED_DICTIONARY, SEED_VERSION } from './seedData.js';

const STORAGE_KEYS = Object.freeze({
  dictionary: 'bpn_blora_dictionary_v1',
  dictionarySeedVer: 'bpn_blora_dictionary_seed_ver',
  pending: 'bpn_blora_pending_v1',
  settings: 'bpn_blora_settings_v1',
});

const memoryFallback = new Map();

function readRaw(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return memoryFallback.get(key) ?? null;
  }
}

function writeRaw(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    memoryFallback.set(key, value);
  }
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function generateId(prefix = 'item') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// --- Kamus Blok Lokal ---

export function validateDictionaryEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const desa = String(entry.desa ?? '').trim();
  const namaBlok = String(entry.namaBlok ?? '').trim();
  const lat = Number(entry.lat);
  const lon = Number(entry.lon);
  const catatan = String(entry.catatan ?? '').trim();

  if (!desa || !namaBlok) return null;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) return null;

  return {
    id: String(entry.id || generateId('blok')),
    desa,
    namaBlok,
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    catatan,
  };
}

export function loadDictionary() {
  const raw = readRaw(STORAGE_KEYS.dictionary);
  const currentSeedVer = readRaw(STORAGE_KEYS.dictionarySeedVer);

  if (raw === null) {
    const seeded = SEED_DICTIONARY.map((item) => ({ ...item }));
    saveDictionary(seeded);
    writeRaw(STORAGE_KEYS.dictionarySeedVer, SEED_VERSION);
    return seeded;
  }

  const parsed = parseJsonSafe(raw, []);
  let list = Array.isArray(parsed)
    ? parsed.map(validateDictionaryEntry).filter(Boolean)
    : SEED_DICTIONARY.map((item) => ({ ...item }));

  // Auto-merge new/restored seed entries once per SEED_VERSION without wiping user's custom entries
  if (currentSeedVer !== SEED_VERSION) {
    const existingKeys = new Set(
      list.map((i) => `${i.desa.toLowerCase()}::${i.namaBlok.toLowerCase()}`)
    );
    for (const seedItem of SEED_DICTIONARY) {
      const key = `${seedItem.desa.toLowerCase()}::${seedItem.namaBlok.toLowerCase()}`;
      if (!existingKeys.has(key)) {
        list.push({ ...seedItem });
        existingKeys.add(key);
      }
    }
    list = saveDictionary(list);
    writeRaw(STORAGE_KEYS.dictionarySeedVer, SEED_VERSION);
  }

  return list;
}

export function saveDictionary(items) {
  const clean = items.map(validateDictionaryEntry).filter(Boolean);
  writeRaw(STORAGE_KEYS.dictionary, JSON.stringify(clean));
  return clean;
}

export function resetDictionaryToSeed() {
  const seeded = SEED_DICTIONARY.map((item) => ({ ...item }));
  saveDictionary(seeded);
  writeRaw(STORAGE_KEYS.dictionarySeedVer, SEED_VERSION);
  return seeded;
}

// --- Log Berkas Tertunda (Pending) ---

export function validatePendingEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const nomorHak = String(entry.nomorHak ?? '').trim();
  const nib = String(entry.nib ?? '').trim();
  const blok = String(entry.blok ?? '').trim();
  const luas = String(entry.luas ?? '').trim();
  const nomorWarkah = String(entry.nomorWarkah ?? '').trim();
  const keterangan = String(entry.keterangan ?? '').trim();

  if (!nomorHak && !nib && !blok) return null;

  return {
    id: String(entry.id || generateId('pend')),
    nomorHak,
    nib,
    blok,
    luas,
    nomorWarkah,
    keterangan,
    createdAt: String(entry.createdAt || new Date().toISOString()),
  };
}

export function loadPending() {
  const raw = readRaw(STORAGE_KEYS.pending);
  const parsed = parseJsonSafe(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.map(validatePendingEntry).filter(Boolean);
}

export function savePending(items) {
  const clean = items.map(validatePendingEntry).filter(Boolean);
  writeRaw(STORAGE_KEYS.pending, JSON.stringify(clean));
  return clean;
}

// --- Settings ---

export function loadSettings() {
  const raw = readRaw(STORAGE_KEYS.settings);
  const parsed = parseJsonSafe(raw, null);
  if (!parsed || typeof parsed !== 'object') {
    return {
      fields: { ...DEFAULT_SETTINGS.fields },
      caseInsensitiveName: DEFAULT_SETTINGS.caseInsensitiveName,
      numericNib: DEFAULT_SETTINGS.numericNib,
      showGridOverlay: DEFAULT_SETTINGS.showGridOverlay,
      showParcelOverlay: DEFAULT_SETTINGS.showParcelOverlay,
      showVillageBounds: DEFAULT_SETTINGS.showVillageBounds,
      showRoads: DEFAULT_SETTINGS.showRoads,
      showWaterways: DEFAULT_SETTINGS.showWaterways,
      showRailways: DEFAULT_SETTINGS.showRailways,
    };
  }

  return {
    fields: {
      nib: String(parsed.fields?.nib || DEFAULT_SETTINGS.fields.nib).trim() || DEFAULT_SETTINGS.fields.nib,
      nama: String(parsed.fields?.nama || DEFAULT_SETTINGS.fields.nama).trim() || DEFAULT_SETTINGS.fields.nama,
      namaPertama: String(parsed.fields?.namaPertama ?? '').trim(),
      area: String(parsed.fields?.area || DEFAULT_SETTINGS.fields.area).trim() || DEFAULT_SETTINGS.fields.area,
      nlp: String(parsed.fields?.nlp || DEFAULT_SETTINGS.fields.nlp).trim() || DEFAULT_SETTINGS.fields.nlp,
    },
    caseInsensitiveName: Boolean(parsed.caseInsensitiveName),
    numericNib: Boolean(parsed.numericNib),
    showGridOverlay: parsed.showGridOverlay !== false,
    showParcelOverlay: parsed.showParcelOverlay !== false,
    showVillageBounds: parsed.showVillageBounds !== false,
    showRoads: Boolean(parsed.showRoads),
    showWaterways: Boolean(parsed.showWaterways),
    showRailways: Boolean(parsed.showRailways),
  };
}

export function saveSettings(settings) {
  writeRaw(STORAGE_KEYS.settings, JSON.stringify(settings));
  return settings;
}
