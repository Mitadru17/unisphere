const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");

// Set up isolated temp workspace BEFORE requiring server.js
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jiscampus-test-"));
const dbFile = path.join(tmpRoot, "test.db");
const uploadsDir = path.join(tmpRoot, "uploads");

// First verify additive migration on a synthetic legacy schema (v0 without image_url, post_type, sessions, etc.)
{
    const legacy = new Database(dbFile);
    legacy.exec(`
        CREATE TABLE users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT UNIQUE NOT NULL,
            student_id TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            email_verified INTEGER DEFAULT 0,
            account_status TEXT DEFAULT 'pending',
            full_name TEXT,
            department TEXT,
            course TEXT,
            semester TEXT,
            section TEXT,
            bio TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE posts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            content TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
    `);
    legacy.prepare(
        "INSERT INTO users (email, student_id, password_hash, email_verified, account_status, full_name) VALUES (?, ?, ?, 1, 'approved', ?)"
    ).run("legacy@jis.test", "LEG001", "$2b$10$abcdefghijklmnopqrstuv", "Legacy Student");
    legacy.close();
}

process.env.DB_PATH = dbFile;
process.env.UPLOADS_DIR = uploadsDir;
process.env.TURSO_DATABASE_URL = "";
process.env.TURSO_AUTH_TOKEN = "";
process.env.DEMO_DATABASE_URL = "";
process.env.DEMO_AUTH_TOKEN = "";
process.env.DEMO_DB_PATH = path.join(tmpRoot, "demo.db");
process.env.VERCEL = "";
process.env.MAIL_MODE = "stub";
process.env.OTP_COOLDOWN_MS = "0";
process.env.ADMIN_EMAIL = "admin@jis.test";

// Exercise the production database driver against a temporary SQLite file.
// The normal suite still uses the legacy migration path and better-sqlite3.
if (process.env.TEST_HOSTED_DRIVER === "1") {
    require("../database").close();
    delete require.cache[require.resolve("../database")];
    const { execFileSync } = require("node:child_process");
    const { pathToFileURL } = require("node:url");
    execFileSync(process.execPath, [path.join(__dirname, "../scripts/import-database.js"), "--demo", "--shared"], {
        env: { ...process.env, TURSO_DATABASE_URL: pathToFileURL(dbFile).href, TURSO_AUTH_TOKEN: "local-test-only" },
        stdio: "pipe"
    });
    process.env.TURSO_DATABASE_URL = dbFile;
    process.env.TURSO_AUTH_TOKEN = "local-test-only";
}

const { app, db, startServer } = require("../server");

let server;
let baseUrl;

// Simple cookie jar client for multi-role testing
class Client {
    constructor() {
        this.cookies = new Map();
    }
    cookieHeader() {
        return Array.from(this.cookies.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join("; ");
    }
    storeCookies(res) {
        const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        for (const raw of setCookies) {
            const [pair] = raw.split(";");
            const eq = pair.indexOf("=");
            if (eq === -1) continue;
            const name = pair.slice(0, eq).trim();
            const val = pair.slice(eq + 1).trim();
            if (!val || /Max-Age=0/i.test(raw)) {
                this.cookies.delete(name);
            } else {
                this.cookies.set(name, val);
            }
        }
    }
    async request(urlPath, { method = "GET", body, headers = {}, redirect = "manual" } = {}) {
        const reqHeaders = { ...headers };
        const cookie = this.cookieHeader();
        if (cookie) reqHeaders.Cookie = cookie;
        let payload = body;
        if (body && !(body instanceof FormData) && typeof body === "object") {
            reqHeaders["Content-Type"] = "application/json";
            payload = JSON.stringify(body);
        }
        const res = await fetch(`${baseUrl}${urlPath}`, {
            method,
            headers: reqHeaders,
            body: payload,
            redirect
        });
        this.storeCookies(res);
        const contentType = res.headers.get("content-type") || "";
        const data = contentType.includes("application/json") ? await res.json() : await res.text();
        return { status: res.status, headers: res.headers, data };
    }
}

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
    "hex"
);

