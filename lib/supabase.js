/**
 * Supabase access — re-exports from root supabase.js.
 */
export {
  db,
  rateLimitOk,
  insertLead,
  getLead,
  getSession,
  findLeadByPhone,
  insertMessages,
  insertEvent,
  listEventNames,
  updateLead,
} from '../supabase.js';
