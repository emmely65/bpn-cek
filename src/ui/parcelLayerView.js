/**
 * Controller for loading local village Shapefile (.shp + .dbf + .prj),
 * joining with BPN Excel (.xls / .xlsx / .csv), and running the 2 Cadastral Sleuth tools:
 * - Sleuth #1: Automatic Sequential NIB Chain Finder (±20 numbers)
 * - Sleuth #2: Candidate Polygon Highlighter by Area (m² ±%) & Unjoined Status
 */

import { calculateNlp } from '../core/nlp.js';
import {
  buildVillageParcelIndex,
  formatOwnerSummary,
  parseSpreadsheetBuffer,
} from '../core/parcelIndex.js';
import { tm3ToWgs84 } from '../core/projection.js';
import { buildShapefileFeatures } from '../core/shapefileParser.js';
import { escapeHtml, showToast } from './clipboard.js';

const SEARCH_PLACEHOLDERS = Object.freeze({
  all: 'Ketik NIB, Nama Pemilik, No. Hak, atau SU...',
  nib: 'Ketik NIB (misal: 00792 atau 792)',
  nama: 'Ketik Pemilik Pertama / Akhir (radjo = rajo)...',
  hak: 'Ketik No. Hak (misal: 801, 00801, atau 11.12.04.08.1.00801)',
  su: 'Ketik No. SU / GS (misal: 3434, 3434/2018, atau SU.03434/Wado/2018)',
});