test.before(async () => {
    server = startServer(0);
    await new Promise(resolve => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.closeDemoDatabase();
    db.close();
    try {
        fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
        // libSQL's native handle can keep the file open until process exit on Windows.
        if (!(process.platform === "win32" && process.env.TEST_HOSTED_DRIVER === "1" && error.code === "EPERM")) throw error;
    }
});

test("Demo student and admin can showcase populated features in an isolated workspace", async () => {
    const student = new Client();
    const admin = new Client();
    const studentLogin = await student.request("/api/demo-login", { method: "POST", body: { role: "student" } });
    assert.equal(studentLogin.status, 200);
    assert.equal(studentLogin.data.user.isDemo, true);
    assert.equal(studentLogin.data.user.isAdmin, false);
    assert.match(student.cookieHeader(), /jis_session=demo_/);
    const adminLogin = await admin.request("/api/demo-login", { method: "POST", body: { role: "admin" } });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.isAdmin, true);
    assert.equal((await student.request("/api/admin/users")).status, 403);
    assert.equal((await admin.request("/admin/admin.html")).status, 200);

    const feed = await student.request("/api/posts");
    assert.ok(feed.data.posts.length >= 8);
    const photo = feed.data.posts.find(post => post.image_url);
    assert.ok(photo);
    const media = await fetch(baseUrl + photo.image_url, { headers: { Cookie: student.cookieHeader() } });
    assert.equal(media.status, 200);
    assert.ok((await media.arrayBuffer()).byteLength > 0);
    for (const [url, key] of [
        ["/api/notifications", "notifications"], ["/api/conversations", "conversations"],
        ["/api/events", "events"], ["/api/clubs", "clubs"], ["/api/marketplace", "listings"],
        ["/api/files", "files"], ["/api/lost-found", "items"], ["/api/saved-posts", "posts"]
    ]) {
        const result = await student.request(url);
        assert.equal(result.status, 200, url);
        assert.ok(result.data[key]?.length > 0, url + " should have demo data");
    }

    const form = new FormData();
    form.append("content", "A private demo-only test post");
    form.append("postImage", new Blob([TINY_PNG], { type: "image/png" }), "demo.png");
    const created = await student.request("/api/posts", { method: "POST", body: form });
    assert.equal(created.status, 201);
    assert.equal(db.prepare("SELECT count(*) AS n FROM posts WHERE content = ?").get("A private demo-only test post").n, 0);
    const uploaded = await fetch(baseUrl + created.data.post.image_url, { headers: { Cookie: student.cookieHeader() } });
    assert.equal(uploaded.status, 200);

    const users = await admin.request("/api/admin/users");
    const reports = await admin.request("/api/admin/reports");
    assert.equal(reports.status, 200);
    assert.equal(reports.data.success, true);
    const pending = users.data.pendingUsers.find(user => user.email === "new-student@unisphere.example");
    assert.ok(pending);
    assert.equal((await admin.request("/api/admin/users/status", { method: "PATCH", body: { userId: pending.id, status: "approved" } })).status, 200);
    const clubQueue = await admin.request("/api/admin/clubs?status=pending");
    assert.ok(clubQueue.data.clubs.length);
    assert.equal((await admin.request("/api/admin/clubs/" + clubQueue.data.clubs[0].id + "/status", { method: "PATCH", body: { status: "approved" } })).status, 200);
    const reviews = await admin.request("/api/admin/reviews");
    const pendingReview = reviews.data.reviews.find(review => review.status === "pending");
    assert.ok(pendingReview);
    assert.equal((await admin.request("/api/admin/reviews/" + pendingReview.id + "/status", { method: "PATCH", body: { status: "approved" } })).status, 200);
    assert.equal((await admin.request("/api/admin/users/status", { method: "PATCH", body: { userId: studentLogin.data.user.id, status: "rejected" } })).status, 403);
    assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE email LIKE '%@unisphere.example'").get().n, 0);
    assert.equal((await student.request("/api/logout", { method: "POST" })).status, 200);
    assert.equal((await student.request("/api/me")).status, 401);
});

test("1. Legacy schema migration preserves existing rows and adds new columns/tables", () => {
    const legacyUser = db.prepare("SELECT * FROM users WHERE email = ?").get("legacy@jis.test");
    assert.equal(legacyUser.student_id, "LEG001");
    assert.equal(legacyUser.is_admin, 0);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name);
    for (const required of ["sessions", "onboarding_grants", "password_resets", "event_rsvps", "saved_posts"]) {
        assert.ok(tables.includes(required), `Missing migrated table: ${required}`);
    }
});

test("Live stream delivers friend requests and chat changes from another session", async () => {
    const student = new Client();
    const admin = new Client();
    const studentLogin = await student.request("/api/demo-login", { method: "POST", body: { role: "student" } });
    const adminLogin = await admin.request("/api/demo-login", { method: "POST", body: { role: "admin" } });
    assert.equal(studentLogin.status, 200);
    assert.equal(adminLogin.status, 200);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let reader;
    try {
        const response = await fetch(baseUrl + "/api/live", { headers: { Cookie: student.cookieHeader() }, signal: controller.signal });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type"), /text\/event-stream/);
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const snapshot = async () => {
            while (true) {
                const newline = buffer.indexOf("\n");
                if (newline >= 0) {
                    const line = buffer.slice(0, newline);
                    buffer = buffer.slice(newline + 1);
                    if (line.startsWith("data: ")) return JSON.parse(line.slice(6));
                    continue;
                }
                const part = await reader.read();
                assert.equal(part.done, false, "Live stream closed unexpectedly");
                buffer += decoder.decode(part.value, { stream: true });
            }
        };
        const baseline = await snapshot();
        const request = await admin.request("/api/friends/request", { method: "POST", body: { userId: studentLogin.data.user.id } });
        assert.equal(request.status, 201);
        const changed = await snapshot();
        assert.ok(changed.friends > baseline.friends);
        assert.ok(changed.notifications > baseline.notifications);
        const friends = await student.request("/api/friends");
        assert.ok(friends.data.incoming.some(person => person.id === adminLogin.data.user.id));

        const direct = await admin.request("/api/conversations/direct", { method: "POST", body: { userId: studentLogin.data.user.id } });
        assert.equal(direct.status, 200);
        const conversation = direct.data.conversation.id;
        const sent = await admin.request(`/api/conversations/${conversation}/messages`, { method: "POST", body: { body: "Live message from another session" } });
        assert.equal(sent.status, 201);
        const next = await snapshot();
        assert.ok(next.chat > changed.chat);
        const delta = await student.request(`/api/conversations/${conversation}/messages?afterId=${sent.data.message.id - 1}`);
        assert.equal(delta.status, 200);
        assert.equal(delta.data.messages[0].body, "Live message from another session");
    } finally {
        clearTimeout(timeout);
        controller.abort();
        await reader?.cancel().catch(() => {});
    }
});

test("2. Static isolation blocks server files, DB, and unauthenticated uploads", async () => {
    const guest = new Client();
    assert.equal((await guest.request("/server.js")).status, 404);
    assert.equal((await guest.request("/database.js")).status, 404);
    assert.equal((await guest.request("/jiscampus.db")).status, 404);
    assert.equal((await guest.request("/.env")).status, 404);
    assert.equal((await guest.request("/package.json")).status, 404);
    assert.equal((await guest.request("/uploads/posts/nonexistent.png")).status, 401);
    assert.equal((await guest.request("/admin/admin.html")).status, 302);
    assert.equal((await guest.request("/index.html")).status, 200);
    assert.equal((await guest.request("/campus.html")).status, 200);
});

