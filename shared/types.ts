// API contract shared by the server (server.ts) and the browser (public/ts/ai.ts).
// Type-only: imported with `import type`, so it is erased and never served.

export type Lang = "en" | "sn" | "nd";

/** Request bodies come from the network: any field may be missing. */
export type Loose<T> = T extends (infer U)[] ? Loose<U>[] : T extends object ? { [K in keyof T]?: Loose<T[K]> } : T;

// ---------------------------------------------------------------------------
// Registry (shared/registry.ts): mock pensioners and agents
// ---------------------------------------------------------------------------
export interface Pensioner {
  id: string;
  pensionNo: string;
  name: string;
  dob: string;
  district: string;
  phone: string;
  payPoint: string;
  lastVerified: string;
}

export interface Agent {
  id: string;
  pin: string;
  name: string;
  branch: string;
  lat: number;
  lng: number;
}

// ---------------------------------------------------------------------------
// AI provenance (shown as a tag next to every AI-produced result)
// ---------------------------------------------------------------------------
export type AiSource = "caimex" | "fallback" | "template" | "offline";

export interface AiMeta {
  source: AiSource;
  promptVersion?: string;
  model?: string;
  latencyMs?: number;
  error?: string;
}

/** What the browser gets back when the LifeCheck server can't be reached. */
export interface Offline {
  offline: true;
  error: string;
  ai: AiMeta;
}

export interface AuditEvent {
  at: string;
  task: string;
  outcome: "ok" | "error" | "fallback";
  model?: string;
  latencyMs?: number;
  note?: string;
  usage?: unknown;
}

// ---------------------------------------------------------------------------
// GET /api/health, GET /api/ai-log
// ---------------------------------------------------------------------------
export interface HealthResponse {
  caimex: { configured: boolean; reachable: boolean; reason: string; baseUrl: string };
  models: { text: string[]; vision: string[] };
  promptVersion: string;
}

export interface AiLogResponse {
  events: AuditEvent[];
}

// ---------------------------------------------------------------------------
// POST /api/id-check
// ---------------------------------------------------------------------------
export interface PensionRecord {
  id: string;
  name: string;
  dob: string;
}

export interface IdCheckRequest {
  image: string; // JPEG/PNG/WebP data URL
  record: PensionRecord;
  demo?: boolean;
}

export type DocumentType = "national_id" | "passport" | "drivers_licence" | "other" | "none";
export type Legibility = "good" | "partial" | "poor";

/** What the vision model must return (validated by validateIdExtract).
 *  A type alias (not an interface) so it can be passed to a Validator. */
export type IdExtract = {
  document_type: DocumentType;
  id_number: string | null;
  surname: string | null;
  first_names: string | null;
  date_of_birth: string | null;
  legibility: Legibility;
  screen_or_photocopy_suspected: boolean;
  quality_issues: string[];
};

export type IdCheckField = "ID number" | "Name" | "Date of birth";
export type IdVerdict = "match" | "mismatch" | "unreadable" | "needs_original" | "ai_unavailable";

export interface IdFieldCheck {
  field: IdCheckField;
  found: string | null;
  ok: boolean | null;
}

export interface IdComparison {
  verdict: IdVerdict;
  checks: IdFieldCheck[];
  warnings: string[];
}

export interface IdCheckResponse extends IdComparison {
  extracted?: Pick<IdExtract, "document_type" | "legibility">;
  ai: AiMeta;
}

// ---------------------------------------------------------------------------
// POST /api/risk
// ---------------------------------------------------------------------------
export type Channel = "self" | "agent" | "voice";
export type StatusCode = "valid" | "due" | "overdue" | "suspended";
export type IdDocumentStatus = "match" | "mismatch" | "manual";

/** Raw verification context sent by the browser (no images, no ID numbers). */
export interface RiskContext {
  channel: Channel;
  pensioner: { age: number; statusBefore: StatusCode; daysSinceLast: number };
  face: { verdict: "pass" | "fail"; score: number | null; enrolledNow: boolean };
  history: { priorFaceFailures: number };
  liveness: { simulated: boolean; attempts: number };
  localHour: number;
  agent?: { lastHour: number; today: number; branchLat: number; branchLng: number; isField: boolean };
  gps?: Gps;
  idDocument?: IdDocumentStatus;
}

export interface Gps {
  lat: number;
  lng: number;
  accuracy: number | null;
  source: string;
}

