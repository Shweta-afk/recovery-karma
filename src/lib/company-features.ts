export interface CompanyFeatures {
  /** Collection MIS pages. */
  misReports: boolean;
  /** "Email a report", recipient lists and scheduled MIS emails. */
  reportEmails: boolean;
  /** Manager → AI Calls: the signed-in person manages the AI test portfolio. */
  aiCalls: boolean;
  /** SamvadX switched AI calling on for this company (admins and managers only): Admin → AI Calling
   *  and the "AI calls" setting on each portfolio. */
  aiCalling: boolean;
  /** AI Report: the AI has worked on a portfolio this person can see, even if it is off now. */
  aiReport: boolean;
}

/** The switches a superadmin sets (the AI ones are set in client_ai_settings and ai_call_portfolios). */
export type FeatureKey = "misReports" | "reportEmails";

export const NO_FEATURES: CompanyFeatures = {
  misReports: false,
  reportEmails: false,
  aiCalls: false,
  aiCalling: false,
  aiReport: false,
};
