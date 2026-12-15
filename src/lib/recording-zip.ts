// "Download recordings (zip)" on the auditor's All Calls page (2026-12-15). Pure rules and the
// download loop, no server or DOM imports; tested in scripts/recording-zip.test.ts.
//
// The zips are put together in the BROWSER, one part at a time, from short-lived signed links.
// The server only hands out the list and the links: it also runs live calling, and a week of Not
// Contacted recordings is over 2 GB. Recordings are WAV, about 1 MB a minute, stored as they are.
import type { XlsxSheet } from "./xlsx-export";
import { dispositionLabel, fmtSeconds } from "./call-audit";
import { istDateTime } from "./portfolio-feedback";
import { RECORDING_RETENTION_DAYS } from "./telephony/recording-marker";

/** Each zip stays under this, so a browser can build it without running out of memory. */
export const MAX_ZIP_BYTES = 400_000_000;
/** One selection covers at most this many recordings; past it the page asks for fewer days. */
export const MAX_ZIP_RECORDINGS = 20_000;
/** Links asked for at a time. They last minutes, so they are fetched just before use. */
export const LINK_BATCH = 24;
const PARALLEL = 4;
const TRIES = 3;

/** Why a call that points at a recording has no file we may hand over. */
export type MissingReason = "expired" | "mismatched" | "missing";

export const MISSING_TEXT: Record<MissingReason, string> = {
  expired: `Deleted, older than ${RECORDING_RETENTION_DAYS} days`,
  mismatched: "Recording belonged to another call, withheld",
  missing: "Recording not found",
};

/** One call that has (or had) a recording. */
export interface ZipCall {
  callId: string;
  /** Null when the call's recording reference is not one of ours. */
  recordingId: string | null;
  createdAt: string;
  agent: string;
  team: string | null;
  manager: string | null;
  customer: string | null;
  phone: string | null;
  loan: string | null;
  portfolio: string | null;
  outcome: string;
  reason: string | null;
  seconds: number | null;
  score: number | null;
  bytes: number;
  ext: string;
  missing: MissingReason | null;
}

/** What the ledger says about a recording → why it can't be handed over, or null when it can. */
export function missingReason(
  row: { recording_status: string | null; recording_object: string | null } | undefined,
): MissingReason | null {
  if (row?.recording_status === "stored" && row.recording_object) return null;
  if (row?.recording_status === "expired") return "expired";
  if (row?.recording_status === "mismatched") return "mismatched";
  return "missing";
}

/** Letters and digits of any script, everything else a hyphen: safe on Windows, Mac and Linux. */
export function safePart(text: string | null | undefined, max = 40): string {
  return [...(text ?? "").normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")]
    .slice(0, max)
    .join("")
    .replace(/^-+|-+$/g, "");
}

/** Voicemail is also "Not Contacted" in reports; the file name keeps the two apart. */
const outcomeName = (outcome: string) =>
  outcome === "voicemail" ? "Voicemail" : dispositionLabel(outcome);

/** "2026-12-10_14-32-05_Asha-Rao_LN123_Not-Contacted.wav", in IST as on the page. */
export function recordingFileName(c: ZipCall): string {
  const ist = new Date(new Date(c.createdAt).getTime() + 330 * 60_000).toISOString();
  return (
    [
      `${ist.slice(0, 10)}_${ist.slice(11, 19).replace(/:/g, "-")}`,
      safePart(c.agent),
      safePart(c.loan) || safePart(c.customer) || "Manual-call",
      safePart(outcomeName(c.outcome)),
    ]
      .filter(Boolean)
      .join("_") + `.${c.ext}`
  );
}

export interface ZipItem {
  call: ZipCall;
  name: string;
}
export interface ZipPart {
  items: ZipItem[];
  files: number;
  bytes: number;
}

/**
 * Split the calls, in order, into zips of at most `maxBytes`. Names are unique across every part,
 * ignoring case (Windows and Mac do), so parts can be unzipped into one folder. Calls whose
 * recording can't be given stay in the list: they go in the index, marked not included.
 */
export function planZips(calls: ZipCall[], maxBytes = MAX_ZIP_BYTES): ZipPart[] {
  const used = new Set<string>();
  const parts: ZipPart[] = [];
  let part: ZipPart | null = null;
  for (const call of calls) {
    const base = recordingFileName(call);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      name = base.replace(/(\.[^.]+)$/, `_${n}$1`);
    }
    used.add(name.toLowerCase());
    const bytes = call.missing ? 0 : call.bytes;
    if (!part || (part.files > 0 && part.bytes + bytes > maxBytes)) {
      part = { items: [], files: 0, bytes: 0 };
      parts.push(part);
    }
    part.items.push({ call, name });
    part.bytes += bytes;
    if (!call.missing) part.files++;
  }
  // Calls with nothing to give, left alone at the end, join the zip before them.
  const last = parts[parts.length - 1];
  if (parts.length > 1 && last.files === 0) {
    parts[parts.length - 2].items.push(...last.items);
    parts.pop();
  }
  return parts;
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return n > 0 ? `${Math.max(1, Math.round(n / 1e3))} KB` : "0 MB";
}

