/**
 * Settings dialog controller for ArcGIS shapefile / joined Excel column names
 * and default query preferences.
 */

import { DEFAULT_FIELD_CONFIG } from '../core/queryBuilder.js';
import { showToast } from './clipboard.js';

export function createSettingsModal({ getSettings, onSaveSettings }) {
  const dialog = document.getElementById('settings-dialog');
  const openBtn = document.getElementById('btn-open-settings');
  const closeBtn = document.getElementById('btn-close-settings');
  const resetBtn = document.getElementById('btn-reset-settings');
  const form = document.getElementById('settings-form');

  const inputNib = document.getElementById('cfg-field-nib');
  const inputNama = document.getElementById('cfg-field-nama');
  const inputNamaPertama = document.getElementById('cfg-field-nama-pertama');
  const inputArea = document.getElementById('cfg-field-area');
  const inputNlp = document.getElementById('cfg-field-nlp');
  const inputUpper = document.getElementById('cfg-upper-name');
  const inputNumericNib = document.getElementById('cfg-numeric-nib');

  function populate() {
    const s = getSettings();
    inputNib.value = s.fields.nib;
    inputNama.value = s.fields.nama;
    if (inputNamaPertama) inputNamaPertama.value = s.fields.namaPertama || '';
    inputArea.value = s.fields.area;
    inputNlp.value = s.fields.nlp;
    inputUpper.checked = Boolean(s.caseInsensitiveName);
    if (inputNumericNib) inputNumericNib.checked = Boolean(s.numericNib);
  }

  openBtn?.addEventListener('click', () => {
    populate();
    dialog?.showModal();
  });

  closeBtn?.addEventListener('click', () => {
    dialog?.close();
  });

  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  resetBtn?.addEventListener('click', () => {
    inputNib.value = DEFAULT_FIELD_CONFIG.nib;
    inputNama.value = DEFAULT_FIELD_CONFIG.nama;
    if (inputNamaPertama) inputNamaPertama.value = '';
    inputArea.value = DEFAULT_FIELD_CONFIG.area;
    inputNlp.value = DEFAULT_FIELD_CONFIG.nlp;
    inputUpper.checked = true;
    if (inputNumericNib) inputNumericNib.checked = false;
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const current = getSettings();
    const next = {
      ...current,
      fields: {
        nib: inputNib.value.trim() || DEFAULT_FIELD_CONFIG.nib,
        nama: inputNama.value.trim() || DEFAULT_FIELD_CONFIG.nama,
        namaPertama: inputNamaPertama ? inputNamaPertama.value.trim() : '',
        area: inputArea.value.trim() || DEFAULT_FIELD_CONFIG.area,
        nlp: inputNlp.value.trim() || DEFAULT_FIELD_CONFIG.nlp,
      },
      caseInsensitiveName: inputUpper.checked,
      numericNib: Boolean(inputNumericNib?.checked),
    };
    onSaveSettings(next);
    dialog?.close();
    showToast('Pengaturan kolom ArcGIS disimpan.', 'success');
  });
}
