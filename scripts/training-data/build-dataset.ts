// Builds the training dataset from SamvadX's own recorded calls (user, 2026-12-07).
// Runs on any computer with bun + Python (Mac or Windows); see docs/TRAINING_DATA.md.
//
//   bun scripts/training-data/build-dataset.ts --dry-run              counts only, downloads nothing
//   bun scripts/training-data/build-dataset.ts --limit 300            first sample
//   bun scripts/training-data/build-dataset.ts                        everything not done yet
//
// For each recorded, answered call: download the recording from our private Storage bucket,
// transcribe it ON THIS COMPUTER with an open model (transcribe.py), sort it into a bucket
// (src/lib/training-data/screening.ts), hide personal details, and append one line to
// <out>/calls.jsonl. Audio is deleted after transcription unless --keep-audio. Re-running skips
// calls already done. Reads only; changes nothing in the database.
//
// Personal data: the output holds borrowers' words (redacted) and, with --keep-audio, their
// voices. Keep it on an encrypted company computer, never in this repo or a shared drive.

import { createClient } from "@supabase/supabase-js";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  guessAgentChannel,
  preScreen,
  redact,
  screenCall,
  type AuditInfo,
  type Bucket,
  type Segment,
} from "../../src/lib/training-data/screening";

const BUCKET = "call-recordings";
const RETENTION_DAYS = 120;

// ---------- arguments ----------
const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string, dflt?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt;
};
const DRY = flag("dry-run");
const KEEP_AUDIO = flag("keep-audio");
const LIMIT = Number(opt("limit", "0")) || Infinity;
const MIN_SECONDS = Number(opt("min-seconds", "60"));
const OUT = resolve(opt("out", join(homedir(), "samvadx-training-data"))!);
const PYTHON = opt("python", process.platform === "win32" ? "python" : "python3")!;
const MODEL = opt("model", "large-v3-turbo")!;
const LANGUAGE = opt("language");
const SINCE = opt("since"); // YYYY-MM-DD

if (OUT.startsWith(resolve(process.cwd()))) {
  console.error(
    "Refusing to write inside the project folder: borrowers' data must never be committed. Use --out elsewhere.",
  );
  process.exit(1);
}

const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (in .env.local).");
  process.exit(1);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- newer tables aren't in the generated types
const db = createClient(url, key, { auth: { persistSession: false } }) as any;

// ---------- load candidates ----------
interface Candidate {
  ledgerId: string;
  clientId: string;
  startedAt: string;
  durationSeconds: number;
  recordingPath: string;
  providerCallId: string | null;
  callLogId: string | null;
  outcome: string | null;
  debtorName: string | null;
  audit: AuditInfo | null;
}

async function pageAll<T>(
  build: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

async function inChunks<T>(ids: string[], fetch: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 200) out.push(...(await fetch(ids.slice(i, i + 200))));
  return out;
}

async function loadCandidates(): Promise<Candidate[]> {
  type Ledger = {
    id: string;
    client_id: string;
    started_at: string;
    duration_seconds: number;
    recording_path: string;
    provider_call_id: string | null;
  };
  const ledger = await pageAll<Ledger>((from, to) => {
    let q = db
      .from("telephony_calls")
      .select("id, client_id, started_at, duration_seconds, recording_path, provider_call_id")
      .eq("recording_status", "stored")
      .eq("status", "completed")
      .gte("duration_seconds", MIN_SECONDS)
      .not("recording_path", "is", null)
      .order("started_at", { ascending: true })
      .range(from, to);
    if (SINCE) q = q.gte("started_at", `${SINCE}T00:00:00+05:30`);
    return q;
  });

  const pids = [...new Set(ledger.map((l) => l.provider_call_id).filter((x): x is string => !!x))];
  type Log = {
    id: string;
    provider_call_id: string;
    outcome: string | null;
    debtor_id: string | null;
  };
  const logs = await inChunks<Log>(pids, async (c) => {
    const { data, error } = await db
      .from("call_logs")
      .select("id, provider_call_id, outcome, debtor_id")
      .in("provider_call_id", c);
    if (error) throw new Error(error.message);
    return data ?? [];
  });
  const logByPid = new Map(logs.map((l) => [l.provider_call_id, l]));

  type Audit = {
    call_log_id: string;
    final_percent: number | null;
    fatal: boolean | null;
    exemplary: boolean | null;
    revision: number | null;
  };
  const audits = await inChunks<Audit>(
    logs.map((l) => l.id),
    async (c) => {
      const { data, error } = await db
        .from("call_audits")
        .select("call_log_id, final_percent, fatal, exemplary, revision")
        .in("call_log_id", c);
      if (error) return []; // auditor portal not set up: no audits
      return data ?? [];
    },
  );
  const auditByLog = new Map<string, Audit>();
  for (const a of audits) {
    const prev = auditByLog.get(a.call_log_id);
    if (!prev || (a.revision ?? 0) > (prev.revision ?? 0)) auditByLog.set(a.call_log_id, a);
  }

  const debtorIds = [...new Set(logs.map((l) => l.debtor_id).filter((x): x is string => !!x))];
  const debtors = await inChunks<{ id: string; name: string | null }>(debtorIds, async (c) => {
    const { data, error } = await db.from("debtors").select("id, name").in("id", c);
    if (error) throw new Error(error.message);
    return data ?? [];
  });
  const nameById = new Map(debtors.map((d) => [d.id, d.name]));

  return ledger.map((l) => {
    const log = l.provider_call_id ? logByPid.get(l.provider_call_id) : undefined;
    const a = log ? auditByLog.get(log.id) : undefined;
    return {
      ledgerId: l.id,
      clientId: l.client_id,
      startedAt: l.started_at,
      durationSeconds: l.duration_seconds,
      recordingPath: l.recording_path,
      providerCallId: l.provider_call_id,
      callLogId: log?.id ?? null,
      outcome: log?.outcome ?? null,
      debtorName: log?.debtor_id ? (nameById.get(log.debtor_id) ?? null) : null,
      audit: a
        ? { finalPercent: a.final_percent, fatal: !!a.fatal, exemplary: !!a.exemplary }
        : null,
    };
  });
}

