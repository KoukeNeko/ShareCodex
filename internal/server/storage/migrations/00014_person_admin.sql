-- +goose Up
-- The member who manages the others from the app: they can revoke anyone's
-- device and hand the role on. One at most, the earliest member to start.
ALTER TABLE persons ADD COLUMN admin BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX persons_one_admin ON persons ((true)) WHERE admin;
UPDATE persons SET admin = true WHERE id = (SELECT id FROM persons ORDER BY created_at, id LIMIT 1);

-- +goose Down
DROP INDEX persons_one_admin;
ALTER TABLE persons DROP COLUMN admin;
