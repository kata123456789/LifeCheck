// API contract shared by the server (server.ts) and the browser (public/ts/ai.ts).
// Type-only: imported with `import type`, so it is erased and never served.

export type Lang = "en" | "sn" | "nd";

/** Request bodies come from the network: any field may be missing. */
export type Loose<T> = T extends (infer U)[] ? Loose<U>[] : T extends object ? { [K in keyof T]?: Loose<T[K]> } : T;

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
export type Channel = "self" | "agent";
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
