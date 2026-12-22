import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import cors from "cors";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import multer from "multer";
import fs from "node:fs";
import { pool, initializeDatabase } from "./db.js";
import { authenticate, requireAdmin } from "./auth.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const MAX_PLAYERS = 100; // Maximum active registered players

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 24) {
  throw new Error("JWT_SECRET must be set to at least 24 characters.");
}
app.use(helmet({ contentSecurityPolicy: false }));
const allowedOrigins = (process.env.CORS_ORIGIN || "").split(",").map(v => v.trim()).filter(Boolean);
app.use(cors({ origin: allowedOrigins.length ? allowedOrigins : false }));
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Too many login attempts. Please wait 15 minutes and try again." } });
app.use(express.json({ limit: "200kb" }));
app.use(express.static(path.join(here, "../public")));
// Player photos are stored locally in public/uploads.
// For persistent production storage on Railway, mount a Volume at this location.
const uploadDir = path.join(here, "../public/uploads");
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const extension = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp"
    }[file.mimetype];

    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${extension}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      return cb(new Error("Photo must be JPG, PNG or WEBP."));
    }
    cb(null, true);
  }
});

const clean = (v, max=120) => String(v ?? "").trim().slice(0, max);
const playerFields = (b) => ({
  full_name: clean(b.full_name,120),
  age: b.age === "" || b.age == null ? null : Number(b.age),
  phone: clean(b.phone,20) || null,
  village_area: clean(b.village_area,120) || null,
  batting_style: clean(b.batting_style,40) || null,
  bowling_style: clean(b.bowling_style,40) || null,
  player_role: clean(b.player_role,40) || "All-rounder",
  wicketkeeper: Boolean(b.wicketkeeper),
  notes: clean(b.notes,1000) || null,
  photo_url: clean(b.photo_url,500) || null
});
function validatePlayer(p) {
  if (!p.full_name) return "Player name is required.";
  if (p.age !== null && (!Number.isInteger(p.age) || p.age < 5 || p.age > 100)) return "Enter a valid age.";
  if (!["Batsman","Bowler","All-rounder","Wicketkeeper"].includes(p.player_role)) return "Select a valid player role.";
  return null;
}

async function seedAdmin() {
  const username = clean(process.env.ADMIN_USERNAME || "admin",60).toLowerCase();
  const existing = await pool.query("SELECT id FROM users WHERE username=$1", [username]);
  if (!existing.rowCount) {
    const password = process.env.ADMIN_PASSWORD;
    if (!password || password.length < 12) throw new Error("Set ADMIN_PASSWORD (at least 12 characters) in .env.");
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      "INSERT INTO users(full_name,username,password_hash,role) VALUES($1,$2,$3,'admin')",
      [clean(process.env.ADMIN_NAME || "VPL Super Admin"), username, hash]
    );
    console.log(`Initial admin created: ${username}`);
  }
}

app.get("/api/health", async (_req,res) => {
  try { await pool.query("SELECT 1"); res.json({ status:"ok", app:"VPL Player Management" }); }
  catch { res.status(503).json({ status:"database unavailable" }); }
});

app.post("/api/auth/login", loginLimiter, async (req,res) => {
  const username = clean(req.body.username,60).toLowerCase();
  const password = String(req.body.password || "");
  const result = await pool.query("SELECT id,full_name,username,password_hash,role,active FROM users WHERE username=$1", [username]);
  const user = result.rows[0];
  if (!user || !user.active || !(await bcrypt.compare(password,user.password_hash))) {
    return res.status(401).json({ error:"Invalid username or password." });
  }
  const token = jwt.sign({ id:user.id, name:user.full_name, username:user.username, role:user.role }, process.env.JWT_SECRET, { expiresIn:"12h" });
  res.json({ token, user:{ id:user.id, name:user.full_name, username:user.username, role:user.role } });
});

app.get("/api/me", authenticate, (req,res) => res.json({ user:req.user }));

app.post("/api/users", authenticate, requireAdmin, async (req,res) => {
  const name = clean(req.body.full_name);
  const username = clean(req.body.username,60).toLowerCase();
  const password = String(req.body.password || "");
  const role = req.body.role === "admin" ? "admin" : "captain";
  if (!name || !/^[a-z0-9._-]{3,60}$/.test(username)) return res.status(400).json({ error:"Enter a name and username (3–60 letters, numbers, dot, dash or underscore)." });
  if (password.length < 10) return res.status(400).json({ error:"Password must be at least 10 characters." });
  try {
    const hash = await bcrypt.hash(password,12);
    const r = await pool.query("INSERT INTO users(full_name,username,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,full_name,username,role,active,created_at", [name,username,hash,role]);
    res.status(201).json({ user:r.rows[0] });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error:"That username already exists." });
    throw e;
  }
});

app.get("/api/users", authenticate, requireAdmin, async (_req,res) => {
  const r = await pool.query("SELECT id,full_name,username,role,active,created_at FROM users ORDER BY created_at DESC");
  res.json({ users:r.rows });
});
app.patch("/api/users/:id/active", authenticate, requireAdmin, async (req,res) => {
  const active = Boolean(req.body.active);
  if (Number(req.params.id) === req.user.id && !active) return res.status(400).json({ error:"You cannot deactivate your own account." });
  const r = await pool.query("UPDATE users SET active=$1 WHERE id=$2 RETURNING id,full_name,username,role,active", [active,req.params.id]);
  if (!r.rowCount) return res.status(404).json({ error:"User not found." });
  res.json({ user:r.rows[0] });
});

