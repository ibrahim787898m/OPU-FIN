# OPU/FIN ⇄ Notion sync: Worker setup (one time, ~15 min)

```
OPU/FIN (browser, encrypted) ──sync key──► Cloudflare Worker "fin-sync" ──Notion key──► Finance Tracker databases
```

The Worker is the only thing that holds the Notion key. It can read, create, update and
trash (never hard-delete) rows in the finance databases, and nothing else. It stores no data.
Never paste the Notion secret or the sync key into a file, a chat or a commit.

You already have a Cloudflare account from OPU/OS. Use a **separate** Worker and a
**separate** Notion integration, so the finance data has its own key.

## 1. Create the Worker
1. Cloudflare dashboard → **Compute (Workers)** → **Workers & Pages** → **Create** → **Start with Hello World!**
2. Name it `fin-sync` → **Deploy**. Copy its address (`https://fin-sync.<subdomain>.workers.dev`).
3. **Edit code** → select all in `worker.js`, delete, paste the whole of [`fin-sync.js`](fin-sync.js) → **Deploy**.

## 2. Make the Notion integration
1. https://www.notion.so/profile/integrations → **New integration**.
2. Name `OPU/FIN sync`, type **Internal**, your workspace → **Save**.
3. **Capabilities:** tick **Read content**, **Update content**, **Insert content**. Leave comments and user info off. Save.
4. Copy the **Internal Integration Secret** (`ntn_…`).

## 3. Give it access to the Finance Tracker
In Notion open **System 01 → Finance Tracker** → `•••` (top right) → **Connections** → add **OPU/FIN sync**.
Access is inherited, so this covers every database inside it, including *Section Databases*.
(If `/ping` later says a database can't be reached, open that database's own page and connect it there too.)

## 4. Make a sync key
```
python3 -c "import secrets; print(secrets.token_hex(32))"
```
Save the 64-character result in your password manager.

## 5. Decide where the app runs
- GitHub Pages: e.g. `https://fin.ibrahimmustafaopu.com` (add a `CNAME` file with that name, and a DNS CNAME record to `<you>.github.io`).
- Testing on this computer: `python3 -m http.server 8000` in this folder → `http://localhost:8000`.

## 6. Give the Worker its settings
Worker `fin-sync` → **Settings** → **Variables and Secrets** → **Add**:

| Type | Name | Value |
|---|---|---|
| **Secret** | `NOTION_TOKEN` | the `ntn_…` secret from step 2 |
| **Secret** | `SYNC_KEY` | the key from step 4 |
| Text | `ALLOWED_ORIGINS` | the app's **origin** only: scheme + host (+ port), no path, comma-separated. GitHub Pages at `https://ibrahim787898m.github.io/OPU-FIN/` → `https://ibrahim787898m.github.io`. Local → `http://localhost:8000`. The app shows the exact value under Settings → Notion sync. |
| Text | `DATABASES` | the JSON line in `worker/my-databases.txt` (git-ignored) |

**Deploy** after saving.

## 7. Connect the app
Open the app → set your passphrase → **Settings → Notion sync** → paste the Worker address and the
sync key → **Save & test**. Every database should show ✓, then the first sync loads everything.
Do this once on each device (the address and key are saved inside the encrypted vault).

## How sync works
- Your edits go out ~2 s after you make them. Notion's changes come in when you unlock, when you
  come back to the tab (at most once a minute), and with **Sync now**.
- Each change is sent as `{old, new}` per field. If Notion still has `old`, your edit applies. If
  both sides changed the same field, the newer edit wins and the app tells you.
- New expenses, income and transfers are linked to their **Monthly Summary** row automatically
  (the row is created if the month is new), so Notion's rollups and savings rate keep working.
- Deleting in the app moves the Notion page to Notion's trash (restorable for 30 days).
  Deleting in Notion removes the row from the app on the next full sync.
- Not synced on purpose: Areas, invoice files, the Shared With person, and Notion formulas
  (the app computes balances, budgets, subscription dates and goal progress itself).

## Redeploying after a change to fin-sync.js
Worker → **Edit code** → paste the new file → **Deploy**. Settings stay.

## If something goes wrong
| You see | Fix |
|---|---|
| "Can't reach https://…" | The Worker address is wrong: copy it from Cloudflare → Workers & Pages → fin-sync |
| "The Worker answered but blocked this page" | `ALLOWED_ORIGINS` doesn't match the page's origin, or the Worker still runs Hello World: paste `fin-sync.js` and Deploy |
| "Open the app … not as a file" | Don't double-click `index.html`: run `python3 -m http.server 8000` in the folder and open `http://localhost:8000` |
| "Origin not allowed" | Same: add the app's address to `ALLOWED_ORIGINS` |
| "Wrong sync key" | The key in the app and `SYNC_KEY` differ |
| A ✕ next to a database | Connect the integration to that database (step 3), or fix its id in `DATABASES` |
| "missing: …" next to a database | A Notion property was renamed; rename it back or update `KINDS` in `fin-sync.js` |
