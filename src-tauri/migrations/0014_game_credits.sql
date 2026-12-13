CREATE TABLE game_staff (
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    person_name TEXT NOT NULL,
    original_name TEXT,
    role TEXT NOT NULL,
    PRIMARY KEY(game_id, role, person_name)
);
CREATE INDEX game_staff_person ON game_staff(role, COALESCE(original_name, person_name), game_id);

CREATE TABLE game_cast (
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    character_name TEXT NOT NULL,
    cv_name TEXT NOT NULL,
    role_type TEXT NOT NULL,
    PRIMARY KEY(game_id, character_name, cv_name)
);
CREATE INDEX game_cast_voice ON game_cast(cv_name, game_id);

CREATE VIEW credit_people AS
    SELECT game_id, role AS kind, COALESCE(original_name, person_name) AS name FROM game_staff
    UNION ALL
    SELECT game_id, 'cv', cv_name FROM game_cast WHERE cv_name <> '';

CREATE TRIGGER clear_rebound_credits AFTER UPDATE OF vndb_id, bangumi_id ON games
WHEN OLD.vndb_id IS NOT NEW.vndb_id OR OLD.bangumi_id IS NOT NEW.bangumi_id
BEGIN
    DELETE FROM game_staff WHERE game_id = NEW.id;
    DELETE FROM game_cast WHERE game_id = NEW.id;
END;
