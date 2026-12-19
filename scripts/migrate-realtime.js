require("dotenv").config({ quiet: true });
const { createClient } = require("@libsql/client");
const { realtimeStatements } = require("../realtime-schema");

async function migrate(url, authToken, prefixes) {
    const client = createClient({ url, authToken });
    try {
        const tables = new Set((await client.execute("SELECT name FROM sqlite_master WHERE type = 'table'")).rows.map(row => row.name));
        for (const prefix of prefixes) {
            if (!tables.has(prefix + "app_schema")) continue;
            await client.batch(realtimeStatements(prefix), "write");
            console.log(prefix ? "Shared demo realtime schema ready." : "Realtime schema ready.");
        }
    } finally {
        client.close();
    }
}

async function main() {
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) throw new Error("Hosted database credentials are required.");
    await migrate(process.env.TURSO_DATABASE_URL, process.env.TURSO_AUTH_TOKEN, ["", "demo_"]);
    if (process.env.DEMO_DATABASE_URL && process.env.DEMO_AUTH_TOKEN) {
        await migrate(process.env.DEMO_DATABASE_URL, process.env.DEMO_AUTH_TOKEN, [""]);
    }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