// ---------- transcription worker ----------
type WorkerReply = {
  path: string;
  language?: string;
  channels?: { start: number; end: number; text: string }[][];
  error?: string;
};

function startWorker() {
  const args = [join(import.meta.dir, "transcribe.py"), "--model", MODEL];
  if (LANGUAGE) args.push("--language", LANGUAGE);
  const child = spawn(PYTHON, args, { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout! });
  const waiting: ((r: WorkerReply & { ready?: boolean }) => void)[] = [];
  lines.on("line", (line) => {
    let msg: WorkerReply & { ready?: boolean };
    try {
      msg = JSON.parse(line);
    } catch {
      return; // library chatter
    }
    waiting.shift()?.(msg);
  });
  const next = () => new Promise<WorkerReply & { ready?: boolean }>((res) => waiting.push(res));
  child.on("exit", (code) => {
    if (code)
      console.error(
        `Transcriber stopped (exit ${code}). Is faster-whisper installed? See docs/TRAINING_DATA.md.`,
      );
    for (const w of waiting.splice(0)) w({ path: "", error: "transcriber exited" });
  });
  return {
    ready: next(),
    transcribe(path: string) {
      const p = next();
      child.stdin!.write(`${path}\n`);
      return p;
    },
    stop() {
      child.stdin!.end();
    },
  };
}

// ---------- helpers ----------
const istDay = (iso: string) =>
  new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const hours = (s: number) => (s / 3600).toFixed(1);

function doneIds(file: string): Set<string> {
  if (!existsSync(file)) return new Set();
  const ids = new Set<string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      ids.add(JSON.parse(line).ledgerId);
    } catch {
      /* a half-written last line from a crash: redo that call */
    }
  }
  return ids;
}

function mergeChannels(channels: Segment[][]): Segment[] {
  if (channels.length < 2) return channels[0] ?? [];
  const agent = guessAgentChannel(channels);
  return channels
    .flatMap((segs, i) =>
      segs.map((s) => ({
        ...s,
        speaker: agent == null ? null : i === agent ? ("agent" as const) : ("borrower" as const),
      })),
    )
    .sort((a, b) => a.start - b.start);
}

