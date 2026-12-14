// lib/reportStorage.js
//
// Private Supabase Storage bucket "reports" holds the finished PDFs. A customer
// never gets a public address: each WhatsApp message carries a signed link that
// stops working after REPORT_LINK_DAYS (default 7).

import { db } from './supabase.js';

const BUCKET = () => process.env.REPORT_BUCKET || 'reports';

export async function uploadReportPdf(path, buffer) {
  const { error } = await db().storage.from(BUCKET()).upload(path, buffer, {
    contentType: 'application/pdf',
    upsert: true,
  });
  if (error) return { ok: false, error: String(error.message || error).slice(0, 200) };
  return { ok: true, path };
}

export async function signedReportUrl(path) {
  const days = Math.min(30, Math.max(1, Number(process.env.REPORT_LINK_DAYS) || 7));
  const { data, error } = await db().storage.from(BUCKET()).createSignedUrl(path, days * 86400);
  if (error || !data?.signedUrl) return { ok: false, error: String(error?.message || 'no_signed_url').slice(0, 200) };
  return { ok: true, url: data.signedUrl };
}
