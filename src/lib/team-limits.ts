/** A manager can own more than one team (e.g. split by portfolio/vertical) — capped so the team
 *  switcher on Team Activity and the picker on Portfolio Upload stay usable. Shared by the browser
 *  store (team-store.ts) and the superadmin's server action (company-teams.server.ts). */
export const MAX_TEAMS_PER_MANAGER = 4;
