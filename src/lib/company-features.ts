export interface CompanyFeatures {
  /** Collection MIS pages. */
  misReports: boolean;
  /** "Email a report", recipient lists and scheduled MIS emails. */
  reportEmails: boolean;
  /** Admin → AI Calls (pilot company only, AI_PILOT_COMPANY_IDS). */
  aiCalls: boolean;
}

/** The switches a superadmin sets (aiCalls isn't one: the pilot company is fixed in the code). */
export type FeatureKey = "misReports" | "reportEmails";

export const NO_FEATURES: CompanyFeatures = {
  misReports: false,
  reportEmails: false,
  aiCalls: false,
};