test("3. Full applicant journey: signup -> mail failure resume -> OTP -> profile setup -> pending -> admin approve -> login -> logout", async () => {
    const applicant = new Client();
    const admin = new Client();

    // Seed admin directly in DB with approved status & is_admin=1
    const bcrypt = require("bcryptjs");
    const adminHash = await bcrypt.hash("AdminPass123!", 10);
    db.prepare(`
        INSERT INTO users (email, student_id, password_hash, email_verified, account_status, is_admin, full_name, department, course, semester, section)
        VALUES ('admin@jis.test', 'ADM001', ?, 1, 'approved', 1, 'Campus Admin', 'Administration', 'Staff', '1', 'A')
    `).run(adminHash);

    // Step A: Register applicant
    const reg = await applicant.request("/api/register", {
        method: "POST",
        body: { email: "mina@jis.test", studentId: "JIS2026-01", password: "Password123!" }
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.success, true);

    // Step B: Simulate mail failure, then verify safe resume on retry
    process.env.MAIL_FAIL = "1";
    const failedMail = await applicant.request("/api/send-otp", {
        method: "POST",
        body: { email: "mina@jis.test" }
    });
    assert.equal(failedMail.status, 500);
    delete process.env.MAIL_FAIL;

    const resumeReg = await applicant.request("/api/register", {
        method: "POST",
        body: { email: "mina@jis.test", studentId: "JIS2026-01", password: "Password123!" }
    });
    assert.equal(resumeReg.status, 200);
    assert.equal(resumeReg.data.resumed, true);

    // Step C: Send OTP & verify wrong code then right code
    const sent = await applicant.request("/api/send-otp", {
        method: "POST",
        body: { email: "mina@jis.test" }
    });
    assert.equal(sent.status, 200);
    const lastMail = app.locals.sentEmails.at(-1);
    const otpMatch = lastMail.text.match(/\b(\d{6})\b/);
    assert.ok(otpMatch, "OTP should be 6 digits");
    const otp = otpMatch[1];

    const wrongOtp = await applicant.request("/api/verify-otp", {
        method: "POST",
        body: { email: "mina@jis.test", otp: "000000" }
    });
    assert.equal(wrongOtp.status, 400);

    const verified = await applicant.request("/api/verify-otp", {
        method: "POST",
        body: { email: "mina@jis.test", otp }
    });
    assert.equal(verified.status, 200);

    // Onboarding grant must NOT allow campus access
    const blockedFeed = await applicant.request("/api/posts");
    assert.equal(blockedFeed.status, 401);

    // Onboarding grant MUST allow profile-setup (fixes 401 bug!)
    const setup = await applicant.request("/api/profile-setup", {
        method: "PATCH",
        body: {
            fullName: "Mina Roy",
            department: "Computer Science",
            course: "BCA",
            semester: "5",
            section: "A",
            bio: "Robotics & web enthusiast"
        }
    });
    assert.equal(setup.status, 200);
    assert.equal(setup.data.accountStatus, "pending");

    // Pending user cannot sign in
    const pendingLogin = await applicant.request("/api/login", {
        method: "POST",
        body: { email: "mina@jis.test", password: "Password123!" }
    });
    assert.equal(pendingLogin.status, 403);
    assert.equal(pendingLogin.data.code, "ACCOUNT_PENDING");

    // Admin signs in, inspects reports, and approves Mina
    const adminLogin = await admin.request("/api/login", {
        method: "POST",
        body: { email: "admin@jis.test", password: "AdminPass123!" }
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.isAdmin, true);

    const reports = await admin.request("/api/admin/reports");
    assert.equal(reports.status, 200);
    assert.ok(reports.data.verification.readyForReview >= 1);

    const approve = await admin.request("/api/admin/users/status", {
        method: "PATCH",
        body: { userId: reg.data.userId, status: "approved" }
    });
    assert.equal(approve.status, 200);

    // Approved student signs in with rememberMe, accesses /api/me, then logs out
    const studentLogin = await applicant.request("/api/login", {
        method: "POST",
        body: { email: "mina@jis.test", password: "Password123!", rememberMe: true }
    });
    assert.equal(studentLogin.status, 200);

    const meBefore = await applicant.request("/api/me");
    assert.equal(meBefore.status, 200);
    assert.equal(meBefore.data.user.fullName, "Mina Roy");

    const logout = await applicant.request("/api/logout", { method: "POST" });
    assert.equal(logout.status, 200);

    // After logout, /api/me MUST return 401
    const meAfter = await applicant.request("/api/me");
    assert.equal(meAfter.status, 401);
});

test("4. Password recovery flow is non-disclosing and revokes existing sessions", async () => {
    const student = new Client();
    const login = await student.request("/api/login", {
        method: "POST",
        body: { email: "mina@jis.test", password: "Password123!" }
    });
    assert.equal(login.status, 200);

    // Non-existent email returns identical 200 response
    const ghost = await student.request("/api/forgot-password", {
        method: "POST",
        body: { email: "nobody@jis.test" }
    });
    assert.equal(ghost.status, 200);

    // Real email sends reset code
    const real = await student.request("/api/forgot-password", {
        method: "POST",
        body: { email: "mina@jis.test" }
    });
    assert.equal(real.status, 200);
    assert.equal(real.data.message, ghost.data.message);

    const resetMail = app.locals.sentEmails.at(-1);
    const code = resetMail.text.match(/\b(\d{6})\b/)[1];

    const reset = await student.request("/api/reset-password", {
        method: "POST",
        body: { email: "mina@jis.test", code, newPassword: "NewPassword456!" }
    });
    assert.equal(reset.status, 200);

    // Old password fails, new password works
    const oldLogin = await student.request("/api/login", {
        method: "POST",
        body: { email: "mina@jis.test", password: "Password123!" }
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await student.request("/api/login", {
        method: "POST",
        body: { email: "mina@jis.test", password: "NewPassword456!" }
    });
    assert.equal(newLogin.status, 200);
});

test("5. Posts, magic-byte upload validation, saved post isolation, events RSVP, clubs, lost-found, and permissions", async () => {
    const mina = new Client();
    const ishan = new Client();
    const admin = new Client();
    const bcrypt = require("bcryptjs");

    const ishanHash = await bcrypt.hash("IshanPass123!", 10);
    db.prepare(`
        INSERT INTO users (email, student_id, password_hash, email_verified, account_status, full_name, department, course, semester, section)
        VALUES ('ishan@jis.test', 'JIS2026-02', ?, 1, 'approved', 'Ishan Sen', 'Computer Science', 'B.Tech', '6', 'B')
    `).run(ishanHash);

    await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } });
    await ishan.request("/api/login", { method: "POST", body: { email: "ishan@jis.test", password: "IshanPass123!" } });
    await admin.request("/api/login", { method: "POST", body: { email: "admin@jis.test", password: "AdminPass123!" } });

    // Reject spoofed non-image upload
    const badForm = new FormData();
    badForm.append("content", "Spoofed file");
    badForm.append("postImage", new Blob(["not-a-real-png"], { type: "image/png" }), "fake.png");
    const badUpload = await mina.request("/api/posts", { method: "POST", body: badForm });
    assert.equal(badUpload.status, 400);

    // Accept valid PNG upload + announcement type
    const goodForm = new FormData();
    goodForm.append("content", "Robotics club open house on Friday!");
    goodForm.append("postType", "announcement");
    goodForm.append("postImage", new Blob([TINY_PNG], { type: "image/png" }), "poster.png");
    const createdPost = await mina.request("/api/posts", { method: "POST", body: goodForm });
    assert.equal(createdPost.status, 201);
    assert.equal(createdPost.data.post.post_type, "announcement");
    if (process.env.TEST_HOSTED_DRIVER === "1") {
        const imageUrl = createdPost.data.post.image_url;
        const filename = path.basename(imageUrl);
        fs.unlinkSync(path.join(uploadsDir, "posts", filename));
        const restored = await fetch(baseUrl + imageUrl, { headers: { Cookie: mina.cookieHeader() } });
        assert.equal(restored.status, 200);
        assert.deepEqual(Buffer.from(await restored.arrayBuffer()), TINY_PNG);
    }
    const postId = createdPost.data.post.id;

    // Approved user can fetch uploaded image; guest cannot
    const imgOk = await ishan.request(createdPost.data.post.image_url);
    assert.equal(imgOk.status, 200);
    const guest = new Client();
    assert.equal((await guest.request(createdPost.data.post.image_url)).status, 401);

    // Owner-only post deletion: Admin CANNOT delete Mina's post
    const adminDeletePost = await admin.request(`/api/posts/${postId}`, { method: "DELETE" });
    assert.equal(adminDeletePost.status, 403);

    // Ishan likes, comments, and saves Mina's post; Mina's saved list stays isolated
    const likeRes = await ishan.request(`/api/posts/${postId}/like`, { method: "POST" });
    assert.equal(likeRes.status, 200);
    assert.equal(likeRes.data.liked, true);

    const commentRes = await ishan.request(`/api/posts/${postId}/comments`, {
        method: "POST",
        body: { content: "Count me in!" }
    });
    assert.equal(commentRes.status, 201);

    const saveRes = await ishan.request(`/api/posts/${postId}/save`, { method: "POST" });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.data.saved, true);

    const ishanSaved = await ishan.request("/api/saved-posts");
    assert.equal(ishanSaved.data.posts.length, 1);
    const minaSaved = await mina.request("/api/saved-posts");
    assert.equal(minaSaved.data.posts.length, 0);

    // Notifications unreadCount is accurate
    const minaNotes = await mina.request("/api/notifications");
    assert.equal(minaNotes.status, 200);
    assert.equal(minaNotes.data.unreadCount, 2);

    // Bounded feed query returns counts & viewer flags in 1 request
    const feed = await ishan.request("/api/posts?limit=20&offset=0");
    assert.equal(feed.status, 200);
    const feedPost = feed.data.posts.find(p => p.id === postId);
    assert.equal(feedPost.like_count, 1);
    assert.equal(feedPost.comment_count, 1);
    assert.equal(feedPost.liked_by_me, true);
    assert.equal(feedPost.saved_by_me, true);

    // Events creation (with event_date/event_time) + RSVP toggle
    const ev = await mina.request("/api/events", {
        method: "POST",
        body: {
            title: "Campus Design Sprint",
            description: "Two-hour collaborative build session.",
            event_date: "2026-12-20",
            event_time: "15:00",
            location: "Innovation Lab"
        }
    });
    assert.equal(ev.status, 201);
    const rsvp1 = await ishan.request(`/api/events/${ev.data.eventId}/rsvp`, { method: "POST" });
    assert.equal(rsvp1.data.going, true);
    assert.equal(rsvp1.data.rsvp_count, 1);
    const rsvp2 = await ishan.request(`/api/events/${ev.data.eventId}/rsvp`, { method: "POST" });
    assert.equal(rsvp2.data.going, false);
    assert.equal(rsvp2.data.rsvp_count, 0);

    // Clubs creation starts pending -> admin approves -> join request -> creator approves -> leave
    const club = await mina.request("/api/clubs", {
        method: "POST",
        body: { name: "Campus Radio", description: "Student podcasts & music" }
    });
    assert.equal(club.status, 201);
    assert.equal(club.data.status, "pending");
    const approveClub = await admin.request(`/api/admin/clubs/${club.data.clubId}/status`, {
        method: "PATCH",
        body: { status: "approved" }
    });
    assert.equal(approveClub.status, 200);
    const join1 = await ishan.request(`/api/clubs/${club.data.clubId}/join`, { method: "POST" });
    assert.equal(join1.data.status, "pending");
    assert.equal(join1.data.joined, false);
    assert.equal(join1.data.member_count, 1);
    const ishanId = db.prepare("SELECT id FROM users WHERE email = 'ishan@jis.test'").get().id;
    const approveMember = await mina.request(`/api/clubs/${club.data.clubId}/requests/${ishanId}`, {
        method: "POST",
        body: { action: "approve" }
    });
    assert.equal(approveMember.status, 200);
    assert.equal(approveMember.data.member_count, 2);
    const join2 = await ishan.request(`/api/clubs/${club.data.clubId}/join`, { method: "POST" });
    assert.equal(join2.data.joined, false);
    assert.equal(join2.data.member_count, 1);

    // Lost & Found creation + resolve idempotency
    const lf = await mina.request("/api/lost-found", {
        method: "POST",
        body: {
            title: "Blue Notebook",
            description: "Spiral notebook with CS lab notes.",
            item_type: "found",
            location: "Central Library",
            contact: "Library Desk"
        }
    });
    assert.equal(lf.status, 201);
    const res1 = await mina.request(`/api/lost-found/${lf.data.itemId}/resolve`, { method: "PATCH" });
    assert.equal(res1.data.status, "resolved");
    assert.equal(res1.data.alreadyResolved, false);
    const res2 = await mina.request(`/api/lost-found/${lf.data.itemId}/resolve`, { method: "PATCH" });
    assert.equal(res2.data.alreadyResolved, true);
});

