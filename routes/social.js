const path = require("path");
const multer = require("multer");

const STORY_TTL_MS = 24 * 60 * 60 * 1000;
const VALID_MARKET_CATEGORIES = [
    "Books & Notes",
    "Electronics",
    "Lab Gear",
    "Hostel & Dorm",
    "Cycles & Commute",
    "Other"
];

module.exports = function attachSocialRoutes(app, ctx) {
    const {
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
    } = ctx;

    function unlinkUploadUrl(url) {
        if (!url || !url.startsWith("/uploads/")) return;
        const parts = url.replace(/^\/uploads\//, "").split("/");
        if (parts.length !== 2) return;
        const target = path.join(UPLOADS_DIR, parts[0], path.basename(parts[1]));
        safeUnlink(target);
    }

    function getMutualCount(uidA, uidB) {
        if (uidA === uidB) return 0;
        const row = db.prepare(`
            SELECT COUNT(*) AS count
            FROM (
                SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END AS fid
                FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)
            ) a
            INNER JOIN (
                SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END AS fid
                FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)
            ) b ON a.fid = b.fid
        `).get(uidA, uidA, uidA, uidB, uidB, uidB);
        return Number(row?.count || 0);
    }

    function areFriends(uidA, uidB) {
        const row = db.prepare(`
            SELECT 1 FROM friendships
            WHERE status = 'accepted'
              AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))
            LIMIT 1
        `).get(uidA, uidB, uidB, uidA);
        return Boolean(row);
    }

    /* =====================================================
       PROFILE MEDIA REMOVAL, COVER PHOTO & USER SETTINGS
    ===================================================== */

    app.delete("/api/profile-picture", requireLogin, (req, res) => {
        try {
            const cur = db.prepare("SELECT profile_picture FROM users WHERE id = ?").get(req.userSession.userId);
            db.prepare("UPDATE users SET profile_picture = NULL WHERE id = ?").run(req.userSession.userId);
            if (cur?.profile_picture) unlinkUploadUrl(cur.profile_picture);
            const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(req.userSession.userId);
            return res.json({ success: true, user: formatUser(updated) });
        } catch (error) {
            console.error("Remove profile picture error:", error.message);
            return res.status(500).json({ success: false, message: "Could not remove profile photo." });
        }
    });

    app.post(
        "/api/profile-cover",
        requireLogin,
        runSingleUpload(coverUpload, "coverPhoto", "4 MiB"),
        (req, res) => {
            try {
                if (!req.file) {
                    return res.status(400).json({ success: false, message: "Please select a cover image." });
                }
                const prev = db.prepare("SELECT cover_photo FROM users WHERE id = ?").get(req.userSession.userId);
                const coverUrl = `/uploads/profiles/${req.file.filename}`;
                persistUpload(req.file);
                db.prepare("UPDATE users SET cover_photo = ? WHERE id = ?").run(coverUrl, req.userSession.userId);
                if (prev?.cover_photo) unlinkUploadUrl(prev.cover_photo);
                const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(req.userSession.userId);
                return res.json({ success: true, coverPhoto: coverUrl, user: formatUser(updated) });
            } catch (error) {
                safeUnlink(req.file?.path);
                console.error("Cover photo error:", error.message);
                return res.status(500).json({ success: false, message: "Could not save cover photo." });
            }
        }
    );

    app.delete("/api/profile-cover", requireLogin, (req, res) => {
        try {
            const prev = db.prepare("SELECT cover_photo FROM users WHERE id = ?").get(req.userSession.userId);
            db.prepare("UPDATE users SET cover_photo = NULL WHERE id = ?").run(req.userSession.userId);
            if (prev?.cover_photo) unlinkUploadUrl(prev.cover_photo);
            const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(req.userSession.userId);
            return res.json({ success: true, user: formatUser(updated) });
        } catch (error) {
            console.error("Remove cover error:", error.message);
            return res.status(500).json({ success: false, message: "Could not remove cover photo." });
        }
    });

    app.get("/api/settings", requireLogin, (req, res) => {
        const u = db.prepare("SELECT * FROM users WHERE id = ?").get(req.userSession.userId);
        return res.json({ success: true, preferences: formatUser(u).preferences });
    });

    app.patch("/api/settings", requireLogin, (req, res) => {
        try {
            const cur = db.prepare("SELECT * FROM users WHERE id = ?").get(req.userSession.userId);
            const visibility = req.body.visibility === "friends" ? "friends" : (req.body.visibility === "campus" ? "campus" : cur.pref_visibility || "campus");
            const messages = req.body.messages === "friends" ? "friends" : (req.body.messages === "campus" ? "campus" : cur.pref_messages || "campus");
            const presence = typeof req.body.presence === "boolean" ? (req.body.presence ? 1 : 0) : (cur.pref_presence ?? 1);
            const notifications = typeof req.body.notifications === "boolean" ? (req.body.notifications ? 1 : 0) : (cur.pref_notifications ?? 1);
            const reducedMotion = typeof req.body.reducedMotion === "boolean" ? (req.body.reducedMotion ? 1 : 0) : (cur.pref_reduced_motion ?? 0);

            db.prepare(`
                UPDATE users
                SET pref_visibility = ?, pref_presence = ?, pref_messages = ?, pref_notifications = ?, pref_reduced_motion = ?
                WHERE id = ?
            `).run(visibility, presence, messages, notifications, reducedMotion, req.userSession.userId);

            const updated = db.prepare("SELECT * FROM users WHERE id = ?").get(req.userSession.userId);
            return res.json({ success: true, user: formatUser(updated), preferences: formatUser(updated).preferences });
        } catch (error) {
            console.error("Settings update error:", error.message);
            return res.status(500).json({ success: false, message: "Could not save settings." });
        }
    });

    /* =====================================================
       USER PROFILE SUB-COLLECTIONS (MEDIA, FRIENDS, CLUBS)
    ===================================================== */

    function checkProfileAccess(viewerId, targetId) {
        if (viewerId === targetId) return { ok: true, restricted: false };
        if (isBlockedBetween(viewerId, targetId)) return { ok: false, status: 404, message: "Student profile not found." };
        const target = db.prepare("SELECT id, account_status, pref_visibility FROM users WHERE id = ?").get(targetId);
        if (!target || target.account_status !== "approved") {
            return { ok: false, status: 404, message: "Student profile not found." };
        }
        if (target.pref_visibility === "friends" && !areFriends(viewerId, targetId)) {
            return { ok: true, restricted: true };
        }
        return { ok: true, restricted: false };
    }

    app.get("/api/users/:userId/media", requireLogin, (req, res) => {
        const targetId = Number(req.params.userId);
        if (!Number.isInteger(targetId) || targetId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid user ID." });
        }
        const access = checkProfileAccess(req.userSession.userId, targetId);
        if (!access.ok) return res.status(access.status).json({ success: false, message: access.message });
        if (access.restricted) return res.json({ success: true, restricted: true, items: [] });

        const items = db.prepare(`
            SELECT id AS post_id, image_url, video_url, content, created_at
            FROM posts
            WHERE user_id = ? AND (image_url IS NOT NULL OR video_url IS NOT NULL)
            ORDER BY created_at DESC, id DESC
            LIMIT 48
        `).all(targetId).map(r => ({ ...r, created_at: normalizeTimestamp(r.created_at) }));
        return res.json({ success: true, restricted: false, items });
    });

    app.get("/api/users/:userId/friends", requireLogin, (req, res) => {
        const viewerId = req.userSession.userId;
        const targetId = Number(req.params.userId);
        if (!Number.isInteger(targetId) || targetId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid user ID." });
        }
        const access = checkProfileAccess(viewerId, targetId);
        if (!access.ok) return res.status(access.status).json({ success: false, message: access.message });
        if (access.restricted) return res.json({ success: true, restricted: true, friends: [] });

        const rows = db.prepare(`
            SELECT u.id, u.full_name, u.handle, u.department, u.course, u.profile_picture, u.last_active_at, u.pref_presence
            FROM friendships f
            INNER JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
            WHERE f.status = 'accepted'
              AND (f.requester_id = ? OR f.addressee_id = ?)
              AND u.account_status = 'approved'
            ORDER BY u.full_name ASC
        `).all(targetId, targetId, targetId)
            .filter(u => !isBlockedBetween(viewerId, u.id))
            .map(u => ({
                id: u.id,
                full_name: u.full_name,
                handle: u.handle || null,
                department: u.department,
                course: u.course,
                profile_picture: u.profile_picture,
                is_online: isOnlineForViewer(u),
                mutual_count: getMutualCount(viewerId, u.id)
            }));
        return res.json({ success: true, restricted: false, friends: rows });
    });

    app.get("/api/users/:userId/clubs", requireLogin, (req, res) => {
        const targetId = Number(req.params.userId);
        if (!Number.isInteger(targetId) || targetId <= 0) {
            return res.status(400).json({ success: false, message: "Invalid user ID." });
        }
        const access = checkProfileAccess(req.userSession.userId, targetId);
        if (!access.ok) return res.status(access.status).json({ success: false, message: access.message });
        if (access.restricted) return res.json({ success: true, restricted: true, clubs: [] });

        const clubs = db.prepare(`
            SELECT c.id, c.name, c.description,
                (SELECT COUNT(*) FROM club_members cm2 WHERE cm2.club_id = c.id) AS member_count
            FROM club_members cm
            INNER JOIN clubs c ON c.id = cm.club_id
            WHERE cm.user_id = ?
            ORDER BY c.name ASC
        `).all(targetId);
        return res.json({ success: true, restricted: false, clubs });
    });

    /* =====================================================
       FRIENDSHIPS, DIRECTORY & BLOCKING
    ===================================================== */

    // Resolve mutual counts in SQLite, instead of a remote round trip per person.
    const mutualCountSql = `
        (SELECT COUNT(*) FROM friendships a
         JOIN friendships b ON
           CASE WHEN a.requester_id = ? THEN a.addressee_id ELSE a.requester_id END =
           CASE WHEN b.requester_id = u.id THEN b.addressee_id ELSE b.requester_id END
         WHERE a.status = 'accepted' AND (a.requester_id = ? OR a.addressee_id = ?)
           AND b.status = 'accepted' AND (b.requester_id = u.id OR b.addressee_id = u.id))
    `;

    function mapPersonSummary(viewerId, u) {
        return {
            id: u.id,
            full_name: u.full_name,
            handle: u.handle || null,
            department: u.department,
            course: u.course,
            semester: u.semester,
            profile_picture: u.profile_picture,
            is_online: isOnlineForViewer(u),
            mutual_count: Number(u.mutual_count ?? getMutualCount(viewerId, u.id))
        };
    }

    app.get("/api/friends", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const relationships = db.prepare(`
                SELECT u.id, u.full_name, u.handle, u.department, u.course, u.semester,
                       u.profile_picture, u.last_active_at, u.pref_presence,
                       f.requester_id, f.status, f.created_at, f.updated_at,
                       ${mutualCountSql} AS mutual_count
                FROM friendships f
                JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
                WHERE (f.requester_id = ? OR f.addressee_id = ?)
                  AND u.account_status = 'approved'
                  AND NOT EXISTS (
                    SELECT 1 FROM user_blocks ub WHERE
                    (ub.blocker_id = ? AND ub.blocked_id = u.id) OR (ub.blocker_id = u.id AND ub.blocked_id = ?)
                  )
                ORDER BY u.full_name ASC
            `).all(me, me, me, me, me, me, me, me);
            const friends = relationships.filter(u => u.status === "accepted")
                .map(u => ({ ...mapPersonSummary(me, u), connected_at: normalizeTimestamp(u.updated_at) }));
            const pending = relationships.filter(u => u.status === "pending")
                .sort((a, b) => b.created_at.localeCompare(a.created_at));
            const incoming = pending.filter(u => u.requester_id !== me)
                .map(u => ({ ...mapPersonSummary(me, u), requested_at: normalizeTimestamp(u.created_at) }));
            const outgoing = pending.filter(u => u.requester_id === me)
                .map(u => ({ ...mapPersonSummary(me, u), requested_at: normalizeTimestamp(u.created_at) }));
            const suggestions = db.prepare(`
                SELECT u.id, u.full_name, u.handle, u.department, u.course, u.semester,
                       u.profile_picture, u.last_active_at, u.pref_presence, ${mutualCountSql} AS mutual_count
                FROM users u
                WHERE u.id != ? AND u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM friendships f
                      WHERE (f.requester_id = ? AND f.addressee_id = u.id)
                         OR (f.requester_id = u.id AND f.addressee_id = ?)
                  )
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = u.id)
                         OR (ub.blocker_id = u.id AND ub.blocked_id = ?)
                  )
                ORDER BY u.created_at DESC LIMIT 12
            `).all(me, me, me, me, me, me, me, me).map(u => mapPersonSummary(me, u));
            const blocked = db.prepare(`
                SELECT u.id, u.full_name, u.department, u.course, u.profile_picture, ub.created_at AS blocked_at
                FROM user_blocks ub
                INNER JOIN users u ON u.id = ub.blocked_id
                WHERE ub.blocker_id = ? ORDER BY ub.created_at DESC
            `).all(me).map(u => ({ ...u, blocked_at: normalizeTimestamp(u.blocked_at) }));
            return res.json({ success: true, friends, incoming, outgoing, suggestions, blocked, pendingCount: incoming.length });
        } catch (error) {
            console.error("Friends load error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load friends." });
        }
    });

    app.get("/api/directory", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const q = String(req.query.q || "").trim().toLowerCase();
            const dept = String(req.query.department || "").trim();

            const rows = db.prepare(`
                SELECT u.id, u.full_name, u.handle, u.department, u.course, u.semester,
                       u.profile_picture, u.last_active_at, u.pref_presence, ${mutualCountSql} AS mutual_count
                FROM users u
                WHERE u.id != ?
                  AND u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = u.id)
                         OR (ub.blocker_id = u.id AND ub.blocked_id = ?)
                  )
                ORDER BY u.full_name ASC
            `).all(me, me, me, me, me, me);

            const rels = db.prepare(`
                SELECT requester_id, addressee_id, status
                FROM friendships
                WHERE requester_id = ? OR addressee_id = ?
            `).all(me, me);
            const relMap = new Map();
            for (const r of rels) {
                const other = r.requester_id === me ? r.addressee_id : r.requester_id;
                relMap.set(other, r.status === "accepted" ? "friends" : (r.requester_id === me ? "outgoing_pending" : "incoming_pending"));
            }

            const people = rows
                .filter(u => {
                    if (dept && u.department !== dept) return false;
                    if (!q) return true;
                    return `${u.full_name || ""} ${u.handle || ""} ${u.department || ""} ${u.course || ""}`.toLowerCase().includes(q);
                })
                .slice(0, 60)
                .map(u => ({
                    ...mapPersonSummary(me, u),
                    relationship: relMap.get(u.id) || "none"
                }));

            return res.json({ success: true, people });
        } catch (error) {
            console.error("Directory error:", error.message);
            return res.status(500).json({ success: false, message: "Could not search student directory." });
        }
    });

    app.post("/api/friends/request", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const targetId = Number(req.body.userId);
            if (!Number.isInteger(targetId) || targetId <= 0 || targetId === me) {
                return res.status(400).json({ success: false, message: "Invalid student selected." });
            }
            if (isBlockedBetween(me, targetId)) {
                return res.status(403).json({ success: false, message: "Cannot send a request to this user." });
            }
            const target = db.prepare("SELECT id, account_status, pref_notifications FROM users WHERE id = ?").get(targetId);
            if (!target || target.account_status !== "approved") {
                return res.status(404).json({ success: false, message: "Student not found." });
            }

            const existing = db.prepare(`
                SELECT * FROM friendships
                WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
            `).get(me, targetId, targetId, me);

            const actorName = req.userSession.user.full_name || "A JIS student";

            if (existing) {
                if (existing.status === "accepted") {
                    return res.json({ success: true, status: "friends", message: "You are already friends." });
                }
                if (existing.requester_id === me) {
                    return res.json({ success: true, status: "outgoing_pending", message: "Friend request already sent." });
                }
                // Simultaneous request: target already requested me -> accept automatically
                db.prepare("UPDATE friendships SET status = 'accepted', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(existing.id);
                if (target.pref_notifications !== 0) {
                    db.prepare(`
                        INSERT INTO notifications (user_id, actor_id, type, message)
                        VALUES (?, ?, 'friend_accept', ?)
                    `).run(targetId, me, `${actorName} accepted your friend request.`);
                }
                return res.json({ success: true, status: "friends", message: "Friend request accepted." });
            }

            db.prepare("INSERT INTO friendships (requester_id, addressee_id, status) VALUES (?, ?, 'pending')").run(me, targetId);
            if (target.pref_notifications !== 0) {
                db.prepare(`
                    INSERT INTO notifications (user_id, actor_id, type, message)
                    VALUES (?, ?, 'friend_request', ?)
                `).run(targetId, me, `${actorName} sent you a friend request.`);
            }
            return res.status(201).json({ success: true, status: "outgoing_pending", message: "Friend request sent." });
        } catch (error) {
            console.error("Friend request error:", error.message);
            return res.status(500).json({ success: false, message: "Could not send friend request." });
        }
    });

    app.post("/api/friends/respond", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const requesterId = Number(req.body.userId);
            const action = String(req.body.action || "").toLowerCase();
            if (!Number.isInteger(requesterId) || requesterId <= 0 || !["accept", "decline"].includes(action)) {
                return res.status(400).json({ success: false, message: "Invalid friend request action." });
            }
            const row = db.prepare(`
                SELECT * FROM friendships
                WHERE requester_id = ? AND addressee_id = ? AND status = 'pending'
            `).get(requesterId, me);
            if (!row) {
                return res.status(404).json({ success: false, message: "Pending friend request not found." });
            }
            if (action === "decline") {
                db.prepare("DELETE FROM friendships WHERE id = ?").run(row.id);
                return res.json({ success: true, status: "none", message: "Friend request declined." });
            }
            db.prepare("UPDATE friendships SET status = 'accepted', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(row.id);
            const actorName = req.userSession.user.full_name || "A JIS student";
            const requester = db.prepare("SELECT pref_notifications FROM users WHERE id = ?").get(requesterId);
            if (requester?.pref_notifications !== 0) {
                db.prepare(`
                    INSERT INTO notifications (user_id, actor_id, type, message)
                    VALUES (?, ?, 'friend_accept', ?)
                `).run(requesterId, me, `${actorName} accepted your friend request.`);
            }
            return res.json({ success: true, status: "friends", message: "Friend request accepted." });
        } catch (error) {
            console.error("Respond friend request error:", error.message);
            return res.status(500).json({ success: false, message: "Could not respond to friend request." });
        }
    });

    app.delete("/api/friends/:userId", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const otherId = Number(req.params.userId);
            if (!Number.isInteger(otherId) || otherId <= 0) {
                return res.status(400).json({ success: false, message: "Invalid user ID." });
            }
            db.prepare(`
                DELETE FROM friendships
                WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
            `).run(me, otherId, otherId, me);
            return res.json({ success: true, status: "none" });
        } catch (error) {
            console.error("Remove friend error:", error.message);
            return res.status(500).json({ success: false, message: "Could not update connection." });
        }
    });

    app.post("/api/blocks", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const targetId = Number(req.body.userId);
            if (!Number.isInteger(targetId) || targetId <= 0 || targetId === me) {
                return res.status(400).json({ success: false, message: "Invalid user to block." });
            }
            const tx = db.transaction(() => {
                db.prepare("INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id) VALUES (?, ?)").run(me, targetId);
                db.prepare(`
                    DELETE FROM friendships
                    WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)
                `).run(me, targetId, targetId, me);
            });
            tx();
            return res.json({ success: true, message: "User blocked." });
        } catch (error) {
            console.error("Block user error:", error.message);
            return res.status(500).json({ success: false, message: "Could not block user." });
        }
    });

    app.delete("/api/blocks/:userId", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const targetId = Number(req.params.userId);
            db.prepare("DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?").run(me, targetId);
            return res.json({ success: true, message: "User unblocked." });
        } catch (error) {
            console.error("Unblock user error:", error.message);
            return res.status(500).json({ success: false, message: "Could not unblock user." });
        }
    });

    /* =====================================================
       DIRECT MESSAGES & CHAT GROUPS (DISTINCT FROM CLUBS)
    ===================================================== */

    function conversationRows(viewerId, conversationId = null) {
        return db.prepare(`
            SELECT c.id, c.kind, c.name, c.avatar_color, c.updated_at, cm.role AS my_role,
                (SELECT COUNT(*) FROM messages AS unread WHERE unread.conversation_id = c.id
                 AND unread.id > cm.last_read_message_id AND unread.sender_id != ?) AS unread_count,
                lm.id AS last_id, lm.sender_id AS last_sender_id, lm.body AS last_body,
                lm.created_at AS last_created_at, sender.full_name AS last_sender_name,
                peer.id AS peer_id, peer.full_name AS peer_name, peer.handle AS peer_handle,
                peer.department AS peer_department, peer.course AS peer_course,
                peer.profile_picture AS peer_picture, peer.last_active_at, peer.pref_presence,
                pm.last_read_message_id AS peer_last_read_id,
                (SELECT COUNT(*) FROM conversation_members AS members WHERE members.conversation_id = c.id) AS member_count
            FROM conversations c
            JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
            LEFT JOIN conversation_members pm ON pm.conversation_id = c.id AND pm.user_id != ? AND c.kind = 'direct'
            LEFT JOIN users peer ON peer.id = pm.user_id
            LEFT JOIN messages lm ON lm.id = (SELECT id FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1)
            LEFT JOIN users sender ON sender.id = lm.sender_id
            WHERE (? IS NULL OR c.id = ?)
              AND (c.kind = 'group' OR (peer.id IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM user_blocks ub WHERE
                    (ub.blocker_id = ? AND ub.blocked_id = peer.id) OR (ub.blocker_id = peer.id AND ub.blocked_id = ?)
              )))
            ORDER BY c.updated_at DESC, c.id DESC
        `).all(viewerId, viewerId, viewerId, conversationId, conversationId, viewerId, viewerId);
    }

    function formatConversation(row) {
        const base = {
            id: row.id, kind: row.kind, name: row.name, avatar_color: row.avatar_color || "#4338CA",
            my_role: row.my_role || "member", unread_count: Number(row.unread_count || 0),
            updated_at: normalizeTimestamp(row.updated_at),
            last_message: row.last_id ? {
                id: row.last_id, sender_id: row.last_sender_id, sender_name: row.last_sender_name,
                body: row.last_body, created_at: normalizeTimestamp(row.last_created_at)
            } : null
        };
        if (row.kind === "direct") return {
            ...base,
            name: row.peer_name || "JIS Student",
            peer: {
                id: row.peer_id, full_name: row.peer_name, handle: row.peer_handle || null,
                department: row.peer_department, course: row.peer_course, profile_picture: row.peer_picture,
                is_online: isOnlineForViewer(row)
            },
            peer_last_read_id: Number(row.peer_last_read_id || 0)
        };
        return { ...base, member_count: Number(row.member_count || 0) };
    }

    function hydrateConversation(conv, viewerId) {
        const row = conversationRows(viewerId, conv.id)[0];
        return row ? formatConversation(row) : null;
    }

    app.get("/api/conversations", requireLogin, (req, res) => {
        try {
            const conversations = conversationRows(req.userSession.userId).map(formatConversation);
            const totalUnread = conversations.reduce((sum, c) => sum + c.unread_count, 0);
            return res.json({ success: true, conversations, totalUnread });
        } catch (error) {
            console.error("Conversations list error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load conversations." });
        }
    });

    app.post("/api/conversations/direct", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const otherId = Number(req.body.userId);
            if (!Number.isInteger(otherId) || otherId <= 0 || otherId === me) {
                return res.status(400).json({ success: false, message: "Select a valid student to message." });
            }
            if (isBlockedBetween(me, otherId)) {
                return res.status(403).json({ success: false, message: "Cannot start a conversation with this user." });
            }
            const peer = db.prepare("SELECT id, account_status, pref_messages FROM users WHERE id = ?").get(otherId);
            if (!peer || peer.account_status !== "approved") {
                return res.status(404).json({ success: false, message: "Student not found." });
            }

            const directKey = `${Math.min(me, otherId)}:${Math.max(me, otherId)}`;
            let conv = db.prepare("SELECT * FROM conversations WHERE direct_key = ?").get(directKey);
            if (!conv) {
                if (peer.pref_messages === "friends" && !areFriends(me, otherId)) {
                    return res.status(403).json({
                        success: false,
                        message: "This student only accepts messages from connected friends."
                    });
                }
                const tx = db.transaction(() => {
                    const existing = db.prepare("SELECT * FROM conversations WHERE direct_key = ?").get(directKey);
                    if (existing) return existing;
                    const ins = db.prepare(`
                        INSERT INTO conversations (kind, direct_key, created_by)
                        VALUES ('direct', ?, ?)
                    `).run(directKey, me);
                    const cid = Number(ins.lastInsertRowid);
                    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, 'member')").run(cid, me);
                    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, 'member')").run(cid, otherId);
                    return db.prepare("SELECT * FROM conversations WHERE id = ?").get(cid);
                });
                conv = tx.immediate();
            }

            return res.status(200).json({ success: true, conversation: hydrateConversation(conv, me) });
        } catch (error) {
            console.error("Direct conversation error:", error.message);
            return res.status(500).json({ success: false, message: "Could not open conversation." });
        }
    });

    app.post("/api/conversations/group", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const name = String(req.body.name || "").trim();
            const rawMembers = Array.isArray(req.body.memberIds) ? req.body.memberIds : [];
            const avatarColor = String(req.body.avatarColor || "#4338CA").slice(0, 20);

            if (name.length < 2 || name.length > 60) {
                return res.status(400).json({ success: false, message: "Group name must be 2–60 characters." });
            }

            const uniqueIds = Array.from(new Set(rawMembers.map(Number).filter(id => Number.isInteger(id) && id > 0 && id !== me)));
            const permittedIds = [];
            for (const uid of uniqueIds) {
                if (isBlockedBetween(me, uid)) continue;
                const u = db.prepare("SELECT id, account_status, pref_messages FROM users WHERE id = ?").get(uid);
                if (!u || u.account_status !== "approved") continue;
                if (u.pref_messages === "friends" && !areFriends(me, uid)) continue;
                permittedIds.push(uid);
            }

            const tx = db.transaction(() => {
                const ins = db.prepare(`
                    INSERT INTO conversations (kind, name, avatar_color, created_by)
                    VALUES ('group', ?, ?, ?)
                `).run(name, avatarColor, me);
                const cid = Number(ins.lastInsertRowid);
                db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, 'owner')").run(cid, me);
                for (const uid of permittedIds) {
                    db.prepare("INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, 'member')").run(cid, uid);
                }
                return db.prepare("SELECT * FROM conversations WHERE id = ?").get(cid);
            });
            const conv = tx();
            return res.status(201).json({ success: true, conversation: hydrateConversation(conv, me) });
        } catch (error) {
            console.error("Create group error:", error.message);
            return res.status(500).json({ success: false, message: "Could not create chat group." });
        }
    });

    app.get("/api/conversations/:id/messages", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const convId = Number(req.params.id);
            if (!Number.isInteger(convId) || convId <= 0) {
                return res.status(400).json({ success: false, message: "Invalid conversation ID." });
            }
            const hydrated = hydrateConversation({ id: convId }, me);
            if (!hydrated) {
                return res.status(403).json({ success: false, message: "Conversation unavailable." });
            }

            const beforeId = Number(req.query.beforeId || 0);
            const afterId = beforeId > 0 ? 0 : Math.max(0, Number(req.query.afterId) || 0);
            const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 80);

            const rows = db.prepare(`
                SELECT m.*, u.full_name AS sender_name, u.profile_picture AS sender_picture
                FROM messages m
                LEFT JOIN users u ON u.id = m.sender_id
                WHERE m.conversation_id = ? AND (? <= 0 OR m.id < ?) AND (? <= 0 OR m.id > ?)
                ORDER BY m.id ${afterId > 0 ? "ASC" : "DESC"}
                LIMIT ?
            `).all(convId, beforeId, beforeId, afterId, afterId, limit);

            const messages = (afterId > 0 ? rows : rows.reverse()).map(m => ({
                ...m,
                created_at: normalizeTimestamp(m.created_at)
            }));

            const members = db.prepare(`
                SELECT u.id, u.full_name, u.department, u.profile_picture, u.last_active_at, u.pref_presence, cm.role
                FROM conversation_members cm
                INNER JOIN users u ON u.id = cm.user_id
                WHERE cm.conversation_id = ?
                ORDER BY CASE WHEN cm.role = 'owner' THEN 0 ELSE 1 END, u.full_name ASC
            `).all(convId).map(m => ({
                id: m.id,
                full_name: m.full_name,
                department: m.department,
                profile_picture: m.profile_picture,
                role: m.role,
                is_online: isOnlineForViewer(m)
            }));

            return res.json({
                success: true,
                conversation: hydrated,
                messages,
                members,
                hasMore: rows.length === limit
            });
        } catch (error) {
            console.error("Load messages error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load messages." });
        }
    });

    app.post("/api/conversations/:id/messages", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const convId = Number(req.params.id);
            const body = String(req.body.body || "").trim();
            if (!Number.isInteger(convId) || convId <= 0) {
                return res.status(400).json({ success: false, message: "Invalid conversation ID." });
            }
            if (!body || body.length > 2000) {
                return res.status(400).json({ success: false, message: "Message must be between 1 and 2000 characters." });
            }
            const membership = db.prepare("SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?").get(convId, me);
            if (!membership) {
                return res.status(403).json({ success: false, message: "You are not a member of this conversation." });
            }
            const conv = db.prepare("SELECT * FROM conversations WHERE id = ?").get(convId);
            if (conv.kind === "direct") {
                const peer = db.prepare("SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?").get(convId, me);
                if (!peer || isBlockedBetween(me, peer.user_id)) {
                    return res.status(403).json({ success: false, message: "You cannot send messages in this conversation." });
                }
            }

            const tx = db.transaction(() => {
                const ins = db.prepare("INSERT INTO messages (conversation_id, sender_id, body) VALUES (?, ?, ?)").run(convId, me, body);
                const msgId = Number(ins.lastInsertRowid);
                db.prepare("UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(convId);
                db.prepare("UPDATE conversation_members SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?").run(msgId, convId, me);
                return db.prepare(`
                    SELECT m.*, u.full_name AS sender_name, u.profile_picture AS sender_picture
                    FROM messages m
                    LEFT JOIN users u ON u.id = m.sender_id
                    WHERE m.id = ?
                `).get(msgId);
            });
            const msg = tx();
            return res.status(201).json({
                success: true,
                message: { ...msg, created_at: normalizeTimestamp(msg.created_at) }
            });
        } catch (error) {
            console.error("Send message error:", error.message);
            return res.status(500).json({ success: false, message: "Could not send message." });
        }
    });

    app.post("/api/conversations/:id/read", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const convId = Number(req.params.id);
            const membership = db.prepare("SELECT id FROM conversation_members WHERE conversation_id = ? AND user_id = ?").get(convId, me);
            if (!membership) return res.status(403).json({ success: false, message: "Not a member." });
            const latest = db.prepare("SELECT COALESCE(MAX(id), 0) AS max_id FROM messages WHERE conversation_id = ?").get(convId).max_id;
            const requested = Number(req.body?.lastMessageId ?? latest);
            if (!Number.isSafeInteger(requested) || requested < 0) return res.status(400).json({ success: false, message: "Invalid message ID." });
            const lastRead = Math.min(requested, latest);
            db.prepare("UPDATE conversation_members SET last_read_message_id = MAX(last_read_message_id, ?) WHERE conversation_id = ? AND user_id = ?").run(lastRead, convId, me);
            return res.json({ success: true, lastReadMessageId: lastRead });
        } catch (error) {
            console.error("Read conversation error:", error.message);
            return res.status(500).json({ success: false, message: "Could not update read status." });
        }
    });

    app.post("/api/conversations/:id/members", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const convId = Number(req.params.id);
            const targetId = Number(req.body.userId);
            const conv = db.prepare("SELECT * FROM conversations WHERE id = ? AND kind = 'group'").get(convId);
            if (!conv) return res.status(404).json({ success: false, message: "Group not found." });
            const myMem = db.prepare("SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?").get(convId, me);
            if (!myMem) return res.status(403).json({ success: false, message: "Only group members can add people." });
            if (isBlockedBetween(me, targetId)) return res.status(403).json({ success: false, message: "Cannot add this user." });
            const target = db.prepare("SELECT id, account_status, pref_messages FROM users WHERE id = ?").get(targetId);
            if (!target || target.account_status !== "approved") return res.status(404).json({ success: false, message: "Student not found." });
            if (target.pref_messages === "friends" && !areFriends(me, targetId)) {
                return res.status(403).json({ success: false, message: "This student only allows friends to add them to groups." });
            }
            db.prepare("INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role) VALUES (?, ?, 'member')").run(convId, targetId);
            return res.json({ success: true, message: "Member added." });
        } catch (error) {
            console.error("Add group member error:", error.message);
            return res.status(500).json({ success: false, message: "Could not add member." });
        }
    });

    app.delete("/api/conversations/:id/members/:userId", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const convId = Number(req.params.id);
            const targetId = Number(req.params.userId);
            const conv = db.prepare("SELECT * FROM conversations WHERE id = ? AND kind = 'group'").get(convId);
            if (!conv) return res.status(404).json({ success: false, message: "Group not found." });
            const myMem = db.prepare("SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?").get(convId, me);
            if (!myMem) return res.status(403).json({ success: false, message: "Not a member." });
            if (targetId !== me && myMem.role !== "owner") {
                return res.status(403).json({ success: false, message: "Only the group owner can remove other members." });
            }
            db.prepare("DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?").run(convId, targetId);
            const remaining = db.prepare("SELECT user_id FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at ASC").all(convId);
            if (remaining.length === 0) {
                db.prepare("DELETE FROM conversations WHERE id = ?").run(convId);
            } else if (myMem.role === "owner" && targetId === me) {
                db.prepare("UPDATE conversation_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?").run(convId, remaining[0].user_id);
            }
            return res.json({ success: true });
        } catch (error) {
            console.error("Remove group member error:", error.message);
            return res.status(500).json({ success: false, message: "Could not update group membership." });
        }
    });

    /* =====================================================
       24-HOUR STORIES (IMAGE & SHORT VIDEO)
    ===================================================== */

    app.get("/api/stories", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const now = Date.now();
            const rows = db.prepare(`
                SELECT
                    s.*,
                    u.full_name,
                    u.department,
                    u.profile_picture,
                    EXISTS(SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ?) AS seen_by_me,
                    (SELECT COUNT(*) FROM story_views sv2 WHERE sv2.story_id = s.id) AS view_count
                FROM stories s
                INNER JOIN users u ON u.id = s.user_id
                WHERE s.expires_at > ?
                  AND u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = s.user_id)
                         OR (ub.blocker_id = s.user_id AND ub.blocked_id = ?)
                  )
                ORDER BY s.created_at ASC
            `).all(me, now, me, me);

            const byUser = new Map();
            for (const r of rows) {
                if (!byUser.has(r.user_id)) {
                    byUser.set(r.user_id, {
                        user_id: r.user_id,
                        full_name: r.full_name,
                        department: r.department,
                        profile_picture: r.profile_picture,
                        has_unseen: false,
                        stories: []
                    });
                }
                const seen = Boolean(r.seen_by_me);
                const bucket = byUser.get(r.user_id);
                if (!seen) bucket.has_unseen = true;
                bucket.stories.push({
                    id: r.id,
                    user_id: r.user_id,
                    media_url: r.media_url,
                    media_type: r.media_type,
                    caption: r.caption || "",
                    created_at: r.created_at,
                    expires_at: r.expires_at,
                    seen_by_me: seen,
                    view_count: Number(r.view_count || 0)
                });
            }

            const groups = Array.from(byUser.values()).sort((a, b) => {
                if (a.user_id === me) return -1;
                if (b.user_id === me) return 1;
                if (a.has_unseen !== b.has_unseen) return a.has_unseen ? -1 : 1;
                return (b.stories.at(-1)?.created_at || 0) - (a.stories.at(-1)?.created_at || 0);
            });

            return res.json({ success: true, groups });
        } catch (error) {
            console.error("Load stories error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load stories." });
        }
    });

    app.post(
        "/api/stories",
        requireLogin,
        (req, res, next) => {
            storyMediaUpload.single("storyMedia")(req, res, (err) => {
                if (err) {
                    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
                        return res.status(400).json({ success: false, message: "Story file exceeds the 20 MiB limit." });
                    }
                    return res.status(400).json({ success: false, message: err.message || "Invalid story file." });
                }
                if (!req.file) {
                    return res.status(400).json({ success: false, message: "Please select a photo or short video for your story." });
                }
                const isImg = Boolean(MIME_EXTENSIONS[req.file.mimetype]);
                const isVid = Boolean(VIDEO_EXTENSIONS[req.file.mimetype]);
                if (isImg) {
                    if (req.file.size > 5 * 1024 * 1024 || !verifyImageMagicBytes(req.file.path, req.file.mimetype)) {
                        safeUnlink(req.file.path);
                        return res.status(400).json({ success: false, message: "Story photo must be a valid JPG, PNG, or WebP under 5 MiB." });
                    }
                } else if (isVid) {
                    if (!verifyVideoMagicBytes(req.file.path, req.file.mimetype)) {
                        safeUnlink(req.file.path);
                        return res.status(400).json({ success: false, message: "Story video must be a valid MP4 or WebM file." });
                    }
                }
                next();
            });
        },
        (req, res) => {
            try {
                const caption = String(req.body.caption || "").trim().slice(0, 200);
                const mediaType = VIDEO_EXTENSIONS[req.file.mimetype] ? "video" : "image";
                const mediaUrl = `/uploads/stories/${req.file.filename}`;
                persistUpload(req.file);
                const now = Date.now();
                const expiresAt = now + STORY_TTL_MS;
                const ins = db.prepare(`
                    INSERT INTO stories (user_id, media_url, media_type, caption, created_at, expires_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                `).run(req.userSession.userId, mediaUrl, mediaType, caption, now, expiresAt);

                return res.status(201).json({
                    success: true,
                    story: {
                        id: Number(ins.lastInsertRowid),
                        user_id: req.userSession.userId,
                        media_url: mediaUrl,
                        media_type: mediaType,
                        caption,
                        created_at: now,
                        expires_at: expiresAt,
                        seen_by_me: true,
                        view_count: 0
                    }
                });
            } catch (error) {
                safeUnlink(req.file?.path);
                console.error("Create story error:", error.message);
                return res.status(500).json({ success: false, message: "Could not publish story." });
            }
        }
    );

    app.post("/api/stories/:id/view", requireLogin, (req, res) => {
        try {
            const storyId = Number(req.params.id);
            const story = db.prepare("SELECT id, user_id, expires_at FROM stories WHERE id = ?").get(storyId);
            if (!story || story.expires_at <= Date.now() || isBlockedBetween(req.userSession.userId, story.user_id)) {
                return res.status(404).json({ success: false, message: "Story not found." });
            }
            db.prepare("INSERT OR IGNORE INTO story_views (story_id, viewer_id, viewed_at) VALUES (?, ?, ?)").run(
                storyId,
                req.userSession.userId,
                Date.now()
            );
            return res.json({ success: true });
        } catch (error) {
            console.error("View story error:", error.message);
            return res.status(500).json({ success: false, message: "Could not record story view." });
        }
    });

    app.delete("/api/stories/:id", requireLogin, (req, res) => {
        try {
            const storyId = Number(req.params.id);
            const story = db.prepare("SELECT * FROM stories WHERE id = ?").get(storyId);
            if (!story) return res.status(404).json({ success: false, message: "Story not found." });
            if (story.user_id !== req.userSession.userId && !req.userSession.isAdmin) {
                return res.status(403).json({ success: false, message: "You can only delete your own stories." });
            }
            db.prepare("DELETE FROM stories WHERE id = ?").run(storyId);
            unlinkUploadUrl(story.media_url);
            return res.json({ success: true });
        } catch (error) {
            console.error("Delete story error:", error.message);
            return res.status(500).json({ success: false, message: "Could not delete story." });
        }
    });

    /* =====================================================
       MEDIA COLLECTIONS (PHOTOS & WATCH VIDEOS) & FILES
    ===================================================== */

    app.get("/api/media", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const kind = req.query.type === "videos" ? "videos" : "photos";
            const col = kind === "videos" ? "posts.video_url" : "posts.image_url";
            const rows = db.prepare(`
                SELECT
                    posts.id AS post_id,
                    posts.user_id,
                    posts.content,
                    posts.image_url,
                    posts.video_url,
                    posts.created_at,
                    users.full_name,
                    users.department,
                    users.profile_picture,
                    (SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = posts.id) AS like_count,
                    (SELECT COUNT(*) FROM post_comments pc WHERE pc.post_id = posts.id) AS comment_count
                FROM posts
                INNER JOIN users ON users.id = posts.user_id
                WHERE users.account_status = 'approved'
                  AND ${col} IS NOT NULL
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = posts.user_id)
                         OR (ub.blocker_id = posts.user_id AND ub.blocked_id = ?)
                  )
                ORDER BY posts.created_at DESC, posts.id DESC
                LIMIT 60
            `).all(me, me).map(r => ({
                ...r,
                created_at: normalizeTimestamp(r.created_at),
                like_count: Number(r.like_count || 0),
                comment_count: Number(r.comment_count || 0)
            }));
            return res.json({ success: true, type: kind, items: rows });
        } catch (error) {
            console.error("Media collection error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load media." });
        }
    });

    app.get("/api/files", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const q = String(req.query.q || "").trim().toLowerCase();
            const subject = String(req.query.subject || "").trim().toLowerCase();

            const rows = db.prepare(`
                SELECT cf.*, u.full_name AS uploader_name, u.department AS uploader_department
                FROM campus_files cf
                INNER JOIN users u ON u.id = cf.user_id
                WHERE u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = cf.user_id)
                         OR (ub.blocker_id = cf.user_id AND ub.blocked_id = ?)
                  )
                ORDER BY cf.created_at DESC, cf.id DESC
                LIMIT 100
            `).all(me, me)
                .filter(f => {
                    if (subject && !(f.subject || "").toLowerCase().includes(subject)) return false;
                    if (!q) return true;
                    return `${f.title} ${f.subject || ""} ${f.original_name} ${f.uploader_name || ""}`.toLowerCase().includes(q);
                })
                .map(f => ({ ...f, created_at: normalizeTimestamp(f.created_at) }));

            return res.json({ success: true, files: rows });
        } catch (error) {
            console.error("Files list error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load campus files." });
        }
    });

    app.post(
        "/api/files",
        requireLogin,
        (req, res, next) => {
            docUpload.single("file")(req, res, (err) => {
                if (err) {
                    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
                        return res.status(400).json({ success: false, message: "File exceeds the 10 MiB limit." });
                    }
                    return res.status(400).json({ success: false, message: err.message || "Invalid file." });
                }
                if (!req.file) {
                    return res.status(400).json({ success: false, message: "Please choose a document to upload." });
                }
                if (!verifyDocumentMagicBytes(req.file.path, req.file.mimetype)) {
                    safeUnlink(req.file.path);
                    return res.status(400).json({ success: false, message: "File failed format verification." });
                }
                next();
            });
        },
        (req, res) => {
            try {
                const title = String(req.body.title || req.file.originalname || "Study Document").trim().slice(0, 120);
                const subject = String(req.body.subject || req.userSession.user.department || "General").trim().slice(0, 80);
                const fileUrl = `/uploads/files/${req.file.filename}`;
                persistUpload(req.file);
                const originalName = path.basename(req.file.originalname || req.file.filename).slice(0, 140);

                const ins = db.prepare(`
                    INSERT INTO campus_files (user_id, title, subject, file_url, original_name, mime_type, size_bytes)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `).run(req.userSession.userId, title, subject, fileUrl, originalName, req.file.mimetype, req.file.size);

                const row = db.prepare(`
                    SELECT cf.*, u.full_name AS uploader_name, u.department AS uploader_department
                    FROM campus_files cf
                    INNER JOIN users u ON u.id = cf.user_id
                    WHERE cf.id = ?
                `).get(ins.lastInsertRowid);

                return res.status(201).json({
                    success: true,
                    file: { ...row, created_at: normalizeTimestamp(row.created_at) }
                });
            } catch (error) {
                safeUnlink(req.file?.path);
                console.error("Upload file error:", error.message);
                return res.status(500).json({ success: false, message: "Could not upload file." });
            }
        }
    );

    app.delete("/api/files/:id", requireLogin, (req, res) => {
        try {
            const fileId = Number(req.params.id);
            const file = db.prepare("SELECT * FROM campus_files WHERE id = ?").get(fileId);
            if (!file) return res.status(404).json({ success: false, message: "File not found." });
            if (file.user_id !== req.userSession.userId && !req.userSession.isAdmin) {
                return res.status(403).json({ success: false, message: "Not allowed." });
            }
            db.prepare("DELETE FROM campus_files WHERE id = ?").run(fileId);
            if (!file.post_id) unlinkUploadUrl(file.file_url);
            return res.json({ success: true });
        } catch (error) {
            console.error("Delete file error:", error.message);
            return res.status(500).json({ success: false, message: "Could not delete file." });
        }
    });

    /* =====================================================
       STUDENT MARKETPLACE (OFFLINE CAMPUS EXCHANGES)
    ===================================================== */

    app.get("/api/marketplace", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const q = String(req.query.q || "").trim().toLowerCase();
            const category = String(req.query.category || "").trim();
            const status = String(req.query.status || "all").trim();

            const rows = db.prepare(`
                SELECT ml.*, u.full_name AS seller_name, u.department AS seller_department, u.profile_picture AS seller_picture
                FROM marketplace_listings ml
                INNER JOIN users u ON u.id = ml.seller_id
                WHERE u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = ml.seller_id)
                         OR (ub.blocker_id = ml.seller_id AND ub.blocked_id = ?)
                  )
                ORDER BY CASE WHEN ml.status = 'available' THEN 0 ELSE 1 END, ml.created_at DESC, ml.id DESC
                LIMIT 100
            `).all(me, me)
                .filter(item => {
                    if (status === "available" && item.status !== "available") return false;
                    if (status === "sold" && item.status !== "sold") return false;
                    if (status === "mine" && item.seller_id !== me) return false;
                    if (category && category !== "all" && item.category !== category) return false;
                    if (!q) return true;
                    return `${item.title} ${item.description} ${item.category} ${item.seller_name || ""}`.toLowerCase().includes(q);
                })
                .map(item => ({
                    ...item,
                    price_inr: Number(item.price_inr || 0),
                    is_free: Boolean(item.is_free),
                    created_at: normalizeTimestamp(item.created_at),
                    updated_at: normalizeTimestamp(item.updated_at)
                }));

            return res.json({ success: true, listings: rows });
        } catch (error) {
            console.error("Marketplace list error:", error.message);
            return res.status(500).json({ success: false, message: "Could not load marketplace listings." });
        }
    });

    app.post(
        "/api/marketplace",
        requireLogin,
        runSingleUpload(marketplaceUpload, "listingImage", "5 MiB"),
        (req, res) => {
            try {
                const title = String(req.body.title || "").trim();
                const description = String(req.body.description || "").trim();
                const isFree = req.body.isFree === true || req.body.isFree === "true" || req.body.isFree === "1";
                const priceInr = isFree ? 0 : Math.max(0, Math.round(Number(req.body.priceInr ?? req.body.price ?? 0)));
                const category = VALID_MARKET_CATEGORIES.includes(req.body.category) ? req.body.category : "Other";
                const condition = String(req.body.condition || "Good").trim().slice(0, 40) || "Good";
                const imageUrl = req.file ? `/uploads/marketplace/${req.file.filename}` : null;

                if (!title || title.length > 100 || !description || description.length > 600) {
                    safeUnlink(req.file?.path);
                    return res.status(400).json({ success: false, message: "Title (max 100 chars) and description (max 600 chars) are required." });
                }
                if (!isFree && (!Number.isFinite(priceInr) || priceInr < 0 || priceInr > 500000)) {
                    safeUnlink(req.file?.path);
                    return res.status(400).json({ success: false, message: "Enter a valid price in INR or mark the item as Free." });
                }

                persistUpload(req.file);
                const ins = db.prepare(`
                    INSERT INTO marketplace_listings (seller_id, title, description, price_inr, is_free, category, condition, image_url)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `).run(req.userSession.userId, title, description, priceInr, isFree || priceInr === 0 ? 1 : 0, category, condition, imageUrl);

                const row = db.prepare(`
                    SELECT ml.*, u.full_name AS seller_name, u.department AS seller_department, u.profile_picture AS seller_picture
                    FROM marketplace_listings ml
                    INNER JOIN users u ON u.id = ml.seller_id
                    WHERE ml.id = ?
                `).get(ins.lastInsertRowid);

                return res.status(201).json({
                    success: true,
                    listing: {
                        ...row,
                        price_inr: Number(row.price_inr || 0),
                        is_free: Boolean(row.is_free),
                        created_at: normalizeTimestamp(row.created_at),
                        updated_at: normalizeTimestamp(row.updated_at)
                    }
                });
            } catch (error) {
                safeUnlink(req.file?.path);
                console.error("Create listing error:", error.message);
                return res.status(500).json({ success: false, message: "Could not create listing." });
            }
        }
    );

    app.patch("/api/marketplace/:id", requireLogin, (req, res) => {
        try {
            const id = Number(req.params.id);
            const cur = db.prepare("SELECT * FROM marketplace_listings WHERE id = ?").get(id);
            if (!cur) return res.status(404).json({ success: false, message: "Listing not found." });
            if (cur.seller_id !== req.userSession.userId && !req.userSession.isAdmin) {
                return res.status(403).json({ success: false, message: "Only the seller can edit this listing." });
            }
            const title = Object.prototype.hasOwnProperty.call(req.body, "title") ? String(req.body.title || "").trim() : cur.title;
            const description = Object.prototype.hasOwnProperty.call(req.body, "description") ? String(req.body.description || "").trim() : cur.description;
            const status = ["available", "sold"].includes(req.body.status) ? req.body.status : cur.status;
            const isFree = Object.prototype.hasOwnProperty.call(req.body, "isFree") ? (req.body.isFree ? 1 : 0) : cur.is_free;
            const priceInr = isFree ? 0 : (Object.prototype.hasOwnProperty.call(req.body, "priceInr") ? Math.max(0, Math.round(Number(req.body.priceInr || 0))) : cur.price_inr);
            const category = VALID_MARKET_CATEGORIES.includes(req.body.category) ? req.body.category : cur.category;
            const condition = Object.prototype.hasOwnProperty.call(req.body, "condition") ? String(req.body.condition || "Good").trim().slice(0, 40) : cur.condition;

            if (!title || !description) {
                return res.status(400).json({ success: false, message: "Title and description cannot be empty." });
            }

            db.prepare(`
                UPDATE marketplace_listings
                SET title = ?, description = ?, price_inr = ?, is_free = ?, category = ?, condition = ?, status = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `).run(title, description, priceInr, isFree || priceInr === 0 ? 1 : 0, category, condition, status, id);

            const row = db.prepare(`
                SELECT ml.*, u.full_name AS seller_name, u.department AS seller_department, u.profile_picture AS seller_picture
                FROM marketplace_listings ml
                INNER JOIN users u ON u.id = ml.seller_id
                WHERE ml.id = ?
            `).get(id);

            return res.json({
                success: true,
                listing: {
                    ...row,
                    price_inr: Number(row.price_inr || 0),
                    is_free: Boolean(row.is_free),
                    created_at: normalizeTimestamp(row.created_at),
                    updated_at: normalizeTimestamp(row.updated_at)
                }
            });
        } catch (error) {
            console.error("Update listing error:", error.message);
            return res.status(500).json({ success: false, message: "Could not update listing." });
        }
    });

    app.delete("/api/marketplace/:id", requireLogin, (req, res) => {
        try {
            const id = Number(req.params.id);
            const cur = db.prepare("SELECT * FROM marketplace_listings WHERE id = ?").get(id);
            if (!cur) return res.status(404).json({ success: false, message: "Listing not found." });
            if (cur.seller_id !== req.userSession.userId && !req.userSession.isAdmin) {
                return res.status(403).json({ success: false, message: "Not allowed." });
            }
            db.prepare("DELETE FROM marketplace_listings WHERE id = ?").run(id);
            if (cur.image_url) unlinkUploadUrl(cur.image_url);
            return res.json({ success: true });
        } catch (error) {
            console.error("Delete listing error:", error.message);
            return res.status(500).json({ success: false, message: "Could not delete listing." });
        }
    });

    /* =====================================================
       GLOBAL PERMITTED SEARCH
    ===================================================== */

    app.get("/api/search", requireLogin, (req, res) => {
        try {
            const me = req.userSession.userId;
            const raw = String(req.query.q || "").trim();
            if (raw.length < 1) {
                return res.json({
                    success: true,
                    query: "",
                    people: [],
                    posts: [],
                    events: [],
                    clubs: [],
                    listings: [],
                    files: []
                });
            }
            const like = `%${raw.toLowerCase()}%`;

            const people = db.prepare(`
                SELECT id, full_name, handle, department, course, profile_picture
                FROM users
                WHERE account_status = 'approved'
                  AND id != ?
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = users.id)
                         OR (ub.blocker_id = users.id AND ub.blocked_id = ?)
                  )
                  AND (lower(COALESCE(full_name,'')) LIKE ? OR lower(COALESCE(handle,'')) LIKE ? OR lower(COALESCE(department,'')) LIKE ?)
                ORDER BY full_name ASC
                LIMIT 5
            `).all(me, me, me, like, like, like);

            const posts = db.prepare(`
                SELECT p.id, p.content, p.study_subject, p.created_at, u.full_name, u.department
                FROM posts p
                INNER JOIN users u ON u.id = p.user_id
                WHERE u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = p.user_id)
                         OR (ub.blocker_id = p.user_id AND ub.blocked_id = ?)
                  )
                  AND (lower(p.content) LIKE ? OR lower(COALESCE(p.study_subject,'')) LIKE ? OR lower(COALESCE(u.full_name,'')) LIKE ?)
                ORDER BY p.created_at DESC
                LIMIT 5
            `).all(me, me, like, like, like).map(p => ({ ...p, created_at: normalizeTimestamp(p.created_at) }));

            const events = db.prepare(`
                SELECT id, title, event_date, location
                FROM events
                WHERE lower(title) LIKE ? OR lower(description) LIKE ? OR lower(COALESCE(location,'')) LIKE ?
                ORDER BY event_date ASC
                LIMIT 5
            `).all(like, like, like);

            const clubs = db.prepare(`
                SELECT id, name, description, category
                FROM clubs
                WHERE status = 'approved'
                  AND (lower(name) LIKE ? OR lower(COALESCE(description,'')) LIKE ?)
                ORDER BY name ASC
                LIMIT 5
            `).all(like, like);

            const listings = db.prepare(`
                SELECT ml.id, ml.title, ml.price_inr, ml.is_free, ml.category, ml.status
                FROM marketplace_listings ml
                INNER JOIN users u ON u.id = ml.seller_id
                WHERE u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = ml.seller_id)
                         OR (ub.blocker_id = ml.seller_id AND ub.blocked_id = ?)
                  )
                  AND (lower(ml.title) LIKE ? OR lower(ml.description) LIKE ? OR lower(ml.category) LIKE ?)
                ORDER BY ml.created_at DESC
                LIMIT 5
            `).all(me, me, like, like, like).map(l => ({ ...l, is_free: Boolean(l.is_free) }));

            const files = db.prepare(`
                SELECT cf.id, cf.title, cf.subject, cf.original_name, cf.file_url
                FROM campus_files cf
                INNER JOIN users u ON u.id = cf.user_id
                WHERE u.account_status = 'approved'
                  AND NOT EXISTS (
                      SELECT 1 FROM user_blocks ub
                      WHERE (ub.blocker_id = ? AND ub.blocked_id = cf.user_id)
                         OR (ub.blocker_id = cf.user_id AND ub.blocked_id = ?)
                  )
                  AND (lower(cf.title) LIKE ? OR lower(COALESCE(cf.subject,'')) LIKE ? OR lower(cf.original_name) LIKE ?)
                ORDER BY cf.created_at DESC
                LIMIT 5
            `).all(me, me, like, like, like);

            return res.json({
                success: true,
                query: raw,
                people,
                posts,
                events,
                clubs,
                listings,
                files
            });
        } catch (error) {
            console.error("Global search error:", error.message);
            return res.status(500).json({ success: false, message: "Search failed." });
        }
    });
};
