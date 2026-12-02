/**
 * Log Berkas Tertunda (Pending KW4/KW5/KW6) CRUD + Excel CSV Export controller.
 */

import { exportPendingCsv } from '../data/io.js';
import { generateId, validatePendingEntry } from '../data/storage.js';
import { escapeHtml, showToast } from './clipboard.js';

export function createPendingView({ getPending, onSavePending }) {
  const form = document.getElementById('pending-form');
  const formTitle = document.getElementById('pending-form-title');
  const idInput = document.getElementById('pend-id');
  const noHakInput = document.getElementById('pend-nohak');
  const nibInput = document.getElementById('pend-nib');
  const blokInput = document.getElementById('pend-blok');
  const luasInput = document.getElementById('pend-luas');
  const warkahInput = document.getElementById('pend-warkah');
  const ketInput = document.getElementById('pend-ket');
  const submitBtn = document.getElementById('pend-submit-btn');
  const cancelBtn = document.getElementById('pend-cancel-btn');

  const searchInput = document.getElementById('pend-search');
  const tbody = document.getElementById('pending-table-body');
  const countBadge = document.getElementById('badge-pending-count');
  const btnExportCsv = document.getElementById('btn-pending-export-csv');

  function resetForm() {
    idInput.value = '';
    form.reset();
    formTitle.textContent = 'Catat Berkas Tertunda (KW4 / KW5 / KW6)';
    submitBtn.textContent = 'Simpan Log';
    cancelBtn.hidden = true;
  }

  function render() {
    const items = getPending();
    if (countBadge) countBadge.textContent = String(items.length);

    const q = (searchInput?.value || '').trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (i) =>
            i.nomorHak.toLowerCase().includes(q) ||
            i.nib.toLowerCase().includes(q) ||
            i.blok.toLowerCase().includes(q) ||
            i.nomorWarkah.toLowerCase().includes(q) ||
            i.keterangan.toLowerCase().includes(q)
        )
      : items;

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="empty-cell">Belum ada berkas tertunda tercatat.</td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (item) => `
        <tr>
          <td class="mono">${escapeHtml(item.nomorHak || '—')}</td>
          <td class="mono">${escapeHtml(item.nib || '—')}</td>
          <td>${escapeHtml(item.blok || '—')}</td>
          <td class="mono">${escapeHtml(item.luas ? `${item.luas} m²` : '—')}</td>
          <td class="mono">${escapeHtml(item.nomorWarkah || '—')}</td>
          <td class="text-muted">${escapeHtml(item.keterangan || '—')}</td>
          <td class="actions-cell">
            <button type="button" class="btn btn-sm" data-action="edit" data-id="${escapeHtml(item.id)}">Ubah</button>
            <button type="button" class="btn btn-sm btn-danger" data-action="delete" data-id="${escapeHtml(item.id)}">Hapus</button>
          </td>
        </tr>
      `
      )
      .join('');
  }

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const editingId = idInput.value.trim();
    const items = [...getPending()];
    const existing = editingId ? items.find((i) => i.id === editingId) : null;

    const validated = validatePendingEntry({
      id: editingId || generateId('pend'),
      nomorHak: noHakInput.value,
      nib: nibInput.value,
      blok: blokInput.value,
      luas: luasInput.value,
      nomorWarkah: warkahInput.value,
      keterangan: ketInput.value,
      createdAt: existing?.createdAt || new Date().toISOString(),
    });

    if (!validated) {
      showToast('Isi minimal salah satu dari Nomor Hak, NIB, atau Blok.', 'warn');
      return;
    }

    if (editingId) {
      const idx = items.findIndex((i) => i.id === editingId);
      if (idx !== -1) items[idx] = validated;
      showToast('Catatan berkas pending diperbarui.', 'success');
    } else {
      items.unshift(validated);
      showToast('Berkas tertunda berhasil dicatat.', 'success');
    }

    onSavePending(items);
    resetForm();
    render();
  });

  cancelBtn?.addEventListener('click', resetForm);
  searchInput?.addEventListener('input', render);

  tbody?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    const items = getPending();
    const target = items.find((i) => i.id === id);
    if (!target) return;

    if (action === 'edit') {
      idInput.value = target.id;
      noHakInput.value = target.nomorHak;
      nibInput.value = target.nib;
      blokInput.value = target.blok;
      luasInput.value = target.luas;
      warkahInput.value = target.nomorWarkah;
      ketInput.value = target.keterangan;
      formTitle.textContent = 'Ubah Catatan Berkas Tertunda';
      submitBtn.textContent = 'Simpan Perubahan';
      cancelBtn.hidden = false;
      noHakInput.focus();
      return;
    }

    if (action === 'delete') {
      if (!window.confirm('Hapus catatan berkas ini dari Log Pending?')) return;
      onSavePending(items.filter((i) => i.id !== id));
      if (idInput.value === id) resetForm();
      render();
      showToast('Catatan berkas dihapus.', 'info');
    }
  });

  btnExportCsv?.addEventListener('click', () => {
    const items = getPending();
    if (items.length === 0) {
      showToast('Belum ada data berkas tertunda untuk diunduh.', 'warn');
      return;
    }
    exportPendingCsv(items);
    showToast('Rekap berkas tertunda diunduh (CSV/Excel).', 'success');
  });

  return {
    render,
    prefill({ nib = '', blok = '', luas = '', keterangan = '' }) {
      resetForm();
      nibInput.value = nib;
      blokInput.value = blok;
      luasInput.value = luas;
      ketInput.value = keterangan;
      noHakInput.focus();
    },
  };
}
