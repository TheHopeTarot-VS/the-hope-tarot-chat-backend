/**
 * Supabase Database Sync Script
 * Exports Supabase tables (leads, chat_messages, chat_events, all_leads, hot_leads)
 * directly into local CSV files inside the `db-exports/` folder.
 *
 * Usage:
 *   npm run sync-db
 *   OR
 *   node --env-file=.env scripts/sync-db.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db } from '../supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EXPORT_DIR = path.join(__dirname, '..', 'db-exports');

function toCSV(rows) {
  if (!rows || rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(',')];

  for (const row of rows) {
    const values = headers.map((h) => {
      let val = row[h];
      if (val === null || val === undefined) return '';
      if (typeof val === 'object') val = JSON.stringify(val);
      val = String(val).replace(/"/g, '""');
      if (/[",\n\r]/.test(val)) return `"${val}"`;
      return val;
    });
    lines.push(values.join(','));
  }

  return lines.join('\n');
}

async function exportTable(tableName, outputFileName) {
  console.log(`fetching ${tableName}...`);
  const { data, error } = await db()
    .from(tableName)
    .select('*');

  if (error) {
    console.error(`❌ Error fetching ${tableName}:`, error.message);
    return 0;
  }

  const csvContent = toCSV(data || []);
  const filePath = path.join(EXPORT_DIR, outputFileName);
  fs.writeFileSync(filePath, csvContent, 'utf8');
  console.log(`✅ Saved ${data.length} rows to ${filePath}`);
  return data.length;
}

async function run() {
  console.log('🚀 Starting Supabase to Local CSV Export...');
  if (!fs.existsSync(EXPORT_DIR)) {
    fs.mkdirSync(EXPORT_DIR, { recursive: true });
  }

  try {
    const leadsCount = await exportTable('leads', 'leads.csv');
    const msgsCount = await exportTable('chat_messages', 'chat_messages.csv');
    const eventsCount = await exportTable('chat_events', 'chat_events.csv');
    const allLeadsCount = await exportTable('all_leads', 'all_leads.csv');
    const hotLeadsCount = await exportTable('hot_leads', 'hot_leads.csv');

    console.log('\n🎉 Sync Complete!');
    console.log(`- Leads: ${leadsCount}`);
    console.log(`- Messages: ${msgsCount}`);
    console.log(`- Events: ${eventsCount}`);
    console.log(`- All Leads View: ${allLeadsCount}`);
    console.log(`- Hot Leads View: ${hotLeadsCount}`);
    console.log(`\n📁 Files saved in: ${EXPORT_DIR}`);
  } catch (err) {
    console.error('❌ Sync failed:', err);
    process.exit(1);
  }
}

run();
