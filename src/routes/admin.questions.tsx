import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2, MessageCircleQuestion } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getAccessToken } from "@/lib/access-token";
import { errorText } from "@/lib/app-error";
import {
  getMyCompanyQuestions,
  replyToSamvadx,
  type CompanyQuestion,
} from "@/lib/company-controls.server";
import { QuestionThread } from "@/components/company-questions/question-thread";

// Questions SamvadX raised with this company (superadmin → company → Controls). Admins answer
// here; SamvadX sees the reply on its side and by email.
export const Route = createFileRoute("/admin/questions")({
  head: () => ({ meta: [{ title: "Questions from SamvadX · SamvadX" }] }),
  component: AdminQuestionsPage,
});

function AdminQuestionsPage() {
  const [qs, setQs] = useState<CompanyQuestion[] | null>(null);

  const load = useCallback(async () => {
    try {
      setQs(await getMyCompanyQuestions({ data: { accessToken: await getAccessToken() } }));
    } catch (e) {
      toast.error(errorText(e, "Could not load the questions"));
      setQs([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const waiting = (qs ?? []).filter((q) => q.status === "open");
  const rest = (qs ?? []).filter((q) => q.status !== "open");

  const reply = (q: CompanyQuestion) => async (body: string) => {
    try {
      await replyToSamvadx({
        data: { accessToken: await getAccessToken(), questionId: q.id, body },
      });
      toast.success("Reply sent to SamvadX");
      await load();
      window.dispatchEvent(new CustomEvent("company-questions-updated"));
    } catch (e) {
      toast.error(errorText(e, "Could not send the reply"));
      throw e;
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold flex items-center gap-2">
          <MessageCircleQuestion className="h-5 w-5 text-primary" /> Questions from SamvadX
        </h1>
        <p className="text-sm text-muted-foreground">
          SamvadX asks your company here. Any admin can answer; SamvadX is told when you reply.
        </p>
      </div>
      {qs === null ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : qs.length === 0 ? (
        <p className="text-sm text-muted-foreground">SamvadX hasn't asked anything yet.</p>
      ) : (
        <>
          <Card>
            <CardHeader className="border-b border-border pb-3">
              <CardTitle className="text-sm font-semibold">
                Waiting for your answer ({waiting.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4 space-y-4">
              {waiting.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing waiting — all answered.</p>
              ) : (
                waiting.map((q) => (
                  <QuestionThread key={q.id} q={q} side="company" onReply={reply(q)} />
                ))
              )}
            </CardContent>
          </Card>
          {rest.length > 0 && (
            <Card>
              <CardHeader className="border-b border-border pb-3">
                <CardTitle className="text-sm font-semibold">Answered and closed</CardTitle>
              </CardHeader>
              <CardContent className="pt-4 space-y-4">
                {rest.map((q) => (
                  <QuestionThread key={q.id} q={q} side="company" onReply={reply(q)} />
                ))}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