export function createParcelLayerView({
  mapView,
  getActiveTm3,
  getSketchDescriptor,
  onSelectMappedParcel,
  onSelectUnmappedRecord,
  onJumpToPoint,
  onLayerChanged,
}) {
  const fileInput = document.getElementById('shp-file-input');
  const btnLoadFiles = document.getElementById('btn-load-shp');
  const btnClearLayer = document.getElementById('btn-clear-shp');
  const statusBar = document.getElementById('shp-status-bar');
  const layersListEl = document.getElementById('shp-layers-list');

  const searchWrap = document.getElementById('shp-search-wrap');
  const searchModeBar = document.getElementById('shp-search-modes');
  const searchInput = document.getElementById('shp-search-input');
  const resultsBox = document.getElementById('shp-search-results');
  const seqNibBox = document.getElementById('shp-seq-nib-box');

  let activeSearchMode = 'all';

  // Sleuth #2: Area Candidate Filter controls
  const areaSleuthWrap = document.getElementById('shp-area-sleuth-wrap');
  const areaTargetInput = document.getElementById('sleuth-area-input');
  const areaTolInput = document.getElementById('sleuth-area-tol');
  const areaOrphanOnlyCheckbox = document.getElementById('sleuth-orphan-only');
  const areaNearOnlyCheckbox = document.getElementById('sleuth-near-only');
  const btnRunAreaSleuth = document.getElementById('btn-run-area-sleuth');
  const btnResetSleuth = document.getElementById('btn-reset-sleuth');
  const areaResultsBox = document.getElementById('sleuth-area-results');

  let shpLayers = [];
  let xlsState = null;
  let layerSeq = 0;

  let parcelIndex = null;
  let lastSeqResult = null;
  let lastSeqContext = null;
  let lastAreaCandidates = [];

  function getBaseName(fileName) {
    return String(fileName || '')
      .replace(/\.[^.]+$/, '')
      .trim()
      .toLowerCase();
  }

  function renderLayersList() {
    if (!layersListEl) return;
    if (shpLayers.length === 0 && !xlsState) {
      layersListEl.innerHTML = '';
      layersListEl.hidden = true;
      return;
    }

    const chips = [];
    for (let i = 0; i < shpLayers.length; i += 1) {
      const layer = shpLayers[i];
      const dotClass = i > 0 ? 'is-overlay' : 'is-base';
      const countText =
        typeof layer.polygonCount === 'number' && layer.polygonCount > 0
          ? ` (${layer.polygonCount.toLocaleString('id-ID')})`
          : '';
      const warnHtml = !layer.dbfBuffer ? '<span class="layer-warn">tanpa .dbf</span>' : '';

      chips.push(`
        <div class="layer-chip" data-layer-id="${escapeHtml(layer.id)}">
          <label class="layer-chip-toggle">
            <input type="checkbox" data-toggle-layer="${escapeHtml(layer.id)}" ${layer.visible ? 'checked' : ''} />
            <span class="layer-dot ${dotClass}" aria-hidden="true"></span>
            <span class="layer-chip-name" title="${escapeHtml(layer.fileName)}">${escapeHtml(layer.fileName)}${escapeHtml(countText)}</span>
            ${warnHtml}
          </label>
          <button type="button" class="layer-chip-remove" data-remove-layer="${escapeHtml(layer.id)}" aria-label="Hapus ${escapeHtml(layer.fileName)}" title="Hapus layer">&times;</button>
        </div>
      `);
    }

    if (xlsState) {
      chips.push(`
        <div class="layer-chip is-xls-chip">
          <span class="layer-chip-toggle">
            <span class="layer-dot is-xls" aria-hidden="true"></span>
            <span class="layer-chip-name" title="${escapeHtml(xlsState.fileName)}">${escapeHtml(xlsState.fileName)}</span>
          </span>
          <button type="button" class="layer-chip-remove" data-remove-xls="1" aria-label="Hapus ${escapeHtml(xlsState.fileName)}" title="Lepas tabel XLS">&times;</button>
        </div>
      `);
    }

    layersListEl.innerHTML = chips.join('');
    layersListEl.hidden = false;
  }

  function renderStatus() {
    if (!parcelIndex) {
      if (xlsState) {
        statusBar.textContent = `Tabel ${xlsState.fileName} sudah siap. Klik "+ Tambah SHP / XLS" untuk memilih file .shp + .dbf.`;
        statusBar.dataset.loaded = 'warn';
        btnClearLayer.hidden = false;
      } else {
        statusBar.textContent =
          'Belum ada peta desa dimuat. Klik "+ Tambah SHP / XLS", tahan Ctrl lalu pilih file .shp + .dbf (+ opsional .xls) sekaligus.';
        statusBar.dataset.loaded = 'false';
        btnClearLayer.hidden = true;
      }
      searchWrap.hidden = true;
      if (areaSleuthWrap) areaSleuthWrap.hidden = true;
      resultsBox.innerHTML = '';
      resultsBox.hidden = true;
      if (seqNibBox) {
        seqNibBox.innerHTML = '';
        seqNibBox.hidden = true;
      }
      return;
    }

    const missingDbf = shpLayers.filter((l) => !l.dbfBuffer);
    if (missingDbf.length > 0) {
      const names = missingDbf.map((l) => l.fileName).join(', ');
      statusBar.textContent = `PENTING: ${names} belum disertai file .dbf! Klik "+ Tambah SHP / XLS" lalu pilih file .dbf pasangannya agar NIB & Nama Pemilik terbaca.`;
      statusBar.dataset.loaded = 'warn';
      btnClearLayer.hidden = false;
      searchWrap.hidden = false;
      if (areaSleuthWrap) areaSleuthWrap.hidden = false;
      return;
    }

    const { stats, desaName, shpName, xlsName } = parcelIndex;
    const parts = [];
    parts.push(desaName ? `Desa ${desaName}` : shpName);
    if (stats.overlayPolygons > 0) {
      parts.push(
        `${stats.basePolygons.toLocaleString('id-ID')} bidang lama + ${stats.overlayPolygons.toLocaleString('id-ID')} digitasi baru`
      );
    } else {
      parts.push(`${stats.totalPolygons.toLocaleString('id-ID')} bidang SHP`);
    }
    if (stats.hasXls) {
      parts.push(`${stats.joinedPolygons.toLocaleString('id-ID')} ter-join (${xlsName})`);
      parts.push(`${stats.orphanPolygons.toLocaleString('id-ID')} poligon belum ter-join`);
      if (stats.unmappedXlsRecords > 0) {
        const noNibSuffix =
          stats.noNibXlsRecords > 0 ? ` (${stats.noNibXlsRecords} tanpa NIB)` : '';
        parts.push(
          `${stats.unmappedXlsRecords.toLocaleString('id-ID')} data XLS belum di SHP${noNibSuffix}`
        );
      }
    } else {
      parts.push('Tanpa Join XLS');
    }

    statusBar.textContent = parts.join(' · ');
    statusBar.dataset.loaded = 'true';
    btnClearLayer.hidden = false;
    searchWrap.hidden = false;
    if (areaSleuthWrap) areaSleuthWrap.hidden = false;
  }

  function rebuildIndex({ fitMap = false, fitToLayerId = null } = {}) {
    if (shpLayers.length === 0) {
      parcelIndex = null;
      lastSeqResult = null;
      lastAreaCandidates = [];
      mapView.clearParcels();
      renderStatus();
      renderLayersList();
      onLayerChanged?.(null);
      return;
    }

    const parsedLayers = shpLayers.map((layer, idx) => {
      const shpData = buildShapefileFeatures({
        shpBuffer: layer.shpBuffer,
        dbfBuffer: layer.dbfBuffer,
        prjText: layer.prjText,
      });
      layer.polygonCount = shpData.features.length;
      layer.bounds = shpData.bounds;
      return {
        id: layer.id,
        fileName: layer.fileName,
        shpData,
        isOverlay: idx > 0,
      };
    });

    parcelIndex = buildVillageParcelIndex({
      shpLayers: parsedLayers,
      xlsData: xlsState?.data || null,
      shpName: shpLayers[0]?.fileName || '',
      xlsName: xlsState?.fileName || '',
    });

    const fitLayer = fitToLayerId ? shpLayers.find((l) => l.id === fitToLayerId) : null;
    const targetBounds = fitLayer?.bounds || parcelIndex.bounds;

    mapView.setParcels(parcelIndex.mappedParcels, targetBounds, {
      fitBounds: Boolean(fitMap && targetBounds),
    });

    for (const layer of shpLayers) {
      mapView.setLayerVisibility(layer.id, layer.visible);
    }

    renderStatus();
    renderLayersList();
    if (searchInput.value.trim()) {
      renderSearchResults();
    }
    onLayerChanged?.(parcelIndex);
  }

  function looksLikeHakQuery(text) {
    return /^(?:s?hm|hgb|hp|wakaf|m\.?)\s*\d/i.test(text) || /\d{2}\.\d{2}\.\d{2}\.\d{2}\.\d\.\d+/.test(text);
  }

  function hideSequentialBox() {
    lastSeqResult = null;
    lastSeqContext = null;
    if (seqNibBox) {
      seqNibBox.innerHTML = '';
      seqNibBox.hidden = true;
    }
  }

  /**
   * Render Sequential Neighbor Sleuth box for NIB and/or No. HM.
   * Supports:
   * - Direct numeric/HM search in mode 'all', 'nib', or 'hak'
   * - Automatic fallback to No. HM chain when NIB is already mapped or absent
   * - Inline 'NIB | No. HM' switch when both candidates are unmapped
   * - Automatic trigger when clicking an unmapped/blank-NIB XLS record from any mode
   */
  function renderSequentialBox(queryText, { explicitRecord = null, preferredField = null } = {}) {
    if (!seqNibBox || !parcelIndex) return;

    let nibCandidate = null;
    let hakCandidate = null;

    if (explicitRecord) {
      if (explicitRecord.nib) {
        const res = parcelIndex.findSequentialNeighbors(explicitRecord.nib, { field: 'nib' });
        if (res && !res.exactMapped && res.items.length > 0) nibCandidate = res;
      }
      if (explicitRecord.nomorHak) {
        const res = parcelIndex.findSequentialNeighbors(explicitRecord.nomorHak, { field: 'hak' });
        if (res && !res.exactMapped && res.items.length > 0) hakCandidate = res;
      }
    } else if (queryText) {
      const isPlainDigits = /^\d{1,6}$/.test(queryText);

      if (activeSearchMode === 'hak' || (activeSearchMode === 'all' && looksLikeHakQuery(queryText))) {
        const res = parcelIndex.findSequentialNeighbors(queryText, { field: 'hak' });
        if (res && !res.exactMapped && res.items.length > 0) hakCandidate = res;
      } else if (activeSearchMode === 'nib') {
        if (isPlainDigits) {
          const res = parcelIndex.findSequentialNeighbors(queryText, { field: 'nib' });
          if (res && !res.exactMapped && res.items.length > 0) nibCandidate = res;
        }
      } else if (activeSearchMode === 'all' && isPlainDigits) {
        const nibRes = parcelIndex.findSequentialNeighbors(queryText, { field: 'nib' });
        if (nibRes && !nibRes.exactMapped && nibRes.items.length > 0) nibCandidate = nibRes;

        const hakRes = parcelIndex.findSequentialNeighbors(queryText, { field: 'hak' });
        if (hakRes && !hakRes.exactMapped && hakRes.items.length > 0) hakCandidate = hakRes;
      }
    }

    if (!nibCandidate && !hakCandidate) {
      hideSequentialBox();
      return;
    }

    let chosen;
    if (preferredField === 'hak' && hakCandidate) chosen = hakCandidate;
    else if (preferredField === 'nib' && nibCandidate) chosen = nibCandidate;
    else chosen = nibCandidate || hakCandidate;

    lastSeqResult = chosen;
    lastSeqContext = { queryText, explicitRecord };
    seqNibBox.hidden = false;

    const fieldLabel = chosen.field === 'hak' ? `No. ${chosen.hakTypeLabel}` : 'NIB';
    const windowNote =
      chosen.usedWindow > 20 ? ` (rentang diperluas ±${chosen.usedWindow})` : '';

    const switchHtml =
      nibCandidate && hakCandidate
        ? `
          <div class="segmented seq-switch" role="group" aria-label="Pilih jenis deret">
            <button type="button" data-seq-field="nib" class="${chosen.field === 'nib' ? 'is-active' : ''}">NIB</button>
            <button type="button" data-seq-field="hak" class="${chosen.field === 'hak' ? 'is-active' : ''}">No. HM</button>
          </div>
        `
        : '';

    const chipsHtml = chosen.items
      .map((item) => {
        const sign = item.diff > 0 ? `+${item.diff}` : String(item.diff);
        const ownerShort = (item.parcel.nama || '').split(';')[0].trim().slice(0, 16);
        const codeLabel = item.seqLabel || item.parcel.nib || '—';
        return `
          <button
            type="button"
            class="seq-chip"
            data-seq-parcel-id="${escapeHtml(item.parcel.id)}"
            title="Lompat ke ${escapeHtml(fieldLabel)} ${escapeHtml(codeLabel)} ${escapeHtml(ownerShort)}"
          >
            <strong class="mono">${escapeHtml(codeLabel)}</strong>
            <span>(${sign})${ownerShort ? ` · ${escapeHtml(ownerShort)}` : ''}</span>
          </button>
        `;
      })
      .join('');

    seqNibBox.innerHTML = `
      <div class="seq-box-head">
        <div>
          <div class="seq-box-title">Deret ${escapeHtml(fieldLabel)} Terdekat dari ${escapeHtml(chosen.targetFormatted)} di SHP${escapeHtml(windowNote)}:</div>
          <div class="field-help">Nomor berurutan biasanya terbit dalam satu hamparan blok yang sama</div>
        </div>
        <div class="btn-group">
          ${switchHtml}
          <button type="button" class="btn btn-sm btn-primary" id="btn-highlight-seq">
            Sorot Deret di Peta
          </button>
        </div>
      </div>
      <div class="seq-chip-list">${chipsHtml}</div>
    `;
  }

  function renderSearchResults() {
    if (!parcelIndex) return;
    const q = searchInput.value.trim();
    if (!q) {
      resultsBox.innerHTML = '';
      resultsBox.hidden = true;
      if (seqNibBox) {
        seqNibBox.innerHTML = '';
        seqNibBox.hidden = true;
      }
      return;
    }

    const res = parcelIndex.search(q, { mode: activeSearchMode, limit: 8 });
    resultsBox.hidden = false;

    if (res.totalMapped === 0 && res.totalUnmapped === 0) {
      resultsBox.innerHTML = `
        <div class="shp-empty-result">
          <strong>"${escapeHtml(q)}" tidak ditemukan</strong> pada mode ini di SHP maupun tabel XLS desa.
        </div>
      `;
      renderSequentialBox(q);
      return;
    }

    const itemsHtml = [];

    for (const item of res.mapped) {
      const ownerLabel = formatOwnerSummary(item) || 'Tanpa nama pemilik';
      const meta = [
        ownerLabel,
        item.luas ? `${item.luas} m²` : '',
        item.nomorHak ? `Hak: ${item.nomorHak}` : '',
        item.suratUkur ? `SU: ${item.suratUkur}` : '',
      ]
        .filter(Boolean)
        .join(' · ');

      const badgeHtml = item.isOverlayLayer
        ? '<span class="shp-badge is-overlay">DIGITASI BARU</span>'
        : '<span class="shp-badge is-mapped">ADA DI SHP</span>';

      itemsHtml.push(`
        <button type="button" class="shp-result-item" data-kind="mapped" data-id="${escapeHtml(item.id)}">
          <div class="shp-result-main">
            ${badgeHtml}
            <strong class="mono">${item.nib ? `NIB ${escapeHtml(item.nib)}` : 'TANPA NIB'}</strong>
            <span class="shp-result-meta">${escapeHtml(meta)}</span>
          </div>
          <span class="shp-result-action">Lompat</span>
        </button>
      `);
    }

    for (const item of res.unmapped) {
      const ownerLabel = formatOwnerSummary(item) || 'Tanpa nama';
      const badgeText = item.hasNib ? 'HANYA DI XLS (BELUM DI SHP)' : 'TANPA NIB · BELUM DI SHP';
      const titleCode = item.nib
        ? `NIB ${escapeHtml(item.nib)}`
        : item.nomorHak
          ? `Hak ${escapeHtml(item.nomorHak)}`
          : item.suratUkur
            ? `SU ${escapeHtml(item.suratUkur)}`
            : 'TANPA NIB';

      const meta = [
        ownerLabel,
        item.luas ? `${item.luas} m²` : '',
        item.nib && item.nomorHak ? `Hak: ${item.nomorHak}` : '',
        item.suratUkur ? `SU: ${item.suratUkur}` : '',
        item.kw || '',
      ]
        .filter(Boolean)
        .join(' · ');

      itemsHtml.push(`
        <button type="button" class="shp-result-item is-unmapped" data-kind="unmapped" data-id="${escapeHtml(item.id)}">
          <div class="shp-result-main">
            <span class="shp-badge is-unmapped">${badgeText}</span>
            <strong class="mono">${titleCode}</strong>
            <span class="shp-result-meta">${escapeHtml(meta)}</span>
          </div>
          <span class="shp-result-action">Cari Kandidat Luas</span>
        </button>
      `);
    }

    const totalShown = res.mapped.length + res.unmapped.length;
    const totalAll = res.totalMapped + res.totalUnmapped;
    if (totalAll > totalShown) {
      itemsHtml.push(`
        <div class="shp-more-hint">Menampilkan ${totalShown} dari ${totalAll} kecocokan.</div>
      `);
    }

    resultsBox.innerHTML = itemsHtml.join('');

    // If search yielded a single unmapped record (e.g. searching by Nama/SU of a blank-NIB Buku Tanah),
    // automatically show its NIB / No. HM sequential chain without requiring an extra click
    if (res.mapped.length === 0 && res.unmapped.length === 1) {
      renderSequentialBox(q, { explicitRecord: res.unmapped[0] });
    } else {
      renderSequentialBox(q);
    }
  }

  function runAreaCandidateSearch({ zoomMap = true } = {}) {
    if (!parcelIndex || !areaResultsBox) return;

    const rawArea = areaTargetInput?.value || '';
    if (!rawArea.trim()) {
      showToast('Masukkan angka Luas Berkas (m²) terlebih dahulu.', 'warn');
      return;
    }

    const refPoint = getActiveTm3?.() || null;
    const maxRadiusM = areaNearOnlyCheckbox?.checked ? 600 : 0;
    const sketchDescriptor = getSketchDescriptor?.() || null;

    lastAreaCandidates = parcelIndex.findPolygonsByArea({
      targetArea: rawArea,
      tolerancePct: areaTolInput?.value || 10,
      onlyUnjoined: Boolean(areaOrphanOnlyCheckbox?.checked),
      refPoint,
      maxRadiusM,
      sketchDescriptor,
    });

    areaResultsBox.hidden = false;

    if (lastAreaCandidates.length === 0) {
      mapView.highlightAreaCandidates([], { zoom: false });
      areaResultsBox.innerHTML = `
        <div class="shp-empty-result">
          Tidak ada poligon yang cocok dengan kriteria luas tersebut. Coba naikkan toleransi % atau matikan filter radius/belum ter-join.
        </div>
      `;
      return;
    }

    const shown = lastAreaCandidates.slice(0, 25);
    mapView.highlightAreaCandidates(shown, { zoom: zoomMap });

    const rowsHtml = shown
      .map((item, idx) => {
        const p = item.parcel;
        const nlpCode = calculateNlp(p.tm3X, p.tm3Y).s1000;
        const statusTag = p.isUnjoined
          ? 'Belum ter-join'
          : `NIB ${p.nib || '—'} ${p.nama ? `(${p.nama.split(';')[0].trim()})` : ''}`;
        const distLabel = item.distanceM !== null ? ` · ${item.distanceM} m` : '';
        const shapeBadge =
          item.shapeScore !== null
            ? `<span class="shp-badge ${item.shapeScore >= 75 ? 'is-shape-high' : 'is-shape-mid'}">Bentuk ${item.shapeScore}%</span>`
            : '';

        return `
          <button type="button" class="area-cand-item" data-cand-idx="${idx}">
            <div class="shp-result-main">
              <span class="shp-badge is-area">${Math.round(item.effectiveArea)} m²</span>
              ${shapeBadge}
              <span>${escapeHtml(statusTag)}</span>
              <span class="field-help mono">${escapeHtml(nlpCode)}${escapeHtml(distLabel)}</span>
            </div>
            <span class="shp-result-action">Cek</span>
          </button>
        `;
      })
      .join('');

    const headerNote =
      lastAreaCandidates.length > shown.length
        ? `Menampilkan ${shown.length} kandidat terdekat dari total ${lastAreaCandidates.length} poligon yang cocok (disorot hijau di peta):`
        : `Ditemukan ${lastAreaCandidates.length} kandidat poligon seukuran (disorot hijau di peta):`;

    areaResultsBox.innerHTML = `
      <div class="field-help" style="margin-bottom: 4px; font-weight: 600; color: #166534;">${escapeHtml(headerNote)}</div>
      <div class="area-cand-list">${rowsHtml}</div>
    `;
  }

  // --- Event Listeners ---

  btnLoadFiles?.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput?.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    if (files.length === 0) return;

    const shpFiles = [];
    const dbfMap = new Map();
    const prjMap = new Map();
    let newXlsFile = null;

    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.shp')) shpFiles.push(f);
      else if (lower.endsWith('.dbf')) dbfMap.set(getBaseName(f.name), f);
      else if (lower.endsWith('.prj')) prjMap.set(getBaseName(f.name), f);
      else if (lower.endsWith('.xls') || lower.endsWith('.xlsx') || lower.endsWith('.csv')) {
        newXlsFile = f;
      }
    }

    if (shpFiles.length === 0 && shpLayers.length === 0 && !newXlsFile) {
      showToast('Pilih minimal berkas .shp (beserta .dbf pasangannya).', 'warn');
      return;
    }

    try {
      let addedCount = 0;
      let updatedCount = 0;
      let newlyAddedLayerId = null;

      if (newXlsFile) {
        const xlsBuf = await newXlsFile.arrayBuffer();
        xlsState = {
          data: parseSpreadsheetBuffer(xlsBuf),
          fileName: newXlsFile.name,
        };
      }

      for (const shpFile of shpFiles) {
        const base = getBaseName(shpFile.name);
        const shpBuffer = await shpFile.arrayBuffer();
        const matchedDbf = dbfMap.get(base) || null;
        const matchedPrj = prjMap.get(base) || null;
        if (matchedDbf) dbfMap.delete(base);
        if (matchedPrj) prjMap.delete(base);

        const existing = shpLayers.find((l) => l.baseName === base);
        if (existing) {
          existing.shpBuffer = shpBuffer;
          existing.fileName = shpFile.name;
          if (matchedDbf) existing.dbfBuffer = await matchedDbf.arrayBuffer();
          if (matchedPrj) existing.prjText = await matchedPrj.text();
          updatedCount += 1;
        } else {
          layerSeq += 1;
          const newLayer = {
            id: `layer-${layerSeq}`,
            baseName: base,
            fileName: shpFile.name,
            shpBuffer,
            dbfBuffer: matchedDbf ? await matchedDbf.arrayBuffer() : null,
            prjText: matchedPrj ? await matchedPrj.text() : '',
            visible: true,
            polygonCount: 0,
            bounds: null,
          };
          shpLayers.push(newLayer);
          addedCount += 1;
          newlyAddedLayerId = newLayer.id;
        }
      }

      // Attach any standalone .dbf files to matching layer (or single layer missing .dbf)
      for (const [base, dbfFile] of dbfMap.entries()) {
        let target = shpLayers.find((l) => l.baseName === base);
        if (!target) {
          const withoutDbf = shpLayers.filter((l) => !l.dbfBuffer);
          if (withoutDbf.length === 1) target = withoutDbf[0];
          else if (shpLayers.length === 1) target = shpLayers[0];
        }
        if (target) {
          target.dbfBuffer = await dbfFile.arrayBuffer();
          updatedCount += 1;
        }
      }

      // Attach any standalone .prj files
      for (const [base, prjFile] of prjMap.entries()) {
        let target = shpLayers.find((l) => l.baseName === base);
        if (!target && shpLayers.length === 1) target = shpLayers[0];
        if (target) {
          target.prjText = await prjFile.text();
        }
      }

      rebuildIndex({
        fitMap: addedCount > 0,
        fitToLayerId: newlyAddedLayerId,
      });

      const missingDbf = shpLayers.filter((l) => !l.dbfBuffer);
      if (missingDbf.length > 0) {
        showToast(
          `File .dbf untuk ${missingDbf[0].fileName} belum ikut dipilih! Klik "+ Tambah SHP / XLS" lalu pilih .dbf pasangannya.`,
          'warn'
        );
      } else if (addedCount > 0 && shpLayers.length > 1) {
        showToast(
          `Layer baru ditambahkan (${shpLayers.length} layer aktif) dan otomatis ter-join.`,
          'success'
        );
      } else if (updatedCount > 0 && addedCount === 0) {
        showToast('Layer SHP diperbarui tanpa menghapus layer lainnya.', 'success');
      } else if (newXlsFile && addedCount === 0) {
        showToast(
          shpLayers.length > 0
            ? `Tabel ${newXlsFile.name} di-join ke semua layer SHP.`
            : `Tabel ${newXlsFile.name} siap. Tambahkan file .shp + .dbf.`,
          'success'
        );
      } else {
        showToast('Data peta desa lengkap berhasil dimuat.', 'success');
      }
    } catch (err) {
      showToast(err.message || 'Gagal membaca berkas SHP / Excel.', 'warn');
    }
  });

  layersListEl?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-toggle-layer]');
    if (!input) return;
    const layer = shpLayers.find((l) => l.id === input.dataset.toggleLayer);
    if (!layer) return;
    layer.visible = input.checked;
    mapView.setLayerVisibility(layer.id, layer.visible);
  });

  layersListEl?.addEventListener('click', (e) => {
    const removeLayerBtn = e.target.closest('button[data-remove-layer]');
    if (removeLayerBtn) {
      const targetId = removeLayerBtn.dataset.removeLayer;
      const target = shpLayers.find((l) => l.id === targetId);
      shpLayers = shpLayers.filter((l) => l.id !== targetId);
      rebuildIndex({ fitMap: false });
      showToast(`Layer ${target?.fileName || ''} dihapus.`, 'info');
      return;
    }

    const removeXlsBtn = e.target.closest('button[data-remove-xls]');
    if (removeXlsBtn) {
      xlsState = null;
      rebuildIndex({ fitMap: false });
      showToast('Tabel XLS dilepas dari semua layer.', 'info');
    }
  });

  btnClearLayer?.addEventListener('click', () => {
    shpLayers = [];
    xlsState = null;
    parcelIndex = null;
    lastSeqResult = null;
    lastAreaCandidates = [];
    searchInput.value = '';
    if (areaResultsBox) {
      areaResultsBox.innerHTML = '';
      areaResultsBox.hidden = true;
    }
    mapView.clearParcels();
    renderStatus();
    renderLayersList();
    onLayerChanged?.(null);
    showToast('Semua layer SHP & XLS dibersihkan dari memori.', 'info');
  });

  searchModeBar?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    activeSearchMode = btn.dataset.mode || 'all';
    for (const b of searchModeBar.querySelectorAll('button[data-mode]')) {
      b.classList.toggle('is-active', b === btn);
    }
    if (searchInput) {
      searchInput.placeholder = SEARCH_PLACEHOLDERS[activeSearchMode] || SEARCH_PLACEHOLDERS.all;
      searchInput.focus();
    }
    renderSearchResults();
  });

  searchInput?.addEventListener('input', renderSearchResults);

  resultsBox?.addEventListener('click', (e) => {
    const btn = e.target.closest('.shp-result-item');
    if (!btn || !parcelIndex) return;
    const { kind, id } = btn.dataset;

    if (kind === 'mapped') {
      const target = parcelIndex.mappedParcels.find((p) => p.id === id);
      if (target) {
        mapView.highlightParcel(target, { zoom: true });
        onSelectMappedParcel(target);
      }
    } else if (kind === 'unmapped') {
      const target = parcelIndex.unmappedRecords.find((u) => u.id === id);
      if (target) {
        onSelectUnmappedRecord(target);
        renderSequentialBox('', { explicitRecord: target });
        if (target.textAreaM2 > 0 && areaTargetInput) {
          areaTargetInput.value = String(target.textAreaM2);
          runAreaCandidateSearch({ zoomMap: true });
        }
      }
    }
  });

  seqNibBox?.addEventListener('click', (e) => {
    const switchBtn = e.target.closest('button[data-seq-field]');
    if (switchBtn && lastSeqContext) {
      renderSequentialBox(lastSeqContext.queryText, {
        explicitRecord: lastSeqContext.explicitRecord,
        preferredField: switchBtn.dataset.seqField,
      });
      return;
    }

    const highlightBtn = e.target.closest('#btn-highlight-seq');
    if (highlightBtn && lastSeqResult) {
      const prefix = lastSeqResult.field === 'hak' ? lastSeqResult.hakTypeLabel || 'HM' : 'NIB';
      mapView.highlightSequentialNibs(lastSeqResult.items, { zoom: true, labelPrefix: prefix });
      if (lastSeqResult.centerPoint) {
        const wgs = tm3ToWgs84(lastSeqResult.centerPoint.tm3X, lastSeqResult.centerPoint.tm3Y);
        onJumpToPoint?.({
          lat: wgs.lat,
          lon: wgs.lon,
          tm3X: lastSeqResult.centerPoint.tm3X,
          tm3Y: lastSeqResult.centerPoint.tm3Y,
          sourceLabel: `Hamparan Deret ${prefix} sekitar ${lastSeqResult.targetFormatted}`,
        });
      }
      return;
    }

    const chip = e.target.closest('[data-seq-parcel-id]');
    if (chip && parcelIndex) {
      const target = parcelIndex.mappedParcels.find((p) => p.id === chip.dataset.seqParcelId);
      if (target) {
        mapView.highlightParcel(target, { zoom: true });
        onSelectMappedParcel(target);
      }
    }
  });

  btnRunAreaSleuth?.addEventListener('click', () => {
    runAreaCandidateSearch({ zoomMap: true });
  });

  areaTargetInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runAreaCandidateSearch({ zoomMap: true });
    }
  });

  btnResetSleuth?.addEventListener('click', () => {
    mapView.clearSpecialHighlights();
    if (areaResultsBox) {
      areaResultsBox.innerHTML = '';
      areaResultsBox.hidden = true;
    }
    showToast('Sorotan kandidat di peta direset.', 'info');
  });

  areaResultsBox?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cand-idx]');
    if (!btn) return;
    const item = lastAreaCandidates[Number(btn.dataset.candIdx)];
    if (!item) return;

    mapView.highlightParcel(item.parcel, { zoom: true });
    onSelectMappedParcel(item.parcel);
  });

  renderStatus();

  return {
    getParcelIndex: () => parcelIndex,
    rerunAreaIfActive() {
      if (parcelIndex && areaTargetInput?.value.trim()) {
        runAreaCandidateSearch({ zoomMap: false });
      }
    },
  };
}
