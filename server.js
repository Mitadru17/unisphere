require("dotenv").config();

const express = require("express");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { AsyncLocalStorage } = require("node:async_hooks");
const primaryDb = require("./database");
const { DEMO_STUDENT, DEMO_ADMIN, isDemoWorkspace, openLocalDemoDatabase } = require("./demo-workspace");
const { createScopedDemoDatabase } = require("./demo-sql");
const { createMediaStorage } = require("./media-storage");

const requestDatabase = new AsyncLocalStorage();
const primaryIsDemo = isDemoWorkspace(primaryDb);
let demoDb;
function getDemoDatabase() {
    if (demoDb) return demoDb;
    if (primaryIsDemo) return primaryDb;
    if (process.env.DEMO_DATABASE_URL && process.env.DEMO_AUTH_TOKEN) {
        const Database = require("libsql");
        const candidate = new Database(process.env.DEMO_DATABASE_URL, { authToken: process.env.DEMO_AUTH_TOKEN });
        if (!isDemoWorkspace(candidate)) {
            candidate.close();
            throw new Error("The demo database has not been seeded.");
        }
        candidate.pragma("foreign_keys = ON");
        demoDb = candidate;
        return demoDb;
    }
    if (process.env.TURSO_DATABASE_URL && primaryDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'demo_app_schema'").get()) {
        const version = primaryDb.prepare("SELECT version FROM demo_app_schema WHERE id = 1").get()?.version;
        if (version === 1) {
            const Database = require("libsql");
            const connection = new Database(process.env.TURSO_DATABASE_URL, { authToken: process.env.TURSO_AUTH_TOKEN });
            connection.pragma("foreign_keys = ON");
            demoDb = createScopedDemoDatabase(connection);
            return demoDb;
        }
    }
    if (process.env.VERCEL) return null;
    demoDb = openLocalDemoDatabase();
    return demoDb;
}
const db = new Proxy(primaryDb, {
    get(_target, property) {
        const active = requestDatabase.getStore()?.database || primaryDb;
        const value = active[property];
        return typeof value === "function" ? value.bind(active) : value;
    }
});

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const bundledUploadsDir = path.join(__dirname, "uploads");
const UPLOADS_DIR = process.env.UPLOADS_DIR || (process.env.VERCEL ? path.join("/tmp", "uploads") : bundledUploadsDir);
const mainMedia = createMediaStorage(db, UPLOADS_DIR, Boolean(process.env.TURSO_DATABASE_URL));
const demoMedia = createMediaStorage(db, UPLOADS_DIR, true);
const mediaStorage = () => requestDatabase.getStore()?.demo ? demoMedia : mainMedia;
const persistUpload = file => mediaStorage().persist(file);
const MAIL_MODE = process.env.MAIL_MODE || "smtp";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const ONBOARDING_TTL_MS = 30 * 60 * 1000; // 30 minutes
const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OTP_COOLDOWN_MS = Number(process.env.OTP_COOLDOWN_MS ?? 30_000);
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_SENDS_WINDOW = 5;
const OTP_WINDOW_MS = 15 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;

const profileUploadDir = path.join(UPLOADS_DIR, "profiles");
const postUploadDir = path.join(UPLOADS_DIR, "posts");
const storyUploadDir = path.join(UPLOADS_DIR, "stories");
const fileUploadDir = path.join(UPLOADS_DIR, "files");
const marketplaceUploadDir = path.join(UPLOADS_DIR, "marketplace");
for (const dir of [profileUploadDir, postUploadDir, storyUploadDir, fileUploadDir, marketplaceUploadDir]) {
    fs.mkdirSync(dir, { recursive: true });
}

app.locals.sentEmails = [];
app.locals.closeDemoDatabase = () => {
    if (demoDb && demoDb !== primaryDb) demoDb.close();
    demoDb = undefined;
};

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: true, limit: "256kb" }));
const primaryAuthRoutes = new Set(["/api/login", "/api/register", "/api/send-otp", "/api/verify-otp", "/api/forgot-password", "/api/reset-password"]);
app.use((req, res, next) => {
    const demoLogin = req.path === "/api/demo-login";
    const demoSession = parseCookies(req).jis_session?.startsWith("demo_");
    const useDemo = demoLogin || (demoSession && !primaryAuthRoutes.has(req.path));
    if (!useDemo) return next();
    const database = getDemoDatabase();
    if (!database) return res.status(503).json({ success: false, message: "The demo workspace hasn't been connected yet." });
    requestDatabase.run({ database, demo: true }, next);
});
app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    next();
});

/* =====================================================
   UTILITIES
===================================================== */

function normalizeEmail(value) {
    return String(value || "").trim().toLowerCase();
}

function normalizeTimestamp(ts) {
    if (!ts) return null;
    const str = String(ts).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) {
        return str.replace(" ", "T") + "Z";
    }
    return str;
}

function sha256(value) {
    return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function parseCookies(req) {
    const header = req.headers.cookie || "";
    const out = {};
    for (const part of header.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (key) {
            try { out[key] = decodeURIComponent(val); } catch { /* Ignore malformed cookies. */ }
        }
    }
    return out;
}

function setCookie(res, name, value, { maxAgeSeconds = null, httpOnly = true } = {}) {
    const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Lax"];
    if (httpOnly) parts.push("HttpOnly");
    if (process.env.COOKIE_SECURE === "1" || process.env.VERCEL === "1") parts.push("Secure");
    if (maxAgeSeconds !== null) {
        parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
        if (maxAgeSeconds === 0) {
            parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
        }
    }
    res.append("Set-Cookie", parts.join("; "));
}

function clearCookie(res, name) {
    setCookie(res, name, "", { maxAgeSeconds: 0 });
}

function safeUnlink(filePath) {
    if (!filePath) return;
    try {
        mediaStorage().remove(filePath);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
        // Ignore cleanup errors
    }
}

function verifyImageMagicBytes(filePath, declaredMime) {
    let fd;
    try {
        fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(12);
        const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
        if (bytesRead < 4) return false;
        const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
        const isPng =
            bytesRead >= 8 &&
            buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
            buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
        const isWebp =
            bytesRead >= 12 &&
            buf.subarray(0, 4).toString("ascii") === "RIFF" &&
            buf.subarray(8, 12).toString("ascii") === "WEBP";
        if (declaredMime === "image/jpeg") return isJpeg;
        if (declaredMime === "image/png") return isPng;
        if (declaredMime === "image/webp") return isWebp;
        return isJpeg || isPng || isWebp;
    } catch {
        return false;
    } finally {
        if (fd !== undefined) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

function verifyVideoMagicBytes(filePath, declaredMime) {
    let fd;
    try {
        fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(16);
        const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
        if (bytesRead < 8) return false;
        const isMp4 = buf.subarray(4, 8).toString("ascii") === "ftyp";
        const isWebm =
            buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
        if (declaredMime === "video/mp4") return isMp4;
        if (declaredMime === "video/webm") return isWebm;
        return isMp4 || isWebm;
    } catch {
        return false;
    } finally {
        if (fd !== undefined) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

function verifyDocumentMagicBytes(filePath, declaredMime) {
    let fd;
    try {
        fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(64);
        const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
        if (bytesRead < 1) return false;
        const isPdf = bytesRead >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
        const isZip =
            bytesRead >= 4 &&
            buf[0] === 0x50 && buf[1] === 0x4b &&
            (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
            (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08);
        if (declaredMime === "application/pdf") return isPdf;
        if (
            declaredMime === "application/zip" ||
            declaredMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
            declaredMime === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
            declaredMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ) {
            return isZip;
        }
        if (declaredMime === "text/plain" || declaredMime === "text/csv") {
            for (let i = 0; i < bytesRead; i++) {
                if (buf[i] === 0x00) return false;
            }
            return true;
        }
        return false;
    } catch {
        return false;
    } finally {
        if (fd !== undefined) {
            try { fs.closeSync(fd); } catch {}
        }
    }
}

function computeProfileCompletion(user) {
    const checks = [
        { key: "fullName", done: Boolean(user.full_name?.trim()) },
        {
            key: "academic",
            done: Boolean(
                user.department?.trim() &&
                user.course?.trim() &&
                user.semester?.trim() &&
                user.section?.trim()
            )
        },
        { key: "bio", done: Boolean(user.bio?.trim()) },
        { key: "interests", done: Boolean(user.interests?.trim()) },
        { key: "profilePicture", done: Boolean(user.profile_picture?.trim()) },
        { key: "coverPhoto", done: Boolean(user.cover_photo?.trim()) }
    ];
    const doneCount = checks.filter(c => c.done).length;
    return {
        percent: Math.round((doneCount / checks.length) * 100),
        missingFields: checks.filter(c => !c.done).map(c => c.key)
    };
}

function isOnlineForViewer(userRow) {
    if (!userRow || userRow.pref_presence === 0) return false;
    const last = Number(userRow.last_active_at || 0);
    return last > 0 && (Date.now() - last) < 5 * 60 * 1000;
}

function isBlockedBetween(uidA, uidB) {
    if (!uidA || !uidB || uidA === uidB) return false;
    const row = db.prepare(`
        SELECT 1 FROM user_blocks
        WHERE (blocker_id = ? AND blocked_id = ?)
           OR (blocker_id = ? AND blocked_id = ?)
        LIMIT 1
    `).get(uidA, uidB, uidB, uidA);
    return Boolean(row);
}

function formatUser(user) {
    const profileComplete = Boolean(
        user.full_name?.trim() &&
        user.department?.trim() &&
        user.course?.trim() &&
        user.semester?.trim() &&
        user.section?.trim()
    );
    return {
        id: user.id,
        email: user.email,
        studentId: user.student_id,
        handle: user.handle || null,
        fullName: user.full_name,
        department: user.department,
        course: user.course,
        semester: user.semester,
        section: user.section,
        bio: user.bio,
        interests: user.interests || "",
        profilePicture: user.profile_picture,
        coverPhoto: user.cover_photo || null,
        accountStatus: user.account_status,
        emailVerified: Boolean(user.email_verified),
        profileComplete,
        completion: computeProfileCompletion(user),
        isAdmin: user.is_admin === 1,
        isDemo: Boolean(requestDatabase.getStore()?.demo),
        preferences: {
            visibility: user.pref_visibility === "friends" ? "friends" : "campus",
            presence: user.pref_presence !== 0,
            messages: user.pref_messages === "friends" ? "friends" : "campus",
            notifications: user.pref_notifications !== 0,
            reducedMotion: Boolean(user.pref_reduced_motion)
        }
    };
}

/* =====================================================
   OPTIONAL EXPLICIT ADMIN PROVISIONING (NO HARDCODED PII)
===================================================== */

if (process.env.ADMIN_EMAIL && !primaryIsDemo) {
    try {
        const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
        const existingAdmin = db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(adminEmail);
        if (existingAdmin) {
            db.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").run(existingAdmin.id);
        } else if (process.env.ADMIN_PASSWORD) {
            const adminHash = bcrypt.hashSync(String(process.env.ADMIN_PASSWORD), 10);
            db.prepare(`
                INSERT INTO users (
                    email, student_id, password_hash, email_verified, account_status, is_admin,
                    full_name, department, course, semester, section
                )
                VALUES (?, ?, ?, 1, 'approved', 1, ?, 'Administration', 'Staff', '1', 'A')
            `).run(adminEmail, "ADMIN-001", adminHash, process.env.ADMIN_NAME || "Campus Administrator");
        }
    } catch (error) {
        console.error("Admin provisioning error:", error.message);
    }
}

/* =====================================================
   UPLOAD CONFIGURATION
===================================================== */

const MIME_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
};

const VIDEO_EXTENSIONS = {
    "video/mp4": ".mp4",
    "video/webm": ".webm"
};

const DOC_EXTENSIONS = {
    "application/pdf": ".pdf",
    "text/plain": ".txt",
    "text/csv": ".csv",
    "application/zip": ".zip",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx"
};

function createImageUpload(destDir, maxBytes) {
    const storage = multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, destDir),
        filename: (_req, file, cb) => {
            const ext = MIME_EXTENSIONS[file.mimetype];
            if (!ext) return cb(new Error("Only JPG, PNG, and WebP images are allowed."));
            cb(null, crypto.randomUUID() + ext);
        }
    });
    return multer({
        storage,
        limits: { fileSize: maxBytes },
        fileFilter: (_req, file, cb) => {
            if (!MIME_EXTENSIONS[file.mimetype]) {
                return cb(new Error("Only JPG, PNG, and WebP images are allowed."));
            }
            cb(null, true);
        }
    });
}

const profileUpload = createImageUpload(profileUploadDir, 2 * 1024 * 1024);
const coverUpload = createImageUpload(profileUploadDir, 4 * 1024 * 1024);
const marketplaceUpload = createImageUpload(marketplaceUploadDir, 5 * 1024 * 1024);

const postFieldsUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, file, cb) => {
            if (file.fieldname === "studyFile") return cb(null, fileUploadDir);
            return cb(null, postUploadDir);
        },
        filename: (_req, file, cb) => {
            if (file.fieldname === "studyFile") {
                const ext = DOC_EXTENSIONS[file.mimetype];
                if (!ext) return cb(new Error("Supported study files: PDF, DOCX, PPTX, XLSX, ZIP, TXT, CSV."));
                return cb(null, crypto.randomUUID() + ext);
            }
            const ext = MIME_EXTENSIONS[file.mimetype] || VIDEO_EXTENSIONS[file.mimetype];
            if (!ext) return cb(new Error("Only JPG, PNG, WebP images or MP4/WebM videos are allowed."));
            return cb(null, crypto.randomUUID() + ext);
        }
    }),
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (file.fieldname === "studyFile") {
            if (!DOC_EXTENSIONS[file.mimetype]) {
                return cb(new Error("Supported study files: PDF, DOCX, PPTX, XLSX, ZIP, TXT, CSV."));
            }
            return cb(null, true);
        }
        if (file.fieldname === "postImage") {
            if (!MIME_EXTENSIONS[file.mimetype]) {
                return cb(new Error("Only JPG, PNG, and WebP images are allowed."));
            }
            return cb(null, true);
        }
        if (!MIME_EXTENSIONS[file.mimetype] && !VIDEO_EXTENSIONS[file.mimetype]) {
            return cb(new Error("Only JPG, PNG, WebP images or MP4/WebM videos are allowed."));
        }
        return cb(null, true);
    }
});

const storyMediaUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, storyUploadDir),
        filename: (_req, file, cb) => {
            const ext = MIME_EXTENSIONS[file.mimetype] || VIDEO_EXTENSIONS[file.mimetype];
            if (!ext) return cb(new Error("Stories accept JPG, PNG, WebP images or MP4/WebM videos."));
            cb(null, crypto.randomUUID() + ext);
        }
    }),
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (!MIME_EXTENSIONS[file.mimetype] && !VIDEO_EXTENSIONS[file.mimetype]) {
            return cb(new Error("Stories accept JPG, PNG, WebP images or MP4/WebM videos."));
        }
        cb(null, true);
    }
});

const docUpload = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, fileUploadDir),
        filename: (_req, file, cb) => {
            const ext = DOC_EXTENSIONS[file.mimetype];
            if (!ext) return cb(new Error("Supported files: PDF, DOCX, PPTX, XLSX, ZIP, TXT, CSV."));
            cb(null, crypto.randomUUID() + ext);
        }
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (!DOC_EXTENSIONS[file.mimetype]) {
            return cb(new Error("Supported files: PDF, DOCX, PPTX, XLSX, ZIP, TXT, CSV."));
        }
        cb(null, true);
    }
});

function runSingleUpload(uploader, fieldName, limitLabel) {
    return (req, res, next) => {
        uploader.single(fieldName)(req, res, (err) => {
            if (err) {
                if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
                    return res.status(400).json({
                        success: false,
                        message: `Image exceeds the ${limitLabel} size limit.`
                    });
                }
                return res.status(400).json({
                    success: false,
                    message: err.message || "Invalid image upload."
                });
            }
            if (req.file && !verifyImageMagicBytes(req.file.path, req.file.mimetype)) {
                safeUnlink(req.file.path);
                return res.status(400).json({
                    success: false,
                    message: "Uploaded file is not a valid JPG, PNG, or WebP image."
                });
            }
            next();
        });
    };
}

/* =====================================================
   SESSION & ONBOARDING AUTH HELPERS
===================================================== */

function createSession(userOrId, rememberMe = false) {
    const userRow = typeof userOrId === "object"
        ? userOrId
        : db.prepare("SELECT * FROM users WHERE id = ?").get(userOrId);
    const userId = userRow.id;
    const token = (requestDatabase.getStore()?.demo ? "demo_" : "") + crypto.randomBytes(32).toString("hex");
    const now = Date.now();
    const ttl = rememberMe ? REMEMBER_TTL_MS : SESSION_TTL_MS;
    const expiresAt = now + ttl;
    db.prepare(`
        INSERT INTO sessions (token, user_id, remember_me, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?)
    `).run(token, userId, rememberMe ? 1 : 0, expiresAt, now);
    return { token, expiresAt, ttlSeconds: Math.floor(ttl / 1000) };
}

function getSession(req) {
    const cookies = parseCookies(req);
    const token = cookies.jis_session;
    if (!token) return null;

    let row = db.prepare(`
        SELECT
            s.token,
            s.user_id,
            s.remember_me,
            s.expires_at,
            u.id,
            u.email,
            u.student_id,
            u.handle,
            u.email_verified,
            u.account_status,
            u.is_admin,
            u.full_name,
            u.department,
            u.course,
            u.semester,
            u.section,
            u.bio,
            u.interests,
            u.profile_picture,
            u.cover_photo,
            u.last_active_at,
            u.pref_visibility,
            u.pref_presence,
            u.pref_messages,
            u.pref_notifications,
            u.pref_reduced_motion
        FROM sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.token = ?
    `).get(token);

    if (!row) return null;

    if (Date.now() > row.expires_at) {
        db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
        return null;
    }

    const nowMs = Date.now();
    if (nowMs - Number(row.last_active_at || 0) > 60_000) {
        try {
            db.prepare("UPDATE users SET last_active_at = ? WHERE id = ?").run(nowMs, row.user_id);
            row.last_active_at = nowMs;
        } catch {
            // Non-fatal presence heartbeat
        }
    }

    return {
        token: row.token,
        userId: row.user_id,
        isAdmin: row.is_admin === 1,
        accountStatus: row.account_status,
        emailVerified: row.email_verified === 1,
        rememberMe: row.remember_me === 1,
        user: row
    };
}

function createOnboardingGrant(userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const now = Date.now();
    const expiresAt = now + ONBOARDING_TTL_MS;
    db.prepare("DELETE FROM onboarding_grants WHERE user_id = ?").run(userId);
    db.prepare(`
        INSERT INTO onboarding_grants (token, user_id, expires_at, created_at)
        VALUES (?, ?, ?, ?)
    `).run(token, userId, expiresAt, now);
    return { token, expiresAt, ttlSeconds: Math.floor(ONBOARDING_TTL_MS / 1000) };
}

function getOnboardingGrant(req) {
    const cookies = parseCookies(req);
    const token = cookies.jis_onboarding;
    if (!token) return null;

    let row = db.prepare(`
        SELECT
            g.token,
            g.user_id,
            g.expires_at,
            u.id,
            u.email,
            u.student_id,
            u.email_verified,
            u.account_status,
            u.is_admin,
            u.full_name,
            u.department,
            u.course,
            u.semester,
            u.section,
            u.bio,
            u.profile_picture
        FROM onboarding_grants g
        INNER JOIN users u ON u.id = g.user_id
        WHERE g.token = ?
    `).get(token);

    if (!row) return null;
    if (Date.now() > row.expires_at || row.email_verified !== 1) {
        db.prepare("DELETE FROM onboarding_grants WHERE token = ?").run(token);
        return null;
    }
    return row;
}

function requireLogin(req, res, next) {
    const session = getSession(req);
    if (!session) {
        return res.status(401).json({
            success: false,
            message: "Please sign in to access the campus."
        });
    }
    if (!session.emailVerified || session.accountStatus !== "approved") {
        db.prepare("DELETE FROM sessions WHERE token = ?").run(session.token);
        clearCookie(res, "jis_session");
        return res.status(403).json({
            success: false,
            message: "Your account is not approved for campus access."
        });
    }
    req.userSession = session;
    next();
}

function requireAdmin(req, res, next) {
    const session = getSession(req);
    if (!session) {
        return res.status(401).json({
            success: false,
            message: "Administrator sign-in required."
        });
    }
    if (!session.emailVerified || session.accountStatus !== "approved" || !session.isAdmin) {
        return res.status(403).json({
            success: false,
            message: "Administrator access required."
        });
    }
    req.adminSession = session;
    req.userSession = session;
    next();
}

/* =====================================================
   EMAIL TRANSPORTER (REAL SMTP OR ISOLATED STUB)
===================================================== */

const smtpTransporter = MAIL_MODE === "stub"
    ? null
    : nodemailer.createTransport({
        service: "gmail",
        auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS
        }
    });

async function sendMail({ to, subject, text }) {
    if (process.env.MAIL_FAIL === "1") {
        throw new Error("Simulated mail transport failure.");
    }
    if (MAIL_MODE === "stub") {
        const record = { to, subject, text, sentAt: Date.now() };
        app.locals.sentEmails.push(record);
        return record;
    }
    return smtpTransporter.sendMail({
        from: `"Unisphere" <${process.env.EMAIL_USER}>`,
        to,
        subject,
        text
    });
}

/* =====================================================
   EXPLICIT PUBLIC ASSETS & PROTECTED ROUTES
===================================================== */

const DIST_DIR = path.join(__dirname, "dist");

function resolveBuiltFile(relPath) {
    const distFile = path.join(DIST_DIR, relPath);
    if (fs.existsSync(distFile)) return distFile;
    return path.join(__dirname, relPath);
}

// Protected admin HTML
app.get("/admin/admin.html", (req, res) => {
    const session = getSession(req);
    if (!session || !session.emailVerified || session.accountStatus !== "approved" || !session.isAdmin) {
        return res.redirect("/auth/login.html?next=%2Fadmin%2Fadmin.html");
    }
    res.sendFile(resolveBuiltFile(path.join("admin", "admin.html")));
});

app.get("/admin/admin.css", (_req, res) => {
    const f = resolveBuiltFile(path.join("admin", "admin.css"));
    if (!fs.existsSync(f)) return res.status(404).end();
    res.sendFile(f);
});

app.get("/admin/admin.js", (_req, res) => {
    const f = resolveBuiltFile(path.join("admin", "admin.js"));
    if (!fs.existsSync(f)) return res.status(404).end();
    res.sendFile(f);
});

