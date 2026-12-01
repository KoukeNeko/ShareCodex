-- +goose Up
-- The speed a request was served at, "standard" or "fast" as Claude Code
-- logs it; empty for older clients and providers that log none.
ALTER TABLE usage_events ADD COLUMN speed TEXT NOT NULL DEFAULT '';
-- When a join link was made, so a member can tell their links apart.
ALTER TABLE invites ADD COLUMN created_at TIMESTAMPTZ;
CREATE INDEX usage_events_person_time ON usage_events (person_id, occurred_at);

-- +goose Down
DROP INDEX usage_events_person_time;
ALTER TABLE invites DROP COLUMN created_at;
ALTER TABLE usage_events DROP COLUMN speed;
