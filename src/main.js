/**
 * Application bootstrap and cross-module state wiring.
 */

import {
  loadDictionary,
  loadPending,
  loadSettings,
  saveDictionary,
  savePending,
  saveSettings,
} from './data/storage.js';
import { createCalculatorView } from './ui/calculatorView.js';
import { createDictionaryView } from './ui/dictionaryView.js';
import { createMapView } from './ui/mapView.js';
import { createNeighborTableView } from './ui/neighborTableView.js';
import { createParcelLayerView } from './ui/parcelLayerView.js';
import { createPendingView } from './ui/pendingView.js';
import { createSettingsModal } from './ui/settingsModal.js';
import { createSketchMatcherView } from './ui/sketchMatcherView.js';

function bootstrap() {
  let dictionary = loadDictionary();
  let pending = loadPending();
  let settings = loadSettings();

  const tabButtons = document.querySelectorAll('.tab-btn[data-tab]');
  const tabPanels = {
    calculator: document.getElementById('tab-calculator'),
    dictionary: document.getElementById('tab-dictionary'),
    pending: document.getElementById('tab-pending'),
  };

  let mapView = null;
  let calculatorView = null;
  let parcelLayerView = null;
  let sketchMatcherView = null;
  let neighborTableView = null;
  let dictionaryView = null;
  let pendingView = null;

  function switchTab(tabName) {
    for (const [name, panel] of Object.entries(tabPanels)) {
      if (panel) panel.hidden = name !== tabName;
    }
    for (const btn of tabButtons) {
      btn.classList.toggle('is-active', btn.dataset.tab === tabName);
    }
    if (tabName === 'calculator') {
      mapView?.invalidateSize();
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  mapView = createMapView({
    containerId: 'map-canvas',
    statusElId: 'map-offline-banner',
    onPickCoordinate(lat, lon) {
      calculatorView?.selectFromMap(lat, lon);
    },
    onSelectParcel(parcel) {
      calculatorView?.selectMappedParcel(parcel, { panMap: false });
    },
  });

  calculatorView = createCalculatorView({
    mapView,
    getDictionary: () => dictionary,
    getSettings: () => settings,
    getNeighborSummary: () => neighborTableView?.getSummaryText() || '',
    onSaveSettings(next) {
      settings = saveSettings(next);
      neighborTableView?.refresh();
    },
    onQuickSaveToDictionary(coords) {
      switchTab('dictionary');
      dictionaryView?.prefillCoordinate(coords);
    },
    onQuickSendToPending(payload) {
      switchTab('pending');
      pendingView?.prefill(payload);
    },
  });

  sketchMatcherView = createSketchMatcherView({
    mapView,
    onShapeChanged() {
      parcelLayerView?.rerunAreaIfActive();
    },
  });

  parcelLayerView = createParcelLayerView({
    mapView,
    getActiveTm3: () => calculatorView?.getActiveTm3() || null,
    getSketchDescriptor: () => sketchMatcherView?.getDescriptor() || null,
    onSelectMappedParcel(parcel) {
      calculatorView?.selectMappedParcel(parcel, { panMap: false });
    },
    onSelectUnmappedRecord(record) {
      calculatorView?.fillFromUnmappedRecord(record);
    },
    onJumpToPoint(target) {
      calculatorView?.selectNeighborTarget(target);
    },
    onLayerChanged() {
      neighborTableView?.refresh();
    },
  });

  neighborTableView = createNeighborTableView({
    mapView,
    getParcelIndex: () => parcelLayerView?.getParcelIndex() || null,
    getSettings: () => settings,
    onJumpToPoint(target) {
      calculatorView?.selectNeighborTarget(target);
    },
  });

  dictionaryView = createDictionaryView({
    getDictionary: () => dictionary,
    onSaveDictionary(next) {
      dictionary = saveDictionary(next);
      calculatorView?.refreshDictionary();
    },
    onUseBlok(item) {
      switchTab('calculator');
      calculatorView?.loadBlokItem(item);
    },
  });

  pendingView = createPendingView({
    getPending: () => pending,
    onSavePending(next) {
      pending = savePending(next);
    },
  });

  createSettingsModal({
    getSettings: () => settings,
    onSaveSettings(next) {
      settings = saveSettings(next);
      calculatorView?.refreshSettings();
      neighborTableView?.refresh();
    },
  });

  dictionaryView.render();
  pendingView.render();
  calculatorView.init();
}

document.addEventListener('DOMContentLoaded', bootstrap);