// Protected campus media (approved members only)
app.get("/uploads/:folder/:filename", (req, res) => {
    const { folder, filename } = req.params;
    if (!["profiles", "posts", "stories", "files", "marketplace"].includes(folder)) {
        return res.status(404).end();
    }
    const session = getSession(req);
    if (!session || !session.emailVerified || session.accountStatus !== "approved") {
        return res.status(401).json({ success: false, message: "Sign in required." });
    }
    const safeName = path.basename(filename);
    if (!safeName || safeName !== filename || safeName.includes("..")) {
        return res.status(400).end();
    }
    const filePath = mediaStorage().resolve(folder, safeName);
    if (!filePath) {
        return res.status(404).end();
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (folder === "files") {
        const ext = path.extname(safeName).toLowerCase();
        if (ext !== ".pdf") {
            res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
        }
    }
    return res.sendFile(filePath);
});

// Explicit public HTML pages (preferring Vite production dist/)
const PUBLIC_HTML_ROUTES = [
    ["/", "index.html"],
    ["/index.html", "index.html"],
    ["/campus.html", "campus.html"],
    ["/auth/login.html", path.join("auth", "login.html")],
    ["/auth/signup.html", path.join("auth", "signup.html")],
    ["/auth/verify.html", path.join("auth", "verify.html")],
    ["/auth/profile-setup.html", path.join("auth", "profile-setup.html")]
];

for (const [route, rel] of PUBLIC_HTML_ROUTES) {
    app.get(route, (_req, res) => {
        res.sendFile(resolveBuiltFile(rel));
    });
}

app.get("/favicon.svg", (_req, res) => {
    const distFav = path.join(DIST_DIR, "favicon.svg");
    const pubFav = path.join(__dirname, "public", "favicon.svg");
    const target = fs.existsSync(distFav) ? distFav : pubFav;
    if (!fs.existsSync(target)) return res.status(404).end();
    res.sendFile(target);
});

app.get("/unisphere-logo.png", (_req, res) => {
    const distLogo = path.join(DIST_DIR, "unisphere-logo.png");
    const pubLogo = path.join(__dirname, "public", "unisphere-logo.png");
    const target = fs.existsSync(distLogo) ? distLogo : pubLogo;
    if (!fs.existsSync(target)) return res.status(404).end();
    res.sendFile(target);
});

// Explicit static directories
app.use("/app-assets", express.static(path.join(DIST_DIR, "app-assets"), { maxAge: "30d" }));
app.use("/assets", express.static(path.join(__dirname, "assets"), { maxAge: "7d" }));
app.use("/auth", express.static(path.join(__dirname, "auth")));
app.use("/css", express.static(path.join(__dirname, "css")));
app.use("/js", express.static(path.join(__dirname, "js")));

/* =====================================================
   OTP & RATE-LIMIT STORES
===================================================== */

function challengeStore(kind) {
    return {
        get(email) {
            const row = db.prepare("SELECT state FROM auth_challenges WHERE kind = ? AND email = ?").get(kind, email);
            return row ? JSON.parse(row.state) : undefined;
        },
        set(email, state) {
            db.prepare(`INSERT INTO auth_challenges (kind, email, state) VALUES (?, ?, ?)
                ON CONFLICT(kind, email) DO UPDATE SET state = excluded.state`).run(kind, email, JSON.stringify(state));
        },
        delete(email) {
            db.prepare("DELETE FROM auth_challenges WHERE kind = ? AND email = ?").run(kind, email);
        }
    };
}
const otpStore = challengeStore("verification");
const resetRateStore = challengeStore("reset");

function checkSendLimit(store, email, maxSends, windowMs, cooldownMs) {
    const now = Date.now();
    const entry = store.get(email) || { lastSentAt: 0, sendTimestamps: [] };
    entry.sendTimestamps = (entry.sendTimestamps || []).filter(ts => now - ts < windowMs);
    if (entry.lastSentAt && now - entry.lastSentAt < cooldownMs) {
        const waitSec = Math.ceil((cooldownMs - (now - entry.lastSentAt)) / 1000);
        return { allowed: false, waitSec, message: `Please wait ${waitSec}s before requesting another code.` };
    }
    if (entry.sendTimestamps.length >= maxSends) {
        return { allowed: false, waitSec: 60, message: "Too many code requests. Please try again later." };
    }
    return { allowed: true, entry };
}

/* =====================================================
   HEALTH / TEST ROUTE
===================================================== */

app.get("/api/test", (_req, res) => {
    try {
        db.prepare("SELECT 1 AS ready").get();
        res.json({ success: true, message: "Unisphere backend is working!", database: "connected" });
    } catch {
        res.status(503).json({ success: false, message: "Database unavailable." });
    }
});

// The database records compact, recipient-scoped revisions. Streaming those
// revisions works across Vercel instances without a separate realtime service.
app.get("/api/live", requireLogin, (req, res) => {
    const { userId, token, isAdmin } = req.userSession;
    const query = db.prepare(`
        SELECT topic, SUM(revision) AS revision
        FROM realtime_state
        WHERE recipient IN (0, ?) AND (topic != 'admin' OR ? = 1)
          AND EXISTS (
            SELECT 1 FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token = ? AND s.expires_at > ? AND u.account_status = 'approved' AND u.email_verified = 1
          )
        GROUP BY topic
    `);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write("retry: 1000\n\n");
    let closed = false;
    let timer;
    let last = "";
    let heartbeat = Date.now();
    const deadline = Date.now() + 45000;
    const close = () => {
        closed = true;
        clearTimeout(timer);
        if (!res.writableEnded) res.end();
    };
    res.on("close", close);
    const poll = () => {
        if (closed || Date.now() >= deadline) return close();
        try {
            const rows = query.all(userId, isAdmin ? 1 : 0, token, Date.now());
            if (!rows.length) {
                res.write("event: signed-out\ndata: {}\n\n");
                return close();
            }
            const current = JSON.stringify(Object.fromEntries(rows.map(row => [row.topic, Number(row.revision)])));
            if (current !== last) {
                res.write("data: " + current + "\n\n");
                last = current;
                heartbeat = Date.now();
            } else if (Date.now() - heartbeat > 10000) {
                res.write(": heartbeat\n\n");
                heartbeat = Date.now();
            }
            timer = setTimeout(poll, 1200);
        } catch (error) {
            console.error("Live update error:", error.message);
            close();
        }
    };
    poll();
});

/* =====================================================
   AUTH: REGISTER, OTP, ONBOARDING, LOGIN, LOGOUT, RESET
===================================================== */

app.post("/api/register", async (req, res) => {
    if (primaryIsDemo) return res.status(403).json({ success: false, message: "This is a sample workspace. Choose Demo Student or Demo Admin on the sign-in page." });
    const email = normalizeEmail(req.body.email);
    const studentId = String(req.body.studentId || "").trim();
    const password = String(req.body.password || "");

    if (!email || !email.includes("@") || !studentId || studentId.length < 3 || !password) {
        return res.status(400).json({
            success: false,
            message: "Valid email, Student ID, and password are required."
        });
    }

    if (password.length < 8) {
        return res.status(400).json({
            success: false,
            message: "Password must contain at least 8 characters."
        });
    }

    const existingUser = db.prepare(`
        SELECT id, email, student_id, password_hash, email_verified, account_status
        FROM users
        WHERE lower(email) = ? OR student_id = ?
    `).get(email, studentId);

    if (existingUser) {
        // Safe resume if the same applicant retries after a mail failure before verification
        const sameIdentity =
            normalizeEmail(existingUser.email) === email &&
            existingUser.student_id === studentId &&
            existingUser.email_verified === 0 &&
            existingUser.account_status === "pending";

        if (sameIdentity) {
            const passwordMatch = await bcrypt.compare(password, existingUser.password_hash);
            if (passwordMatch) {
                return res.json({
                    success: true,
                    resumed: true,
                    message: "Resuming your pending registration.",
                    userId: existingUser.id
                });
            }
        }

        return res.status(409).json({
            success: false,
            message: "An account with this email or Student ID already exists."
        });
    }

    try {
        const passwordHash = await bcrypt.hash(password, 12);
        const result = db.prepare(`
            INSERT INTO users (email, student_id, password_hash, email_verified, account_status)
            VALUES (?, ?, ?, 0, 'pending')
        `).run(email, studentId, passwordHash);

        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            userId: Number(result.lastInsertRowid)
        });
    } catch (error) {
        console.error("Registration error:", error.message);
        return res.status(500).json({
            success: false,
            message: "Unable to create account."
        });
    }
});

app.post("/api/send-otp", async (req, res) => {
    const email = normalizeEmail(req.body.email);
    if (!email || !email.includes("@")) {
        return res.status(400).json({ success: false, message: "Valid email is required." });
    }

    let user = db.prepare("SELECT id, email_verified, account_status FROM users WHERE lower(email) = ?").get(email);
    if (!user) {
        return res.status(404).json({ success: false, message: "No registration found for this email." });
    }
    if (user.account_status === "rejected") {
        return res.status(403).json({
            success: false,
            message: "This registration was rejected by an administrator."
        });
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const now = Date.now();
    const reservation = db.transaction(() => {
        const limit = checkSendLimit(otpStore, email, OTP_MAX_SENDS_WINDOW, OTP_WINDOW_MS, OTP_COOLDOWN_MS);
        if (!limit.allowed) return { limit };
        const previousEntry = otpStore.get(email);
        otpStore.set(email, { otpHash: sha256(email + ":" + otp), expiresAt: now + OTP_TTL_MS, attempts: 0, lastSentAt: now, sendTimestamps: [...limit.entry.sendTimestamps, now] });
        return { limit, previousEntry };
    }).immediate();
    const { limit, previousEntry } = reservation;
    if (!limit.allowed) {
        return res.status(429).json({
            success: false,
            message: limit.message,
            retryAfterSeconds: limit.waitSec
        });
    }

    try {
        await sendMail({
            to: email,
            subject: "Unisphere — Email Verification Code",
            text:
                `Your Unisphere (JIS University, Agarpara) verification code is ${otp}.\n\n` +
                `This code expires in 5 minutes.\n\n` +
                `If you did not request this code, you can ignore this email.`
        });

        return res.json({
            success: true,
            message: "Verification code sent successfully.",
            cooldownSeconds: Math.ceil(OTP_COOLDOWN_MS / 1000),
            expiresInSeconds: Math.floor(OTP_TTL_MS / 1000)
        });
    } catch (error) {
        console.error("Verification email send failed:", error.message);
        db.transaction(() => {
            const current = otpStore.get(email);
            if (current?.otpHash !== sha256(email + ":" + otp)) return;
            if (previousEntry) otpStore.set(email, previousEntry);
            else otpStore.delete(email);
        }).immediate();
        return res.status(500).json({
            success: false,
            message: "Unable to send verification email right now. Your registration is saved—please retry sending the code."
        });
    }
});

app.post("/api/verify-otp", (req, res) => {
    const email = normalizeEmail(req.body.email);
    const otp = String(req.body.otp || "").trim();

    if (!email || !/^\d{6}$/.test(otp)) {
        return res.status(400).json({
            success: false,
            message: "Email and a valid 6-digit verification code are required."
        });
    }

    const result = db.transaction(() => {
        const stored = otpStore.get(email);
        if (!stored?.otpHash || Date.now() > stored.expiresAt) {
            return { status: 400, message: "Verification code not found or expired. Please request a new code." };
        }
        if (stored.attempts >= OTP_MAX_ATTEMPTS) {
            return { status: 429, message: "Too many incorrect attempts. Please request a new verification code." };
        }
        if (stored.otpHash !== sha256(email + ":" + otp)) {
            stored.attempts += 1;
            otpStore.set(email, stored);
            const remaining = OTP_MAX_ATTEMPTS - stored.attempts;
            return { status: remaining ? 400 : 429, message: remaining
                ? "Incorrect verification code. " + remaining + " attempts remaining."
                : "Too many incorrect attempts. Please request a new verification code." };
        }
        const user = db.prepare("SELECT id, account_status FROM users WHERE lower(email) = ?").get(email);
        if (!user) return { status: 404, message: "Account not found." };
        if (user.account_status === "rejected") return { status: 403, message: "Your registration was rejected by an administrator." };
        otpStore.set(email, { lastSentAt: stored.lastSentAt, sendTimestamps: stored.sendTimestamps });
        db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(user.id);
        return { user, grant: createOnboardingGrant(user.id) };
    }).immediate();
    if (!result.user) return res.status(result.status).json({ success: false, message: result.message });
    const { user, grant } = result;
    clearCookie(res, "jis_otp");
    clearCookie(res, "jis_reg");

    // Issue short-lived onboarding grant bound ONLY to this verified user for profile setup
    setCookie(res, "jis_onboarding", grant.token, { maxAgeSeconds: grant.ttlSeconds });

    return res.json({
        success: true,
        message: "Email verified successfully.",
        accountStatus: user.account_status
    });
});

app.get("/api/onboarding-status", (req, res) => {
    const session = getSession(req);
    if (session && session.emailVerified && session.accountStatus === "approved") {
        return res.json({
            success: true,
            mode: "session",
            user: formatUser(session.user)
        });
    }

    const grant = getOnboardingGrant(req);
    if (!grant) {
        return res.status(401).json({
            success: false,
            message: "Your profile setup session has expired. Please verify your email again."
        });
    }

    return res.json({
        success: true,
        mode: "onboarding",
        user: formatUser(grant)
    });
});

app.post("/api/demo-login", (req, res) => {
    const { role } = req.body;
    if (!["student", "admin"].includes(role)) return res.status(400).json({ success: false, message: "Select a demo role." });
    const email = role === "admin" ? DEMO_ADMIN : DEMO_STUDENT;
    const user = db.prepare("SELECT * FROM users WHERE email = ? AND account_status = 'approved' AND email_verified = 1").get(email);
    if (!user || Boolean(user.is_admin) !== (role === "admin")) {
        return res.status(503).json({ success: false, message: "The demo account is unavailable." });
    }
    const now = Date.now();
    db.prepare("UPDATE stories SET created_at = ?, expires_at = ? WHERE media_url IN ('/uploads/stories/demo-campus-story.jpg', '/uploads/stories/demo-campus-tour.mp4') AND expires_at <= ?")
        .run(now, now + 86400000, now);
    db.prepare(`UPDATE events SET event_date = CASE WHEN title = 'Coding Club: Project Jam' THEN date('now', '+2 days') ELSE date('now', '+4 days') END
        WHERE title IN ('Coding Club: Project Jam', 'Campus Photography Walk') AND event_date < date('now')`).run();
    const session = createSession(user);
    clearCookie(res, "jis_onboarding");
    setCookie(res, "jis_session", session.token);
    return res.json({ success: true, message: "Demo sign in successful.", user: formatUser(user) });
});

app.post("/api/login", async (req, res) => {
    try {
        const email = normalizeEmail(req.body.email);
        const password = String(req.body.password || "");
        const rememberMe = Boolean(req.body.rememberMe);

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Please enter your email and password."
            });
        }

        const user = db.prepare("SELECT * FROM users WHERE lower(email) = ?").get(email);
        if (!user) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        const passwordMatch = await bcrypt.compare(password, user.password_hash);
        if (!passwordMatch) {
            return res.status(401).json({
                success: false,
                message: "Invalid email or password."
            });
        }

        if (!user.email_verified) {
            return res.status(403).json({
                success: false,
                code: "EMAIL_UNVERIFIED",
                email: user.email,
                message: "Please verify your email before signing in."
            });
        }

        if (user.account_status === "rejected") {
            return res.status(403).json({
                success: false,
                code: "ACCOUNT_REJECTED",
                message: "Your account registration was rejected by the administrator."
            });
        }

        if (user.account_status === "pending") {
            const profileComplete = Boolean(
                user.full_name?.trim() &&
                user.department?.trim() &&
                user.course?.trim() &&
                user.semester?.trim() &&
                user.section?.trim()
            );
            // If profile is incomplete, issue an onboarding grant so they can safely finish setup
            if (!profileComplete) {
                const grant = createOnboardingGrant(user.id);
                setCookie(res, "jis_onboarding", grant.token, { maxAgeSeconds: grant.ttlSeconds });
            }
            return res.status(403).json({
                success: false,
                code: profileComplete ? "ACCOUNT_PENDING" : "PROFILE_INCOMPLETE",
                message: profileComplete
                    ? "Your account is waiting for administrator approval."
                    : "Your email is verified. Please finish your profile setup for administrator review."
            });
        }

        if (user.account_status !== "approved") {
            return res.status(403).json({
                success: false,
                message: "Your account cannot access the campus right now."
            });
        }

        const session = createSession(user, rememberMe);
        clearCookie(res, "jis_onboarding");
        setCookie(res, "jis_session", session.token, {
            maxAgeSeconds: rememberMe ? session.ttlSeconds : null
        });

        return res.json({
            success: true,
            message: "Sign in successful.",
            user: formatUser(user)
        });
    } catch (error) {
        console.error("Login error:", error.message);
        return res.status(500).json({
            success: false,
            message: "Sign in failed. Please try again."
        });
    }
});

