-- Neither table has a secondary index: D1 counts every index entry a write
-- changes as another row written, and the free plan allows 100,000 a day.

CREATE TABLE monitors (
  id              INTEGER PRIMARY KEY,
  name            TEXT    NOT NULL,
  url             TEXT    NOT NULL,
  interval_s      INTEGER NOT NULL DEFAULT 60,
  tags            TEXT    NOT NULL DEFAULT '[]',
  paused          INTEGER NOT NULL DEFAULT 0,
  status          TEXT    NOT NULL DEFAULT 'pending',
  fail_streak     INTEGER NOT NULL DEFAULT 0,
  first_fail_at   INTEGER,
  last_checked_at INTEGER,
  last_ms         INTEGER,
  last_error      TEXT,
  created_at      INTEGER NOT NULL
);

-- One row per monitor per clock hour. `hour` is the Unix second the hour starts.
-- `beats` is a JSON array of [second_in_hour, ok, ms] with a fourth element, the
-- reason, on a failed check. `ms` is null when there was no response.
CREATE TABLE check_hours (
  monitor_id INTEGER NOT NULL,
  hour       INTEGER NOT NULL,
  checks     INTEGER NOT NULL DEFAULT 0,
  up         INTEGER NOT NULL DEFAULT 0,
  timed      INTEGER NOT NULL DEFAULT 0,
  total_ms   INTEGER NOT NULL DEFAULT 0,
  beats      TEXT    NOT NULL DEFAULT '[]',
  PRIMARY KEY (monitor_id, hour)
) WITHOUT ROWID;