/** The index inside each zip: one row per call, saying whether its file is there. */
export function zipIndexSheet(items: ZipItem[], failed: Map<string, string>): XlsxSheet {
  return {
    name: "Recordings",
    headers: [
      "File",
      "Included",
      "Why not included",
      "Call Date",
      "Agent",
      "Team",
      "Manager",
      "Customer",
      "Phone",
      "Loan ID",
      "Portfolio",
      "Disposition",
      "Reason",
      "Talk Time",
      "Audit Score %",
    ],
    rows: items.map(({ call: c, name }) => {
      const why = failed.get(c.callId);
      return [
        why ? "" : name,
        why ? "No" : "Yes",
        why ?? "",
        istDateTime(c.createdAt),
        c.agent,
        c.team,
        c.manager,
        c.customer || "Manual call",
        c.phone,
        c.loan,
        c.portfolio,
        outcomeName(c.outcome),
        c.reason,
        fmtSeconds(c.seconds),
        c.score,
      ];
    }),
  };
}

/* ─── writing a zip ─────────────────────────────────────────────────────────── */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * An uncompressed zip, file by file. Each file is handed to a Blob straight away, which the
 * browser can keep on disk, so memory holds one recording at a time and not the whole zip.
 * No ZIP64: parts are far below its 4 GB / 65,535-file limits.
 */
export class StoredZip {
  private body: Blob[] = [];
  private directory: BlobPart[] = [];
  private offset = 0;
  private directorySize = 0;
  private count = 0;

  add(name: string, bytes: Uint8Array<ArrayBuffer>, modified: Date): void {
    const nameBytes = new TextEncoder().encode(name);
    const ist = new Date(modified.getTime() + 330 * 60_000);
    const time =
      (ist.getUTCHours() << 11) | (ist.getUTCMinutes() << 5) | (ist.getUTCSeconds() >> 1);
    const date =
      ((ist.getUTCFullYear() - 1980) << 9) | ((ist.getUTCMonth() + 1) << 5) | ist.getUTCDate();
    // Version needed … extra length: the fields both headers share.
    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, 20, true);
    shared.setUint16(2, 0x0800, true); // names are UTF-8
    shared.setUint16(6, time, true);
    shared.setUint16(8, date, true);
    shared.setUint32(10, crc32(bytes), true);
    shared.setUint32(14, bytes.length, true);
    shared.setUint32(18, bytes.length, true);
    shared.setUint16(22, nameBytes.length, true);

    const localSig = new Uint8Array([0x50, 0x4b, 3, 4]);
    this.body.push(new Blob([localSig, shared.buffer, nameBytes, bytes]));

    const head = new DataView(new ArrayBuffer(6));
    head.setUint32(0, 0x02014b50, true);
    head.setUint16(4, 20, true);
    const tail = new DataView(new ArrayBuffer(14)); // comment length … local header offset
    tail.setUint32(10, this.offset, true);
    this.directory.push(head.buffer, shared.buffer, tail.buffer, nameBytes);