app.get("/api/players", authenticate, async (req,res) => {
  const q = `%${clean(req.query.q,100)}%`;
  const r = await pool.query(`
    SELECT p.id,p.full_name,p.age,p.phone,p.village_area,p.batting_style,p.bowling_style,
      p.player_role,p.wicketkeeper,p.notes,p.photo_url,p.created_at,p.updated_at,
      u.full_name AS added_by,u.username AS added_by_username,
      CASE WHEN p.created_by=$2 THEN TRUE ELSE FALSE END AS can_edit
    FROM players p JOIN users u ON u.id=p.created_by
    WHERE p.deleted_at IS NULL AND ($1='%%' OR p.full_name ILIKE $1 OR COALESCE(p.village_area,'') ILIKE $1)
    ORDER BY p.created_at DESC`, [q,req.user.id]);
  res.json({ players:r.rows, maxPlayers:MAX_PLAYERS, participation:"limited" });
});

app.post("/api/players", authenticate, upload.single("photo"), async (req,res) => {
  const p = playerFields({
    ...req.body,
    photo_url: req.file ? `/uploads/${req.file.filename}` : req.body.photo_url
  });
  const error = validatePlayer(p);
  if (error) return res.status(400).json({ error });
  // Serialize registrations around the capacity check so simultaneous captains
  // cannot exceed the 100-player limit.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [73460260]);
    const count = await client.query("SELECT COUNT(*)::int AS count FROM players WHERE deleted_at IS NULL");
    if (count.rows[0].count >= MAX_PLAYERS) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error:"The maximum of 100 active player registrations has been reached." });
    }
    const r = await client.query(`
      INSERT INTO players(full_name,age,phone,village_area,batting_style,bowling_style,player_role,wicketkeeper,notes,photo_url,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      RETURNING *`,
      [p.full_name,p.age,p.phone,p.village_area,p.batting_style,p.bowling_style,p.player_role,p.wicketkeeper,p.notes,p.photo_url,req.user.id]);
    await client.query("COMMIT");
    res.status(201).json({ player:r.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
});

app.put("/api/players/:id", authenticate, upload.single("photo"), async (req,res) => {
  const p = playerFields(req.body);
  const error = validatePlayer(p);
  if (error) return res.status(400).json({ error });

  // Keep the existing photo when no replacement image is uploaded.
  // A newly uploaded image is saved under /uploads/.
  const photoUrl = req.file
    ? `/uploads/${req.file.filename}`
    : (req.body.photo_url ? clean(req.body.photo_url, 500) : null);

  const r = await pool.query(`
    UPDATE players SET full_name=$1,age=$2,phone=$3,village_area=$4,batting_style=$5,
      bowling_style=$6,player_role=$7,wicketkeeper=$8,notes=$9,
      photo_url=COALESCE($10,photo_url),updated_by=$11,updated_at=NOW()
    WHERE id=$12 AND deleted_at IS NULL AND (created_by=$11 OR $13='admin')
    RETURNING *`,
    [p.full_name,p.age,p.phone,p.village_area,p.batting_style,p.bowling_style,p.player_role,p.wicketkeeper,p.notes,photoUrl,req.user.id,req.params.id,req.user.role]);
  if (!r.rowCount) return res.status(404).json({ error:"Player not found or you do not have permission to edit this record." });
  res.json({ player:r.rows[0] });
});

app.delete("/api/players/:id", authenticate, requireAdmin, async (req,res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query("SELECT * FROM players WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", [req.params.id]);
    if (!found.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({ error:"Player not found." }); }
    const player = found.rows[0];
    await client.query("UPDATE players SET deleted_at=NOW(),deleted_by=$1 WHERE id=$2", [req.user.id,req.params.id]);
    await client.query("INSERT INTO player_audit_log(player_id,action,actor_user_id,player_snapshot) VALUES($1,'DELETE',$2,$3::jsonb)", [player.id,req.user.id,JSON.stringify(player)]);
    await client.query("COMMIT");
    res.json({ deleted:{ id:player.id, full_name:player.full_name } });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally { client.release(); }
});

app.get("/api/audit", authenticate, requireAdmin, async (_req,res) => {
  const r = await pool.query(`
    SELECT a.id,a.player_id,a.action,a.player_snapshot,a.created_at,
      u.full_name AS performed_by
    FROM player_audit_log a JOIN users u ON u.id=a.actor_user_id
    ORDER BY a.created_at DESC LIMIT 200`);
  res.json({ events:r.rows });
});


// ---------------- TEAM MANAGEMENT ----------------
// Return only active captain accounts that have not already been assigned.
// This dedicated endpoint keeps the team setup dropdown independent from the
// general user-account list and avoids stale/incorrect client-side filtering.
app.get("/api/teams/available-captains", authenticate, requireAdmin, async (_req,res) => {
  const r = await pool.query(`
    SELECT u.id,u.full_name,u.username
    FROM users u
    WHERE u.role='captain' AND u.active=TRUE
      AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.captain_user_id=u.id)
    ORDER BY u.full_name,u.username`);
  res.set("Cache-Control", "no-store");
  res.json({ captains:r.rows });
});

