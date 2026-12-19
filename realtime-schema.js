// Durable, compact change notifications shared across function instances.
// Private activity is scoped to the affected students. Public campus activity
// uses recipient zero; the stream never exposes event contents.
const TOPICS = ["feed", "friends", "chat", "notifications", "stories", "events", "clubs", "marketplace", "files", "lost-found", "saved", "admin"];

function realtimeStatements(prefix = "") {
    if (prefix !== "" && prefix !== "demo_") throw new Error("Invalid workspace prefix");
    const state = prefix + "realtime_state";
    const statements = [
        `CREATE TABLE IF NOT EXISTS ${state} (topic TEXT NOT NULL, recipient INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (topic, recipient))`,
        `CREATE INDEX IF NOT EXISTS ${prefix}rt_state_recipient ON ${state}(recipient, topic)`,
        ...TOPICS.map(topic => `INSERT OR IGNORE INTO ${state} (topic, recipient, revision) VALUES ('${topic}', 0, 0)`)
    ];
    const bump = (topic, recipient) => `INSERT INTO ${state} (topic, recipient, revision) VALUES ('${topic}', ${recipient}, 1) ON CONFLICT(topic, recipient) DO UPDATE SET revision = revision + 1;`;
    const chatMembers = (row, conversationColumn = "conversation_id") =>
        `INSERT INTO ${state} (topic, recipient, revision)
         SELECT 'chat', user_id, 1 FROM ${prefix}conversation_members WHERE conversation_id = ${row}.${conversationColumn}
         ON CONFLICT(topic, recipient) DO UPDATE SET revision = revision + 1;`;
    function add(table, operation, body, condition = "", suffix = operation.toLowerCase()) {
        statements.push(`CREATE TRIGGER IF NOT EXISTS ${prefix}rt_${table}_${suffix}
            AFTER ${operation} ON ${prefix}${table} ${condition} BEGIN ${body} END`);
    }
    function publicChanges(tables, topic) {
        for (const table of tables) {
            for (const operation of ["INSERT", "UPDATE", "DELETE"]) add(table, operation, bump(topic, 0));
        }
    }
    publicChanges(["posts", "post_likes", "post_comments"], "feed");
    publicChanges(["stories", "story_views"], "stories");
    publicChanges(["events", "event_rsvps"], "events");
    publicChanges(["clubs", "club_members", "club_channels", "club_channel_messages", "club_posts", "club_post_likes", "club_post_comments"], "clubs");
    publicChanges(["marketplace_listings"], "marketplace");
    publicChanges(["campus_files"], "files");
    publicChanges(["lost_found"], "lost-found");
    publicChanges(["student_reviews"], "admin");

    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
        const row = operation === "DELETE" ? "OLD" : "NEW";
        add("notifications", operation, bump("notifications", row + ".user_id"),
            operation === "UPDATE" ? "WHEN OLD.is_read IS NOT NEW.is_read OR OLD.message IS NOT NEW.message" : "");
        add("friendships", operation, bump("friends", row + ".requester_id") + bump("friends", row + ".addressee_id"));
        add("user_blocks", operation, bump("friends", row + ".blocker_id") + bump("friends", row + ".blocked_id") + bump("chat", row + ".blocker_id") + bump("chat", row + ".blocked_id"));
        add("saved_posts", operation, bump("saved", row + ".user_id"));
        add("messages", operation, chatMembers(row));
        add("conversation_members", operation, chatMembers(row) + bump("chat", row + ".user_id"),
            operation === "UPDATE" ? "WHEN OLD.last_read_message_id IS NOT NEW.last_read_message_id OR OLD.role IS NOT NEW.role" : "");
    }
    add("users", "INSERT", bump("friends", 0) + bump("admin", 0));
    add("users", "DELETE", bump("friends", 0) + bump("admin", 0));
    add("users", "UPDATE OF full_name, department, course, semester, profile_picture, account_status, email_verified, pref_presence",
        bump("friends", 0) + bump("admin", 0), "", "profile_update");
    return statements;
}

function installRealtimeSchema(db, prefix = "") {
    db.transaction(() => {
        for (const sql of realtimeStatements(prefix)) db.exec(sql);
    }).immediate();
}

module.exports = { realtimeStatements, installRealtimeSchema, TOPICS };
