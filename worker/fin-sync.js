/* OPU/FIN ⇄ Notion sync — Cloudflare Worker (paste this whole file into the Worker editor).

   The app can't call Notion from the browser, and the Notion key must never be in the public
   site. This Worker holds the key and exposes three small endpoints:

     GET  /ping                     → can each database be reached? which fields are missing?
     GET  /pull?kind=expenses[&since=ISO][&cursor=…]
                                    → up to 500 rows of one kind in a simple shape, plus
                                      next_cursor while there are more
     POST /push {changes:[…]}       → create / update / trash rows, field by field

   Locked down on purpose:
     - every request needs the SYNC_KEY (Authorization: Bearer …) and an allowed Origin;
     - only the 8 finance databases in DATABASES, only the fields listed in KINDS;
     - "delete" only moves a page to Notion's trash (restorable there for 30 days);
     - it stores nothing: no database, no logs of your data.

   Settings (Worker → Settings → Variables and Secrets):
     Secrets:  NOTION_TOKEN     the "OPU/FIN sync" integration secret (ntn_…)
               SYNC_KEY         a long random string; the same one goes into the app
     Text:     ALLOWED_ORIGINS  e.g. https://fin.example.com,http://localhost:8000
               DATABASES        JSON: {"accounts":"<id>","expenses":"<id>",…,"months":"<id>"}
                                (the ready-made value is in worker/my-databases.txt, git-ignored)

   Conflicts (same rule as OPU/OS): the app sends each change as {old, new} per field. If Notion
   still has the old value, the app wins. If Notion has a third value (both sides changed it),
   the NEWER edit wins: the app's edit time vs the page's last_edited_time.

   Months: expenses, income and transfers are linked to their "Monthly Summary" row (by Date)
   automatically, creating the month row ("November 2026", Period 1–30 Nov) when it's missing,
   so the Notion rollups keep working.
*/

const NOTION_VERSION = '2022-06-28';
const MAX_CHANGES = 12;          // free plan: ~50 outgoing calls per request; a change costs 2–4
const PAGES_PER_PULL = 5;        // 5 × 100 rows per /pull call; the app follows next_cursor

// field in the app → [Notion property name, property type]. 'ro' = read only (formula etc.)
const KINDS = {
  accounts: { props: {
    name: ['Name', 'title'], type: ['Account Type', 'select'], initial: ['Initial Balance', 'number'],
    limit: ['Credit Limit', 'number'], nbal: ['Current Balance', 'formula', 'ro'] } },
  categories: { props: { name: ['Name', 'title'], budget: ['Monthly Budget', 'number'] } },
  goals: { props: {
    name: ['Name', 'title'], target: ['Target', 'number'], initial: ['Initial Balance', 'number'],
    deadline: ['Deadline', 'date'], done: ['Completed', 'checkbox'] } },
  subscriptions: { props: {
    name: ['Subscription name', 'title'], price: ['Price', 'number'], shared: ['Shared Price', 'number'],
    cycle: ['Billing Cycle', 'select'], cat: ['Category', 'select'], status: ['Status', 'select'],
    start: ['Start date', 'date'], account: ['Account', 'relation'], link: ['Link to service', 'url'] } },
  expenses: { month: true, props: {
    name: ['Expenses', 'title'], amount: ['Amount', 'number'], date: ['Date', 'date'],
    account: ['Account', 'relation'], category: ['Category', 'relation'], sub: ['Subscription', 'relation'],
    notes: ['Notes', 'text'] } },
  income: { month: true, props: {
    name: ['Income', 'title'], amount: ['Amount', 'number'], date: ['Date', 'date'],
    account: ['Account', 'relation'], source: ['Source', 'select'], notes: ['Notes', 'text'] } },
  transfers: { month: true, props: {
    name: ['Name', 'title'], amount: ['Amount', 'number'], date: ['Date', 'date'], type: ['Transfer Type', 'select'],
    from: ['From Account', 'relation'], to: ['To Account', 'relation'], fromP: ['From (People)', 'text'],
    toP: ['To (People)', 'text'], goal: ['Goal', 'relation'] } },
  debts: { props: {
    name: ['People', 'title'], type: ['Type', 'select'], amount: ['Amount', 'number'], repaid: ['Amount Repaid', 'number'],
    status: ['Status', 'select'], due: ['Due Date', 'date'], account: ['Account', 'relation'], notes: ['Notes', 'text'],
    created: ['Date', 'created_time', 'ro'] } },
};
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/* ---------- small helpers ---------- */
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function notionId(value) {
  const raw = String(value || '').trim().toLowerCase().split('?')[0].split('#')[0];
  const ids = raw.match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/g);
  return ids ? ids[ids.length - 1].replace(/-/g, '') : null;
}

