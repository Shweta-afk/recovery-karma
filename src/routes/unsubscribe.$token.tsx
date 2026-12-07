import { createFileRoute, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { confirmUnsubscribe, getUnsubscribe } from "@/lib/sales-clients.server";

// Public: the unsubscribe link at the bottom of SamvadX product-update emails. No sign-in; the
// token is the key. Shows only a masked email address.
export const Route = createFileRoute("/unsubscribe/$token")({
  head: () => ({
    meta: [{ title: "Unsubscribe · SamvadX" }, { name: "robots", content: "noindex" }],
  }),
  component: UnsubscribePage,
});

type State =
  { state: "loading" } | { state: "missing" } | { state: "open" | "done"; masked: string };

function UnsubscribePage() {
  const { token } = useParams({ from: "/unsubscribe/$token" });
  const [info, setInfo] = useState<State>({ state: "loading" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!/^[0-9a-f]{32}$/.test(token)) {
      setInfo({ state: "missing" });
      return;
    }
    getUnsubscribe({ data: { token } })
      .then((r) => setInfo(r as State))
      .catch(() => setInfo({ state: "missing" }));
  }, [token]);

  async function confirm() {
    setBusy(true);
    try {
      const r = await confirmUnsubscribe({ data: { token } });
      if (r.ok && info.state === "open") setInfo({ state: "done", masked: info.masked });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen w-full justify-center bg-background px-4 py-16">
      <div className="w-full max-w-md space-y-6">
        <div className="inline-flex w-fit rounded-md px-3 py-1.5 dark:bg-white">
          <img src="/logo.png" alt="SamvadX" className="h-8 w-auto object-contain" />
        </div>
        <Card>
          <CardContent className="space-y-3 p-6 text-center">
            {info.state === "loading" ? (
              <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : info.state === "missing" ? (
              <>
                <h1 className="text-lg font-semibold">This link isn't valid</h1>
                <p className="text-sm text-muted-foreground">
                  Write to sales@samvadx.com and we'll take you off the list.
                </p>
              </>
            ) : info.state === "done" ? (
              <>
                <div className="flex justify-center">
                  <CheckCircle2 className="h-8 w-8 text-success" />
                </div>
                <h1 className="text-lg font-semibold">You're unsubscribed</h1>
                <p className="text-sm text-muted-foreground">
                  {info.masked} won't get SamvadX product updates any more. Invoices and account
                  emails still arrive.
                </p>
              </>
            ) : (
              <>
                <h1 className="text-lg font-semibold">Stop SamvadX updates?</h1>
                <p className="text-sm text-muted-foreground">
                  {info.masked} will no longer get product updates and announcements from SamvadX.
                </p>
                <Button onClick={confirm} disabled={busy} className="w-full">
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Unsubscribe"}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
        <p className="text-center text-[11px] text-muted-foreground">
          SamvadX is a brand of Axiotta Communications Private Limited.
        </p>
      </div>
    </div>
  );
}
