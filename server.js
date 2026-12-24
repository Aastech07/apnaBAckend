require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');
const os = require('os');
const archiver = require('archiver');
const http = require('http');
const { spawn } = require('child_process');

const Photo = require('./models/Photo');

const app = express();
app.set('trust proxy', 1); // Trust Render & Cloud reverse proxies for HTTPS
const PORT = process.env.PORT || 5000;
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || 'https://apnabackend-jpkt.onrender.com').replace(/\/+$/, '');
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/gallery_db';

// ============================================================
//  HTTP SERVER FOR PHOTO SYNC & GALLERY DASHBOARD
// ============================================================
const httpServer = http.createServer(app);

// Screen share status endpoint (disabled)
app.get('/api/screen-status', (req, res) => {
  res.json({
    isSharing: false,
    phoneId: null,
    senders: 0,
    viewers: 0,
    lastFrameTime: null
  });
});

// Helper to get dynamic base URL with protocol (https on Render / cloud)
function getBaseUrl(req) {
  const fwdProto = req.headers['x-forwarded-proto'];
  const proto = fwdProto ? String(fwdProto).split(',')[0].trim() : (req.protocol || 'http');
  const fwdHost = req.headers['x-forwarded-host'];
  const host = fwdHost ? String(fwdHost).split(',')[0].trim() : req.get('host');
  if (!host) return PUBLIC_URL;
  return `${proto}://${host}`;
}

// Ensure uploads folder exists
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Middleware
app.use(cors());
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));
app.use(morgan('dev'));

// Static serving for uploaded photos and web dashboard
app.use('/uploads', express.static(uploadsDir, {
  maxAge: '7d',
  etag: true,
  immutable: true,
}));
app.use(express.static(path.join(__dirname, 'public')));