app.get("/api/teams", authenticate, async (req,res) => {
  const r = await pool.query(`
    SELECT t.id,t.team_name,t.logo_url,t.captain_user_id,u.full_name AS captain_name,u.username AS captain_username,
      COALESCE((SELECT COUNT(*)::int FROM auction_sales s WHERE s.team_id=t.id AND s.status='SOLD'),0) AS squad_count
    FROM teams t LEFT JOIN users u ON u.id=t.captain_user_id ORDER BY t.id`);
  const mine = req.user.role === "captain" ? r.rows.find(t => Number(t.captain_user_id) === Number(req.user.id)) || null : null;
  res.json({ teams:r.rows, myTeam:mine });
});

app.post("/api/teams", authenticate, requireAdmin, async (req,res) => {
  const name = clean(req.body.team_name,100);
  const captainId = Number(req.body.captain_user_id);
  if (!name || !Number.isInteger(captainId) || captainId < 1) return res.status(400).json({error:"Team name and captain are required."});
  try {
    const r = await pool.query(`
      INSERT INTO teams(team_name,captain_user_id)
      SELECT $1,id FROM users WHERE id=$2 AND role='captain' AND active=TRUE
      RETURNING id,team_name,captain_user_id`, [name,captainId]);
    if (!r.rowCount) return res.status(400).json({error:"Choose an active captain account."});
    res.status(201).json({team:r.rows[0]});
  } catch(e) {
    if (e.code === "23505") return res.status(409).json({error:"That team name or captain assignment already exists."});
    throw e;
  }
});

app.post("/api/teams/:id/logo", authenticate, requireAdmin, upload.single("logo"), async (req,res) => {
  if (!req.file) return res.status(400).json({error:"Choose a JPG, PNG or WEBP logo (maximum 3 MB)."});
  const teamId = Number(req.params.id);
  if (!Number.isInteger(teamId) || teamId < 1) return res.status(400).json({error:"Invalid team ID."});
  const logoUrl = `/uploads/${req.file.filename}`;
  const r = await pool.query("UPDATE teams SET logo_url=$1 WHERE id=$2 RETURNING id,team_name,logo_url", [logoUrl,teamId]);
  if (!r.rowCount) {
    fs.unlink(path.join(uploadDir, req.file.filename), () => {});
    return res.status(404).json({error:"Team not found."});
  }
  res.json({team:r.rows[0]});
});

app.put("/api/teams/:id", authenticate, requireAdmin, async (req,res) => {
  const name = clean(req.body.team_name,100);
  const captainId = Number(req.body.captain_user_id);
  if (!name || !Number.isInteger(captainId) || captainId < 1) return res.status(400).json({error:"Team name and captain are required."});
  try {
    const r = await pool.query(`
      UPDATE teams t SET team_name=$1,captain_user_id=u.id
      FROM users u WHERE t.id=$2 AND u.id=$3 AND u.role='captain' AND u.active=TRUE
      RETURNING t.id,t.team_name,t.captain_user_id`, [name,req.params.id,captainId]);
    if (!r.rowCount) return res.status(404).json({error:"Team or active captain not found."});
    res.json({team:r.rows[0]});
  } catch(e) {
    if (e.code === "23505") return res.status(409).json({error:"Team name or captain is already assigned."});
    throw e;
  }
});


// Additive auction-upgrade tables. Existing users, players, teams and auction records are untouched.
async function initializeAuctionUpgrade() {
  await pool.query(`
    ALTER TABLE teams ADD COLUMN IF NOT EXISTS logo_url TEXT;
    CREATE TABLE IF NOT EXISTS vpl_auction_meta (
      id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id=1),
      current_round INTEGER NOT NULL DEFAULT 1,
      current_bucket INTEGER NOT NULL DEFAULT 1,
      prepared BOOLEAN NOT NULL DEFAULT FALSE,
      auction_status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
      completed_at TIMESTAMPTZ,
      purse_upgrade_applied BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vpl_auction_meta ADD COLUMN IF NOT EXISTS auction_status TEXT NOT NULL DEFAULT 'IN_PROGRESS';
    ALTER TABLE vpl_auction_meta ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE vpl_auction_meta ADD COLUMN IF NOT EXISTS purse_upgrade_applied BOOLEAN NOT NULL DEFAULT FALSE;
    INSERT INTO vpl_auction_meta(id) VALUES(1) ON CONFLICT(id) DO NOTHING;
    CREATE TABLE IF NOT EXISTS vpl_auction_draw (
      id BIGSERIAL PRIMARY KEY, round_no INTEGER NOT NULL, bucket_no SMALLINT NOT NULL,
      player_id BIGINT NOT NULL REFERENCES players(id), picked BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(round_no,player_id)
    );
    CREATE INDEX IF NOT EXISTS idx_vpl_auction_draw_round_bucket ON vpl_auction_draw(round_no,bucket_no,picked);
  `);
  // One-time purse correction requested by the admin: set the total purse to
  // 130,000 points per team. The marker prevents this migration from overwriting
  // any future purse setting after the first successful startup.
  const purseClient = await pool.connect();
  try {
    await purseClient.query('BEGIN');
    const meta = await purseClient.query(
      'SELECT purse_upgrade_applied FROM vpl_auction_meta WHERE id=1 FOR UPDATE'
    );
    if (meta.rows[0] && !meta.rows[0].purse_upgrade_applied) {
      await purseClient.query(
        'UPDATE auction_state SET purse_per_team=130000,updated_at=NOW() WHERE id=1'
      );
      await purseClient.query(
        'UPDATE vpl_auction_meta SET purse_upgrade_applied=TRUE,updated_at=NOW() WHERE id=1'
      );
    }
    await purseClient.query('COMMIT');
  } catch (err) {
    await purseClient.query('ROLLBACK');
    throw err;
  } finally {
    purseClient.release();
  }
  // One-time compatibility migration: upgrade the previous default (15)
  // to 20 without changing any other custom squad limit or auction records.
  await pool.query(`UPDATE auction_state SET squad_limit=20,updated_at=NOW()
    WHERE id=1 AND squad_limit=15`);
}

