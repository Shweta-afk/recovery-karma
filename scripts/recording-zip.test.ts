// The auditor's "Download recordings (zip)": names, splitting, the zip itself and what happens to
// recordings that can't be fetched. Run: bun test scripts/
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { crc32 as nodeCrc32 } from "node:zlib";
import {
  INDEX_NAME,
  StoredZip,
  buildZip,
  crc32,
  missingReason,
  planZips,
  recordingFileName,
  safePart,
  zipIndexSheet,
  type ZipCall,
  type ZipSources,
} from "../src/lib/recording-zip";
import { NC_FILTER, OUTCOME_LABEL, isAnswered, outcomesForFilter } from "../src/lib/call-audit";
import { readZipEntries } from "../src/lib/telephony/recording-file";
import type { XlsxSheet } from "../src/lib/xlsx-export";

const call = (id: string, over: Partial<ZipCall> = {}): ZipCall => ({
  callId: id,
  recordingId: `rec-${id}`,
  createdAt: "2026-12-10T09:02:05Z",
  agent: "Asha Rao",
  team: "Team A",
  manager: "M",
  customer: "Ravi Kumar",
  phone: "9876543210",
  loan: "LN/123",
  portfolio: "P",
  outcome: "no_answer",
  reason: null,
  seconds: 65,
  score: null,
  bytes: 4,
  ext: "wav",
  missing: null,
  ...over,
});

const bytesOf = (s: string) => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;

function sources(files: Record<string, string>, over: Partial<ZipSources> = {}) {
  const sheets: XlsxSheet[] = [];
  const src: ZipSources = {
    getLinks: async (ids) => new Map(ids.filter((id) => id in files).map((id) => [id, id])),
    fetchBytes: async (url) => bytesOf(files[url]),
    makeIndex: async (sheet) => {
      sheets.push(sheet);
      return bytesOf("index");
    },
    wait: async () => {},
    ...over,
  };
  return { src, sheets };
}
const run = (calls: ZipCall[], src: ZipSources, signal = new AbortController().signal) =>
  buildZip(planZips(calls)[0], src, signal, () => {});
const entries = async (blob: Blob) => readZipEntries(Buffer.from(await blob.arrayBuffer()));

describe("the Not Contacted filter", () => {
  test("NC is every disposition labelled Not Contacted, and nothing else", () => {
    const labelled = Object.keys(OUTCOME_LABEL).filter((o) => OUTCOME_LABEL[o] === "Not Contacted");
    expect(outcomesForFilter(NC_FILTER).sort()).toEqual(labelled.sort());
    expect(outcomesForFilter("paid")).toEqual(["paid"]);
    expect(isAnswered({ outcome: "voicemail" })).toBe(false);
    expect(isAnswered({ outcome: "paid" })).toBe(true);
  });
});

describe("which recordings may be given", () => {
  test("only a stored file", () => {
    const row = (recording_status: string | null, recording_object: string | null = "a/b.wav") => ({
      recording_status,
      recording_object,
    });
    expect(missingReason(row("stored"))).toBeNull();
    expect(missingReason(row("stored", null))).toBe("missing");
    expect(missingReason(row("mismatched"))).toBe("mismatched");
    expect(missingReason(row("expired", null))).toBe("expired");
    expect(missingReason(row(null))).toBe("missing");
    expect(missingReason(undefined)).toBe("missing");
  });
});

describe("file names", () => {
  test("IST time, agent, loan and disposition", () => {
    expect(recordingFileName(call("1"))).toBe(
      "2026-12-10_14-32-05_Asha-Rao_LN-123_Not-Contacted.wav",
    );
    expect(recordingFileName(call("1", { loan: null, outcome: "voicemail" }))).toBe(
      "2026-12-10_14-32-05_Asha-Rao_Ravi-Kumar_Voicemail.wav",
    );
    expect(recordingFileName(call("1", { loan: " ", customer: null }))).toContain("Manual-call");
  });
  test("nothing a disk or an unzipper would trip on", () => {
    expect(safePart('../..\\x:*?"<>|\n')).toBe("x");
    expect(safePart("आशा राव")).toBe("आशा-राव");
    expect(safePart("a".repeat(99))).toHaveLength(40);
  });
  test("same second, agent and loan still get different names, across zips too", () => {
    const parts = planZips([call("1"), call("2", { agent: "ASHA RAO" }), call("3")], 8);
    const names = parts.flatMap((p) => p.items.map((i) => i.name.toLowerCase()));
    expect(parts).toHaveLength(2);
    expect(new Set(names).size).toBe(3);
    expect(names[2]).toEndWith("_3.wav");
  });
});

describe("splitting", () => {
  test("every call lands in exactly one zip, in order, under the limit", () => {
    const calls = Array.from({ length: 50 }, (_, i) => call(String(i), { bytes: 30 + (i % 7) }));
    const parts = planZips(calls, 100);
    expect(parts.flatMap((p) => p.items.map((i) => i.call.callId))).toEqual(
      calls.map((c) => c.callId),
    );
    for (const p of parts) expect(p.bytes).toBeLessThanOrEqual(100);
  });
  test("one recording over the limit gets its own zip", () => {
    expect(planZips([call("1", { bytes: 500 }), call("2")], 100).map((p) => p.files)).toEqual([
      1, 1,
    ]);
  });
  test("calls without a file never make a zip of their own", () => {
    const gone = call("3", { missing: "expired", bytes: 0 });
    expect(planZips([call("1"), call("2"), gone], 4).map((p) => p.items.length)).toEqual([1, 2]);
    expect(planZips([])).toEqual([]);
  });
});

