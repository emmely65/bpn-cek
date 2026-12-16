/**
 * Initial seed data (PRD Section 6: Desa Wado, Kec. Kedungtuban, Kab. Blora)
 * and default application settings.
 */

import { DEFAULT_FIELD_CONFIG } from '../core/queryBuilder.js';

export const SEED_VERSION = '3';

export const SEED_DICTIONARY = Object.freeze([
  {
    id: 'seed-wado-gempol',
    desa: 'Wado',
    namaBlok: 'Blok Gempol',
    lat: -7.207895,
    lon: 111.478542,
    catatan: 'Dukuh Gempol / sekitar SDN 3 Wado — Kec. Kedungtuban (NLP 1:1.000: 49.2-10.071-01-6)',
  },
  {
    id: 'seed-wado-wado',
    desa: 'Wado',
    namaBlok: 'Blok Wado',
    lat: -7.200328,
    lon: 111.501342,
    catatan: 'Pusat Krajan / Balai Desa Wado — Kec. Kedungtuban (NLP 1:1.000: 49.2-10.071-07-2)',
  },
  {
    id: 'seed-wado-krajan-rt05',
    desa: 'Wado',
    namaBlok: 'Blok Krajan RT05 RW01',
    lat: -7.200328,
    lon: 111.501342,
    catatan: 'Perkiraan area Krajan — Kec. Kedungtuban (NLP 1:1.000: 49.2-10.071-07-2)',
  },
  {
    id: 'seed-wado-sudung',
    desa: 'Wado',
    namaBlok: 'Blok Sudung',
    lat: -7.197491,
    lon: 111.475887,
    catatan: 'Titik acuan PRD — Kec. Kedungtuban (NLP 1:1.000: 49.2-10.071-05-5)',
  },
]);

export const DEFAULT_SETTINGS = Object.freeze({
  fields: { ...DEFAULT_FIELD_CONFIG },
  caseInsensitiveName: true,
  numericNib: false,
  showGridOverlay: true,
  showParcelOverlay: true,
  showVillageBounds: true,
  showRoads: false,
  showWaterways: false,
  showRailways: false,
});

export const DEFAULT_MAP_VIEW = Object.freeze({
  lat: -7.207895,
  lon: 111.478542,
  zoom: 16,
});