// Dedicated separate routes for User PhotoEdit Studio vs Admin Server Dashboard
app.get(['/edit', '/studio'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

const USE_MONGODB = process.env.USE_MONGODB === 'true'; // False by default for 100% instant, offline local disk storage

// Fallback in-memory cache if MongoDB is offline
let fallbackPhotos = [];
let isMongoConnecting = false;

// High-speed incremental disk catalog cache (handles 10k-100k+ photos without blocking)
const DISK_CACHE_TTL_MS = 30000;
const STAT_BATCH_SIZE = 128;
const DISK_META_FILE = path.join(uploadsDir, '.metadata.json');
const diskCacheByName = new Map(); // fileName -> entry
let diskMetaMap = Object.create(null); // fileName -> { originalName, uploadedAtMs }
let diskMetaSaveTimer = null;
let diskCatalog = [];              // sorted newest-first array of entries
let diskTotalBytes = 0;
let diskCacheLastScan = 0;
let diskCacheReady = false;
let diskCacheScanPromise = null;

try {
  if (fs.existsSync(DISK_META_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(DISK_META_FILE, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      diskMetaMap = parsed;
    }
  }
} catch {}

function scheduleDiskMetaSave() {
  if (diskMetaSaveTimer) return;
  diskMetaSaveTimer = setTimeout(async () => {
    diskMetaSaveTimer = null;
    try {
      await fs.promises.mkdir(uploadsDir, { recursive: true });
      await fs.promises.writeFile(DISK_META_FILE, JSON.stringify(diskMetaMap));
    } catch {}
  }, 300);
}

function createDiskEntry(filename, stat) {
  const meta = diskMetaMap[filename];
  const uploadedAtMs = (meta && meta.uploadedAtMs) || stat.birthtimeMs || stat.mtimeMs || Date.now();
  const originalName = (meta && meta.originalName) || filename;
  return {
    _id: filename,
    fileName: filename,
    originalName,
    sizeBytes: stat.size || 0,
    uploadedAtMs,
    uploadedAt: new Date(uploadedAtMs).toISOString(),
  };
}

function rebuildDiskCatalogFromMap() {
  let bytes = 0;
  const arr = new Array(diskCacheByName.size);
  let i = 0;
  for (const entry of diskCacheByName.values()) {
    arr[i++] = entry;
    bytes += entry.sizeBytes;
  }
  arr.sort((a, b) => b.uploadedAtMs - a.uploadedAtMs);
  diskCatalog = arr;
  diskTotalBytes = bytes;
  diskCacheReady = true;
}

async function refreshDiskCache(force = false) {
  const now = Date.now();
  if (!force && diskCacheReady && (now - diskCacheLastScan) < DISK_CACHE_TTL_MS) {
    return diskCatalog;
  }
  if (diskCacheScanPromise) {
    return diskCacheScanPromise;
  }

  diskCacheScanPromise = (async () => {
    try {
      await fs.promises.mkdir(uploadsDir, { recursive: true });
      const entries = await fs.promises.readdir(uploadsDir);
      const present = new Set();
      const missing = [];

      for (let i = 0; i < entries.length; i++) {
        const name = entries[i];
        if (!name || name.startsWith('.')) continue;
        present.add(name);
        if (!diskCacheByName.has(name)) {
          missing.push(name);
        }
      }

      let changed = false;

      // Drop removed files
      for (const existingName of diskCacheByName.keys()) {
        if (!present.has(existingName)) {
          diskCacheByName.delete(existingName);
          changed = true;
        }
      }

      // Stat only newly discovered files in parallel batches
      for (let i = 0; i < missing.length; i += STAT_BATCH_SIZE) {
        const batch = missing.slice(i, i + STAT_BATCH_SIZE);
        const results = await Promise.all(
          batch.map(async (filename) => {
            try {
              const stat = await fs.promises.stat(path.join(uploadsDir, filename));
              if (!stat.isFile()) return null;
              return createDiskEntry(filename, stat);
            } catch {
              return null;
            }
          })
        );
        for (let j = 0; j < results.length; j++) {
          const entry = results[j];
          if (entry) {
            diskCacheByName.set(entry.fileName, entry);
            changed = true;
          }
        }
      }

      if (changed || !diskCacheReady) {
        rebuildDiskCatalogFromMap();
      }
      diskCacheLastScan = Date.now();
    } catch (err) {
      console.warn('⚠️ Disk cache refresh error:', err.message);
    } finally {
      diskCacheScanPromise = null;
    }
    return diskCatalog;
  })();

  return diskCacheScanPromise;
}

function addDiskCacheEntry(file, originalName) {
  if (!file || !file.filename) return;
  const uploadedAtMs = Date.now();
  const resolvedName = originalName || file.originalname || file.filename;
  const existing = diskCacheByName.get(file.filename);
  const entry = {
    _id: file.filename,
    fileName: file.filename,
    originalName: resolvedName,
    sizeBytes: file.size || 0,
    uploadedAtMs,
    uploadedAt: new Date(uploadedAtMs).toISOString(),
  };
  diskMetaMap[file.filename] = { originalName: resolvedName, uploadedAtMs };
  scheduleDiskMetaSave();
  diskCacheByName.set(file.filename, entry);
  if (existing) {
    diskTotalBytes -= existing.sizeBytes;
    const idx = diskCatalog.findIndex(p => p.fileName === file.filename);
    if (idx !== -1) diskCatalog.splice(idx, 1);
  }
  diskTotalBytes += entry.sizeBytes;
  diskCatalog.unshift(entry);
  diskCacheReady = true;
}

function removeDiskCacheEntry(filename) {
  if (diskMetaMap[filename]) {
    delete diskMetaMap[filename];
    scheduleDiskMetaSave();
  }
  const existing = diskCacheByName.get(filename);
  if (!existing) return;
  diskCacheByName.delete(filename);
  diskTotalBytes = Math.max(0, diskTotalBytes - existing.sizeBytes);
  const idx = diskCatalog.findIndex(p => p.fileName === filename);
  if (idx !== -1) diskCatalog.splice(idx, 1);
}

function clearDiskCache() {
  diskMetaMap = Object.create(null);
  scheduleDiskMetaSave();
  diskCacheByName.clear();
  diskCatalog = [];
  diskTotalBytes = 0;
  diskCacheReady = true;
  diskCacheLastScan = Date.now();
}

function buildPhotoUrl(baseUrl, fileName) {
  return `${baseUrl}/uploads/${encodeURIComponent(fileName)}`;
}

function formatDiskPhoto(entry, baseUrl) {
  return {
    _id: entry._id,
    fileName: entry.fileName,
    originalName: entry.originalName,
    sizeBytes: entry.sizeBytes,
    url: buildPhotoUrl(baseUrl, entry.fileName),
    uploadedAt: entry.uploadedAt,
  };
}

// Check if MongoDB is actually ready
function isDbReady() {
  return USE_MONGODB && mongoose.connection.readyState === 1;
}

// Auto-sync fallback photos from disk to MongoDB
async function syncDiskPhotosToMongo() {
  if (!isDbReady()) return;
  try {
    const diskFiles = fs.readdirSync(uploadsDir).filter(f => !f.startsWith('.'));
    let synced = 0;
    for (const filename of diskFiles) {
      const exists = await Photo.findOne({ fileName: filename });
      if (!exists) {
        const stat = fs.statSync(path.join(uploadsDir, filename));
        await Photo.create({
          fileName: filename,
          originalName: filename,
          mimeType: 'image/jpeg',
          sizeBytes: stat.size,
          storagePath: path.join(uploadsDir, filename),
          url: `/uploads/${filename}`,
          uploadedAt: stat.mtime || new Date(),
        });
        synced++;
      }
    }
    if (synced > 0) {
      console.log(`✅ Synced ${synced} disk photos into MongoDB Atlas`);
    }
  } catch (err) {
    console.warn('⚠️ Sync disk photos to Mongo error:', err.message);
  }
}

// Connect to MongoDB with auto-retry (only if enabled)
function connectMongoDB() {
  if (!USE_MONGODB || isDbReady() || isMongoConnecting) return;
  isMongoConnecting = true;
  console.log('🔄 Connecting to MongoDB Atlas...');

  mongoose.connect(MONGODB_URI, {
    serverSelectionTimeoutMS: 30000,
    connectTimeoutMS: 30000,
    socketTimeoutMS: 45000,
  })
    .then(() => {
      isMongoConnecting = false;
      console.log('✅ Connected to MongoDB Atlas successfully:', MONGODB_URI.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@'));
      syncDiskPhotosToMongo();
    })
    .catch((err) => {
      isMongoConnecting = false;
      console.warn('⚠️ MongoDB connection warning:', err.message);
      console.warn('👉 Server will continue running with disk fallback! Retrying in 10s...');
      setTimeout(connectMongoDB, 10000);
    });
}

if (USE_MONGODB) {
  mongoose.connection.on('connected', () => {
    console.log('✅ MongoDB connection event: CONNECTED');
    syncDiskPhotosToMongo();
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('⚠️ MongoDB connection event: DISCONNECTED. Reconnecting...');
    setTimeout(connectMongoDB, 5000);
  });

  mongoose.connection.on('error', (err) => {
    console.warn('⚠️ MongoDB connection error event:', err.message);
  });

  // Initial connection
  connectMongoDB();
} else {
  console.log('\n============================================================');
  console.log('⚡ PURE LOCAL DISK MODE ACTIVE');
  console.log('📁 Images are saved directly to: server/uploads/');
  console.log('📦 ZIP download is enabled via /api/photos/download-all');
  console.log('🚀 No MongoDB required - Instant & 100% Offline');
  console.log('============================================================\n');
}

// Configure Multer storage
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname) || '.jpg';
    const uniqueSuffix = `${Date.now()}_${Math.round(Math.random() * 1e9)}`;
    cb(null, `photo_${uniqueSuffix}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB per photo
  },
});

// Helper: Get local network IP address
function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// ============================================================
//  API ROUTES
// ============================================================

/**
 * Health check & status endpoint
 */
app.get('/api/status', async (req, res) => {
  const ready = isDbReady();
  let photoCount = 0;
  let totalSizeBytes = 0;

  if (ready) {
    try {
      const [count, agg] = await Promise.all([
        Photo.countDocuments(),
        Photo.aggregate([{ $group: { _id: null, totalBytes: { $sum: '$sizeBytes' } } }]),
      ]);
      photoCount = count;
      totalSizeBytes = (agg[0] && agg[0].totalBytes) || 0;
    } catch {
      photoCount = fallbackPhotos.length;
    }
  } else {
    // Reconnection attempt in background if not connected
    connectMongoDB();
    await refreshDiskCache(false);
    photoCount = diskCatalog.length;
    totalSizeBytes = diskTotalBytes;
  }

  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  res.json({
    status: 'ok',
    serverTime: new Date().toISOString(),
    mongoConnected: ready,
    mongoState: states[mongoose.connection.readyState] || 'unknown',
    mongoUri: MONGODB_URI.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@'),
    totalPhotos: photoCount,
    totalSizeBytes,
    cacheReady: ready ? true : diskCacheReady,
    port: PORT,
    hostIp: getLocalIpAddress(),
    publicUrl: PUBLIC_URL,
  });
});

/**
 * DB diagnostics endpoint to inspect exact MongoDB connection status and errors
 */
app.get('/api/db-diagnostics', async (req, res) => {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const stateStr = states[mongoose.connection.readyState] || 'unknown';
  let pingResult = null;
  let errorMsg = null;

  try {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(MONGODB_URI, {
        serverSelectionTimeoutMS: 15000,
        connectTimeoutMS: 15000,
      });
    }
    const adminDb = mongoose.connection.db.admin();
    pingResult = await adminDb.ping();
  } catch (err) {
    errorMsg = err.message;
  }

  let dbPhotos = 0;
  try {
    if (mongoose.connection.readyState === 1) {
      dbPhotos = await Photo.countDocuments();
    }
  } catch (err) {
    dbPhotos = -1;
  }

  res.json({
    readyState: mongoose.connection.readyState,
    state: stateStr,
    mongoConnected: mongoose.connection.readyState === 1,
    ping: pingResult,
    error: errorMsg,
    totalPhotosInDb: dbPhotos,
    mongoUri: MONGODB_URI.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@'),
  });
});

/**
 * Upload single photo from Android app
 * Accepts multipart/form-data with field name 'photo' or 'file'
 */
app.post('/api/upload', (req, res) => {
  upload.any()(req, res, async (err) => {
    if (err) {
      console.error('Multer error:', err);
      return res.status(400).json({ success: false, error: err.message });
    }

    const file = (req.files && req.files.length > 0) ? req.files[0] : req.file;

    if (!file) {
      console.warn('Upload received but no file found. Headers:', req.headers['content-type']);
      return res.status(400).json({ success: false, error: 'No image file uploaded' });
    }

    const baseUrl = getBaseUrl(req);
    const photoUrl = `${baseUrl}/uploads/${file.filename}`;
    const originalName = req.body.originalName || file.originalname || file.filename;
    const devicePhotoId = req.body.id || req.body.devicePhotoId || '';
    const dateAdded = req.body.dateAdded ? new Date(Number(req.body.dateAdded) * 1000) : new Date();

    const photoData = {
      fileName: file.filename,
      originalName,
      devicePhotoId: String(devicePhotoId),
      mimeType: file.mimetype || 'image/jpeg',
      sizeBytes: file.size,
      storagePath: file.path,
      url: photoUrl,
      deviceDateAdded: dateAdded,
      uploadedAt: new Date(),
    };

    if (!isDbReady()) {
      connectMongoDB();
    }

    if (isDbReady()) {
      try {
        const photoDoc = await Photo.create(photoData);
        console.log(`✅ Photo saved to MongoDB Atlas: ${originalName} (ID: ${photoDoc._id})`);
        return res.status(201).json({
          success: true,
          message: 'Photo uploaded and saved to MongoDB Atlas',
          storage: 'mongodb',
          photo: photoDoc,
        });
      } catch (dbErr) {
        console.warn('MongoDB save error, keeping in disk fallback:', dbErr.message);
      }
    }

    // Fallback mode
    addDiskCacheEntry(file, originalName);
    const fallbackItem = { ...photoData, _id: file.filename };
    fallbackPhotos.unshift(fallbackItem);

    return res.status(201).json({
      success: true,
      message: 'Photo uploaded to disk & local cache (MongoDB offline)',
      storage: 'disk_fallback',
      photo: fallbackItem,
    });
  });
});

/**
 * Upload multiple photos in one batch
 */
app.post('/api/upload-batch', upload.array('photos', 50), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded' });
    }

    const baseUrl = getBaseUrl(req);
    const savedPhotos = [];

    for (const file of req.files) {
      const photoUrl = `${baseUrl}/uploads/${file.filename}`;
      const photoData = {
        fileName: file.filename,
        originalName: file.originalname,
        mimeType: file.mimetype || 'image/jpeg',
        sizeBytes: file.size,
        storagePath: file.path,
        url: photoUrl,
        uploadedAt: new Date(),
      };

      if (isDbReady()) {
        try {
          const doc = await Photo.create(photoData);
          savedPhotos.push(doc);
          continue;
        } catch (e) {
          console.warn('Batch DB save error:', e.message);
        }
      }

      addDiskCacheEntry(file, file.originalname);
      const fallbackItem = { ...photoData, _id: file.filename };
      fallbackPhotos.unshift(fallbackItem);
      savedPhotos.push(fallbackItem);
    }

    res.status(201).json({
      success: true,
      count: savedPhotos.length,
      photos: savedPhotos,
    });
  } catch (err) {
    console.error('Batch upload error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Get photos list with fast pagination & optional search
 */
app.get('/api/photos', async (req, res) => {
  try {
    const baseUrl = getBaseUrl(req);
    const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 100, 1000));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const offsetParam = req.query.offset !== undefined ? parseInt(req.query.offset, 10) : NaN;
    const offset = Number.isFinite(offsetParam) && offsetParam >= 0 ? offsetParam : (page - 1) * limit;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    if (isDbReady()) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const filter = search
        ? {
            $or: [
              { originalName: { $regex: escaped, $options: 'i' } },
              { fileName: { $regex: escaped, $options: 'i' } },
            ],
          }
        : {};

      const [totalAll, filteredCount, agg, photos] = await Promise.all([
        Photo.countDocuments(),
        search ? Photo.countDocuments(filter) : Promise.resolve(null),
        Photo.aggregate([{ $group: { _id: null, totalBytes: { $sum: '$sizeBytes' } } }]),
        Photo.find(filter).sort({ uploadedAt: -1 }).skip(offset).limit(limit).lean(),
      ]);

      const totalCount = filteredCount !== null ? filteredCount : totalAll;
      const totalSizeBytes = (agg[0] && agg[0].totalBytes) || 0;
      const updatedPhotos = photos.map(p => ({
        ...p,
        url: buildPhotoUrl(baseUrl, p.fileName),
      }));

      return res.json({
        success: true,
        count: updatedPhotos.length,
        total: totalCount,
        totalAll,
        totalSizeBytes,
        page: Math.floor(offset / limit) + 1,
        offset,
        limit,
        hasMore: offset + updatedPhotos.length < totalCount,
        photos: updatedPhotos,
      });
    }

    // Ultra-fast cached local disk mode
    await refreshDiskCache(false);
    const source = search
      ? diskCatalog.filter(p => p.fileName.toLowerCase().includes(search) || p.originalName.toLowerCase().includes(search))
      : diskCatalog;
    const totalCount = source.length;
    const slice = source.slice(offset, offset + limit).map(entry => formatDiskPhoto(entry, baseUrl));

    res.json({
      success: true,
      count: slice.length,
      total: totalCount,
      totalAll: diskCatalog.length,
      totalSizeBytes: diskTotalBytes,
      page: Math.floor(offset / limit) + 1,
      offset,
      limit,
      hasMore: offset + slice.length < totalCount,
      photos: slice,
    });
  } catch (err) {
    console.error('Fetch photos error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Delete a photo by ID or filename
 */
app.delete('/api/photos/:id', async (req, res) => {
  try {
    const { id } = req.params;
    let photo = null;

    if (isDbReady() && mongoose.isValidObjectId(id)) {
      photo = await Photo.findByIdAndDelete(id);
    }

    const filename = path.basename(photo ? photo.fileName : id);
    const filePath = path.join(uploadsDir, filename);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    removeDiskCacheEntry(filename);
    fallbackPhotos = fallbackPhotos.filter(p => p._id !== id && p.fileName !== filename);

    res.json({ success: true, message: 'Photo deleted successfully' });
  } catch (err) {
    console.error('Delete error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Delete all photos
 */
app.delete('/api/photos', async (req, res) => {
  try {
    if (isDbReady()) {
      await Photo.deleteMany({});
    }

    const files = fs.readdirSync(uploadsDir);
    for (const file of files) {
      if (!file.startsWith('.')) {
        try {
          fs.unlinkSync(path.join(uploadsDir, file));
        } catch {}
      }
    }

    clearDiskCache();
    fallbackPhotos = [];
    res.json({ success: true, message: 'All photos deleted from server' });
  } catch (err) {
    console.error('Clear error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Download all uploaded photos as a single high-speed ZIP archive
 */
app.get(['/api/photos/download-all', '/api/download-all'], async (req, res) => {
  try {
    const files = fs.readdirSync(uploadsDir).filter(f => !f.startsWith('.'));

    if (files.length === 0) {
      return res.status(404).json({ success: false, error: 'No photos to download' });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const zipFilename = `All_Photos_Backup_${timestamp}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);

    const archive = archiver('zip', {
      zlib: { level: 5 } // Fast balanced compression
    });

    archive.on('error', (err) => {
      console.error('Archiver error:', err);
      if (!res.headersSent) {
        res.status(500).send({ error: err.message });
      }
    });

    archive.pipe(res);

    for (const filename of files) {
      const filePath = path.join(uploadsDir, filename);
      if (fs.existsSync(filePath)) {
        archive.file(filePath, { name: filename });
      }
    }

    await archive.finalize();
  } catch (err) {
    console.error('Download-all error:', err);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: err.message });
    }
  }
});

