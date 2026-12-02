/**
 * Pure cadastral neighbor matcher & spatial triangulation engine for Surat Ukur boundaries.
 *
 * Given boundary inputs { utara, timur, selatan, barat }:
 * 1. Filters out physical/public features (Jalan, Sungai, Saluran, Tanah Negara, etc.)
 * 2. Searches mapped SHP parcels for each neighbor name/NIB
 * 3. Triangulates spatial clusters where >= 2 neighbor parcels lie near each other (<= 200m)
 *    and validates compass bearing consistency (e.g. Utara neighbor has higher TM-3 Y than Selatan)
 * 4. Generates a combined ArcMap OR-filter SQL expression to highlight all neighbors in ArcMap
 */

import { matchesAllTokens, normalizeNibJoinKey } from './parcelIndex.js';
import { DEFAULT_FIELD_CONFIG, escapeSqlString } from './queryBuilder.js';

export const DIRECTIONS = Object.freeze([
  { key: 'utara', short: 'U', label: 'Utara', offsetDx: 0, offsetDy: -18 },
  { key: 'timur', short: 'T', label: 'Timur', offsetDx: -18, offsetDy: 0 },
  { key: 'selatan', short: 'S', label: 'Selatan', offsetDx: 0, offsetDy: 18 },
  { key: 'barat', short: 'B', label: 'Barat', offsetDx: 18, offsetDy: 0 },
]);

const PHYSICAL_BOUNDARY_PATTERNS = [
  /^[-–—]+$/,
  /\b(jalan|jln|jl\.?|gang|gg\.?|lorong)\b/i,
  /\b(sungai|kali|saluran|irigasi|parit|selokan|got|drainase|wangan)\b/i,
  /\b(rel|kereta|kai|pjka)\b/i,
  /\b(makam|kuburan|TPU)\b/i,
  /\b(tanah\s*negara|^tn$|tanah\s*desa|kas\s*desa|bengkok)\b/i,
  /\b(hutan|perhutani|tanggul|tebing)\b/i,
];

const MAX_NEIGHBOR_PAIR_DIST_M = 220;

/**
 * Check if boundary text describes a road/river/public feature rather than a landowner/NIB.
 * @param {string} raw
 * @returns {boolean}
 */
export function isPhysicalBoundary(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return false;
  return PHYSICAL_BOUNDARY_PATTERNS.some((re) => re.test(text));
}

function distanceMeters(a, b) {
  const dx = a.tm3X - b.tm3X;
  const dy = a.tm3Y - b.tm3Y;
  return Math.hypot(dx, dy);
}

/**
 * Check whether two neighbor parcels satisfy expected relative compass orientation.
 * Example: if dirA is 'utara' (north of target) and dirB is 'selatan' (south of target),
 * parcelA should be north of parcelB (parcelA.tm3Y > parcelB.tm3Y).
 */
function compassConsistencyBonus(dirA, parcelA, dirB, parcelB) {
  let bonus = 0;
  if (dirA === 'utara' && dirB === 'selatan' && parcelA.tm3Y > parcelB.tm3Y) bonus += 25;
  if (dirA === 'selatan' && dirB === 'utara' && parcelA.tm3Y < parcelB.tm3Y) bonus += 25;
  if (dirA === 'timur' && dirB === 'barat' && parcelA.tm3X > parcelB.tm3X) bonus += 25;
  if (dirA === 'barat' && dirB === 'timur' && parcelA.tm3X < parcelB.tm3X) bonus += 25;

  if (dirA === 'utara' && (dirB === 'timur' || dirB === 'barat') && parcelA.tm3Y >= parcelB.tm3Y - 15) {
    bonus += 10;
  }
  if (dirA === 'selatan' && (dirB === 'timur' || dirB === 'barat') && parcelA.tm3Y <= parcelB.tm3Y + 15) {
    bonus += 10;
  }
  return bonus;
}

/**
 * Split a boundary field by comma, slash, or semicolon so users can enter
 * multiple sequential neighbors seen on a Surat Ukur (e.g. "Taher, Jaenap, Tarmin").
 * @param {string} raw
 * @returns {string[]}
 */