app.post("/api/logout", (req, res) => {
    const cookies = parseCookies(req);
    if (cookies.jis_session) {
        db.prepare("DELETE FROM sessions WHERE token = ?").run(cookies.jis_session);
    }
    if (cookies.jis_onboarding) {
        db.prepare("DELETE FROM onboarding_grants WHERE token = ?").run(cookies.jis_onboarding);
    }
    clearCookie(res, "jis_session");
    clearCookie(res, "jis_onboarding");
    clearCookie(res, "jis_otp");
    clearCookie(res, "jis_reg");
    res.json({ success: true, message: "Signed out successfully." });
});

app.post("/api/forgot-password", async (req, res) => {
    const email = normalizeEmail(req.body.email);
    if (!email || !email.includes("@")) {
        return res.status(400).json({
            success: false,
            message: "Please enter a valid email address."
        });
    }

    const genericResponse = {
        success: true,
        message: "If an account exists for that email, a 6-digit password reset code has been sent."
    };

    const now = Date.now();
    const limit = db.transaction(() => {
        const checked = checkSendLimit(resetRateStore, email, 5, 15 * 60 * 1000, OTP_COOLDOWN_MS);
        if (checked.allowed) resetRateStore.set(email, { lastSentAt: now, sendTimestamps: [...checked.entry.sendTimestamps, now] });
        return checked;
    }).immediate();
    if (!limit.allowed) {
        return res.status(429).json({
            success: false,
            message: limit.message,
            retryAfterSeconds: limit.waitSec
        });
    }

    const user = db.prepare("SELECT id, email, email_verified, account_status FROM users WHERE lower(email) = ?").get(email);
    if (!user || !user.email_verified || user.account_status === "rejected") {
        return res.json(genericResponse);
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const codeHash = sha256(code);

    db.prepare("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0").run(user.id);
    db.prepare(`
        INSERT INTO password_resets (user_id, code_hash, attempts, expires_at, used, created_at)
        VALUES (?, ?, 0, ?, 0, ?)
    `).run(user.id, codeHash, now + RESET_TTL_MS, now);

    try {
        await sendMail({
            to: user.email,
            subject: "Unisphere — Password Reset Code",
            text:
                `Your Unisphere password reset code is ${code}.\n\n` +
                `This code expires in 15 minutes and can only be used once.\n\n` +
                `If you did not request a password reset, you can safely ignore this email.`
        });
    } catch (error) {
        console.error("Password reset email error:", error.message);
        return res.status(500).json({
            success: false,
            message: "Unable to send reset email right now. Please try again shortly."
        });
    }

    return res.json(genericResponse);
});

app.post("/api/reset-password", async (req, res) => {
    const email = normalizeEmail(req.body.email);
    const code = String(req.body.code || "").trim();
    const newPassword = String(req.body.newPassword || "");

    if (!email || !/^\d{6}$/.test(code)) {
        return res.status(400).json({
            success: false,
            message: "Please enter your email and the 6-digit reset code."
        });
    }

    if (newPassword.length < 8) {
        return res.status(400).json({
            success: false,
            message: "New password must contain at least 8 characters."
        });
    }

    const user = db.prepare("SELECT id FROM users WHERE lower(email) = ?").get(email);
    if (!user) {
        return res.status(400).json({
            success: false,
            message: "Invalid or expired reset code."
        });
    }

    const resetRow = db.prepare(`
        SELECT * FROM password_resets
        WHERE user_id = ? AND used = 0
        ORDER BY created_at DESC
        LIMIT 1
    `).get(user.id);

    if (!resetRow || Date.now() > resetRow.expires_at) {
        return res.status(400).json({
            success: false,
            message: "Reset code has expired. Please request a new code."
        });
    }

    if (resetRow.attempts >= RESET_MAX_ATTEMPTS) {
        db.prepare("UPDATE password_resets SET used = 1 WHERE id = ?").run(resetRow.id);
        return res.status(429).json({
            success: false,
            message: "Too many incorrect attempts. Please request a new reset code."
        });
    }

    if (resetRow.code_hash !== sha256(code)) {
        db.prepare("UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?").run(resetRow.id);
        return res.status(400).json({
            success: false,
            message: "Invalid reset code."
        });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const tx = db.transaction(() => {
        const claimed = db.prepare("UPDATE password_resets SET used = 1 WHERE id = ? AND used = 0 AND expires_at >= ? AND attempts < ?")
            .run(resetRow.id, Date.now(), RESET_MAX_ATTEMPTS);
        if (!claimed.changes) return false;
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, user.id);
        db.prepare("UPDATE password_resets SET used = 1 WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
        return true;
    });
    if (!tx.immediate()) return res.status(400).json({ success: false, message: "Reset code is no longer valid." });
    clearCookie(res, "jis_session");

    return res.json({
        success: true,
        message: "Password updated successfully. You can now sign in with your new password."
    });
});

/* =====================================================
   PROFILE SETUP & PROFILE APIS
===================================================== */

app.patch("/api/profile-setup", (req, res) => {
    try {
        const session = getSession(req);
        let targetUserId = null;
        let isOnboarding = false;

        if (session && session.emailVerified && session.accountStatus === "approved") {
            targetUserId = session.userId;
        } else {
            const grant = getOnboardingGrant(req);
            if (grant) {
                targetUserId = grant.user_id;
                isOnboarding = true;
            }
        }

        if (!targetUserId) {
            return res.status(401).json({
                success: false,
                message: "Your session has expired. Please sign in or verify your email again."
            });
        }

        const { fullName, department, course, semester, section, bio } = req.body;
        if (
            !fullName?.trim() ||
            !department?.trim() ||
            !course?.trim() ||
            !semester?.trim() ||
            !section?.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Please fill in all required fields."
            });
        }

        if (bio && String(bio).trim().length > 300) {
            return res.status(400).json({
                success: false,
                message: "Bio cannot exceed 300 characters."
            });
        }

        const existingRow = db.prepare("SELECT interests, handle FROM users WHERE id = ?").get(targetUserId);
        let nextInterests = existingRow ? (existingRow.interests || "") : "";
        let nextHandle = existingRow ? existingRow.handle : null;

        if (Object.prototype.hasOwnProperty.call(req.body, "interests")) {
            const rawInt = String(req.body.interests || "").trim();
            if (rawInt.length > 240) {
                return res.status(400).json({ success: false, message: "Interests cannot exceed 240 characters." });
            }
            nextInterests = rawInt;
        }

        if (Object.prototype.hasOwnProperty.call(req.body, "handle")) {
            const rawHandle = String(req.body.handle || "").trim().replace(/^@+/, "").toLowerCase();
            if (rawHandle) {
                if (!/^[a-z0-9_.-]{3,24}$/.test(rawHandle)) {
                    return res.status(400).json({
                        success: false,
                        message: "Handle must be 3–24 characters using letters, numbers, underscores, dots, or hyphens."
                    });
                }
                const taken = db.prepare("SELECT id FROM users WHERE lower(handle) = ? AND id != ?").get(rawHandle, targetUserId);
                if (taken) {
                    return res.status(409).json({ success: false, message: "That handle is already taken." });
                }
                nextHandle = rawHandle;
            } else {
                nextHandle = null;
            }
        }

        const result = db.prepare(`
            UPDATE users
            SET full_name = ?, department = ?, course = ?, semester = ?, section = ?, bio = ?, interests = ?, handle = ?
            WHERE id = ?
        `).run(
            fullName.trim(),
            department.trim(),
            course.trim(),
            semester.trim(),
            section.trim(),
            (bio || "").trim(),
            nextInterests,
            nextHandle,
            targetUserId
        );

        if (result.changes === 0) {
            return res.status(404).json({ success: false, message: "User not found." });
        }

        const updatedUser = db.prepare("SELECT * FROM users WHERE id = ?").get(targetUserId);

        if (isOnboarding) {
            db.prepare("DELETE FROM onboarding_grants WHERE user_id = ?").run(targetUserId);
            clearCookie(res, "jis_onboarding");
        }

        return res.json({
            success: true,
            message: isOnboarding
                ? "Profile submitted! Your account is now waiting for administrator approval."
                : "Profile saved successfully.",
            accountStatus: updatedUser.account_status,
            user: formatUser(updatedUser)
        });
    } catch (error) {
        console.error("Profile setup error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to save profile." });
    }
});

app.post(
    "/api/profile-picture",
    requireLogin,
    runSingleUpload(profileUpload, "profilePicture", "2 MiB"),
    (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "Please select a picture."
                });
            }

            const pictureUrl = `/uploads/profiles/${req.file.filename}`;
            persistUpload(req.file);
            db.prepare("UPDATE users SET profile_picture = ? WHERE id = ?").run(
                pictureUrl,
                req.userSession.userId
            );

            return res.json({
                success: true,
                message: "Profile picture updated.",
                profilePicture: pictureUrl
            });
        } catch (error) {
            safeUnlink(req.file?.path);
            console.error("Profile picture error:", error.message);
            return res.status(500).json({
                success: false,
                message: "Could not save profile picture."
            });
        }
    }
);

app.get("/api/me", requireLogin, (req, res) => {
    res.json({
        success: true,
        user: formatUser(req.userSession.user)
    });
});