/**
 * Download single photo with original filename
 */
app.get('/api/photos/:id/download', async (req, res) => {
  try {
    const { id } = req.params;
    let photo = null;
    if (isDbReady() && mongoose.isValidObjectId(id)) {
      photo = await Photo.findById(id);
    }
    const filename = path.basename(photo ? photo.fileName : id);
    const diskEntry = diskCacheByName.get(filename);
    const downloadName = (photo && photo.originalName) || (diskEntry && diskEntry.originalName) || filename;
    const filePath = path.join(uploadsDir, filename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).send('Photo not found');
    }

    res.download(filePath, downloadName);
  } catch (err) {
    console.error('Single download error:', err);
    res.status(500).send('Error downloading photo');
  }
});

// Start HTTP Server
httpServer.listen(PORT, '0.0.0.0', () => {
  const localIp = getLocalIpAddress();
  console.log('\n============================================================');
  console.log('🚀 GALLERY SERVER RUNNING (Node.js + Express + MongoDB)');
  console.log('============================================================');
  console.log(`💻 Local Web Dashboard:   http://localhost:${PORT}`);
  console.log(`☁️  Live Cloud URL:        ${PUBLIC_URL}`);
  console.log(`📱 Wi-Fi (Android Phone):  http://${localIp}:${PORT}`);
  console.log(`🤖 Android Emulator:       http://10.0.2.2:${PORT}`);
  console.log('============================================================\n');

  // Pre-warm disk catalog cache asynchronously so the first page load is instant
  if (!USE_MONGODB) {
    const t0 = Date.now();
    refreshDiskCache(true).then((list) => {
      console.log(`⚡ Disk cache ready: ${list.length} photos indexed in ${Date.now() - t0}ms`);
    });
  }
});
