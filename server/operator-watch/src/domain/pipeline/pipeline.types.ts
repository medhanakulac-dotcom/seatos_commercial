/** Pipeline Review: the sales pipeline as read from HubSpot, and the weekly review built on it. */

// ── what HubSpot says (synced copy; HubSpot stays the source of truth and is never written to) ────────────────────────

export interface HistoryPoint {
  /** The value from this moment on (null = cleared). */
  readonly value: string | null;
  readonly at: string;
}

export interface PipelineContact {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
  readonly title: string | null;
}

export interface PipelineDeal {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly stageId: string;
  /** In the portal's company currency. Null: HubSpot has no amount (or one that was never converted). */
  readonly amount: number | null;
  /** As typed in HubSpot, in `currency`. Amount history is in this currency. */
  readonly amountRaw: number | null;
  readonly currency: string | null;
  readonly ownerId: string | null;
  readonly country: string | null;
  readonly createdAt: string;
  readonly closeDate: string | null;
  readonly modifiedAt: string;
  readonly icp: 'ICP' | 'Not ICP' | null;
  readonly project: string | null;
  readonly segment: string | null;
  readonly decisionMaker: string | null;
  readonly nextStep: string | null;
  readonly arr: number | null;
  readonly monthlyFeeUsd: number | null;
  /** HubSpot's stage probability, 0–1. */
  readonly probability: number | null;
  readonly lostReason: string | null;
  readonly companies: readonly { id: string; name: string }[];
  readonly contacts: readonly PipelineContact[];
  readonly history: {
    readonly stage: readonly HistoryPoint[];
    readonly amount: readonly HistoryPoint[];
    readonly closeDate: readonly HistoryPoint[];
    readonly owner: readonly HistoryPoint[];
  };
}

export type ActivityType = 'note' | 'email' | 'call' | 'meeting' | 'task' | 'message';

export interface PipelineActivity {
  /** `<type>-<HubSpot id>`, e.g. `email-123`: how evidence refers to it. */
  readonly id: string;
  readonly type: ActivityType;
  /** When it happened (a task: when it is due; a meeting: when it starts). */
  readonly at: string;
  readonly createdAt: string;
  readonly modifiedAt: string;
  readonly title: string | null;
  readonly body: string | null;
  readonly direction: 'inbound' | 'outbound' | null;
  /** Email status, call outcome, meeting outcome, task status or message channel, as HubSpot has it. */
  readonly status: string | null;
  readonly ownerId: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly attachments: readonly { id: string; name: string | null; url: string | null }[];
  /** HubSpot holds a transcript that its public API did not hand over. */
  readonly transcriptUnread: boolean;
  /** Logged on the deal's company, not on the deal itself. */
  readonly onCompany: boolean;
}

export interface PipelineStageInfo {
  readonly id: string;
  readonly label: string;
  readonly order: number;
  readonly probability: number;
}

export interface PipelineOwner {
  readonly id: string;
  readonly name: string;
  readonly email: string | null;
}

export interface PipelineMeta {
  /** True for the built-in sample data (never in production). */
  readonly sample: boolean;
  readonly pipeline: string;
  readonly currency: string;
  readonly stages: readonly PipelineStageInfo[];
  readonly owners: readonly PipelineOwner[];
}

export interface SyncState {
  readonly meta: PipelineMeta | null;
  readonly lastAttemptAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly error: string | null;
  /** What could not be read and why, in plain words (missing scopes, missing transcripts, …). */
  readonly gaps: readonly string[];
  readonly counts: { deals: number; changed: number; removed: number; activities: number; activitiesRead: number } | null;
}

// ── the vocabulary of a review ────────────────────────────────────────────────────────────────────────────────────────

export const STAGE_ROLES = ['open', 'parked', 'excluded', 'won', 'lost'] as const;
/** open: counted and worked · parked: on hold · excluded: not a real opportunity (e.g. Not ICP) · won · lost */
export type StageRole = (typeof STAGE_ROLES)[number];

