const test = require("node:test");
const assert = require("node:assert/strict");
const { openRemoteDatabase } = require("../remote-database");

function mockDatabase() {
    let clock = 0;
    const connections = [];
    function connect() {
        const connection = {
            expired: false,
            closed: false,
            writes: 0,
            commands: [],
            pragma() {},
            close() { this.closed = true; },
            exec(sql) {
                if (this.expired) throw new Error('Hrana(Api("status=404 Not Found, body={error: stream not found}"))');
                this.commands.push(sql);
            },
            prepare() {
                const check = () => {
                    if (this.expired) throw new Error('Hrana(Api("status=404 Not Found, body={error: stream not found}"))');
                };
                return {
                    get: () => { check(); return { id: connections.indexOf(this) + 1 }; },
                    run: () => { check(); this.writes++; return { changes: 1 }; }
                };
            }
        };
        connections.push(connection);
        return connection;
    }
    const db = openRemoteDatabase("unused", "unused", { connect, now: () => clock, idleLimit: 20 });
    return { db, connections, setClock: value => { clock = value; } };
}

test("an expired prepared statement reconnects and remains usable", () => {
    const { db, connections } = mockDatabase();
    const statement = db.prepare("SELECT 1");
    assert.equal(statement.get().id, 1);
    connections[0].expired = true;
    assert.equal(statement.get().id, 2);
    assert.equal(connections[0].closed, true);
    assert.equal(statement.get().id, 2);
    db.close();
});

test("an idle connection is renewed before the next write", () => {
    const { db, connections, setClock } = mockDatabase();
    db.prepare("SELECT 1").get();
    setClock(21);
    db.prepare("INSERT INTO example VALUES (1)").run();
    assert.equal(connections[0].closed, true);
    assert.equal(connections[0].writes, 0);
    assert.equal(connections[1].writes, 1);
    db.close();
});

test("a missing stream rejects the write before execution, and retries once", () => {
    const { db, connections } = mockDatabase();
    db.prepare("SELECT 1").get();
    connections[0].expired = true;
    db.prepare("INSERT INTO example VALUES (1)").run();
    assert.equal(connections[0].writes, 0);
    assert.equal(connections[1].writes, 1);
    db.close();
});

test("a disconnected transaction is not replayed or committed on another connection", () => {
    const { db, connections } = mockDatabase();
    let attempts = 0;
    assert.throws(() => db.transaction(() => {
        attempts++;
        db.prepare("INSERT INTO example VALUES (1)").run();
        connections[0].expired = true;
        db.prepare("INSERT INTO example VALUES (2)").run();
    }).immediate(), /stream not found/);
    assert.equal(attempts, 1);
    assert.equal(connections.length, 1);
    assert.equal(connections[0].closed, true);
    assert.deepEqual(connections[0].commands, ["BEGIN IMMEDIATE"]);
    assert.equal(db.prepare("SELECT 1").get().id, 2);
    db.close();
});
