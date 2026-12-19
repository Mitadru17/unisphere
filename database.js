const path = require("path");
const remoteUrl = process.env.TURSO_DATABASE_URL;
const isRemote = Boolean(remoteUrl);
if (process.env.VERCEL && !isRemote) {
    throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required on Vercel.");
}
if (process.env.VERCEL && !/^(libsql|https):\/\//i.test(remoteUrl)) {
    throw new Error("Vercel requires a remote libSQL database URL.");
}
if (isRemote && !process.env.TURSO_AUTH_TOKEN) {
    throw new Error("TURSO_AUTH_TOKEN is required for the hosted SQLite database.");
}
const { openRemoteDatabase } = require("./remote-database");
const db = isRemote
    ? openRemoteDatabase(remoteUrl, process.env.TURSO_AUTH_TOKEN)
    : new (require("better-sqlite3"))(process.env.DB_PATH || path.join(__dirname, "jiscampus.db"));

if (!isRemote) {
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
}

// The import command installs the complete schema before the first deployment.
// Avoid running dozens of DDL statements on every serverless cold start.
if (isRemote) {
    const version = db.prepare("SELECT version FROM app_schema WHERE id = 1").get();
    if (version?.version !== 1) throw new Error("Run npm run db:import before deploying.");
    module.exports = db;
    return;
}

require("./database-schema").initializeSchema(db);
require("./realtime-schema").installRealtimeSchema(db);

module.exports = db;