test("6. Student reviews: consent validation, moderation gating, admin approval, privacy-safe public display, and withdrawal", async () => {
    const mina = new Client();
    const admin = new Client();
    const guest = new Client();

    await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } });
    await admin.request("/api/login", { method: "POST", body: { email: "admin@jis.test", password: "AdminPass123!" } });

    // Empty state before any approved reviews
    const emptyPublic = await guest.request("/api/reviews");
    assert.equal(emptyPublic.status, 200);
    assert.equal(emptyPublic.data.summary.count, 0);
    assert.equal(emptyPublic.data.summary.average, null);

    // Reject missing public consent
    const noConsent = await mina.request("/api/reviews", {
        method: "POST",
        body: { rating: 5, title: "Great labs", body: "Really appreciate the robotics lab and supportive professors at Agarpara.", publicConsent: false }
    });
    assert.equal(noConsent.status, 400);

    // Submit valid review -> starts as pending (hidden from public)
    const created = await mina.request("/api/reviews", {
        method: "POST",
        body: { rating: 5, title: "Supportive campus", body: "Really appreciate the robotics lab and supportive professors at JIS University Agarpara.", publicConsent: true }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.review.status, "pending");

    const stillHidden = await guest.request("/api/reviews");
    assert.equal(stillHidden.data.summary.count, 0);

    // Admin moderates and approves
    const adminList = await admin.request("/api/admin/reviews");
    assert.equal(adminList.status, 200);
    assert.equal(adminList.data.reviews.length, 1);

    const approve = await admin.request(`/api/admin/reviews/${created.data.review.id}/status`, {
        method: "PATCH",
        body: { status: "approved" }
    });
    assert.equal(approve.status, 200);

    // Now visible publicly with privacy-safe attribution (no email/studentId)
    const livePublic = await guest.request("/api/reviews");
    assert.equal(livePublic.data.summary.count, 1);
    assert.equal(livePublic.data.summary.average, 5);
    assert.equal(livePublic.data.reviews[0].authorLabel, "Mina");
    assert.equal(livePublic.data.reviews[0].email, undefined);

    // Editing resets to pending
    const edited = await mina.request("/api/reviews/mine", {
        method: "PUT",
        body: { rating: 4, title: "Updated review", body: "Updated thoughts on the campus library and student clubs in Agarpara.", publicConsent: true }
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.review.status, "pending");

    // Withdrawal deletes immediately
    const del = await mina.request("/api/reviews/mine", { method: "DELETE" });
    assert.equal(del.status, 200);
    const mineAfter = await mina.request("/api/reviews/mine");
    assert.equal(mineAfter.data.review, null);
});