describe("the zip", () => {
  test("checksum matches zlib's", () => {
    const b = crypto.getRandomValues(new Uint8Array(5000));
    expect(crc32(b)).toBe(nodeCrc32(b));
  });
  test("a standard unzipper reads it back, Hindi names included", async () => {
    const zip = new StoredZip();
    zip.add("आशा.wav", bytesOf("one"), new Date("2026-12-10T09:02:05Z"));
    zip.add("b.wav", bytesOf("second"), new Date("2026-12-10T09:02:05Z"));
    // An outside reader too, where there is one. Railway's build machine has no Python.
    if (Bun.which("python3")) {
      const path = `${process.env.TMPDIR ?? "/tmp"}/recording-zip-test-${process.pid}.zip`;
      await Bun.write(path, zip.finish());
      const out = Bun.spawnSync([
        "python3",
        "-c",
        "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(ascii([(i.filename,z.read(i).decode(),i.date_time) for i in z.infolist()]))",
        path,
      ]);
      await Bun.file(path).delete();
      expect(out.exitCode).toBe(0);
      expect(out.stdout.toString()).toContain("'one', (2026, 12, 10, 14, 32, 4))");
    }
    const read = readZipEntries(Buffer.from(await zip.finish().arrayBuffer()));
    expect(read.map((e) => [e.name, e.data.toString()])).toEqual([
      ["आशा.wav", "one"],
      ["b.wav", "second"],
    ]);
  });
});

describe("building a zip", () => {
  test("recordings plus an index", async () => {
    const { src, sheets } = sources({ "rec-1": "aaaa", "rec-2": "bbbb" });
    const zip = await run([call("1"), call("2", { loan: "LN9" })], src);
    expect(zip.included).toBe(2);
    expect(zip.failed).toEqual([]);
    const names = (await entries(zip.blob as Blob)).map((e) => e.name);
    expect(names).toHaveLength(3);
    expect(names).toContain(INDEX_NAME);
    expect(sheets[0].rows.map((r) => r[1])).toEqual(["Yes", "Yes"]);
    expect(names).toContain(sheets[0].rows[0][0] as string);
  });

  test("a withheld, refused, broken or cut-short recording is reported, never counted", async () => {
    const { src, sheets } = sources(
      { "rec-1": "aaaa", "rec-3": "aa", "rec-4": "aaaa" },
      {
        fetchBytes: async (url) => {
          if (url === "rec-4") throw new Error("network");
          return bytesOf(url === "rec-3" ? "aa" : "aaaa");
        },
      },
    );
    const calls = [
      call("1"),
      call("2"), // the server gives no link
      call("3"), // half the expected size
      call("4"), // never downloads
      call("5", { missing: "mismatched", bytes: 0 }),
    ];
    const zip = await run(calls, src);
    expect(zip.included).toBe(1);
    expect(zip.failed.map((f) => f.item.call.callId)).toEqual(["2", "3", "4", "5"]);
    expect(await entries(zip.blob as Blob)).toHaveLength(2);
    expect(sheets[0].rows.map((r) => r[1])).toEqual(["Yes", "No", "No", "No", "No"]);
    expect(sheets[0].rows[4][0]).toBe("");
  });

  test("a withheld recording is never even asked for", async () => {
    const asked: string[] = [];
    const { src } = sources({ "rec-1": "aaaa", "rec-2": "aaaa" });
    const getLinks = src.getLinks;
    src.getLinks = (ids) => (asked.push(...ids), getLinks(ids));
    await run([call("1"), call("2", { missing: "mismatched" })], src);
    expect(asked).toEqual(["rec-1"]);
  });

  test("retries with a fresh link", async () => {
    let tries = 0;
    const { src } = sources(
      { "rec-1": "aaaa" },
      {
        fetchBytes: async () => {
          if (++tries < 3) throw new Error("expired link");
          return bytesOf("aaaa");
        },
      },
    );
    expect((await run([call("1")], src)).included).toBe(1);
  });

  test("nothing fetched means no zip", async () => {
    const zip = await run([call("1")], sources({}).src);
    expect(zip.blob).toBeNull();
    expect(zip.failed).toHaveLength(1);
  });

  test("a refusal (paused downloads) and a cancel both stop the zip", async () => {
    const refused = sources(
      {},
      {
        getLinks: async () => {
          throw new Error("Downloads & exports is paused");
        },
      },
    );
    await expect(run([call("1")], refused.src)).rejects.toThrow("paused");

    const controller = new AbortController();
    const { src } = sources(
      {},
      {
        getLinks: async (ids) => new Map(ids.map((id) => [id, id])),
        fetchBytes: async () => {
          controller.abort();
          return bytesOf("aaaa");
        },
      },
    );
    await expect(run([call("1"), call("2")], src, controller.signal)).rejects.toThrow();
  });
});

test("the index names every column it fills", () => {
  const sheet = zipIndexSheet(planZips([call("1")])[0].items, new Map());
  expect(sheet.rows[0]).toHaveLength(sheet.headers.length);
});

test("both server actions check the caller and the downloads pause", () => {
  const src = readFileSync("src/lib/call-audit.server.ts", "utf8");
  for (const name of ["listRecordingsForZip", "getRecordingZipLinks"]) {
    const body = src.slice(src.indexOf(`export const ${name}`)).split("\nexport const ")[0];
    const handler = body.slice(body.indexOf(".handler("));
    expect(handler).toContain("requireViewer(data.accessToken)");
    expect(handler).toContain('requireService(caller.clientId, "downloads")');
  }
  expect(src).toContain('.eq("client_id", clientId)\n        .in("id", chunk)');
});