function sameText(a, b) {          // constant-time string compare for the key
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
}

const norm = v => (v === undefined || v === '' || (Array.isArray(v) && !v.length) ? null : v);
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

function dbIds(env) {
  let map;
  try { map = JSON.parse(env.DATABASES || '{}'); } catch { throw new HttpError(500, 'DATABASES is not valid JSON'); }
  const out = {};
  for (const k of [...Object.keys(KINDS), 'months']) out[k] = notionId(map[k]);
  return out;
}

async function notion(env, path, method = 'GET', body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch('https://api.notion.com/v1/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + env.NOTION_TOKEN, 'Notion-Version': NOTION_VERSION,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429 && attempt === 0) {          // rate limited: wait once, then retry
      await new Promise(res => setTimeout(res, Math.min(5, +r.headers.get('Retry-After') || 1) * 1000));
      continue;
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new HttpError(r.status, `Notion ${r.status}: ${data.message || 'error'}`);
    return data;
  }
}

/* ---------- Notion property ⇄ plain value ---------- */
const plain = rt => (rt || []).map(t => t.plain_text || '').join('');

function readProp(p) {
  if (!p) return undefined;                           // property doesn't exist in this database
  switch (p.type) {
    case 'title': return plain(p.title);
    case 'rich_text': return plain(p.rich_text);
    case 'select': return p.select?.name ?? null;
    case 'url': return p.url ?? null;
    case 'number': return p.number ?? null;
    case 'checkbox': return !!p.checkbox;
    case 'date': return p.date?.start ? p.date.start.slice(0, 10) : null;
    case 'created_time': return p.created_time ? p.created_time.slice(0, 10) : null;
    case 'relation': return p.relation?.[0]?.id ? p.relation[0].id.replace(/-/g, '') : null;   // one link per field
    case 'formula': return p.formula?.type === 'number' ? p.formula.number : null;
    default: return undefined;
  }
}

function text(s) {                                    // Notion caps one text piece at 2000 chars
  const out = [], str = String(s || '');
  for (let i = 0; i < str.length && out.length < 10; i += 2000) out.push({ type: 'text', text: { content: str.slice(i, i + 2000) } });
  return out;
}

function writeProp(type, v) {
  v = norm(v);
  switch (type) {
    case 'title': return { title: text(v) };
    case 'text': return { rich_text: text(v) };
    case 'select': return { select: v == null ? null : { name: String(v).slice(0, 100) } };
    case 'url': return { url: v == null ? null : String(v).slice(0, 2000) };
    case 'number': return { number: v == null || !isFinite(+v) ? null : Math.round(+v * 100) / 100 };
    case 'checkbox': return { checkbox: !!v };
    case 'date': return { date: v == null || !/^\d{4}-\d\d-\d\d/.test(v) ? null : { start: String(v).slice(0, 10) } };
    case 'relation': { const id = v == null ? null : notionId(v); return { relation: id ? [{ id }] : [] }; }
    default: return null;
  }
}

function toRow(kind, page) {
  const f = {};
  for (const [field, [name]] of Object.entries(KINDS[kind].props)) {
    const v = readProp(page.properties?.[name]);
    if (v !== undefined) f[field] = v;
  }
  return { nid: page.id.replace(/-/g, ''), edited: page.last_edited_time, url: page.url, f };
}