test("7. Profile cover/avatar, unified completion, settings persistence, and privacy enforcement", async () => {
    const mina = new Client();
    const ishan = new Client();
    await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } });
    await ishan.request("/api/login", { method: "POST", body: { email: "ishan@jis.test", password: "IshanPass123!" } });

    const meBefore = await mina.request("/api/me");
    assert.equal(meBefore.status, 200);
    assert.ok(meBefore.data.user.completion.percent < 100);
    assert.ok(meBefore.data.user.completion.missingFields.includes("coverPhoto"));

    // Upload avatar + cover + interests + handle
    const avForm = new FormData();
    avForm.append("profilePicture", new Blob([TINY_PNG], { type: "image/png" }), "av.png");
    assert.equal((await mina.request("/api/profile-picture", { method: "POST", body: avForm })).status, 200);

    const covForm = new FormData();
    covForm.append("coverPhoto", new Blob([TINY_PNG], { type: "image/png" }), "cov.png");
    const covRes = await mina.request("/api/profile-cover", { method: "POST", body: covForm });
    assert.equal(covRes.status, 200);
    assert.ok(covRes.data.coverPhoto.startsWith("/uploads/profiles/"));

    const patchProf = await mina.request("/api/profile-setup", {
        method: "PATCH",
        body: {
            fullName: "Mina Roy",
            department: "Computer Science",
            course: "BCA",
            semester: "5",
            section: "A",
            bio: "Robotics & web enthusiast",
            interests: "Robotics, UI Design",
            handle: "minaroy"
        }
    });
    assert.equal(patchProf.status, 200);
    assert.equal(patchProf.data.user.completion.percent, 100);
    assert.equal(patchProf.data.user.handle, "minaroy");

    // Set visibility to friends-only & disable presence
    const setRes = await mina.request("/api/settings", {
        method: "PATCH",
        body: { visibility: "friends", presence: false, messages: "friends", reducedMotion: true }
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.data.preferences.visibility, "friends");
    assert.equal(setRes.data.preferences.presence, false);

    // Non-friend Ishan sees restricted profile and NEVER sees email or student_id
    const minaId = meBefore.data.user.id;
    const ishanView = await ishan.request(`/api/users/${minaId}/profile`);
    assert.equal(ishanView.status, 200);
    assert.equal(ishanView.data.user.visibility_restricted, true);
    assert.equal(ishanView.data.user.bio, null);
    assert.equal(ishanView.data.user.is_online, false);
    assert.equal(ishanView.data.user.email, undefined);
    assert.equal(ishanView.data.user.student_id, undefined);

    // Restore campus messaging/visibility for subsequent tests & verify cover delete
    await mina.request("/api/settings", {
        method: "PATCH",
        body: { visibility: "campus", presence: true, messages: "campus", reducedMotion: false }
    });
    const delCov = await mina.request("/api/profile-cover", { method: "DELETE" });
    assert.equal(delCov.status, 200);
    assert.equal(delCov.data.user.coverPhoto, null);
});

