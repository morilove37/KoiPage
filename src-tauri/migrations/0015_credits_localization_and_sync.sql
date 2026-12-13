UPDATE game_staff
SET person_name = original_name
WHERE original_name IS NOT NULL
  AND TRIM(original_name) <> ''
  AND person_name <> original_name
  AND NOT EXISTS (
      SELECT 1 FROM game_staff s2
      WHERE s2.game_id = game_staff.game_id
        AND s2.role = game_staff.role
        AND s2.person_name = game_staff.original_name
  );

DROP VIEW IF EXISTS credit_people;
CREATE VIEW credit_people AS
    SELECT game_id, role AS kind, person_name AS name FROM game_staff
    UNION ALL
    SELECT game_id, 'cv', cv_name FROM game_cast WHERE cv_name <> '';
CREATE INDEX IF NOT EXISTS game_staff_person_name ON game_staff(role, person_name, game_id);

CREATE TABLE credit_name_cache (
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    zh_name TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY(source, kind, entity_id)
);

CREATE TABLE game_credits_sync (
    game_id INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    synced_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ok',
    error TEXT
);

DROP TRIGGER IF EXISTS clear_rebound_credits;
CREATE TRIGGER clear_rebound_credits AFTER UPDATE OF vndb_id, bangumi_id ON games
WHEN OLD.vndb_id IS NOT NEW.vndb_id OR OLD.bangumi_id IS NOT NEW.bangumi_id
BEGIN
    DELETE FROM game_staff WHERE game_id = NEW.id;
    DELETE FROM game_cast WHERE game_id = NEW.id;
    DELETE FROM game_credits_sync WHERE game_id = NEW.id;
END;
