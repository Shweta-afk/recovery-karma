// Pure rule for deleting a team (team-store.ts deleteTeam).

/** Why a team can't be deleted yet: it still owns portfolios (open or closed — every portfolio
 *  keeps its team, so the database refuses the delete). Null = it can go. Tested in
 *  scripts/team-delete.test.ts. */
export function teamDeleteBlocker(portfolios: number): string | null {
  if (portfolios <= 0) return null;
  return `This team still has ${portfolios} portfolio${portfolios === 1 ? "" : "s"} (open or closed). Move ${portfolios === 1 ? "it" : "them"} to another team first, then delete the team.`;
}