async function dbInfo(env, kind, ids) {
  const id = ids[kind];
  if (!id) throw new HttpError(400, `DATABASES has no "${kind}" id`);
  const db = await notion(env, 'databases/' + id);
  const have = db.properties || {};
  const missing = kind === 'months' ? ['Month', 'Period'].filter(n => !have[n])
    : Object.values(KINDS[kind].props).filter(([name]) => !have[name]).map(([name]) => name);
  return { id, missing, have };
}

/* ---------- months: find or create the Monthly Summary row for a date ---------- */
async function monthFor(env, ids, cache, date) {
  if (!ids.months || !/^\d{4}-\d\d/.test(date || '')) return null;
  const ym = date.slice(0, 7);
  if (ym in cache) return cache[ym];
  const [y, m] = ym.split('-').map(Number);
  const title = `${MONTH_NAMES[m - 1]} ${y}`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const r = await notion(env, `databases/${ids.months}/query`, 'POST',
    { page_size: 1, filter: { property: 'Month', title: { equals: title } } });
  const page = r.results[0] || await notion(env, 'pages', 'POST', { parent: { database_id: ids.months }, properties: {
    Month: { title: text(title) }, Period: { date: { start: `${ym}-01`, end: `${ym}-${String(last).padStart(2, '0')}` } } } });
  return (cache[ym] = page.id.replace(/-/g, ''));
}

/* ---------- endpoints ---------- */
async function ping(env) {
  const ids = dbIds(env), out = {};
  for (const kind of [...Object.keys(KINDS), 'months']) {
    try {
      const { missing } = await dbInfo(env, kind, ids);
      out[kind] = missing.length ? { ok: true, missing } : { ok: true };
    } catch (e) { out[kind] = { ok: false, error: e.message }; }
  }
  return { ok: true, kinds: out };
}

async function pull(env, url) {
  const kind = url.searchParams.get('kind');
  if (!KINDS[kind]) throw new HttpError(400, 'Unknown kind');
  const id = dbIds(env)[kind];
  if (!id) throw new HttpError(400, `DATABASES has no "${kind}" id`);
  const since = url.searchParams.get('since'), now = new Date().toISOString();
  const body = { page_size: 100 };
  // Notion rounds edit times to the minute: look 2 minutes further back to be safe
  if (since && !isNaN(Date.parse(since)))
    body.filter = { timestamp: 'last_edited_time', last_edited_time: { on_or_after: new Date(Date.parse(since) - 120e3).toISOString() } };
  if (url.searchParams.get('cursor')) body.start_cursor = url.searchParams.get('cursor');
  const rows = [];let next = null;
  for (let i = 0; i < PAGES_PER_PULL; i++) {
    const r = await notion(env, `databases/${id}/query`, 'POST', body);
    rows.push(...r.results.map(p => toRow(kind, p)));
    next = r.has_more ? r.next_cursor : null;
    if (!next) break;
    body.start_cursor = next;
  }
  return { now, kind, full: !since, rows, next_cursor: next };
}

