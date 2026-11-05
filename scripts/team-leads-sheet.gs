/**
 * Team leads -> Google Sheet live sync (Google Apps Script).
 *
 * Paste this whole file into Extensions -> Apps Script of the team's Google
 * Sheet. Setup steps: reference/TEAM_LEADS_SHEET_GUIDE.md.
 *
 * Every 15 minutes it asks https://api.thehopetarot.in/api/team-leads-sync for the
 * leads that changed since the last run and updates those rows in place (new
 * leads go to the top). The secret lives in Script Properties, never in a cell.
 *
 * Run once, in this order:
 *   1. setSecret      (after pasting the secret into it, then delete it again)
 *   2. fullLoad       (loads every lead, about 1 minute)
 *   3. startAutoSync  (turns on the 15-minute trigger)
 */

const SYNC_URL = 'https://api.thehopetarot.in/api/team-leads-sync';
const DATA_SHEET = 'Leads';
const STATUS_SHEET = 'Sync status';
const OVERLAP_MS = 2 * 60 * 1000;   // re-read the last 2 minutes so nothing is missed
const PAGE_SIZE = 500;
const ALERT_AFTER_FAILURES = 3;

// Customer-typed text: always stored as plain text (never a formula or number).
const TEXT_COLUMNS = ['name', 'phone', 'dob', 'city', 'question', 'concern', 'star_keywords', 'cards',
  'reading_status', 'reading_feedback', 'suggestion_reply', 'paid_question_status', 'source',
  'utm_campaign', 'session_id', 'star_concern', 'star_age', 'star_city'];

/** Step 1: paste the secret between the quotes, run once, then clear it again. */
function setSecret() {
  const secret = 'PASTE_THE_SECRET_HERE';
  if (!secret || secret === 'PASTE_THE_SECRET_HERE') throw new Error('Paste the secret into setSecret() first.');
  PropertiesService.getScriptProperties().setProperty('SYNC_SECRET', secret);
  notify_('Secret saved. Now remove it from the code (put PASTE_THE_SECRET_HERE back) and save.');
}