test("8. Friendships, mutual counts, simultaneous request auto-accept, and blocking", async () => {
    const mina = new Client();
    const ishan = new Client();
    const riya = new Client();
    const bcrypt = require("bcryptjs");

    const riyaHash = await bcrypt.hash("RiyaPass123!", 10);
    const riyaId = Number(
        db.prepare(`
            INSERT INTO users (email, student_id, password_hash, email_verified, account_status, full_name, department, course, semester, section)
            VALUES ('riya@jis.test', 'JIS2026-03', ?, 1, 'approved', 'Riya Ghosh', 'Information Technology', 'B.Tech', '4', 'A')
        `).run(riyaHash).lastInsertRowid
    );

    const minaId = (await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } })).data.user.id;
    const ishanId = (await ishan.request("/api/login", { method: "POST", body: { email: "ishan@jis.test", password: "IshanPass123!" } })).data.user.id;
    await riya.request("/api/login", { method: "POST", body: { email: "riya@jis.test", password: "RiyaPass123!" } });

    // Simultaneous request auto-accept: Mina -> Ishan, then Ishan -> Mina
    const r1 = await mina.request("/api/friends/request", { method: "POST", body: { userId: ishanId } });
    assert.equal(r1.status, 201);
    assert.equal(r1.data.status, "outgoing_pending");

    const r2 = await ishan.request("/api/friends/request", { method: "POST", body: { userId: minaId } });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.status, "friends");

    // Ishan also connects with Riya so Mina & Riya share 1 mutual friend (Ishan)
    await ishan.request("/api/friends/request", { method: "POST", body: { userId: riyaId } });
    const acceptRiya = await riya.request("/api/friends/respond", { method: "POST", body: { userId: ishanId, action: "accept" } });
    assert.equal(acceptRiya.status, 200);

    const minaProfileOfRiya = await mina.request(`/api/users/${riyaId}/profile`);
    assert.equal(minaProfileOfRiya.data.user.mutual_friend_count, 1);

    // Block Riya -> hides Riya from Mina's profile lookup & search, then unblock restores
    assert.equal((await mina.request("/api/blocks", { method: "POST", body: { userId: riyaId } })).status, 200);
    assert.equal((await mina.request(`/api/users/${riyaId}/profile`)).status, 404);
    const searchBlocked = await mina.request("/api/search?q=Riya");
    assert.equal(searchBlocked.data.people.length, 0);

    assert.equal((await mina.request(`/api/blocks/${riyaId}`, { method: "DELETE" })).status, 200);
    assert.equal((await mina.request(`/api/users/${riyaId}/profile`)).status, 200);
});

test("9. Direct messages and distinct chat groups enforce membership and unread/read state", async () => {
    const mina = new Client();
    const ishan = new Client();
    const riya = new Client();

    const minaId = (await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } })).data.user.id;
    const ishanId = (await ishan.request("/api/login", { method: "POST", body: { email: "ishan@jis.test", password: "IshanPass123!" } })).data.user.id;
    const riyaId = (await riya.request("/api/login", { method: "POST", body: { email: "riya@jis.test", password: "RiyaPass123!" } })).data.user.id;

    // Direct 1:1 conversation Mina <-> Ishan
    const dm = await mina.request("/api/conversations/direct", { method: "POST", body: { userId: ishanId } });
    assert.equal(dm.status, 200);
    const dmId = dm.data.conversation.id;

    const sentMsg = await mina.request(`/api/conversations/${dmId}/messages`, {
        method: "POST",
        body: { body: "Hey Ishan, are you coming to Innovation Lab?" }
    });
    assert.equal(sentMsg.status, 201);

    // Riya (non-member) MUST be rejected with 403
    assert.equal((await riya.request(`/api/conversations/${dmId}/messages`)).status, 403);
    assert.equal((await riya.request(`/api/conversations/${dmId}/messages`, { method: "POST", body: { body: "Intruder" } })).status, 403);

    // Ishan sees unread_count = 1, marks read, then unread_count = 0
    const ishanConvs1 = await ishan.request("/api/conversations");
    const ishanDm1 = ishanConvs1.data.conversations.find(c => c.id === dmId);
    assert.equal(ishanDm1.unread_count, 1);

    assert.equal((await ishan.request(`/api/conversations/${dmId}/read`, { method: "POST" })).status, 200);
    const ishanConvs2 = await ishan.request("/api/conversations");
    assert.equal(ishanConvs2.data.conversations.find(c => c.id === dmId).unread_count, 0);

    // Chat group creation (distinct from clubs) + add/leave
    const grp = await mina.request("/api/conversations/group", {
        method: "POST",
        body: { name: "SIH Prep Squad", memberIds: [ishanId], avatarColor: "#EA580C" }
    });
    assert.equal(grp.status, 201);
    const grpId = grp.data.conversation.id;
    assert.equal((await riya.request(`/api/conversations/${grpId}/messages`)).status, 403);

    assert.equal((await mina.request(`/api/conversations/${grpId}/members`, { method: "POST", body: { userId: riyaId } })).status, 200);
    assert.equal((await riya.request(`/api/conversations/${grpId}/messages`)).status, 200);
    assert.equal((await riya.request(`/api/conversations/${grpId}/members/${riyaId}`, { method: "DELETE" })).status, 200);
    assert.equal((await riya.request(`/api/conversations/${grpId}/messages`)).status, 403);
    assert.ok(minaId > 0);
});

