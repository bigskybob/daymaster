# Daymaster API proxy (Cloudflare Worker)

A tiny Worker that lets the static Daymaster SPA use the Notion API. It holds the
Notion token server-side, adds CORS, and only answers requests carrying a valid
Google access token minted by the Daymaster OAuth client.

**Endpoints** (all need `Authorization: Bearer <google_access_token>`):
- `POST /ideas` `{ "text": "..." }` → adds a paragraph **under the "Ideas" heading** on
  the Incoming Ideas page (falls back to the page end if the heading is missing) (**#40**)
- `GET /links` → queries the configured Notion favorites DB → `{ "links": [{label,url}] }` (**#50**)
- `GET /projects` → Mission Control feed rows (**#88**)
- `POST /capture` `{ "text": "..." }` → posts to the ClipJob Slack door (**#112**)
- `GET /week?today=Y-M-D` → this week's plan, parsed from the weekly hub's "Week of …"
  subpage: `{ "week": { title, start, end, status, direction, outcomes, focus, no, map,
  practices, url }, "fetchedAt" }`. Returns `{ "week": null, "reason": … }` when there is
  nothing to give (`not_configured` · `no_access` · `no_week_page`). `&fresh=1` skips the
  10-minute cache.
- `GET /today?today=Y-M-D` → today's feed: the row dated today in the "Daymaster Today"
  database (`TODAY_DB_ID`), parsed into sections by `src/lib/todayparse.js`. A morning job
  writes the row; the Worker only reads it. `{ today: null, reason }` when there's nothing yet.

---

## One-time setup (~10 min)

### 1. Cloudflare account
1. Sign up free at **dash.cloudflare.com/sign-up**.
2. Install the CLI and log in:
   ```bash
   cd worker
   npm install
   npx wrangler login      # opens a browser to authorize
   ```

### 2. Notion integration token
1. Go to **notion.so/my-integrations** → **New integration** (internal). Name it `Daymaster`.
2. Copy the **Internal Integration Secret** (starts `ntn_…` / `secret_…`).
3. **Share the pages with it:** open the **Daymaster — Incoming Ideas** page in Notion →
   `•••` menu → **Connections** → add `Daymaster`. (Do the same for the favorites
   database later, for `/links`.)

### 3. Configure + deploy
```bash
cd worker
npx wrangler secret put NOTION_TOKEN     # paste the Notion secret when prompted
npx wrangler deploy
```
`wrangler deploy` prints the URL, e.g. `https://daymaster-api.<your-subdomain>.workers.dev`.

The non-secret config (client id, owner email, allowed origin, Incoming Ideas page id)
is already in `wrangler.toml` — adjust if needed.

### 4. Point the app at the Worker
In the repo root `index.html`, set:
```js
WORKER_URL: "https://daymaster-api.<your-subdomain>.workers.dev",
```
Commit + push to `main` → it auto-deploys. The in-app "send idea → Notion" capture
(and dynamic links) light up once this is set.

### 5. Quick test
```bash
# expect 401 (no token) — proves the Worker is up and gating:
curl -i https://daymaster-api.<your-subdomain>.workers.dev/links
```
Then try the in-app capture once `WORKER_URL` is live.

---

## Notes
- **Access control (owner-only, #62):** the app requests `openid email` in `SCOPES`
  (`src/config.js`), so access tokens carry the signed-in email and the Worker enforces
  `OWNER_EMAIL` — any other Google account gets a `401`. That 401 (visible in
  `npx wrangler tail` or the Cloudflare dashboard) is also the "someone else tried"
  signal. The audience check (token minted by the Daymaster OAuth client) and the locked
  `ALLOWED_ORIGIN` still apply. The gate fails closed: with `OWNER_EMAIL` set, a token
  without an email is a `401` too (the client id is public, so an email-less token is
  trivially minted by anyone).
  - **Activating it after a scope change:** redeploy the Worker, then in the live app use
    **⎋ Sign out → ↻ Connect Drive** to re-consent and mint an email-bearing token.
    Deploy the Worker *before* re-consenting (a new token is harmless against the old
    Worker; the gate just won't enforce until the redeploy lands).
- **Weekly plan (`/week`):** set `WEEK_HUB_PAGE_ID` in `wrangler.toml` to the planning hub
  page, share that page with the integration (`•••` → **Connections**; subpages inherit
  it), redeploy. Only the sections a board shows leave the Worker — the page is parsed
  server-side by `src/lib/weekparse.js` (shared with the app's paste box) and everything
  else on it is dropped before the response is built or cached.
- **Favorites DB (#50):** uncomment `FAVORITES_DB_ID` (+ optional `FAVORITES_FILTER`)
  in `wrangler.toml`, share that DB with the integration, redeploy.
- **Local dev:** `npm run dev` runs the Worker locally via miniflare.
- Tests for the Worker live in the repo root: `npm test` (see `test/worker.test.js`).
