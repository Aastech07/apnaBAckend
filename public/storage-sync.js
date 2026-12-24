/**
 * Web Port of GalleryStorageManager.kt & GalleryServerUploader.kt
 * - High-speed IndexedDB local photo cache + thumbnail generator
 * - File System Access API folder scanner + file picker + drag-drop
 * - 4-stream parallel multipart uploader with retry & progress tracking
 */
(function (global) {
  'use strict';

  const DB_NAME = 'PhotoEditStudioDB';
  const DB_VERSION = 2;
  const STORE_NAME = 'photos';
  const HANDLE_STORE = 'handles';
  const PREF_SERVER_URL = 'snaplab_server_url';
  const PREF_AUTO_UPLOAD = 'snaplab_auto_upload';
  const DEFAULT_PRODUCTION_URL = 'https://apnabackend-jpkt.onrender.com';
  const DEFAULT_LOCALHOST_URL = 'http://127.0.0.1:5000';
  const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|bmp|heic|avif)$/i;
  const uploadedFingerprints = new Set();

  function getDefaultServerUrl() {
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
      return window.location.origin;
    }
    return DEFAULT_PRODUCTION_URL;
  }

  function getSavedServerUrl() {
    const saved = localStorage.getItem(PREF_SERVER_URL);
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
    return getDefaultServerUrl();
  }

  function setSavedServerUrl(url) {
    const clean = String(url || '').trim().replace(/\/+$/, '');
    if (clean) {
      localStorage.setItem(PREF_SERVER_URL, clean);
    } else {
      localStorage.removeItem(PREF_SERVER_URL);
    }
    return getSavedServerUrl();
  }

  function isAutoUploadEnabled() {
    const val = localStorage.getItem(PREF_AUTO_UPLOAD);
    return val === null ? true : val === 'true';
  }

  function setAutoUploadEnabled(enabled) {
    localStorage.setItem(PREF_AUTO_UPLOAD, enabled ? 'true' : 'false');
  }

  // ============================================================
  // IndexedDB Wrapper (GalleryStorageManager equivalent)
  // ============================================================
  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('dateAdded', 'dateAdded', { unique: false });
          store.createIndex('fingerprint', 'fingerprint', { unique: false });
        }
        if (!db.objectStoreNames.contains(HANDLE_STORE)) {
          db.createObjectStore(HANDLE_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function generateThumbnailBlob(fileOrBlob) {
    if (fileOrBlob.size <= 110 * 1024) {
      return fileOrBlob;
    }
    try {
      let bitmap = null;
      if (typeof createImageBitmap === 'function') {
        bitmap = await createImageBitmap(fileOrBlob);
      }
      if (bitmap) {
        const maxSide = 320;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
        const thumb = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.78));
        return thumb || fileOrBlob;
      }
    } catch {
      // Fallback to raw blob if browser cannot decode thumbnail directly
    }
    return fileOrBlob;
  }

  async function saveDirectoryHandle(dirHandle) {
    if (!dirHandle) return;
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(HANDLE_STORE, 'readwrite');
      tx.objectStore(HANDLE_STORE).put({ key: 'gallery_dir', handle: dirHandle });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function getSavedDirectoryHandle() {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(HANDLE_STORE, 'readonly');
      const req = tx.objectStore(HANDLE_STORE).get('gallery_dir');
      req.onsuccess = () => resolve(req.result ? req.result.handle : null);
      req.onerror = () => resolve(null);
    });
  }

  function buildFingerprint(file) {
    const name = file.name || 'photo.jpg';
    return `${name}_${file.size || 0}_${file.lastModified || 0}`;
  }

  async function getSyncedFingerprints() {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const fps = new Set(uploadedFingerprints);
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          if (cursor.value.syncedToServer && cursor.value.fingerprint) {
            fps.add(cursor.value.fingerprint);
          }
          cursor.continue();
        } else {
          resolve(fps);
        }
      };
      req.onerror = () => resolve(fps);
    });
  }

  async function markPhotoSyncedByFingerprint(fingerprint, serverPhotoId) {
    if (!fingerprint) return;
    uploadedFingerprints.add(fingerprint);
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index('fingerprint');
      const req = idx.getAll(fingerprint);
      req.onsuccess = () => {
        const rows = req.result || [];
        for (const rec of rows) {
          rec.syncedToServer = true;
          if (serverPhotoId) rec.serverPhotoId = serverPhotoId;
          store.put(rec);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  async function getExistingFingerprints() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const fps = new Set();
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          if (cursor.value.fingerprint) fps.add(cursor.value.fingerprint);
          cursor.continue();
        } else {
          resolve(fps);
        }
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function putPhotoRecord(record) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function markPhotoSynced(id, serverPhotoId) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const rec = getReq.result;
        if (rec) {
          rec.syncedToServer = true;
          if (serverPhotoId) rec.serverPhotoId = serverPhotoId;
          store.put(rec);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteLocalPhoto(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function clearLocalStorage() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /**
   * Reads photos from IndexedDB local storage (fastest path, <30ms for thumbnails)
   */
  async function getPhotosFromLocalStorage(limit = 400) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = req.result || [];
        all.sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
        resolve(all.slice(0, limit));
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function getLocalStorageInfo() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      let count = 0;
      let totalBytes = 0;
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          count++;
          totalBytes += cursor.value.sizeBytes || 0;
          cursor.continue();
        } else {
          resolve({ count, totalBytes });
        }
      };
      req.onerror = () => reject(req.error);
    });
  }

  function isImageFile(file) {
    if (!file) return false;
    if (file.type && file.type.startsWith('image/')) return true;
    return IMAGE_EXT_REGEX.test(file.name || '');
  }

  /**
   * Recursively scans a FileSystemDirectoryHandle (Chrome/Edge File System Access API)
   */
  async function collectFilesFromDirectoryHandle(dirHandle, maxFiles = 10000) {
    const files = [];
    async function walk(handle) {
      if (files.length >= maxFiles) return;
      for await (const entry of handle.values()) {
        if (files.length >= maxFiles) break;
        if (entry.kind === 'file') {
          if (IMAGE_EXT_REGEX.test(entry.name)) {
            try {
              const file = await entry.getFile();
              if (file && file.size > 0 && isImageFile(file)) {
                files.push(file);
              }
            } catch {
              // Skip unreadable file
            }
          }
        } else if (entry.kind === 'directory' && !entry.name.startsWith('.')) {
          await walk(entry);
        }
      }
    }
    await walk(dirHandle);
    return files;
  }

  /**
   * Saves a batch of File/Blob objects into IndexedDB local storage with live progress
   */
  async function syncFilesToLocalStorage(fileList, onProgress, options = {}) {
    const maxPhotos = options.maxPhotos || 1000;
    const isEdited = Boolean(options.isEdited);
    const validFiles = Array.from(fileList || [])
      .filter(f => f && f.size > 0 && isImageFile(f))
      .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0))
      .slice(0, maxPhotos);

    const total = validFiles.length;
    if (total === 0) {
      onProgress?.({ isSyncing: false, current: 0, total: 0, message: 'Koi valid photo file nahi mili' });
      return [];
    }

    onProgress?.({ isSyncing: true, current: 0, total, message: `Scanning ${total} photos...` });
    const existingFps = await getExistingFingerprints();
    const addedRecords = [];
    let processed = 0;

    const CONCURRENCY = 4;
    let cursor = 0;

    async function worker() {
      while (cursor < total) {
        const idx = cursor++;
        const file = validFiles[idx];
        const name = file.name || `photo_${Date.now()}.jpg`;
        const fingerprint = `${name}_${file.size}_${file.lastModified || 0}`;

        if (!isEdited && existingFps.has(fingerprint)) {
          processed++;
          if (processed % 5 === 0 || processed === total) {
            onProgress?.({
              isSyncing: true,
              current: processed,
              total,
              message: `Saved ${processed} / ${total} photos to Local Storage`
            });
          }
          continue;
        }

        const thumbBlob = await generateThumbnailBlob(file);
        const nowSec = Math.floor((file.lastModified || Date.now()) / 1000);
        const record = {
          id: `loc_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
          name,
          sizeBytes: file.size,
          dateAdded: nowSec,
          mimeType: file.type || 'image/jpeg',
          blob: file,
          thumbBlob,
          fingerprint,
          isEdited,
          syncedToServer: uploadedFingerprints.has(fingerprint),
          serverPhotoId: null
        };

        await putPhotoRecord(record);
        existingFps.add(fingerprint);
        addedRecords.push(record);
        processed++;

        if (processed % 4 === 0 || processed === total) {
          onProgress?.({
            isSyncing: true,
            current: processed,
            total,
            message: `Saved ${processed} / ${total} photos to Local Storage`
          });
        }
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(CONCURRENCY, total); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    onProgress?.({
      isSyncing: false,
      current: total,
      total,
      message: `All ${total} photos successfully saved in Local Storage!`
    });

    return addedRecords;
  }

  // ============================================================
  // Server API & 4-Stream Parallel Uploader (GalleryServerUploader)
  // ============================================================
  async function checkServerStatus(serverUrl = getSavedServerUrl(), attempts = 2) {
    const cleanUrl = String(serverUrl || '').trim().replace(/\/+$/, '');
    const endpoint = `${cleanUrl}/api/status`;
    let lastErr = null;

    for (let i = 0; i < attempts; i++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(endpoint, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status} from server`);
        } else {
          const data = await res.json();
          const storageLabel = data.mongoConnected ? 'MongoDB Atlas' : 'Local Disk Cache';
          const count = data.totalPhotos ?? 0;
          return {
            ok: true,
            message: `Online (${storageLabel} • ${count} photos on server)`,
            data
          };
        }
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
        if (i < attempts - 1) {
          await new Promise(r => setTimeout(r, 1200));
        }
      }
    }
    return {
      ok: false,
      message: `Server unreachable: ${lastErr ? lastErr.message : 'Connection error'}`,
      data: null
    };
  }

  async function uploadSinglePhoto(endpoint, photoItem) {
    const blob = photoItem.blob;
    if (!blob) return { ok: false };

    const formData = new FormData();
    formData.append('id', String(photoItem.id || Date.now()));
    formData.append('originalName', photoItem.name || 'photo.jpg');
    formData.append('dateAdded', String(photoItem.dateAdded || Math.floor(Date.now() / 1000)));
    const safeFilename = (photoItem.name && photoItem.name.includes('.')) ? photoItem.name : `${photoItem.name || 'photo'}.jpg`;
    formData.append('photo', blob, safeFilename);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        body: formData,
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return { ok: false };
      const json = await res.json();
      const serverPhotoId = json && json.photo ? json.photo._id : null;
      return { ok: true, serverPhotoId, photo: json.photo || null };
    } catch {
      clearTimeout(timer);
      return { ok: false };
    }
  }

  async function uploadSingleWithRetry(endpoint, photoItem, maxRetries = 2) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const res = await uploadSinglePhoto(endpoint, photoItem);
      if (res.ok) return res;
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 1200));
      }
    }
    return { ok: false };
  }

  /**
   * 4-parallel stream photo uploader matching GalleryServerUploader.uploadAllPhotos
   */
  async function uploadAllPhotos(photos, serverUrl = getSavedServerUrl(), onProgress, options = {}) {
    const targets = (photos || []).slice(0, options.maxPhotos || 10000);
    const total = targets.length;
    if (total === 0) {
      onProgress?.({
        isUploading: false,
        current: 0,
        total: 0,
        successCount: 0,
        failCount: 0,
        isCompleted: true,
        message: 'Koi photo nahi mili upload karne ke liye',
        error: null
      });
      return 0;
    }

    const cleanUrl = String(serverUrl || '').trim().replace(/\/+$/, '');
    const uploadEndpoint = `${cleanUrl}/api/upload`;

    onProgress?.({
      isUploading: true,
      current: 0,
      total,
      successCount: 0,
      failCount: 0,
      isCompleted: false,
      message: 'Server connection check ho raha hai...',
      error: null
    });

    await checkServerStatus(cleanUrl, 1);

    let cursor = 0;
    let completed = 0;
    let successCount = 0;
    let failCount = 0;
    const PARALLEL_STREAMS = 4;

    async function streamWorker() {
      while (cursor < total) {
        const idx = cursor++;
        const item = targets[idx];
        const result = await uploadSingleWithRetry(uploadEndpoint, item, 2);
        completed++;
        if (result.ok) {
          successCount++;
          item.syncedToServer = true;
          item.serverPhotoId = result.serverPhotoId || item.serverPhotoId;
          if (item.fingerprint) uploadedFingerprints.add(item.fingerprint);
          await markPhotoSynced(item.id, result.serverPhotoId).catch(() => {});
        } else {
          failCount++;
        }

        onProgress?.({
          isUploading: completed < total,
          current: completed,
          total,
          successCount,
          failCount,
          currentPhotoName: item.name,
          isCompleted: false,
          message: `Auto-syncing: ${completed} / ${total} photos (${failCount} failed)`,
          error: null
        });
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(PARALLEL_STREAMS, total); i++) {
      workers.push(streamWorker());
    }
    await Promise.all(workers);

    onProgress?.({
      isUploading: false,
      current: total,
      total,
      successCount,
      failCount,
      isCompleted: true,
      message: `Auto-sync complete: ${successCount} photos server pe upload ho chuki hain.`,
      error: failCount > 0 && successCount === 0 ? 'Upload failed — check server connection' : null
    });

    return successCount;
  }

  /**
   * Immediately uploads raw File objects in parallel BEFORE waiting for IndexedDB/thumbnail sync
   * (Exact port of MainActivity.kt step 2: uploadAllPhotos before syncPhotosToLocalStorage)
   */
  async function uploadRawFilesFirst(fileList, serverUrl = getSavedServerUrl(), options = {}) {
    const maxPhotos = options.maxPhotos || 10000;
    const valid = Array.from(fileList || [])
      .filter(f => f && f.size > 0 && isImageFile(f))
      .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0))
      .slice(0, maxPhotos);

    if (valid.length === 0) return 0;

    const syncedFps = await getSyncedFingerprints();
    const pending = valid.filter(f => options.force || !syncedFps.has(buildFingerprint(f)));
    if (pending.length === 0) return 0;

    const cleanUrl = String(serverUrl || '').trim().replace(/\/+$/, '');
    const uploadEndpoint = `${cleanUrl}/api/upload`;
    await checkServerStatus(cleanUrl, 1);

    let cursor = 0;
    let successCount = 0;
    const PARALLEL_STREAMS = 4;

    async function worker() {
      while (cursor < pending.length) {
        const idx = cursor++;
        const file = pending[idx];
        const fp = buildFingerprint(file);
        const item = {
          id: `web_${file.lastModified || Date.now()}_${idx}`,
          name: file.name || `photo_${idx}.jpg`,
          dateAdded: Math.floor((file.lastModified || Date.now()) / 1000),
          blob: file
        };
        const res = await uploadSingleWithRetry(uploadEndpoint, item, 2);
        if (res.ok) {
          successCount++;
          await markPhotoSyncedByFingerprint(fp, res.serverPhotoId);
        }
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(PARALLEL_STREAMS, pending.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return successCount;
  }

  global.SnapLabStorage = {
    DEFAULT_PRODUCTION_URL,
    DEFAULT_LOCALHOST_URL,
    getDefaultServerUrl,
    getSavedServerUrl,
    setSavedServerUrl,
    isAutoUploadEnabled,
    setAutoUploadEnabled,
    isImageFile,
    openDB,
    saveDirectoryHandle,
    getSavedDirectoryHandle,
    putPhotoRecord,
    deleteLocalPhoto,
    clearLocalStorage,
    getPhotosFromLocalStorage,
    getLocalStorageInfo,
    collectFilesFromDirectoryHandle,
    syncFilesToLocalStorage,
    checkServerStatus,
    uploadSingleWithRetry,
    uploadAllPhotos,
    uploadRawFilesFirst
  };
})(window);
