-- Watcher DDL from the frozen 1.3.0 source (edd16d45).
    CREATE TABLE IF NOT EXISTS watch_events (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, project TEXT, goal TEXT,
      hold TEXT, body TEXT NOT NULL, replay_only INTEGER NOT NULL DEFAULT 0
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
    CREATE TABLE IF NOT EXISTS watch_reads (
      name TEXT REFERENCES watch_registrations(name) ON DELETE CASCADE,
      progress INTEGER NOT NULL, seq INTEGER NOT NULL REFERENCES watch_events(seq),
      lease TEXT NOT NULL, lease_until INTEGER NOT NULL, PRIMARY KEY(name,progress)
    );
CREATE INDEX IF NOT EXISTS watch_seen_seq ON watch_seen(seq);
