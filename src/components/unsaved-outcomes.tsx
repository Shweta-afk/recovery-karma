// Saves call outcomes an earlier page or a lost connection left behind (save-disposition.ts).
import { useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { retryUnsavedOutcomes } from "@/lib/save-disposition";

export function UnsavedOutcomes() {
  const { user } = useAuth();
  const me = user?.email ?? "";
  useEffect(() => {
    if (!me) return;
    const retry = () => retryUnsavedOutcomes(me);
    retry();
    const t = setInterval(retry, 60_000);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(t);
      window.removeEventListener("online", retry);
    };
  }, [me]);
  return null;
}