test("10. 24h stories expiration, study file posts, marketplace ownership, and global search", async () => {
    const mina = new Client();
    const ishan = new Client();
    await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } });
    await ishan.request("/api/login", { method: "POST", body: { email: "ishan@jis.test", password: "IshanPass123!" } });

    // Create active story
    const stForm = new FormData();
    stForm.append("storyMedia", new Blob([TINY_PNG], { type: "image/png" }), "story.png");
    stForm.append("caption", "Sunset over Agarpara block");
    const stRes = await mina.request("/api/stories", { method: "POST", body: stForm });
    assert.equal(stRes.status, 201);
    const storyId = stRes.data.story.id;

    const activeStories = await ishan.request("/api/stories");
    assert.equal(activeStories.status, 200);
    assert.ok(activeStories.data.groups.some(g => g.stories.some(s => s.id === storyId)));

    // Expire story server-side (>24h ago) and verify it disappears
    db.prepare("UPDATE stories SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, storyId);
    const afterExpire = await ishan.request("/api/stories");
    assert.ok(!afterExpire.data.groups.some(g => g.stories.some(s => s.id === storyId)));

    // Study post with real PDF magic bytes indexes into campus_files
    const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
    const studyForm = new FormData();
    studyForm.append("content", "Operating Systems deadlock notes");
    studyForm.append("postType", "study");
    studyForm.append("studySubject", "CS501 Operating Systems");
    studyForm.append("studyFile", new Blob([pdfBytes], { type: "application/pdf" }), "os-notes.pdf");
    const studyPost = await mina.request("/api/posts", { method: "POST", body: studyForm });
    assert.equal(studyPost.status, 201);
    assert.equal(studyPost.data.post.post_type, "study");
    assert.ok(studyPost.data.post.attachment_url.startsWith("/uploads/files/"));

    // Owner edit & share increment
    const edited = await mina.request(`/api/posts/${studyPost.data.post.id}`, {
        method: "PATCH",
        body: { content: "Operating Systems deadlock & paging notes" }
    });
    assert.equal(edited.status, 200);
    assert.ok(edited.data.post.edited_at);

    const shared = await ishan.request(`/api/posts/${studyPost.data.post.id}/share`, { method: "POST" });
    assert.equal(shared.status, 200);
    assert.equal(shared.data.share_count, 1);

    const filesList = await ishan.request("/api/files?q=CS501");
    assert.equal(filesList.status, 200);
    assert.ok(filesList.data.files.some(f => f.post_id === studyPost.data.post.id));

    // Marketplace create, ownership guard, mark sold
    const mkForm = new FormData();
    mkForm.append("title", "Casio fx-991EX Scientific Calculator");
    mkForm.append("description", "Lightly used for 2 semesters, works great.");
    mkForm.append("priceInr", "650");
    mkForm.append("category", "Electronics");
    mkForm.append("condition", "Like New");
    const mkCreated = await mina.request("/api/marketplace", { method: "POST", body: mkForm });
    assert.equal(mkCreated.status, 201);
    const listingId = mkCreated.data.listing.id;

    // Non-seller Ishan cannot edit Mina's listing
    assert.equal((await ishan.request(`/api/marketplace/${listingId}`, { method: "PATCH", body: { status: "sold" } })).status, 403);
    // Seller Mina marks sold
    const soldRes = await mina.request(`/api/marketplace/${listingId}`, { method: "PATCH", body: { status: "sold" } });
    assert.equal(soldRes.status, 200);
    assert.equal(soldRes.data.listing.status, "sold");

    // Global search finds marketplace listing & study file
    const searchRes = await ishan.request("/api/search?q=Casio");
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.listings.some(l => l.id === listingId));
});

