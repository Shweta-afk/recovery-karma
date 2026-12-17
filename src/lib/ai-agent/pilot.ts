// Kept apart from sarvam-rules.ts, which uses node:crypto: company-features.server.ts reads this
// and its plain functions are loaded by the browser on every page.

/** The only companies AI calls may be made for during the pilot (user, 2026-12-15: Axiotta
 *  Technologies only; nothing about it shows on any company's own screens). Checked on the server
 *  when a call is placed and again when it is dialled. */
export const AI_PILOT_COMPANY_IDS: ReadonlySet<string> = new Set([
  "0a3aedc6-4227-455c-8c89-6821194e2442", // Axiotta Technologies Private Limited
]);
