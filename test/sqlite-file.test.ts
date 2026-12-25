import assert from "node:assert/strict";
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { readColumnNames, readWalVersion, SqliteFile } from "../src/sources/sqlite-file.ts";
import { createRandom, makeTempFolder } from "./helpers.ts";

const folder = makeTempFolder();

async function readAll(path: string, table: string, from = 0): Promise<[number, ...unknown[]][]> {
  const file = await SqliteFile.open(path);
  try {
    const found = await file.findTable(table);
    assert.ok(found, `table ${table}`);
    const rows: [number, ...unknown[]][] = [];
    for await (const { rowId, values } of file.rows(found, from)) rows.push([rowId, ...values]);
    return rows;
  } finally {
    await file.close();
  }
}

/** What SQLite itself says is in the table. */
function readWithSqlite(db: DatabaseSync, table: string): [number, ...unknown[]][] {
  return db
    .prepare(`SELECT idx, data, note, amount FROM ${table} ORDER BY idx`)
    .all()
    .map((row) => [Number(row.idx), null, toBuffer(row.data), row.note, row.amount]);
}

const toBuffer = (value: unknown) => (value instanceof Uint8Array ? Buffer.from(value) : value);

for (const pageSize of [512, 1024, 4096, 16384, 65536]) {
  for (const journal of ["wal", "delete"]) {
    test(`agrees with SQLite: ${pageSize}-byte pages, ${journal} journal`, async () => {
      const random = createRandom(pageSize + journal.length);
      const path = join(folder, `${journal}-${pageSize}.db`);
      const db = new DatabaseSync(path);
      db.exec(`PRAGMA page_size = ${pageSize}; PRAGMA journal_mode = ${journal}; PRAGMA wal_autocheckpoint = 200;`);
      db.exec("CREATE TABLE other (a TEXT, b TEXT); CREATE INDEX other_a ON other (a);");
      db.exec("CREATE TABLE gen (idx INTEGER PRIMARY KEY, data BLOB, note TEXT, amount REAL)");
      const insert = db.prepare("INSERT OR REPLACE INTO gen VALUES (?, ?, ?, ?)");
      const noise = db.prepare("INSERT INTO other VALUES (?, ?)");
      let next = 0;
      for (let round = 0; round < 12; round++) {
        db.exec("BEGIN");
        for (let count = 0; count < 30; count++) {
          // Mostly small rows, some that need a chain of overflow pages.
          const size = Math.floor(random() ** 4 * 120_000);
          const data = random() < 0.05 ? null : Buffer.alloc(size, Math.floor(random() * 256));
          const id = random() < 0.1 && next > 0 ? Math.floor(random() * next) : next++;
          insert.run(id, data, random() < 0.3 ? null : `ghi chú ${id}`, random() < 0.5 ? Math.floor(random() * 1e9) : random());
          noise.run(`khoá ${random()}`, "x".repeat(Math.floor(random() * 300)));
        }
        if (random() < 0.4) db.exec(`DELETE FROM gen WHERE idx > ${next - 5}`);
        db.exec("COMMIT");
        if (random() < 0.2) db.exec("PRAGMA wal_checkpoint(PASSIVE)");
        // The writer still has the database open, as Antigravity does.
        assert.deepEqual(await readAll(path, "gen"), readWithSqlite(db, "gen"), `round ${round}`);
      }
      if (journal === "wal") assert.ok(existsSync(`${path}-wal`), "the changes are still in the log");

      const from = Math.floor(next / 2);
      assert.deepEqual(
        await readAll(path, "gen", from),
        readWithSqlite(db, "gen").filter(([id]) => id >= from),
      );
      const before = readWithSqlite(db, "gen");
      db.close();
      assert.deepEqual(await readAll(path, "gen"), before, "after the app closed it");
    });
  }
}

