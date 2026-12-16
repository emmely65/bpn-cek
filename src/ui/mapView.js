/**
 * Leaflet interactive map controller:
 * - Esri Satellite & OpenStreetMap base layers with offline detection
 * - High-performance Canvas renderer for thousands of village SHP polygons
 * - Parcel click inspection (shows geometric area even on blank/orphan polygons)
 * - Highlight modes: Single Parcel, Neighbor Boundaries, Sequential NIB Chain, & Area Candidates
 * - Exact 3x3 NLP 1:1.000 grid overlay (500m x 500m)
 */

import { getHydroRailForPoint } from '../core/baseNetworkService.js';
import { tm3ToWgs84, wgs84ToTm3 } from '../core/projection.js';
import { DEFAULT_MAP_VIEW } from '../data/seedData.js';
import { escapeHtml } from './clipboard.js';

export function createMapView({
  containerId,
  statusElId,
  onPickCoordinate,
  onSelectParcel,
}) {
  const container = document.getElementById(containerId);
  const statusEl = document.getElementById(statusElId);

  if (!container || typeof window.L === 'undefined') {
    if (statusEl) {
      statusEl.textContent = 'Peta tidak tersedia (Leaflet gagal dimuat). Kalkulator tetap berjalan penuh.';
      statusEl.hidden = false;
    }
    return {
      setPoint() { },
      setGridVisible() { },
      setParcels() { },
      clearParcels() { },
      highlightParcel() { },
      highlightNeighbors() { },
      highlightSequentialNibs() { },
      highlightAreaCandidates() { },
      clearSpecialHighlights() { },
      setSketchOverlay() { },
      clearSketchOverlay() { },
      setBaseNetworkVisibility() { },
      setVillageBoundsVisible() { },
      setParcelsVisible() { },
      setLayerVisibility() { },
      setBaseLayer() { },
      invalidateSize() { },
    };
  }

  const L = window.L;

  const map = L.map(container, {
    center: [DEFAULT_MAP_VIEW.lat, DEFAULT_MAP_VIEW.lon],
    zoom: DEFAULT_MAP_VIEW.zoom,
    zoomControl: true,
    attributionControl: true,
    preferCanvas: true,
    wheelDebounceTime: 40,
    wheelPxPerZoomLevel: 90,
  });

  // Lean canvas padding (0.15 vs 0.4) cuts offscreen pixel fill area by ~55%
  const canvasRenderer = L.canvas({ padding: 0.15, tolerance: 2 });

  const tilePerfOpts = {
    maxZoom: 20,
    maxNativeZoom: 19,
    updateWhenZooming: false,
    updateWhenIdle: true,
    keepBuffer: 4,
  };

  const satelliteLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      ...tilePerfOpts,
      attribution: 'Esri World Imagery',
    }
  );

  const osmLayer = L.tileLayer(
    'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    {
      ...tilePerfOpts,
      attribution: '&copy; OpenStreetMap',
    }
  );

  let activeLayerName = 'satellite';
  let tileErrorCount = 0;
  let showGrid = true;
  let showParcels = true;
  let lastMatrix = null;
  let activeLatLon = { lat: DEFAULT_MAP_VIEW.lat, lon: DEFAULT_MAP_VIEW.lon };
  let sketchOverlayLayer = null;
  let sketchOverlayConfig = null;

  function updateOfflineBanner(isOffline) {
    if (!statusEl) return;
    if (isOffline) {
      statusEl.textContent =
        'Mode Offline — Citra satelit butuh internet, namun layer SHP Desa, Grid NLP, Kamus Blok, dan SQL tetap berfungsi 100%.';
      statusEl.hidden = false;
    } else {
      statusEl.hidden = true;
    }
  }

  function attachTileListeners(layer) {
    layer.on('tileerror', () => {
      tileErrorCount += 1;
      if (tileErrorCount >= 3 || !navigator.onLine) {
        updateOfflineBanner(true);
      }
    });
    layer.on('tileload', () => {
      tileErrorCount = 0;
      updateOfflineBanner(false);
    });
  }

  attachTileListeners(satelliteLayer);
  attachTileListeners(osmLayer);
  satelliteLayer.addTo(map);

  window.addEventListener('offline', () => updateOfflineBanner(true));
  window.addEventListener('online', () => {
    tileErrorCount = 0;
    updateOfflineBanner(false);
  });
  if (!navigator.onLine) {
    updateOfflineBanner(true);
  }

  // Dedicated Esri Transportation transparent reference tiles (instant, zero rate-limit)
  const esriRoadsTileLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
    {
      ...tilePerfOpts,
      opacity: 0.92,
      interactive: false,
    }
  );

  // Hybrid semi-transparent OSM reference fallback when Overpass servers are busy/rate-limited
  const osmHybridFallbackLayer = L.tileLayer(
    'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    {
      ...tilePerfOpts,
      opacity: 0.42,
      interactive: false,
    }
  );

  // Layer stack: Base Parcels -> Village Bounds -> Waterways/Railways -> Sleuth -> Highlight -> 3x3 Grid -> Crosshair
  const parcelLayerGroup = L.layerGroup().addTo(map);
  const villageBoundsGroup = L.layerGroup();
  const waterNetworkGroup = L.layerGroup();
  const railNetworkGroup = L.layerGroup();
  const sleuthLayerGroup = L.layerGroup().addTo(map);
  const highlightLayerGroup = L.layerGroup().addTo(map);
  const gridLayerGroup = L.layerGroup().addTo(map);

  let villageBoundsLoaded = false;
  let villageBoundsLoading = false;

  async function ensureVillageBoundsLoaded() {
    if (villageBoundsLoaded || villageBoundsLoading) return;
    villageBoundsLoading = true;
    try {
      const res = await fetch('./src/data/kedungtubanDesaBounds.json');
      if (!res.ok) return;
      const geojson = await res.json();
      const features = Array.isArray(geojson?.features) ? geojson.features : [];

      for (const feat of features) {
        const geom = feat.geometry;
        if (!geom) continue;

        // Convert GeoJSON [lon, lat] rings to Leaflet [lat, lon]
        const polyList =
          geom.type === 'Polygon'
            ? [geom.coordinates]
            : geom.type === 'MultiPolygon'
              ? geom.coordinates
              : [];

        for (const rings of polyList) {
          const latLonRings = rings.map((ring) => ring.map(([lon, lat]) => [lat, lon]));

          // Dark casing underneath for crisp contrast on bright roofs & dark fields
          L.polygon(latLonRings, {
            renderer: canvasRenderer,
            smoothFactor: 1.5,
            color: '#18181b',
            weight: 3.6,
            opacity: 0.62,
            fill: false,
            interactive: false,
          }).addTo(villageBoundsGroup);

          // Standard dash-dot rose administrative boundary line
          L.polygon(latLonRings, {
            renderer: canvasRenderer,
            smoothFactor: 1.5,
            color: '#fb7185',
            weight: 2.0,
            dashArray: '10 5 2 5',
            opacity: 0.96,
            fill: false,
            interactive: false,
          }).addTo(villageBoundsGroup);
        }

        const desaName = feat.properties?.desa;
        const center = feat.properties?.center;
        if (desaName && center && Number.isFinite(center.lat) && Number.isFinite(center.lon)) {
          const labelIcon = L.divIcon({
            className: 'map-village-label',
            html: `<span>DESA ${escapeHtml(desaName.toUpperCase())}</span>`,
            iconSize: [120, 18],
            iconAnchor: [60, 9],
          });
          L.marker([center.lat, center.lon], {
            icon: labelIcon,
            interactive: false,
          }).addTo(villageBoundsGroup);
        }
      }

      villageBoundsLoaded = true;
    } catch {
      // Fail silently if JSON is unavailable
    } finally {
      villageBoundsLoading = false;
    }
  }

  const netState = {
    roads: false,
    waterways: false,
    railways: false,
    renderedSectors: new Set(),
    usingHybridFallback: false,
  };
  const netStatusEl = document.getElementById('map-net-status');

  function setNetStatus(text) {
    if (!netStatusEl) return;
    netStatusEl.textContent = text;
    netStatusEl.hidden = !text;
  }

  function renderSectorVectorLines(data) {
    for (const w of data.waterways) {
      const isMajor = w.t === 'major';
      L.polyline(w.c, {
        renderer: canvasRenderer,
        color: '#083344',
        weight: isMajor ? 4.4 : 3.0,
        opacity: 0.7,
        interactive: false,
      }).addTo(waterNetworkGroup);

      L.polyline(w.c, {
        renderer: canvasRenderer,
        color: '#38bdf8',
        weight: isMajor ? 2.4 : 1.5,
        opacity: 0.95,
        interactive: false,
      }).addTo(waterNetworkGroup);
    }

    for (const rl of data.railways) {
      L.polyline(rl.c, {
        renderer: canvasRenderer,
        color: '#18181b',
        weight: 4.5,
        opacity: 0.95,
        interactive: false,
      }).addTo(railNetworkGroup);

      L.polyline(rl.c, {
        renderer: canvasRenderer,
        color: rl.t === 'active' ? '#ffffff' : '#fde047',
        weight: 2.3,
        dashArray: '6 6',
        opacity: 0.96,
        interactive: false,
      }).addTo(railNetworkGroup);
    }
  }

  function syncHybridFallbackVisibility() {
    const needHydroOrRail = netState.waterways || netState.railways;
    if (needHydroOrRail && netState.usingHybridFallback && activeLayerName === 'satellite') {
      if (!map.hasLayer(osmHybridFallbackLayer)) {
        osmHybridFallbackLayer.addTo(map);
      }
    } else if (map.hasLayer(osmHybridFallbackLayer)) {
      map.removeLayer(osmHybridFallbackLayer);
    }
  }

  async function ensureNetworkForLocation(lat, lon) {
    if (!netState.waterways && !netState.railways) {
      netState.usingHybridFallback = false;
      syncHybridFallbackVisibility();
      setNetStatus('');
      return;
    }

    try {
      setNetStatus('Memuat Sungai / Rel...');
      const res = await getHydroRailForPoint(lat, lon);
      if (!netState.renderedSectors.has(res.sectorKey)) {
        netState.renderedSectors.add(res.sectorKey);
        renderSectorVectorLines(res);
      }
      netState.usingHybridFallback = false;
      syncHybridFallbackVisibility();
      setNetStatus('');
    } catch {
      // Seamless fallback: overlay semi-transparent OSM reference tiles so rivers & PJKA rails still show
      netState.usingHybridFallback = true;
      syncHybridFallbackVisibility();
      setNetStatus('Mode peta hibrida aktif');
    }
  }

  let allParcels = [];
  const hiddenLayerIds = new Set();
  const visibleParcelLayers = new Map();
  let lastGridCenterCode = '';
  let viewportRafId = null;

  function syncVisibleParcels() {
    if (!showParcels || allParcels.length === 0) return;

    const padded = map.getBounds().pad(0.25);
    const vSouth = padded.getSouth();
    const vNorth = padded.getNorth();
    const vWest = padded.getWest();
    const vEast = padded.getEast();

    const neededIds = new Set();

    for (let i = 0; i < allParcels.length; i += 1) {
      const parcel = allParcels[i];
      if (parcel.layerId && hiddenLayerIds.has(parcel.layerId)) {
        continue;
      }
      const b = parcel.bbox;
      if (b) {
        if (b[2] < vSouth || b[0] > vNorth || b[3] < vWest || b[1] > vEast) {
          continue;
        }
      }
      neededIds.add(parcel.id);

      if (!visibleParcelLayers.has(parcel.id)) {
        const isOverlay = Boolean(parcel.isOverlayLayer);
        const isOrphan = parcel.isUnjoined;
        const style = isOverlay
          ? {
              color: '#10b981',
              weight: 2.1,
              fillColor: '#34d399',
              fillOpacity: 0.26,
            }
          : {
              color: isOrphan ? '#fde047' : '#38bdf8',
              weight: isOrphan ? 1.35 : 1.05,
              fillColor: isOrphan ? '#facc15' : '#0284c7',
              fillOpacity: isOrphan ? 0.18 : 0.12,
            };

        const layer = L.polygon(parcel.latLonRings, {
          renderer: canvasRenderer,
          smoothFactor: 1.5,
          ...style,
        });

        layer.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          drawHighlightedParcel(parcel, { openPopup: true, zoom: false });
          onSelectParcel?.(parcel);
        });

        layer.addTo(parcelLayerGroup);
        visibleParcelLayers.set(parcel.id, layer);
      }
    }

    for (const [id, layer] of visibleParcelLayers.entries()) {
      if (!neededIds.has(id)) {
        parcelLayerGroup.removeLayer(layer);
        visibleParcelLayers.delete(id);
      }
    }
  }

  function scheduleViewportSync() {
    if (viewportRafId !== null) return;
    viewportRafId = requestAnimationFrame(() => {
      viewportRafId = null;
      syncVisibleParcels();
    });
  }

  let moveTimer = null;
  map.on('moveend', () => {
    scheduleViewportSync();
    if (!netState.waterways && !netState.railways) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      const c = map.getCenter();
      ensureNetworkForLocation(c.lat, c.lng);
    }, 420);
  });

  const pinIcon = L.divIcon({
    className: 'map-crosshair-icon',
    html: `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <circle cx="14" cy="14" r="10" fill="rgba(15, 92, 122, 0.22)" stroke="#ffffff" stroke-width="2"/>
      <circle cx="14" cy="14" r="4" fill="#dc2626" stroke="#ffffff" stroke-width="1.5"/>
      <line x1="14" y1="1" x2="14" y2="7" stroke="#ffffff" stroke-width="2"/>
      <line x1="14" y1="21" x2="14" y2="27" stroke="#ffffff" stroke-width="2"/>
      <line x1="1" y1="14" x2="7" y2="14" stroke="#ffffff" stroke-width="2"/>
      <line x1="21" y1="14" x2="27" y2="14" stroke="#ffffff" stroke-width="2"/>
    </svg>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });

  const marker = L.marker([DEFAULT_MAP_VIEW.lat, DEFAULT_MAP_VIEW.lon], {
    icon: pinIcon,
  }).addTo(map);

  function buildParcelPopupHtml(parcel) {
    const rows = [];
    rows.push(
      `<div><strong>NIB:</strong> <span class="mono">${escapeHtml(
        parcel.nib || 'Kosong / Belum Ber-NIB'
      )}</span></div>`
    );
    if (parcel.sourceLayerName) {
      const tag = parcel.isOverlayLayer
        ? ` <span style="color:#0f6a4e;font-weight:700;">(Digitasi Baru)</span>`
        : '';
      rows.push(`<div><strong>Sumber:</strong> ${escapeHtml(parcel.sourceLayerName)}${tag}</div>`);
    }
    if (parcel.isUnjoined) {
      rows.push(
        `<div><strong>Status:</strong> <span style="color:#b45309;font-weight:700;">Poligon Belum Ter-join XLS</span></div>`
      );
    }
    if (parcel.pemilikPertama || parcel.pemilikAkhir) {
      rows.push(
        `<div><strong>Pemilik Pertama:</strong> ${escapeHtml(parcel.pemilikPertama || '—')}</div>`
      );
      rows.push(
        `<div><strong>Pemilik Akhir:</strong> ${escapeHtml(parcel.pemilikAkhir || '—')}</div>`
      );
    } else if (parcel.nama) {
      rows.push(`<div><strong>Pemilik:</strong> ${escapeHtml(parcel.nama)}</div>`);
    }
    if (parcel.nomorHak) {
      rows.push(`<div><strong>Hak/Produk:</strong> <span class="mono">${escapeHtml(parcel.nomorHak)}</span></div>`);
    }
    if (parcel.suratUkur) {
      rows.push(`<div><strong>SU:</strong> <span class="mono">${escapeHtml(parcel.suratUkur)}</span></div>`);
    }
    if (parcel.textAreaM2 > 0) {
      rows.push(`<div><strong>Luas Tertulis:</strong> <span class="mono">${escapeHtml(parcel.luas)} m²</span></div>`);
    }
    if (parcel.geomAreaM2 > 0) {
      rows.push(`<div><strong>Luas Gambar Peta:</strong> <span class="mono">${parcel.geomAreaM2.toFixed(1)} m²</span></div>`);
    }
    if (parcel.kw) {
      rows.push(`<div><strong>KW:</strong> ${escapeHtml(parcel.kw)}</div>`);
    }
    return `<div class="parcel-popup">${rows.join('')}</div>`;
  }

  function renderGridOverlay(matrix, { force = false } = {}) {
    if (!showGrid || !Array.isArray(matrix) || matrix.length === 0) {
      gridLayerGroup.clearLayers();
      lastGridCenterCode = '';
      return;
    }

    const centerCell = matrix.find((c) => c.isCenter);
    const centerCode = centerCell ? centerCell.code : '';
    if (!force && centerCode && centerCode === lastGridCenterCode) {
      return;
    }

    gridLayerGroup.clearLayers();
    lastGridCenterCode = centerCode;

    for (const cell of matrix) {
      const { minX, minY, maxX, maxY } = cell.bounds;
      const sw = tm3ToWgs84(minX, minY);
      const nw = tm3ToWgs84(minX, maxY);
      const ne = tm3ToWgs84(maxX, maxY);
      const se = tm3ToWgs84(maxX, minY);

      const polygon = L.polygon(
        [
          [sw.lat, sw.lon],
          [nw.lat, nw.lon],
          [ne.lat, ne.lon],
          [se.lat, se.lon],
        ],
        {
          renderer: canvasRenderer,
          color: cell.isCenter ? '#f59e0b' : '#e2e8f0',
          weight: cell.isCenter ? 2.2 : 1.15,
          dashArray: cell.isCenter ? null : '4 4',
          fillColor: cell.isCenter ? '#f59e0b' : '#0f172a',
          fillOpacity: cell.isCenter ? 0.08 : 0.02,
          interactive: false,
        }
      );

      polygon.addTo(gridLayerGroup);

      const center = tm3ToWgs84((minX + maxX) / 2, (minY + maxY) / 2);
      const labelIcon = L.divIcon({
        className: `map-grid-label ${cell.isCenter ? 'is-center' : ''}`,
        html: `<span>${cell.code.split('-').slice(-2).join('-')}</span>`,
        iconSize: [54, 18],
        iconAnchor: [27, 9],
      });
      L.marker([center.lat, center.lon], {
        icon: labelIcon,
        interactive: false,
      }).addTo(gridLayerGroup);
    }
  }

  function drawHighlightedParcel(parcel, { openPopup = true, zoom = false } = {}) {
    highlightLayerGroup.clearLayers();
    if (!parcel || !parcel.latLonRings) return;

    const poly = L.polygon(parcel.latLonRings, {
      renderer: canvasRenderer,
      color: '#06b6d4',
      weight: 3,
      fillColor: '#22d3ee',
      fillOpacity: 0.34,
      interactive: false,
    }).addTo(highlightLayerGroup);

    if (zoom) {
      const bounds = poly.getBounds();
      if (bounds.isValid()) {
        map.fitBounds(bounds, { maxZoom: 19, padding: [48, 48] });
      }
    }

    if (openPopup) {
      L.popup({ closeButton: true, autoPan: false })
        .setLatLng([parcel.lat, parcel.lon])
        .setContent(buildParcelPopupHtml(parcel))
        .openOn(map);
    }
  }

  map.on('click', (e) => {
    highlightLayerGroup.clearLayers();
    const lat = Number(e.latlng.lat.toFixed(6));
    const lon = Number(e.latlng.lng.toFixed(6));
    onPickCoordinate(lat, lon);
  });

  function renderSketchOverlay() {
    if (sketchOverlayLayer) {
      map.removeLayer(sketchOverlayLayer);
      sketchOverlayLayer = null;
    }
    if (!sketchOverlayConfig) return;

    const { dataUrl, imgWidth, imgHeight, widthMeters, rotationDeg, opacity } = sketchOverlayConfig;
    const centerTm3 = wgs84ToTm3(activeLatLon.lat, activeLatLon.lon);
    const half = Math.max(20, widthMeters / 2);

    const sw = tm3ToWgs84(centerTm3.x - half, centerTm3.y - half);
    const ne = tm3ToWgs84(centerTm3.x + half, centerTm3.y + half);

    let boxW = 1000;
    let boxH = 1000;
    if (imgWidth >= imgHeight) {
      boxH = Math.round((1000 * imgHeight) / Math.max(1, imgWidth));
    } else {
      boxW = Math.round((1000 * imgWidth) / Math.max(1, imgHeight));
    }
    const offsetX = Math.round((1000 - boxW) / 2);
    const offsetY = Math.round((1000 - boxH) / 2);

    const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svgEl.setAttribute('viewBox', '0 0 1000 1000');

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('transform', `rotate(${rotationDeg} 500 500)`);

    const imgEl = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    imgEl.setAttribute('href', dataUrl);
    imgEl.setAttribute('x', String(offsetX));
    imgEl.setAttribute('y', String(offsetY));
    imgEl.setAttribute('width', String(boxW));
    imgEl.setAttribute('height', String(boxH));

    g.appendChild(imgEl);
    svgEl.appendChild(g);

    sketchOverlayLayer = L.svgOverlay(
      svgEl,
      [
        [sw.lat, sw.lon],
        [ne.lat, ne.lon],
      ],
      {
        opacity,
        interactive: false,
      }
    ).addTo(map);
  }

  return {
    setPoint(lat, lon, matrix, { pan = true } = {}) {
      activeLatLon = { lat, lon };
      lastMatrix = matrix;
      marker.setLatLng([lat, lon]);
      if (pan) {
        const targetZoom = Math.max(map.getZoom(), 16);
        map.setView([lat, lon], targetZoom, { animate: true });
      }
      renderGridOverlay(matrix);
      if (sketchOverlayConfig) {
        renderSketchOverlay();
      }
      ensureNetworkForLocation(lat, lon);
    },

    setGridVisible(visible) {
      showGrid = Boolean(visible);
      renderGridOverlay(lastMatrix, { force: true });
    },

    setParcels(parcels, bounds, { fitBounds = true } = {}) {
      parcelLayerGroup.clearLayers();
      visibleParcelLayers.clear();
      sleuthLayerGroup.clearLayers();
      highlightLayerGroup.clearLayers();
      allParcels = Array.isArray(parcels) ? parcels : [];

      if (!showParcels) {
        map.removeLayer(parcelLayerGroup);
      } else if (!map.hasLayer(parcelLayerGroup)) {
        parcelLayerGroup.addTo(map);
      }

      if (fitBounds && bounds) {
        map.fitBounds(bounds, { padding: [24, 24], maxZoom: 17 });
      }
      scheduleViewportSync();
    },

    clearParcels() {
      allParcels = [];
      hiddenLayerIds.clear();
      visibleParcelLayers.clear();
      parcelLayerGroup.clearLayers();
      sleuthLayerGroup.clearLayers();
      highlightLayerGroup.clearLayers();
      map.closePopup();
    },

    highlightParcel(parcel, { zoom = true } = {}) {
      drawHighlightedParcel(parcel, { openPopup: true, zoom });
    },

    highlightNeighbors(members, { zoom = true } = {}) {
      highlightLayerGroup.clearLayers();
      map.closePopup();
      if (!Array.isArray(members) || members.length === 0) return;

      const groupBounds = L.latLngBounds([]);

      for (const item of members) {
        const { dir, parcel } = item;
        if (!parcel?.latLonRings) continue;

        const poly = L.polygon(parcel.latLonRings, {
          renderer: canvasRenderer,
          color: '#d97706',
          weight: 2.8,
          fillColor: '#f59e0b',
          fillOpacity: 0.34,
          interactive: false,
        }).addTo(highlightLayerGroup);

        groupBounds.extend(poly.getBounds());

        const shortOwner = (parcel.nama || parcel.nib || '').split(';')[0].trim().slice(0, 18);
        const badgeHtml = `<span>Batas ${escapeHtml(dir.short)}: ${escapeHtml(shortOwner || 'Persil')}</span>`;
        const tagIcon = L.divIcon({
          className: 'map-neighbor-tag',
          html: badgeHtml,
          iconSize: [130, 20],
          iconAnchor: [65, 10],
        });
        L.marker([parcel.lat, parcel.lon], {
          icon: tagIcon,
          interactive: false,
        }).addTo(highlightLayerGroup);
      }

      if (zoom && groupBounds.isValid()) {
        map.fitBounds(groupBounds, { maxZoom: 19, padding: [56, 56] });
      }
    },

    /**
     * Highlight sequential nearby NIB or Nomor Hak polygons in purple to reveal measurement sequence chain.
     */
    highlightSequentialNibs(seqItems, { zoom = true, labelPrefix = 'NIB' } = {}) {
      sleuthLayerGroup.clearLayers();
      map.closePopup();
      if (!Array.isArray(seqItems) || seqItems.length === 0) return;

      const groupBounds = L.latLngBounds([]);

      for (const item of seqItems) {
        const { parcel, diff, seqLabel } = item;
        if (!parcel?.latLonRings) continue;

        const poly = L.polygon(parcel.latLonRings, {
          renderer: canvasRenderer,
          color: '#9333ea',
          weight: 2.6,
          fillColor: '#a855f7',
          fillOpacity: 0.36,
        }).addTo(sleuthLayerGroup);

        poly.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          drawHighlightedParcel(parcel, { openPopup: true, zoom: false });
          onSelectParcel?.(parcel);
        });

        groupBounds.extend(poly.getBounds());

        const diffSign = diff > 0 ? `+${diff}` : String(diff);
        const codeText = seqLabel || parcel.nib || '—';
        const tagIcon = L.divIcon({
          className: 'map-seq-tag',
          html: `<span>${escapeHtml(labelPrefix)} ${escapeHtml(codeText)} (${diffSign})</span>`,
          iconSize: [112, 19],
          iconAnchor: [56, 9],
        });
        L.marker([parcel.lat, parcel.lon], {
          icon: tagIcon,
          interactive: false,
        }).addTo(sleuthLayerGroup);
      }

      if (zoom && groupBounds.isValid()) {
        map.fitBounds(groupBounds, { maxZoom: 18, padding: [48, 48] });
      }
    },

    /**
     * Highlight area-matched candidate polygons in bright lime-green with geometric area labels.
     */
    highlightAreaCandidates(areaItems, { zoom = true } = {}) {
      sleuthLayerGroup.clearLayers();
      map.closePopup();
      if (!Array.isArray(areaItems) || areaItems.length === 0) return;

      const groupBounds = L.latLngBounds([]);

      for (const item of areaItems) {
        const { parcel, effectiveArea } = item;
        if (!parcel?.latLonRings) continue;

        const poly = L.polygon(parcel.latLonRings, {
          renderer: canvasRenderer,
          color: '#16a34a',
          weight: 3,
          fillColor: '#22c55e',
          fillOpacity: 0.4,
        }).addTo(sleuthLayerGroup);

        poly.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          drawHighlightedParcel(parcel, { openPopup: true, zoom: false });
          onSelectParcel?.(parcel);
        });

        groupBounds.extend(poly.getBounds());

        const tagIcon = L.divIcon({
          className: 'map-area-tag',
          html: `<span>${Math.round(effectiveArea)} m²</span>`,
          iconSize: [68, 19],
          iconAnchor: [34, 9],
        });
        L.marker([parcel.lat, parcel.lon], {
          icon: tagIcon,
          interactive: false,
        }).addTo(sleuthLayerGroup);
      }

      if (zoom && groupBounds.isValid()) {
        map.fitBounds(groupBounds, { maxZoom: 18, padding: [48, 48] });
      }
    },

    clearSpecialHighlights() {
      sleuthLayerGroup.clearLayers();
      highlightLayerGroup.clearLayers();
      map.closePopup();
    },

    setSketchOverlay(config) {
      sketchOverlayConfig = config;
      renderSketchOverlay();
    },

    clearSketchOverlay() {
      sketchOverlayConfig = null;
      if (sketchOverlayLayer) {
        map.removeLayer(sketchOverlayLayer);
        sketchOverlayLayer = null;
      }
    },

    setBaseNetworkVisibility({ roads, waterways, railways }) {
      netState.roads = Boolean(roads);
      netState.waterways = Boolean(waterways);
      netState.railways = Boolean(railways);

      if (netState.roads) {
        if (!map.hasLayer(esriRoadsTileLayer)) esriRoadsTileLayer.addTo(map);
      } else {
        map.removeLayer(esriRoadsTileLayer);
      }

      if (netState.waterways) {
        if (!map.hasLayer(waterNetworkGroup)) waterNetworkGroup.addTo(map);
      } else {
        map.removeLayer(waterNetworkGroup);
      }

      if (netState.railways) {
        if (!map.hasLayer(railNetworkGroup)) railNetworkGroup.addTo(map);
      } else {
        map.removeLayer(railNetworkGroup);
      }

      syncHybridFallbackVisibility();
      const c = map.getCenter();
      ensureNetworkForLocation(c.lat, c.lng);
    },

    setVillageBoundsVisible(visible) {
      if (visible) {
        if (!map.hasLayer(villageBoundsGroup)) villageBoundsGroup.addTo(map);
        ensureVillageBoundsLoaded();
      } else {
        map.removeLayer(villageBoundsGroup);
      }
    },

    setParcelsVisible(visible) {
      showParcels = Boolean(visible);
      if (showParcels) {
        if (!map.hasLayer(parcelLayerGroup)) parcelLayerGroup.addTo(map);
        scheduleViewportSync();
      } else {
        map.removeLayer(parcelLayerGroup);
        sleuthLayerGroup.clearLayers();
        highlightLayerGroup.clearLayers();
      }
    },

    setLayerVisibility(layerId, visible) {
      if (!layerId) return;
      if (visible) hiddenLayerIds.delete(layerId);
      else hiddenLayerIds.add(layerId);
      scheduleViewportSync();
    },

    setBaseLayer(name) {
      if (name === activeLayerName) return;
      if (name === 'osm') {
        map.removeLayer(satelliteLayer);
        osmLayer.addTo(map);
      } else {
        map.removeLayer(osmLayer);
        satelliteLayer.addTo(map);
      }
      activeLayerName = name;
      syncHybridFallbackVisibility();
    },

    invalidateSize() {
      setTimeout(() => map.invalidateSize(), 60);
    },
  };
}