app.get("/api/users/:userId/profile", requireLogin, (req, res) => {
    try {
        const viewerId = req.userSession.userId;
        const requestedUserId = Number(req.params.userId);
        if (!Number.isInteger(requestedUserId) || requestedUserId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid user ID." });
        }

        if (requestedUserId !== viewerId && isBlockedBetween(viewerId, requestedUserId)) {
            return res.status(404).json({ success: false, message: "Student profile not found." });
        }

        const user = db.prepare(`
            SELECT
                id, full_name, handle, department, course, semester, section, bio, interests,
                profile_picture, cover_photo, last_active_at, pref_visibility, pref_presence,
                pref_messages, created_at
            FROM users
            WHERE id = ? AND account_status = 'approved'
        `).get(requestedUserId);

        if (!user) {
            return res.status(404).json({ success: false, message: "Student profile not found." });
        }

        let relationship = "none";
        if (requestedUserId === viewerId) {
            relationship = "self";
        } else {
            const rel = db.prepare(`
                SELECT requester_id, addressee_id, status
                FROM friendships
                WHERE (requester_id = ? AND addressee_id = ?)
                   OR (requester_id = ? AND addressee_id = ?)
            `).get(viewerId, requestedUserId, requestedUserId, viewerId);
            if (rel) {
                if (rel.status === "accepted") relationship = "friends";
                else if (rel.requester_id === viewerId) relationship = "outgoing_pending";
                else relationship = "incoming_pending";
            }
        }

        const isSelf = requestedUserId === viewerId;
        const canViewDetails = isSelf || user.pref_visibility !== "friends" || relationship === "friends";

        const stats = db.prepare(`
            SELECT
                (SELECT COUNT(*) FROM posts WHERE user_id = ?) AS post_count,
                (SELECT COUNT(*) FROM posts WHERE user_id = ? AND image_url IS NOT NULL) AS photo_count,
                (SELECT COUNT(*) FROM post_likes pl JOIN posts p ON p.id = pl.post_id WHERE p.user_id = ?) AS like_count,
                (SELECT COUNT(*) FROM club_members WHERE user_id = ?) AS club_count,
                (SELECT COUNT(*) FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)) AS friend_count
        `).get(requestedUserId, requestedUserId, requestedUserId, requestedUserId, requestedUserId, requestedUserId);

        const mutualCount = isSelf
            ? 0
            : db.prepare(`
                SELECT COUNT(*) AS count
                FROM (
                    SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END AS fid
                    FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)
                ) a
                INNER JOIN (
                    SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END AS fid
                    FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)
                ) b ON a.fid = b.fid
            `).get(viewerId, viewerId, viewerId, requestedUserId, requestedUserId, requestedUserId).count;

        return res.json({
            success: true,
            user: {
                id: user.id,
                full_name: user.full_name,
                handle: user.handle || null,
                department: user.department,
                course: user.course,
                semester: canViewDetails ? user.semester : null,
                section: canViewDetails ? user.section : null,
                bio: canViewDetails ? user.bio : null,
                interests: canViewDetails ? (user.interests || "") : "",
                profile_picture: user.profile_picture,
                cover_photo: user.cover_photo || null,
                created_at: normalizeTimestamp(user.created_at),
                is_online: isSelf ? Boolean(user.pref_presence !== 0) : isOnlineForViewer(user),
                can_message: isSelf ? false : (user.pref_messages !== "friends" || relationship === "friends"),
                visibility_restricted: !canViewDetails,
                relationship,
                post_count: stats.post_count,
                photo_count: stats.photo_count,
                like_count: stats.like_count,
                club_count: stats.club_count,
                friend_count: stats.friend_count,
                mutual_friend_count: Number(mutualCount || 0)
            }
        });
    } catch (error) {
        console.error("Public profile error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to load profile." });
    }
});

/* =====================================================
   POSTS, LIKES, COMMENTS, SAVED POSTS (BOUNDED QUERIES)
===================================================== */

function buildPostSelect(viewerId, whereClause = "users.account_status = 'approved'") {
    const v = Number(viewerId);
    return `
        SELECT
            posts.id,
            posts.user_id,
            posts.content,
            posts.image_url,
            posts.video_url,
            posts.attachment_url,
            posts.attachment_name,
            posts.attachment_size,
            posts.attachment_mime,
            posts.study_subject,
            COALESCE(posts.share_count, 0) AS share_count,
            posts.edited_at,
            COALESCE(posts.post_type, 'post') AS post_type,
            posts.created_at,
            posts.updated_at,
            users.full_name,
            users.handle,
            users.department,
            users.course,
            users.semester,
            users.section,
            users.profile_picture,
            (SELECT COUNT(*) FROM post_likes pl JOIN users lu ON lu.id = pl.user_id WHERE pl.post_id = posts.id AND lu.account_status = 'approved') AS like_count,
            (SELECT COUNT(*) FROM post_comments pc JOIN users cu ON cu.id = pc.user_id WHERE pc.post_id = posts.id AND cu.account_status = 'approved') AS comment_count,
            EXISTS(SELECT 1 FROM post_likes myl WHERE myl.post_id = posts.id AND myl.user_id = ${v}) AS liked_by_me,
            EXISTS(SELECT 1 FROM saved_posts mys WHERE mys.post_id = posts.id AND mys.user_id = ${v}) AS saved_by_me
        FROM posts
        INNER JOIN users ON posts.user_id = users.id
        WHERE ${whereClause}
          AND NOT EXISTS (
              SELECT 1 FROM user_blocks ub
              WHERE (ub.blocker_id = ${v} AND ub.blocked_id = posts.user_id)
                 OR (ub.blocker_id = posts.user_id AND ub.blocked_id = ${v})
          )
    `;
}

function hydratePost(row) {
    if (!row) return null;
    return {
        ...row,
        created_at: normalizeTimestamp(row.created_at),
        updated_at: normalizeTimestamp(row.updated_at),
        edited_at: normalizeTimestamp(row.edited_at),
        share_count: Number(row.share_count || 0),
        attachment_size: Number(row.attachment_size || 0),
        like_count: Number(row.like_count || 0),
        comment_count: Number(row.comment_count || 0),
        liked_by_me: Boolean(row.liked_by_me),
        saved_by_me: Boolean(row.saved_by_me)
    };
}

app.get("/api/posts", requireLogin, (req, res) => {
    try {
        const viewerId = req.userSession.userId;
        const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
        const offset = Math.max(Number(req.query.offset) || 0, 0);
        const filter = String(req.query.filter || "recent").toLowerCase();

        let whereClause = "users.account_status = 'approved'";
        const params = [];

        if (filter === "following") {
            whereClause += ` AND (posts.user_id = ? OR EXISTS (
                SELECT 1 FROM friendships f
                WHERE f.status = 'accepted'
                  AND ((f.requester_id = ? AND f.addressee_id = posts.user_id)
                    OR (f.addressee_id = ? AND f.requester_id = posts.user_id))
            ))`;
            params.push(viewerId, viewerId, viewerId);
        } else if (filter === "announcements") {
            whereClause += " AND posts.post_type = 'announcement'";
        } else if (filter === "study") {
            whereClause += " AND posts.post_type = 'study'";
        }

        const total = db.prepare(`
            SELECT COUNT(*) AS count
            FROM posts
            INNER JOIN users ON posts.user_id = users.id
            WHERE ${whereClause}
        `).get(...params).count;

        const rows = db.prepare(`
            ${buildPostSelect(viewerId, whereClause)}
            ORDER BY posts.created_at DESC, posts.id DESC
            LIMIT ? OFFSET ?
        `).all(...params, limit, offset);

        res.json({
            success: true,
            posts: rows.map(hydratePost),
            total,
            limit,
            offset,
            filter,
            hasMore: offset + rows.length < total
        });
    } catch (error) {
        console.error("Get posts error:", error.message);
        res.status(500).json({ success: false, message: "Failed to load campus posts." });
    }
});

app.get("/api/posts/:id", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }
        const row = db.prepare(`
            ${buildPostSelect(req.userSession.userId, "users.account_status = 'approved' AND posts.id = ?")}
        `).get(postId);

        if (!row) {
            return res.status(404).json({ success: false, message: "Post not found." });
        }

        return res.json({ success: true, post: hydratePost(row) });
    } catch (error) {
        console.error("Get single post error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to load post." });
    }
});

app.get("/api/users/:userId/posts", requireLogin, (req, res) => {
    try {
        const targetUserId = Number(req.params.userId);
        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid user ID." });
        }
        const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
        const offset = Math.max(Number(req.query.offset) || 0, 0);

        const total = db.prepare(`
            SELECT COUNT(*) AS count
            FROM posts
            INNER JOIN users ON posts.user_id = users.id
            WHERE users.account_status = 'approved' AND posts.user_id = ?
        `).get(targetUserId).count;

        const rows = db.prepare(`
            ${buildPostSelect(req.userSession.userId, "users.account_status = 'approved' AND posts.user_id = ?")}
            ORDER BY posts.created_at DESC, posts.id DESC
            LIMIT ? OFFSET ?
        `).all(targetUserId, limit, offset);

        res.json({
            success: true,
            posts: rows.map(hydratePost),
            total,
            hasMore: offset + rows.length < total
        });
    } catch (error) {
        console.error("Get user posts error:", error.message);
        res.status(500).json({ success: false, message: "Failed to load user posts." });
    }
});

app.post(
    "/api/posts",
    requireLogin,
    (req, res, next) => {
        postFieldsUpload.fields([
            { name: "postImage", maxCount: 1 },
            { name: "postMedia", maxCount: 1 },
            { name: "studyFile", maxCount: 1 }
        ])(req, res, (err) => {
            if (err) {
                if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
                    return res.status(400).json({ success: false, message: "Uploaded file exceeds the size limit." });
                }
                return res.status(400).json({ success: false, message: err.message || "Invalid upload." });
            }
            const mediaFile = req.files?.postImage?.[0] || req.files?.postMedia?.[0] || null;
            const studyFile = req.files?.studyFile?.[0] || null;
            const cleanup = () => {
                safeUnlink(mediaFile?.path);
                safeUnlink(studyFile?.path);
            };

            if (mediaFile) {
                const isImg = Boolean(MIME_EXTENSIONS[mediaFile.mimetype]);
                const isVid = Boolean(VIDEO_EXTENSIONS[mediaFile.mimetype]);
                if (isImg) {
                    if (mediaFile.size > 5 * 1024 * 1024) {
                        cleanup();
                        return res.status(400).json({ success: false, message: "Image exceeds the 5 MiB size limit." });
                    }
                    if (!verifyImageMagicBytes(mediaFile.path, mediaFile.mimetype)) {
                        cleanup();
                        return res.status(400).json({ success: false, message: "Uploaded file is not a valid JPG, PNG, or WebP image." });
                    }
                } else if (isVid) {
                    if (mediaFile.size > 20 * 1024 * 1024) {
                        cleanup();
                        return res.status(400).json({ success: false, message: "Video exceeds the 20 MiB size limit." });
                    }
                    if (!verifyVideoMagicBytes(mediaFile.path, mediaFile.mimetype)) {
                        cleanup();
                        return res.status(400).json({ success: false, message: "Uploaded file is not a valid MP4 or WebM video." });
                    }
                }
            }

            if (studyFile) {
                if (studyFile.size > 10 * 1024 * 1024) {
                    cleanup();
                    return res.status(400).json({ success: false, message: "Study file exceeds the 10 MiB size limit." });
                }
                if (!verifyDocumentMagicBytes(studyFile.path, studyFile.mimetype)) {
                    cleanup();
                    return res.status(400).json({ success: false, message: "Uploaded study file did not pass format verification." });
                }
            }

            req.uploadedMedia = mediaFile;
            req.uploadedStudy = studyFile;
            next();
        });
    },
    (req, res) => {
        const mediaFile = req.uploadedMedia || null;
        const studyFile = req.uploadedStudy || null;
        const cleanup = () => {
            safeUnlink(mediaFile?.path);
            safeUnlink(studyFile?.path);
        };
        try {
            const content = req.body.content?.trim() || "";
            const studySubject = String(req.body.studySubject || "").trim().slice(0, 120);
            const rawType = String(req.body.postType || "post").trim().toLowerCase();
            const postType = rawType === "announcement" ? "announcement" : (rawType === "study" || studySubject || studyFile) ? "study" : "post";

            const isVid = Boolean(mediaFile && VIDEO_EXTENSIONS[mediaFile.mimetype]);
            const imageUrl = mediaFile && !isVid ? `/uploads/posts/${mediaFile.filename}` : null;
            const videoUrl = mediaFile && isVid ? `/uploads/posts/${mediaFile.filename}` : null;
            const attachmentUrl = studyFile ? `/uploads/files/${studyFile.filename}` : null;
            const attachmentName = studyFile ? path.basename(studyFile.originalname || studyFile.filename).slice(0, 140) : null;
            const attachmentSize = studyFile ? studyFile.size : 0;
            const attachmentMime = studyFile ? studyFile.mimetype : null;

            if (!content && !imageUrl && !videoUrl && !attachmentUrl) {
                cleanup();
                return res.status(400).json({
                    success: false,
                    message: "Please add text, media, or a study file."
                });
            }

            if (content.length > 1000) {
                cleanup();
                return res.status(400).json({
                    success: false,
                    message: "Post cannot exceed 1000 characters."
                });
            }

            persistUpload(mediaFile);
            persistUpload(studyFile);
            const result = db.prepare(`
                INSERT INTO posts (
                    user_id, content, image_url, video_url, attachment_url,
                    attachment_name, attachment_size, attachment_mime, study_subject, post_type
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
                req.userSession.userId,
                content,
                imageUrl,
                videoUrl,
                attachmentUrl,
                attachmentName,
                attachmentSize,
                attachmentMime,
                studySubject || null,
                postType
            );

            const newPostId = Number(result.lastInsertRowid);
            if (studyFile && attachmentUrl) {
                db.prepare(`
                    INSERT INTO campus_files (user_id, post_id, title, subject, file_url, original_name, mime_type, size_bytes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `).run(
                    req.userSession.userId,
                    newPostId,
                    studySubject || attachmentName || "Study Resource",
                    studySubject || req.userSession.user.department || "General",
                    attachmentUrl,
                    attachmentName || studyFile.filename,
                    attachmentMime || "application/octet-stream",
                    attachmentSize
                );
            }

            const row = db.prepare(`
                ${buildPostSelect(req.userSession.userId, "posts.id = ?")}
            `).get(newPostId);

            return res.status(201).json({
                success: true,
                message: "Post published.",
                post: hydratePost(row)
            });
        } catch (error) {
            cleanup();
            console.error("Create post error:", error.message);
            return res.status(500).json({ success: false, message: "Unable to create post." });
        }
    }
);

app.patch("/api/posts/:id", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }
        const post = db.prepare("SELECT * FROM posts WHERE id = ?").get(postId);
        if (!post) return res.status(404).json({ success: false, message: "Post not found." });
        if (post.user_id !== req.userSession.userId) {
            return res.status(403).json({ success: false, message: "You can only edit your own posts." });
        }
        const content = String(req.body.content ?? "").trim();
        const studySubject = Object.prototype.hasOwnProperty.call(req.body, "studySubject")
            ? String(req.body.studySubject || "").trim().slice(0, 120)
            : post.study_subject;
        if (!content && !post.image_url && !post.video_url && !post.attachment_url) {
            return res.status(400).json({ success: false, message: "Post content cannot be empty." });
        }
        if (content.length > 1000) {
            return res.status(400).json({ success: false, message: "Post cannot exceed 1000 characters." });
        }
        db.prepare(`
            UPDATE posts
            SET content = ?, study_subject = ?, edited_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).run(content, studySubject || null, postId);

        const row = db.prepare(`${buildPostSelect(req.userSession.userId, "posts.id = ?")}`).get(postId);
        return res.json({ success: true, post: hydratePost(row) });
    } catch (error) {
        console.error("Edit post error:", error.message);
        return res.status(500).json({ success: false, message: "Could not edit post." });
    }
});

