import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// Minimal chainable stand-in for the supabase query builder: every filter
// returns the same object; awaiting it resolves the table's preset rows.
const tables = {};
const calls = [];
function builder(table) {
  const q = {
    _table: table,
    select() { return q; }, gt(c, v) { calls.push([table, 'gt', c, v]); return q; },
    order() { return q; }, limit(n) { calls.push([table, 'limit', n]); return q; },
    in() { return q; }, or(f) { calls.push([table, 'or', f]); return q; },
    then(resolve) { resolve({ data: tables[table] ?? [], error: null }); },
  };
  return q;
}

mock.module('../lib/supabase.js', {
  namedExports: { db: () => ({ from: (t) => builder(t) }) },
});

const { default: handler, readOutboxPage } = await import('../api/marketing-feed.js');

function run(url, headers = {}) {
  return new Promise((resolve) => {
    const res = {
      headers: {}, code: 0,
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      send(body) { resolve({ status: this.code, body: JSON.parse(body) }); },
    };
    handler({ method: 'GET', url, headers }, res);
  });
}

test('endpoint is inert (404) until the secret is configured', async () => {
  delete process.env.MARKETING_FEED_SECRET;
  assert.equal((await run('/api/marketing-feed?after=0', { authorization: 'Bearer x' })).status, 404);
});

test('wrong or missing bearer is rejected', async () => {
  process.env.MARKETING_FEED_SECRET = 'feed-secret';
  assert.equal((await run('/api/marketing-feed')).status, 401);
  assert.equal((await run('/api/marketing-feed', { authorization: 'Bearer nope' })).status, 401);
});

test('outbox events are joined to minimal lead fields', async () => {
  process.env.MARKETING_FEED_SECRET = 'feed-secret';
  tables.marketing_outbox = [
    { id: 7, event_type: 'lead.created', session_id: 's1', phone: '919876543210', meta: {}, created_at: '2026-10-06T10:00:00Z' },
    { id: 8, event_type: 'message.status', session_id: 's1', phone: null,
      meta: { status: 'DELIVERED', campaign: 'reading_ready_v7', msg_id: 'm1' }, created_at: '2026-10-06T10:20:00Z' },
  ];
  tables.leads = [{
    session_id: 's1', phone: '919876543210', full_name: 'Asha Rao', source: 'website', page_type: 'tarot-reading',
    star_matches: { selected_concern: 'Career and Finance', queue_number: 101 },
    question: 'must never be returned', dob: '1990-01-01',
  }];
  const r = await run('/api/marketing-feed?after=6&limit=50', { authorization: 'Bearer feed-secret' });
  assert.equal(r.status, 200);
  assert.equal(r.body.next_after, 8);
  assert.deepEqual(r.body.events[0], {
    id: 7, event_type: 'lead.created', occurred_at: '2026-10-06T10:00:00Z', session_id: 's1',
    phone: '919876543210', first_name: 'Asha', source: 'tarot-reading', concern_label: 'Career and Finance', meta: {},
  });
  assert.equal(r.body.events[1].meta.status, 'DELIVERED');
  const json = JSON.stringify(r.body);
  assert.ok(!json.includes('must never be returned') && !json.includes('1990-01-01'), 'no question or DOB');
  assert.ok(calls.some(([t, op, c, v]) => t === 'marketing_outbox' && op === 'gt' && c === 'id' && v === 6));
});

test('empty page keeps the cursor', async () => {
  tables.marketing_outbox = [];
  assert.deepEqual(await readOutboxPage(42, 10), { events: [], next_after: 42 });
});

test('limits are clamped and bad backfill cursors rejected', async () => {
  process.env.MARKETING_FEED_SECRET = 'feed-secret';
  tables.marketing_outbox = [];
  calls.length = 0;
  await run('/api/marketing-feed?after=0&limit=99999', { authorization: 'Bearer feed-secret' });
  assert.ok(calls.some(([t, op, n]) => t === 'marketing_outbox' && op === 'limit' && n === 500));
  const bad = await run('/api/marketing-feed?mode=leads&after_created=1;drop', { authorization: 'Bearer feed-secret' });
  assert.equal(bad.status, 400);
});

test('lead backfill returns delivery, safety and handoff state without private text', async () => {
  process.env.MARKETING_FEED_SECRET = 'feed-secret';
  tables.leads = [{
    session_id: 's2', phone: '919811122233', full_name: 'Ravi', source: 'wa_direct', page_type: 'wa_direct',
    star_matches: { selected_concern: 'career' }, reading_status: 'sent', created_at: '2026-09-01T05:00:00Z',
  }];
  tables.chat_events = [
    { session_id: 's2', event_name: 'whatsapp_status_delivered', meta: { campaign: 'reading_ready_v7' }, created_at: '2026-09-01T05:30:00Z' },
  ];
  tables.wa_direct_sessions = [{ phone_tail: '9811122233', chat_state: 'intervened', intervened_at: '2026-09-02T00:00:00Z', closed_at: null }];
  const r = await run('/api/marketing-feed?mode=leads&limit=10', { authorization: 'Bearer feed-secret' });
  assert.equal(r.status, 200);
  const l = r.body.leads[0];
  assert.equal(l.concern_label, 'career');
  assert.deepEqual(l.delivery_statuses, [{ status: 'DELIVERED', campaign: 'reading_ready_v7', at: '2026-09-01T05:30:00Z' }]);
  assert.equal(l.safety_blocked, false);
  assert.equal(l.chat_state, 'intervened');
  assert.deepEqual(r.body.next_cursor, { after_created: '2026-09-01T05:00:00Z', after_session: 's2' });
});
