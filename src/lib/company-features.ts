export interface CompanyFeatures {
  /** Collection MIS pages. */
  misReports: boolean;
  /** "Email a report", recipient lists and scheduled MIS emails. */
  reportEmails: boolean;
  /** Manager → AI Calls: the signed-in person manages the AI test portfolio. */
  aiCalls: boolean;
}

/** The switches a superadmin sets (aiCalls isn't one: it follows the AI test portfolio's manager). */
export type FeatureKey = "misReports" | "reportEmails";

export const NO_FEATURES: CompanyFeatures = {
  misReports: false,
  reportEmails: false,
  aiCalls: false,
};
