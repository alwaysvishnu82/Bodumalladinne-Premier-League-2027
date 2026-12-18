CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  username VARCHAR(60) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'captain')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS players (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  age SMALLINT,
  phone VARCHAR(20),
  village_area VARCHAR(120),
  batting_style VARCHAR(40),
  bowling_style VARCHAR(40),
  player_role VARCHAR(40) NOT NULL DEFAULT 'All-rounder',
  wicketkeeper BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  photo_url TEXT,
  created_by BIGINT NOT NULL REFERENCES users(id),
  updated_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  deleted_by BIGINT REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_players_active_name ON players (full_name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_players_created_by ON players (created_by);


-- A compact audit trail for admin deletion actions.
CREATE TABLE IF NOT EXISTS player_audit_log (
  id BIGSERIAL PRIMARY KEY,
  player_id BIGINT NOT NULL,
  action VARCHAR(20) NOT NULL CHECK (action IN ('DELETE')),
  actor_user_id BIGINT NOT NULL REFERENCES users(id),
  player_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- Teams are created and approved by the Super Admin.
CREATE TABLE IF NOT EXISTS teams (
  id BIGSERIAL PRIMARY KEY,
  team_name VARCHAR(100) NOT NULL UNIQUE,
  captain_user_id BIGINT UNIQUE REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One shared mini-auction configuration for this tournament.
CREATE TABLE IF NOT EXISTS auction_state (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id=1),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  current_player_id BIGINT REFERENCES players(id),
  purse_per_team INTEGER NOT NULL DEFAULT 1000 CHECK (purse_per_team > 0),
  squad_limit SMALLINT NOT NULL DEFAULT 15 CHECK (squad_limit > 0),
  bid_increment INTEGER NOT NULL DEFAULT 5 CHECK (bid_increment > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO auction_state(id) VALUES(1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS auction_bids (
  id BIGSERIAL PRIMARY KEY,
  player_id BIGINT NOT NULL REFERENCES players(id),
  team_id BIGINT NOT NULL REFERENCES teams(id),
  bid_amount INTEGER NOT NULL CHECK (bid_amount > 0),
  bidder_user_id BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auction_sales (
  id BIGSERIAL PRIMARY KEY,
  player_id BIGINT NOT NULL UNIQUE REFERENCES players(id),
  team_id BIGINT REFERENCES teams(id),
  final_price INTEGER,
  status VARCHAR(10) NOT NULL CHECK (status IN ('SOLD','UNSOLD')),
  settled_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((status='SOLD' AND team_id IS NOT NULL AND final_price IS NOT NULL) OR status='UNSOLD')
);

ALTER TABLE players ADD COLUMN IF NOT EXISTS photo_url TEXT;


-- Database-level safety net: no more than 100 active players.
CREATE OR REPLACE FUNCTION enforce_vpl_player_limit()
RETURNS TRIGGER AS $$
DECLARE active_count INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(73460260);
  SELECT COUNT(*) INTO active_count FROM players WHERE deleted_at IS NULL;
  IF active_count >= 100 THEN
    RAISE EXCEPTION 'The maximum of 100 active player registrations has been reached.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_vpl_player_limit ON players;
CREATE TRIGGER trg_vpl_player_limit
BEFORE INSERT ON players
FOR EACH ROW EXECUTE FUNCTION enforce_vpl_player_limit();
