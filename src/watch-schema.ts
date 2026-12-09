import type {DatabaseSync} from 'node:sqlite';
import {initializeSuperagentSchema} from './superagent-queue.ts';

export function initializeWatchSchema(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watch_events (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, project TEXT, goal TEXT,
      hold TEXT, body TEXT NOT NULL, replay_only INTEGER NOT NULL DEFAULT 0, owner_pickup_due INTEGER
    );
    CREATE INDEX IF NOT EXISTS watch_event_holds ON watch_events(hold);
    CREATE TABLE IF NOT EXISTS watch_seen (
      key TEXT PRIMARY KEY, seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS watch_checkpoint (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS watch_registrations (
      name TEXT PRIMARY KEY, token TEXT NOT NULL, document TEXT NOT NULL, created TEXT NOT NULL,
      cursor INTEGER NOT NULL, progress_cursor INTEGER NOT NULL,
      head INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0,
      lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS watch_acknowledged (
      name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq), PRIMARY KEY(name,seq)
    );
    CREATE TABLE IF NOT EXISTS watch_log (seq INTEGER PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS watch_log_state (id INTEGER PRIMARY KEY CHECK(id=1), size INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS watch_open_holds (
      key TEXT PRIMARY KEY, seq INTEGER NOT NULL REFERENCES watch_events(seq)
    );
    CREATE TABLE IF NOT EXISTS watch_pending_holds (
      name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq), PRIMARY KEY(name,seq)
    );
    CREATE TABLE IF NOT EXISTS watch_priority_reads (
      name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE, PRIMARY KEY(name,seq)
    );
    CREATE TABLE IF NOT EXISTS watch_reads (
      name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
      progress INTEGER NOT NULL, seq INTEGER NOT NULL REFERENCES watch_events(seq),
      lease TEXT NOT NULL, lease_until INTEGER NOT NULL, priority INTEGER, collapsed INTEGER, PRIMARY KEY(name,progress)
    );
    CREATE TABLE IF NOT EXISTS watch_goal_ending_reads (
      name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
      seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE, PRIMARY KEY(name,seq)
    );
    CREATE INDEX IF NOT EXISTS watch_goal_ending_read_seq ON watch_goal_ending_reads(seq);
    CREATE TABLE IF NOT EXISTS remote_writer_requests (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, ticket TEXT NOT NULL, attempt INTEGER NOT NULL,
      document TEXT NOT NULL, UNIQUE(ticket,attempt)
    );
  `);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='replay_only'").get())
    db.exec('ALTER TABLE watch_events ADD COLUMN replay_only INTEGER NOT NULL DEFAULT 0');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='owner_pickup_due'").get())
    db.exec('ALTER TABLE watch_events ADD COLUMN owner_pickup_due INTEGER');
  for(const column of ['priority','collapsed'])if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_reads') WHERE name=?").get(column))
    db.exec(`ALTER TABLE watch_reads ADD COLUMN ${column} INTEGER`);
  for(const column of ['outcome','hold_type','recipient'])if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name=?").get(column))
    db.exec(`ALTER TABLE watch_events ADD COLUMN ${column} TEXT`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_seen') WHERE name='seq'").get())
    db.exec('ALTER TABLE watch_seen ADD COLUMN seq INTEGER REFERENCES watch_events(seq) ON DELETE CASCADE');
  db.exec('CREATE INDEX IF NOT EXISTS watch_seen_seq ON watch_seen(seq)');
  db.exec(`
    CREATE INDEX IF NOT EXISTS watch_open_hold_seq ON watch_open_holds(seq);
    CREATE INDEX IF NOT EXISTS watch_event_kind_seq ON watch_events(kind,seq);
    CREATE INDEX IF NOT EXISTS watch_escalation_source ON watch_events(json_extract(body,'$.relatedEvent'))
      WHERE kind='escalation';
  `);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='owner_escalation'").get())
    db.exec(`ALTER TABLE watch_events ADD COLUMN owner_escalation TEXT;
      UPDATE watch_events AS hold SET owner_escalation=(
        SELECT e.id FROM watch_events e WHERE e.kind='escalation' AND e.replay_only=0
          AND json_extract(e.body,'$.relatedEvent')=hold.id ORDER BY e.seq LIMIT 1
      ) WHERE hold.owner_pickup_due IS NOT NULL;`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='acknowledged'").get())
    db.exec(`ALTER TABLE watch_events ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0;
      UPDATE watch_events SET acknowledged=1 WHERE seq IN (SELECT seq FROM watch_acknowledged);`);
  db.exec("INSERT OR IGNORE INTO watch_meta SELECT 'tail',coalesce(max(seq),0) FROM watch_events");
  db.exec(`UPDATE watch_registrations SET document=json_insert(document,'$.events[#]','escalation')
    WHERE 'needs-owner' IN (SELECT value FROM json_each(document,'$.events'))
      AND 'escalation' NOT IN (SELECT value FROM json_each(document,'$.events'))`);
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='banner_key'").get())
    db.exec('ALTER TABLE watch_events ADD COLUMN banner_key TEXT');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='occurred_at'").get())
    db.exec('ALTER TABLE watch_events ADD COLUMN occurred_at TEXT');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='observed_through'").get())
    db.exec('ALTER TABLE watch_events ADD COLUMN observed_through INTEGER');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_registrations') WHERE name='history_through'").get())
    db.exec('ALTER TABLE watch_registrations ADD COLUMN history_through INTEGER');
  db.exec("CREATE INDEX IF NOT EXISTS watch_banner_key ON watch_events(banner_key) WHERE kind='banner'");
  initializeSuperagentSchema(db);
}

export function initializeWatchDatabase(db:DatabaseSync,busyMs:number) {
  db.exec(`
    PRAGMA busy_timeout=${busyMs};
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
  `);
  db.exec('BEGIN IMMEDIATE');
  initializeWatchSchema(db);
  db.exec('COMMIT');
}