/** Derived signals: the only thing the risk model sees. */
export interface RiskSignals {
  channel: "agent" | "self_service";
  pensioner_age: number;
  status_before_verification: string;
  days_since_last_verification: number;
  face_result: string;
  face_similarity_pct: number | null;
  reference_face_enrolled_now: boolean;
  prior_face_mismatches: number;
  liveness_mode: "simulated_no_ai" | "on_device_ai";
  liveness_attempts: number;
  local_hour: number;
  // agent channel only
  agent_verifications_last_hour?: number;
  agent_verifications_today?: number;
  gps_source?: "device_gps" | "branch_fallback";
  distance_from_branch_km?: number;
  agent_is_field_agent?: boolean;
  id_document_check?: string;
}

export type RiskLevel = "low" | "medium" | "high";
export type RecommendedAction = "approve" | "human_review";

export interface RiskReason {
  signal: string;
  explanation: string;
  /** false when the AI cited a signal that doesn't exist */
  grounded?: boolean;
}

/** What the risk model must return (validated by validateRisk). */
export type AiRisk = {
  risk_level: RiskLevel;
  risk_score: number;
  reasons: RiskReason[];
  recommended_action: RecommendedAction;
  reviewer_summary: string;
};

export interface RulesRisk {
  risk_level: RiskLevel;
  risk_score: number;
  floor: RiskLevel;
  reasons: RiskReason[];
}

export interface MergedRisk extends AiRisk {
  guardrail: string | null;
}

export interface RiskResponse extends MergedRisk {
  signals: RiskSignals;
  rules: RulesRisk;
  ai: AiMeta;
}

// ---------------------------------------------------------------------------
// POST /api/assist
// ---------------------------------------------------------------------------
export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistContext {
  firstName?: string;
  status?: StatusCode;
  due?: string;
  suspendOn?: string;
  /** The pensioner's home district, so the assistant can name the nearest office. */
  district?: string;
}

export interface AssistRequest {
  messages: ChatMessage[];
  lang: Lang;
  context: AssistContext;
}

export interface AssistResponse {
  reply: string;
  ai: AiMeta;
}

// ---------------------------------------------------------------------------
// POST /api/sms
// ---------------------------------------------------------------------------
export type SmsKind = "confirmed" | "pending";

export interface SmsFacts {
  first_name: string;
  verified_on: string;
  where: string;
  reference: string;
  next_due: string;
  helpline: string;
}

export interface SmsRequest {
  facts: Omit<SmsFacts, "helpline">;
  lang: Lang;
  kind: SmsKind;
}

export interface SmsResponse {
  sms: string;
  english?: string;
  ai: AiMeta;
}

// ---------------------------------------------------------------------------
// Offices and branches (shared/places.ts)
// ---------------------------------------------------------------------------
export type PlaceKind = "nssa_office" | "partner_branch";

export interface Place {
  id: string;
  kind: PlaceKind;
  name: string;
  town: string;
  province: string;
  /** Street address, when a source confirmed one. */
  address?: string;
  /** Town-centre coordinates, for sorting by distance only. */
  lat: number;
  lng: number;
  /** Mock LifeCheck partner branch, not a real bank branch. */
  demo?: boolean;
}

// ---------------------------------------------------------------------------
// POST /api/ussd (USSD channel for feature phones; see server/ussd.ts)
// ---------------------------------------------------------------------------
/** Same shape a USSD gateway sends: every key pressed so far, joined with "*". */
export interface UssdRequest {
  sessionId: string;
  phoneNumber: string;
  /** "" on dial, then e.g. "1", "1*2", "1*2*1". */
  text: string;
  /** Demo only: last verification per pensioner ID from the web app's storage, so both channels agree. */
  known?: Record<string, string>;
  /** Pensioner IDs that currently have an enrolled voiceprint. */
  voiceEnrolled?: string[];
  /** false: reply at once and skip the CAIMEx follow-up (the caller sends the same request again with wait=true
   *  to get the SMS), so the screen updates as fast as a real gateway. Default true. */
  wait?: boolean;
}

export interface UssdSms {
  to: string;
  text: string;
  ai: AiMeta;
}

export type ReportCategory = "someone_else_collecting" | "asked_for_pin" | "fake_agent" | "lost_id" | "payment_problem" | "other";
export type ReportUrgency = "urgent" | "normal";

/** What the triage model must return (validated by validateTriage). */
export type ReportTriage = {
  category: ReportCategory;
  summary: string;
};

export interface UssdBooking {
  ref: string;
  kind: "home_visit" | "office";
  pensionerId: string;
  pensionerName: string;
  phone: string;
  district: string;
  place?: string;
  at: string;
}

export interface UssdReport {
  ref: string;
  pensionerId: string;
  pensionerName: string;
  phone: string;
  text: string;
  category: ReportCategory;
  /** Decided by code from the category, never by the model. */
  urgency: ReportUrgency;
  summary: string;
  at: string;
  ai: AiMeta;
}

