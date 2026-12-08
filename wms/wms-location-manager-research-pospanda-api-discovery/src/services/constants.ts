/**
 * Central safety limit for one batch location generation run.
 * Checked before any DB writes.
 */
export const MAX_LOCATION_GENERATION_COUNT = 100_000;
