import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import tls from "tls";

/* ────────────────────────────────────────────── */
/* Node 22 + OpenSSL 3 TLS compatibility fix      */
/* (Atlas uses older cipher suites that Node 22   */
/*  rejects by default — this relaxes that)       */
/* ────────────────────────────────────────────── */
const _origCreate = tls.createSecureContext;
tls.createSecureContext = (opts = {}) =>
  _origCreate({ ...opts, minVersion: "TLSv1.2", maxVersion: "TLSv1.3" });

/* ────────────────────────────────────────────── */
/* Path Setup                                     */
/* ────────────────────────────────────────────── */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/* ────────────────────────────────────────────── */
/* App Setup                                      */
/* ────────────────────────────────────────────── */

const app = express();
app.use(cors());
app.use(express.json());

/* ────────────────────────────────────────────── */
/* MongoDB Connection                             */
/* ────────────────────────────────────────────── */

const MONGO_URI =
  "mongodb+srv://xolinxiweni_db_user:BU1Ey2pYJ5aAbhcL@funeralcluser.rtbfehe.mongodb.net/remembrance?retryWrites=true&w=majority";

async function connectDB() {
  try {
    await mongoose.connect(MONGO_URI, {
      serverSelectionTimeoutMS: 15000,
      socketTimeoutMS: 45000,
      // Allows Node 22 / OpenSSL 3 to complete the TLS handshake with Atlas
      tlsAllowInvalidCertificates: false,
      ssl: true,
    });
    console.log("🟢 MongoDB connected");
  } catch (err) {
    console.error("❌ MongoDB connection failed:", err.message);
    // Retry after 5 s so nodemon restarts don't permanently break the connection
    console.log("⏳ Retrying in 5 s…");
    setTimeout(connectDB, 5000);
  }
}

connectDB();

/* Re-connect on runtime disconnects */
mongoose.connection.on("disconnected", () => {
  console.warn("⚠️  MongoDB disconnected — reconnecting…");
  setTimeout(connectDB, 3000);
});

/* ────────────────────────────────────────────── */
/* Schema                                         */
/* ────────────────────────────────────────────── */

const mediaSchema = new mongoose.Schema({
  originalName: String,
  filename: String,
  mimetype: String,
  size: Number,
  type: String,
  uploadedBy: String,
  caption: String,
  uploadedAt: { type: Date, default: Date.now },
  status: { type: String, default: "complete" },
  uploadId: String,
  totalChunks: Number,
  receivedChunks: [Number],
});

const Media = mongoose.model("Media", mediaSchema);

/* ────────────────────────────────────────────── */
/* Directories                                    */
/* ────────────────────────────────────────────── */

const UPLOADS_DIR = path.join(__dirname, "uploads");
const CHUNKS_DIR = path.join(__dirname, "chunks");

[UPLOADS_DIR, CHUNKS_DIR].forEach((dir) =>
  fs.mkdirSync(dir, { recursive: true })
);

/* Serve uploads with proper Range support (needed for video streaming) */
app.use(
  "/uploads",
  (req, res, next) => {
    res.setHeader("Accept-Ranges", "bytes");
    next();
  },
  express.static(UPLOADS_DIR)
);

/* ────────────────────────────────────────────── */
/* Regular Upload Storage (small files)           */
/* ────────────────────────────────────────────── */

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, unique + path.extname(file.originalname));
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024 * 1024 },
});

/* ────────────────────────────────────────────── */
/* Chunk Upload Storage                           */
/* ────────────────────────────────────────────── */

const chunkStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadId = req.query.uploadId;
    if (!uploadId) return cb(new Error("Missing uploadId"));

    const dir = path.join(CHUNKS_DIR, uploadId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },

  filename: (req, file, cb) => {
    const chunkIndex = req.query.chunkIndex;
    if (chunkIndex === undefined) return cb(new Error("Missing chunkIndex"));
    cb(null, `chunk-${chunkIndex}`);
  },
});

const chunkUpload = multer({ storage: chunkStorage });

/* ────────────────────────────────────────────── */
/* Middleware: guard DB-dependent routes          */
/* ────────────────────────────────────────────── */

