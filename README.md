# Bodumalladinne Premier League 2027 Mini Auction League — full-stack starter

A shared, multi-user player registration system for a village cricket tournament.

## Tournament name
**Bodumalladinne Premier League 2027 Mini Auction League**

## Included
- Modern responsive multi-page tournament interface: Overview, Players, Teams & Captains, Live Auction, Results & Squads, User Accounts, and Reports
- Stadium-inspired BPL 2027 home dashboard with quick-action promotional cards
- Dedicated desktop sidebar and mobile bottom navigation
- Public, read-only live auction broadcast on the login screen; viewers do not need accounts
- Public feed refreshes every 2.5 seconds and reveals only player, team, bid and purse information (no account details)
- Animated stadium hero, page transitions and live-status pulse, with reduced-motion accessibility support
- Active, unassigned captain dropdown endpoint and initial-load fix
- Express.js backend and PostgreSQL database
- Password-hashed logins and signed 12-hour sessions
- Super Admin and Captain roles
- Admin creates captain/admin accounts
- Captains can register players and edit only their own entries
- All users can see the shared player list and who registered each player
- Only Super Admin can delete player records or disable accounts
- Maximum active player count is 100 (hard-coded server cap and database trigger)
- CSV export of the master player list
- Admin-created teams and captain assignment (exactly four teams required to start auction)
- Mini auction hosted inside the same application
- Captains bid only for their assigned team; admin controls current player, start/pause and SOLD/UNSOLD
- Team purse, squad limit, bid history and auction results
- Soft deletion: deleted records remain in SQL for audit/history and are excluded from the active list
- Capacity check is transaction-locked to prevent simultaneous registrations exceeding the limit
- Disabled accounts lose access immediately, even if they hold an unexpired token
- Login rate limiting and admin deletion audit log

## UI redesign notes
See `CHANGELOG_UI_REDESIGN.md` for the page-by-page changes and retained business rules.

## Run locally

Requirements: Docker Desktop (recommended), or Node.js 20+ and PostgreSQL 16.

1. Extract the ZIP.
2. Copy `.env.example` to `.env`.
3. Change `JWT_SECRET` to a long random value and change `ADMIN_PASSWORD`.
4. Start the complete app and PostgreSQL together:
   ```bash
   docker compose up --build
   ```
   The app will be available at `http://localhost:3000`.

Alternative without Docker: install PostgreSQL locally, set `DATABASE_URL` in `.env` to your local database, then run `npm install` and `npm start`.
7. Sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD` from `.env`.
8. From the admin dashboard, create each captain's username and temporary password. Share credentials privately.

## SQL
The database schema is in `sql/schema.sql`. The server applies it automatically at startup. To apply manually:
```bash
psql "$DATABASE_URL" -f sql/schema.sql
```

## Deploy for everyone to use
This ZIP is application source, not a live website. A deployment needs a Node.js host and PostgreSQL database (for example, Railway). Set the environment variables from `.env.example`, configure HTTPS, and set `DATABASE_URL` to the hosted PostgreSQL instance. Set `DATABASE_SSL=true` if your provider requires SSL.

### Persistent player photo storage (Cloudflare R2)
Player images are uploaded directly by the backend to Cloudflare R2 using its S3-compatible API. The application does not store uploaded photos on its local filesystem, because many hosting services use ephemeral filesystems.

Create an R2 bucket and an R2 API token with Object Read & Write permissions limited to that bucket. Configure a public custom domain for the bucket (recommended) and set:
- `R2_ACCOUNT_ID`: Cloudflare account ID
- `R2_ACCESS_KEY_ID`: R2 access key ID
- `R2_SECRET_ACCESS_KEY`: R2 secret access key
- `R2_BUCKET_NAME`: bucket name
- `R2_PUBLIC_BASE_URL`: public bucket domain, without a trailing slash (for example, `https://images.example.com`)

Keep the R2 secret key only in the hosting provider's environment-variable settings. Never commit it to GitHub. If R2 variables are not configured, photo upload requests fail with a clear server error rather than silently saving photos to temporary disk.

Do not publish the `.env` file or share the Super Admin password. Create separate captain accounts from the admin screen. Back up PostgreSQL regularly.

## Public live viewing
Anyone can open the login page and watch the public live auction board without signing in. The board polls `/api/public/live` every 2.5 seconds while logged out. It is read-only; all auction controls remain protected by the existing Super Admin and Captain authentication rules.

## Mini auction workflow
1. Super Admin creates four captain accounts.
2. Super Admin creates four teams and assigns one active captain to each team.
3. Captains register players in the common player register.
4. Super Admin selects the auction purse, squad limit and bid increment.
5. Super Admin selects an unauctioned player and starts bidding.
6. Each captain logs in to the same app and clicks **Place next bid**. Each bid increases by the configured increment; first bid is the base amount of 20 points in this initial version.
7. Super Admin marks the player SOLD to the highest bidder or UNSOLD.
8. Team purse and squad counts update from the central database.

Team/captain assignment is deliberately controlled by Super Admin to prevent duplicate or unauthorized teams. Captains cannot delete players or settle auction results.

## Important production hardening
Before public launch, configure the exact `CORS_ORIGIN`, HTTPS, automated database backups, password reset/admin recovery, and monitoring. For a public deployment, also configure trusted proxy settings and platform-specific PostgreSQL SSL requirements. The included login limiter is in-memory per app process; use a shared store if running multiple server instances.


## Validation performed in this build
- JavaScript syntax checks for the Express server and authentication middleware.
- The 100-player capacity check now runs inside a PostgreSQL transaction protected by an advisory lock.
- Database-backed multi-device behavior still requires running this service against PostgreSQL and testing from separate browser sessions. It has not been represented as a live hosted service.

## Suggested acceptance test
1. Log in as admin and create two captain accounts.
2. Log in from two separate browser sessions as the two captains.
3. Add players from both sessions and refresh each screen; both should see the same master list.
4. Confirm a captain cannot delete another player's record or any record.
5. Confirm the admin can delete and that the deletion appears in `/api/audit`.
6. Add players until the configured limit is reached; the next registration should return a clear 409 error.
7. Disable a captain from the admin account; the captain's next API request should be rejected.

## Participation capacity
The application allows a maximum of 100 active players. A deleted player no longer counts toward the active limit.
