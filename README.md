# OPU/FIN

A private, encrypted personal finance tracker that stays in two-way sync with a Notion
"Finance Tracker". One HTML file, no build step, no outside scripts or fonts.

## Features
- **Overview**: net worth, this month's income, spending and savings rate, a 6-month income vs
  expenses chart, account balances, budget status and payments due soon.
- **Activity**: every expense, income and transfer, filterable by month, type, account, category and text.
- **Accounts**: balances computed from the starting balance and every linked entry; credit cards
  show what you owe, available credit and credit used %.
- **Budget**: monthly budget per category with on-track / near-limit / over status.
- **Subscriptions**: monthly and yearly cost, next payment date, your share of shared plans, "log a charge".
- **Goals**: progress from transfers linked to each goal, "add money".
- **Debts & Loans**: who owes whom, what's left, overdue items.
- **Reports**: 12-month table, spending by category, income by source, biggest expenses.
- Works on desktop and phone.

## Security
- Everything the app stores on a device is encrypted with AES-256-GCM. The key comes from your
  passphrase (PBKDF2-SHA256, 600,000 rounds) and is held only in memory while unlocked.
- Auto-lock after a chosen idle time, a privacy mode that blurs amounts, and encrypted backups.
- Notion is reached only through your own Cloudflare Worker (`worker/fin-sync.js`), which holds the
  Notion key, accepts only your sync key and your app's address, and can only touch the finance
  databases. A strict Content Security Policy blocks any other network calls.

## Setup
See [`worker/SETUP.md`](worker/SETUP.md).
