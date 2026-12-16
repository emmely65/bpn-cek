/**
 * Primary workspace view:
 * - Cleanly separates Location Selection (Blok / Google Maps / Map / SHP Parcel)
 *   from ArcMap SQL Attribute Filters (NIB, Nama, Luas, Toleransi).
 */

import { formatLatLon, parseCoordinateInput } from '../core/coordParser.js';
import { buildNeighborMatrix, calculateNlp } from '../core/nlp.js';
import { matchesAllTokens } from '../core/parcelIndex.js';
import { checkGeographicBounds, wgs84ToTm3 } from '../core/projection.js';
import { buildArcGisQueries } from '../core/queryBuilder.js';
import { copyText, escapeHtml, showToast } from './clipboard.js';

export function createCalculatorView({
  mapView,
  getDictionary,
  getSettings,
  getNeighborSummary,
  onSaveSettings,
  onQuickSaveToDictionary,
  onQuickSendToPending,
}) {
  // Location Inputs (Left Panel)
  const blokSearchInput = document.getElementById('calc-blok-search');
  const blokSelect = document.getElementById('calc-blok-select');
  const coordInput = document.getElementById('calc-coord-input');
  const coordFeedback = document.getElementById('calc-coord-feedback');
  const boundsWarning = document.getElementById('calc-bounds-warning');

  // Map Controls
  const btnLayerSat = document.getElementById('btn-layer-sat');
  const btnLayerOsm = document.getElementById('btn-layer-osm');
  const gridOverlayCheckbox = document.getElementById('toggle-grid-overlay');
  const parcelOverlayCheckbox = document.getElementById('toggle-parcel-overlay');
  const villageBoundsCheckbox = document.getElementById('toggle-village-bounds');
  const roadsOverlayCheckbox = document.getElementById('toggle-roads-overlay');
  const waterOverlayCheckbox = document.getElementById('toggle-water-overlay');
  const railsOverlayCheckbox = document.getElementById('toggle-rails-overlay');

  // Quick Handoff Buttons
  const btnSaveToDict = document.getElementById('btn-quick-save-dict');
  const btnSendToPending = document.getElementById('btn-quick-pending');

  // Outputs: Active Source, TM-3° & 4-Scale NLP
  const pointSourceEl = document.getElementById('active-point-source');
  const outTm3X = document.getElementById('out-tm3-x');
  const outTm3Y = document.getElementById('out-tm3-y');
  const btnCopyX = document.getElementById('btn-copy-x');
  const btnCopyY = document.getElementById('btn-copy-y');
  const btnCopyXY = document.getElementById('btn-copy-xy');

  const outNlp10000 = document.getElementById('out-nlp-10000');
  const outNlp2500 = document.getElementById('out-nlp-2500');
  const outNlp1000 = document.getElementById('out-nlp-1000');
  const outNlp500 = document.getElementById('out-nlp-500');

  // Outputs: 3x3 Matrix
  const matrixContainer = document.getElementById('nlp-matrix-grid');

  // SQL Attribute Filter Inputs (now inside Panel 4!)
  const nibInput = document.getElementById('calc-nib');
  const namaInput = document.getElementById('calc-nama');
  const luasInput = document.getElementById('calc-luas');
  const tolInput = document.getElementById('calc-tolerance');
  const upperNameCheckbox = document.getElementById('calc-upper-name');
  const numericNibCheckbox = document.getElementById('calc-numeric-nib');
  const clearAttrBtn = document.getElementById('btn-clear-attr');
  const sqlListContainer = document.getElementById('sql-output-list');

  let state = {
    lat: null,
    lon: null,
    sourceLabel: '',
    selectedBlokLabel: '',
    tm3: null,
    nlp: null,
    matrix: [],
  };

  function renderDictionaryOptions(filterText = '') {
    const items = getDictionary();
    const q = filterText.trim();
    const filtered = q
      ? items.filter((i) =>
          matchesAllTokens(`${i.namaBlok} ${i.desa} ${i.catatan}`, q)
        )
      : items;

    const currentVal = blokSelect.value;
    blokSelect.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = filtered.length
      ? `-- Pilih dari Kamus Blok (${filtered.length} lokasi) --`
      : '-- Tidak ada blok yang cocok --';
    blokSelect.appendChild(placeholder);

    for (const item of filtered) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = `${item.namaBlok} — Desa ${item.desa}`;
      blokSelect.appendChild(opt);
    }

    if (filtered.some((i) => i.id === currentVal)) {
      blokSelect.value = currentVal;
    }

    return filtered;
  }

  function setCoordinate(
    lat,
    lon,
    {
      panMap = true,
      syncInput = true,
      blokLabel = '',
      sourceLabel = 'Titik dipilih',
      exactTm3 = null,
    } = {}
  ) {
    state.lat = lat;
    state.lon = lon;
    state.selectedBlokLabel = blokLabel;
    state.sourceLabel = sourceLabel;

    if (pointSourceEl) {
      pointSourceEl.textContent = sourceLabel;
    }

    if (syncInput) {
      coordInput.value = formatLatLon(lat, lon);
    }

    const bounds = checkGeographicBounds(lat, lon);
    if (bounds.warning) {
      boundsWarning.textContent = bounds.warning;
      boundsWarning.hidden = false;
    } else {
      boundsWarning.hidden = true;
    }

    const tm3 = exactTm3 || wgs84ToTm3(lat, lon);
    const nlp = calculateNlp(tm3.x, tm3.y);
    const matrix = buildNeighborMatrix(tm3.x, tm3.y);

    state.tm3 = tm3;
    state.nlp = nlp;
    state.matrix = matrix;

    renderTm3AndNlp();
    renderMatrix();
    renderSql();
    mapView.setPoint(lat, lon, matrix, { pan: panMap });
  }

  function renderTm3AndNlp() {
    if (!state.tm3 || !state.nlp) return;

    outTm3X.textContent = state.tm3.x.toFixed(2);
    outTm3Y.textContent = state.tm3.y.toFixed(2);

    outNlp10000.textContent = state.nlp.s10000;
    outNlp2500.textContent = state.nlp.s2500;
    outNlp1000.textContent = state.nlp.s1000;
    outNlp500.textContent = state.nlp.s500;
  }

  function renderMatrix() {
    if (!matrixContainer) return;
    matrixContainer.innerHTML = state.matrix
      .map((cell) => {
        const centerClass = cell.isCenter ? ' is-center' : '';
        return `
          <button
            type="button"
            class="matrix-cell${centerClass}"
            data-copy-value="${escapeHtml(cell.code)}"
            data-copy-label="NLP ${escapeHtml(cell.label)}"
            title="Klik untuk menyalin ${escapeHtml(cell.code)} (${escapeHtml(cell.label)})"
          >
            <span class="matrix-dir">${escapeHtml(cell.dir)}</span>
            <span class="matrix-code">${escapeHtml(cell.code)}</span>
          </button>
        `;
      })
      .join('');
  }

  function renderSql() {
    if (!sqlListContainer) return;
    const settings = getSettings();

    const queries = buildArcGisQueries({
      nib: nibInput.value,
      nama: namaInput.value,
      area: luasInput.value,
      tolerancePct: tolInput.value,
      nlpCode: state.nlp ? state.nlp.s1000 : '',
      neighborCodes: state.matrix.map((c) => c.code),
      caseInsensitiveName: upperNameCheckbox.checked,
      numericNib: numericNibCheckbox.checked,
      fields: settings.fields,
    });

    const cards = [];

    if (queries.combined && [queries.nib, queries.nama, queries.area].filter(Boolean).length >= 2) {
      cards.push({
        title: 'Query Gabungan (Atribut Terisi)',
        hint: 'Gabungan NIB / Nama / Luas siap tempel ke Select by Attributes',
        sql: queries.combined,
        highlight: true,
      });
    }

    cards.push({
      title: numericNibCheckbox.checked
        ? 'Filter NIB (Mode Angka / Join Excel)'
        : 'Filter NIB (Mode Teks / Shapefile)',
      hint: queries.nib
        ? numericNibCheckbox.checked
          ? 'Cocok untuk kolom NIB bertipe Angka pada hasil Join Excel'
          : 'Penghapusan nol depan otomatis untuk kolom NIB bertipe Teks'
        : 'Isi kolom NIB di atas untuk membuat ekspresi SQL',
      sql: queries.nib,
    });

    cards.push({
      title: 'Filter Nama Pemilik',
      hint: queries.nama
        ? upperNameCheckbox.checked
          ? 'UPPER() aktif — aman terhadap huruf besar/kecil di Shapefile'
          : 'Tanda petik tunggal otomatis di-escape untuk ArcMap'
        : 'Ketik 1 kata kunci nama pemilik di atas (mis. NGASIPAN)',
      sql: queries.nama,
    });

    cards.push({
      title: 'Filter Rentang Luas',
      hint: queries.areaRange
        ? `Rentang ±${queries.areaRange.tolerance}% (${queries.areaRange.min.toFixed(2)} – ${queries.areaRange.max.toFixed(2)} m²)`
        : 'Isi kolom Luas Tanah (m²) di atas',
      sql: queries.area,
    });

    cards.push({
      title: 'Filter Kode NLP (Lembar Utama 1:1.000)',
      hint: 'Saring bidang pada lembar peta pusat',
      sql: queries.nlp,
    });

    cards.push({
      title: 'Filter Matriks 3×3 NLP (9 Lembar 1:1.000)',
      hint: 'Saring lembar pusat beserta 8 tetangga sekaligus',
      sql: queries.nlpMatrix,
    });

    sqlListContainer.innerHTML = cards
      .map((card) => {
        const disabledAttr = card.sql ? '' : 'disabled';
        const highlightClass = card.highlight ? ' is-highlight' : '';
        const codeText = card.sql || '—';
        return `
          <div class="sql-card${highlightClass}">
            <div class="sql-card-head">
              <div>
                <div class="sql-card-title">${escapeHtml(card.title)}</div>
                <div class="sql-card-hint">${escapeHtml(card.hint)}</div>
              </div>
              <button
                type="button"
                class="btn btn-sm btn-copy"
                data-copy-value="${escapeHtml(card.sql)}"
                data-copy-label="${escapeHtml(card.title)}"
                ${disabledAttr}
              >Salin SQL</button>
            </div>
            <pre class="sql-code"><code>${escapeHtml(codeText)}</code></pre>
          </div>
        `;
      })
      .join('');
  }

  // --- Kamus Blok Search & Select ---

  blokSearchInput?.addEventListener('input', () => {
    const matches = renderDictionaryOptions(blokSearchInput.value);
    if (blokSearchInput.value.trim() && matches.length === 1) {
      const only = matches[0];
      blokSelect.value = only.id;
      coordFeedback.hidden = true;
      setCoordinate(only.lat, only.lon, {
        panMap: true,
        syncInput: true,
        blokLabel: `${only.namaBlok}, Desa ${only.desa}`,
        sourceLabel: `Kamus Blok: ${only.namaBlok} (Desa ${only.desa})`,
      });
    }
  });

  blokSearchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const matches = renderDictionaryOptions(blokSearchInput.value);
      if (matches.length > 0) {
        const first = matches[0];
        blokSelect.value = first.id;
        coordFeedback.hidden = true;
        setCoordinate(first.lat, first.lon, {
          panMap: true,
          syncInput: true,
          blokLabel: `${first.namaBlok}, Desa ${first.desa}`,
          sourceLabel: `Kamus Blok: ${first.namaBlok} (Desa ${first.desa})`,
        });
      }
    }
  });

  blokSelect?.addEventListener('change', () => {
    const id = blokSelect.value;
    if (!id) return;
    const item = getDictionary().find((i) => i.id === id);
    if (!item) return;

    coordFeedback.hidden = true;
    setCoordinate(item.lat, item.lon, {
      panMap: true,
      syncInput: true,
      blokLabel: `${item.namaBlok}, Desa ${item.desa}`,
      sourceLabel: `Kamus Blok: ${item.namaBlok} (Desa ${item.desa})`,
    });
  });

  // --- Coordinate Input (Non-intrusive validation: instant on paste/Enter, error only on blur/Enter) ---

  function commitCoordinateInput({ showErrors = true, panMap = true } = {}) {
    const raw = coordInput.value;
    if (!raw.trim()) {
      coordFeedback.hidden = true;
      return;
    }

    const parsed = parseCoordinateInput(raw);
    if (!parsed.ok) {
      if (showErrors) {
        coordFeedback.textContent = parsed.error;
        coordFeedback.dataset.type = 'error';
        coordFeedback.hidden = false;
      }
      return;
    }

    if (parsed.swapped) {
      coordFeedback.textContent =
        'Urutan Lon, Lat terdeteksi terbalik dan otomatis dikoreksi ke Lat, Lon.';
      coordFeedback.dataset.type = 'info';
      coordFeedback.hidden = false;
    } else {
      coordFeedback.hidden = true;
    }

    blokSelect.value = '';
    setCoordinate(parsed.lat, parsed.lon, {
      panMap,
      syncInput: showErrors,
      blokLabel: '',
      sourceLabel: 'Tempel Koordinat Google Maps',
    });
  }

  coordInput?.addEventListener('paste', () => {
    setTimeout(() => commitCoordinateInput({ showErrors: true, panMap: true }), 0);
  });

  coordInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitCoordinateInput({ showErrors: true, panMap: true });
    }
  });

  coordInput?.addEventListener('input', () => {
    // Clear previous error while typing; only apply quietly if valid pair already complete
    if (coordFeedback.dataset.type === 'error') {
      coordFeedback.hidden = true;
    }
  });

  coordInput?.addEventListener('blur', () => {
    commitCoordinateInput({ showErrors: true, panMap: true });
  });

  // --- SQL Filter Inputs ---

  for (const el of [nibInput, namaInput, luasInput, tolInput]) {
    el?.addEventListener('input', renderSql);
  }

  upperNameCheckbox?.addEventListener('change', () => {
    const current = getSettings();
    onSaveSettings({ ...current, caseInsensitiveName: upperNameCheckbox.checked });
    renderSql();
  });

  numericNibCheckbox?.addEventListener('change', () => {
    const current = getSettings();
    onSaveSettings({ ...current, numericNib: numericNibCheckbox.checked });
    renderSql();
  });

  clearAttrBtn?.addEventListener('click', () => {
    nibInput.value = '';
    namaInput.value = '';
    luasInput.value = '';
    tolInput.value = '5';
    renderSql();
    showToast('Filter SQL dibersihkan.', 'info');
  });

  // --- Map Layer & Overlay Toggles ---

  btnLayerSat?.addEventListener('click', () => {
    mapView.setBaseLayer('satellite');
    btnLayerSat.classList.add('is-active');
    btnLayerOsm?.classList.remove('is-active');
  });

  btnLayerOsm?.addEventListener('click', () => {
    mapView.setBaseLayer('osm');
    btnLayerOsm.classList.add('is-active');
    btnLayerSat?.classList.remove('is-active');
  });

  gridOverlayCheckbox?.addEventListener('change', () => {
    mapView.setGridVisible(gridOverlayCheckbox.checked);
    const current = getSettings();
    onSaveSettings({ ...current, showGridOverlay: gridOverlayCheckbox.checked });
  });

  parcelOverlayCheckbox?.addEventListener('change', () => {
    mapView.setParcelsVisible(parcelOverlayCheckbox.checked);
    const current = getSettings();
    onSaveSettings({ ...current, showParcelOverlay: parcelOverlayCheckbox.checked });
  });

  villageBoundsCheckbox?.addEventListener('change', () => {
    const visible = Boolean(villageBoundsCheckbox.checked);
    mapView.setVillageBoundsVisible(visible);
    const current = getSettings();
    onSaveSettings({ ...current, showVillageBounds: visible });
  });

  function handleNetworkToggleChange() {
    const roads = Boolean(roadsOverlayCheckbox?.checked);
    const waterways = Boolean(waterOverlayCheckbox?.checked);
    const railways = Boolean(railsOverlayCheckbox?.checked);

    mapView.setBaseNetworkVisibility({ roads, waterways, railways });
    const current = getSettings();
    onSaveSettings({
      ...current,
      showRoads: roads,
      showWaterways: waterways,
      showRailways: railways,
    });
  }

  for (const cb of [roadsOverlayCheckbox, waterOverlayCheckbox, railsOverlayCheckbox]) {
    cb?.addEventListener('change', handleNetworkToggleChange);
  }

  // --- Copy Handlers ---

  btnCopyX?.addEventListener('click', () => {
    if (state.tm3) copyText(state.tm3.x.toFixed(2), 'Koordinat X');
  });
  btnCopyY?.addEventListener('click', () => {
    if (state.tm3) copyText(state.tm3.y.toFixed(2), 'Koordinat Y');
  });
  btnCopyXY?.addEventListener('click', () => {
    if (state.tm3) copyText(`${state.tm3.x.toFixed(2)}, ${state.tm3.y.toFixed(2)}`, 'Koordinat X, Y');
  });

  document.getElementById('tab-calculator')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-copy-value], [data-copy-target]');
    if (!btn || btn.disabled) return;

    if (btn.dataset.copyTarget) {
      const targetEl = document.getElementById(btn.dataset.copyTarget);
      if (targetEl) {
        copyText(targetEl.textContent.trim(), btn.dataset.copyLabel || 'Kode NLP');
      }
      return;
    }

    if (btn.dataset.copyValue) {
      copyText(btn.dataset.copyValue, btn.dataset.copyLabel || 'Nilai');
    }
  });

  // --- Quick Handoff ---

  btnSaveToDict?.addEventListener('click', () => {
    if (state.lat === null || state.lon === null) {
      showToast('Pilih titik lokasi terlebih dahulu.', 'warn');
      return;
    }
    onQuickSaveToDictionary({ lat: state.lat, lon: state.lon });
  });

  btnSendToPending?.addEventListener('click', () => {
    const noteParts = [];
    if (state.nlp) noteParts.push(`NLP: ${state.nlp.s1000}`);
    if (namaInput.value.trim()) noteParts.push(`Pemilik: ${namaInput.value.trim()}`);
    const nbText = getNeighborSummary?.() || '';
    if (nbText) noteParts.push(nbText);
    onQuickSendToPending({
      nib: nibInput.value.trim(),
      blok: state.selectedBlokLabel || state.sourceLabel || '',
      luas: luasInput.value.trim(),
      keterangan: noteParts.join(' | '),
    });
  });

  return {
    init() {
      const settings = getSettings();
      upperNameCheckbox.checked = Boolean(settings.caseInsensitiveName);
      numericNibCheckbox.checked = Boolean(settings.numericNib);
      gridOverlayCheckbox.checked = settings.showGridOverlay !== false;
      if (parcelOverlayCheckbox) {
        parcelOverlayCheckbox.checked = settings.showParcelOverlay !== false;
        mapView.setParcelsVisible(parcelOverlayCheckbox.checked);
      }
      if (villageBoundsCheckbox) {
        villageBoundsCheckbox.checked = settings.showVillageBounds !== false;
        mapView.setVillageBoundsVisible(villageBoundsCheckbox.checked);
      }
      if (roadsOverlayCheckbox) roadsOverlayCheckbox.checked = Boolean(settings.showRoads);
      if (waterOverlayCheckbox) waterOverlayCheckbox.checked = Boolean(settings.showWaterways);
      if (railsOverlayCheckbox) railsOverlayCheckbox.checked = Boolean(settings.showRailways);
      mapView.setGridVisible(gridOverlayCheckbox.checked);
      mapView.setBaseNetworkVisibility({
        roads: Boolean(settings.showRoads),
        waterways: Boolean(settings.showWaterways),
        railways: Boolean(settings.showRailways),
      });

      renderDictionaryOptions();

      const dict = getDictionary();
      if (dict.length > 0) {
        blokSelect.value = dict[0].id;
        setCoordinate(dict[0].lat, dict[0].lon, {
          panMap: true,
          syncInput: true,
          blokLabel: `${dict[0].namaBlok}, Desa ${dict[0].desa}`,
          sourceLabel: `Kamus Blok: ${dict[0].namaBlok} (Desa ${dict[0].desa})`,
        });
      }
    },

    selectFromMap(lat, lon) {
      coordFeedback.hidden = true;
      blokSelect.value = '';
      setCoordinate(lat, lon, {
        panMap: false,
        syncInput: true,
        blokLabel: '',
        sourceLabel: 'Klik Peta Interaktif',
      });
    },

    selectNeighborTarget({ lat, lon, tm3X, tm3Y, sourceLabel }) {
      coordFeedback.hidden = true;
      blokSelect.value = '';
      setCoordinate(lat, lon, {
        panMap: false,
        syncInput: true,
        blokLabel: '',
        sourceLabel,
        exactTm3: { x: tm3X, y: tm3Y },
      });
    },

    selectMappedParcel(parcel, { panMap = false } = {}) {
      coordFeedback.hidden = true;
      blokSelect.value = '';

      if (parcel.nib) nibInput.value = parcel.nib;
      if (parcel.nama) namaInput.value = parcel.nama.split(';')[0].trim();
      const numLuas = parseFloat(String(parcel.luas).replace(',', '.'));
      if (Number.isFinite(numLuas) && numLuas > 0) {
        luasInput.value = String(numLuas);
      }

      const ownerTag = parcel.nama ? ` (${parcel.nama})` : '';
      setCoordinate(parcel.lat, parcel.lon, {
        panMap,
        syncInput: true,
        blokLabel: parcel.desa ? `Desa ${parcel.desa}` : '',
        sourceLabel: `Poligon SHP — NIB ${parcel.nib || 'Tanpa NIB'}${ownerTag}`,
        exactTm3: { x: parcel.tm3X, y: parcel.tm3Y },
      });
    },

    fillFromUnmappedRecord(record) {
      nibInput.value = record.nib || '';
      if (record.nama) namaInput.value = record.nama.split(';')[0].trim();
      const numLuas = parseFloat(String(record.luas).replace(',', '.'));
      if (Number.isFinite(numLuas) && numLuas > 0) {
        luasInput.value = String(numLuas);
      }
      renderSql();
      const idLabel = record.nib
        ? `NIB ${record.nib}`
        : record.nomorHak
          ? `No. Hak ${record.nomorHak}`
          : record.suratUkur
            ? `SU ${record.suratUkur}`
            : 'Berkas ini';
      showToast(
        `${idLabel} belum terpetakan di SHP. Atribut diisikan ke SQL & Filter Luas.`,
        'info'
      );
    },

    loadBlokItem(item) {
      renderDictionaryOptions(blokSearchInput.value);
      blokSelect.value = item.id;
      coordFeedback.hidden = true;
      setCoordinate(item.lat, item.lon, {
        panMap: true,
        syncInput: true,
        blokLabel: `${item.namaBlok}, Desa ${item.desa}`,
        sourceLabel: `Kamus Blok: ${item.namaBlok} (Desa ${item.desa})`,
      });
    },

    refreshDictionary() {
      renderDictionaryOptions(blokSearchInput.value);
    },

    refreshSettings() {
      const settings = getSettings();
      upperNameCheckbox.checked = Boolean(settings.caseInsensitiveName);
      numericNibCheckbox.checked = Boolean(settings.numericNib);
      renderSql();
    },

    getActiveTm3() {
      return state.tm3 ? { tm3X: state.tm3.x, tm3Y: state.tm3.y } : null;
    },
  };
}
