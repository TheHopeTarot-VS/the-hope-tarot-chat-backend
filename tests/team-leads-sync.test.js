import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { COLUMNS, toRow } from '../api/team-leads-sync.js';

function call(url, auth) {
  const out = {};
  const res = {
    statusCode: 200,
    status(c) { this.statusCode = c; return this; },
    setHeader() {},
    json(b) { out.status = this.statusCode; out.body = b; return this; },
    end(b) { out.status = this.statusCode; out.body = b ? JSON.parse(b) : null; return this; },
    send(b) { out.status = this.statusCode; out.body = typeof b === 'string' ? JSON.parse(b) : b; return this; },
  };
  return handler({ method: 'GET', url, headers: auth ? { authorization: auth } : {} }, res).then(() => ({ status: out.status ?? res.statusCode, body: out.body }));
}

test('team-leads-sync is inert without its secret and rejects a wrong one', async () => {
  delete process.env.TEAM_SHEET_SECRET;
  assert.equal((await call('/api/team-leads-sync?since=2026-10-29T00:00:00Z', 'Bearer x')).status, 404);
  process.env.TEAM_SHEET_SECRET = 'right';
  assert.equal((await call('/api/team-leads-sync?since=2026-10-29T00:00:00Z', 'Bearer wrong')).status, 401);
  assert.equal((await call('/api/team-leads-sync?since=yesterday', 'Bearer right')).status, 400);
  assert.equal((await call('/api/team-leads-sync?mode=full&after=bad%20id', 'Bearer right')).status, 400);
  delete process.env.TEAM_SHEET_SECRET;
});

test('rows follow COLUMNS order, IST times become Sheets date-times, nulls become blanks', () => {
  const row = toRow({ lead_created_ist: '2026-10-29T14:03:11.123', name: 'A', phone: '+919800000000', age: 30, city: null, session_id: 's1' });
  assert.equal(row.length, COLUMNS.length);
  assert.equal(row[COLUMNS.indexOf('lead_created_ist')], '2026-10-29 14:03:11');
  assert.equal(row[COLUMNS.indexOf('phone')], '+919800000000');
  assert.equal(row[COLUMNS.indexOf('age')], 30);
  assert.equal(row[COLUMNS.indexOf('city')], '');
  assert.equal(row.at(-1), 's1');
});
