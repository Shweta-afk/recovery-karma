// Downloads every recording behind All Calls' filters as zips (2026-12-15). Rules, the zip writer
// and the download loop: src/lib/recording-zip.ts. Server: listRecordingsForZip and
// getRecordingZipLinks in call-audit.server.ts.
import { useEffect, useRef, useState } from "react";
import { Check, Download, Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import {
  getRecordingZipLinks,
  listRecordingsForZip,
  type AuditFilters,
} from "@/lib/call-audit.server";
import { downloadBlob } from "@/lib/download-capture";
import { istDateTime } from "@/lib/portfolio-feedback";
import {
  MAX_ZIP_BYTES,
  MAX_ZIP_RECORDINGS,
  buildZip,
  formatBytes,
  planZips,
  type BuiltZip,
  type ZipCall,
  type ZipPart,
  type ZipSources,
} from "@/lib/recording-zip";
import { RECORDING_RETENTION_DAYS } from "@/lib/telephony/recording-marker";
import { xlsxBytes } from "@/lib/xlsx-export";

interface Plan {
  matching: number;
  withRecording: number;
  parts: ZipPart[];
}
type PartState =
  | { step: "running"; done: number; bytes: number }
  | { step: "done"; included: number; failed: BuiltZip["failed"] }
  | { step: "error"; message: string };

const PAGE = 1000;
const count = (n: number) => n.toLocaleString("en-IN");
const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;

const sources: ZipSources = {
  getLinks: async (recordingIds) => {
    const links = await getRecordingZipLinks({
      data: { accessToken: await getAccessToken(), recordingIds },
    });
    return new Map(links.map((l) => [l.recordingId, l.url]));
  },
  fetchBytes: async (url, signal) => {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error("Recording not available");
    return new Uint8Array(await res.arrayBuffer());
  },
  makeIndex: async (sheet) => new Uint8Array(await xlsxBytes([sheet])),
};

export function DownloadRecordingsButton({ filters }: { filters: AuditFilters }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="h-9 gap-1.5 text-xs"
        onClick={() => setOpen(true)}
      >
        <Download className="h-3.5 w-3.5" />
        Download recordings (zip)
      </Button>
      {open && <DownloadRecordings filters={filters} onClose={() => setOpen(false)} />}
    </>
  );
}

