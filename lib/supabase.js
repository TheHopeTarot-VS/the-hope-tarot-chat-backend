/**
 * Supabase access — re-exports from root supabase.js.
 */
export {
  db,
  rateLimitOk,
  upsertSession,
  getSession,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../supabase.js';
