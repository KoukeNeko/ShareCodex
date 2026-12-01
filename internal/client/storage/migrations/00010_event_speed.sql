-- +goose Up
ALTER TABLE events ADD COLUMN speed TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE events DROP COLUMN speed;
