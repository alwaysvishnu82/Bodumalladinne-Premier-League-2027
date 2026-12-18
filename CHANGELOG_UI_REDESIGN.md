# BPL 2027 UI redesign

## What changed
- Replaced the long single-page dashboard with dedicated app views: Overview, Players, Teams & Captains, Live Auction, Results & Squads, User Accounts, and Reports.
- Added a tournament-branded home hero and promotional navigation cards for key tournament actions.
- Added desktop sidebar navigation and mobile bottom navigation.
- Preserved the existing player registration, player editing/deletion permissions, user creation, team creation, auction controls, captain bidding, CSV export, and PostgreSQL API workflow.
- Added a dedicated `GET /api/teams/available-captains` endpoint. It returns only active captain accounts not already assigned to a team.
- Fixed initial page loading so teams, available captains, and auction state are fetched immediately after login (previous `loadAll()` did not call `loadTeams()`, leaving the captain selector unpopulated until later interaction).
- Added helpful dropdown states when no eligible captain is available or all four teams are already created.

## Existing rules retained
- Maximum 100 active players.
- Four official teams, one active captain per team.
- Default team purse 1,000 points, squad size 15, bid increment 5.
- Only Super Admin can create teams/accounts, disable accounts, delete players, and control/settle the auction.
- Captains can register/edit their own player entries and bid for their assigned team.

## Deploy
Upload the updated project folder to the connected Git repository and deploy through Railway. Keep existing Railway environment variables and the existing PostgreSQL database. Do not run database reset/drop commands. The added endpoint uses existing `users` and `teams` tables and does not require a schema migration.


## BPL 2027 public broadcast and animation update
- Updated the tournament year to 2027 throughout the UI and documentation.
- Added an unauthenticated, read-only `/api/public/live` endpoint for spectators. It returns only current player, team names, bid amounts, team purse/squad totals, latest result and server time. It does not expose bidder names, usernames, credentials or account records.
- Added a public live auction panel beside the login form. It refreshes every 2.5 seconds without requiring login.
- Kept bid submission and auction controls behind the existing authenticated role checks.
- Enhanced stadium glow, page transitions, card hover and live pulse animations; respects `prefers-reduced-motion`.
- Added explicit Node path resolution for the static frontend.
