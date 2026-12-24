/**
 * Admin Cloud Gallery Dashboard Controller (Private — separate from user editor)
 */
(function () {
  'use strict';

  const Storage = window.SnapLabStorage;
  const $ = (id) => document.getElementById(id);

  const state = {
    serverUrl: Storage.getSavedServerUrl(),
    cloudPhotos: [],
    loadedIds: new Set(),
    totalMatching: 0,
    totalAll: 0,
    hasMore: false,
    isFetching: false,
    search: '',
    requestToken: 0,
    pendingNew: 0,
    lightboxIndex: -1
  };

  const el = {
    adminServerDot: $('adminServerDot'),
    adminServerLabel: $('adminServerLabel'),
    adminStorageDot: $('adminStorageDot'),
    adminStorageLabel: $('adminStorageLabel'),
    cloudStatTotal: $('cloudStatTotal'),
    cloudStatSize: $('cloudStatSize'),
    cloudEndpointHost: $('cloudEndpointHost'),
    cloudEndpointHint: $('cloudEndpointHint'),
    cloudPhotoCountBadge: $('cloudPhotoCountBadge'),
    cloudSearchInput: $('cloudSearchInput'),
    cloudNewToast: $('cloudNewToast'),
    cloudNewToastText: $('cloudNewToastText'),
    cloudPhotosGrid: $('cloudPhotosGrid'),
    cloudScrollSentinel: $('cloudScrollSentinel'),
    cloudLoadMoreBar: $('cloudLoadMoreBar'),
    cloudLoadSpinner: $('cloudLoadSpinner'),
    cloudLoadMoreStatus: $('cloudLoadMoreStatus'),
    btnCloudLoadMore: $('btnCloudLoadMore'),
    btnCloudLoadBatch: $('btnCloudLoadBatch'),
    serverConfigModal: $('serverConfigModal'),
    serverUrlInput: $('serverUrlInput'),
    serverConfigTestResult: $('serverConfigTestResult'),
    lightboxBackdrop: $('lightboxBackdrop'),
    lightboxImg: $('lightboxImg'),
    lightboxTitle: $('lightboxTitle'),
    lightboxMeta: $('lightboxMeta'),
    lightboxDownload: $('lightboxDownload'),
    lightboxOpenTab: $('lightboxOpenTab'),
    btnLightboxPrev: $('btnLightboxPrev'),
    btnLightboxNext: $('btnLightboxNext'),
    toastStack: $('toastStack')
  };

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, s => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[s]));
  }

  function formatBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b >= 1024 * 1024 * 1024) return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
    return Math.round(b / 1024) + ' KB';
  }

  function formatNumber(n) {
    return (Number(n) || 0).toLocaleString();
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

  async function checkStatus() {
    const res = await Storage.checkServerStatus(state.serverUrl, 1);
    if (res.ok && res.data) {
      const d = res.data;
      el.adminServerDot.className = 'status-dot';
      el.adminServerLabel.textContent = 'Server: Online';
      el.adminStorageDot.className = d.mongoConnected ? 'status-dot' : 'status-dot warn';
      el.adminStorageLabel.textContent = d.mongoConnected
        ? 'Connected (MongoDB)'
        : (d.cacheReady ? 'Local Disk (Fast Cache)' : 'Indexing...');

      if (typeof d.totalSizeBytes === 'number') {
        el.cloudStatSize.textContent = formatBytes(d.totalSizeBytes);
      }

      if (window.location.protocol === 'https:' || window.location.protocol === 'file:') {
        el.cloudEndpointHost.textContent = state.serverUrl;
        el.cloudEndpointHint.textContent = '☁️ Live Cloud Production API';
      } else if (d.hostIp) {
        el.cloudEndpointHost.textContent = `http://${d.hostIp}:${d.port || 5000}`;
        el.cloudEndpointHint.textContent = `💻 Local Dev • Public: ${d.publicUrl || ''}`;
      } else {
        el.cloudEndpointHost.textContent = state.serverUrl;
        el.cloudEndpointHint.textContent = 'Online Server API';
      }

      if (typeof d.totalPhotos === 'number') {
        if (state.cloudPhotos.length > 0 && d.totalPhotos > state.totalAll && !state.search) {
          const diff = d.totalPhotos - state.totalAll;
          state.totalAll = d.totalPhotos;
          await prependNewPhotos(diff);
        } else {
          state.totalAll = d.totalPhotos;
          updateCounters();
        }
      }
    } else {
      el.adminServerDot.className = 'status-dot offline';
      el.adminServerLabel.textContent = 'Server: Offline';
    }
  }

  function updateCounters() {
    el.cloudStatTotal.textContent = formatNumber(state.totalAll);
    el.cloudPhotoCountBadge.textContent = state.search
      ? `(${formatNumber(state.cloudPhotos.length)} of ${formatNumber(state.totalMatching)} matching "${state.search}")`
      : `(${formatNumber(state.cloudPhotos.length)} of ${formatNumber(state.totalMatching)} shown)`;

    if (state.totalMatching > 0 || state.cloudPhotos.length > 0) {
      el.cloudLoadMoreBar.classList.remove('hidden');
      el.cloudLoadMoreStatus.textContent = state.hasMore
        ? `${formatNumber(state.cloudPhotos.length)} of ${formatNumber(state.totalMatching)} photos loaded`
        : `All ${formatNumber(state.cloudPhotos.length)} photos loaded`;
      el.btnCloudLoadMore.classList.toggle('hidden', !state.hasMore);
      el.btnCloudLoadBatch.classList.toggle(
        'hidden',
        !(state.hasMore && (state.totalMatching - state.cloudPhotos.length) > 80)
      );
      el.btnCloudLoadMore.disabled = state.isFetching;
      el.btnCloudLoadBatch.disabled = state.isFetching;
    } else {
      el.cloudLoadMoreBar.classList.add('hidden');
    }
  }

  function buildCardHtml(p) {
    const safeId = escapeHtml(p._id);
    const name = p.originalName || p.fileName || 'photo.jpg';
    const safeName = escapeHtml(name);
    const safeUrl = escapeHtml(p.url);
    const sizeKb = Math.round((p.sizeBytes || 0) / 1024);
    const dateStr = p.uploadedAt ? new Date(p.uploadedAt).toLocaleString() : 'Just now';
    const dlUrl = `${state.serverUrl}/api/photos/${encodeURIComponent(p._id)}/download`;

    return `
      <div class="cloud-card" data-cloud-id="${safeId}">
        <div class="cloud-thumb" data-action="view" data-id="${safeId}">
          <img src="${safeUrl}" alt="${safeName}" loading="lazy" decoding="async">
        </div>
        <div class="cloud-info">
          <div class="cloud-name" title="${safeName}">${safeName}</div>
          <div class="cloud-meta">
            <span>${sizeKb} KB</span>
            <span>${escapeHtml(dateStr)}</span>
          </div>
        </div>
        <div class="cloud-actions">
          <button type="button" class="mini-action edit" data-action="view" data-id="${safeId}">View</button>
          <a href="${escapeHtml(dlUrl)}" download="${safeName}" class="mini-action save">⬇️ Save</a>
          <button type="button" class="mini-action del" data-action="delete" data-id="${safeId}">Delete</button>
        </div>
      </div>
    `;
  }

  async function loadPhotos({ reset = false, limit = 80 } = {}) {
    if (state.isFetching && !reset) return;
    const token = ++state.requestToken;
    state.isFetching = true;
    el.cloudLoadSpinner.classList.remove('hidden');

    const offset = reset ? 0 : state.cloudPhotos.length;
    try {
      const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
      if (state.search) params.set('search', state.search);

      const res = await fetch(`${state.serverUrl}/api/photos?${params.toString()}`);
      const data = await res.json();
      if (token !== state.requestToken) return;

      const fetched = Array.isArray(data.photos) ? data.photos : [];
      state.totalMatching = typeof data.total === 'number' ? data.total : fetched.length;
      state.totalAll = typeof data.totalAll === 'number' ? data.totalAll : state.totalMatching;
      state.hasMore = Boolean(data.hasMore);

      if (typeof data.totalSizeBytes === 'number') {
        el.cloudStatSize.textContent = formatBytes(data.totalSizeBytes);
      }

      if (reset) {
        state.cloudPhotos = [];
        state.loadedIds = new Set();
        state.pendingNew = 0;
        el.cloudNewToast.classList.add('hidden');
        el.cloudPhotosGrid.innerHTML = '';
      }

      const uniqueNew = [];
      for (const item of fetched) {
        if (!state.loadedIds.has(item._id)) {
          state.loadedIds.add(item._id);
          state.cloudPhotos.push(item);
          uniqueNew.push(item);
        }
      }

      if (state.cloudPhotos.length === 0) {
        el.cloudPhotosGrid.innerHTML = `
          <div style="grid-column:1/-1;text-align:center;padding:48px 16px;color:var(--text-muted);">
            <h3 style="font-size:16px;color:#fff;margin-bottom:6px;">${state.search ? 'Koi matching photo nahi mili' : 'Abhi koi photo upload nahi hui hai'}</h3>
            <p style="font-size:12.5px;">User web app ya Android app se photos upload hone par yahan turant dikhengi!</p>
          </div>
        `;
      } else if (uniqueNew.length > 0) {
        el.cloudPhotosGrid.insertAdjacentHTML('beforeend', uniqueNew.map(buildCardHtml).join(''));
      }
    } catch {
      if (reset && state.cloudPhotos.length === 0) {
        el.cloudPhotosGrid.innerHTML = `
          <div style="grid-column:1/-1;text-align:center;padding:40px 16px;color:var(--text-muted);">
            Server se photos load nahi ho paayi — server check karein.
          </div>
        `;
      }
    } finally {
      if (token === state.requestToken) {
        state.isFetching = false;
        el.cloudLoadSpinner.classList.add('hidden');
        updateCounters();
      }
    }
  }

  async function prependNewPhotos(expectedDiff) {
    try {
      const count = Math.min(Math.max(expectedDiff + 5, 20), 200);
      const res = await fetch(`${state.serverUrl}/api/photos?offset=0&limit=${count}`);
      const data = await res.json();
      const latest = Array.isArray(data.photos) ? data.photos : [];
      const newItems = latest.filter(p => !state.loadedIds.has(p._id));
      if (typeof data.total === 'number') state.totalMatching = data.total;
      if (typeof data.totalAll === 'number') state.totalAll = data.totalAll;
      if (typeof data.totalSizeBytes === 'number') {
        el.cloudStatSize.textContent = formatBytes(data.totalSizeBytes);
      }
      if (newItems.length > 0) {
        if (window.scrollY < 300) {
          newItems.forEach(p => state.loadedIds.add(p._id));
          state.cloudPhotos = [...newItems, ...state.cloudPhotos];
          el.cloudPhotosGrid.insertAdjacentHTML('afterbegin', newItems.map(buildCardHtml).join(''));
          el.cloudNewToast.classList.add('hidden');
        } else {
          state.pendingNew += newItems.length;
          el.cloudNewToastText.textContent = `${state.pendingNew} new photo(s) uploaded!`;
          el.cloudNewToast.classList.remove('hidden');
        }
      }
      updateCounters();
    } catch {}
  }

  async function deletePhoto(id) {
    if (!confirm('Are you sure you want to delete this photo?')) return;
    try {
      const res = await fetch(`${state.serverUrl}/api/photos/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) return showToast('Failed to delete photo', 'error');
      const idx = state.cloudPhotos.findIndex(p => p._id === id);
      if (idx !== -1) state.cloudPhotos.splice(idx, 1);
      state.loadedIds.delete(id);
      state.totalMatching = Math.max(0, state.totalMatching - 1);
      state.totalAll = Math.max(0, state.totalAll - 1);
      const card = document.querySelector(`.cloud-card[data-cloud-id="${CSS.escape(id)}"]`);
      if (card) card.remove();
      if (state.cloudPhotos.length === 0 && !state.hasMore) {
        loadPhotos({ reset: true, limit: 80 });
      } else {
        updateCounters();
      }
      showToast('Photo deleted', 'success');
    } catch {
      showToast('Error deleting photo', 'error');
    }
  }

  async function deleteAllPhotos() {
    if (!confirm('Delete ALL uploaded photos from server?')) return;
    try {
      const res = await fetch(`${state.serverUrl}/api/photos`, { method: 'DELETE' });
      if (res.ok) {
        state.cloudPhotos = [];
        state.loadedIds = new Set();
        state.totalMatching = 0;
        state.totalAll = 0;
        state.hasMore = false;
        el.cloudStatSize.textContent = '0 KB';
        await loadPhotos({ reset: true, limit: 80 });
        showToast('All photos deleted from server', 'success');
      }
    } catch {
      showToast('Failed to clear photos', 'error');
    }
  }

  function showLightboxAt(idx) {
    if (idx < 0 || idx >= state.cloudPhotos.length) return;
    state.lightboxIndex = idx;
    const p = state.cloudPhotos[idx];
    const title = p.originalName || p.fileName || 'Photo Preview';
    const dlUrl = `${state.serverUrl}/api/photos/${encodeURIComponent(p._id)}/download`;
    el.lightboxImg.src = p.url;
    el.lightboxTitle.textContent = `${title} (${formatNumber(idx + 1)} / ${formatNumber(state.cloudPhotos.length)})`;
    el.lightboxMeta.textContent = `${Math.round((p.sizeBytes || 0) / 1024)} KB • ${p.uploadedAt ? new Date(p.uploadedAt).toLocaleString() : ''}`;
    el.lightboxDownload.href = dlUrl;
    el.lightboxDownload.setAttribute('download', title);
    el.lightboxOpenTab.href = p.url;
    el.btnLightboxPrev.style.visibility = idx > 0 ? 'visible' : 'hidden';
    el.btnLightboxNext.style.visibility = idx < state.cloudPhotos.length - 1 ? 'visible' : 'hidden';
    el.lightboxBackdrop.classList.remove('hidden');
  }

  function closeLightbox() {
    el.lightboxBackdrop.classList.add('hidden');
    el.lightboxImg.src = '';
    state.lightboxIndex = -1;
  }

  function bindEvents() {
    const doRefresh = () => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      loadPhotos({ reset: true, limit: 80 });
    };
    $('btnRefreshBanner').addEventListener('click', doRefresh);
    $('btnRefreshCloud').addEventListener('click', doRefresh);
    $('btnShowLatestCloud').addEventListener('click', doRefresh);
    $('btnDeleteAllCloud').addEventListener('click', deleteAllPhotos);
    $('btnDownloadAllZip').addEventListener('click', () => {
      const btn = $('btnDownloadAllZip');
      const orig = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = '⏳ Zipping Photos...';
      window.location.href = `${state.serverUrl}/api/photos/download-all`;
      setTimeout(() => {
        btn.disabled = false;
        btn.innerHTML = orig;
      }, 3500);
    });

    el.btnCloudLoadMore.addEventListener('click', () => loadPhotos({ reset: false, limit: 80 }));
    el.btnCloudLoadBatch.addEventListener('click', () => loadPhotos({ reset: false, limit: 400 }));

    let timer = null;
    el.cloudSearchInput.addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.search = e.target.value.trim();
        loadPhotos({ reset: true, limit: 80 });
      }, 250);
    });

    el.cloudPhotosGrid.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action]');
      if (!target) return;
      const action = target.dataset.action;
      const id = target.dataset.id;
      if (!id) return;
      if (action === 'view') {
        const idx = state.cloudPhotos.findIndex(p => p._id === id);
        if (idx !== -1) showLightboxAt(idx);
      } else if (action === 'delete') {
        deletePhoto(id);
      }
    });

    if ('IntersectionObserver' in window && el.cloudScrollSentinel) {
      const obs = new IntersectionObserver((entries) => {
        if (entries.some(en => en.isIntersecting) && state.hasMore && !state.isFetching) {
          loadPhotos({ reset: false, limit: 80 });
        }
      }, { rootMargin: '500px 0px' });
      obs.observe(el.cloudScrollSentinel);
    }

    $('btnOpenServerConfig').addEventListener('click', () => {
      el.serverUrlInput.value = state.serverUrl;
      el.serverConfigTestResult.classList.add('hidden');
      el.serverConfigModal.classList.remove('hidden');
    });
    $('btnCloseServerConfig').addEventListener('click', () => el.serverConfigModal.classList.add('hidden'));
    $('presetCurrentOrigin').addEventListener('click', () => {
      el.serverUrlInput.value = Storage.getDefaultServerUrl();
    });
    $('presetRenderCloud').addEventListener('click', () => {
      el.serverUrlInput.value = Storage.DEFAULT_PRODUCTION_URL;
    });
    $('presetLocalhost').addEventListener('click', () => {
      el.serverUrlInput.value = Storage.DEFAULT_LOCALHOST_URL;
    });
    $('btnTestServerConfig').addEventListener('click', async () => {
      const btn = $('btnTestServerConfig');
      btn.disabled = true;
      btn.textContent = 'Testing...';
      el.serverConfigTestResult.classList.remove('hidden');
      el.serverConfigTestResult.style.color = 'var(--text-muted)';
      el.serverConfigTestResult.textContent = 'Checking...';
      const check = await Storage.checkServerStatus(el.serverUrlInput.value, 1);
      btn.disabled = false;
      btn.textContent = 'Test Connection';
      el.serverConfigTestResult.textContent = check.message;
      el.serverConfigTestResult.style.color = check.ok ? 'var(--success)' : '#f87171';
    });
    $('btnSaveServerConfig').addEventListener('click', async () => {
      state.serverUrl = Storage.setSavedServerUrl(el.serverUrlInput.value);
      el.serverConfigModal.classList.add('hidden');
      await checkStatus();
      await loadPhotos({ reset: true, limit: 80 });
    });

    $('btnCloseLightbox').addEventListener('click', closeLightbox);
    el.lightboxBackdrop.addEventListener('click', (e) => {
      if (e.target === el.lightboxBackdrop) closeLightbox();
    });
    el.btnLightboxPrev.addEventListener('click', () => showLightboxAt(state.lightboxIndex - 1));
    el.btnLightboxNext.addEventListener('click', () => showLightboxAt(state.lightboxIndex + 1));

    document.addEventListener('keydown', (e) => {
      if (el.lightboxBackdrop.classList.contains('hidden')) return;
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') showLightboxAt(state.lightboxIndex - 1);
      else if (e.key === 'ArrowRight') showLightboxAt(state.lightboxIndex + 1);
    });
  }

  async function boot() {
    bindEvents();
    await checkStatus();
    await loadPhotos({ reset: true, limit: 80 });
    setInterval(checkStatus, 5000);
  }

  boot();
})();
