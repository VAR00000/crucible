import type {DatabaseSync} from 'node:sqlite';

/** The tables come in one step, so that another process never opens a new store with a part of them (portal fault 427). */
export function initializeFactorySchema(db:DatabaseSync) {
  try{createFactorySchema(db);}
  catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
}

function createFactorySchema(db:DatabaseSync) {
  // Release schema hashes include the whitespace SQLite stores in table definitions.
  db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS intakes (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runner_lock (id INTEGER PRIMARY KEY CHECK(id = 1), owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS selection (id INTEGER PRIMARY KEY CHECK(id = 1), document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tickets (intake TEXT NOT NULL, outcome TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY (intake, outcome));
      CREATE TABLE IF NOT EXISTS ticket_landings (project TEXT NOT NULL, ticket TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY (project, ticket));
      CREATE TABLE IF NOT EXISTS ticket_backfill_comments (identity TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE IF NOT EXISTS ci_branch_cleanup (identity TEXT PRIMARY KEY NOT NULL, repo TEXT NOT NULL, document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ci_export_scopes (repository TEXT COLLATE NOCASE NOT NULL, branch_prefix TEXT NOT NULL, PRIMARY KEY (repository, branch_prefix));
      INSERT OR IGNORE INTO selection VALUES (1, '{"revision":0}');
      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL REFERENCES jobs(id),
        type TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
    `);
  const columns = db.prepare('PRAGMA table_info(events)').all();
  if (!columns.some(column => column.name === 'details')) {
    db.exec("ALTER TABLE events ADD COLUMN details TEXT NOT NULL DEFAULT '{}'");
  }
  db.exec('COMMIT');
}