test("11. WhatsApp-Community Clubs lifecycle & feed filters", async () => {
    const admin = new Client();
    assert.equal((await admin.request("/api/login", { method: "POST", body: { email: "admin@jis.test", password: "AdminPass123!" } })).status, 200);

    const mina = new Client();
    assert.equal((await mina.request("/api/login", { method: "POST", body: { email: "mina@jis.test", password: "NewPassword456!" } })).status, 200);

    const ishan = new Client();
    assert.equal((await ishan.request("/api/login", { method: "POST", body: { email: "ishan@jis.test", password: "IshanPass123!" } })).status, 200);
    const ishanId = db.prepare("SELECT id FROM users WHERE email = 'ishan@jis.test'").get().id;

    // 1. Mina proposes a club -> pending, hidden from Ishan & search
    const prop = await mina.request("/api/clubs", {
        method: "POST",
        body: { name: "JIS Robotics Guild", description: "Autonomous bots & ROS2", category: "Tech & Coding" }
    });
    assert.equal(prop.status, 201);
    assert.equal(prop.data.status, "pending");
    const clubId = prop.data.clubId;

    const ishanListBefore = await ishan.request("/api/clubs");
    assert.equal(ishanListBefore.data.clubs.some(c => c.id === clubId), false);
    const ishanSearchBefore = await ishan.request("/api/search?q=Robotics");
    assert.equal(ishanSearchBefore.data.clubs.some(c => c.id === clubId), false);

    // Non-admin cannot approve club
    assert.equal((await mina.request(`/api/admin/clubs/${clubId}/status`, { method: "PATCH", body: { status: "approved" } })).status, 403);

    // 2. Admin approves club -> default channels created & visible publicly
    const adminApprove = await admin.request(`/api/admin/clubs/${clubId}/status`, {
        method: "PATCH",
        body: { status: "approved" }
    });
    assert.equal(adminApprove.status, 200);

    const ishanListAfter = await ishan.request("/api/clubs");
    assert.ok(ishanListAfter.data.clubs.some(c => c.id === clubId));

    // 3. Ishan requests to join -> pending; blocked from channels until Mina approves
    const reqJoin = await ishan.request(`/api/clubs/${clubId}/join`, { method: "POST" });
    assert.equal(reqJoin.data.status, "pending");
    assert.equal((await ishan.request(`/api/clubs/${clubId}/channels`)).status, 403);

    // Non-creator cannot approve join requests or create channels
    assert.equal((await ishan.request(`/api/clubs/${clubId}/requests/${ishanId}`, { method: "POST", body: { action: "approve" } })).status, 403);
    assert.equal((await ishan.request(`/api/clubs/${clubId}/channels`, { method: "POST", body: { name: "Hack" } })).status, 403);

    // 4. Creator Mina approves Ishan
    const minaApprove = await mina.request(`/api/clubs/${clubId}/requests/${ishanId}`, {
        method: "POST",
        body: { action: "approve" }
    });
    assert.equal(minaApprove.status, 200);
    assert.equal(minaApprove.data.member_count, 2);

    const channelsRes = await ishan.request(`/api/clubs/${clubId}/channels`);
    assert.equal(channelsRes.status, 200);
    const announcements = channelsRes.data.channels.find(c => c.posting_mode === "creator_only");
    const generalChat = channelsRes.data.channels.find(c => c.posting_mode === "all_members");
    assert.ok(announcements && generalChat);

    // Ishan can post in General Chat, blocked from creator-only Announcements
    assert.equal((await ishan.request(`/api/clubs/${clubId}/channels/${generalChat.id}/messages`, { method: "POST", body: { content: "Excited to join!" } })).status, 201);
    assert.equal((await ishan.request(`/api/clubs/${clubId}/channels/${announcements.id}/messages`, { method: "POST", body: { content: "Should fail" } })).status, 403);

    // 5. Creator creates a sub-group and publishes public + members-only showcase posts
    const subGroup = await mina.request(`/api/clubs/${clubId}/channels`, {
        method: "POST",
        body: { name: "ROS2 Hardware", posting_mode: "all_members" }
    });
    assert.equal(subGroup.status, 201);

    const pubForm = new FormData();
    pubForm.append("content", "Public Robotics Showcase");
    pubForm.append("visibility", "public");
    assert.equal((await mina.request(`/api/clubs/${clubId}/posts`, { method: "POST", body: pubForm })).status, 201);

    const memForm = new FormData();
    memForm.append("content", "Members-only Lab Key Info");
    memForm.append("visibility", "members");
    const memPost = await mina.request(`/api/clubs/${clubId}/posts`, { method: "POST", body: memForm });
    assert.equal(memPost.status, 201);

    // Approved member Ishan sees both, likes & comments
    const ishanPosts = await ishan.request(`/api/clubs/${clubId}/posts`);
    assert.equal(ishanPosts.data.posts.length, 2);
    assert.equal((await ishan.request(`/api/clubs/${clubId}/posts/${memPost.data.post.id}/like`, { method: "POST" })).data.liked, true);
    assert.equal((await ishan.request(`/api/clubs/${clubId}/posts/${memPost.data.post.id}/comments`, { method: "POST", body: { content: "Got it!" } })).status, 201);

    // Feed filter check
    const studyFeed = await ishan.request("/api/posts?filter=study");
    assert.equal(studyFeed.status, 200);
    assert.ok(studyFeed.data.posts.every(p => p.post_type === "study"));
});

test("12. Vercel serverless auth: no-store cache headers and permanently revoked sessions", async () => {
        const rawLogin = await fetch(`${baseUrl}/api/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "mina@jis.test", password: "NewPassword456!" })
        });
        assert.equal(rawLogin.status, 200);
        assert.match(rawLogin.headers.get("cache-control") || "", /no-store/);
        const cookieHdr = rawLogin.headers.get("set-cookie") || "";
        const m = cookieHdr.match(/jis_session=([^;]+)/);
        assert.ok(m);
        const sessionCookie = `jis_session=${m[1]}`;

        const meRes = await fetch(`${baseUrl}/api/me`, {
            headers: { Cookie: sessionCookie }
        });
        assert.equal(meRes.status, 200);
        assert.match(meRes.headers.get("cache-control") || "", /no-store/);
        const meJson = await meRes.json();
        assert.equal(meJson.user.email, "mina@jis.test");

        const logoutRes = await fetch(`${baseUrl}/api/logout`, {
            method: "POST",
            headers: { Cookie: sessionCookie }
        });
        assert.equal(logoutRes.status, 200);
        assert.match(logoutRes.headers.get("cache-control") || "", /no-store/);
        assert.match(logoutRes.headers.get("set-cookie") || "", /jis_session=;/);
        const replay = await fetch(`${baseUrl}/api/me`, { headers: { Cookie: sessionCookie } });
        assert.equal(replay.status, 401);
});