// Public, read-only live auction feed. Intentionally unauthenticated so anyone
// can watch from the login screen; it never returns usernames, bidder names,
// account data, or any write capability.
app.get("/api/public/live", async (_req,res) => {
  res.set({"Cache-Control":"no-store, no-cache, must-revalidate, proxy-revalidate", "Pragma":"no-cache", "Expires":"0"});
  const [state,teams,recentBids,latestResult,meta,results,squads] = await Promise.all([
    pool.query(`SELECT a.is_active,a.current_player_id,a.purse_per_team,a.squad_limit,a.bid_increment,
      a.updated_at,p.full_name AS player_name,p.player_role,p.village_area,p.photo_url
      FROM auction_state a LEFT JOIN players p ON p.id=a.current_player_id WHERE a.id=1`),
    pool.query(`SELECT t.id,t.team_name,t.logo_url,u.full_name AS captain_name,
      (SELECT p.photo_url FROM players p WHERE p.deleted_at IS NULL AND LOWER(TRIM(p.full_name))=LOWER(TRIM(u.full_name)) AND COALESCE(p.photo_url,'')<>'' ORDER BY p.id DESC LIMIT 1) AS captain_photo_url,
      COALESCE((SELECT SUM(s.final_price) FROM auction_sales s WHERE s.team_id=t.id AND s.status='SOLD'),0)::int AS spent,
      COALESCE((SELECT COUNT(*) FROM auction_sales s WHERE s.team_id=t.id AND s.status='SOLD'),0)::int AS squad_count
      FROM teams t LEFT JOIN users u ON u.id=t.captain_user_id ORDER BY t.id`),
    pool.query(`SELECT t.team_name,b.bid_amount,b.created_at
      FROM auction_bids b JOIN teams t ON t.id=b.team_id
      JOIN auction_state a ON a.id=1 AND b.player_id=a.current_player_id
      ORDER BY b.bid_amount DESC,b.created_at ASC LIMIT 8`),
    pool.query(`SELECT p.full_name AS player_name,s.status,s.final_price,t.team_name,s.created_at
      FROM auction_sales s JOIN players p ON p.id=s.player_id LEFT JOIN teams t ON t.id=s.team_id
      ORDER BY s.created_at DESC LIMIT 1`),
    pool.query(`SELECT current_round,current_bucket FROM vpl_auction_meta WHERE id=1`),
    pool.query(`SELECT p.full_name AS player_name,s.status,s.final_price,t.team_name FROM auction_sales s JOIN players p ON p.id=s.player_id LEFT JOIN teams t ON t.id=s.team_id ORDER BY s.created_at DESC`),
    pool.query(`SELECT s.team_id,p.full_name AS player_name,p.player_role,p.village_area,p.photo_url,s.final_price
      FROM auction_sales s JOIN players p ON p.id=s.player_id
      WHERE s.status='SOLD' AND s.team_id IS NOT NULL AND p.deleted_at IS NULL
      ORDER BY s.team_id, p.player_role, p.full_name`)
  ]);
  const a=state.rows[0] || null;
  const highest=recentBids.rows[0] || null;
  res.json({state:a,teams:teams.rows.map(t=>({...t,squad:squads.rows.filter(p=>Number(p.team_id)===Number(t.id))})),recentBids:recentBids.rows,highestBid:highest,latestResult:latestResult.rows[0]||null,round:meta.rows[0]||{current_round:1,current_bucket:1},results:results.rows,serverTime:new Date().toISOString()});
});