app.post("/api/posts/:id/share", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }
        const post = db.prepare("SELECT id, user_id FROM posts WHERE id = ?").get(postId);
        if (!post || isBlockedBetween(req.userSession.userId, post.user_id)) {
            return res.status(404).json({ success: false, message: "Post not found." });
        }
        db.prepare("UPDATE posts SET share_count = COALESCE(share_count, 0) + 1 WHERE id = ?").run(postId);
        const updated = db.prepare("SELECT share_count FROM posts WHERE id = ?").get(postId);
        return res.json({ success: true, share_count: Number(updated.share_count || 0) });
    } catch (error) {
        console.error("Share post error:", error.message);
        return res.status(500).json({ success: false, message: "Could not record share." });
    }
});

app.delete("/api/posts/:id", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }

        const post = db.prepare("SELECT id, user_id, image_url, video_url, attachment_url FROM posts WHERE id = ?").get(postId);
        if (!post) {
            return res.status(404).json({ success: false, message: "Post not found." });
        }

        // Preserve owner-only post deletion policy
        if (post.user_id !== req.userSession.userId) {
            return res.status(403).json({
                success: false,
                message: "You can only delete your own posts."
            });
        }

        db.prepare("DELETE FROM posts WHERE id = ?").run(postId);
        for (const url of [post.image_url, post.video_url, post.attachment_url]) {
            if (url?.startsWith("/uploads/")) safeUnlink(path.join(UPLOADS_DIR, url.slice(9)));
        }
        return res.json({ success: true, message: "Post deleted." });
    } catch (error) {
        console.error("Delete post error:", error.message);
        return res.status(500).json({ success: false, message: "Failed to delete post." });
    }
});

app.post("/api/posts/:id/like", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        const userId = req.userSession.userId;

        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }

        const post = db.prepare("SELECT p.id, p.user_id, u.pref_notifications FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?").get(postId);
        if (!post || isBlockedBetween(userId, post.user_id)) {
            return res.status(404).json({ success: false, message: "Post not found." });
        }

        const liked = db.transaction(() => {
            const removed = db.prepare("DELETE FROM post_likes WHERE post_id = ? AND user_id = ?").run(postId, userId);
            if (removed.changes) {
                db.prepare("DELETE FROM notifications WHERE type = 'like' AND post_id = ? AND actor_id = ?").run(postId, userId);
                return false;
            }
            db.prepare("INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)").run(postId, userId);
            if (post.user_id !== userId && post.pref_notifications !== 0) {
                const actorName = req.userSession.user.full_name || "Someone";
                db.prepare(`
                    INSERT INTO notifications (user_id, actor_id, type, message, post_id)
                    VALUES (?, ?, 'like', ?, ?)
                `).run(post.user_id, userId, `${actorName} liked your post.`, postId);
            }
            return true;
        }).immediate();

        const count = db.prepare(`
            SELECT COUNT(*) AS count
            FROM post_likes pl
            JOIN users u ON u.id = pl.user_id
            WHERE pl.post_id = ? AND u.account_status = 'approved'
        `).get(postId).count;

        return res.json({ success: true, liked, count, like_count: count });
    } catch (error) {
        console.error("Like post error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to update like." });
    }
});

app.get("/api/posts/:id/likes", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }

        const likes = db.prepare(`
            SELECT users.id AS user_id, users.full_name, users.department, users.profile_picture
            FROM post_likes
            JOIN users ON users.id = post_likes.user_id
            WHERE post_likes.post_id = ? AND users.account_status = 'approved'
            ORDER BY post_likes.created_at DESC
        `).all(postId);

        return res.json({ success: true, likes });
    } catch (error) {
        console.error("Get likes error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to load likes." });
    }
});

app.post("/api/posts/:id/save", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        const userId = req.userSession.userId;

        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }

        const post = db.prepare("SELECT id, user_id FROM posts WHERE id = ?").get(postId);
        if (!post || isBlockedBetween(userId, post.user_id)) {
            return res.status(404).json({ success: false, message: "Post not found." });
        }

        const saved = db.transaction(() => {
            const deleted = db.prepare("DELETE FROM saved_posts WHERE post_id = ? AND user_id = ?").run(postId, userId);
            if (deleted.changes) return false;
            db.prepare("INSERT INTO saved_posts (post_id, user_id) VALUES (?, ?)").run(postId, userId);
            return true;
        }).immediate();

        return res.json({ success: true, saved, postId });
    } catch (error) {
        console.error("Save post error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to update saved post." });
    }
});

app.get("/api/saved-posts", requireLogin, (req, res) => {
    try {
        const viewerId = req.userSession.userId;
        const rows = db.prepare(`
            SELECT
                posts.id,
                posts.user_id,
                posts.content,
                posts.image_url,
                COALESCE(posts.post_type, 'post') AS post_type,
                posts.created_at,
                posts.updated_at,
                users.full_name,
                users.department,
                users.course,
                users.semester,
                users.section,
                users.profile_picture,
                (SELECT COUNT(*) FROM post_likes pl JOIN users lu ON lu.id = pl.user_id WHERE pl.post_id = posts.id AND lu.account_status = 'approved') AS like_count,
                (SELECT COUNT(*) FROM post_comments pc JOIN users cu ON cu.id = pc.user_id WHERE pc.post_id = posts.id AND cu.account_status = 'approved') AS comment_count,
                EXISTS(SELECT 1 FROM post_likes myl WHERE myl.post_id = posts.id AND myl.user_id = ?) AS liked_by_me,
                1 AS saved_by_me,
                sp.created_at AS saved_at
            FROM saved_posts sp
            INNER JOIN posts ON posts.id = sp.post_id
            INNER JOIN users ON users.id = posts.user_id
            WHERE sp.user_id = ? AND users.account_status = 'approved'
            ORDER BY sp.created_at DESC, sp.id DESC
        `).all(viewerId, viewerId);

        return res.json({
            success: true,
            posts: rows.map(r => ({ ...hydratePost(r), saved_at: normalizeTimestamp(r.saved_at) }))
        });
    } catch (error) {
        console.error("Saved posts error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to load saved posts." });
    }
});

app.get("/api/posts/:id/comments", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }

        const comments = db.prepare(`
            SELECT
                post_comments.id,
                post_comments.post_id,
                post_comments.user_id,
                post_comments.content,
                post_comments.created_at,
                users.full_name,
                users.department,
                users.profile_picture
            FROM post_comments
            JOIN users ON users.id = post_comments.user_id
            WHERE post_comments.post_id = ? AND users.account_status = 'approved'
            ORDER BY post_comments.created_at ASC
        `).all(postId).map(c => ({ ...c, created_at: normalizeTimestamp(c.created_at) }));

        return res.json({ success: true, comments });
    } catch (error) {
        console.error("Get comments error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to load comments." });
    }
});

app.post("/api/posts/:id/comments", requireLogin, (req, res) => {
    try {
        const postId = Number(req.params.id);
        const userId = req.userSession.userId;
        const content = req.body.content?.trim();

        if (!Number.isInteger(postId) || postId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid post ID." });
        }
        if (!content) {
            return res.status(400).json({ success: false, message: "Comment cannot be empty." });
        }
        if (content.length > 1000) {
            return res.status(400).json({ success: false, message: "Comment cannot exceed 1000 characters." });
        }

        const post = db.prepare("SELECT p.id, p.user_id, u.pref_notifications FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id = ?").get(postId);
        if (!post || isBlockedBetween(userId, post.user_id)) {
            return res.status(404).json({ success: false, message: "Post not found." });
        }

        const result = db.transaction(() => {
            const inserted = db.prepare("INSERT INTO post_comments (post_id, user_id, content) VALUES (?, ?, ?)").run(postId, userId, content);
            if (post.user_id !== userId && post.pref_notifications !== 0) {
                const actorName = req.userSession.user.full_name || "Someone";
                db.prepare(`
                    INSERT INTO notifications (user_id, actor_id, type, message, post_id)
                    VALUES (?, ?, 'comment', ?, ?)
                `).run(post.user_id, userId, `${actorName} commented on your post.`, postId);
            }
            return inserted;
        }).immediate();

        const comment = db.prepare(`
            SELECT
                post_comments.id,
                post_comments.post_id,
                post_comments.user_id,
                post_comments.content,
                post_comments.created_at,
                users.full_name,
                users.department,
                users.profile_picture
            FROM post_comments
            JOIN users ON users.id = post_comments.user_id
            WHERE post_comments.id = ?
        `).get(result.lastInsertRowid);

        const count = db.prepare(`
            SELECT COUNT(*) AS count
            FROM post_comments pc
            JOIN users u ON u.id = pc.user_id
            WHERE pc.post_id = ? AND u.account_status = 'approved'
        `).get(postId).count;

        return res.status(201).json({
            success: true,
            comment: { ...comment, created_at: normalizeTimestamp(comment.created_at) },
            count
        });
    } catch (error) {
        console.error("Add comment error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to add comment." });
    }
});

app.delete("/api/comments/:id", requireLogin, (req, res) => {
    try {
        const commentId = Number(req.params.id);
        if (!Number.isInteger(commentId) || commentId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid comment ID." });
        }

        const comment = db.prepare("SELECT id, user_id FROM post_comments WHERE id = ?").get(commentId);
        if (!comment) {
            return res.status(404).json({ success: false, message: "Comment not found." });
        }
        if (comment.user_id !== req.userSession.userId && !req.userSession.isAdmin) {
            return res.status(403).json({ success: false, message: "You cannot delete this comment." });
        }

        db.prepare("DELETE FROM post_comments WHERE id = ?").run(commentId);
        return res.json({ success: true, message: "Comment deleted." });
    } catch (error) {
        console.error("Delete comment error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to delete comment." });
    }
});

/* =====================================================
   EVENTS & RSVPS
===================================================== */

