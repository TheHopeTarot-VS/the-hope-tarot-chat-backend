/**
 * Supabase access — re-exports from root supabase.js.
 */
export {
  db,
  rateLimitOk,
  upsertLead,
  getLead,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../supabase.js';