function DownloadRecordings({ filters, onClose }: { filters: AuditFilters; onClose: () => void }) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<number, PartState>>({});
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const calls: ZipCall[] = [];
      let matching = 0;
      let withRecording = 0;
      for (let offset = 0; ; offset += PAGE) {
        const res = await listRecordingsForZip({
          data: { accessToken: await getAccessToken(), filters, limit: PAGE, offset },
        });
        if (!live) return;
        if (offset === 0) {
          matching = res.matching ?? 0;
          withRecording = res.withRecording ?? 0;
          if (withRecording > MAX_ZIP_RECORDINGS) break;
        }
        calls.push(...res.calls);
        setLoaded(calls.length);
        if (res.calls.length < PAGE) break;
      }
      setPlan({ matching, withRecording, parts: planZips(calls) });
    })().catch((e) => live && setError(errorText(e, "Could not load the recordings")));
    return () => {
      live = false;
    };
  }, [filters]);

  // Leaving the page drops the zip being built.
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const parts = plan?.parts ?? [];
  const files = parts.reduce((n, p) => n + p.files, 0);
  const bytes = parts.reduce((n, p) => n + p.bytes, 0);
  const unavailable = parts.reduce((n, p) => n + p.items.length - p.files, 0);
  const left = parts.map((_, i) => i).filter((i) => states[i]?.step !== "done");
  const tooMany = !!plan && plan.withRecording > MAX_ZIP_RECORDINGS;

  const run = async (indexes: number[]) => {
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    const set = (i: number, s: PartState) => setStates((prev) => ({ ...prev, [i]: s }));
    for (const i of indexes) {
      set(i, { step: "running", done: 0, bytes: 0 });
      try {
        const zip = await buildZip(parts[i], sources, controller.signal, (done, b) =>
          set(i, { step: "running", done, bytes: b }),
        );
        if (zip.blob) {
          const suffix = parts.length > 1 ? `-${i + 1}-of-${parts.length}` : "";
          downloadBlob(`recordings-${filters.from}_to_${filters.to}${suffix}.zip`, zip.blob);
        }
        set(i, { step: "done", included: zip.included, failed: zip.failed });
      } catch (e) {
        // Signed out, downloads paused or no connection: the next zip would fail the same way.
        const cancelled = controller.signal.aborted;
        const message = cancelled ? "Cancelled." : errorText(e, "Could not build this zip.");
        set(i, { step: "error", message });
        break;
      }
    }
    setRunning(false);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !running && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Download recordings</DialogTitle>
          <DialogDescription>
            Every call matching your filters, not only the page you see.
          </DialogDescription>
        </DialogHeader>

        {error && <p className="text-sm text-destructive">{error}</p>}
        {!plan && !error && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Finding recordings… {loaded > 0 && count(loaded)}
          </p>
        )}

        {plan && (
          <div className="space-y-4">
            <dl className="grid grid-cols-3 gap-3 text-sm">
              {[
                ["Calls matching", count(plan.matching)],
                ["With a recording", count(tooMany ? plan.withRecording : files)],
                ["Total size", tooMany || !bytes ? "—" : `About ${formatBytes(bytes)}`],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-semibold text-foreground">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted-foreground">
              Only answered calls are recorded, and a recording is kept for{" "}
              {RECORDING_RETENTION_DAYS} days. A Not Contacted call has one only if the line was
              picked up. The newest calls can take a few minutes to get theirs.
              {unavailable > 0 &&
                ` ${plural(unavailable, "more recording")} can't be given; the index in the zip says why.`}
            </p>

            {tooMany && (
              <p className="text-sm text-destructive">
                That is more than {count(MAX_ZIP_RECORDINGS)} recordings, the most for one
                selection. Choose fewer days or add a filter.
              </p>
            )}
            {!tooMany && files === 0 && (
              <p className="text-sm text-foreground">There is nothing to download here.</p>
            )}

            {files > 0 && (
              <>
                {parts.length > 1 && (
                  <p className="text-xs text-muted-foreground">
                    Split into {parts.length} zips of up to {formatBytes(MAX_ZIP_BYTES)} so your
                    browser can handle them. If it asks to allow multiple downloads, choose Allow.
                    Afterwards, check that all {parts.length} are in your Downloads folder; any of
                    them can be downloaded again here.
                  </p>
                )}
                <ul className="divide-y divide-border rounded-md border border-border">
                  {parts.map((p, i) => (
                    <PartRow
                      key={i}
                      part={p}
                      title={parts.length > 1 ? `Zip ${i + 1}` : "Zip"}
                      state={states[i]}
                      disabled={running}
                      onDownload={() => run([i])}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

        <DialogFooter className="items-center gap-2">
          {running && (
            <span className="mr-auto text-xs text-muted-foreground">Keep this page open.</span>
          )}
          {running ? (
            <Button variant="outline" onClick={() => abort.current?.abort()}>
              Cancel download
            </Button>
          ) : (
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          )}
          {files > 0 && left.length > 0 && !running && (
            <Button className="gap-2" onClick={() => run(left)}>
              <Download className="h-4 w-4" />
              {parts.length === 1
                ? "Download zip"
                : left.length === parts.length
                  ? `Download all ${parts.length} zips`
                  : `Download the other ${left.length}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PartRow({
  part,
  title,
  state,
  disabled,
  onDownload,
}: {
  part: ZipPart;
  title: string;
  state: PartState | undefined;
  disabled: boolean;
  onDownload: () => void;
}) {
  const first = part.items[0].call.createdAt;
  const last = part.items[part.items.length - 1].call.createdAt;
  return (
    <li className="space-y-2 px-3 py-2.5 text-xs">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="font-medium text-foreground">
            {title} · {plural(part.files, "recording")} · {formatBytes(part.bytes)}
          </div>
          <div className="text-muted-foreground">
            {istDateTime(first)} to {istDateTime(last)}
          </div>
        </div>
        {state?.step === "running" ? (
          <Loader2 aria-label="Downloading" className="h-4 w-4 animate-spin text-primary" />
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="h-8 text-xs"
            disabled={disabled}
            onClick={onDownload}
          >
            {state ? "Download again" : "Download"}
          </Button>
        )}
      </div>
      {state?.step === "running" && (
        <>
          <Progress value={part.files ? (state.done / part.files) * 100 : 0} />
          <div className="text-muted-foreground">
            {count(state.done)} of {count(part.files)} · {formatBytes(state.bytes)}
          </div>
        </>
      )}
      {state?.step === "error" && (
        <p className="text-destructive">{state.message} Nothing was saved from this zip.</p>
      )}
      {state?.step === "done" && (
        <>
          <p
            className={`flex items-center gap-1.5 ${state.failed.length ? "text-amber-600" : "text-foreground"}`}
          >
            {state.failed.length ? (
              <TriangleAlert className="h-3.5 w-3.5" />
            ) : (
              <Check className="h-3.5 w-3.5 text-primary" />
            )}
            {state.included === 0
              ? "No recording could be downloaded, so no zip was saved."
              : `${plural(state.included, "recording")} in the zip, sent to your Downloads folder.`}
            {state.failed.length > 0 && ` ${count(state.failed.length)} not included:`}
          </p>
          {state.failed.length > 0 && (
            <ul className="max-h-40 space-y-1 overflow-y-auto text-muted-foreground">
              {state.failed.map(({ item, why }) => (
                <li key={item.call.callId}>
                  {istDateTime(item.call.createdAt)} · {item.call.agent} ·{" "}
                  {item.call.loan || item.call.customer || "Manual call"}: {why}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </li>
  );
}