function requireDB(req, res, next) {
  if (mongoose.connection.readyState !== 1) {
    return res
      .status(503)
      .json({ error: "Database not ready — please try again shortly." });
  }
  next();
}

/* ────────────────────────────────────────────── */
/* Routes                                         */
/* ────────────────────────────────────────────── */

app.get("/", (req, res) => {
  res.json({
    message: "💐 Remembrance Server Running",
    db: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
  });
});

/* ── Get Media ─────────────────────────────────────────────────────────────── */

app.get("/media", requireDB, async (req, res) => {
  try {
    const media = await Media.find({ status: "complete" }).sort({ uploadedAt: -1 });
    res.json(media);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ── Delete Media ──────────────────────────────────────────────────────────── */

app.delete("/media/:id", requireDB, async (req, res) => {
  try {
    const item = await Media.findById(req.params.id);
    if (!item) return res.status(404).json({ error: "Not found" });

    const filePath = path.join(UPLOADS_DIR, item.filename);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

    await Media.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ── Update Caption ────────────────────────────────────────────────────────── */

app.patch("/media/:id", requireDB, async (req, res) => {
  try {
    const updated = await Media.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ── Init Chunk Upload ─────────────────────────────────────────────────────── */

app.post("/upload/init", requireDB, async (req, res) => {
  try {
    const { originalName, mimetype, totalChunks, uploadedBy, caption } = req.body;

    const uploadId = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(originalName);
    const filename = `${uploadId}${ext}`;
    const type = mimetype.startsWith("video") ? "video" : "photo";

    const doc = await Media.create({
      originalName,
      filename,
      mimetype,
      type,
      uploadedBy: uploadedBy || "Family Member",
      caption: caption || "",
      status: "chunking",
      uploadId,
      totalChunks: parseInt(totalChunks),
      receivedChunks: [],
    });

    res.json({ uploadId, mediaId: doc._id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ── Receive Chunk ─────────────────────────────────────────────────────────── */

app.post("/upload/chunk", chunkUpload.single("chunk"), requireDB, async (req, res) => {
  try {
    const uploadId = req.query.uploadId;
    const chunkIndex = parseInt(req.query.chunkIndex);

    await Media.findOneAndUpdate(
      { uploadId },
      { $addToSet: { receivedChunks: chunkIndex } }
    );

    res.json({ received: chunkIndex });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ── Complete Upload ───────────────────────────────────────────────────────── */

app.post("/upload/complete", requireDB, async (req, res) => {
  try {
    const { uploadId } = req.body;
    const doc = await Media.findOne({ uploadId });

    if (!doc) return res.status(404).json({ error: "Upload not found" });

    const chunkDir = path.join(CHUNKS_DIR, uploadId);
    const finalPath = path.join(UPLOADS_DIR, doc.filename);
    const writeStream = fs.createWriteStream(finalPath);

    for (let i = 0; i < doc.totalChunks; i++) {
      const chunkPath = path.join(chunkDir, `chunk-${i}`);
      if (!fs.existsSync(chunkPath)) throw new Error(`Missing chunk ${i}`);
      writeStream.write(fs.readFileSync(chunkPath));
    }

    writeStream.end();

    writeStream.on("finish", async () => {
      fs.rmSync(chunkDir, { recursive: true, force: true });
      const stats = fs.statSync(finalPath);

      await Media.updateOne(
        { uploadId },
        { status: "complete", size: stats.size, receivedChunks: [] }
      );

      const updated = await Media.findOne({ uploadId });
      res.json(updated);
    });

    writeStream.on("error", (err) => {
      res.status(500).json({ error: err.message });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ── Upload Progress ───────────────────────────────────────────────────────── */

app.get("/upload/progress/:uploadId", requireDB, async (req, res) => {
  try {
    const doc = await Media.findOne({ uploadId: req.params.uploadId });
    if (!doc) return res.status(404).json({ error: "Not found" });

    res.json({
      received: doc.receivedChunks.length,
      total: doc.totalChunks,
      percent: Math.round((doc.receivedChunks.length / doc.totalChunks) * 100),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ────────────────────────────────────────────── */
/* Start Server                                   */
/* ────────────────────────────────────────────── */

app.listen(7000, () => {
  console.log("💐 Remembrance server running on port 7000");
});