test("does not see a transaction that is not finished", async () => {
  const path = join(folder, "open-transaction.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = wal; PRAGMA cache_size = 5; CREATE TABLE t (idx INTEGER PRIMARY KEY, data BLOB)");
  db.prepare("INSERT INTO t VALUES (1, ?)").run(Buffer.from("saved"));
  db.exec("BEGIN");
  // More than the cache holds, so SQLite writes frames to the log before the transaction ends.
  for (let id = 2; id < 60; id++) db.prepare("INSERT INTO t VALUES (?, ?)").run(id, Buffer.alloc(9000));
  assert.ok(readFileSync(`${path}-wal`).length > 100_000);
  assert.equal((await readAll(path, "t")).length, 1);
  db.exec("COMMIT");
  assert.equal((await readAll(path, "t")).length, 59);
  db.close();
});

test("reads a database that so far exists only in its log", async () => {
  const path = join(folder, "new.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = wal; CREATE TABLE t (idx INTEGER PRIMARY KEY, data BLOB)");
  db.prepare("INSERT INTO t VALUES (7, ?)").run(Buffer.from("first"));
  assert.deepEqual(await readAll(path, "t"), [[7, null, Buffer.from("first")]]);
  db.close();
});

test("ignores a log whose end is damaged", async () => {
  const path = join(folder, "source.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = wal; CREATE TABLE t (idx INTEGER PRIMARY KEY, data BLOB)");
  for (let id = 0; id < 5; id++) db.prepare("INSERT INTO t VALUES (?, ?)").run(id, Buffer.alloc(3000, id));
  const copy = join(folder, "damaged.db");
  copyFileSync(path, copy);
  const log = readFileSync(`${path}-wal`);
  log[log.length - 10] = (log[log.length - 10] ?? 0) ^ 0xff;
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${copy}-wal`, log);
  assert.deepEqual(
    (await readAll(copy, "t")).map(([id]) => id),
    [0, 1, 2, 3],
  );
  db.close();
});

test("leaves no lock and no file beside the database", async () => {
  const path = join(folder, "untouched.db");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE t (idx INTEGER PRIMARY KEY, data BLOB); INSERT INTO t VALUES (1, x'00')");
  const names = readdirSync(folder).sort();
  const bytes = readFileSync(path);
  const file = await SqliteFile.open(path);
  db.exec("BEGIN EXCLUSIVE; INSERT INTO t VALUES (2, x'01'); COMMIT");
  await file.close();
  assert.deepEqual(readdirSync(folder).sort(), names);
  assert.notDeepEqual(readFileSync(path), bytes, "the app could write while the meter had the file open");
  db.close();
});

test("the version of the log changes with every saved row", async () => {
  const path = join(folder, "version.db");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = wal; PRAGMA wal_autocheckpoint = 10; CREATE TABLE t (idx INTEGER PRIMARY KEY, data BLOB)");
  const versions = new Set<string | undefined>();
  for (let id = 0; id < 80; id++) {
    db.prepare("INSERT INTO t VALUES (?, ?)").run(id, Buffer.alloc(2000, id));
    versions.add(await readWalVersion(path));
  }
  assert.equal(versions.size, 80);
  assert.equal(await readWalVersion(path), await readWalVersion(path), "and not when nothing happened");
  db.close();
  assert.equal(await readWalVersion(path), undefined);
});

test("a file that is no database is refused", async () => {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(folder, "text.db"), "đây không phải cơ sở dữ liệu".repeat(20));
  await assert.rejects(SqliteFile.open(join(folder, "text.db")), /not a SQLite database/);
  writeFileSync(join(folder, "empty.db"), "");
  await assert.rejects(SqliteFile.open(join(folder, "empty.db")), /not a SQLite database/);
});

test("reads the column names of a table", () => {
  const cases: [sql: string, names: string[]][] = [
    ["CREATE TABLE t (idx INTEGER PRIMARY KEY, data BLOB)", ["idx", "data"]],
    ["CREATE TABLE `gen_metadata` (`idx` integer,`data` blob,`size` integer DEFAULT 0,PRIMARY KEY (`idx`))", ["idx", "data", "size"]],
    ['CREATE TABLE "a b" ("x, y" DECIMAL(10, 2), [z)] TEXT CHECK (z <> \',\'), CONSTRAINT c UNIQUE (z))', ["x, y", "z)"]],
    ["CREATE TABLE t(a,b , c, foreign key (a) references o(a))", ["a", "b", "c"]],
  ];
  for (const [sql, names] of cases) assert.deepEqual(readColumnNames(sql), names, sql);
});
