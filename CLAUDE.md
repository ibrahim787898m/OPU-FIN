# CLAUDE.md — OPU/FIN

This repo is an **AI-built app**, like OPU/OS, not a learning repo. Here Claude writes and edits the code directly. This overrides the "hints, never solutions" rule in `~/code/CLAUDE.md`, only for this repo. The owner runs git himself: suggest commit messages, don't commit.

## What it is
- `index.html`: the whole app (HTML + CSS + vanilla JS, no build step). Meant for GitHub Pages.
- `worker/fin-sync.js`: Cloudflare Worker, the only holder of the Notion key. Setup: `worker/SETUP.md`.
- `OPUFIN_GUIDE.txt` (git-ignored): the owner's private guide (features, maths, sync, security, weaknesses). Update it when behaviour changes.
- `worker/my-databases.txt` (git-ignored): the owner's Notion database ids for the `DATABASES` variable.
- Mirrors Notion → System 01 → **Finance Tracker**: Accounts, Expenses, Income, Transfers, Categories (budget), Subscriptions, Finance Goals, Debts & Loans, plus Monthly Summary (Worker links rows to it by date).

## Hard rules
- **Assume the repo is public.** Never commit personal data, Notion ids, tokens, keys, backups or CSVs.
- **Never handle the passphrase or the sync key.** Don't ask for them or put them in files.
- **Encryption:** everything persisted goes through `persist()` (AES-GCM, key from PBKDF2). Never write app data, the Worker address or the key to localStorage/sessionStorage in plain text. The only storage key is `fin.vault`.
- **Keep saved data compatible:** new fields get defaults in `migrate()`; never reshape `S` destructively.
- **No outside resources:** keep the CSP; no CDN scripts, web fonts or images. Charts are hand-made SVG.
- **Sync:** field names in `FIELDS` (app) must match `KINDS` in the Worker. Every edit goes through `upsert()` / `removeItem()` (they mark `nd` and schedule the push). Parents sync before children (`TIERS`). Relations hold local ids in `f`, Notion ids in `nf`; unknown links are kept as `'n:<id>'`. The Worker never hard-deletes (trash only).
- Balances are computed in the app (`balances()`), not read from Notion formulas (the API undercounts on pages with >25 relations). `nbal` (Notion's Current Balance) is shown only as a check.
- Escape all Notion/user text with `esc()`; tooltips use `textContent`.

## Code map (index.html, in order)
helpers → schema (`FIELDS`, `REL`, `OPT`) → vault + lock (`deriveKey`, `seal`, `persist`, auto-lock) → data edits (`upsert`, `removeItem`) → Notion sync (`api`, `merge`, `pullKind`, `syncAll`, `change`, `applyResult`, `push`) → maths (`balances`, `monthTot`, `catSpent`, `nextPay`, `goalNow`) → charts (`barChart`, `hbars`, tooltip) → views (`VIEWS`) → forms (`DEF`, `itemForm`) → actions `A` (`data-act`) → start.

## Testing (no Node here)
Headless Chrome. An end-to-end harness loads the real app + the real Worker (as an ES module) with a fake Notion API behind a stubbed `fetch`, runs in real time (WebCrypto hangs under `--virtual-time-budget`) and POSTs results to a local Python receiver. For screenshots, use a copy where `persist` is stubbed and demo data is seeded, with `--virtual-time-budget`, at 1440×1000 and 390×844. Never use real data or the real Worker.
