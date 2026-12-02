/**
 * Kamus Blok Lokal CRUD + Import/Export (JSON/CSV) view controller
 * with multi-word tokenized search.
 */

import { parseCoordinateInput } from '../core/coordParser.js';
import { matchesAllTokens } from '../core/parcelIndex.js';
import {
  exportDictionaryCsv,
  exportDictionaryJson,
  parseImportedDictionary,
} from '../data/io.js';
import { generateId, resetDictionaryToSeed, validateDictionaryEntry } from '../data/storage.js';
import { escapeHtml, showToast } from './clipboard.js';

export function createDictionaryView({
  getDictionary,
  onSaveDictionary,
  onUseBlok,
}) {
  const form = document.getElementById('dict-form');
  const formTitle = document.getElementById('dict-form-title');
  const idInput = document.getElementById('dict-id');
  const desaInput = document.getElementById('dict-desa');
  const blokInput = document.getElementById('dict-blok');
  const latInput = document.getElementById('dict-lat');
  const lonInput = document.getElementById('dict-lon');
  const pasteInput = document.getElementById('dict-paste-coord');
  const noteInput = document.getElementById('dict-catatan');
  const submitBtn = document.getElementById('dict-submit-btn');
  const cancelBtn = document.getElementById('dict-cancel-btn');

  const searchInput = document.getElementById('dict-search');
  const tbody = document.getElementById('dict-table-body');
  const countBadge = document.getElementById('badge-dict-count');

  const btnExportJson = document.getElementById('btn-dict-export-json');
  const btnExportCsv = document.getElementById('btn-dict-export-csv');
  const btnImport = document.getElementById('btn-dict-import');
  const importFileInput = document.getElementById('dict-import-file');
  const btnResetSeed = document.getElementById('btn-dict-reset-seed');

  function resetForm() {
    idInput.value = '';
    form.reset();
    formTitle.textContent = 'Tambah Titik Blok / Dukuh';
    submitBtn.textContent = 'Simpan Blok';
    cancelBtn.hidden = true;
  }

  function render() {
    const items = getDictionary();
    if (countBadge) countBadge.textContent = String(items.length);

    const q = (searchInput?.value || '').trim();
    const filtered = q
      ? items.filter((i) =>
          matchesAllTokens(`${i.namaBlok} ${i.desa} ${i.catatan}`, q)
        )
      : items;

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="empty-cell">Belum ada data blok yang cocok.</td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (item) => `
        <tr>
          <td><strong>${escapeHtml(item.desa)}</strong></td>
          <td>${escapeHtml(item.namaBlok)}</td>
          <td class="mono">${item.lat.toFixed(6)}, ${item.lon.toFixed(6)}</td>
          <td class="text-muted">${escapeHtml(item.catatan || '—')}</td>
          <td class="actions-cell">
            <button type="button" class="btn btn-sm btn-primary" data-action="use" data-id="${escapeHtml(item.id)}">Pakai</button>
            <button type="button" class="btn btn-sm" data-action="edit" data-id="${escapeHtml(item.id)}">Ubah</button>
            <button type="button" class="btn btn-sm btn-danger" data-action="delete" data-id="${escapeHtml(item.id)}">Hapus</button>
          </td>
        </tr>
      `
      )
      .join('');
  }

  pasteInput?.addEventListener('input', () => {
    const parsed = parseCoordinateInput(pasteInput.value);
    if (parsed.ok) {
      latInput.value = parsed.lat.toFixed(6);
      lonInput.value = parsed.lon.toFixed(6);
    }
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const editingId = idInput.value.trim();

    const validated = validateDictionaryEntry({
      id: editingId || generateId('blok'),
      desa: desaInput.value,
      namaBlok: blokInput.value,
      lat: latInput.value,
      lon: lonInput.value,
      catatan: noteInput.value,
    });

    if (!validated) {
      showToast('Periksa kembali Desa, Nama Blok, dan angka Latitude/Longitude.', 'warn');
      return;
    }

    const items = [...getDictionary()];
    if (editingId) {
      const idx = items.findIndex((i) => i.id === editingId);
      if (idx !== -1) items[idx] = validated;
      showToast(`Blok "${validated.namaBlok}" diperbarui.`, 'success');
    } else {
      items.unshift(validated);
      showToast(`Blok "${validated.namaBlok}" ditambahkan ke kamus.`, 'success');
    }

    onSaveDictionary(items);
    resetForm();
    render();
  });

  cancelBtn?.addEventListener('click', resetForm);
  searchInput?.addEventListener('input', render);

  tbody?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    const items = getDictionary();
    const target = items.find((i) => i.id === id);
    if (!target) return;

    if (action === 'use') {
      onUseBlok(target);
      return;
    }

    if (action === 'edit') {
      idInput.value = target.id;
      desaInput.value = target.desa;
      blokInput.value = target.namaBlok;
      latInput.value = target.lat.toFixed(6);
      lonInput.value = target.lon.toFixed(6);
      pasteInput.value = '';
      noteInput.value = target.catatan;
      formTitle.textContent = `Ubah Blok: ${target.namaBlok}`;
      submitBtn.textContent = 'Simpan Perubahan';
      cancelBtn.hidden = false;
      desaInput.focus();
      return;
    }

    if (action === 'delete') {
      if (!window.confirm(`Hapus "${target.namaBlok} (Desa ${target.desa})" dari Kamus Blok Lokal?`)) {
        return;
      }
      const next = items.filter((i) => i.id !== id);
      onSaveDictionary(next);
      if (idInput.value === id) resetForm();
      render();
      showToast('Entri blok dihapus.', 'info');
    }
  });

  btnExportJson?.addEventListener('click', () => {
    exportDictionaryJson(getDictionary());
    showToast('Kamus Blok diekspor ke JSON.', 'success');
  });

  btnExportCsv?.addEventListener('click', () => {
    exportDictionaryCsv(getDictionary());
    showToast('Kamus Blok diekspor ke CSV.', 'success');
  });

  btnImport?.addEventListener('click', () => {
    importFileInput.value = '';
    importFileInput.click();
  });

  importFileInput?.addEventListener('change', async () => {
    const file = importFileInput.files?.[0];
    if (!file) return;

    try {
      const content = await file.text();
      const { entries, skipped } = parseImportedDictionary(file.name, content);
      if (entries.length === 0) {
        showToast('Tidak ada data blok valid yang ditemukan dalam berkas.', 'warn');
        return;
      }

      const existing = [...getDictionary()];
      const existingKey = new Set(
        existing.map((i) => `${i.desa.toLowerCase()}::${i.namaBlok.toLowerCase()}`)
      );

      let added = 0;
      for (const entry of entries) {
        const key = `${entry.desa.toLowerCase()}::${entry.namaBlok.toLowerCase()}`;
        if (!existingKey.has(key)) {
          existing.push(entry);
          existingKey.add(key);
          added += 1;
        }
      }

      onSaveDictionary(existing);
      render();
      const skipMsg = skipped > 0 ? ` (${skipped} baris tidak valid dilewati)` : '';
      showToast(`Impor selesai: ${added} blok baru ditambahkan${skipMsg}.`, 'success');
    } catch (err) {
      showToast(err.message || 'Gagal membaca berkas impor.', 'warn');
    }
  });

  btnResetSeed?.addEventListener('click', () => {
    if (!window.confirm('Kembalikan Kamus Blok ke data awal (Desa Wado: Gempol & Sudung)? Data tambahan saat ini akan ditimpa.')) {
      return;
    }
    const seeded = resetDictionaryToSeed();
    onSaveDictionary(seeded);
    resetForm();
    render();
    showToast('Kamus Blok dikembalikan ke data acuan awal.', 'info');
  });

  return {
    render,
    prefillCoordinate({ lat, lon }) {
      resetForm();
      latInput.value = lat.toFixed(6);
      lonInput.value = lon.toFixed(6);
      desaInput.focus();
    },
  };
}
