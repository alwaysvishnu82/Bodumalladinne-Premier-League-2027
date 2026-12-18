# VPL application QA checks

## Static checks passed
- Node.js syntax check passed for `server/index.js`, `server/auth.js`, and `server/db.js`.
- Browser JavaScript syntax check passed for the inline script in `public/index.html`.
- Backend player cap is set to 100 active players.
- API registration path checks the active-player count inside a transaction and uses a PostgreSQL advisory lock.
- PostgreSQL trigger independently rejects inserts when 100 active players already exist.
- Dashboard displays 100 maximum and calculates remaining slots.
- Optional photo upload control is present.
- Upload accepts JPG, PNG, and WEBP MIME types and enforces a 3 MB limit.
- Uploaded photo URL is stored and player list displays a photo thumbnail. Photo bytes are configured to be sent to Cloudflare R2, not local disk.
- Upload validation errors return a client-friendly 400 response.
- Player edit SQL parameter/permission placeholders were corrected.

## Not verified in this environment
A live PostgreSQL server and Docker runtime were not available, and dependency installation did not complete within the available execution window. Therefore, database migrations, actual HTTP login/registration, concurrent 100th/101st registration, Cloudflare R2 credentials/configuration and actual image persistence, and multi-user auction flows have **not** been integration-tested. Do not treat this source package as a production deployment until those tests pass against a running PostgreSQL instance.

## Manual integration test plan
1. Start PostgreSQL and run the application using the README instructions.
2. Create the Super Admin using `.env` values.
3. Create four captain accounts and assign one to each of four teams.
4. Register 99 players, then have two captains attempt registrations concurrently: only one of the two can become player 100; the other must receive a maximum-limit error.
5. Confirm the 101st active registration is rejected.
6. Register a player without a photo; confirm successful registration.
7. Register a player with a JPG/PNG/WEBP photo under 3 MB; confirm thumbnail display.
8. Try a photo over 3 MB and a non-image file; confirm friendly validation errors.
9. Confirm captains cannot delete another user's player and only Super Admin can delete.
10. Confirm deletion of an active player frees one registration slot.
11. Test four-team mini auction bidding, purse limits, SOLD/UNSOLD settlement and final squads using separate captain sessions.


## Cloud photo storage configuration
- Multer uses memory storage and enforces the 3 MB limit; it does not write player photos to the server filesystem.
- The backend writes images to a configured Cloudflare R2 bucket through the S3-compatible API.
- R2 credentials and the public bucket URL must be configured as hosting environment variables before photo uploads can work.
- A live R2 upload/download test has not been performed in this environment.
