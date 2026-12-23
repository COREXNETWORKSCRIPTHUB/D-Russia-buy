const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

// รองรับ Persistent Disk บน Render โดยตั้งค่า Env Variable ชื่อ DATA_DIR (เช่น /var/data)
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : process.env.DATA_DIR
    ? path.join(DATA_DIR, 'uploads')
    : path.join(__dirname, 'uploads');

const DB_FILE = path.join(DATA_DIR, 'videos.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2), 'utf8');
}

function readVideos() {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Error reading videos DB:', err);
    return [];
  }
}

function writeVideos(videos) {
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(videos, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR));

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || (
      file.fieldname === 'thumbnail' ? '.jpg' : '.mp4'
    );
    const safeExt = ext.replace(/[^a-z0-9.]/g, '');
    const unique = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    cb(null, `${file.fieldname}-${unique}${safeExt}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 200 * 1024 * 1024 // สูงสุด 200 MB ต่อไฟล์
  },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'thumbnail') {
      if (file.mimetype && file.mimetype.startsWith('image/')) {
        return cb(null, true);
      }
      return cb(new Error('ไฟล์รูปภาพไม่ถูกต้อง กรุณาเลือกไฟล์รูปภาพ (JPG, PNG, WebP, GIF)'));
    }
    if (file.fieldname === 'video') {
      if (file.mimetype && file.mimetype.startsWith('video/')) {
        return cb(null, true);
      }
      return cb(new Error('ไฟล์คลิปไม่ถูกต้อง กรุณาเลือกไฟล์วิดีโอ (MP4, WebM, MOV)'));
    }
    return cb(new Error('ฟิลด์ไฟล์ไม่ถูกต้อง'));
  }
});

// Health check สำหรับ Render
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'D-Russia' });
});

// API: ดึงรายการคลิปทั้งหมด (รองรับค้นหา ?q=...)
app.get('/api/videos', (req, res) => {
  const query = String(req.query.q || '').trim().toLowerCase();
  let videos = readVideos();

  if (query) {
    videos = videos.filter((v) =>
      String(v.title || '').toLowerCase().includes(query)
    );
  }

  videos.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json(videos);
});

// API: ดึงข้อมูลคลิปตาม ID
app.get('/api/videos/:id', (req, res) => {
  const videos = readVideos();
  const found = videos.find((v) => v.id === req.params.id);
  if (!found) {
    return res.status(404).json({ error: 'ไม่พบคลิปที่ต้องการ' });
  }
  return res.json(found);
});

// API: อับโหลดคลิปใหม่
app.post(
  '/api/videos',
  upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'video', maxCount: 1 }
  ]),
  (req, res) => {
    const title = String(req.body.title || '').trim();
    const thumbnailFile = req.files?.thumbnail?.[0];
    const videoFile = req.files?.video?.[0];

    const cleanup = () => {
      if (thumbnailFile && fs.existsSync(thumbnailFile.path)) {
        fs.unlinkSync(thumbnailFile.path);
      }
      if (videoFile && fs.existsSync(videoFile.path)) {
        fs.unlinkSync(videoFile.path);
      }
    };

    if (!title) {
      cleanup();
      return res.status(400).json({ error: 'กรุณาใส่ชื่อคลิป' });
    }
    if (!thumbnailFile) {
      cleanup();
      return res.status(400).json({ error: 'กรุณาใส่ไฟล์รูปภาพปกคลิป' });
    }
    if (!videoFile) {
      cleanup();
      return res.status(400).json({ error: 'กรุณาใส่ไฟล์คลิปวิดีโอ' });
    }

    const newVideo = {
      id: crypto.randomUUID(),
      title,
      thumbnailUrl: `/uploads/${thumbnailFile.filename}`,
      videoUrl: `/uploads/${videoFile.filename}`,
      thumbnailFilename: thumbnailFile.filename,
      videoFilename: videoFile.filename,
      videoSize: videoFile.size,
      createdAt: new Date().toISOString()
    };

    const videos = readVideos();
    videos.unshift(newVideo);
    writeVideos(videos);

    return res.status(201).json(newVideo);
  }
);

// API: ลบคลิป
app.delete('/api/videos/:id', (req, res) => {
  const videos = readVideos();
  const idx = videos.findIndex((v) => v.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'ไม่พบคลิปที่ต้องการลบ' });
  }

  const [removed] = videos.splice(idx, 1);
  writeVideos(videos);

  for (const filename of [removed.thumbnailFilename, removed.videoFilename]) {
    if (filename) {
      const filePath = path.join(UPLOAD_DIR, path.basename(filename));
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
        } catch (err) {
          console.error('Failed to delete file:', filePath, err);
        }
      }
    }
  }

  return res.json({ deleted: true, id: removed.id });
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'ไฟล์มีขนาดใหญ่เกินกำหนด (สูงสุด 200 MB)' });
    }
    return res.status(400).json({ error: err.message });
  }
  if (err) {
    return res.status(400).json({ error: err.message || 'เกิดข้อผิดพลาด' });
  }
  return next();
});

app.listen(PORT, () => {
  console.log(`D-Russia server is running on http://localhost:${PORT}`);
  console.log(`DATA_DIR: ${DATA_DIR}`);
  console.log(`UPLOAD_DIR: ${UPLOAD_DIR}`);
});
