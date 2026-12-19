// Turso's native synchronous client holds a server-side Hrana stream.
// A warm serverless invocation can outlive that stream, so prepared
// statements must recover on a fresh connection rather than remain broken.
const IDLE_LIMIT_MS = 20000;

function expiredStream(error) {
    return /stream not found/i.test(String(error?.message || error));
}

function connectionFailure(error) {
    return expiredStream(error) || /ECONNRESET|EPIPE|ETIMEDOUT|connection reset|connection closed|socket hang up|stream closed/i.test(String(error?.message || error));
}

function openRemoteDatabase(url, authToken, { connect, now = Date.now, idleLimit = IDLE_LIMIT_MS } = {}) {
    const makeConnection = connect || (() => {
        const Database = require("libsql");
        return new Database(url, { authToken });
    });
    let connection = null;
    let lastUsed = 0;
    let inTransaction = false;
    let invalidated = false;
    let closed = false;

    function discard() {
        const previous = connection;
        connection = null;
        invalidated = false;
        if (previous) {
            try { previous.close(); } catch { /* Expired connection is already gone. */ }
        }
    }

    function current() {
        if (closed) throw new Error("Database connection is closed.");
        if (!inTransaction && connection && now() - lastUsed >= idleLimit) discard();
        if (!connection) {
            const fresh = makeConnection();
            try {
                fresh.pragma("foreign_keys = ON");
                connection = fresh;
                lastUsed = now();
            } catch (error) {
                try { fresh.close(); } catch {}
                throw error;
            }
        }
        return connection;
    }

    function execute(operation, readOnly = false) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const result = operation(current());
                lastUsed = now();
                return result;
            } catch (error) {
                if (!connectionFailure(error)) throw error;
                if (inTransaction) {
                    // Reopening partway through a transaction could commit
                    // partial writes. Abort it and recover the next operation.
                    invalidated = true;
                    throw error;
                }
                discard();
                if (attempt === 1 || (!expiredStream(error) && !readOnly)) throw error;
                // A 404 "stream not found" rejects the operation before SQL
                // execution. It is safe to retry on a fresh stream.
            }
        }
    }

    function prepare(sql) {
        let owner;
        let statement;
        const method = name => (...args) => execute(active => {
            if (owner !== active) {
                statement = active.prepare(sql);
                owner = active;
            }
            return statement[name](...args);
        }, name !== "run" && /^\s*SELECT\b/i.test(sql));
        return { get: method("get"), all: method("all"), run: method("run") };
    }

    function transaction(fn) {
        const wrap = mode => (...args) => {
            if (inTransaction) throw new Error("Nested remote transactions are not supported.");
            // BEGIN can safely reconnect if the previous stream expired.
            execute(active => active.exec("BEGIN " + mode));
            inTransaction = true;
            try {
                const result = fn(...args);
                execute(active => active.exec("COMMIT"));
                return result;
            } catch (error) {
                if (!invalidated) {
                    try {
                        connection.exec("ROLLBACK");
                    } catch {
                        invalidated = true;
                    }
                }
                throw error;
            } finally {
                inTransaction = false;
                if (invalidated) discard();
            }
        };
        const deferred = wrap("DEFERRED");
        return Object.assign(deferred, {
            default: deferred,
            deferred,
            immediate: wrap("IMMEDIATE"),
            exclusive: wrap("EXCLUSIVE")
        });
    }

    return {
        prepare,
        transaction,
        exec: sql => execute(active => active.exec(sql)),
        pragma: (...args) => execute(active => active.pragma(...args)),
        get inTransaction() { return inTransaction; },
        close() {
            discard();
            closed = true;
        }
    };
}

module.exports = { openRemoteDatabase };
