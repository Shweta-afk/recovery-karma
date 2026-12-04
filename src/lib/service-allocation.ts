// The agreement listing what SamvadX has given a company for calling — numbers, lines, extensions
// (user, 2026-12-03). Pure text, tested in scripts/service-allocation.test.ts. It is saved as an
// ordinary company document (contract_documents), so sending, viewing and signing already work.
// The text is frozen when created; `allocationChanged` says when a fresh one is due.

/** "079 6926 3760" — numbers are stored as 10 digits without the leading 0. */
const formatNumber = (n: string) =>
  n.length === 10 ? `0${n.slice(0, 2)} ${n.slice(2, 6)} ${n.slice(6)}` : n;

/** Also how one is told apart from a company's other documents — don't reword casually. */
export const ALLOCATION_TITLE = "Calling Services Schedule";

export const isAllocation = (d: { title: string }) => d.title === ALLOCATION_TITLE;

export interface Allocation {
  numbers: string[];
  /** Calls the company can have going at the same time. */
  lines: number;
  extensions: Array<{ extension: string; name: string; role: string }>;
}

const cell = (s: string) => s.replace(/[|{}*\n]/g, " ").trim() || "—";

/** Three numbers to a row, so a company's list fits on a page. */
const numberRows = (numbers: string[]) => {
  const rows: string[] = [];
  for (let i = 0; i < numbers.length; i += 3) {
    const row = [0, 1, 2].map((k) => (numbers[i + k] ? formatNumber(numbers[i + k]) : " "));
    rows.push(`| ${row.join(" | ")} |`);
  }
  return rows.join("\n");
};

/** Template text; {{placeholders}} are the contract ones (contract-template.ts). */
export function allocationTemplate(a: Allocation): string {
  const numbers = [...a.numbers].sort();
  const extensions = [...a.extensions].sort((x, y) => x.extension.localeCompare(y.extension));
  return `# ${ALLOCATION_TITLE}

This schedule records the calling services {{supplier_legal_name}} has provided to {{company_legal_name}} for use on SamvadX, as on {{effective_date}}.

## Summary

| **Provided** | **Quantity** |
| Phone numbers | ${numbers.length} |
| Calling lines (calls at the same time) | ${a.lines} |
| Extensions | ${extensions.length} |

## Phone numbers

${numbers.length ? numberRows(numbers) : "None."}

## Extensions

${extensions.length ? ["| **Extension** | **Given to** | **Role** |", ...extensions.map((e) => `| ${cell(e.extension)} | ${cell(e.name)} | ${cell(e.role)} |`)].join("\n") : "None."}

## Acknowledgement

By signing this schedule in SamvadX, {{company_legal_name}} confirms that it has received the services listed above.

@footer {{supplier_legal_name}} — ${ALLOCATION_TITLE}`;
}

/** Has anything in the lists changed since this document was made? Dates and names of the parties
 *  don't count: only the tables are compared. */
export function allocationChanged(savedBody: string, a: Allocation): boolean {
  const rows = (t: string) =>
    t
      .split("\n")
      .filter((l) => l.startsWith("|"))
      .join("\n");
  return rows(savedBody) !== rows(allocationTemplate(a));
}