    this.offset += 30 + nameBytes.length + bytes.length;
    this.directorySize += 46 + nameBytes.length;
    this.count++;
  }

  finish(): Blob {
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, this.directorySize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.body, ...this.directory, end.buffer], { type: "application/zip" });
  }
}

/* ─── building one part ─────────────────────────────────────────────────────── */

export interface ZipSources {
  /** recording id → signed link; a recording the server won't hand over is left out. */
  getLinks: (recordingIds: string[]) => Promise<Map<string, string>>;
  fetchBytes: (url: string, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
  /** The index as an .xlsx file. */
  makeIndex: (sheet: XlsxSheet) => Promise<Uint8Array<ArrayBuffer>>;
  /** Pause between tries; tests pass a no-op. */
  wait?: (ms: number) => Promise<void>;
}

export interface BuiltZip {
  /** Null when not one recording could be fetched: there is nothing worth saving. */
  blob: Blob | null;
  included: number;
  failed: { item: ZipItem; why: string }[];
}

export const INDEX_NAME = "_index.xlsx";

/**
 * Fetch one part's recordings and zip them with their index. A recording that can't be fetched
 * after a few tries is reported in `failed` and in the index, never skipped silently. Rejects with
 * an AbortError when cancelled, and with the server's own message when links are refused outright
 * (signed out, downloads paused).
 */
export async function buildZip(
  part: ZipPart,
  src: ZipSources,
  signal: AbortSignal,
  onProgress: (done: number, bytes: number) => void,
): Promise<BuiltZip> {
  const wait = src.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const zip = new StoredZip();
  const why = new Map<string, string>();
  const todo: ZipItem[] = [];
  for (const item of part.items) {
    if (item.call.missing) why.set(item.call.callId, MISSING_TEXT[item.call.missing]);
    else todo.push(item);
  }
  let included = 0;
  let done = 0;
  let bytesDone = 0;

  const fetchOne = async (
    item: ZipItem,
    first: string | undefined,
  ): Promise<Uint8Array<ArrayBuffer> | null> => {
    const id = item.call.recordingId as string;
    let url = first;
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      signal.throwIfAborted();
      try {
        // A link may have run out while earlier files downloaded; every retry gets a new one.
        if (attempt > 1) url = (await src.getLinks([id])).get(id);
        if (!url) return null;
        const bytes = await src.fetchBytes(url, signal);
        // A short file is a cut-off download; only compared when the size was recorded.
        if (bytes.length > 0 && (!item.call.bytes || bytes.length === item.call.bytes)) {
          return bytes;
        }
      } catch {
        signal.throwIfAborted();
      }
      if (attempt < TRIES) await wait(attempt * 1000);
    }
    return null;
  };

  const linksFor = async (ids: string[]) => {
    for (let attempt = 1; ; attempt++) {
      signal.throwIfAborted();
      try {
        return await src.getLinks(ids);
      } catch (e) {
        if (attempt === TRIES) throw e;
        await wait(attempt * 1000);
      }
    }
  };

  for (let i = 0; i < todo.length; i += LINK_BATCH) {
    const batch = todo.slice(i, i + LINK_BATCH);
    const links = await linksFor(batch.map((x) => x.call.recordingId as string));
    let next = 0;
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        while (next < batch.length) {
          const item = batch[next++];
          const bytes = await fetchOne(item, links.get(item.call.recordingId as string));
          if (bytes) {
            zip.add(item.name, bytes, new Date(item.call.createdAt));
            included++;
            bytesDone += bytes.length;
          } else {
            why.set(item.call.callId, "Could not be downloaded");
          }
          onProgress(++done, bytesDone);
        }
      }),
    );
  }
  signal.throwIfAborted();
  const failed = part.items
    .filter((x) => why.has(x.call.callId))
    .map((item) => ({ item, why: why.get(item.call.callId) as string }));
  if (included === 0) return { blob: null, included, failed };
  zip.add(INDEX_NAME, await src.makeIndex(zipIndexSheet(part.items, why)), new Date());
  return { blob: zip.finish(), included, failed };
}
