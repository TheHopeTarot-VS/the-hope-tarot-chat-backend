/**
 * Lead scoring engine — re-exports from root scoring.js.
 */
export {
  detectSignals,
  detectServiceInterest,
  extractContact,
  computeScore,
  classify,
  pointsForEvent,
  SCORING,
} from '../scoring.js';
