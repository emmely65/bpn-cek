/**
 * Dedicated controller for the 4-direction Surat Ukur Neighbor Boundary Table
 * (Utara, Timur, Selatan, Barat).
 *
 * Features:
 * - Instant per-direction lookup against loaded SHP + XLS village dataset
 * - Recognizes physical boundaries (Jalan, Sungai, Saluran, Makam) automatically
 * - Spatial cluster triangulation when >= 2 neighbor names match nearby parcels
 * - 1-click multi-neighbor highlight on map + jump to estimated target parcel spot
 * - 1-click ArcMap OR-query copy to highlight all neighbors simultaneously in ArcMap
 */

import {
  DIRECTIONS,
  analyzeNeighborBoundaries,
  buildNeighborArcGisSql,
  formatNeighborSummary,
} from '../core/neighborMatcher.js';
import { formatOwnerSummary } from '../core/parcelIndex.js';
import { tm3ToWgs84 } from '../core/projection.js';
import { copyText, escapeHtml, showToast } from './clipboard.js';

export function createNeighborTableView({
  mapView,
  getParcelIndex,
  getSettings,
  onJumpToPoint,
}) {
  const inputs = {
    utara: document.getElementById('nb-input-utara'),
    timur: document.getElementById('nb-input-timur'),
    selatan: document.getElementById('nb-input-selatan'),
    barat: document.getElementById('nb-input-barat'),
  };

  const statusCells = {
    utara: document.getElementById('nb-status-utara'),
    timur: document.getElementById('nb-status-timur'),
    selatan: document.getElementById('nb-status-selatan'),
    barat: document.getElementById('nb-status-barat'),
  };

  const actionCells = {
    utara: document.getElementById('nb-action-utara'),
    timur: document.getElementById('nb-action-timur'),
    selatan: document.getElementById('nb-action-selatan'),
    barat: document.getElementById('nb-action-barat'),
  };

  const clusterBox = document.getElementById('nb-cluster-box');
  const btnCopySql = document.getElementById('btn-nb-copy-sql');
  const btnClear = document.getElementById('btn-nb-clear');
  const tableWrap = document.getElementById('neighbor-panel');

  // Selected candidate index per direction (when multiple owners share the same name)
  const selectedIdx = { utara: 0, timur: 0, selatan: 0, barat: 0 };
  let lastAnalysis = null;

  function readValues() {
    return {
      utara: inputs.utara?.value || '',
      timur: inputs.timur?.value || '',
      selatan: inputs.selatan?.value || '',
      barat: inputs.barat?.value || '',
    };
  }

  function renderDirectionRow(dir, info) {
    const statusEl = statusCells[dir.key];
    const actionEl = actionCells[dir.key];
    if (!statusEl || !actionEl) return;

    if (info.status === 'empty') {
      statusEl.innerHTML = `<span class="text-muted">—</span>`;
      actionEl.innerHTML = '';
      return;
    }

    if (info.status === 'physical') {
      statusEl.innerHTML = `<span class="nb-pill is-neutral">Batas fisik (jalan/air/umum)</span>`;
      actionEl.innerHTML = '';
      return;
    }

    if (info.status === 'no_layer') {
      statusEl.innerHTML = `<span class="nb-pill is-neutral">Siap untuk SQL ArcMap (SHP belum dimuat)</span>`;
      actionEl.innerHTML = '';
      return;
    }

    if (info.status === 'not_found') {
      statusEl.innerHTML = `<span class="nb-pill is-miss">Tidak ada di SHP desa</span>`;
      actionEl.innerHTML = '';
      return;
    }

    if (info.status === 'unmapped_only') {
      statusEl.innerHTML = `<span class="nb-pill is-warn">Ada di XLS (${info.unmappedCount}), belum di SHP</span>`;
      actionEl.innerHTML = '';
      return;
    }

    // status === 'found'
    const cands = info.candidates;
    if (selectedIdx[dir.key] >= cands.length) {
      selectedIdx[dir.key] = 0;
    }
    const chosen = cands[selectedIdx[dir.key]];

    if (cands.length === 1) {
      const ownerStr = formatOwnerSummary(chosen);
      const detail = [`NIB ${chosen.nib || '—'}`, ownerStr].filter(Boolean).join(' · ');
      statusEl.innerHTML = `
        <span class="nb-pill is-hit">Ketemu di SHP</span>
        <div class="nb-cand-meta">${escapeHtml(detail)}</div>
      `;
    } else {
      const optionsHtml = cands
        .map((c, idx) => {
          const ownerStr = formatOwnerSummary(c).slice(0, 28);
          const label = `NIB ${c.nib || '—'} · ${ownerStr}`;
          const sel = idx === selectedIdx[dir.key] ? ' selected' : '';
          return `<option value="${idx}"${sel}>${escapeHtml(label)}</option>`;
        })
        .join('');
      statusEl.innerHTML = `
        <span class="nb-pill is-hit">${info.totalFound} bidang cocok</span>
        <select class="nb-cand-select" data-dir="${dir.key}" aria-label="Pilih kandidat tetangga ${dir.label}">
          ${optionsHtml}
        </select>
      `;
    }

    actionEl.innerHTML = `
      <button
        type="button"
        class="btn btn-sm"
        data-nb-jump="${dir.key}"
        title="Lompat ke poligon tetangga ${dir.label}"
      >Lihat</button>
    `;
  }

  function renderClusters(clusters) {
    if (!clusterBox) return;
    if (!clusters || clusters.length === 0) {
      clusterBox.innerHTML = '';
      clusterBox.hidden = true;
      return;
    }

    clusterBox.hidden = false;
    clusterBox.innerHTML = clusters
      .map((cluster, idx) => {
        const memberSummary = cluster.members
          .map(
            (m) =>
              `${m.dir.short}: ${(m.parcel.nama || `NIB ${m.parcel.nib}`).split(';')[0].trim()}`
          )
          .join(' + ');

        const rankLabel =
          idx === 0
            ? `Titik Pertemuan ${cluster.matchCount} Tetangga Ditemukan (jarak ~${cluster.maxSpreadMeters} m)`
            : `Alternatif #${idx + 1} (${cluster.matchCount} tetangga, jarak ~${cluster.maxSpreadMeters} m)`;

        return `
          <div class="nb-cluster-card${idx === 0 ? ' is-best' : ''}">
            <div>
              <div class="nb-cluster-title">${escapeHtml(rankLabel)}</div>
              <div class="nb-cluster-meta">${escapeHtml(memberSummary)}</div>
            </div>
            <button
              type="button"
              class="btn btn-sm btn-primary"
              data-cluster-idx="${idx}"
            >Lompat ke Tengah Tetangga</button>
          </div>
        `;
      })
      .join('');
  }

  function evaluate() {
    const vals = readValues();
    const parcelIndex = getParcelIndex();
    lastAnalysis = analyzeNeighborBoundaries(vals, parcelIndex);

    for (const dir of DIRECTIONS) {
      renderDirectionRow(dir, lastAnalysis.perDirection[dir.key]);
    }
    renderClusters(lastAnalysis.clusters);

    const settings = getSettings();
    const sql = buildNeighborArcGisSql(vals, {
      namaField: settings.fields.nama,
      caseInsensitive: settings.caseInsensitiveName,
    });
    if (btnCopySql) {
      btnCopySql.disabled = !sql;
    }
  }

  // Wire input events
  for (const dir of DIRECTIONS) {
    inputs[dir.key]?.addEventListener('input', () => {
      selectedIdx[dir.key] = 0;
      evaluate();
    });
  }

  // Delegated actions inside neighbor panel
  tableWrap?.addEventListener('change', (e) => {
    const select = e.target.closest('.nb-cand-select');
    if (!select) return;
    const dirKey = select.dataset.dir;
    selectedIdx[dirKey] = Number(select.value) || 0;
  });

  tableWrap?.addEventListener('click', (e) => {
    // 1. Single neighbor jump button
    const jumpBtn = e.target.closest('[data-nb-jump]');
    if (jumpBtn && lastAnalysis) {
      const dirKey = jumpBtn.dataset.nbJump;
      const dirMeta = DIRECTIONS.find((d) => d.key === dirKey);
      const info = lastAnalysis.perDirection[dirKey];
      const chosen = info?.candidates?.[selectedIdx[dirKey] || 0];
      if (!dirMeta || !chosen) return;

      // Highlight all currently selected neighbor candidates on map & focus the clicked one
      const allActiveMembers = [];
      for (const d of DIRECTIONS) {
        const dInfo = lastAnalysis.perDirection[d.key];
        const cand = dInfo?.candidates?.[selectedIdx[d.key] || 0];
        if (cand) allActiveMembers.push({ dir: d, parcel: cand });
      }

      mapView.highlightNeighbors([{ dir: dirMeta, parcel: chosen }], { zoom: true });

      // Estimate target point slightly offset from that boundary neighbor toward our parcel
      const targetX = chosen.tm3X + dirMeta.offsetDx;
      const targetY = chosen.tm3Y + dirMeta.offsetDy;
      const targetWgs = tm3ToWgs84(targetX, targetY);

      onJumpToPoint({
        lat: targetWgs.lat,
        lon: targetWgs.lon,
        tm3X: targetX,
        tm3Y: targetY,
        sourceLabel: `Sebelah Batas ${dirMeta.label}: ${(chosen.nama || `NIB ${chosen.nib}`).split(';')[0].trim()}`,
      });

      if (allActiveMembers.length > 1) {
        mapView.highlightNeighbors(allActiveMembers, { zoom: false });
      }
      return;
    }

    // 2. Multi-neighbor cluster jump button
    const clusterBtn = e.target.closest('[data-cluster-idx]');
    if (clusterBtn && lastAnalysis) {
      const idx = Number(clusterBtn.dataset.clusterIdx);
      const cluster = lastAnalysis.clusters[idx];
      if (!cluster) return;

      mapView.highlightNeighbors(cluster.members, { zoom: true });
      const wgs = tm3ToWgs84(cluster.estTm3X, cluster.estTm3Y);

      const names = cluster.members
        .map((m) => `${m.dir.short}:${(m.parcel.nama || m.parcel.nib).split(';')[0].trim()}`)
        .join(', ');

      onJumpToPoint({
        lat: wgs.lat,
        lon: wgs.lon,
        tm3X: cluster.estTm3X,
        tm3Y: cluster.estTm3Y,
        sourceLabel: `Tengah Batas Tetangga (${names})`,
      });
    }
  });

  btnCopySql?.addEventListener('click', () => {
    const vals = readValues();
    const settings = getSettings();
    const sql = buildNeighborArcGisSql(vals, {
      namaField: settings.fields.nama,
      caseInsensitive: settings.caseInsensitiveName,
    });
    if (sql) {
      copyText(sql, 'SQL Batas Tetangga');
    }
  });

  btnClear?.addEventListener('click', () => {
    for (const dir of DIRECTIONS) {
      if (inputs[dir.key]) inputs[dir.key].value = '';
      selectedIdx[dir.key] = 0;
    }
    evaluate();
    showToast('Tabel batas tetangga dibersihkan.', 'info');
  });

  evaluate();

  return {
    refresh: evaluate,
    getSummaryText: () => formatNeighborSummary(readValues()),
  };
}
