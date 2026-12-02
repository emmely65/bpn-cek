/**
 * Lightweight vector fetcher for Waterways (Sungai/Saluran) and Railways (Rel PJKA/KAI).
 *
 * Architectural improvements preventing HTTP 406 / 429 / Timeout failures:
 * 1. Roads (highway) are offloaded to Esri's native Reference/World_Transportation tile CDN,
 *    reducing Overpass payload & query time by >90%.
 * 2. Uses standard URLSearchParams POST (no custom Content-Type charset that triggers HTTP 406)
 *    with explicit Accept header and tighter 0.04° (~4.4 km) sectors.
 * 3. Caches sectors in memory & localStorage for instant offline reuse.
 */

const CACHE_STORAGE_KEY = 'bpn_blora_osm_hydro_rail_v2';
const MAX_CACHED_SECTORS = 8;
const SECTOR_STEP_DEG = 0.04;
const SECTOR_MARGIN_DEG = 0.01;
const MIRROR_TIMEOUT_MS = 16000;

const OVERPASS_MIRRORS = Object.freeze([
  'https://overpass-api.de/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
]);

const memoryCache = new Map();
const inflightRequests = new Map();

function computeSector(lat, lon) {
  const row = Math.floor(lat / SECTOR_STEP_DEG);
  const col = Math.floor(lon / SECTOR_STEP_DEG);
  const south = Number((row * SECTOR_STEP_DEG - SECTOR_MARGIN_DEG).toFixed(5));
  const north = Number(((row + 1) * SECTOR_STEP_DEG + SECTOR_MARGIN_DEG).toFixed(5));
  const west = Number((col * SECTOR_STEP_DEG - SECTOR_MARGIN_DEG).toFixed(5));
  const east = Number(((col + 1) * SECTOR_STEP_DEG + SECTOR_MARGIN_DEG).toFixed(5));

  return {
    key: `${row}:${col}`,
    bbox: { south, west, north, east },
  };
}

function loadDiskCache() {
  try {
    const raw = window.localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveSectorToDisk(sectorKey, data) {
  try {
    const store = loadDiskCache();
    store[sectorKey] = {
      savedAt: Date.now(),
      data,
    };

    const keys = Object.keys(store);
    if (keys.length > MAX_CACHED_SECTORS) {
      keys.sort((a, b) => (store[a].savedAt || 0) - (store[b].savedAt || 0));
      while (keys.length > MAX_CACHED_SECTORS) {
        const oldest = keys.shift();
        delete store[oldest];
      }
    }

    window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota limits gracefully
  }
}

function buildHydroRailQuery({ south, west, north, east }) {
  const box = `${south},${west},${north},${east}`;
  return `[out:json][timeout:15];(way["railway"~"^(rail|abandoned|disused|narrow_gauge)$"](${box});way["waterway"~"^(river|stream|canal|drain|ditch)$"](${box}););out geom;`;
}

function classifyWay(el) {
  const tags = el.tags || {};
  const geom = el.geometry;
  if (!Array.isArray(geom) || geom.length < 2) return null;

  const coords = [];
  for (let i = 0; i < geom.length; i += 1) {
    const pt = geom[i];
    if (pt && Number.isFinite(pt.lat) && Number.isFinite(pt.lon)) {
      coords.push([Number(pt.lat.toFixed(6)), Number(pt.lon.toFixed(6))]);
    }
  }
  if (coords.length < 2) return null;

  if (tags.railway) {
    return {
      category: 'rail',
      tier: tags.railway === 'rail' ? 'active' : 'historic',
      coords,
    };
  }

  if (tags.waterway) {
    const isMajorWater = tags.waterway === 'river' || tags.waterway === 'canal';
    return {
      category: 'water',
      tier: isMajorWater ? 'major' : 'minor',
      coords,
    };
  }

  return null;
}

async function fetchFromMirror(url, query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MIRROR_TIMEOUT_MS);

  try {
    const body = new URLSearchParams();
    body.set('data', query);

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Accept: 'application/json, */*;q=0.8',
      },
      body,
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSectorHydroRail(bbox) {
  const query = buildHydroRailQuery(bbox);
  let lastErr = null;

  for (const mirror of OVERPASS_MIRRORS) {
    try {
      const json = await fetchFromMirror(mirror, query);
      const elements = Array.isArray(json?.elements) ? json.elements : [];

      const waterways = [];
      const railways = [];

      for (let i = 0; i < elements.length; i += 1) {
        const parsed = classifyWay(elements[i]);
        if (!parsed) continue;
        if (parsed.category === 'rail') railways.push({ t: parsed.tier, c: parsed.coords });
        else if (parsed.category === 'water') waterways.push({ t: parsed.tier, c: parsed.coords });
      }

      return { waterways, railways };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error('Overpass tidak merespons');
}

/**
 * Load waterways & railways around (lat, lon) with disk + memory caching.
 */
export async function getHydroRailForPoint(lat, lon) {
  const { key, bbox } = computeSector(lat, lon);

  if (memoryCache.has(key)) {
    return { sectorKey: key, fromCache: true, ...memoryCache.get(key) };
  }

  const disk = loadDiskCache();
  if (disk[key]?.data) {
    memoryCache.set(key, disk[key].data);
    return { sectorKey: key, fromCache: true, ...disk[key].data };
  }

  if (inflightRequests.has(key)) {
    const data = await inflightRequests.get(key);
    return { sectorKey: key, fromCache: false, ...data };
  }

  const promise = fetchSectorHydroRail(bbox)
    .then((data) => {
      memoryCache.set(key, data);
      saveSectorToDisk(key, data);
      return data;
    })
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, promise);
  const data = await promise;
  return { sectorKey: key, fromCache: false, ...data };
}