export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const severityRank = (s: Severity): number => SEVERITIES.indexOf(s);

export const RISK_CATEGORIES = [
  'stage_aging', 'no_response', 'no_weekly_progress', 'missing_decision_maker', 'unconfirmed_budget', 'weak_need', 'unrealistic_close_date',
  'repeated_postponement', 'no_next_step', 'product_limitation', 'integration_dependency', 'pricing_objection', 'legal_issue', 'competitor',
  'single_contact', 'stage_misalignment', 'missing_crm_data', 'unfulfilled_commitment',
] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export const MOMENTUM = ['accelerating', 'progressing', 'stagnant', 'regressing', 'inactive'] as const;
export type Momentum = (typeof MOMENTUM)[number];

export const FORECASTS = ['commit', 'best_case', 'pipeline', 'at_risk', 'unqualified'] as const;
export type ForecastCategory = (typeof FORECASTS)[number];

export const BANT_KEYS = ['budget', 'authority', 'need', 'timeline'] as const;
export type BantKey = (typeof BANT_KEYS)[number];

export const PLAN_BUCKETS = ['must_close', 'must_advance', 'must_qualify', 'must_recover', 'must_disqualify', 'must_create'] as const;
export type PlanBucket = (typeof PLAN_BUCKETS)[number];

export const SUPPORT_CATEGORIES = ['executive', 'commercial', 'pricing', 'product', 'technical', 'integration', 'legal', 'partnership', 'customer_success'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/** Who says so. Only `customer` counts as customer-confirmed. */
export const ORIGINS = ['customer', 'salesperson', 'inference'] as const;
export type Origin = (typeof ORIGINS)[number];

export interface Evidence {
  readonly id: string;
  readonly type: ActivityType | 'property';
  readonly at: string | null;
  readonly title: string;
  readonly url: string;
}

/** One statement with where it comes from. A documented statement always has at least one source. */
export interface Claim {
  readonly text: string;
  readonly origin: Origin;
  readonly quote: string | null;
  readonly sources: readonly Evidence[];
}

export interface Risk {
  readonly category: RiskCategory;
  readonly level: Severity;
  readonly rationale: string;
  /** rule: measured from HubSpot data · ai: judged from what was written */
  readonly basis: 'rule' | 'ai';
  readonly sources: readonly Evidence[];
}

export type Move = 'new' | 'forward' | 'backward' | 'parked' | 'won' | 'lost' | 'disqualified' | 'none';

/** What can be measured without judgement. Computed in code, never by the model. */
export interface DealFacts {
  readonly dealId: string;
  readonly name: string;
  readonly url: string;
  readonly company: string | null;
  readonly country: string | null;
  readonly ownerId: string | null;
  readonly owner: string;
  readonly amount: number | null;
  readonly arr: number | null;
  readonly arrBasis: string | null;
  readonly icp: 'ICP' | 'Not ICP' | 'Unclassified';
  readonly enterprise: boolean;
  readonly segment: string | null;
  readonly stageId: string;
  readonly stage: string;
  readonly role: StageRole;
  readonly stageRank: number;
  readonly previousStage: string | null;
  readonly daysInStage: number;
  readonly stageLimitDays: number | null;
  readonly ageDays: number;
  readonly probability: number;
  readonly weighted: number;
  readonly move: Move;
  /** Entered this pipeline during the reviewed week. */
  readonly isNew: boolean;
  readonly closeDate: string | null;
  readonly closeDateStatus: 'missing' | 'past' | 'future';
  readonly closePushes: number;
  readonly postponedThisWeek: boolean;
  readonly previousCloseDate: string | null;
  readonly previousAmount: number | null;
  readonly lastActivityAt: string | null;
  /** The last logged two-way contact: a customer email, a held meeting or a connected call. */
  readonly lastCustomerContact: Evidence | null;
  readonly outreachSinceContact: number;
  readonly week: { emailsOut: number; emailsIn: number; calls: number; meetings: number; notes: number; messages: number; tasksDone: number };
  readonly nextActivity: Evidence | null;
  readonly nextStep: string | null;
  readonly overdueTasks: readonly Evidence[];
  readonly contacts: readonly PipelineContact[];
  readonly attachments: readonly { name: string; url: string | null; at: string }[];
  readonly activityCount: number;
  readonly dataGaps: readonly string[];
  readonly risks: readonly Risk[];
}

export interface BantDimension {
  /** 0 unknown · 1 identified, unconfirmed · 2 partially confirmed · 3 confirmed with evidence */
  readonly score: number;
  readonly status: string;
  readonly answers: readonly { question: string; answer: string | null }[];
  readonly evidence: readonly Claim[];
  readonly latestConfirmation: string | null;
  readonly missing: readonly string[];
  readonly nextAction: string;
  /** Why the score is lower than the model proposed. */
  readonly cappedBecause: string | null;
}

export interface Commitment extends Claim {
  readonly by: 'seatos' | 'customer';
  readonly due: string | null;
  readonly status: 'open' | 'fulfilled' | 'missed' | 'unknown';
}

export interface SupportNeed {
  readonly category: SupportCategory;
  readonly what: string;
  readonly who: string;
  readonly byDate: string | null;
  readonly impact: string;
  readonly urgency: Severity;
}

export interface PlannedAction {
  readonly action: string;
  readonly contact: string;
  readonly reason: string;
  readonly deadline: string;
  readonly outcome: string;
  readonly success: string;
}

/** The AI's reading of one deal, after code checked every source, quote, score and forecast (see assessment.ts). */
export interface DealAssessment {
  readonly summary: string;
  readonly week: {
    readonly ours: readonly string[];
    readonly theirs: readonly string[];
    readonly discussed: readonly Claim[];
    readonly requests: readonly Claim[];
    readonly concerns: readonly Claim[];
    readonly commitments: readonly Commitment[];
    readonly changes: string;
    readonly progress: boolean;
    readonly progressReason: string;
  };
  readonly stakeholders: readonly { name: string; role: string; sources: readonly Evidence[] }[];
  readonly requirements: readonly string[];
  readonly objections: readonly string[];
  readonly lastMeaningfulContact: Evidence | null;
  readonly bant: Readonly<Record<BantKey, BantDimension>>;
  readonly bantScore: number;
  readonly momentum: Momentum;
  readonly momentumReason: string;
  readonly risks: readonly Risk[];
  readonly riskLevel: Severity;
  readonly forecast: {
    readonly category: ForecastCategory;
    readonly closeFrom: string | null;
    readonly closeTo: string | null;
    readonly confidence: 'low' | 'medium' | 'high';
    readonly reasons: readonly string[];
    readonly milestones: readonly string[];
    readonly conditions: readonly string[];
    readonly postponementRisk: 'low' | 'medium' | 'high';
    readonly lossRisk: 'low' | 'medium' | 'high';
    /** Why the category is lower than the model proposed. */
    readonly adjusted: string | null;
  };
  readonly blockers: {
    readonly whyNotClosed: string;
    readonly preventingNextStage: string;
    readonly repCanResolve: 'yes' | 'no' | 'unknown';
    readonly support: readonly SupportNeed[];
  };
  readonly bucket: PlanBucket | null;
  readonly actions: readonly PlannedAction[];
  readonly previousActions: readonly { id: string; status: 'done' | 'not_done' | 'unknown'; note: string; sources: readonly Evidence[] }[];
  /** Statements removed because they named no source that exists. */
  readonly dropped: number;
}

export type ReviewStatus = 'syncing' | 'assessing' | 'summarizing' | 'ready' | 'failed';
export const OPEN_REVIEW: readonly ReviewStatus[] = ['syncing', 'assessing', 'summarizing'];

/** A deal at one moment, from HubSpot's own property history: what week-on-week comparison uses. */
export interface DealState {
  readonly dealId: string;
  readonly name: string;
  readonly ownerId: string | null;
  readonly country: string | null;
  readonly stageId: string;
  readonly stage: string;
  readonly role: StageRole;
  readonly amount: number | null;
  readonly weighted: number;
  readonly closeDate: string | null;
  readonly icp: DealFacts['icp'];
  readonly enterprise: boolean;
  readonly daysInStage: number;
  readonly stalled: boolean;
}

export interface Outcome {
  readonly dealId: string;
  readonly ownerId: string | null;
  readonly country: string | null;
  readonly amount: number | null;
  readonly at: string;
  readonly result: 'won' | 'lost' | 'disqualified';
}

export interface StageConversion {
  readonly stageId: string;
  readonly stage: string;
  /** Deals that were ever in this stage and have since been won, lost or disqualified. */
  readonly decided: number;
  readonly won: number;
  readonly medianDaysToWon: number | null;
}

export interface ReviewContext {
  /** The pipeline as it stood when the week began. */
  readonly baseline: readonly DealState[];
  /** Everything decided in the last 365 days. */
  readonly outcomes: readonly Outcome[];
  readonly conversion: readonly StageConversion[];
  /** Earlier commit/best-case forecasts whose date has passed. */
  readonly forecastChecks: readonly { dealId: string; ownerId: string | null; country: string | null; category: ForecastCategory; won: boolean }[];
}

export interface ReviewSummary {
  readonly headline: string;
  readonly points: readonly { text: string; dealIds: readonly string[]; kind: 'change' | 'risk' | 'opportunity' }[];
  readonly owners: readonly { ownerId: string; pattern: string; correction: string }[];
  /** Kept with the review so the list of past weeks needs no recomputation. */
  readonly totals: { deals: number; value: number; weighted: number; averageBant: number | null; won: number; lost: number };
}

export interface PipelineReview {
  readonly id: string;
  /** Monday of the reviewed week (YYYY-MM-DD, Bangkok). */
  readonly weekStart: string;
  readonly revision: number;
  readonly current: boolean;
  readonly status: ReviewStatus;
  readonly trigger: 'schedule' | 'manual';
  readonly requestedBy: string;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  readonly syncedAt: string | null;
  readonly error: string | null;
  readonly attempts: number;
  /** False when no AI key was set: facts and rule-based risks only. */
  readonly ai: boolean;
  readonly context: ReviewContext | null;
  readonly summary: ReviewSummary | null;
}

export interface ReviewDeal {
  readonly reviewId: string;
  readonly dealId: string;
  /** skipped: not an active deal (won, lost or excluded this week) or no AI configured. */
  readonly status: 'pending' | 'working' | 'done' | 'failed' | 'skipped';
  readonly attempts: number;
  readonly error: string | null;
  readonly facts: DealFacts;
  readonly assessment: DealAssessment | null;
}

export interface ReviewAction extends PlannedAction {
  readonly id: string;
  readonly reviewId: string;
  readonly weekStart: string;
  readonly dealId: string | null;
  readonly dealName: string | null;
  readonly ownerId: string | null;
  readonly bucket: PlanBucket;
  readonly status: 'open' | 'done' | 'not_done';
  /** Who set the status: a person's email, or "ai" from evidence in the following week. */
  readonly statusBy: string | null;
  readonly statusNote: string | null;
}

export interface SupportRequest extends SupportNeed {
  readonly id: string;
  readonly dealId: string;
  readonly dealName: string;
  readonly ownerId: string | null;
  readonly amount: number | null;
  readonly firstWeek: string;
  readonly lastWeek: string;
  readonly status: 'open' | 'in_progress' | 'resolved';
  readonly statusBy: string | null;
  readonly statusNote: string | null;
}