export interface UssdResponse {
  /** "CON ..." keeps the session open, "END ..." closes it (gateway convention). */
  reply: string;
  sms: UssdSms[];
  booking?: UssdBooking;
  report?: UssdReport;
  /** True when wait=false skipped an SMS answer or report triage that is still to come. */
  pending?: boolean;
  /** Set when option 6 (Voice life check) is chosen to start the live voice call. */
  voiceCall?: {
    pensionerId: string;
    pensionerName: string;
    district: string;
    lang: Lang;
  };
}

// ---------------------------------------------------------------------------
// POST /api/voice-check (Live voice proof-of-life call for basic phones)
// ---------------------------------------------------------------------------
export type VoiceRelevance = "relevant" | "off_topic" | "absurd";

export interface VoiceTurnMessage {
  role: "assistant" | "user";
  text: string;
  latencyMs?: number;
}

export interface VoiceTurnEvaluation {
  relevance: VoiceRelevance;
  relevanceScore: number;
  reason: string;
}

export interface VoiceTurnRequest {
  mode: "start" | "turn";
  lang: Lang;
  pensionerName: string;
  district: string;
  history: VoiceTurnMessage[];
  answer?: string;
  responseLatencyMs?: number;
  turnIndex?: number;
  /** Cumulative spoken words collected so far across turns. */
  totalWords?: number;
  /** Cumulative spoken audio duration (ms) collected so far. */
  totalSpokenMs?: number;
}

export interface VoiceTurnResponse {
  question?: string;
  done: boolean;
  evaluation?: VoiceTurnEvaluation;
  ai: AiMeta;
}

export interface VoiceTurnRecord {
  question: string;
  answer: string;
  responseLatencyMs: number;
  relevance: VoiceRelevance;
  relevanceScore: number;
  reason: string;
}

export interface VoiceScoreRequest {
  voiceSimilarity: number | null;
  enrolled: boolean;
  turns: VoiceTurnRecord[];
}

export interface VoiceScoreResponse {
  passed: boolean;
  totalScore: number;
  voiceScore: number;
  timingScore: number;
  relevanceScore: number;
  flags: string[];
  summary: string;
  fallbackOptions: Array<"face_check" | "agent_check">;
}

// ---------------------------------------------------------------------------
// POST /api/voice-transcribe (Hugging Face Whisper STT + Speaker Embedding)
// ---------------------------------------------------------------------------
export interface VoiceTranscribeRequest {
  /** Base64-encoded audio (e.g. data:audio/webm;base64,...) */
  audio: string;
  /** Skip STT during enrollment when only the speaker embedding is needed. */
  skipStt?: boolean;
}

export interface VoiceTranscribeResponse {
  transcript: string;
  sttEngine: "hf_whisper" | "unavailable";
  error?: string;
}

// ---------------------------------------------------------------------------
// Storage (Supabase through the server; see server/db.ts)
// ---------------------------------------------------------------------------
/** A verification record as stored. Its full shape is VerificationRecord in public/ts/types.ts. */
export type StoredVerification = Record<string, unknown>;

export interface StoredSms {
  to: string;
  text: string;
  at: string;
}

/** GET /api/state. `db: "off"` means Supabase is not configured: the browser keeps data in localStorage. */
export type StateResponse =
  | { db: "off" }
  | {
      db: "supabase";
      pensioners: Pensioner[];
      /** Agents without their PINs (login is checked by POST /api/agent-login). */
      agents: Omit<Agent, "pin">[];
      verifications: StoredVerification[];
      faces: Record<string, number[]>;
      voices?: Record<string, number[]>;
      faceFailures: Record<string, number>;
      sms: StoredSms[];
      ussd: { bookings: UssdBooking[]; reports: UssdReport[]; sms: (UssdSms & { at: string })[] };
    };

/** POST /api/db: one write from the browser. */
export type DbOp =
  | { op: "addVerification"; record: StoredVerification }
  | { op: "updateVerification"; ref: string; review: { status: "approved" | "rejected"; by: string; at: string } }
  | { op: "enrollFace"; pensionerId: string; descriptor: number[] }
  | { op: "enrollVoice"; pensionerId: string; embedding: number[]; enrolledBy?: string }
  | { op: "clearVoice"; pensionerId: string }
  | { op: "faceFailure"; pensionerId: string }
  | { op: "addSms"; channel: "web" | "ussd"; to: string; text: string; at: string; ai?: AiMeta }
  | { op: "ussdBooking"; booking: UssdBooking }
  | { op: "ussdReport"; report: UssdReport }
  | { op: "reset" };

export interface AgentLoginRequest {
  id: string;
  pin: string;
}

export interface AgentLoginResponse {
  agent: Omit<Agent, "pin"> | null;
}
