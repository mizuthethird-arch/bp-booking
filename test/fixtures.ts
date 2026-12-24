import type { OpeningRules } from '../src/domain/opening.js';

/** A Friday noon in Madrid. The bar opens every day from 20:00 to 02:00 and is closed on 2027-01-09. */
export const NOW = new Date('2027-01-08T11:00:00.000Z');
export const TONIGHT_AT_9 = '2027-01-08T20:00:00.000Z';
export const RULES: OpeningRules = {
  week: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, shifts: [{ opens_at: '20:00', closes_at: '02:00' }] })),
  closures: [{ date: '2027-01-09', shifts: [] }],
};