app.get("/api/events", requireLogin, (req, res) => {
    try {
        const userId = req.userSession.userId;
        const events = db.prepare(`
            SELECT
                e.*,
                u.full_name AS creator_name,
                (SELECT COUNT(*) FROM event_rsvps er WHERE er.event_id = e.id) AS rsvp_count,
                EXISTS(SELECT 1 FROM event_rsvps mine WHERE mine.event_id = e.id AND mine.user_id = ?) AS going
            FROM events e
            LEFT JOIN users u ON u.id = e.created_by
            ORDER BY e.event_date ASC, e.event_time ASC, e.id DESC
        `).all(userId).map(ev => ({
            ...ev,
            created_at: normalizeTimestamp(ev.created_at),
            rsvp_count: Number(ev.rsvp_count || 0),
            going: Boolean(ev.going)
        }));

        res.json({ success: true, events });
    } catch (error) {
        console.error("Events error:", error.message);
        res.status(500).json({ success: false, message: "Could not load events." });
    }
});

app.post("/api/events", requireLogin, (req, res) => {
    try {
        const title = req.body.title?.trim();
        const description = req.body.description?.trim();
        const eventDate = (req.body.event_date ?? req.body.eventDate ?? "").trim();
        const eventTime = (req.body.event_time ?? req.body.eventTime ?? "").trim();
        const location = (req.body.location ?? "").trim();

        if (!title || !description || !eventDate) {
            return res.status(400).json({
                success: false,
                message: "Title, description, and date are required."
            });
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid date (YYYY-MM-DD)."
            });
        }

        const result = db.prepare(`
            INSERT INTO events (title, description, event_date, event_time, location, created_by)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(title, description, eventDate, eventTime, location, req.userSession.userId);

        res.status(201).json({ success: true, eventId: Number(result.lastInsertRowid) });
    } catch (error) {
        console.error("Create event error:", error.message);
        res.status(500).json({ success: false, message: "Could not create event." });
    }
});

app.post("/api/events/:id/rsvp", requireLogin, (req, res) => {
    try {
        const eventId = Number(req.params.id);
        const userId = req.userSession.userId;

        if (!Number.isInteger(eventId) || eventId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid event ID." });
        }

        const event = db.prepare("SELECT id FROM events WHERE id = ?").get(eventId);
        if (!event) {
            return res.status(404).json({ success: false, message: "Event not found." });
        }

        const existing = db.prepare(
            "SELECT id FROM event_rsvps WHERE event_id = ? AND user_id = ?"
        ).get(eventId, userId);

        let going;
        if (existing) {
            db.prepare("DELETE FROM event_rsvps WHERE event_id = ? AND user_id = ?").run(eventId, userId);
            going = false;
        } else {
            db.prepare("INSERT INTO event_rsvps (event_id, user_id) VALUES (?, ?)").run(eventId, userId);
            going = true;
        }

        const rsvpCount = db.prepare(
            "SELECT COUNT(*) AS count FROM event_rsvps WHERE event_id = ?"
        ).get(eventId).count;

        return res.json({ success: true, going, rsvp_count: rsvpCount });
    } catch (error) {
        console.error("RSVP error:", error.message);
        return res.status(500).json({ success: false, message: "Could not update RSVP." });
    }
});

app.delete("/api/events/:id", requireLogin, (req, res) => {
    try {
        const eventId = Number(req.params.id);
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
        if (!event) {
            return res.status(404).json({ success: false, message: "Event not found." });
        }
        if (event.created_by !== req.userSession.userId && !req.userSession.isAdmin) {
            return res.status(403).json({ success: false, message: "Not allowed." });
        }

        db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
        res.json({ success: true });
    } catch (error) {
        console.error("Delete event error:", error.message);
        res.status(500).json({ success: false, message: "Could not delete event." });
    }
});

/* =====================================================
   CLUBS (WHATSAPP-COMMUNITY STYLE + ADMIN APPROVAL)
===================================================== */

const attachClubRoutes = require("./routes/clubs");
attachClubRoutes(app, {
    db,
    requireLogin,
    requireAdmin,
    normalizeTimestamp,
    safeUnlink,
    persistUpload,
    UPLOADS_DIR,
    runSingleUpload,
    postUpload: createImageUpload(postUploadDir, 5 * 1024 * 1024)
});

/* =====================================================
   LOST & FOUND
===================================================== */

app.get("/api/lost-found", requireLogin, (req, res) => {
    try {
        const items = db.prepare(`
            SELECT lf.*, u.full_name AS creator_name
            FROM lost_found lf
            LEFT JOIN users u ON u.id = lf.created_by
            ORDER BY CASE WHEN lf.status = 'open' THEN 0 ELSE 1 END, lf.created_at DESC
        `).all().map(item => ({
            ...item,
            created_at: normalizeTimestamp(item.created_at)
        }));

        res.json({ success: true, items });
    } catch (error) {
        console.error("Lost & Found error:", error.message);
        res.status(500).json({ success: false, message: "Could not load items." });
    }
});

app.post("/api/lost-found", requireLogin, (req, res) => {
    try {
        const title = req.body.title?.trim();
        const description = req.body.description?.trim();
        const itemType = String(req.body.item_type ?? req.body.itemType ?? "").trim().toLowerCase();
        const location = (req.body.location ?? "").trim();
        const contact = (req.body.contact ?? "").trim();

        if (!title || !description || !["lost", "found"].includes(itemType)) {
            return res.status(400).json({
                success: false,
                message: "Enter a title, description, and valid item type (lost or found)."
            });
        }

        const result = db.prepare(`
            INSERT INTO lost_found (title, description, item_type, location, contact, created_by)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(title, description, itemType, location, contact, req.userSession.userId);

        res.status(201).json({ success: true, itemId: Number(result.lastInsertRowid) });
    } catch (error) {
        console.error("Report item error:", error.message);
        res.status(500).json({ success: false, message: "Could not report item." });
    }
});

app.patch("/api/lost-found/:id/resolve", requireLogin, (req, res) => {
    try {
        const itemId = Number(req.params.id);
        const item = db.prepare("SELECT * FROM lost_found WHERE id = ?").get(itemId);
        if (!item) {
            return res.status(404).json({ success: false, message: "Item not found." });
        }
        if (item.created_by !== req.userSession.userId && !req.userSession.isAdmin) {
            return res.status(403).json({ success: false, message: "Not allowed." });
        }
        if (item.status === "resolved") {
            return res.json({ success: true, alreadyResolved: true, status: "resolved" });
        }

        db.prepare("UPDATE lost_found SET status = 'resolved' WHERE id = ?").run(itemId);
        res.json({ success: true, alreadyResolved: false, status: "resolved" });
    } catch (error) {
        console.error("Resolve item error:", error.message);
        res.status(500).json({ success: false, message: "Could not update item." });
    }
});

app.delete("/api/lost-found/:id", requireLogin, (req, res) => {
    try {
        const itemId = Number(req.params.id);
        const item = db.prepare("SELECT * FROM lost_found WHERE id = ?").get(itemId);
        if (!item) {
            return res.status(404).json({ success: false, message: "Item not found." });
        }
        if (item.created_by !== req.userSession.userId && !req.userSession.isAdmin) {
            return res.status(403).json({ success: false, message: "Not allowed." });
        }

        db.prepare("DELETE FROM lost_found WHERE id = ?").run(itemId);
        res.json({ success: true });
    } catch (error) {
        console.error("Delete item error:", error.message);
        res.status(500).json({ success: false, message: "Could not delete item." });
    }
});

/* =====================================================
   NOTIFICATIONS (EXACT UNREAD COUNT + NORMALIZED UTC)
===================================================== */

app.get("/api/notifications", requireLogin, (req, res) => {
    try {
        const userId = req.userSession.userId;
        const unreadCount = db.prepare(
            "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0"
        ).get(userId).count;

        const notifications = db.prepare(`
            SELECT
                n.*,
                u.full_name AS actor_name,
                u.profile_picture AS actor_profile_picture
            FROM notifications n
            LEFT JOIN users u ON u.id = n.actor_id
            WHERE n.user_id = ?
            ORDER BY n.created_at DESC, n.id DESC
            LIMIT 100
        `).all(userId).map(n => ({
            ...n,
            is_read: Boolean(n.is_read),
            created_at: normalizeTimestamp(n.created_at)
        }));

        res.json({ success: true, unreadCount, notifications });
    } catch (error) {
        console.error("Notifications error:", error.message);
        res.status(500).json({ success: false, message: "Could not load notifications." });
    }
});

app.patch("/api/notifications/read-all", requireLogin, (req, res) => {
    try {
        db.prepare("UPDATE notifications SET is_read = 1 WHERE user_id = ?").run(req.userSession.userId);
        res.json({ success: true, unreadCount: 0 });
    } catch (error) {
        console.error("Read all notifications error:", error.message);
        res.status(500).json({ success: false, message: "Could not update notifications." });
    }
});

app.patch("/api/notifications/:id/read", requireLogin, (req, res) => {
    try {
        const result = db.prepare(
            "UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?"
        ).run(req.params.id, req.userSession.userId);

        const unreadCount = db.prepare(
            "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0"
        ).get(req.userSession.userId).count;

        res.json({ success: true, updated: result.changes > 0, unreadCount });
    } catch (error) {
        console.error("Read notification error:", error.message);
        res.status(500).json({ success: false, message: "Could not update notification." });
    }
});

app.delete("/api/notifications/:id", requireLogin, (req, res) => {
    try {
        db.prepare("DELETE FROM notifications WHERE id = ? AND user_id = ?").run(
            req.params.id,
            req.userSession.userId
        );
        const unreadCount = db.prepare(
            "SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0"
        ).get(req.userSession.userId).count;
        res.json({ success: true, unreadCount });
    } catch (error) {
        console.error("Delete notification error:", error.message);
        res.status(500).json({ success: false, message: "Could not delete notification." });
    }
});

/* =====================================================
   ADMIN APIS & REPORTS
===================================================== */

app.get("/api/admin/users", requireAdmin, (_req, res) => {
    try {
        const users = db.prepare(`
            SELECT
                id, email, student_id, email_verified, account_status, is_admin,
                full_name, department, course, semester, section, bio, profile_picture, created_at
            FROM users
            ORDER BY created_at DESC, id DESC
        `).all().map(u => ({
            ...u,
            email_verified: Boolean(u.email_verified),
            is_admin: u.is_admin === 1,
            profile_complete: Boolean(
                u.full_name?.trim() && u.department?.trim() && u.course?.trim() &&
                u.semester?.trim() && u.section?.trim()
            ),
            created_at: normalizeTimestamp(u.created_at)
        }));

        const pendingUsers = users.filter(u => u.account_status === "pending");
        const approvedUsers = users.filter(u => u.account_status === "approved");
        const rejectedUsers = users.filter(u => u.account_status === "rejected");

        res.json({
            success: true,
            isDemo: Boolean(requestDatabase.getStore()?.demo),
            stats: {
                total: users.length,
                pending: pendingUsers.length,
                approved: approvedUsers.length,
                rejected: rejectedUsers.length,
                admins: users.filter(u => u.is_admin).length,
                verifiedPending: pendingUsers.filter(u => u.email_verified && u.profile_complete).length
            },
            pendingUsers,
            users
        });
    } catch (error) {
        console.error("Admin users error:", error.message);
        res.status(500).json({ success: false, message: "Failed to load students." });
    }
});

app.patch("/api/admin/users/status", requireAdmin, (req, res) => {
    try {
        const userId = Number(req.body.userId);
        const status = req.body.status;

        if (!Number.isInteger(userId) || userId <= 0 || !["approved", "rejected"].includes(status)) {
            return res.status(400).json({ success: false, message: "Invalid user ID or status." });
        }
        if (requestDatabase.getStore()?.demo) {
            const target = db.prepare("SELECT email FROM users WHERE id = ?").get(userId);
            if (target && [DEMO_STUDENT, DEMO_ADMIN].includes(target.email)) {
                return res.status(403).json({ success: false, message: "This demo sign-in account must remain active. Try another sample student." });
            }
        }

        const result = db.prepare(
            "UPDATE users SET account_status = ? WHERE id = ?"
        ).run(status, userId);

        if (result.changes === 0) {
            return res.status(404).json({ success: false, message: "Student not found." });
        }

        if (status === "rejected") {
            db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
            db.prepare("DELETE FROM onboarding_grants WHERE user_id = ?").run(userId);
        }

        res.json({ success: true, message: `Student ${status} successfully.` });
    } catch (error) {
        console.error("Status update error:", error.message);
        res.status(500).json({ success: false, message: "Failed to update student status." });
    }
});

