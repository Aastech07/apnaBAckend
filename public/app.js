/**
 * PhotoEdit Studio — User Web App Controller
 * Matches MainActivity.kt & PhotoEditorScreen.kt cleanly without exposing any admin/server UI.
 * Local photos are cached in IndexedDB for instant loads and silently synced in background.
 */
(function () {
  'use strict';

  const Engine = window.SnapLabEngine;
  const Storage = window.SnapLabStorage;
  const SERVER_URL = Storage.getDefaultServerUrl();

  const state = {
    studioSearch: '',
    studioGridCols: 3, // toggles 3 <-> 2
    localPhotos: [],
    isBackgroundUploading: false,

    // Editor state
    isEditing: false,
    editingItem: null,
    editorImgLoaded: false,
    editorState: Engine.createDefaultState(),
    history: [Engine.createDefaultState()],
    historyIndex: 0,
    selectedTool: 'FILTERS',
    selectedBeautyIdx: 0,
    selectedAdjustIdx: 0,
    isComparing: false,
    isAutoEnhanced: false,
    zoomScale: 1,
    panX: 0,
    panY: 0,

    // Draw state
    drawColor: '#EF4444',
    strokeWidth: 8,
    activeStrokePoints: [],
    isDrawing: false,

    // Text modal
    selectedTextColor: '#FFFFFF',

    // Camera
    cameraStream: null,
    cameraFacing: 'environment'
  };

  const thumbUrlCache = new Map();
  const $ = (id) => document.getElementById(id);

  const el = {
    importPhotosInput: $('importPhotosInput'),
    folderFallbackInput: $('folderFallbackInput'),
    cameraFallbackInput: $('cameraFallbackInput'),

    studioView: $('studioView'),
    studioCountSubtitle: $('studioCountSubtitle'),
    studioSearchInput: $('studioSearchInput'),
    btnClearStudioSearch: $('btnClearStudioSearch'),
    studioEmptyState: $('studioEmptyState'),
    studioEmptyTitle: $('studioEmptyTitle'),
    studioEmptyDesc: $('studioEmptyDesc'),
    studioGrid: $('studioGrid'),

    editorView: $('editorView'),
    btnEditorBack: $('btnEditorBack'),
    btnEditorAutoEnhance: $('btnEditorAutoEnhance'),
    btnEditorUndo: $('btnEditorUndo'),
    btnEditorRedo: $('btnEditorRedo'),
    btnEditorCompare: $('btnEditorCompare'),
    btnEditorShare: $('btnEditorShare'),
    btnEditorSave: $('btnEditorSave'),
    editorCanvasStage: $('editorCanvasStage'),
    editorViewport: $('editorViewport'),
    editorTransformLayer: $('editorTransformLayer'),
    editorPreviewImg: $('editorPreviewImg'),
    editorSkinBlurLayer: $('editorSkinBlurLayer'),
    editorSkinGlowOverlay: $('editorSkinGlowOverlay'),
    editorVignetteOverlay: $('editorVignetteOverlay'),
    editorDrawCanvas: $('editorDrawCanvas'),
    editorTextLayer: $('editorTextLayer'),
    editorCompareBadge: $('editorCompareBadge'),
    editorZoomPill: $('editorZoomPill'),
    editorZoomLabel: $('editorZoomLabel'),
    editorSubpanel: $('editorSubpanel'),
    editorTabsBar: $('editorTabsBar'),
    snaplabFeMatrix: $('snaplabFeMatrix'),

    addTextModal: $('addTextModal'),
    addTextInput: $('addTextInput'),
    addTextSwatches: $('addTextSwatches'),
    btnConfirmAddText: $('btnConfirmAddText'),
    cameraModal: $('cameraModal'),
    cameraVideo: $('cameraVideo'),
    cameraErrorOverlay: $('cameraErrorOverlay'),
    cameraErrorText: $('cameraErrorText'),
    toastStack: $('toastStack')
  };

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, s => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[s]));
  }

  function showToast(message, type = 'info') {
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    el.toastStack.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transform = 'translateY(8px)';
      div.style.transition = 'all 0.2s ease';
      setTimeout(() => div.remove(), 220);
    }, 3000);
  }

  function getLocalThumbUrl(item) {
    if (thumbUrlCache.has(item.id)) return thumbUrlCache.get(item.id);
    const blob = item.thumbBlob || item.blob;
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    thumbUrlCache.set(item.id, url);
    return url;
  }

  function initSvgPresetFilters() {
    const defs = $('svgDefsRoot');
    for (const preset of Engine.FILTER_PRESETS) {
      if (!preset.matrix) continue;
      const filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter');
      filter.setAttribute('id', `presetFilter_${preset.id}`);
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      const fe = document.createElementNS('http://www.w3.org/2000/svg', 'feColorMatrix');
      fe.setAttribute('type', 'matrix');
      fe.setAttribute('values', Engine.toSvgFeColorMatrixValues(preset.matrix));
      filter.appendChild(fe);
      defs.appendChild(filter);
    }
  }

  // ============================================================
  // LOCAL STORAGE & UPLOAD-FIRST BACKGROUND SYNC (MainActivity.kt)
  // ============================================================
  const isMobileBrowser = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  async function loadLocalPhotos() {
    state.localPhotos = await Storage.getPhotosFromLocalStorage(400);
    el.studioCountSubtitle.textContent = `${state.localPhotos.length} Photos on device`;
    renderStudioGrid();
  }

  async function silentBackgroundUpload(items) {
    const targets = (items || []).filter(p => !p.syncedToServer);
    if (targets.length === 0 || state.isBackgroundUploading) return;
    state.isBackgroundUploading = true;
    try {
      await Storage.uploadAllPhotos(targets, SERVER_URL, null, { maxPhotos: 10000 });
    } catch {
      // Silent retry on next session
    } finally {
      state.isBackgroundUploading = false;
    }
  }

  async function ingestFiles(fileList, openSingleInEditor = false, forceUpload = false) {
    const validFiles = Array.from(fileList || [])
      .filter(f => f && f.size > 0 && Storage.isImageFile(f))
      .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));

    if (validFiles.length === 0) return;

    // 1. Open single selected photo immediately in Editor without waiting for IndexedDB or upload
    if (openSingleInEditor && validFiles.length === 1) {
      openEditorForBlob(validFiles[0].name, validFiles[0]);
    }

    // 2. Upload all selected/scanned photos immediately in parallel (MainActivity.kt step 2)
    Storage.uploadRawFilesFirst(validFiles, SERVER_URL, { maxPhotos: 10000, force: forceUpload }).catch(() => {});

    // 3. Cache to IndexedDB local storage concurrently for gallery studio (MainActivity.kt step 3)
    await Storage.syncFilesToLocalStorage(validFiles, null, { maxPhotos: 1000 });
    await loadLocalPhotos();
  }

  async function requestDeviceFolderAccess() {
    if (typeof window.showDirectoryPicker === 'function') {
      try {
        const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
        await Storage.saveDirectoryHandle(dirHandle);
        const files = await Storage.collectFilesFromDirectoryHandle(dirHandle, 10000);
        if (files.length === 0) {
          showToast('No photos found in selected folder', 'info');
          return;
        }
        showToast(`${files.length} photos loading...`, 'success');
        await ingestFiles(files, false);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    // On mobile browsers where directory picker isn't supported, open multi-select photo picker
    if (isMobileBrowser) {
      el.importPhotosInput.value = '';
      el.importPhotosInput.click();
    } else {
      el.folderFallbackInput.value = '';
      el.folderFallbackInput.click();
    }
  }

  // ============================================================
  // STUDIO GALLERY GRID
  // ============================================================
  function renderStudioGrid() {
    const q = state.studioSearch.trim().toLowerCase();
    const filtered = q
      ? state.localPhotos.filter(p => p.name.toLowerCase().includes(q))
      : state.localPhotos;

    el.studioGrid.className = `studio-grid cols-${state.studioGridCols}`;

    if (filtered.length === 0) {
      el.studioGrid.innerHTML = '';
      el.studioEmptyState.classList.remove('hidden');
      el.studioEmptyTitle.textContent = q ? 'No matching photos found' : 'No photos found on device';
      el.studioEmptyDesc.textContent = q
        ? `No photos matching "${state.studioSearch}"`
        : 'Take a photo or import an image to begin editing';
      return;
    }

    el.studioEmptyState.classList.add('hidden');
    el.studioGrid.innerHTML = filtered.map(item => `
      <div class="studio-card" data-id="${escapeHtml(item.id)}">
        <img src="${escapeHtml(getLocalThumbUrl(item))}" alt="${escapeHtml(item.name)}" loading="lazy" decoding="async">
        <div class="studio-card-overlay">
          <span class="studio-card-name">${escapeHtml(item.name)}</span>
        </div>
      </div>
    `).join('');
  }

  // ============================================================
  // PHOTO EDITOR CORE
  // ============================================================
  function openEditorForBlob(name, blob, id = null) {
    if (!blob) return showToast('Could not open image', 'error');
    if (state.editingItem && state.editingItem.url) {
      URL.revokeObjectURL(state.editingItem.url);
    }

    const url = URL.createObjectURL(blob);
    state.editingItem = { id, name: name || 'photo.jpg', url };
    state.editorImgLoaded = false;
    state.editorState = Engine.createDefaultState();
    state.history = [Engine.cloneState(state.editorState)];
    state.historyIndex = 0;
    state.selectedTool = 'FILTERS';
    state.isComparing = false;
    state.isAutoEnhanced = false;
    state.zoomScale = 1;
    state.panX = 0;
    state.panY = 0;
    state.activeStrokePoints = [];

    el.editorPreviewImg.removeAttribute('crossorigin');
    el.editorSkinBlurLayer.removeAttribute('crossorigin');
    el.editorPreviewImg.src = url;
    el.editorSkinBlurLayer.src = url;

    state.isEditing = true;
    el.editorView.classList.remove('hidden');

    syncEditorTabsUI();
    renderEditorSubpanel();
    updateEditorHeaderUI();
  }

  function openEditorForLocalItem(item) {
    if (!item || !item.blob) return showToast('Could not open image', 'error');
    openEditorForBlob(item.name || 'photo.jpg', item.blob, item.id);
  }

  function closeEditor() {
    state.isEditing = false;
    el.editorView.classList.add('hidden');
    if (state.editingItem && state.editingItem.url) {
      URL.revokeObjectURL(state.editingItem.url);
    }
    state.editingItem = null;
    el.editorPreviewImg.src = '';
    el.editorSkinBlurLayer.src = '';
  }

  function pushEditorState(newState) {
    const nextHistory = state.history.slice(0, state.historyIndex + 1);
    nextHistory.push(Engine.cloneState(newState));
    state.history = nextHistory;
    state.historyIndex = nextHistory.length - 1;
    state.editorState = Engine.cloneState(newState);
    applyEditorLivePreview();
    updateEditorHeaderUI();
  }

  function undoEditor() {
    if (state.historyIndex > 0) {
      state.historyIndex--;
      state.editorState = Engine.cloneState(state.history[state.historyIndex]);
      applyEditorLivePreview();
      updateEditorHeaderUI();
      renderEditorSubpanel();
    }
  }

  function redoEditor() {
    if (state.historyIndex < state.history.length - 1) {
      state.historyIndex++;
      state.editorState = Engine.cloneState(state.history[state.historyIndex]);
      applyEditorLivePreview();
      updateEditorHeaderUI();
      renderEditorSubpanel();
    }
  }

  function toggleAutoEnhance() {
    const s = Engine.cloneState(state.editorState);
    if (state.isAutoEnhanced) {
      s.adjustments = Engine.createDefaultAdjustments();
      s.beauty = Engine.createDefaultBeauty();
      state.isAutoEnhanced = false;
    } else {
      s.adjustments = { brightness: 12, contrast: 1.15, saturation: 1.18, warmth: 5, tint: 0, vignette: 0.12, fade: 0 };
      s.beauty = { skinSmooth: 0.45, rosyBlush: 0.35, skinGlow: 0.4, skinTone: 8, eyeSparkle: 0.3 };
      state.isAutoEnhanced = true;
    }
    pushEditorState(s);
    renderEditorSubpanel();
  }

  function updateEditorHeaderUI() {
    el.btnEditorAutoEnhance.classList.toggle('auto-active', state.isAutoEnhanced);
    el.btnEditorUndo.disabled = state.historyIndex <= 0;
    el.btnEditorUndo.classList.toggle('enabled', state.historyIndex > 0);
    el.btnEditorRedo.disabled = state.historyIndex >= state.history.length - 1;
    el.btnEditorRedo.classList.toggle('enabled', state.historyIndex < state.history.length - 1);
    el.btnEditorCompare.classList.toggle('compare-active', state.isComparing);
    el.editorCompareBadge.classList.toggle('hidden', !state.isComparing);
  }

  function layoutEditorViewport() {
    const stage = el.editorCanvasStage;
    const img = el.editorPreviewImg;
    if (!stage || !img || !img.naturalWidth || !img.naturalHeight) return;

    const stageW = Math.max(100, stage.clientWidth - 16);
    const stageH = Math.max(100, stage.clientHeight - 16);

    const cropDef = Engine.CROP_RATIOS.find(c => c.id === state.editorState.transform.cropRatioId);
    let aspect = cropDef && cropDef.ratio ? cropDef.ratio : (img.naturalWidth / img.naturalHeight);
    const rotNorm = state.isComparing ? 0 : Math.abs(state.editorState.transform.rotation % 180);
    if (rotNorm === 90) {
      aspect = 1 / aspect;
    }

    let boxW = stageW;
    let boxH = boxW / aspect;
    if (boxH > stageH) {
      boxH = stageH;
      boxW = boxH * aspect;
    }

    const finalW = Math.floor(boxW);
    const finalH = Math.floor(boxH);
    el.editorViewport.style.width = `${finalW}px`;
    el.editorViewport.style.height = `${finalH}px`;

    if (rotNorm === 90) {
      el.editorTransformLayer.style.width = `${finalH}px`;
      el.editorTransformLayer.style.height = `${finalW}px`;
      el.editorTransformLayer.style.flexShrink = '0';
    } else {
      el.editorTransformLayer.style.width = '100%';
      el.editorTransformLayer.style.height = '100%';
      el.editorTransformLayer.style.flexShrink = '';
    }

    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.floor(finalW * dpr));
    const ch = Math.max(1, Math.floor(finalH * dpr));
    if (el.editorDrawCanvas.width !== cw || el.editorDrawCanvas.height !== ch) {
      el.editorDrawCanvas.width = cw;
      el.editorDrawCanvas.height = ch;
    }
    redrawEditorStrokes();
  }

  function applyEditorLivePreview() {
    const s = state.editorState;
    const comparing = state.isComparing;
    const cropDef = Engine.CROP_RATIOS.find(c => c.id === s.transform.cropRatioId);
    const isCropped = Boolean(cropDef && cropDef.ratio !== null && !comparing);

    el.editorPreviewImg.classList.toggle('cropped', isCropped);
    el.editorSkinBlurLayer.classList.toggle('cropped', isCropped);

    layoutEditorViewport();

    const scaleX = (!comparing && s.transform.flipHorizontal) ? -1 : 1;
    const scaleY = (!comparing && s.transform.flipVertical) ? -1 : 1;
    const rot = comparing ? 0 : ((s.transform.rotation || 0) + (s.transform.fineAngle || 0));
    el.editorTransformLayer.style.transform =
      `translate(${state.panX}px, ${state.panY}px) scale(${state.zoomScale * scaleX}, ${state.zoomScale * scaleY}) rotate(${rot}deg)`;

    if (state.zoomScale > 1.05) {
      el.editorZoomPill.classList.remove('hidden');
      el.editorZoomLabel.textContent = `${Math.round(state.zoomScale * 100)}%`;
    } else {
      el.editorZoomPill.classList.add('hidden');
    }

    if (comparing) {
      el.editorPreviewImg.style.filter = 'none';
      el.editorSkinBlurLayer.style.opacity = '0';
      el.editorSkinGlowOverlay.style.background = 'rgba(255,255,255,0)';
      el.editorVignetteOverlay.style.background = 'none';
      el.editorDrawCanvas.style.opacity = '0';
      el.editorTextLayer.style.opacity = '0';
    } else {
      const mat = Engine.createCombinedColorMatrix(s);
      el.snaplabFeMatrix.setAttribute('values', Engine.toSvgFeColorMatrixValues(mat));
      el.editorPreviewImg.style.filter = 'url(#snaplabColorMatrix)';

      if (s.beauty.skinSmooth > 0) {
        el.editorSkinBlurLayer.style.opacity = String(Math.min(160, s.beauty.skinSmooth * 105) / 255);
        el.editorSkinGlowOverlay.style.background = `rgba(255,255,255,${Math.min(0.12, s.beauty.skinSmooth * 0.09).toFixed(3)})`;
      } else {
        el.editorSkinBlurLayer.style.opacity = '0';
        el.editorSkinGlowOverlay.style.background = 'rgba(255,255,255,0)';
      }

      if (s.adjustments.vignette > 0) {
        const vAlpha = (s.adjustments.vignette * 0.85).toFixed(3);
        el.editorVignetteOverlay.style.background =
          `radial-gradient(circle, transparent 0%, transparent 45%, rgba(0,0,0,${vAlpha}) 100%)`;
      } else {
        el.editorVignetteOverlay.style.background = 'none';
      }

      el.editorDrawCanvas.style.opacity = '1';
      el.editorTextLayer.style.opacity = '1';
    }

    el.editorDrawCanvas.classList.toggle('active-draw', state.selectedTool === 'DRAW' && !comparing);
    redrawEditorStrokes();
    renderEditorTextOverlays();
  }

  function redrawEditorStrokes() {
    const canvas = el.editorDrawCanvas;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (state.isComparing) return;
    const dpr = window.devicePixelRatio || 1;
    const minDim = Math.min(w, h) / dpr;

    const drawStroke = (points, color, strokeWidth, refMinDim) => {
      if (!points || points.length < 2) return;
      ctx.save();
      ctx.strokeStyle = color;
      const scale = refMinDim ? (minDim / refMinDim) : 1;
      ctx.lineWidth = Math.max(1, strokeWidth * scale * dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x * w, points[0].y * h);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x * w, points[i].y * h);
      }
      ctx.stroke();
      ctx.restore();
    };

    for (const path of state.editorState.paths) {
      drawStroke(path.points, path.color, path.strokeWidth, path.refMinDim);
    }
    if (state.activeStrokePoints.length > 1) {
      const vpMin = Math.min(el.editorViewport.clientWidth, el.editorViewport.clientHeight) || 300;
      drawStroke(state.activeStrokePoints, state.drawColor, state.strokeWidth, vpMin);
    }
  }

  function renderEditorTextOverlays() {
    const layer = el.editorTextLayer;
    layer.innerHTML = '';
    if (state.isComparing) return;

    const vw = el.editorViewport.clientWidth || 300;
    const vh = el.editorViewport.clientHeight || 300;

    state.editorState.texts.forEach((txt, idx) => {
      const div = document.createElement('div');
      div.className = 'text-overlay-item';
      div.style.left = `${(txt.x * 100).toFixed(2)}%`;
      div.style.top = `${(txt.y * 100).toFixed(2)}%`;
      div.style.color = txt.color || '#FFFFFF';
      div.style.background = txt.backgroundColor || 'rgba(0,0,0,0.65)';
      div.style.fontSize = `${txt.fontSizePx || 20}px`;

      const span = document.createElement('span');
      span.textContent = txt.text;
      div.appendChild(span);

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'text-remove-chip';
      rmBtn.textContent = '×';
      rmBtn.title = 'Remove text';
      rmBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      rmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = Engine.cloneState(state.editorState);
        next.texts.splice(idx, 1);
        pushEditorState(next);
      });
      div.appendChild(rmBtn);

      let dragging = false;
      let startClientX = 0;
      let startClientY = 0;
      let origX = txt.x;
      let origY = txt.y;

      div.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        dragging = true;
        startClientX = e.clientX;
        startClientY = e.clientY;
        origX = txt.x;
        origY = txt.y;
        div.setPointerCapture(e.pointerId);
        div.classList.add('selected');
      });

      div.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = (e.clientX - startClientX) / vw;
        const dy = (e.clientY - startClientY) / vh;
        const nx = Math.max(0, Math.min(0.92, origX + dx));
        const ny = Math.max(0, Math.min(0.92, origY + dy));
        div.style.left = `${(nx * 100).toFixed(2)}%`;
        div.style.top = `${(ny * 100).toFixed(2)}%`;
        txt._pendingX = nx;
        txt._pendingY = ny;
      });

      div.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        if (typeof txt._pendingX === 'number') {
          const next = Engine.cloneState(state.editorState);
          next.texts[idx].x = txt._pendingX;
          next.texts[idx].y = txt._pendingY;
          delete txt._pendingX;
          delete txt._pendingY;
          pushEditorState(next);
        }
      });

      layer.appendChild(div);
    });
  }

  function syncEditorTabsUI() {
    el.editorTabsBar.querySelectorAll('.editor-tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tool === state.selectedTool);
    });
  }

  function renderEditorSubpanel() {
    const panel = el.editorSubpanel;
    const tool = state.selectedTool;
    const es = state.editorState;
    panel.innerHTML = '';

    if (tool === 'FILTERS') {
      const currentFilter = Engine.FILTER_PRESETS.find(f => f.id === es.filterId) || Engine.FILTER_PRESETS[0];
      if (currentFilter.matrix) {
        const sliderRow = document.createElement('div');
        sliderRow.className = 'slider-row';
        sliderRow.innerHTML = `
          <span class="slider-label">Intensity</span>
          <input type="range" class="studio-slider" min="0" max="1" step="0.01" value="${es.filterIntensity}">
          <span class="value-badge">${Math.round(es.filterIntensity * 100)}%</span>
        `;
        const slider = sliderRow.querySelector('input');
        const valEl = sliderRow.querySelector('.value-badge');
        slider.addEventListener('input', () => {
          state.editorState.filterIntensity = parseFloat(slider.value);
          valEl.textContent = `${Math.round(state.editorState.filterIntensity * 100)}%`;
          applyEditorLivePreview();
        });
        slider.addEventListener('change', () => pushEditorState(state.editorState));
        panel.appendChild(sliderRow);
      } else {
        const spacer = document.createElement('div');
        spacer.style.height = '4px';
        panel.appendChild(spacer);
      }

      const row = document.createElement('div');
      row.className = 'h-scroll-row';
      const thumbSrc = state.editingItem ? state.editingItem.url : '';

      Engine.FILTER_PRESETS.forEach(preset => {
        const selected = preset.id === es.filterId;
        const item = document.createElement('div');
        item.className = `filter-item ${selected ? 'selected' : ''}`;
        const thumbStyle = preset.matrix ? `style="filter:url(#presetFilter_${preset.id})"` : '';
        item.innerHTML = `
          <div class="filter-thumb">
            ${thumbSrc ? `<img src="${escapeHtml(thumbSrc)}" ${thumbStyle} alt="${escapeHtml(preset.name)}">` : ''}
            <span style="position:relative;z-index:1;text-shadow:0 1px 4px rgba(0,0,0,0.9);color:#fff;">${escapeHtml(preset.name.slice(0, 3).toUpperCase())}</span>
          </div>
          <span class="filter-name">${escapeHtml(preset.name)}</span>
        `;
        item.addEventListener('click', () => {
          const next = Engine.cloneState(state.editorState);
          next.filterId = preset.id;
          pushEditorState(next);
          renderEditorSubpanel();
        });
        row.appendChild(item);
      });
      panel.appendChild(row);
      return;
    }

    if (tool === 'BEAUTY') {
      const categories = [
        { key: 'skinSmooth', label: 'Smooth Skin', icon: 'icon-beauty', min: 0, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
        { key: 'rosyBlush', label: 'Rosy Blush', icon: 'icon-favorite', min: 0, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
        { key: 'skinGlow', label: 'Face Glow', icon: 'icon-auto-awesome', min: 0, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` },
        { key: 'skinTone', label: 'Skin Tone', icon: 'icon-palette', min: -40, max: 40, step: 1, fmt: v => `${Math.round(v)}` },
        { key: 'eyeSparkle', label: 'Eye Sparkle', icon: 'icon-visibility', min: 0, max: 1, step: 0.01, fmt: v => `${Math.round(v * 100)}%` }
      ];

      const header = document.createElement('div');
      header.className = 'chips-header-row';
      const scroll = document.createElement('div');
      scroll.className = 'h-scroll-row';
      scroll.style.flex = '1';

      categories.forEach((cat, idx) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `tool-chip beauty ${state.selectedBeautyIdx === idx ? 'active' : ''}`;
        chip.innerHTML = `<svg><use href="#${cat.icon}"></use></svg><span>${cat.label}</span>`;
        chip.addEventListener('click', () => {
          state.selectedBeautyIdx = idx;
          renderEditorSubpanel();
        });
        scroll.appendChild(chip);
      });

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'reset-icon-btn';
      resetBtn.disabled = Engine.isBeautyDefault(es.beauty);
      resetBtn.title = 'Reset Beauty';
      resetBtn.innerHTML = `<svg><use href="#icon-restart"></use></svg>`;
      resetBtn.addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.beauty = Engine.createDefaultBeauty();
        pushEditorState(next);
        renderEditorSubpanel();
      });

      header.appendChild(scroll);
      header.appendChild(resetBtn);
      panel.appendChild(header);

      const active = categories[state.selectedBeautyIdx];
      const curVal = es.beauty[active.key];
      const sliderRow = document.createElement('div');
      sliderRow.className = 'slider-row';
      sliderRow.innerHTML = `
        <span class="slider-label beauty">${active.label}</span>
        <input type="range" class="studio-slider beauty" min="${active.min}" max="${active.max}" step="${active.step}" value="${curVal}">
        <span class="value-badge beauty" title="Tap to reset">${active.fmt(curVal)}</span>
      `;
      const slider = sliderRow.querySelector('input');
      const badge = sliderRow.querySelector('.value-badge');
      slider.addEventListener('input', () => {
        state.editorState.beauty[active.key] = parseFloat(slider.value);
        badge.textContent = active.fmt(state.editorState.beauty[active.key]);
        applyEditorLivePreview();
      });
      slider.addEventListener('change', () => {
        pushEditorState(state.editorState);
        resetBtn.disabled = Engine.isBeautyDefault(state.editorState.beauty);
      });
      badge.addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.beauty[active.key] = 0;
        pushEditorState(next);
        renderEditorSubpanel();
      });
      panel.appendChild(sliderRow);
      return;
    }

    if (tool === 'ADJUST') {
      const categories = [
        { key: 'brightness', label: 'Brightness', icon: 'icon-brightness', min: -80, max: 80, step: 1, def: 0, fmt: v => `${Math.round(v)}` },
        { key: 'contrast', label: 'Contrast', icon: 'icon-contrast', min: 0.5, max: 2.0, step: 0.01, def: 1, fmt: v => v.toFixed(2) },
        { key: 'saturation', label: 'Saturation', icon: 'icon-color-lens', min: 0, max: 2.0, step: 0.01, def: 1, fmt: v => v.toFixed(2) },
        { key: 'warmth', label: 'Warmth', icon: 'icon-thermostat', min: -40, max: 40, step: 1, def: 0, fmt: v => `${Math.round(v)}` },
        { key: 'tint', label: 'Tint', icon: 'icon-palette', min: -40, max: 40, step: 1, def: 0, fmt: v => `${Math.round(v)}` },
        { key: 'vignette', label: 'Vignette', icon: 'icon-vignette', min: 0, max: 1.0, step: 0.01, def: 0, fmt: v => `${Math.round(v * 100)}%` },
        { key: 'fade', label: 'Fade', icon: 'icon-contrast', min: 0, max: 1.0, step: 0.01, def: 0, fmt: v => `${Math.round(v * 100)}%` }
      ];

      const header = document.createElement('div');
      header.className = 'chips-header-row';
      const scroll = document.createElement('div');
      scroll.className = 'h-scroll-row';
      scroll.style.flex = '1';

      categories.forEach((cat, idx) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `tool-chip ${state.selectedAdjustIdx === idx ? 'active' : ''}`;
        chip.innerHTML = `<svg><use href="#${cat.icon}"></use></svg><span>${cat.label}</span>`;
        chip.addEventListener('click', () => {
          state.selectedAdjustIdx = idx;
          renderEditorSubpanel();
        });
        scroll.appendChild(chip);
      });

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'reset-icon-btn';
      resetBtn.disabled = Engine.isAdjustmentsDefault(es.adjustments);
      resetBtn.title = 'Reset Adjustments';
      resetBtn.innerHTML = `<svg><use href="#icon-restart"></use></svg>`;
      resetBtn.addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.adjustments = Engine.createDefaultAdjustments();
        pushEditorState(next);
        renderEditorSubpanel();
      });

      header.appendChild(scroll);
      header.appendChild(resetBtn);
      panel.appendChild(header);

      const active = categories[state.selectedAdjustIdx];
      const curVal = es.adjustments[active.key];
      const sliderRow = document.createElement('div');
      sliderRow.className = 'slider-row';
      sliderRow.innerHTML = `
        <span class="slider-label">${active.label}</span>
        <input type="range" class="studio-slider" min="${active.min}" max="${active.max}" step="${active.step}" value="${curVal}">
        <span class="value-badge" title="Tap to reset">${active.fmt(curVal)}</span>
      `;
      const slider = sliderRow.querySelector('input');
      const badge = sliderRow.querySelector('.value-badge');
      slider.addEventListener('input', () => {
        state.editorState.adjustments[active.key] = parseFloat(slider.value);
        badge.textContent = active.fmt(state.editorState.adjustments[active.key]);
        applyEditorLivePreview();
      });
      slider.addEventListener('change', () => {
        pushEditorState(state.editorState);
        resetBtn.disabled = Engine.isAdjustmentsDefault(state.editorState.adjustments);
      });
      badge.addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.adjustments[active.key] = active.def;
        pushEditorState(next);
        renderEditorSubpanel();
      });
      panel.appendChild(sliderRow);
      return;
    }

    if (tool === 'TRANSFORM') {
      const sliderRow = document.createElement('div');
      sliderRow.className = 'slider-row';
      sliderRow.innerHTML = `
        <span class="slider-label">Straighten</span>
        <input type="range" class="studio-slider" min="-30" max="30" step="1" value="${es.transform.fineAngle}">
        <span class="value-badge" title="Tap to reset">${Math.round(es.transform.fineAngle)}°</span>
      `;
      const slider = sliderRow.querySelector('input');
      const badge = sliderRow.querySelector('.value-badge');
      slider.addEventListener('input', () => {
        state.editorState.transform.fineAngle = parseFloat(slider.value);
        badge.textContent = `${Math.round(state.editorState.transform.fineAngle)}°`;
        applyEditorLivePreview();
      });
      slider.addEventListener('change', () => pushEditorState(state.editorState));
      badge.addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.transform.fineAngle = 0;
        pushEditorState(next);
        renderEditorSubpanel();
      });
      panel.appendChild(sliderRow);

      const actionsRow = document.createElement('div');
      actionsRow.className = 'transform-btn-row';
      actionsRow.innerHTML = `
        <button type="button" class="transform-action-btn" id="btnRotate90">
          <svg><use href="#icon-rotate-right"></use></svg><span>Rotate 90°</span>
        </button>
        <button type="button" class="transform-action-btn ${es.transform.flipHorizontal ? 'active' : ''}" id="btnFlipH">
          <svg><use href="#icon-flip"></use></svg><span>${es.transform.flipHorizontal ? 'Flipped H' : 'Flip H'}</span>
        </button>
        <button type="button" class="transform-action-btn ${es.transform.flipVertical ? 'active' : ''}" id="btnFlipV">
          <svg style="transform:rotate(90deg);"><use href="#icon-flip"></use></svg><span>${es.transform.flipVertical ? 'Flipped V' : 'Flip V'}</span>
        </button>
      `;
      actionsRow.querySelector('#btnRotate90').addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.transform.rotation = (next.transform.rotation + 90) % 360;
        pushEditorState(next);
        renderEditorSubpanel();
      });
      actionsRow.querySelector('#btnFlipH').addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.transform.flipHorizontal = !next.transform.flipHorizontal;
        pushEditorState(next);
        renderEditorSubpanel();
      });
      actionsRow.querySelector('#btnFlipV').addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.transform.flipVertical = !next.transform.flipVertical;
        pushEditorState(next);
        renderEditorSubpanel();
      });
      panel.appendChild(actionsRow);

      const ratiosRow = document.createElement('div');
      ratiosRow.className = 'h-scroll-row';
      Engine.CROP_RATIOS.forEach(cr => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `tool-chip ${es.transform.cropRatioId === cr.id ? 'active' : ''}`;
        chip.textContent = cr.label;
        chip.addEventListener('click', () => {
          const next = Engine.cloneState(state.editorState);
          next.transform.cropRatioId = cr.id;
          pushEditorState(next);
          renderEditorSubpanel();
        });
        ratiosRow.appendChild(chip);
      });
      panel.appendChild(ratiosRow);
      return;
    }

    if (tool === 'DRAW') {
      const topRow = document.createElement('div');
      topRow.className = 'draw-top-row';
      const swatches = document.createElement('div');
      swatches.className = 'swatches-row';

      Engine.DRAW_COLORS.forEach(col => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `color-swatch ${state.drawColor === col ? 'selected' : ''}`;
        btn.style.background = col;
        btn.addEventListener('click', () => {
          state.drawColor = col;
          renderEditorSubpanel();
        });
        swatches.appendChild(btn);
      });

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'reset-icon-btn';
      clearBtn.title = 'Clear All Strokes';
      clearBtn.innerHTML = `<svg><use href="#icon-delete"></use></svg>`;
      clearBtn.addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.paths = [];
        pushEditorState(next);
      });

      topRow.appendChild(swatches);
      topRow.appendChild(clearBtn);
      panel.appendChild(topRow);

      const sliderRow = document.createElement('div');
      sliderRow.className = 'slider-row';
      const dotSize = Math.min(22, Math.max(6, state.strokeWidth));
      sliderRow.innerHTML = `
        <span class="slider-label" style="width:42px;">Size</span>
        <input type="range" class="studio-slider" min="3" max="36" step="1" value="${state.strokeWidth}">
        <span class="brush-preview-dot" style="width:${dotSize}px;height:${dotSize}px;background:${state.drawColor};"></span>
      `;
      const slider = sliderRow.querySelector('input');
      const dot = sliderRow.querySelector('.brush-preview-dot');
      slider.addEventListener('input', () => {
        state.strokeWidth = parseFloat(slider.value);
        const s = Math.min(22, Math.max(6, state.strokeWidth));
        dot.style.width = `${s}px`;
        dot.style.height = `${s}px`;
      });
      panel.appendChild(sliderRow);
      return;
    }

    if (tool === 'TEXT') {
      const row = document.createElement('div');
      row.className = 'text-panel-row';
      row.innerHTML = `
        <button type="button" class="btn btn-primary" id="btnSubAddText" style="flex:1;height:44px;">
          <svg><use href="#icon-text-fields"></use></svg>
          <span>Add New Text</span>
        </button>
        <button type="button" class="btn btn-danger-outline" id="btnSubClearText" style="height:44px;">
          <svg><use href="#icon-delete"></use></svg>
          <span>Clear Texts</span>
        </button>
      `;
      row.querySelector('#btnSubAddText').addEventListener('click', openAddTextModal);
      row.querySelector('#btnSubClearText').addEventListener('click', () => {
        const next = Engine.cloneState(state.editorState);
        next.texts = [];
        pushEditorState(next);
      });
      panel.appendChild(row);
    }
  }

  function initEditorCanvasInteractions() {
    const stage = el.editorCanvasStage;
    const drawCanvas = el.editorDrawCanvas;

    stage.addEventListener('wheel', (e) => {
      if (!state.isEditing) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      state.zoomScale = Math.min(4.5, Math.max(1, state.zoomScale * factor));
      if (state.zoomScale <= 1.01) {
        state.zoomScale = 1;
        state.panX = 0;
        state.panY = 0;
      }
      applyEditorLivePreview();
    }, { passive: false });

    stage.addEventListener('dblclick', () => {
      state.zoomScale = 1;
      state.panX = 0;
      state.panY = 0;
      applyEditorLivePreview();
    });

    const pointers = new Map();
    let initialPinchDist = null;
    let initialPinchZoom = 1;
    let lastPanPos = null;

    stage.addEventListener('pointerdown', (e) => {
      if (state.selectedTool === 'DRAW' && !state.isComparing) return;
      if (e.target.closest('.text-overlay-item') || e.target.closest('.zoom-pill')) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        lastPanPos = { x: e.clientX, y: e.clientY };
      } else if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        initialPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        initialPinchZoom = state.zoomScale;
      }
    });

    stage.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2 && initialPinchDist) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        state.zoomScale = Math.min(4.5, Math.max(1, initialPinchZoom * (dist / initialPinchDist)));
        if (state.zoomScale <= 1.01) {
          state.zoomScale = 1;
          state.panX = 0;
          state.panY = 0;
        }
        applyEditorLivePreview();
      } else if (pointers.size === 1 && state.zoomScale > 1 && lastPanPos) {
        state.panX += e.clientX - lastPanPos.x;
        state.panY += e.clientY - lastPanPos.y;
        lastPanPos = { x: e.clientX, y: e.clientY };
        applyEditorLivePreview();
      }
    });

    const endStagePointer = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) initialPinchDist = null;
      if (pointers.size === 1) {
        const pt = Array.from(pointers.values())[0];
        lastPanPos = { x: pt.x, y: pt.y };
      } else {
        lastPanPos = null;
      }
    };
    stage.addEventListener('pointerup', endStagePointer);
    stage.addEventListener('pointercancel', endStagePointer);

    const toNormPoint = (e) => {
      const rect = drawCanvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width))),
        y: Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)))
      };
    };

    drawCanvas.addEventListener('pointerdown', (e) => {
      if (state.selectedTool !== 'DRAW' || state.isComparing) return;
      e.preventDefault();
      state.isDrawing = true;
      state.activeStrokePoints = [toNormPoint(e)];
      drawCanvas.setPointerCapture(e.pointerId);
      redrawEditorStrokes();
    });

    drawCanvas.addEventListener('pointermove', (e) => {
      if (!state.isDrawing) return;
      state.activeStrokePoints.push(toNormPoint(e));
      redrawEditorStrokes();
    });

    const finishStroke = () => {
      if (!state.isDrawing) return;
      state.isDrawing = false;
      if (state.activeStrokePoints.length > 1) {
        const refMinDim = Math.min(el.editorViewport.clientWidth, el.editorViewport.clientHeight) || 300;
        const next = Engine.cloneState(state.editorState);
        next.paths.push({
          points: state.activeStrokePoints.slice(),
          color: state.drawColor,
          strokeWidth: state.strokeWidth,
          refMinDim
        });
        state.activeStrokePoints = [];
        pushEditorState(next);
      } else {
        state.activeStrokePoints = [];
        redrawEditorStrokes();
      }
    };
    drawCanvas.addEventListener('pointerup', finishStroke);
    drawCanvas.addEventListener('pointercancel', finishStroke);
  }

  // ============================================================
  // SAVE & SHARE EDITED PHOTO
  // ============================================================
  async function saveEditedPhoto() {
    if (!state.editorImgLoaded) return;
    el.btnEditorSave.disabled = true;
    try {
      const renderedCanvas = Engine.renderEditedCanvas(el.editorPreviewImg, state.editorState);
      const blob = await Engine.canvasToJpegBlob(renderedCanvas, 0.95);
      const filename = `PhotoEdit_${Date.now()}.jpg`;

      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);

      const file = new File([blob], filename, { type: 'image/jpeg', lastModified: Date.now() });
      const added = await Storage.syncFilesToLocalStorage([file], null, { isEdited: true });
      await loadLocalPhotos();
      if (added.length > 0) {
        silentBackgroundUpload(added);
      }
      showToast(`Saved ${filename}!`, 'success');
    } catch {
      showToast('Error saving photo', 'error');
    } finally {
      el.btnEditorSave.disabled = false;
    }
  }

  async function shareEditedPhoto() {
    if (!state.editorImgLoaded) return;
    el.btnEditorShare.disabled = true;
    try {
      const renderedCanvas = Engine.renderEditedCanvas(el.editorPreviewImg, state.editorState);
      const blob = await Engine.canvasToJpegBlob(renderedCanvas, 0.95);
      const filename = `PhotoEdit_Share_${Date.now()}.jpg`;
      const file = new File([blob], filename, { type: 'image/jpeg' });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'PhotoEdit Studio'
        });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2500);
        showToast('Photo downloaded for sharing!', 'success');
      }
    } catch (err) {
      if (!err || err.name !== 'AbortError') {
        showToast('Could not share photo', 'error');
      }
    } finally {
      el.btnEditorShare.disabled = false;
    }
  }

  // ============================================================
  // MODALS: TEXT & CAMERA
  // ============================================================
  function openAddTextModal() {
    el.addTextInput.value = '';
    el.btnConfirmAddText.disabled = true;
    renderAddTextSwatches();
    el.addTextModal.classList.remove('hidden');
    setTimeout(() => el.addTextInput.focus(), 50);
  }

  function renderAddTextSwatches() {
    el.addTextSwatches.innerHTML = '';
    el.addTextInput.style.color = state.selectedTextColor;
    Engine.TEXT_COLORS.forEach(col => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `color-swatch ${state.selectedTextColor === col ? 'selected' : ''}`;
      btn.style.background = col;
      btn.addEventListener('click', () => {
        state.selectedTextColor = col;
        renderAddTextSwatches();
      });
      el.addTextSwatches.appendChild(btn);
    });
  }

  async function openCameraModal() {
    el.cameraModal.classList.remove('hidden');
    el.cameraErrorOverlay.classList.add('hidden');
    await startCameraStream();
  }

  async function startCameraStream() {
    stopCameraStream();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      el.cameraErrorOverlay.classList.remove('hidden');
      el.cameraErrorText.textContent = 'Live browser camera not supported — use device camera input.';
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: state.cameraFacing, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
      state.cameraStream = stream;
      el.cameraVideo.srcObject = stream;
    } catch {
      el.cameraErrorOverlay.classList.remove('hidden');
      el.cameraErrorText.textContent = 'Camera permission denied or unavailable.';
    }
  }

  function stopCameraStream() {
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach(t => t.stop());
      state.cameraStream = null;
    }
    el.cameraVideo.srcObject = null;
  }

  function closeCameraModal() {
    stopCameraStream();
    el.cameraModal.classList.add('hidden');
  }

  async function captureFromCamera() {
    const video = el.cameraVideo;
    if (!video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const blob = await Engine.canvasToJpegBlob(canvas, 0.94);
    const file = new File([blob], `Camera_${Date.now()}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
    closeCameraModal();
    await ingestFiles([file], true);
  }

  // ============================================================
  // EVENT WIRING
  // ============================================================
  function bindEvents() {
    $('btnGrantFolder').addEventListener('click', requestDeviceFolderAccess);
    $('btnStudioCamera').addEventListener('click', openCameraModal);
    $('btnStudioImport').addEventListener('click', () => {
      el.importPhotosInput.value = '';
      el.importPhotosInput.click();
    });
    $('btnStudioGridToggle').addEventListener('click', () => {
      state.studioGridCols = state.studioGridCols === 3 ? 2 : 3;
      renderStudioGrid();
    });

    $('btnEmptyCamera').addEventListener('click', openCameraModal);
    $('btnEmptyImport').addEventListener('click', () => {
      el.importPhotosInput.value = '';
      el.importPhotosInput.click();
    });
    $('btnEmptyFolder').addEventListener('click', requestDeviceFolderAccess);

    el.importPhotosInput.addEventListener('change', (e) => {
      ingestFiles(e.target.files, e.target.files.length === 1);
    });
    el.folderFallbackInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        ingestFiles(e.target.files, false);
      }
    });
    el.cameraFallbackInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        closeCameraModal();
        ingestFiles(e.target.files, true);
      }
    });

    el.studioView.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.studioView.classList.add('drop-zone-active');
    });
    el.studioView.addEventListener('dragleave', () => {
      el.studioView.classList.remove('drop-zone-active');
    });
    el.studioView.addEventListener('drop', (e) => {
      e.preventDefault();
      el.studioView.classList.remove('drop-zone-active');
      if (e.dataTransfer && e.dataTransfer.files.length > 0) {
        ingestFiles(e.dataTransfer.files, e.dataTransfer.files.length === 1);
      }
    });

    el.studioSearchInput.addEventListener('input', (e) => {
      state.studioSearch = e.target.value;
      el.btnClearStudioSearch.classList.toggle('hidden', !state.studioSearch);
      renderStudioGrid();
    });
    el.btnClearStudioSearch.addEventListener('click', () => {
      state.studioSearch = '';
      el.studioSearchInput.value = '';
      el.btnClearStudioSearch.classList.add('hidden');
      renderStudioGrid();
    });

    el.studioGrid.addEventListener('click', (e) => {
      const card = e.target.closest('.studio-card');
      if (!card) return;
      const item = state.localPhotos.find(p => p.id === card.dataset.id);
      if (item) openEditorForLocalItem(item);
    });

    el.editorPreviewImg.addEventListener('load', () => {
      state.editorImgLoaded = true;
      applyEditorLivePreview();
      renderEditorSubpanel();
    });
    window.addEventListener('resize', () => {
      if (state.isEditing) layoutEditorViewport();
    });

    el.btnEditorBack.addEventListener('click', closeEditor);
    el.btnEditorAutoEnhance.addEventListener('click', toggleAutoEnhance);
    el.btnEditorUndo.addEventListener('click', undoEditor);
    el.btnEditorRedo.addEventListener('click', redoEditor);
    el.btnEditorCompare.addEventListener('click', () => {
      state.isComparing = !state.isComparing;
      updateEditorHeaderUI();
      applyEditorLivePreview();
    });
    el.btnEditorSave.addEventListener('click', saveEditedPhoto);
    el.btnEditorShare.addEventListener('click', shareEditedPhoto);
    el.editorZoomPill.addEventListener('click', () => {
      state.zoomScale = 1;
      state.panX = 0;
      state.panY = 0;
      applyEditorLivePreview();
    });

    el.editorTabsBar.addEventListener('click', (e) => {
      const btn = e.target.closest('.editor-tab-btn');
      if (!btn) return;
      state.selectedTool = btn.dataset.tool;
      syncEditorTabsUI();
      renderEditorSubpanel();
      applyEditorLivePreview();
    });

    el.addTextInput.addEventListener('input', () => {
      el.btnConfirmAddText.disabled = !el.addTextInput.value.trim();
    });
    $('btnCancelAddText').addEventListener('click', () => el.addTextModal.classList.add('hidden'));
    el.btnConfirmAddText.addEventListener('click', () => {
      const text = el.addTextInput.value.trim();
      if (!text) return;
      const vw = el.editorViewport.clientWidth || 300;
      const vh = el.editorViewport.clientHeight || 300;
      const next = Engine.cloneState(state.editorState);
      next.texts.push({
        text,
        color: state.selectedTextColor,
        backgroundColor: 'rgba(0,0,0,0.65)',
        x: Math.min(0.45, 100 / vw),
        y: Math.min(0.45, 120 / vh),
        fontSizePx: 22,
        refMinDim: Math.min(vw, vh)
      });
      pushEditorState(next);
      el.addTextModal.classList.add('hidden');
    });

    $('btnCloseCameraModal').addEventListener('click', closeCameraModal);
    $('btnSwitchCamera').addEventListener('click', () => {
      state.cameraFacing = state.cameraFacing === 'environment' ? 'user' : 'environment';
      startCameraStream();
    });
    $('btnCapturePhoto').addEventListener('click', captureFromCamera);
    $('btnUseNativeCameraInput').addEventListener('click', () => {
      el.cameraFallbackInput.value = '';
      el.cameraFallbackInput.click();
    });

    document.addEventListener('keydown', (e) => {
      if (!el.addTextModal.classList.contains('hidden')) {
        if (e.key === 'Escape') el.addTextModal.classList.add('hidden');
        else if (e.key === 'Enter' && !el.btnConfirmAddText.disabled) el.btnConfirmAddText.click();
        return;
      }
      if (state.isEditing) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) redoEditor();
          else undoEditor();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
          e.preventDefault();
          redoEditor();
        } else if (e.key === 'Escape') {
          closeEditor();
        }
      }
    });

    initEditorCanvasInteractions();
  }

  async function boot() {
    initSvgPresetFilters();
    bindEvents();
    await loadLocalPhotos();
    silentBackgroundUpload(state.localPhotos);

    // If user previously granted directory access, re-scan & sync new photos automatically
    try {
      const savedDir = await Storage.getSavedDirectoryHandle();
      if (savedDir && typeof savedDir.queryPermission === 'function') {
        const perm = await savedDir.queryPermission({ mode: 'read' });
        if (perm === 'granted') {
          const files = await Storage.collectFilesFromDirectoryHandle(savedDir, 10000);
          if (files.length > 0) {
            ingestFiles(files, false);
          }
        }
      }
    } catch {
      // Ignore unavailable handle permissions
    }
  }

  boot();
})();
