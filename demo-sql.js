// A demo request may use the same hosted database, but must only access its
// own tables. Keep the list explicit so an unsupported query fails closed.
const DEMO_TABLES = new Set([
    "users", "posts", "post_likes", "post_comments", "events", "clubs",
    "club_members", "lost_found", "notifications", "sessions", "onboarding_grants",
    "password_resets", "event_rsvps", "saved_posts", "student_reviews", "friendships",
    "user_blocks", "conversations", "conversation_members", "messages", "stories",
    "story_views", "campus_files", "marketplace_listings", "club_channels",
    "club_channel_messages", "club_posts", "club_post_likes", "club_post_comments",
    "auth_challenges", "upload_objects", "upload_chunks", "app_schema", "demo_workspace", "realtime_state"
]);
const PREFIX = "demo_";
const referenceKeywords = new Set(["FROM", "JOIN", "INTO", "UPDATE", "REFERENCES", "TABLE"]);
const keywordModifiers = new Set(["IF", "NOT", "EXISTS", "OR", "ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"]);

function identifier(token) {
    if (/^[a-z_][a-z0-9_]*$/i.test(token)) return token;
    if (/^"[^"]+"$/.test(token) || /^\[[^\]]+\]$/.test(token) || /^\x60[^\x60]+\x60$/.test(token)) return token.slice(1, -1);
    return null;
}

function scopeDemoSql(sql) {
    // Preserve whitespace, literals, comments, and output aliases. Only table
    // references and table-qualified columns are rewritten.
    const tokens = sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\/|\s+|[a-z_][a-z0-9_]*|./gi) || [];
    const significant = tokens.map((token, index) => ({ token, index })).filter(({ token }) => !/^\s+$|^--|^\/\*/.test(token));
    const words = significant.map(({ token }) => token.toUpperCase());
    const indexStatement = words[0] === "CREATE" && (words[1] === "INDEX" || words[1] === "UNIQUE");
    for (let i = 0; i < significant.length; i++) {
        const { token, index } = significant[i];
        const name = identifier(token);
        if (!name) continue;
        if (keywordModifiers.has(words[i])) continue;
        const lower = name.toLowerCase();
        let previous = i - 1;
        while (previous >= 0 && keywordModifiers.has(words[previous])) previous--;
        const previousWord = words[previous];
        const isTable = referenceKeywords.has(previousWord) || (indexStatement && previousWord === "ON");
        const isQualifier = significant[i + 1]?.token === "." && DEMO_TABLES.has(lower);
        const isIndex = indexStatement && previousWord === "INDEX";
        if (isIndex) {
            tokens[index] = '"' + PREFIX + lower + '"';
        } else if (isTable || isQualifier) {
            // UPSERT's DO UPDATE SET is not a table reference.
            if (previousWord === "UPDATE" && lower === "set") continue;
            if (!DEMO_TABLES.has(lower)) throw new Error("Unsupported demo table: " + name);
            tokens[index] = '"' + PREFIX + lower + '"';
        } else if (DEMO_TABLES.has(lower) && previousWord !== "AS") {
            // A table name outside the supported reference syntax must never
            // slip through to the primary workspace.
            throw new Error("Unscoped demo table reference: " + name);
        }
    }
    return tokens.join("");
}

function createScopedDemoDatabase(connection) {
    return {
        prepare(sql) { return connection.prepare(scopeDemoSql(sql)); },
        transaction(fn) { return connection.transaction(fn); },
        get inTransaction() { return connection.inTransaction; },
        close() { connection.close(); }
    };
}

module.exports = { PREFIX, DEMO_TABLES, scopeDemoSql, createScopedDemoDatabase };
