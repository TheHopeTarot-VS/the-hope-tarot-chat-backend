import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';

const env = Object.fromEntries(
  readFileSync('.env', 'utf8')
    .split('\n')
    .filter(l => l && !l.startsWith('#') && l.includes('='))
    .map(l => { const i = l.indexOf('='); return [l.slice(0,i).trim(), l.slice(i+1).trim()]; })
);
Object.assign(process.env, env);

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const { data: sessions } = await db.from('chat_sessions').select('*').order('created_at', { ascending: false }).limit(5);
console.log('\n--- LATEST 5 SUPABASE SESSIONS ---');
sessions.forEach(s => {
  console.log(`ID: ${s.session_id} | Name: ${s.contact_name} | Phone: ${s.contact_phone} | Date: ${s.created_at}`);
});

const { data: messages } = await db.from('chat_messages').select('*').order('created_at', { ascending: false }).limit(6);
console.log('\n--- LATEST 6 SUPABASE MESSAGES ---');
messages.forEach(m => {
  console.log(`[${m.role}] Session: ${m.session_id} | Snippet: ${m.content.slice(0, 120)}...`);
});
