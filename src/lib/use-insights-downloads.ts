// Whether this company may download Insights data (superadmin switch, insights-downloads.server).
// Cached for the page's life; the server refuses a download either way, this only hides buttons.
import { useEffect, useState } from "react";
import { getAccessToken } from "./access-token";
import { getMyInsightsDownloads } from "./insights-downloads.server";

let cached: Promise<boolean> | null = null;

export function insightsDownloadsAllowed(): Promise<boolean> {
  cached ??= (async () => {
    try {
      const r = await getMyInsightsDownloads({ data: { accessToken: await getAccessToken() } });
      return r.allowed;
    } catch {
      cached = null; // try again next time
      return true;
    }
  })();
  return cached;
}

/** null while loading. */
export function useInsightsDownloadsAllowed(): boolean | null {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void insightsDownloadsAllowed().then((a) => live && setAllowed(a));
    return () => {
      live = false;
    };
  }, []);
  return allowed;
}
