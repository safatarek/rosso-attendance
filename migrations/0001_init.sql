CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner','admin','staff')),
  powers TEXT NOT NULL DEFAULT '[]',
  tracked INTEGER NOT NULL DEFAULT 1,
  lang TEXT NOT NULL DEFAULT 'ar' CHECK (lang IN ('ar','en')),
  active INTEGER NOT NULL DEFAULT 1,
  username TEXT UNIQUE,
  password TEXT,
  consent_at INTEGER,
  last_kind TEXT,
  last_detail TEXT,
  last_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE join_codes (
  hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  expires_at INTEGER NOT NULL
);

-- kind 'phone' is the one installed app that tracks this person; 'web' is any browser.
CREATE TABLE logins (
  hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  kind TEXT NOT NULL CHECK (kind IN ('phone','web')),
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL
);
CREATE INDEX logins_person ON logins(person_id);

CREATE TABLE place (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, radius_m INTEGER NOT NULL
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value REAL NOT NULL);

-- One row per phone report. Deliberately no latitude or longitude: only how far from
-- the pin while inside, and nothing at all about where someone is outside.
CREATE TABLE signals (
  person_id TEXT NOT NULL REFERENCES people(id),
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('in','out','unsure','blocked')),
  detail TEXT,
  distance_m INTEGER, accuracy_m INTEGER, battery INTEGER,
  source TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, at, kind)
) WITHOUT ROWID;
CREATE INDEX signals_at ON signals(at);

-- Calculated from signals; never edited by hand.
CREATE TABLE shifts (
  person_id TEXT NOT NULL REFERENCES people(id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  open INTEGER NOT NULL,
  reason TEXT,
  heard_again_at INTEGER,
  PRIMARY KEY (person_id, start_at)
) WITHOUT ROWID;
CREATE INDEX shifts_end ON shifts(end_at);

CREATE TABLE adjustments (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  kind TEXT NOT NULL CHECK (kind IN ('add','remove')),
  from_at INTEGER NOT NULL, to_at INTEGER NOT NULL,
  reason TEXT NOT NULL,
  by_id TEXT NOT NULL, at INTEGER NOT NULL,
  batch TEXT NOT NULL,
  undone_by TEXT, undone_at INTEGER
);
CREATE INDEX adjustments_person ON adjustments(person_id, to_at);

CREATE TABLE audit (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, actor_id TEXT NOT NULL,
  action TEXT NOT NULL, target_id TEXT, detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_at ON audit(at);

CREATE TABLE attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, resets_at INTEGER NOT NULL);

-- Rosso's own Google Maps pin: Street 3, Industrial Area, New Cairo 3.
INSERT INTO place VALUES (1, 'Rosso Auto Service', 29.9714364, 31.4853452, 120);