// ---------- main ----------
async function main() {
  console.log(
    `Loading recorded calls of ${MIN_SECONDS}s or more${SINCE ? ` since ${SINCE}` : ""}…`,
  );
  const all = await loadCandidates();
  const callsFile = join(OUT, "calls.jsonl");
  const done = doneIds(callsFile);
  const todo = all.filter((c) => !done.has(c.ledgerId) && preScreen(c) !== "never_use");

  const pre = { never_use: 0, candidate_good: 0, candidate: 0 };
  for (const c of all) pre[preScreen(c)]++;
  const expiringSoon = all.filter(
    (c) => Date.now() - new Date(c.startedAt).getTime() > (RETENTION_DAYS - 30) * 86_400_000,
  ).length;
  console.log(
    [
      `Recorded calls: ${all.length} (${hours(all.reduce((n, c) => n + c.durationSeconds, 0))} h)`,
      `  fatal audit, skipped:         ${pre.never_use}`,
      `  likely good examples:         ${pre.candidate_good}`,
      `  to screen after transcribing: ${pre.candidate}`,
      `  with an audit:                ${all.filter((c) => c.audit).length}`,
      `Already done: ${done.size}. To do now: ${Math.min(todo.length, LIMIT)} of ${todo.length}.`,
      expiringSoon
        ? `⚠ ${expiringSoon} of these recordings are deleted within 30 days (${RETENTION_DAYS}-day rule).`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  if (DRY) return;

  mkdirSync(OUT, { recursive: true });
  const work = join(tmpdir(), "samvadx-td");
  mkdirSync(work, { recursive: true });
  const worker = startWorker();
  console.log(`Loading speech model "${MODEL}" (the first run downloads it, ~1.6 GB)…`);
  const r = await worker.ready;
  if (r.error) process.exit(1);

  let stopping = false;
  process.on("SIGINT", () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log("\nStopping after this call (Ctrl+C again to quit now)…");
  });

  const counts: Record<Bucket | "error", number> = {
    never_use: 0,
    good_example: 0,
    borrower_questions: 0,
    hearing_only: 0,
    pending: 0,
    error: 0,
  };
  const started = Date.now();
  let audioSeconds = 0;
  const batch = todo.slice(0, LIMIT);
  for (const [i, c] of batch.entries()) {
    if (stopping) break;
    const ext = c.recordingPath.split(".").pop() || "wav";
    const local = join(work, `${c.ledgerId}.${ext}`);
    let reply: WorkerReply;
    try {
      const { data, error } = await db.storage.from(BUCKET).download(c.recordingPath);
      if (error || !data) throw new Error(error?.message ?? "no file");
      writeFileSync(local, Buffer.from(await data.arrayBuffer()));
      reply = await worker.transcribe(local);
    } catch (e) {
      reply = { path: local, error: e instanceof Error ? e.message : String(e) };
    }
    if (reply.error || !reply.channels) {
      counts.error++;
      console.warn(`  ${c.ledgerId}: ${reply.error}`);
      rmSync(local, { force: true });
      continue;
    }

    const segments = mergeChannels(reply.channels);
    const s = screenCall(
      { durationSeconds: c.durationSeconds, outcome: c.outcome, audit: c.audit },
      segments,
    );
    const names = c.debtorName ? [c.debtorName] : [];
    const record = {
      ledgerId: c.ledgerId,
      callLogId: c.callLogId,
      clientId: c.clientId,
      day: istDay(c.startedAt),
      durationSeconds: c.durationSeconds,
      outcome: c.outcome,
      audit: c.audit,
      bucket: s.bucket,
      reasons: s.reasons,
      banned: s.hits.map((h) => ({
        category: h.category,
        phrase: h.phrase,
        speaker: h.speaker,
        at: h.at,
      })),
      topics: s.topics,
      words: s.quality?.words ?? 0,
      speechRatio: s.quality ? Number(s.quality.speechRatio.toFixed(2)) : 0,
      language: reply.language ?? null,
      channels: reply.channels.length,
      segments: segments.map((g) => ({
        start: g.start,
        end: g.end,
        speaker: g.speaker ?? null,
        text: redact(g.text, names),
      })),
      model: MODEL,
      screenedAt: new Date().toISOString(),
    };
    appendFileSync(callsFile, `${JSON.stringify(record)}\n`);
    counts[s.bucket]++;
    audioSeconds += c.durationSeconds;

    if (KEEP_AUDIO && s.bucket !== "never_use") {
      const dir = join(OUT, "audio", s.bucket);
      mkdirSync(dir, { recursive: true });
      renameSync(local, join(dir, `${c.ledgerId}.${ext}`));
    } else {
      rmSync(local, { force: true });
    }

    const secs = (Date.now() - started) / 1000;
    const speed = audioSeconds / Math.max(1, secs);
    const left =
      batch.slice(i + 1).reduce((n, x) => n + x.durationSeconds, 0) / Math.max(0.01, speed);
    console.log(
      `${i + 1}/${batch.length}  ${s.bucket.padEnd(18)} ${c.durationSeconds}s  ${s.reasons.join(", ")}  [${speed.toFixed(1)}× real time, ~${Math.round(left / 60)} min left]`,
    );
  }
  worker.stop();

  const summary = {
    finishedAt: new Date().toISOString(),
    model: MODEL,
    processed: counts,
    totalDone: doneIds(callsFile).size,
  };
  writeFileSync(join(OUT, "last-run.json"), JSON.stringify(summary, null, 2));
  console.log("\nThis run:", counts);
  console.log(`Results: ${callsFile}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
