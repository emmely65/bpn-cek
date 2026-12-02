/**
 * Clipboard helper with safe fallback for non-HTTPS (http://localhost / file://)
 * plus a lightweight non-intrusive toast notifier.
 */

let toastTimer = null;

export function showToast(message, type = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;

  el.textContent = message;
  el.dataset.type = type;
  el.classList.add('is-visible');

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-visible');
  }, 2400);
}

/**
 * Copy plain text to clipboard with execCommand fallback.
 * @param {string} text
 * @param {string} [label]
 * @returns {Promise<boolean>}
 */
export async function copyText(text, label = 'Teks') {
  if (!text) {
    showToast('Tidak ada nilai untuk disalin.', 'warn');
    return false;
  }

  let copied = false;

  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (!copied) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    document.body.removeChild(textarea);
  }

  if (copied) {
    showToast(`${label} disalin ke clipboard.`, 'success');
  } else {
    showToast('Gagal menyalin otomatis. Silakan salin manual.', 'warn');
  }

  return copied;
}

/**
 * Escape HTML special characters for safe template rendering.
 * @param {unknown} str
 * @returns {string}
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
