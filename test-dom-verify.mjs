import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'fs';

const env = Object.fromEntries(
  readFileSync('.env', 'utf8')
    .split('\n')
    .filter(l => l && !l.startsWith('#') && l.includes('='))
    .map(l => { const i = l.indexOf('='); return [l.slice(0,i).trim(), l.slice(i+1).trim()]; })
);
Object.assign(process.env, env);

const testSessId = 'dom-test-' + Date.now();
console.log('Sending test request with session ID:', testSessId);

const fullMsg = `Free Question Lead Submission:
• Name: Vishal DOM Test
• Date of Birth: 2004-09-05
• Place of Birth: Agra
• Time of Birth: 10:00 AM
• Phone / WhatsApp: 7017647487
• Question: Career guidance
• Drawn Cards: Past: The Sun, Present: The Star, Future: The World`;

const res = await fetch('https://the-hope-tarot-chatbot.vercel.app/api/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    sessionId: testSessId,
    message: fullMsg,
    name: 'Vishal DOM Test',
    phone: '7017647487',
    dob: '2004-09-05',
    pob: 'Agra',
    tob: '10:00 AM',
    question: 'Career guidance',
    consent: true
  })
});

const data = await res.json();
console.log('\n--- API RESPONSE ---');
console.log('Reply snippet:', data.reply ? data.reply.slice(0, 200) : 'no reply');

console.log('\n--- VERIFYING SUPABASE ROW ---');
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const { data: sessRow, error: sessErr } = await db.from('chat_sessions').select('*').eq('session_id', testSessId).single();
if (sessErr) {
  console.error('Supabase error:', sessErr.message);
} else {
  console.log('Supabase session row captured:');
  console.log('  contact_name :', sessRow.contact_name);
  console.log('  contact_phone:', sessRow.contact_phone);
  console.log('  consent_granted:', sessRow.consent_granted);
}
