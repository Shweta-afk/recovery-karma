/** The 10 digits of an Indian mobile number however it was typed (+91, 0, spaces), or null. */
export function indianMobile(raw: string): string | null {
  const m = /^(?:91|0)?([6-9]\d{9})$/.exec(raw.replace(/[\s()+-]/g, ""));
  return m ? m[1] : null;
}
