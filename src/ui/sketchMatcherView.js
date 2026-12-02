/**
 * Interactive Gambar Ukur (Surat Ukur sketch) controller:
 * 1. Loads a local photo of a physical Surat Ukur / Gambar Ukur (100% offline in memory)
 * 2. Lets the user click the corners of the target parcel (3+ points) to compute its shape descriptor
 * 3. Extracts dark ink lines onto a transparent layer (removing fibrous paper background)
 *    for direct geographic overlay on the satellite map
 */

import { descriptorFromCanvasPoints } from '../core/shapeMatcher.js';
import { showToast } from './clipboard.js';

const MAX_INK_DIM = 1000;

/**
 * Convert a photo of paper Surat Ukur into a transparent high-contrast ink PNG DataURL.
 * Removes cream/grey paper background & fibers while turning dark ink into crisp warm ivory-gold
 * so lines and neighbor names remain legible over dark green satellite imagery.
 *
 * @param {HTMLImageElement} img
 * @returns {{ dataUrl: string, width: number, height: number }}
 */
function buildTransparentInkOverlay(img) {
  const scale = Math.min(1, MAX_INK_DIM / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, width, height);

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const pixelCount = width * height;

  // Estimate paper background luminance using coarse histogram sampling
  const hist = new Uint32Array(256);
  const stride = Math.max(1, Math.floor(pixelCount / 12000));
  let sampled = 0;

  for (let i = 0; i < pixelCount; i += stride) {
    const idx = i * 4;
    const lum = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
    hist[lum] += 1;
    sampled += 1;
  }

  // 70th percentile luminance represents clean paper brightness
  let accum = 0;
  let paperLum = 200;
  const targetRank = sampled * 0.7;
  for (let b = 0; b < 256; b += 1) {
    accum += hist[b];
    if (accum >= targetRank) {
      paperLum = b;
      break;
    }
  }

  // Cutoff below paperLum separates ink strokes from paper grain/shadows
  const cutoff = Math.max(65, paperLum * 0.76);
  const invRange = 1 / Math.max(1, cutoff);

  for (let p = 0; p < data.length; p += 4) {
    const lum = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    if (lum >= cutoff) {
      data[p + 3] = 0;
    } else {
      const strength = Math.min(1, (cutoff - lum) * invRange * 1.45);
      // Warm luminous cream-gold ink (#FEF08A) for high contrast on both Satellite & OSM
      data[p] = 254;
      data[p + 1] = 240;
      data[p + 2] = 138;
      data[p + 3] = Math.round(strength * 255);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return {
    dataUrl: offscreen.toDataURL('image/png'),
    width,
    height,
  };
}

export function createSketchMatcherView({ mapView, onShapeChanged }) {
  const fileInput = document.getElementById('sketch-file-input');
  const btnPickImage = document.getElementById('btn-pick-sketch');
  const btnRemoveImage = document.getElementById('btn-remove-sketch');

  const workspace = document.getElementById('sketch-workspace');
  const canvas = document.getElementById('sketch-canvas');
  const statusEl = document.getElementById('sketch-status');
  const btnResetPts = document.getElementById('btn-sketch-reset-pts');
  const btnToggleOverlay = document.getElementById('btn-sketch-overlay');

  const overlayControls = document.getElementById('sketch-overlay-controls');
  const sizeSlider = document.getElementById('sketch-size-slider');
  const rotSlider = document.getElementById('sketch-rot-slider');
  const opacitySlider = document.getElementById('sketch-opacity-slider');
  const sizeValEl = document.getElementById('sketch-size-val');
  const rotValEl = document.getElementById('sketch-rot-val');

  let loadedImg = null;
  let inkOverlay = null;
  let points = [];
  let overlayActive = false;

  function updateStatusText() {
    if (!statusEl) return;
    if (points.length === 0) {
      statusEl.textContent = 'Klik sudut-sudut bidang pada gambar untuk mencocokkan bentuk';
    } else if (points.length < 3) {
      statusEl.textContent = `${points.length} titik ditandai (minimal 3 sudut)`;
    } else {
      statusEl.textContent = `${points.length} sudut ditandai · Bentuk aktif`;
    }
  }

  function redrawCanvas() {
    if (!canvas || !loadedImg) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(loadedImg, 0, 0, canvas.width, canvas.height);

    if (points.length === 0) return;

    // Draw traced polygon
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i += 1) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    if (points.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(217, 93, 36, 0.20)';
      ctx.fill();
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#d95d24';
    ctx.stroke();

    // Draw numbered corner markers
    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i];
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#0f6a4e';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), pt.x, pt.y);
    }
    ctx.restore();
  }

  function syncOverlayToMap() {
    if (!overlayActive || !inkOverlay) {
      mapView.clearSketchOverlay();
      return;
    }
    const widthMeters = Number(sizeSlider?.value) || 200;
    const rotationDeg = Number(rotSlider?.value) || 0;
    const opacity = (Number(opacitySlider?.value) || 85) / 100;

    if (sizeValEl) sizeValEl.textContent = `${widthMeters}m`;
    if (rotValEl) rotValEl.textContent = `${rotationDeg}°`;

    mapView.setSketchOverlay({
      dataUrl: inkOverlay.dataUrl,
      imgWidth: inkOverlay.width,
      imgHeight: inkOverlay.height,
      widthMeters,
      rotationDeg,
      opacity,
    });
  }

  function notifyShapeChange() {
    const desc = points.length >= 3 ? descriptorFromCanvasPoints(points) : null;
    onShapeChanged?.(desc);
  }

  function loadImageFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      showToast('Pilih berkas gambar (.jpg / .png).', 'warn');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        loadedImg = img;
        inkOverlay = null;
        points = [];

        // Fit canvas cleanly within panel width (~460px internal resolution)
        const targetW = 480;
        const scale = targetW / Math.max(1, img.naturalWidth);
        canvas.width = targetW;
        canvas.height = Math.max(160, Math.min(540, Math.round(img.naturalHeight * scale)));

        workspace.hidden = false;
        btnRemoveImage.hidden = false;
        updateStatusText();
        redrawCanvas();
        notifyShapeChange();

        if (overlayActive) {
          inkOverlay = buildTransparentInkOverlay(loadedImg);
          syncOverlayToMap();
        }
        showToast('Gambar Ukur dimuat. Klik sudut-sudut bidang pada gambar.', 'success');
      };
      img.onerror = () => {
        showToast('Gagal memuat berkas gambar.', 'warn');
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  btnPickImage?.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput?.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) loadImageFile(f);
  });

  canvas?.addEventListener('click', (e) => {
    if (!loadedImg) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (e.clientX - rect.left) * scaleX;
    const y = (e.clientY - rect.top) * scaleY;

    points.push({ x, y });
    updateStatusText();
    redrawCanvas();
    notifyShapeChange();
  });

  btnResetPts?.addEventListener('click', () => {
    points = [];
    updateStatusText();
    redrawCanvas();
    notifyShapeChange();
  });

  btnToggleOverlay?.addEventListener('click', () => {
    if (!loadedImg) return;
    overlayActive = !overlayActive;
    btnToggleOverlay.classList.toggle('btn-primary', overlayActive);
    btnToggleOverlay.textContent = overlayActive ? 'Tutup Overlay' : 'Overlay Peta';
    overlayControls.hidden = !overlayActive;

    if (overlayActive && !inkOverlay) {
      inkOverlay = buildTransparentInkOverlay(loadedImg);
    }
    syncOverlayToMap();
  });

  for (const slider of [sizeSlider, rotSlider, opacitySlider]) {
    slider?.addEventListener('input', syncOverlayToMap);
  }

  btnRemoveImage?.addEventListener('click', () => {
    loadedImg = null;
    inkOverlay = null;
    points = [];
    overlayActive = false;
    workspace.hidden = true;
    overlayControls.hidden = true;
    btnRemoveImage.hidden = true;
    btnToggleOverlay.classList.remove('btn-primary');
    btnToggleOverlay.textContent = 'Overlay Peta';
    mapView.clearSketchOverlay();
    notifyShapeChange();
    showToast('Gambar Ukur dihapus.', 'info');
  });

  return {
    getDescriptor: () => (points.length >= 3 ? descriptorFromCanvasPoints(points) : null),
  };
}
