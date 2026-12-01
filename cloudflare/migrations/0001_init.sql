-- The D1 schema of the Cloudflare server: the Go server's Postgres schema
-- after its migration 00014, in SQLite. Times are Unix milliseconds and
-- booleans 0 or 1.

CREATE TABLE persons (
    id           TEXT PRIMARY KEY,
    display_name TEXT NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    admin        INTEGER NOT NULL DEFAULT 0
);
-- One admin at most.
CREATE UNIQUE INDEX persons_one_admin ON persons (admin) WHERE admin = 1;

CREATE TABLE devices (
    id           TEXT PRIMARY KEY,
    person_id    TEXT NOT NULL REFERENCES persons (id),
    name         TEXT NOT NULL,
    platform     TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER,
    revoked_at   INTEGER
);

CREATE TABLE invites (
    code_hash  TEXT PRIMARY KEY,
    person_id  TEXT NOT NULL REFERENCES persons (id),
    expires_at INTEGER NOT NULL,
    used_at    INTEGER,
    device_id  TEXT REFERENCES devices (id),
    created_at INTEGER
);

CREATE TABLE accounts (
    id               TEXT PRIMARY KEY,
    provider         TEXT NOT NULL,
    ref_hash         TEXT NOT NULL,
    hint             TEXT NOT NULL,
    label            TEXT NOT NULL,
    plan_type        TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    plan_observed_at INTEGER,
    position         INTEGER,
    UNIQUE (provider, ref_hash)
);

CREATE TABLE memberships (
    account_id   TEXT NOT NULL REFERENCES accounts (id),
    person_id    TEXT NOT NULL REFERENCES persons (id),
    share_weight REAL NOT NULL DEFAULT 1 CHECK (share_weight >= 0),
    created_at   INTEGER NOT NULL,
    left_at      INTEGER,
    PRIMARY KEY (account_id, person_id)
);

CREATE TABLE observations (
    device_id   TEXT NOT NULL REFERENCES devices (id),
    account_id  TEXT NOT NULL REFERENCES accounts (id),
    observed_at INTEGER NOT NULL,
    source      TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (device_id, account_id, source, observed_at)
);
CREATE INDEX observations_time ON observations (observed_at);

CREATE TABLE quota_snapshots (
    account_id  TEXT NOT NULL REFERENCES accounts (id),
    device_id   TEXT NOT NULL REFERENCES devices (id),
    source      TEXT NOT NULL,
    observed_at INTEGER NOT NULL,
    -- JSON array of syncapi buckets.
    buckets     TEXT NOT NULL,
    plan_type   TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (account_id, device_id, source, observed_at)
);
CREATE INDEX quota_snapshots_account_time ON quota_snapshots (account_id, observed_at);

CREATE TABLE usage_events (
    dedupe_key        TEXT PRIMARY KEY,
    account_id        TEXT NOT NULL REFERENCES accounts (id),
    person_id         TEXT NOT NULL REFERENCES persons (id),
    device_id         TEXT NOT NULL REFERENCES devices (id),
    product           TEXT NOT NULL,
    originator        TEXT NOT NULL,
    session_id        TEXT NOT NULL,
    model             TEXT NOT NULL,
    occurred_at       INTEGER NOT NULL,
    input             INTEGER NOT NULL,
    cached_input      INTEGER NOT NULL,
    cache_write       INTEGER NOT NULL,
    output            INTEGER NOT NULL,
    reasoning_output  INTEGER NOT NULL,
    received_at       INTEGER NOT NULL,
    third_party       INTEGER NOT NULL DEFAULT 0,
    gateway           TEXT NOT NULL DEFAULT '',
    request_id        TEXT NOT NULL DEFAULT '',
    parent_request_id TEXT NOT NULL DEFAULT '',
    effort            TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL DEFAULT '',
    aggregated        INTEGER NOT NULL DEFAULT 0,
    speed             TEXT NOT NULL DEFAULT ''
);
CREATE INDEX usage_events_account_time ON usage_events (account_id, occurred_at);
CREATE INDEX usage_events_person_time ON usage_events (person_id, occurred_at);

CREATE TABLE limit_events (
    dedupe_key  TEXT PRIMARY KEY,
    account_id  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    person_id   TEXT NOT NULL REFERENCES persons (id),
    device_id   TEXT NOT NULL REFERENCES devices (id),
    provider    TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    observed_at INTEGER NOT NULL,
    session_id  TEXT NOT NULL DEFAULT '',
    request_id  TEXT NOT NULL DEFAULT '',
    kind        TEXT NOT NULL,
    source      TEXT NOT NULL DEFAULT '',
    evidence    TEXT NOT NULL DEFAULT '',
    http_status INTEGER NOT NULL DEFAULT 0,
    received_at INTEGER NOT NULL
);
CREATE INDEX limit_events_account_time ON limit_events (account_id, occurred_at);

CREATE TABLE plan_intervals (
    id           TEXT PRIMARY KEY,
    account_id   TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    plan_type    TEXT NOT NULL,
    effective_at INTEGER NOT NULL,
    ended_at     INTEGER,
    reason       TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL DEFAULT '',
    precision    TEXT NOT NULL DEFAULT 'confirmed',
    created_at   INTEGER NOT NULL,
    CHECK (ended_at IS NULL OR ended_at > effective_at)
);
CREATE INDEX plan_intervals_account_time ON plan_intervals (account_id, effective_at);

CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
