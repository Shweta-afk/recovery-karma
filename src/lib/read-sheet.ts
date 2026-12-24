// Browser-side: the first sheet of an .xlsx, or a .csv, as rows of text. exceljs loads on demand.
import { parseCsvText } from "./utils";

export async function readSheet(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) return parseCsvText((await file.text()).replace(/^\uFEFF/, ""));
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Choose an Excel (.xlsx) or CSV file.");
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch {
    throw new Error("This Excel file could not be opened.");
  }
  const rows: string[][] = [];
  wb.worksheets[0]?.eachRow((row) => {
    const out: string[] = [];
    for (let i = 1; i <= row.cellCount; i++) {
      const v = row.getCell(i).value;
      // A formula's worked-out value, not its text.
      const plain = v && typeof v === "object" && "result" in v ? v.result : null;
      out.push(plain != null ? String(plain) : row.getCell(i).text);
    }
    rows.push(out);
  });
  return rows;
}