app.get("/api/admin/reports", requireAdmin, (_req, res) => {
    try {
        const statusRows = db.prepare(`
            SELECT account_status, COUNT(*) AS count
            FROM users
            GROUP BY account_status
        `).all();

        const deptRows = db.prepare(`
            SELECT COALESCE(NULLIF(TRIM(department), ''), 'Unspecified') AS department, COUNT(*) AS count
            FROM users
            GROUP BY COALESCE(NULLIF(TRIM(department), ''), 'Unspecified')
            ORDER BY count DESC
        `).all();

        const verification = db.prepare(`
            SELECT
                SUM(CASE WHEN email_verified = 1 THEN 1 ELSE 0 END) AS email_verified,
                SUM(CASE WHEN email_verified = 0 THEN 1 ELSE 0 END) AS email_unverified,
                SUM(CASE WHEN account_status = 'pending' AND email_verified = 1 AND full_name IS NOT NULL AND TRIM(full_name) != '' THEN 1 ELSE 0 END) AS ready_for_review
            FROM users
        `).get();

        const activity = db.prepare(`
            SELECT
                (SELECT COUNT(*) FROM posts) AS posts,
                (SELECT COUNT(*) FROM events) AS events,
                (SELECT COUNT(*) FROM event_rsvps) AS event_rsvps,
                (SELECT COUNT(*) FROM clubs WHERE status = 'approved') AS clubs,
                (SELECT COUNT(*) FROM clubs WHERE status = 'pending') AS pending_clubs,
                (SELECT COUNT(*) FROM club_members WHERE status = 'approved') AS club_memberships,
                (SELECT COUNT(*) FROM lost_found WHERE status = 'open') AS open_lost_found,
                (SELECT COUNT(*) FROM lost_found WHERE status = 'resolved') AS resolved_lost_found,
                (SELECT COUNT(*) FROM student_reviews WHERE status = 'approved' AND public_consent = 1) AS approved_reviews,
                (SELECT COUNT(*) FROM student_reviews WHERE status = 'pending') AS pending_reviews
        `).get();

        res.json({
            success: true,
            generatedAt: new Date().toISOString(),
            registrationsByStatus: statusRows,
            registrationsByDepartment: deptRows,
            verification: {
                emailVerified: Number(verification.email_verified || 0),
                emailUnverified: Number(verification.email_unverified || 0),
                readyForReview: Number(verification.ready_for_review || 0)
            },
            activity
        });
    } catch (error) {
        console.error("Admin reports error:", error.message);
        res.status(500).json({ success: false, message: "Failed to load reports." });
    }
});

/* =====================================================
   STUDENT REVIEWS (MODERATED FIRST-PARTY + OPTIONAL PLACES)
===================================================== */

function safeFirstName(fullName) {
    const clean = String(fullName || "").trim();
    if (!clean) return "JIS Student";
    return clean.split(/\s+/)[0];
}

app.get("/api/reviews", async (_req, res) => {
    try {
        const rows = db.prepare(`
            SELECT
                r.id,
                r.rating,
                r.title,
                r.body,
                r.created_at,
                r.updated_at,
                u.full_name,
                u.department,
                u.course
            FROM student_reviews r
            INNER JOIN users u ON u.id = r.user_id
            WHERE r.status = 'approved'
              AND r.public_consent = 1
              AND u.account_status = 'approved'
            ORDER BY r.updated_at DESC, r.id DESC
            LIMIT 50
        `).all();

        const agg = db.prepare(`
            SELECT COUNT(*) AS count, AVG(r.rating) AS avg_rating
            FROM student_reviews r
            INNER JOIN users u ON u.id = r.user_id
            WHERE r.status = 'approved'
              AND r.public_consent = 1
              AND u.account_status = 'approved'
        `).get();

        const count = Number(agg.count || 0);
        const average = count > 0 ? Number(Number(agg.avg_rating).toFixed(1)) : null;

        let googlePlaces = null;
        if (process.env.GOOGLE_PLACES_API_KEY && process.env.GOOGLE_PLACES_PLACE_ID) {
            try {
                const placeId = encodeURIComponent(process.env.GOOGLE_PLACES_PLACE_ID);
                const resp = await fetch(
                    `https://places.googleapis.com/v1/places/${placeId}`,
                    {
                        headers: {
                            "X-Goog-Api-Key": process.env.GOOGLE_PLACES_API_KEY,
                            "X-Goog-FieldMask": "displayName,rating,userRatingCount,googleMapsUri,reviews"
                        }
                    }
                );
                if (resp.ok) {
                    const data = await resp.json();
                    googlePlaces = {
                        name: data.displayName?.text || "JIS University",
                        rating: data.rating ?? null,
                        userRatingCount: data.userRatingCount ?? 0,
                        googleMapsUri: data.googleMapsUri || "https://www.google.com/maps/search/?api=1&query=JIS+University+81+Nilgunj+Road+Agarpara+Kolkata+700109",
                        reviews: (data.reviews || []).slice(0, 5).map(rv => ({
                            authorName: rv.authorAttribution?.displayName || "Google Reviewer",
                            rating: rv.rating,
                            text: rv.text?.text || "",
                            relativeTime: rv.relativePublishTimeDescription || ""
                        }))
                    };
                }
            } catch {
                // Keep first-party reviews resilient when Places is unreachable
            }
        }

        res.json({
            success: true,
            source: "student",
            summary: { average, count },
            reviews: rows.map(r => ({
                id: r.id,
                rating: Number(r.rating),
                title: r.title || "",
                body: r.body,
                authorLabel: safeFirstName(r.full_name),
                department: r.department || "",
                course: r.course || "",
                createdAt: normalizeTimestamp(r.created_at),
                updatedAt: normalizeTimestamp(r.updated_at)
            })),
            googlePlaces
        });
    } catch (error) {
        console.error("Load reviews error:", error.message);
        res.status(500).json({ success: false, message: "Could not load university reviews." });
    }
});

app.get("/api/reviews/mine", requireLogin, (req, res) => {
    try {
        const row = db.prepare(`
            SELECT id, rating, title, body, public_consent, status, created_at, updated_at
            FROM student_reviews
            WHERE user_id = ?
        `).get(req.userSession.userId);

        res.json({
            success: true,
            review: row
                ? {
                    id: row.id,
                    rating: Number(row.rating),
                    title: row.title || "",
                    body: row.body,
                    publicConsent: Boolean(row.public_consent),
                    status: row.status,
                    createdAt: normalizeTimestamp(row.created_at),
                    updatedAt: normalizeTimestamp(row.updated_at)
                }
                : null
        });
    } catch (error) {
        console.error("My review error:", error.message);
        res.status(500).json({ success: false, message: "Could not load your review." });
    }
});

function handleUpsertReview(req, res) {
    try {
        const rating = Number(req.body.rating);
        const title = String(req.body.title || "").trim();
        const body = String(req.body.body || "").trim();
        const publicConsent = Boolean(req.body.publicConsent);

        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
            return res.status(400).json({ success: false, message: "Please select a rating between 1 and 5." });
        }
        if (body.length < 20 || body.length > 1200) {
            return res.status(400).json({
                success: false,
                message: "Review text must be between 20 and 1200 characters."
            });
        }
        if (title.length > 100) {
            return res.status(400).json({ success: false, message: "Review title cannot exceed 100 characters." });
        }
        if (!publicConsent) {
            return res.status(400).json({
                success: false,
                message: "Please confirm consent to display your review publicly on Unisphere."
            });
        }

        const existing = db.prepare("SELECT id FROM student_reviews WHERE user_id = ?").get(req.userSession.userId);
        if (existing) {
            db.prepare(`
                UPDATE student_reviews
                SET rating = ?, title = ?, body = ?, public_consent = 1, status = 'pending', updated_at = CURRENT_TIMESTAMP
                WHERE user_id = ?
            `).run(rating, title, body, req.userSession.userId);
        } else {
            db.prepare(`
                INSERT INTO student_reviews (user_id, rating, title, body, public_consent, status)
                VALUES (?, ?, ?, ?, 1, 'pending')
            `).run(req.userSession.userId, rating, title, body);
        }

        const saved = db.prepare(`
            SELECT id, rating, title, body, public_consent, status, created_at, updated_at
            FROM student_reviews
            WHERE user_id = ?
        `).get(req.userSession.userId);

        res.status(existing ? 200 : 201).json({
            success: true,
            message: "Review submitted for administrator moderation before public display.",
            review: {
                id: saved.id,
                rating: Number(saved.rating),
                title: saved.title || "",
                body: saved.body,
                publicConsent: Boolean(saved.public_consent),
                status: saved.status,
                createdAt: normalizeTimestamp(saved.created_at),
                updatedAt: normalizeTimestamp(saved.updated_at)
            }
        });
    } catch (error) {
        console.error("Upsert review error:", error.message);
        res.status(500).json({ success: false, message: "Could not save your review." });
    }
}

app.post("/api/reviews", requireLogin, handleUpsertReview);
app.put("/api/reviews/mine", requireLogin, handleUpsertReview);

app.delete("/api/reviews/mine", requireLogin, (req, res) => {
    try {
        db.prepare("DELETE FROM student_reviews WHERE user_id = ?").run(req.userSession.userId);
        res.json({ success: true, message: "Your review has been withdrawn and removed." });
    } catch (error) {
        console.error("Delete review error:", error.message);
        res.status(500).json({ success: false, message: "Could not withdraw your review." });
    }
});

app.get("/api/admin/reviews", requireAdmin, (_req, res) => {
    try {
        const reviews = db.prepare(`
            SELECT
                r.id, r.user_id, r.rating, r.title, r.body, r.public_consent, r.status,
                r.created_at, r.updated_at,
                u.full_name, u.email, u.student_id, u.department, u.course
            FROM student_reviews r
            INNER JOIN users u ON u.id = r.user_id
            ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.updated_at DESC
        `).all().map(r => ({
            ...r,
            rating: Number(r.rating),
            public_consent: Boolean(r.public_consent),
            created_at: normalizeTimestamp(r.created_at),
            updated_at: normalizeTimestamp(r.updated_at)
        }));

        res.json({ success: true, reviews });
    } catch (error) {
        console.error("Admin reviews error:", error.message);
        res.status(500).json({ success: false, message: "Could not load student reviews." });
    }
});

app.patch("/api/admin/reviews/:id/status", requireAdmin, (req, res) => {
    try {
        const reviewId = Number(req.params.id);
        const status = req.body.status;
        if (!Number.isInteger(reviewId) || reviewId <= 0 || !["approved", "rejected"].includes(status)) {
            return res.status(400).json({ success: false, message: "Invalid review ID or status." });
        }

        const result = db.prepare(`
            UPDATE student_reviews
            SET status = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).run(status, reviewId);

        if (result.changes === 0) {
            return res.status(404).json({ success: false, message: "Review not found." });
        }

        res.json({ success: true, message: `Review ${status}.` });
    } catch (error) {
        console.error("Moderate review error:", error.message);
        res.status(500).json({ success: false, message: "Could not moderate review." });
    }
});

/* =====================================================
   SOCIAL, MESSAGING, STORIES, MEDIA, MARKETPLACE, SEARCH
===================================================== */

const attachSocialRoutes = require("./routes/social");
attachSocialRoutes(app, {
    db,
    requireLogin,
    formatUser,
    normalizeTimestamp,
    isBlockedBetween,
    isOnlineForViewer,
    safeUnlink,
    persistUpload,
    UPLOADS_DIR,
    runSingleUpload,
    coverUpload,
    marketplaceUpload,
    storyMediaUpload,
    docUpload,
    MIME_EXTENSIONS,
    VIDEO_EXTENSIONS,
    verifyImageMagicBytes,
    verifyVideoMagicBytes,
    verifyDocumentMagicBytes
});

app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    console.error("Request error:", error.message);
    const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 503;
    return res.status(status).json({
        success: false,
        message: status === 413 ? "Upload exceeds the request size limit."
            : status === 400 ? "Invalid request."
            : "Service unavailable. Please try again."
    });
});

/* =====================================================
   START SERVER
===================================================== */

function startServer(port = PORT) {
    const server = app.listen(port, () => {
        const addr = server.address();
        const activePort = typeof addr === "object" && addr ? addr.port : port;
        console.log(`Unisphere server running at http://localhost:${activePort}`);
    });
    server.on("error", (error) => {
        console.error("Server error:", error.message);
    });
    return server;
}

if (require.main === module) {
    startServer(PORT);
}

module.exports = { app, db, startServer };
