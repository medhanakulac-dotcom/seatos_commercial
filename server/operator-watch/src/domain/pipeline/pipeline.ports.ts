import { z } from 'zod/v4';
import { AssessmentOutput } from './assessment';
import { PipelineActivity, PipelineDeal, PipelineMeta, PipelineReview, ReviewAction, ReviewDeal, ReviewStatus, ReviewSummary, SupportRequest, SyncState } from './pipeline.types';

/** Reads the sales pipeline. Read-only by design: there is no method that writes to the CRM. */
export interface PipelineSource {
  meta(): Promise<PipelineMeta>;
  /** Every deal in the pipeline with its last-modified time: cheap, and shows what changed or left. */
  versions(): Promise<Map<string, string>>;
  deals(ids: readonly string[]): Promise<PipelineDeal[]>;
  /** Activity ids per deal, then the activities that are new or changed since `known`. `gaps`: what could not be read. */
  activities(deals: readonly PipelineDeal[], known: ReadonlyMap<string, string>, since: string | null): Promise<{ links: Map<string, string[]>; items: PipelineActivity[]; gaps: string[] }>;
}
export const PIPELINE_SOURCE = Symbol('PIPELINE_SOURCE');

export interface ReviewPatch {
  status?: ReviewStatus;
  error?: string | null;
  syncedAt?: string;
  finishedAt?: string;
  ai?: boolean;
  context?: PipelineReview['context'];
  summary?: ReviewSummary | null;
}

export interface PipelineStore {
  settings(): Promise<unknown>;
  saveSettings(value: unknown, by: string): Promise<void>;

  syncState(): Promise<SyncState>;
  saveSyncState(state: SyncState): Promise<void>;
  dealVersions(): Promise<Map<string, string>>;
  deals(): Promise<PipelineDeal[]>;
  saveDeals(deals: readonly PipelineDeal[]): Promise<void>;
  /** Deals that left the pipeline or were deleted in HubSpot. Past reviews keep their own copy. */
  removeDeals(ids: readonly string[]): Promise<void>;
  activityVersions(): Promise<Map<string, string>>;
  saveActivities(items: readonly PipelineActivity[], links: ReadonlyMap<string, readonly string[]>): Promise<void>;
  activitiesOf(dealId: string): Promise<PipelineActivity[]>;
  activitiesByDeal(dealIds: readonly string[]): Promise<Map<string, PipelineActivity[]>>;

  /** Null when a review is already being built, or (scheduled) the week already has one. */
  createReview(input: { id: string; weekStart: string; trigger: 'schedule' | 'manual'; requestedBy: string; now: string }): Promise<PipelineReview | null>;
  openReview(): Promise<PipelineReview | null>;
  /** Takes the review for one step; false while another worker holds it. Counts an attempt. */
  leaseReview(id: string, now: string, until: string): Promise<boolean>;
  releaseReview(id: string, until: string | null, resetAttempts: boolean): Promise<void>;
  updateReview(id: string, patch: ReviewPatch): Promise<void>;
  /** Ready, and from now on the one review shown for its week. */
  publishReview(id: string, at: string): Promise<void>;
  /** Newest week first; finished ones that are current, without context. */
  reviews(): Promise<PipelineReview[]>;
  review(id: string): Promise<PipelineReview | null>;

  saveReviewDeals(rows: readonly ReviewDeal[]): Promise<void>;
  claimDeals(reviewId: string, limit: number, now: string, until: string, maxAttempts: number): Promise<ReviewDeal[]>;
  finishDeal(reviewId: string, dealId: string, result: Pick<ReviewDeal, 'status' | 'assessment' | 'error'>): Promise<void>;
  reviewDeals(reviewId: string): Promise<ReviewDeal[]>;
  /** One deal in every current review, newest week first. */
  dealHistory(dealId: string): Promise<{ weekStart: string; row: ReviewDeal }[]>;

  saveActions(actions: readonly ReviewAction[]): Promise<void>;
  actions(reviewId: string): Promise<ReviewAction[]>;
  action(id: string): Promise<ReviewAction | null>;
  setAction(id: string, status: ReviewAction['status'], by: string, note: string | null): Promise<void>;

  support(): Promise<SupportRequest[]>;
  saveSupport(items: readonly SupportRequest[]): Promise<void>;
}
export const PIPELINE_STORE = Symbol('PIPELINE_STORE');

export const SummaryOutput = z.object({
  headline: z.string(),
  points: z.array(z.object({ kind: z.enum(['change', 'risk', 'opportunity']), text: z.string(), deal_ids: z.array(z.string()) })),
  owners: z.array(z.object({ owner_id: z.string(), pattern: z.string(), correction: z.string() })),
});
export type SummaryOutput = z.infer<typeof SummaryOutput>;

/** The model's three jobs in a review. */
export interface PipelineAnalyst {
  assess(brief: string): Promise<AssessmentOutput>;
  summarize(brief: string): Promise<SummaryOutput>;
}
export const PIPELINE_ANALYST = Symbol('PIPELINE_ANALYST');
