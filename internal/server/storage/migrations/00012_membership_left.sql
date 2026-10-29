-- +goose Up
-- When a member left an account themselves, as opposed to an admin setting
-- their weight to 0: only that member may join it again.
ALTER TABLE memberships ADD COLUMN left_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE memberships DROP COLUMN left_at;
