require("dotenv").config({ quiet: true });
const path = require("node:path");
const fs = require("node:fs");
const { createClient } = require("@libsql/client");
const { openLocalDemoDatabase } = require("../demo-workspace");
const { PREFIX, scopeDemoSql } = require("../demo-sql");
const { realtimeStatements } = require("../realtime-schema");

const demo = process.argv.includes("--demo");
const shared = demo && process.argv.includes("--shared");
const url = demo && !shared && process.env.DEMO_DATABASE_URL ? process.env.DEMO_DATABASE_URL : process.env.TURSO_DATABASE_URL;
const token = demo && !shared && process.env.DEMO_DATABASE_URL ? process.env.DEMO_AUTH_TOKEN : process.env.TURSO_AUTH_TOKEN;
if (!url || !token) throw new Error("Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in .env first.");

delete process.env.TURSO_DATABASE_URL;
delete process.env.TURSO_AUTH_TOKEN;
const localFile = process.env.DB_PATH || path.join(__dirname, "..", "jiscampus.db");
if (!demo && !fs.existsSync(localFile)) throw new Error("Local SQLite database not found: " + localFile);
const source = demo ? openLocalDemoDatabase() : require("../database");
const target = createClient({ url, authToken: token });
const scope = shared ? scopeDemoSql : sql => sql;
const execute = sql => target.execute(scope(sql));
const batchWrite = statements => target.batch(statements.map(statement => typeof statement === "string"
    ? scope(statement)
    : { ...statement, sql: scope(statement.sql) }), "write");
const root = process.env.UPLOADS_DIR || path.join(__dirname, "..", "uploads");
const ignored = new Set(["sessions", "onboarding_grants", "password_resets", "auth_challenges", "app_schema", "upload_objects", "upload_chunks"]);
const quote = name => '"' + name.replaceAll('"', '""') + '"';

const referencedMedia = `
    SELECT profile_picture AS url FROM users UNION SELECT cover_photo FROM users
    UNION SELECT image_url FROM posts UNION SELECT video_url FROM posts
    UNION SELECT attachment_url FROM posts UNION SELECT media_url FROM stories
    UNION SELECT file_url FROM campus_files UNION SELECT image_url FROM marketplace_listings
    UNION SELECT image_url FROM club_posts
`;

async function importDatabase() {
    const allTables = (await target.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).rows;
    if (shared && (!allTables.some(row => row.name === "app_schema")
        || (await target.execute("SELECT version FROM app_schema WHERE id = 1")).rows[0]?.version !== 1)) {
        throw new Error("Shared demo import requires the existing campus database.");
    }
    const existing = shared
        ? allTables.filter(row => row.name.startsWith(PREFIX)).map(row => ({ name: row.name.slice(PREFIX.length) }))
        : allTables;
    if (existing.length) {
        const version = existing.some(row => row.name === "app_schema")
            ? (await execute("SELECT version FROM app_schema WHERE id = 1")).rows[0]?.version
            : undefined;
        if (shared && version === 1 && existing.some(row => row.name === "demo_workspace")) {
            console.log("Shared demo workspace is already initialized.");
            return;
        }
        if (version !== 0) throw new Error("The destination already contains a database. Import into an empty database to preserve existing data.");
        if (existing.some(row => row.name === "demo_workspace") !== demo) throw new Error("The unfinished import belongs to a different workspace.");
        console.log("Resuming the unfinished media import.");
    } else {
        // One server-side batch avoids holding an interactive transaction open
        // during a series of network round trips.
        const statements = source.transaction(() => {
            const schema = source.prepare("SELECT name, type, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()
                .filter(entry => entry.name !== "realtime_state" && !entry.name.startsWith("rt_"));
            const tables = schema.filter(entry => entry.type === "table");
            const batch = tables.map(entry => entry.sql);
            for (const entry of tables) {
                if (ignored.has(entry.name)) continue;
                const rows = source.prepare("SELECT * FROM " + quote(entry.name)).all();
                if (!rows.length) continue;
                const columns = Object.keys(rows[0]);
                const sql = "INSERT INTO " + quote(entry.name) + " (" + columns.map(quote).join(", ") + ") VALUES (" + columns.map(() => "?").join(", ") + ")";
                for (const row of rows) batch.push({ sql, args: columns.map(column => row[column]) });
                console.log(entry.name + ": " + rows.length + " rows");
            }
            batch.push(...schema.filter(entry => entry.type !== "table").map(entry => entry.sql));
            // Version zero prevents the application from serving a partial import.
            batch.push("INSERT INTO app_schema (id, version) VALUES (1, 0)");
            return batch;
        })();
        await batchWrite(statements);
    }

    // Each file is imported atomically, in a separate batch. Retrying an
    // interrupted import keeps completed files and the original rows intact.
    const { rows: urls } = await execute(referencedMedia);
    const imported = new Set((await execute("SELECT path FROM upload_objects")).rows.map(row => row.path));
    for (const { url: mediaUrl } of urls) {
        if (!mediaUrl?.startsWith("/uploads/")) continue;
        const key = mediaUrl.slice(9);
        if (!/^(profiles|posts|stories|files|marketplace)\/[\w.-]+$/.test(key)) throw new Error("Unsupported upload path: " + key);
        if (imported.has(key)) continue;
        const stored = source.prepare("SELECT size FROM upload_objects WHERE path = ?").get(key);
        let data;
        if (stored) {
            const chunks = source.prepare("SELECT data FROM upload_chunks WHERE path = ? ORDER BY part").all(key);
            data = Buffer.concat(chunks.map(chunk => Buffer.from(chunk.data)));
            if (data.length !== stored.size) throw new Error("Incomplete source upload: " + key);
        } else {
            const file = path.join(root, key);
            if (!fs.existsSync(file)) throw new Error("Referenced upload is missing: " + key);
            data = fs.readFileSync(file);
        }
        const batch = [{ sql: "INSERT INTO upload_objects (path, size) VALUES (?, ?)", args: [key, data.length] }];
        const chunkSize = 256 * 1024;
        for (let offset = 0, part = 0; offset < data.length; offset += chunkSize, part++) {
            batch.push({ sql: "INSERT INTO upload_chunks (path, part, data) VALUES (?, ?, ?)", args: [key, part, data.subarray(offset, offset + chunkSize)] });
        }
        await batchWrite(batch);
    }
    const violations = (await target.execute("PRAGMA foreign_key_check")).rows;
    if (violations.length) throw new Error("Imported data contains foreign key violations.");
    await target.batch(realtimeStatements(shared ? PREFIX : ""), "write");
    await execute("UPDATE app_schema SET version = 1 WHERE id = 1 AND version = 0");
    console.log(demo ? "Demo workspace import complete. Open the sign-in page and select Demo Student or Demo Admin."
        : "Database import complete. Existing accounts can sign in with their current passwords.");
}

importDatabase().catch(error => {
    console.error("Import failed:", error.message);
    process.exitCode = 1;
}).finally(() => {
    target.close();
    source.close();
});
