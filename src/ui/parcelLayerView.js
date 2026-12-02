/**
 * Controller for loading local village Shapefile (.shp + .dbf + .prj),
 * joining with BPN Excel (.xls / .xlsx / .csv), and running the 2 Cadastral Sleuth tools:
 * - Sleuth #1: Automatic Sequential NIB Chain Finder (±20 numbers)
 * - Sleuth #2: Candidate Polygon Highlighter by Area (m² ±%) & Unjoined Status
 */

import { calculateNlp } from '../core/nlp.js';
import { buildVillageParcelIndex, parseSpreadsheetBuffer } from '../core/parcelIndex.js';
import { tm3ToWgs84 } from '../core/projection.js';
import { buildShapefileFeatures } from '../core/shapefileParser.js';
import { escapeHtml, showToast } from './clipboard.js';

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

  const searchWrap = document.getElementById('shp-search-wrap');
  const searchInput = document.getElementById('shp-search-input');
  const resultsBox = document.getElementById('shp-search-results');
  const seqNibBox = document.getElementById('shp-seq-nib-box');

  // Sleuth #2: Area Candidate Filter controls
  const areaSleuthWrap = document.getElementById('shp-area-sleuth-wrap');
  const areaTargetInput = document.getElementById('sleuth-area-input');
  const areaTolInput = document.getElementById('sleuth-area-tol');
  const areaOrphanOnlyCheckbox = document.getElementById('sleuth-orphan-only');
  const areaNearOnlyCheckbox = document.getElementById('sleuth-near-only');
  const btnRunAreaSleuth = document.getElementById('btn-run-area-sleuth');
  const btnResetSleuth = document.getElementById('btn-reset-sleuth');
  const areaResultsBox = document.getElementById('sleuth-area-results');

  let rawState = {
    shpBuffer: null,
    dbfBuffer: null,
    prjText: '',
    shpName: '',
    xlsData: null,
    xlsName: '',
  };

  let parcelIndex = null;
  let lastSeqResult = null;
  let lastAreaCandidates = [];

  function renderStatus() {
    if (!parcelIndex) {
      statusBar.textContent =
        'Belum ada peta desa dimuat. Klik "Muat SHP / XLS Desa", tahan Ctrl lalu pilih file .shp + .dbf (+ opsional .xls) sekaligus.';
      statusBar.dataset.loaded = 'false';
      btnClearLayer.hidden = true;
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

    if (!rawState.dbfBuffer) {
      statusBar.textContent =
        `PENTING: ${rawState.shpName} sudah masuk (${parcelIndex.stats.totalPolygons.toLocaleString('id-ID')} kotak), tetapi file pasangan .dbf belum dipilih! Klik "Muat SHP / XLS Desa" lalu pilih file .dbf agar NIB & Nama Pemilik tiap kotak terbaca.`;
      statusBar.dataset.loaded = 'warn';
      btnClearLayer.hidden = false;
      searchWrap.hidden = false;
      if (areaSleuthWrap) areaSleuthWrap.hidden = false;
      return;
    }

    const { stats, desaName, shpName, xlsName } = parcelIndex;
    const parts = [];
    parts.push(desaName ? `Desa ${desaName}` : shpName);
    parts.push(`${stats.totalPolygons.toLocaleString('id-ID')} bidang SHP`);
    if (stats.hasXls) {
      parts.push(`${stats.joinedPolygons.toLocaleString('id-ID')} ter-join (${xlsName})`);
      parts.push(`${stats.orphanPolygons.toLocaleString('id-ID')} poligon belum ter-join`);
      if (stats.unmappedXlsRecords > 0) {
        parts.push(`${stats.unmappedXlsRecords.toLocaleString('id-ID')} data XLS belum di SHP`);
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

  function rebuildIndex({ fitMap = false } = {}) {
    if (!rawState.shpBuffer) return;

    const shpData = buildShapefileFeatures({
      shpBuffer: rawState.shpBuffer,
      dbfBuffer: rawState.dbfBuffer,
      prjText: rawState.prjText,
    });

    parcelIndex = buildVillageParcelIndex({
      shpData,
      xlsData: rawState.xlsData,
      shpName: rawState.shpName,
      xlsName: rawState.xlsName,
    });

    mapView.setParcels(parcelIndex.mappedParcels, parcelIndex.bounds, {
      fitBounds: fitMap,
    });

    renderStatus();
    if (searchInput.value.trim()) {
      renderSearchResults();
    }
    onLayerChanged?.(parcelIndex);
  }

  function renderSequentialNibBox(queryText) {
    if (!seqNibBox || !parcelIndex) return;

    // Trigger when query looks like a numeric NIB (e.g. "00792" or "792")
    const digitsMatch = queryText.match(/^\d{1,6}$/);
    if (!digitsMatch) {
      lastSeqResult = null;
      seqNibBox.innerHTML = '';
      seqNibBox.hidden = true;
      return;
    }

    const seq = parcelIndex.findSequentialNibs(digitsMatch[0], 20, 8);
    if (!seq || seq.exactMapped || seq.items.length === 0) {
      lastSeqResult = null;
      seqNibBox.innerHTML = '';
      seqNibBox.hidden = true;
      return;
    }

    lastSeqResult = seq;
    seqNibBox.hidden = false;

    const chipsHtml = seq.items
      .map((item) => {
        const sign = item.diff > 0 ? `+${item.diff}` : String(item.diff);
        const ownerShort = (item.parcel.nama || '').split(';')[0].trim().slice(0, 16);
        return `
          <button
            type="button"
            class="seq-chip"
            data-seq-parcel-id="${escapeHtml(item.parcel.id)}"
            title="Lompat ke NIB ${escapeHtml(item.parcel.nib)} ${escapeHtml(ownerShort)}"
          >
            <strong class="mono">${escapeHtml(item.parcel.nib)}</strong>
            <span>(${sign})${ownerShort ? ` · ${escapeHtml(ownerShort)}` : ''}</span>
          </button>
        `;
      })
      .join('');

    seqNibBox.innerHTML = `
      <div class="seq-box-head">
        <div>
          <div class="seq-box-title">Deret NIB Terdekat dari ${escapeHtml(seq.targetFormatted)} yang Sudah Ada di SHP:</div>
          <div class="field-help">Nomor NIB berurutan biasanya diukur dalam satu blok/hamparan yang sama</div>
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="btn-highlight-seq">
          Sorot Deret di Peta
        </button>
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

    const res = parcelIndex.search(q, 8);
    resultsBox.hidden = false;

    if (res.totalMapped === 0 && res.totalUnmapped === 0) {
      resultsBox.innerHTML = `
        <div class="shp-empty-result">
          <strong>"${escapeHtml(q)}" tidak ditemukan</strong> baik di poligon SHP maupun di tabel XLS desa ini.
        </div>
      `;
      renderSequentialNibBox(q);
      return;
    }

    const itemsHtml = [];

    for (const item of res.mapped) {
      const meta = [
        item.nama || 'Tanpa nama pemilik',
        item.luas ? `${item.luas} m²` : '',
        item.nomorHak || '',
        item.suratUkur || '',
      ]
        .filter(Boolean)
        .join(' · ');

      itemsHtml.push(`
        <button type="button" class="shp-result-item" data-kind="mapped" data-id="${escapeHtml(item.id)}">
          <div class="shp-result-main">
            <span class="shp-badge is-mapped">ADA DI SHP</span>
            <strong class="mono">NIB ${escapeHtml(item.nib || '—')}</strong>
            <span class="shp-result-meta">${escapeHtml(meta)}</span>
          </div>
          <span class="shp-result-action">Lompat</span>
        </button>
      `);
    }

    for (const item of res.unmapped) {
      const meta = [
        item.nama || 'Tanpa nama',
        item.luas ? `${item.luas} m²` : '',
        item.nomorHak || '',
        item.kw || '',
      ]
        .filter(Boolean)
        .join(' · ');

      itemsHtml.push(`
        <button type="button" class="shp-result-item is-unmapped" data-kind="unmapped" data-id="${escapeHtml(item.id)}">
          <div class="shp-result-main">
            <span class="shp-badge is-unmapped">HANYA DI XLS (BELUM DI SHP)</span>
            <strong class="mono">NIB ${escapeHtml(item.nib || '—')}</strong>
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
    renderSequentialNibBox(q);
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

    let newShpFile = null;
    let newDbfFile = null;
    let newPrjFile = null;
    let newXlsFile = null;

    for (const f of files) {
      const lower = f.name.toLowerCase();
      if (lower.endsWith('.shp')) newShpFile = f;
      else if (lower.endsWith('.dbf')) newDbfFile = f;
      else if (lower.endsWith('.prj')) newPrjFile = f;
      else if (lower.endsWith('.xls') || lower.endsWith('.xlsx') || lower.endsWith('.csv')) {
        newXlsFile = f;
      }
    }

    if (!newShpFile && !rawState.shpBuffer) {
      showToast('Pilih minimal berkas .shp (beserta .dbf pasangannya).', 'warn');
      return;
    }

    try {
      const fitMap = Boolean(newShpFile);

      if (newShpFile) {
        rawState.shpBuffer = await newShpFile.arrayBuffer();
        rawState.shpName = newShpFile.name;
        if (!newDbfFile) rawState.dbfBuffer = null;
        if (!newPrjFile) rawState.prjText = '';
      }
      if (newDbfFile) {
        rawState.dbfBuffer = await newDbfFile.arrayBuffer();
      }
      if (newPrjFile) {
        rawState.prjText = await newPrjFile.text();
      }
      if (newXlsFile) {
        const xlsBuf = await newXlsFile.arrayBuffer();
        rawState.xlsData = parseSpreadsheetBuffer(xlsBuf);
        rawState.xlsName = newXlsFile.name;
      }

      rebuildIndex({ fitMap });

      if (!rawState.dbfBuffer) {
        showToast(
          'File .dbf belum ikut dipilih! Klik Muat SHP / XLS Desa lalu pilih file .dbf.',
          'warn'
        );
      } else {
        showToast('Data peta desa lengkap berhasil dimuat.', 'success');
      }
    } catch (err) {
      showToast(err.message || 'Gagal membaca berkas SHP / Excel.', 'warn');
    }
  });

  btnClearLayer?.addEventListener('click', () => {
    rawState = {
      shpBuffer: null,
      dbfBuffer: null,
      prjText: '',
      shpName: '',
      xlsData: null,
      xlsName: '',
    };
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
    onLayerChanged?.(null);
    showToast('Layer SHP desa dibersihkan dari memori.', 'info');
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
        if (target.textAreaM2 > 0 && areaTargetInput) {
          areaTargetInput.value = String(target.textAreaM2);
          runAreaCandidateSearch({ zoomMap: true });
        }
      }
    }
  });

  seqNibBox?.addEventListener('click', (e) => {
    const highlightBtn = e.target.closest('#btn-highlight-seq');
    if (highlightBtn && lastSeqResult) {
      mapView.highlightSequentialNibs(lastSeqResult.items, { zoom: true });
      if (lastSeqResult.centerPoint) {
        const wgs = tm3ToWgs84(lastSeqResult.centerPoint.tm3X, lastSeqResult.centerPoint.tm3Y);
        onJumpToPoint?.({
          lat: wgs.lat,
          lon: wgs.lon,
          tm3X: lastSeqResult.centerPoint.tm3X,
          tm3Y: lastSeqResult.centerPoint.tm3Y,
          sourceLabel: `Hamparan Deret NIB sekitar ${lastSeqResult.targetFormatted}`,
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
