import type {
  AnswerLanguage,
  DocumentStatus,
  Jurisdiction,
  LanguageCode,
  NoticeCode,
  RefusalReason,
  Scope,
  StreamStage,
  VoiceName,
} from "./types";

export const JURISDICTION_LABEL: Record<Jurisdiction, string> = {
  federal: "Federal",
  punjab: "Punjab",
  sindh: "Sindh",
  kp: "Khyber Pakhtunkhwa",
};

export const LANGUAGE_LABEL: Record<LanguageCode, string> = {
  en: "English",
  ur: "اردو",
  roman_ur: "Roman Urdu",
};

export const ANSWER_LANGUAGE_OPTIONS: Array<{ value: AnswerLanguage; label: string; lang?: string }> = [
  { value: "auto", label: "Auto" },
  { value: "en", label: "English" },
  { value: "ur", label: "اردو", lang: "ur" },
  { value: "roman_ur", label: "Roman Urdu" },
];

export const SCOPE_OPTIONS: Array<{ value: Scope; label: string }> = [
  { value: "all", label: "All" },
  { value: "public", label: "Official documents" },
  { value: "mine", label: "My uploads" },
];

export const REFUSAL_LABEL: Record<RefusalReason, string> = {
  no_documents: "There are no documents to search yet",
  off_topic: "This question is outside what this helpdesk covers",
  insufficient_context: "The official documents do not answer this question",
  guardrail_output: "A safety check withheld the answer",
};

export const NOTICE_LABEL: Record<NoticeCode, string> = {
  not_advice: "Information, not advice",
  referral: "Where to get help",
  dated_information: "Check the date",
  emergency: "Emergency",
  third_party_processing: "Parts of your uploads were sent to an outside AI service",
  language_fallback: "This answer is not in the language you asked for",
  unsupported_language: "Language not supported",
};

export const STATUS_LABEL: Record<DocumentStatus, string> = {
  PENDING: "Waiting",
  PROCESSING: "Being read",
  READY: "Ready",
  FAILED: "Could not be read",
  UPDATING: "Being updated",
  READY_STALE: "Ready, may be out of date",
  DELETING: "Being removed",
};

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** Example questions on the empty chat page: one per topic, in the three input languages. */
export const TOPIC_STARTERS = [
  { id: "id_card", label: "CNIC and NADRA", question: "شناختی کارڈ کی تجدید کی فیس کتنی ہے؟" },
  { id: "passport", label: "Passport", question: "Urgent passport banwane ki fee kitni hai?" },
  { id: "tax", label: "Income tax", question: "What is the income tax rate for freelancers in 2026?" },
  { id: "driving_licence", label: "Driving licence", question: "What documents do I need to renew my driving licence?" },
  {
    id: "rights",
    label: "Consumer and tenant rights",
    question: "Mera landlord mujhe bina notice ke ghar se nikal raha hai, mujhe kya karna chahiye?",
  },
] as const;

export const STAGE_LABEL: Record<StreamStage, string> = {
  understanding: "Understanding your question",
  searching: "Searching official sources",
  writing: "Writing",
  checking: "Checking citations",
};

export const VOICE_OPTIONS: Array<{ value: VoiceName; label: string }> = [
  { value: "nova", label: "Nova" },
  { value: "alloy", label: "Alloy" },
  { value: "shimmer", label: "Shimmer" },
  { value: "echo", label: "Echo" },
  { value: "onyx", label: "Onyx" },
  { value: "fable", label: "Fable" },
];