/** Step 2: (re)loads every lead. Safe to run again at any time. */
function fullLoad() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30 * 1000);
  try {
    const ss = SpreadsheetApp.getActive();
    ss.setSpreadsheetTimeZone('Asia/Kolkata');
    const sheet = ss.getSheetByName(DATA_SHEET) || ss.insertSheet(DATA_SHEET);
    let after = '';
    let columns = null;
    let serverTime = null;
    const all = [];
    do {
      const page = fetchJson_(`${SYNC_URL}?mode=full&limit=${PAGE_SIZE}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      columns = page.columns;
      if (!serverTime) serverTime = page.server_time;   // time of the FIRST page: later changes are picked up by the next sync
      page.rows.forEach((r) => all.push(toSheetRow_(r, columns)));
      after = page.next_after;
    } while (after);

    const created = columns.indexOf('lead_created_ist');
    all.sort((a, b) => (b[created] || 0) - (a[created] || 0));   // newest lead first

    sheet.clear();
    formatSheet_(sheet, columns);
    sheet.getRange(1, 1, 1, columns.length).setValues([columns]);
    if (all.length) sheet.getRange(2, 1, all.length, columns.length).setValues(all);

    const props = PropertiesService.getScriptProperties();
    props.setProperty('LAST_SYNC', serverTime);
    props.setProperty('FAILURES', '0');
    writeStatus_(`Full load: ${all.length} leads`, '');
  } finally {
    lock.releaseLock();
  }
}

/** Step 3: runs syncChanges every 15 minutes. */
function startAutoSync() {
  stopAutoSync();
  ScriptApp.newTrigger('syncChanges').timeBased().everyMinutes(15).create();
  notify_('Live sync is on: the sheet now updates every 15 minutes.');
}

function stopAutoSync() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'syncChanges')
    .forEach((t) => ScriptApp.deleteTrigger(t));
}

/** Called by the trigger every 15 minutes: applies only the leads that changed. */
function syncChanges() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5 * 1000)) return;   // the previous run is still busy
  const props = PropertiesService.getScriptProperties();
  try {
    const last = props.getProperty('LAST_SYNC');
    if (!last) throw new Error('Run fullLoad first.');
    const since = new Date(new Date(last).getTime() - OVERLAP_MS).toISOString();
    const data = fetchJson_(`${SYNC_URL}?since=${encodeURIComponent(since)}`);
    const columns = data.columns;
    const sheet = SpreadsheetApp.getActive().getSheetByName(DATA_SHEET);
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    if (header.slice(0, columns.length).join('|') !== columns.join('|')) throw new Error('Columns changed on the server: run fullLoad again.');

    const idCol = columns.indexOf('session_id') + 1;
    const lastRow = sheet.getLastRow();
    const rowOf = {};
    if (lastRow > 1) {
      sheet.getRange(2, idCol, lastRow - 1, 1).getValues()
        .forEach((v, i) => { if (v[0]) rowOf[v[0]] = i + 2; });
    }

    const fresh = [];
    let updated = 0;
    data.rows.forEach((r) => {
      const row = toSheetRow_(r, columns);
      const at = rowOf[r[idCol - 1]];
      if (at) { sheet.getRange(at, 1, 1, columns.length).setValues([row]); updated++; }
      else fresh.push(row);
    });
    if (fresh.length) {
      const created = columns.indexOf('lead_created_ist');
      fresh.sort((a, b) => (b[created] || 0) - (a[created] || 0));
      // Before row 2 (not after row 1), so the new rows take the data formatting, not the header's.
      if (sheet.getMaxRows() < 2) sheet.insertRowAfter(1);
      sheet.insertRowsBefore(2, fresh.length);
      sheet.getRange(2, 1, fresh.length, columns.length).setValues(fresh);
    }

    props.setProperty('LAST_SYNC', data.server_time);
    props.setProperty('FAILURES', '0');
    writeStatus_(`${fresh.length} new, ${updated} updated`, '');
  } catch (e) {
    const failures = Number(props.getProperty('FAILURES') || 0) + 1;
    props.setProperty('FAILURES', String(failures));
    writeStatus_('FAILED', String(e && e.message || e));
    if (failures === ALERT_AFTER_FAILURES) {
      MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'Team leads sheet: sync is failing',
        `The leads sheet has failed to sync ${failures} times in a row.\n\nLast error: ${e && e.message || e}\n\n${SpreadsheetApp.getActive().getUrl()}`);
    }
  } finally {
    lock.releaseLock();
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

function fetchJson_(url) {
  const secret = PropertiesService.getScriptProperties().getProperty('SYNC_SECRET');
  if (!secret) throw new Error('Run setSecret first.');
  const res = UrlFetchApp.fetch(url, { headers: { Authorization: `Bearer ${secret}` }, muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code !== 200) throw new Error(`Server answered ${code}: ${res.getContentText().slice(0, 200)}`);
  return JSON.parse(res.getContentText());
}

/** Times become real dates (IST); customer text is kept as plain text. */
function toSheetRow_(r, columns) {
  return r.map((v, i) => {
    const c = columns[i];
    if (v === '' || v === null) return '';
    if (c.endsWith('_ist')) {
      const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/);
      return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : v;
    }
    if (TEXT_COLUMNS.indexOf(c) !== -1) return String(v);
    return v;
  });
}

function formatSheet_(sheet, columns) {
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, columns.length).setFontWeight('bold').setBackground('#f1f3f4');
  columns.forEach((c, i) => {
    const col = sheet.getRange(1, i + 1, sheet.getMaxRows(), 1);
    if (c.endsWith('_ist')) col.setNumberFormat('yyyy-mm-dd hh:mm');
    else if (TEXT_COLUMNS.indexOf(c) !== -1) col.setNumberFormat('@');
  });
  sheet.getRange(1, 1, sheet.getMaxRows(), columns.length).setWrap(false);
}

function writeStatus_(result, error) {
  const ss = SpreadsheetApp.getActive();
  const s = ss.getSheetByName(STATUS_SHEET) || ss.insertSheet(STATUS_SHEET);
  s.getRange('A1:B4').setValues([
    ['Last sync (IST)', new Date()],
    ['Result', result],
    ['Last error', error],
    ['Failures in a row', Number(PropertiesService.getScriptProperties().getProperty('FAILURES') || 0)],
  ]);
  s.getRange('B1').setNumberFormat('yyyy-mm-dd hh:mm:ss');
}

/** Shows a popup when run from the sheet; logs instead when run from the Apps Script editor. */
function notify_(message) {
  try { SpreadsheetApp.getUi().alert(message); } catch (e) { Logger.log(message); }
}