// ---------------- MINI AUCTION ----------------
app.get("/api/auction", authenticate, async (req,res) => {
  const [state,teams,sales,players,meta,manualSalePlayers] = await Promise.all([
    pool.query(`SELECT a.*,p.full_name AS player_name,p.player_role,p.village_area,p.photo_url
      FROM auction_state a LEFT JOIN players p ON p.id=a.current_player_id WHERE a.id=1`),
    pool.query(`SELECT t.id,t.team_name,t.logo_url,t.captain_user_id,u.full_name AS captain_name,
      COALESCE((SELECT SUM(s.final_price) FROM auction_sales s WHERE s.team_id=t.id AND s.status='SOLD'),0)::int AS spent,
      COALESCE((SELECT COUNT(*) FROM auction_sales s WHERE s.team_id=t.id AND s.status='SOLD'),0)::int AS squad_count
      FROM teams t LEFT JOIN users u ON u.id=t.captain_user_id ORDER BY t.id`),
    pool.query(`SELECT s.id,s.player_id,p.full_name AS player_name,p.player_role,p.village_area,s.team_id,t.team_name,s.final_price,s.status,s.created_at
      FROM auction_sales s JOIN players p ON p.id=s.player_id LEFT JOIN teams t ON t.id=s.team_id ORDER BY s.created_at DESC`),
    pool.query(`SELECT p.id,p.full_name,p.player_role,p.village_area,p.photo_url FROM players p
      WHERE p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM auction_sales s WHERE s.player_id=p.id)
      ORDER BY p.full_name`),
    pool.query(`SELECT current_round,current_bucket,prepared,auction_status,completed_at FROM vpl_auction_meta WHERE id=1`),
    // Include both never-auctioned players and players explicitly marked UNSOLD.
    // The normal availablePlayers list intentionally excludes all settled records.
    pool.query(`SELECT p.id,p.full_name,p.player_role,p.village_area,s.status AS previous_status
      FROM players p LEFT JOIN auction_sales s ON s.player_id=p.id
      WHERE p.deleted_at IS NULL AND (s.player_id IS NULL OR s.status='UNSOLD')
      ORDER BY CASE WHEN s.status='UNSOLD' THEN 0 ELSE 1 END,p.full_name`)
  ]);
  const current = state.rows[0];
  let highest = null;
  if (current?.current_player_id) {
    const b = await pool.query(`SELECT b.bid_amount,b.team_id,t.team_name,u.full_name AS bidder_name
      FROM auction_bids b JOIN teams t ON t.id=b.team_id JOIN users u ON u.id=b.bidder_user_id
      WHERE b.player_id=$1 ORDER BY b.bid_amount DESC,b.created_at ASC LIMIT 1`, [current.current_player_id]);
    highest = b.rows[0] || null;
  }
  const myTeam = req.user.role === "captain" ? teams.rows.find(t=>Number(t.captain_user_id)===Number(req.user.id)) || null : null;
  res.json({state:current,teams:teams.rows,sales:sales.rows,availablePlayers:players.rows,manualSalePlayers:manualSalePlayers.rows,highestBid:highest,myTeam,round:meta.rows[0]||{current_round:1,current_bucket:1,prepared:false}});
});

// Admin prepares a balanced random draw: four buckets differ by at most one player.
app.post("/api/auction/prepare", authenticate, requireAdmin, async (_req,res) => {
  const client=await pool.connect();
  try { await client.query("BEGIN");
    const st=await client.query("SELECT is_active FROM auction_state WHERE id=1 FOR UPDATE");
    if(st.rows[0]?.is_active){await client.query("ROLLBACK");return res.status(409).json({error:"Pause bidding before preparing the player draw."});}
    const existing=await client.query("SELECT prepared FROM vpl_auction_meta WHERE id=1");
    if(existing.rows[0]?.prepared){await client.query("ROLLBACK");return res.status(409).json({error:"Player buckets are already prepared. Use Next Player or start an unsold round."});}
    const ps=await client.query(`SELECT p.id FROM players p WHERE p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM auction_sales s WHERE s.player_id=p.id) ORDER BY RANDOM()`);
    if(!ps.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"No eligible registered players are available."});}
    for(let i=0;i<ps.rows.length;i++) await client.query("INSERT INTO vpl_auction_draw(round_no,bucket_no,player_id) VALUES(1,$1,$2) ON CONFLICT DO NOTHING",[(i%4)+1,ps.rows[i].id]);
    await client.query("UPDATE vpl_auction_meta SET current_round=1,current_bucket=1,prepared=TRUE,auction_status='IN_PROGRESS',completed_at=NULL,updated_at=NOW() WHERE id=1");
    await client.query("COMMIT");res.json({ok:true,players:ps.rowCount,buckets:4});
  } catch(e){await client.query("ROLLBACK");throw e;} finally{client.release();}
});

// Admin chooses when to reveal the next randomly drawn player. Bidding stays paused.
app.post("/api/auction/next-player", authenticate, requireAdmin, async (_req,res)=>{
 const client=await pool.connect();try{await client.query("BEGIN");
  const a=await client.query("SELECT is_active FROM auction_state WHERE id=1 FOR UPDATE");
  if(a.rows[0]?.is_active){await client.query("ROLLBACK");return res.status(409).json({error:"Pause bidding before selecting the next player."});}
  const m=(await client.query("SELECT * FROM vpl_auction_meta WHERE id=1 FOR UPDATE")).rows[0];
  if(!m?.prepared){await client.query("ROLLBACK");return res.status(400).json({error:"Prepare the random player buckets first."});}
  const currentId=(await client.query("SELECT current_player_id FROM auction_state WHERE id=1")).rows[0]?.current_player_id;
  if(currentId){
    const settled=await client.query("SELECT 1 FROM auction_sales WHERE player_id=$1",[currentId]);
    if(!settled.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Settle the current player as SOLD or UNSOLD before selecting the next player."});}
  }
  let picked=null, bucket=m.current_bucket;
  for(let tries=0;tries<4&&!picked;tries++){
   const q=await client.query(`SELECT d.player_id FROM vpl_auction_draw d JOIN players p ON p.id=d.player_id WHERE d.round_no=$1 AND d.bucket_no=$2 AND d.picked=FALSE AND p.deleted_at IS NULL ORDER BY RANDOM() LIMIT 1`,[m.current_round,bucket]);
   if(q.rowCount){picked=q.rows[0].player_id;await client.query("UPDATE vpl_auction_draw SET picked=TRUE WHERE round_no=$1 AND player_id=$2",[m.current_round,picked]);}
   else bucket=bucket%4+1;
  }
  if(!picked){await client.query("ROLLBACK");return res.status(404).json({error:"No more players remain in this round. Start the next unsold round if needed."});}
  await client.query("UPDATE vpl_auction_meta SET current_bucket=$1,updated_at=NOW() WHERE id=1",[bucket]);
  await client.query("DELETE FROM auction_bids WHERE player_id=$1",[picked]);
  await client.query("UPDATE auction_state SET current_player_id=$1,is_active=FALSE,updated_at=NOW() WHERE id=1",[picked]);
  await client.query("COMMIT");res.json({ok:true,player_id:picked,round:m.current_round,bucket});
 }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
});

app.post("/api/auction/next-round", authenticate, requireAdmin, async (_req,res)=>{
 const client=await pool.connect();try{await client.query("BEGIN");
  const a=await client.query("SELECT is_active FROM auction_state WHERE id=1 FOR UPDATE");
  if(a.rows[0]?.is_active){await client.query("ROLLBACK");return res.status(409).json({error:"Pause bidding before starting another round."});}
  const m=(await client.query("SELECT * FROM vpl_auction_meta WHERE id=1 FOR UPDATE")).rows[0];
  const round=(m?.current_round||1)+1;
  const ps=await client.query(`SELECT p.id FROM players p JOIN auction_sales s ON s.player_id=p.id AND s.status='UNSOLD' WHERE p.deleted_at IS NULL ORDER BY RANDOM()`);
  if(!ps.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"There are no unsold players for another round."});}
  await client.query("DELETE FROM auction_bids WHERE player_id IN (SELECT player_id FROM auction_sales WHERE status='UNSOLD')");
  for(let i=0;i<ps.rows.length;i++) await client.query("INSERT INTO vpl_auction_draw(round_no,bucket_no,player_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[round,(i%4)+1,ps.rows[i].id]);
  await client.query("UPDATE vpl_auction_meta SET current_round=$1,current_bucket=1,prepared=TRUE,auction_status='IN_PROGRESS',completed_at=NULL,updated_at=NOW() WHERE id=1",[round]);
  await client.query("UPDATE auction_state SET current_player_id=NULL,is_active=FALSE,updated_at=NOW() WHERE id=1");
  await client.query("COMMIT");res.json({ok:true,round,players:ps.rowCount});
 }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
});