async function push(env, body) {
  const changes = Array.isArray(body?.changes) ? body.changes : null;
  if (!changes) throw new HttpError(400, 'Expected {changes:[…]}');
  if (changes.length > MAX_CHANGES) throw new HttpError(400, `At most ${MAX_CHANGES} changes per request`);
  const ids = dbIds(env), dbs = {}, months = {}, results = [];
  for (const c of changes) {
    const res = { ref: c.ref ?? null };
    try {
      const K = KINDS[c.kind];
      if (!K) throw new HttpError(400, 'Unknown kind ' + c.kind);
      dbs[c.kind] ??= await dbInfo(env, c.kind, ids);
      const db = dbs[c.kind], set = c.set || {}, old = c.old || {};
      for (const field of Object.keys(set))
        if (!K.props[field] || K.props[field][2] === 'ro') throw new HttpError(403, `${c.kind}.${field} can't be changed`);
      const usable = Object.keys(set).filter(field => db.have[K.props[field][0]]);   // skip fields the database lacks
      res.skipped = Object.keys(set).filter(field => !usable.includes(field));
      const build = fields => {
        const properties = {};
        for (const field of fields) { const [name, type] = K.props[field], v = writeProp(type, set[field]); if (v) properties[name] = v; }
        return properties;
      };
      const addMonth = async (properties, date) => {
        if (!K.month || !db.have.Month || !date) return;
        const mid = await monthFor(env, ids, months, date);
        if (mid) properties.Month = { relation: [{ id: mid }] };
      };

      if (!c.nid) {                                      // create a new row
        if (c.delete) { res.gone = true; results.push(res); continue; }
        const properties = build(usable);
        await addMonth(properties, set.date);
        res.row = toRow(c.kind, await notion(env, 'pages', 'POST', { parent: { database_id: db.id }, properties }));
        results.push(res);
        continue;
      }

      const nid = notionId(c.nid);
      if (!nid) throw new HttpError(400, 'Bad nid');
      const page = await notion(env, 'pages/' + nid);
      if ((page.parent?.database_id || '').replace(/-/g, '') !== db.id) throw new HttpError(403, `That page is not in the ${c.kind} database`);
      if (page.archived || page.in_trash) { res.gone = true; results.push(res); continue; }

      if (c.delete) {                                    // to Notion's trash (restorable), never a hard delete
        await notion(env, 'pages/' + nid, 'PATCH', { archived: true });
        res.gone = true; results.push(res); continue;
      }

      const current = toRow(c.kind, page).f, appNewer = Date.parse(c.at || 0) > Date.parse(page.last_edited_time);
      const send = [], keptNotion = [];
      for (const field of usable) {
        const cur = current[field];
        if (same(cur, set[field])) continue;                       // already equal: nothing to do
        if (!same(cur, old[field]) && !appNewer) { keptNotion.push(field); continue; }   // both changed, Notion's is newer
        send.push(field);
      }
      const properties = build(send);
      if (send.includes('date')) await addMonth(properties, set.date);
      res.keptNotion = keptNotion;
      res.row = Object.keys(properties).length
        ? toRow(c.kind, await notion(env, 'pages/' + nid, 'PATCH', { properties }))
        : toRow(c.kind, page);
    } catch (e) { res.error = e.message; res.status = e.status || 500; }
    results.push(res);
  }
  return { results };
}

/* ---------- request handling ----------
   CORS headers go on every answer (even refusals) so the app can show the real reason, like
   "Origin not allowed". That opens nothing: every request still needs the sync key, and a page
   whose address isn't in ALLOWED_ORIGINS gets only that error. */
function allowedOrigin(origin, env) {
  return String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean).includes(origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const head = {
      'Access-Control-Allow-Origin': origin || '*', 'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600',
    };
    const reply = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...head },
    });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: head });
    if (!allowedOrigin(origin, env))
      return reply({ ok: false, error: `Origin not allowed: add ${origin || '(no origin)'} to ALLOWED_ORIGINS in the Worker settings` }, 403);
    try {
      if (!env.NOTION_TOKEN || !env.SYNC_KEY) throw new HttpError(500, 'Worker is missing NOTION_TOKEN or SYNC_KEY');
      const auth = request.headers.get('Authorization') || '';
      if (!auth.startsWith('Bearer ') || !sameText(auth.slice(7), env.SYNC_KEY)) throw new HttpError(401, 'Wrong sync key');
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/ping') return reply(await ping(env));
      if (request.method === 'GET' && url.pathname === '/pull') return reply(await pull(env, url));
      if (request.method === 'POST' && url.pathname === '/push') {
        if (+(request.headers.get('Content-Length') || 0) > 100000) throw new HttpError(413, 'Too large');
        return reply(await push(env, await request.json().catch(() => null)));
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      return reply({ ok: false, error: e.message }, e.status || 500);
    }
  },
};
