/**
 * Coordinate parser supporting Google Maps decimal pastes, DMS strings,
 * Google Maps URLs, and automatic swapped Lat/Lon detection for Indonesia/Blora.
 */

function dmsToDecimal(deg, min, sec, hemisphere) {
  const val = Math.abs(deg) + min / 60 + sec / 3600;
  const hemi = hemisphere.toUpperCase();
  return hemi === 'S' || hemi === 'W' ? -val : val;
}

/**
 * Parse raw user input into { lat, lon, swappedSuggestion }.
 * @param {string} raw
 * @returns {{ ok: true, lat: number, lon: number, swapped: boolean } | { ok: false, error: string }}
 */
export function parseCoordinateInput(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'Masukkan koordinat Lat, Lon terlebih dahulu.' };
  }

  const text = raw.trim();

  // 1. Google Maps URL pattern: @-7.207895,111.478542 or q=-7.207895,111.478542
  const urlMatch = text.match(/(?:@|[?&](?:q|ll)=)(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i);
  if (urlMatch) {
    return validateLatLon(Number(urlMatch[1]), Number(urlMatch[2]));
  }

  // 2. DMS pattern: 7°12'28.4"S 111°28'42.8"E
  const dmsRegex = /(\d{1,3})\s*[°d]\s*(\d{1,2})\s*['′m]\s*(\d{1,2}(?:[.,]\d+)?)\s*["″s]?\s*([NSEW])/gi;
  const dmsMatches = [...text.matchAll(dmsRegex)];
  if (dmsMatches.length === 2) {
    let lat = null;
    let lon = null;
    for (const m of dmsMatches) {
      const dec = dmsToDecimal(
        Number(m[1]),
        Number(m[2]),
        Number(m[3].replace(',', '.')),
        m[4]
      );
      const hemi = m[4].toUpperCase();
      if (hemi === 'N' || hemi === 'S') lat = dec;
      if (hemi === 'E' || hemi === 'W') lon = dec;
    }
    if (lat !== null && lon !== null) {
      return validateLatLon(lat, lon);
    }
  }

  // 3. Standard decimal pair: "-7.207895, 111.478542" or "(-7.207895 111.478542)" or semicolon separated
  const cleaned = text.replace(/[()[\]]/g, '').trim();

  // Handle semicolon-separated Indonesian decimal commas like "-7,207895; 111,478542"
  let parts;
  if (cleaned.includes(';')) {
    parts = cleaned.split(';').map((p) => p.trim().replace(',', '.'));
  } else if (cleaned.includes(',')) {
    parts = cleaned.split(',').map((p) => p.trim());
  } else {
    parts = cleaned.split(/\s+/);
  }

  if (parts.length !== 2) {
    return {
      ok: false,
      error: 'Format tidak dikenali. Contoh valid: -7.207895, 111.478542',
    };
  }

  const a = Number(parts[0]);
  const b = Number(parts[1]);

  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return {
      ok: false,
      error: 'Koordinat harus berupa angka desimal valid (gunakan titik untuk desimal).',
    };
  }

  return validateLatLon(a, b);
}

function validateLatLon(lat, lon) {
  // Detect swapped Lat/Lon common in Indonesia (Lon ~95..141, Lat ~-11..6)
  if (Math.abs(lat) > 90 && Math.abs(lon) <= 90) {
    return {
      ok: true,
      lat: lon,
      lon: lat,
      swapped: true,
    };
  }

  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return {
      ok: false,
      error: 'Nilai Latitude harus di antara -90..90 dan Longitude di antara -180..180.',
    };
  }

  // Soft swap detection: if first value looks like Indonesian longitude (95..141) and second looks like latitude (-12..7)
  if (lat >= 95 && lat <= 141 && lon >= -12 && lon <= 7) {
    return {
      ok: true,
      lat: lon,
      lon: lat,
      swapped: true,
    };
  }

  return { ok: true, lat, lon, swapped: false };
}

/**
 * Format decimal degrees consistently for display and input box.
 * @param {number} lat
 * @param {number} lon
 * @param {number} [precision=6]
 */
export function formatLatLon(lat, lon, precision = 6) {
  return `${lat.toFixed(precision)}, ${lon.toFixed(precision)}`;
}