// Admin can open an additional auction round for players registered after earlier draws.
// Only players with no auction result and no prior draw are included; existing squads/sales remain untouched.
app.post("/api/auction/late-registration-round", authenticate, requireAdmin, async (_req,res)=>{
 const client=await pool.connect();try{await client.query("BEGIN");
  const a=await client.query("SELECT is_active,current_player_id FROM auction_state WHERE id=1 FOR UPDATE");
  if(a.rows[0]?.is_active){await client.query("ROLLBACK");return res.status(409).json({error:"Pause bidding before preparing a late-registration round."});}
  if(a.rows[0]?.current_player_id){const settled=await client.query("SELECT 1 FROM auction_sales WHERE player_id=$1",[a.rows[0].current_player_id]);if(!settled.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"Settle the current player as SOLD or UNSOLD first."});}}
  const m=(await client.query("SELECT * FROM vpl_auction_meta WHERE id=1 FOR UPDATE")).rows[0];
  const ps=await client.query(`SELECT p.id FROM players p
    WHERE p.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM auction_sales s WHERE s.player_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM vpl_auction_draw d WHERE d.player_id=p.id)
    ORDER BY p.created_at ASC,p.id ASC`);
  if(!ps.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"No newly registered players are waiting for auction."});}
  const round=(m?.current_round||1)+1;
  for(let i=0;i<ps.rows.length;i++) await client.query("INSERT INTO vpl_auction_draw(round_no,bucket_no,player_id) VALUES($1,$2,$3)",[round,(i%4)+1,ps.rows[i].id]);
  await client.query("UPDATE vpl_auction_meta SET current_round=$1,current_bucket=1,prepared=TRUE,auction_status='IN_PROGRESS',completed_at=NULL,updated_at=NOW() WHERE id=1",[round]);
  await client.query("UPDATE auction_state SET current_player_id=NULL,is_active=FALSE,updated_at=NOW() WHERE id=1");
  await client.query("COMMIT");res.json({ok:true,round,players:ps.rowCount});
 }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
});

app.put("/api/auction/settings", authenticate, requireAdmin, async (req,res) => {
  const purse = Number(req.body.purse_per_team), limit = Number(req.body.squad_limit), increment = Number(req.body.bid_increment);
  if (![purse,limit,increment].every(Number.isInteger) || purse<1 || limit<1 || limit>20 || increment<1) return res.status(400).json({error:"Squad size must be between 1 and 20. Enter valid purse and bid increment values."});
  const r = await pool.query(`UPDATE auction_state SET purse_per_team=$1,squad_limit=$2,bid_increment=$3,updated_at=NOW() WHERE id=1 RETURNING *`,[purse,limit,increment]);
  res.json({state:r.rows[0]});
});

app.post("/api/auction/current-player", authenticate, requireAdmin, async (req,res) => {
  const playerId = Number(req.body.player_id);
  if (!Number.isInteger(playerId) || playerId<1) return res.status(400).json({error:"Choose a player."});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const a = await client.query("SELECT * FROM auction_state WHERE id=1 FOR UPDATE");
    if (a.rows[0].is_active) { await client.query("ROLLBACK"); return res.status(409).json({error:"Pause the auction before changing the player."}); }
    const p = await client.query(`SELECT id FROM players WHERE id=$1 AND deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM auction_sales WHERE player_id=$1)`,[playerId]);
    if (!p.rowCount) { await client.query("ROLLBACK"); return res.status(404).json({error:"Player is unavailable or already auctioned."}); }
    await client.query("DELETE FROM auction_bids WHERE player_id=$1",[playerId]);
    await client.query("UPDATE auction_state SET current_player_id=$1,updated_at=NOW() WHERE id=1",[playerId]);
    await client.query("COMMIT");
    res.json({ok:true});
  } catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
});

