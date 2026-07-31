// api/reading.js
//
// GET /api/reading?r=<slug>
// Returns the full LLM reading for a lead so the hosted Shopify reading page
// (/pages/reading) can display it. The WhatsApp template links here (guide §3.4
// Option A). Read-only, keyed by the unguessable hex slug stored on the lead.
import { createClient } from '@supabase/supabase-js';

// NOTE: the rest of this codebase reads SUPABASE_SERVICE_ROLE_KEY (see supabase.js),
// so we use the same var name here rather than the guide's SUPABASE_SERVICE_KEY.
// Built lazily: creating the client at module scope throws during cold start when
// env is missing, which crashes the whole function instead of returning a 503.
let _supabase = null;
function getSupabase() {
  if (_supabase) return _supabase;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('supabase_not_configured');
  _supabase = createClient(url, key);
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://thehopetarot.in');
  const slug = String(req.query.r || '').replace(/[^a-f0-9]/gi, '');
  if (!slug) return res.status(400).json({ error: 'missing_slug' });

  let supabase;
  try {
    supabase = getSupabase();
  } catch {
    console.error('[reading] supabase not configured');
    return res.status(503).json({ error: 'not_configured' });
  }

  const { data: lead } = await supabase
    .from('leads')
    .select('session_id, full_name, card_summary, question')
    .eq('reading_page_slug', slug)
    .maybeSingle();
  if (!lead) return res.status(404).json({ error: 'not_found' });

  const { data: msg } = await supabase
    .from('chat_messages')
    .select('content, created_at')
    .eq('session_id', lead.session_id)
    .eq('role', 'assistant')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  return res.status(200).json({
    name: lead.full_name,
    cards: lead.card_summary,
    question: lead.question,
    reading: msg?.content || null
  });
}
