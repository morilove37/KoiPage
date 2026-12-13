DROP INDEX IF EXISTS idx_games_install_path;
CREATE UNIQUE INDEX IF NOT EXISTS idx_games_install_path
    ON games (install_path)
    WHERE install_path <> '';