app.post("/api/auction/start", authenticate, requireAdmin, async (_req,res) => {
  const c = await pool.query("SELECT COUNT(*)::int AS n FROM teams");
  if (c.rows[0].n !== 4) return res.status(400).json({error:"Create exactly four teams and assign their captains before starting the mini auction."});
  const r = await pool.query("UPDATE auction_state SET is_active=TRUE,updated_at=NOW() WHERE id=1 AND current_player_id IS NOT NULL RETURNING *");
  if (!r.rowCount) return res.status(400).json({error:"Select the current player before starting bidding."});
  res.json({state:r.rows[0]});
});
app.post("/api/auction/pause", authenticate, requireAdmin, async (_req,res) => {
  await pool.query("UPDATE auction_state SET is_active=FALSE,updated_at=NOW() WHERE id=1");
  res.json({ok:true});
});

app.post("/api/auction/bid", authenticate, async (req,res) => {
  if (req.user.role !== "captain") return res.status(403).json({error:"Only assigned team captains can bid."});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const a = await client.query("SELECT * FROM auction_state WHERE id=1 FOR UPDATE");
    const state = a.rows[0];
    if (!state.is_active || !state.current_player_id) { await client.query("ROLLBACK"); return res.status(409).json({error:"Auction is not accepting bids."}); }
    const t = await client.query("SELECT * FROM teams WHERE captain_user_id=$1",[req.user.id]);
    if (!t.rowCount) { await client.query("ROLLBACK"); return res.status(403).json({error:"Your login is not assigned to a team."}); }
    const team = t.rows[0];
    const sold = await client.query("SELECT 1 FROM auction_sales WHERE player_id=$1 AND status='SOLD'",[state.current_player_id]);
    if (sold.rowCount) { await client.query("ROLLBACK"); return res.status(409).json({error:"This player has already been sold."}); }
    const last = await client.query("SELECT MAX(bid_amount)::int AS high FROM auction_bids WHERE player_id=$1",[state.current_player_id]);
    const currentHigh = last.rows[0].high || 0;
    // A captain who already holds the highest bid must not be able to
    // raise their own offer. Only another team may place the next bid.
    if (currentHigh > 0) {
      const leader = await client.query(`SELECT team_id FROM auction_bids
        WHERE player_id=$1 ORDER BY bid_amount DESC,created_at ASC LIMIT 1`,[state.current_player_id]);
      if (leader.rows[0] && Number(leader.rows[0].team_id) === Number(team.id)) {
        await client.query("ROLLBACK");
        return res.status(409).json({error:"Your team is already leading this player. Wait for another team to bid."});
      }
    }
    const player = await client.query("SELECT player_role FROM players WHERE id=$1",[state.current_player_id]);
    // IPL-style progressive bid ladder. The opening bid is 250 points.
    // The increment is selected from the current highest bid, not the legacy
    // fixed auction_state.bid_increment setting.
    const base = 250;
    const bidStep = currentHigh < 1000 ? 250
      : currentHigh < 5000 ? 500
      : currentHigh < 10000 ? 1000
      : currentHigh < 20000 ? 2000
      : currentHigh < 50000 ? 5000
      : 10000;
    const amount = currentHigh ? currentHigh + bidStep : base;
    const finances = await client.query(`
      SELECT COALESCE(SUM(final_price),0)::int AS spent,COUNT(*)::int AS squad_count
      FROM auction_sales WHERE team_id=$1 AND status='SOLD'`,[team.id]);
    if (finances.rows[0].squad_count >= state.squad_limit) { await client.query("ROLLBACK"); return res.status(409).json({error:"Your team has filled its squad."}); }
    if (state.purse_per_team - finances.rows[0].spent < amount) { await client.query("ROLLBACK"); return res.status(409).json({error:"Your team does not have enough purse points for this bid."}); }
    await client.query("INSERT INTO auction_bids(player_id,team_id,bid_amount,bidder_user_id) VALUES($1,$2,$3,$4)",[state.current_player_id,team.id,amount,req.user.id]);
    await client.query("COMMIT");
    res.json({bid:amount,team:team.team_name,nextIncrement:bidStep});
  } catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
});

