/**
 * Shared calculation core of Controle Production.
 *
 * Every business calculation lives here ONCE and is used by every page (browser) and by the server (Node).
 * Rules: pure functions only (no React, no DOM, no network), imports with their `.ts` extension so that
 * Node runs these files directly. Tests: `npm test` (tests/*.test.ts).
 *
 *   dates.ts       dates, ISO weeks, French date texts
 *   activities.ts  activity lines: status, trades per worker, waiting items, equipment text
 *   manpower.ts    effectif (staffing) and man-hours
 *   weight.ts      weight of the repères, weight worked per day
 *   progress.ts    fabrication stages, tank status, weighted progress
 *   partprogress.ts progress entered part by part: stage weights per project, figures, add / edit parts
 *   partstore.ts   storage of that progress: one document per tank, weights per project, safe concurrent saves
 *   tanks.ts      one identity per tank shared by every module, activity per tank, reports vs Excel
 *   merge.ts       merging two versions of a report saved at the same time, summary of the changes
 *   planning.ts    planned vs actual progress, forecast from the pace of the weekly files
 *   costs.ts       labour cost from the hours and the rates per trade
 */
export * from './dates.ts';
export * from './activities.ts';
export * from './manpower.ts';
export * from './weight.ts';
export * from './progress.ts';
export * from './tanks.ts';
export * from './merge.ts';
export * from './planning.ts';
export * from './costs.ts';
export * from './performance.ts';
export * from './monthly.ts';
export * from './figures.ts';
export * from './history.ts';
export * from './partprogress.ts';
export * from './partstore.ts';
export * from './partweeks.ts';
export * from './partsite.ts';
export * from './partlink.ts';
export * from './calendar.ts';
export * from './schedule.ts';
export * from './tank3d.ts';
export * from './reconcile.ts';
export * from './journey.ts';
