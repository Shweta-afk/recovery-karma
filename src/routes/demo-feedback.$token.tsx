import { createFileRoute, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { getFeedbackForm, submitFeedback } from "@/lib/sales-demos.server";
import { FEEDBACK_FEATURES, NEXT_STEPS } from "@/lib/sales/demo-rules";

// Public: the link emailed to demo attendees (no sign-in). The token is the only key; the page
// shows nothing beyond the company name and the demo date.
export const Route = createFileRoute("/demo-feedback/$token")({
  head: () => ({
    meta: [{ title: "Demo feedback · SamvadX" }, { name: "robots", content: "noindex" }],
  }),
  component: DemoFeedbackPage,
});

type FormState =
  | { state: "loading" }
  | { state: "missing" }
  | {
      state: "expired" | "done" | "open";
      company: string;
      demoDate: string | null;
      attendeeName: string | null;
    };

const ATTENDEE_STEPS = NEXT_STEPS.filter((n) => n.key !== "signed");

function DemoFeedbackPage() {
  const { token } = useParams({ from: "/demo-feedback/$token" });
  const [info, setInfo] = useState<FormState>({ state: "loading" });
  const [overall, setOverall] = useState(0);
  const [clarity, setClarity] = useState(0);
  const [buy, setBuy] = useState<number | null>(null);
  const [features, setFeatures] = useState<string[]>([]);
  const [concerns, setConcerns] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!/^[0-9a-f]{32}$/.test(token)) {
      setInfo({ state: "missing" });
      return;
    }
    getFeedbackForm({ data: { token } })
      .then((r) => setInfo(r as FormState))
      .catch(() => setInfo({ state: "missing" }));
  }, [token]);

  async function send() {
    if (!overall) {
      setError("Please give an overall rating.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await submitFeedback({
        data: {
          token,
          overallRating: overall,
          clarityRating: clarity || null,
          buyLikelihood: buy,
          features,
          concerns: concerns.trim() || null,
          nextStep: next,
          comment: comment.trim() || null,
        },
      });
      if (r.ok) setSent(true);
      else setError(r.error);
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const when =
    info.state !== "loading" && info.state !== "missing" && info.demoDate
      ? new Date(info.demoDate).toLocaleDateString("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "numeric",
          month: "long",
          year: "numeric",
        })
      : null;

  return (
    <div className="flex min-h-screen w-full justify-center bg-background px-4 py-10">
      <div className="w-full max-w-lg space-y-6">
        <div className="inline-flex w-fit rounded-md px-3 py-1.5 dark:bg-white">
          <img src="/logo.png" alt="SamvadX" className="h-8 w-auto object-contain" />
        </div>

        {info.state === "loading" ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : info.state === "missing" ? (
          <Message
            title="This link isn't valid"
            body="Please use the link from your email, or write to sales@samvadx.com."
          />
        ) : info.state === "expired" ? (
          <Message
            title="This link has expired"
            body="Thank you all the same. You can always write to sales@samvadx.com."
          />
        ) : info.state === "done" || sent ? (
          <Message
            title="Thank you!"
            body="We have your answers. Our team will be in touch shortly."
            icon={<CheckCircle2 className="h-8 w-8 text-success" />}
          />
        ) : (
          <Card>
            <CardHeader className="space-y-1">
              <h1 className="text-lg font-semibold">How was the SamvadX demo?</h1>
              <p className="text-sm text-muted-foreground">
                {info.attendeeName ? `Hi ${info.attendeeName}, ` : ""}
                thank you for joining the demo{info.company ? ` for ${info.company}` : ""}
                {when ? ` on ${when}` : ""}. Two minutes, no sign-in.
              </p>
            </CardHeader>
            <CardContent className="space-y-6 text-sm">
              <Field label="Overall, how was it? *">
                <Stars value={overall} onChange={setOverall} />
              </Field>
              <Field label="Was it clear and easy to follow?">
                <Stars value={clarity} onChange={setClarity} />
              </Field>
              <Field label="Which parts mattered most to you?">
                <div className="flex flex-wrap gap-2">
                  {FEEDBACK_FEATURES.map((f) => {
                    const on = features.includes(f);
                    return (
                      <button
                        key={f}
                        type="button"
                        onClick={() =>
                          setFeatures(on ? features.filter((x) => x !== f) : [...features, f])
                        }
                        className={`rounded-full border px-3 py-1 text-xs ${
                          on
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border hover:bg-accent"
                        }`}
                      >
                        {f}
                      </button>
                    );
                  })}
                </div>
              </Field>
              <Field label="How likely are you to use SamvadX? (1 = not at all, 10 = very)">
                <div className="flex flex-wrap gap-1">
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setBuy(n)}
                      className={`h-8 w-8 rounded-md border text-xs ${
                        buy === n
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border hover:bg-accent"
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Anything that worries you?">
                <textarea
                  value={concerns}
                  onChange={(e) => setConcerns(e.target.value)}
                  rows={2}
                  className="w-full rounded-md border border-input bg-background px-2 py-1"
                  placeholder="Price, setup time, how it fits with your systems…"
                />
              </Field>
              <Field label="What would you like next?">
                <div className="flex flex-wrap gap-2">
                  {ATTENDEE_STEPS.map((n) => (
                    <button
                      key={n.key}
                      type="button"
                      onClick={() => setNext(next === n.key ? null : n.key)}
                      className={`rounded-full border px-3 py-1 text-xs ${
                        next === n.key
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border hover:bg-accent"
                      }`}
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Anything else?">
                <textarea
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  rows={2}
                  className="w-full rounded-md border border-input bg-background px-2 py-1"
                />
              </Field>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <Button onClick={send} disabled={busy} className="w-full">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Send"}
              </Button>
            </CardContent>
          </Card>
        )}
        <p className="text-center text-[11px] text-muted-foreground">
          SamvadX is a brand of Axiotta Communications Private Limited.
        </p>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="font-medium">{label}</div>
      {children}
    </div>
  );
}

function Stars({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <div className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" onClick={() => onChange(n)} aria-label={`${n} of 5`}>
          <Star
            className={`h-7 w-7 ${n <= value ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40"}`}
          />
        </button>
      ))}
    </div>
  );
}

function Message({ title, body, icon }: { title: string; body: string; icon?: React.ReactNode }) {
  return (
    <Card>
      <CardContent className="space-y-2 p-6 text-center">
        {icon && <div className="flex justify-center">{icon}</div>}
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{body}</p>
      </CardContent>
    </Card>
  );
}
