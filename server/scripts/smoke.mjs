import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

const APP = 'tasker';
const dir = mkdtempSync(join(tmpdir(), `${APP}-relay-smoke-`));
try {
  const fresh = join(dir, 'fresh.db');
  process.env.DB_PATH = fresh;
  const mod = await import(pathToFileURL(join(process.cwd(), 'dist/db.js')).href);
  assert.equal(mod.db.prepare("SELECT value FROM meta WHERE key = 'app_id'").get()?.value, APP);
  assert.equal(mod.db.pragma('journal_mode', { simple: true }), 'wal');
  mod.db.pragma('wal_checkpoint(TRUNCATE)');
  mod.db.close();

  const foreign = join(dir, 'foreign.db');
  const seed = new Database(foreign);
  seed.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY); INSERT INTO notes VALUES (1);');
  seed.close();
  process.env.DB_PATH = foreign;
  await assert.rejects(
    import(`${pathToFileURL(join(process.cwd(), 'dist/db.js')).href}?foreign`),
    /Refusing to open/,
  );
  const check = new Database(foreign, { readonly: true });
  const tables = check
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  check.close();
  assert.deepEqual(tables, ['notes']);

  const ambiguous = join(dir, 'ambiguous.db');
  copyFileSync(fresh, ambiguous);
  const shared = new Database(ambiguous);
  shared.exec(`
    DELETE FROM meta;
    INSERT INTO entities (user_id, entity_type, entity_id, hlc, deleted, payload, seq)
    VALUES ('u', 'category', 'c1', 'h', 0, '{}', 1), ('u', 'settings', 's1', 'h', 0, '{}', 2);
  `);
  shared.close();
  delete process.env.LEGACY_DB_APP_ID;
  process.env.DB_PATH = ambiguous;
  await assert.rejects(
    import(`${pathToFileURL(join(process.cwd(), 'dist/db.js')).href}?ambiguous`),
    /specific entity types/,
  );
  console.log(`${APP} relay smoke checks passed`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