app.post("/api/auction/settle", authenticate, requireAdmin, async (req,res) => {
  const status = req.body.status;
  if (!["SOLD","UNSOLD"].includes(status)) return res.status(400).json({error:"Choose SOLD or UNSOLD."});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const a = await client.query("SELECT * FROM auction_state WHERE id=1 FOR UPDATE");
    const state = a.rows[0];
    if (!state.current_player_id) { await client.query("ROLLBACK"); return res.status(400).json({error:"No current player selected."}); }
    const sold = await client.query("SELECT 1 FROM auction_sales WHERE player_id=$1",[state.current_player_id]);
    if (sold.rowCount) { await client.query("ROLLBACK"); return res.status(409).json({error:"Player already settled."}); }
    let winning = null;
    if (status === "SOLD") {
      const b = await client.query(`SELECT b.* FROM auction_bids b WHERE b.player_id=$1 ORDER BY b.bid_amount DESC,b.created_at ASC LIMIT 1`,[state.current_player_id]);
      if (!b.rowCount) { await client.query("ROLLBACK"); return res.status(400).json({error:"No bids received. Mark this player UNSOLD instead."}); }
      winning = b.rows[0];
      await client.query(`INSERT INTO auction_sales(player_id,team_id,final_price,status,settled_by) VALUES($1,$2,$3,'SOLD',$4) ON CONFLICT(player_id) DO UPDATE SET team_id=EXCLUDED.team_id,final_price=EXCLUDED.final_price,status='SOLD',settled_by=EXCLUDED.settled_by,created_at=NOW()`,[state.current_player_id,winning.team_id,winning.bid_amount,req.user.id]);
    } else {
      await client.query(`INSERT INTO auction_sales(player_id,status,settled_by) VALUES($1,'UNSOLD',$2) ON CONFLICT(player_id) DO UPDATE SET status='UNSOLD',team_id=NULL,final_price=NULL,settled_by=EXCLUDED.settled_by,created_at=NOW()`,[state.current_player_id,req.user.id]);
    }
    await client.query("UPDATE auction_state SET is_active=FALSE,updated_at=NOW() WHERE id=1");
    const remaining=await client.query(`SELECT COUNT(*)::int AS n FROM players p WHERE p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM auction_sales s WHERE s.player_id=p.id)`);
    if(remaining.rows[0].n===0) await client.query("UPDATE vpl_auction_meta SET auction_status='COMPLETED',completed_at=COALESCE(completed_at,NOW()),updated_at=NOW() WHERE id=1");
    else await client.query("UPDATE vpl_auction_meta SET auction_status='IN_PROGRESS',completed_at=NULL,updated_at=NOW() WHERE id=1");
    await client.query("COMMIT");
    res.json({status,winning});
  } catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
});

// Admin-only manual assignment: convert an UNSOLD or pending player to SOLD.
app.post("/api/auction/manual-sale", authenticate, requireAdmin, async (req,res) => {
  const playerId=Number(req.body.player_id), teamId=Number(req.body.team_id);
  const rawPrice=req.body.final_price;
  // Price is optional for manual corrections/assignments. Blank means 0 points.
  const price=(rawPrice===undefined || rawPrice===null || String(rawPrice).trim()==="") ? 0 : Number(rawPrice);
  if (!Number.isInteger(playerId) || playerId<1 || !Number.isInteger(teamId) || teamId<1 || !Number.isInteger(price) || price<0)
    return res.status(400).json({error:"Choose a player and team. Price must be a whole number of 0 or more."});
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const a=await client.query("SELECT squad_limit,purse_per_team FROM auction_state WHERE id=1 FOR UPDATE");
    if(!a.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"Auction settings are missing."});}
    const p=await client.query(`SELECT id FROM players WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`,[playerId]);
    if(!p.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Player not found or inactive."});}
    const t=await client.query("SELECT id FROM teams WHERE id=$1",[teamId]);
    if(!t.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Team not found."});}
    const old=await client.query("SELECT status FROM auction_sales WHERE player_id=$1 FOR UPDATE",[playerId]);
    if(old.rows[0]?.status==='SOLD'){await client.query("ROLLBACK");return res.status(409).json({error:"This player is already SOLD. Edit the existing sale instead."});}
    const fin=await client.query(`SELECT COALESCE(SUM(final_price),0)::int AS spent,COUNT(*)::int AS cnt FROM auction_sales WHERE team_id=$1 AND status='SOLD'`,[teamId]);
    if(fin.rows[0].cnt>=a.rows[0].squad_limit){await client.query("ROLLBACK");return res.status(409).json({error:"This team has reached its squad limit."});}
    if(fin.rows[0].spent+price>a.rows[0].purse_per_team){await client.query("ROLLBACK");return res.status(409).json({error:"This sale would exceed the team's remaining purse."});}
    await client.query(`INSERT INTO auction_sales(player_id,team_id,final_price,status,settled_by)
      VALUES($1,$2,$3,'SOLD',$4) ON CONFLICT(player_id) DO UPDATE SET team_id=EXCLUDED.team_id,final_price=EXCLUDED.final_price,status='SOLD',settled_by=EXCLUDED.settled_by,created_at=NOW()`,[playerId,teamId,price,req.user.id]);
    await client.query("DELETE FROM auction_bids WHERE player_id=$1",[playerId]);
    await client.query("COMMIT");
    res.json({ok:true,message:"Player assigned to team as SOLD."});
  } catch(e){await client.query("ROLLBACK");throw e;} finally{client.release();}
});

app.get("/api/summary", authenticate, async (_req,res) => {
  const r = await pool.query(`
    SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS registered,
      COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS deleted
    FROM players`);
  res.json({ ...r.rows[0], maxPlayers:MAX_PLAYERS, participation:"limited" });
});

app.use((err,_req,res,_next) => {
  if (err instanceof multer.MulterError) {
    const message = err.code === "LIMIT_FILE_SIZE" ? "Photo must be 3 MB or smaller." : "Photo upload failed. Please try again.";
    return res.status(400).json({ error:message });
  }
  if (err.message === "Photo must be JPG, PNG or WEBP.") {
    return res.status(400).json({ error:err.message });
  }
  console.error(err);
  res.status(500).json({ error:"Unexpected server error. Check server logs." });
});

await initializeDatabase();
await initializeAuctionUpgrade();
await seedAdmin();
app.listen(PORT, () => console.log(`VPL app running on port ${PORT}`));