function splitNeighborTerms(raw) {
  return String(raw ?? '')
    .split(/[,/;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Evaluate all 4 boundary inputs against the loaded village parcel index.
 * Multiple comma/slash-separated names in one direction are treated as OR.
 * @param {Record<'utara'|'timur'|'selatan'|'barat', string>} inputs
 * @param {ReturnType<import('./parcelIndex.js').buildVillageParcelIndex> | null} parcelIndex
 */
export function analyzeNeighborBoundaries(inputs, parcelIndex) {
  const perDirection = {};
  const activeDirections = [];

  for (const dir of DIRECTIONS) {
    const raw = String(inputs[dir.key] ?? '').trim();
    if (!raw) {
      perDirection[dir.key] = { status: 'empty', raw: '', candidates: [], unmappedCount: 0 };
      continue;
    }

    const terms = splitNeighborTerms(raw);
    const ownerTerms = terms.filter((t) => !isPhysicalBoundary(t));

    if (ownerTerms.length === 0) {
      perDirection[dir.key] = { status: 'physical', raw, candidates: [], unmappedCount: 0 };
      continue;
    }

    if (!parcelIndex) {
      perDirection[dir.key] = { status: 'no_layer', raw, candidates: [], unmappedCount: 0 };
      continue;
    }

    const seenParcelIds = new Set();
    const candidates = [];
    let unmappedCount = 0;

    for (const term of ownerTerms) {
      const qNib = /^\d+$/.test(term) ? normalizeNibJoinKey(term) : '';

      for (const p of parcelIndex.mappedParcels) {
        if (seenParcelIds.has(p.id)) continue;
        if ((qNib && p.nibKey === qNib) || matchesAllTokens(p.searchBlob, term, p.phoneticBlob)) {
          seenParcelIds.add(p.id);
          candidates.push(p);
        }
      }

      for (const u of parcelIndex.unmappedRecords) {
        if ((qNib && u.nibKey === qNib) || matchesAllTokens(u.searchBlob, term, u.phoneticBlob)) {
          unmappedCount += 1;
        }
      }
    }

    if (candidates.length > 0) {
      perDirection[dir.key] = {
        status: 'found',
        raw,
        candidates: candidates.slice(0, 30),
        totalFound: candidates.length,
        unmappedCount,
      };
      activeDirections.push({
        ...dir,
        candidates: candidates.slice(0, 30),
      });
    } else if (unmappedCount > 0) {
      perDirection[dir.key] = { status: 'unmapped_only', raw, candidates: [], unmappedCount };
    } else {
      perDirection[dir.key] = { status: 'not_found', raw, candidates: [], unmappedCount: 0 };
    }
  }

  const clusters = findSpatialClusters(activeDirections);

  return {
    perDirection,
    clusters,
  };
}

/**
 * Find spatially coherent neighbor groups when >= 2 boundary directions have SHP candidates.
 */
function findSpatialClusters(activeDirections) {
  if (activeDirections.length < 2) return [];

  // Seed clusters from each candidate of the rarest direction (fewest candidates first)
  const sortedDirs = [...activeDirections].sort(
    (a, b) => a.candidates.length - b.candidates.length
  );

  const rawClusters = [];
  const primaryDir = sortedDirs[0];

  for (const seedParcel of primaryDir.candidates) {
    const members = [{ dir: primaryDir, parcel: seedParcel }];

    for (let d = 1; d < sortedDirs.length; d += 1) {
      const otherDir = sortedDirs[d];
      let bestCandidate = null;
      let bestScore = -Infinity;

      for (const cand of otherDir.candidates) {
        if (cand.id === seedParcel.id) continue;
        const dist = distanceMeters(seedParcel, cand);
        if (dist > MAX_NEIGHBOR_PAIR_DIST_M) continue;

        const dirBonus = compassConsistencyBonus(
          primaryDir.key,
          seedParcel,
          otherDir.key,
          cand
        );
        const score = MAX_NEIGHBOR_PAIR_DIST_M - dist + dirBonus;
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = cand;
        }
      }

      if (bestCandidate) {
        members.push({ dir: otherDir, parcel: bestCandidate });
      }
    }

    if (members.length >= 2) {
      // Compute max pairwise distance & estimated target position between neighbors
      let maxDist = 0;
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) {
          const dist = distanceMeters(members[i].parcel, members[j].parcel);
          if (dist > maxDist) maxDist = dist;
        }
      }

      if (maxDist <= MAX_NEIGHBOR_PAIR_DIST_M * 1.4) {
        let sumX = 0;
        let sumY = 0;
        for (const m of members) {
          // Shift slightly toward where target parcel sits relative to each boundary neighbor
          sumX += m.parcel.tm3X + (members.length === 2 ? m.dir.offsetDx * 0.4 : 0);
          sumY += m.parcel.tm3Y + (members.length === 2 ? m.dir.offsetDy * 0.4 : 0);
        }

        const estTm3X = sumX / members.length;
        const estTm3Y = sumY / members.length;

        const sig = members
          .map((m) => `${m.dir.short}:${m.parcel.id}`)
          .sort()
          .join('|');

        rawClusters.push({
          signature: sig,
          matchCount: members.length,
          maxSpreadMeters: Math.round(maxDist),
          estTm3X,
          estTm3Y,
          members,
        });
      }
    }
  }

  // Deduplicate identical clusters and sort by highest matchCount, then tightest spread
  const uniqueMap = new Map();
  for (const c of rawClusters) {
    if (!uniqueMap.has(c.signature)) {
      uniqueMap.set(c.signature, c);
    }
  }

  return [...uniqueMap.values()]
    .sort((a, b) => {
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      return a.maxSpreadMeters - b.maxSpreadMeters;
    })
    .slice(0, 4);
}

/**
 * Build a ready-to-paste ArcMap SQL query combining all non-physical neighbor names with OR.
 * @param {Record<'utara'|'timur'|'selatan'|'barat', string>} inputs
 * @param {{ namaField?: string, caseInsensitive?: boolean }} options
 */
export function buildNeighborArcGisSql(inputs, { namaField = DEFAULT_FIELD_CONFIG.nama, caseInsensitive = true } = {}) {
  const cleanField = `"${String(namaField || DEFAULT_FIELD_CONFIG.nama).trim().replace(/"/g, '')}"`;
  const clauses = [];
  const seen = new Set();

  for (const dir of DIRECTIONS) {
    const terms = splitNeighborTerms(inputs[dir.key]);
    for (const raw of terms) {
      if (!raw || isPhysicalBoundary(raw)) continue;
      const key = raw.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      if (caseInsensitive) {
        clauses.push(`UPPER(${cleanField}) LIKE '%${escapeSqlString(raw.toUpperCase())}%'`);
      } else {
        clauses.push(`${cleanField} LIKE '%${escapeSqlString(raw)}%'`);
      }
    }
  }

  return clauses.join(' OR ');
}

/**
 * Format filled boundaries concisely for Pending Log notes.
 */
export function formatNeighborSummary(inputs) {
  const parts = [];
  for (const dir of DIRECTIONS) {
    const raw = String(inputs[dir.key] ?? '').trim();
    if (raw) parts.push(`${dir.short}: ${raw}`);
  }
  return parts.length > 0 ? `Batas SU [${parts.join(', ')}]` : '';
}
