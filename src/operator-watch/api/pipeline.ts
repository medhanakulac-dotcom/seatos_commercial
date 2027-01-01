import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { http } from './http';

/** Pipeline Review API types (server: server/operator-watch/src/domain/pipeline). */

export type Severity = 'low' | 'medium' | 'high' | 'critical';
export type Momentum = 'accelerating' | 'progressing' | 'stagnant' | 'regressing' | 'inactive';
export type Forecast = 'commit' | 'best_case' | 'pipeline' | 'at_risk' | 'unqualified';
export type BantKey = 'budget' | 'authority' | 'need' | 'timeline';
export type Bucket = 'must_close' | 'must_advance' | 'must_qualify' | 'must_recover' | 'must_disqualify' | 'must_create';
export type Origin = 'customer' | 'salesperson' | 'inference';
export type Move = 'new' | 'forward' | 'backward' | 'parked' | 'won' | 'lost' | 'disqualified' | 'none';
export type Grade = 'low' | 'medium' | 'high';

export interface Evidence { id: string; type: string; at: string | null; title: string; url: string }
export interface Claim { text: string; origin: Origin; quote: string | null; sources: Evidence[] }
export interface Risk { category: string; level: Severity; rationale: string; basis: 'rule' | 'ai'; sources: Evidence[] }
export interface Money { count: number; value: number }

export interface Facts {
  dealId: string; name: string; url: string; company: string | null; country: string | null; ownerId: string | null; owner: string; amount: number | null; arr: number | null; arrBasis: string | null;
  icp: 'ICP' | 'Not ICP' | 'Unclassified'; enterprise: boolean; segment: string | null; stageId: string; stage: string; role: 'open' | 'parked' | 'excluded' | 'won' | 'lost'; previousStage: string | null;
  daysInStage: number; stageLimitDays: number | null; ageDays: number; probability: number; weighted: number; move: Move; isNew: boolean; closeDate: string | null; closeDateStatus: 'missing' | 'past' | 'future';
  closePushes: number; postponedThisWeek: boolean; previousCloseDate: string | null; previousAmount: number | null; lastActivityAt: string | null; lastCustomerContact: Evidence | null; outreachSinceContact: number;
  week: { emailsOut: number; emailsIn: number; calls: number; meetings: number; notes: number; messages: number; tasksDone: number };
  nextActivity: Evidence | null; nextStep: string | null; overdueTasks: Evidence[]; activityCount: number; dataGaps: string[]; risks: Risk[];
}
export interface FullFacts extends Facts { contacts: { id: string; name: string; email: string | null; title: string | null }[]; attachments: { name: string; url: string | null; at: string }[] }

export interface ForecastView { category: Forecast; closeFrom: string | null; closeTo: string | null; confidence: Grade; reasons: string[]; milestones: string[]; conditions: string[]; postponementRisk: Grade; lossRisk: Grade; adjusted: string | null }
export interface SupportNeed { category: string; what: string; who: string; byDate: string | null; impact: string; urgency: Severity }
export interface Blockers { whyNotClosed: string; preventingNextStage: string; repCanResolve: 'yes' | 'no' | 'unknown'; support: SupportNeed[] }

export interface SlimAssessment {
  summary: string; bantScore: number; bant: Record<BantKey, { score: number; status: string; missing: string[]; nextAction: string; latestConfirmation: string | null }>;
  momentum: Momentum; momentumReason: string; riskLevel: Severity; risks: (Omit<Risk, 'sources'> & { sources: number })[]; forecast: ForecastView; blockers: Blockers; bucket: Bucket | null;
  progress: boolean; progressReason: string; changes: string; lastMeaningfulContact: Evidence | null; dropped: number;
}
export interface DealRow extends Facts {
  status: 'pending' | 'working' | 'done' | 'failed' | 'skipped'; error: string | null; risk: Severity; stalled: boolean; progressed: boolean | null; assessment: SlimAssessment | null;
  previous: { stage: string; amount: number | null; closeDate: string | null; bantScore: number | null; momentum: Momentum | null; forecast: Forecast | null; risk: Severity } | null;
}

export interface BantDimension { score: number; status: string; answers: { question: string; answer: string | null }[]; evidence: Claim[]; latestConfirmation: string | null; missing: string[]; nextAction: string; cappedBecause: string | null }
export interface Commitment extends Claim { by: 'seatos' | 'customer'; due: string | null; status: 'open' | 'fulfilled' | 'missed' | 'unknown' }
export interface FullAssessment {
  summary: string;
  week: { ours: string[]; theirs: string[]; discussed: Claim[]; requests: Claim[]; concerns: Claim[]; commitments: Commitment[]; changes: string; progress: boolean; progressReason: string };
  stakeholders: { name: string; role: string; sources: Evidence[] }[]; requirements: string[]; objections: string[]; lastMeaningfulContact: Evidence | null; bant: Record<BantKey, BantDimension>; bantScore: number;
  momentum: Momentum; momentumReason: string; risks: Risk[]; riskLevel: Severity; forecast: ForecastView; blockers: Blockers; bucket: Bucket | null;
  previousActions: { id: string; status: 'done' | 'not_done' | 'unknown'; note: string; sources: Evidence[] }[]; dropped: number;
}

export interface Action {
  id: string; reviewId: string; weekStart: string; dealId: string | null; dealName: string | null; ownerId: string | null; bucket: Bucket; status: 'open' | 'done' | 'not_done'; statusBy: string | null; statusNote: string | null;
  action: string; contact: string; reason: string; deadline: string; outcome: string; success: string;
}
export interface SupportRequest extends SupportNeed { id: string; dealId: string; dealName: string; ownerId: string | null; amount: number | null; firstWeek: string; lastWeek: string; status: 'open' | 'in_progress' | 'resolved'; statusBy: string | null; statusNote: string | null }

export interface Metrics {
  total: Money; weighted: number; onHold: Money; created: Money | null; won: Money | null; lost: Money | null; disqualified: Money | null; forward: number | null; backward: number | null; noProgress: number | null;
  stalled: number; postponed: number | null; closingMonth: Money; closingQuarter: Money; closeDateMissing: number; closeDatePast: number; needSupport: number | null; averageBant: number | null; assessed: number;
  qualified: Money | null; enterprise: Money; icp: Money; icpUnclassified: number;
}
export interface Coverage { quarter: string; target: number; won: number; remaining: number; openPipeline: number; ratio: number | null }
export interface Performance {
  key: string; name: string; active: Money; weighted: number; created: Money; qualified: Money | null; icp: Money; icpUnclassified: number; enterprise: Money; coverage: Coverage | null; won: number; lost: number;
  disqualified: number; forward: number; backward: number; winRate: number | null; decided90: number; stalledPct: number | null; averageDaysInStage: number | null; averageBant: number | null;
  momentum: Record<Momentum, number> | null; forecastAccuracy: { won: number; total: number } | null; nextStepPct: number | null; overdueTasks: number; previousPlan: { done: number; total: number } | null; patterns: string[];
}

export interface ReviewInfo {
  id: string; weekStart: string; weekEnd: string; revision: number; status: 'syncing' | 'assessing' | 'summarizing' | 'ready' | 'failed'; trigger: 'schedule' | 'manual'; requestedBy: string; createdAt: string;
  finishedAt: string | null; syncedAt: string | null; error: string | null; ai: boolean;
  summary: { headline: string; points: { text: string; dealIds: string[]; kind: 'change' | 'risk' | 'opportunity' }[]; owners: { ownerId: string; pattern: string; correction: string }[]; totals?: { deals: number; value: number; weighted: number; averageBant: number | null; won: number; lost: number } } | null;
}

export interface PipelineStatus {
  ai: boolean; sample: boolean; pipeline: string | null; currency: string;
  sync: { lastAttemptAt: string | null; lastSuccessAt: string | null; error: string | null; gaps: string[]; counts: { deals: number; changed: number; removed: number; activities: number; activitiesRead: number } | null };
  schedule: { enabled: boolean; next: string; timezone: string }; reviewableWeek: string;
  open: (ReviewInfo & { progress: { total: number; done: number; failed: number; waiting: number } }) | null; reviews: ReviewInfo[];
}

export interface ReviewView {
  review: ReviewInfo; currency: string; sample: boolean; quarter: string;
  options: { stages: { id: string; label: string; role: string; maxDays: number | null }[]; owners: { id: string; name: string }[]; countries: string[]; risks: Severity[] };
  thresholds: { qualifiedBant: number; commitBant: number; bestCaseBant: number; coverageGoal: number; silentDays: number };
  metrics: Metrics; previous: { source: 'review' | 'history'; weekStart: string; metrics: Metrics | null }; coverage: Coverage | null; hasTargets: boolean;
  forecast: (Money & { category: Forecast; weighted: number })[]; conversion: { stageId: string; stage: string; decided: number; won: number; medianDaysToWon: number | null }[];
  deals: DealRow[]; actions: Action[]; previousActions: Action[]; support: SupportRequest[]; owners: Performance[]; countries: Performance[];
}

export interface Activity {
  id: string; type: 'note' | 'email' | 'call' | 'meeting' | 'task' | 'message'; at: string; title: string | null; body: string | null; direction: 'inbound' | 'outbound' | null; status: string | null; owner: string;
  from: string | null; to: string | null; attachments: { id: string; name: string | null }[]; onCompany: boolean; inWeek: boolean;
}
export interface DealDetail {
  review: ReviewInfo; deal: { status: string; error: string | null; facts: FullFacts; assessment: FullAssessment | null }; activities: Activity[]; actions: Action[]; previousActions: Action[]; support: SupportRequest[];
  timeline: { at: string; kind: 'stage' | 'amount' | 'close_date' | 'owner'; from: string | null; to: string | null }[];
  history: {
    weekStart: string; stage: string; amount: number | null; closeDate: string | null; daysInStage: number; move: Move; risk: Severity; actions: Action[];
    assessment: { summary: string; bantScore: number; bant: Record<BantKey, number>; momentum: Momentum; forecast: Forecast; blocker: string; requirements: string[]; objections: string[]; stakeholders: string[]; commitments: Commitment[]; changes: string } | null;
  }[];
}

export interface StageRule { role: 'open' | 'parked' | 'excluded' | 'won' | 'lost'; maxDays: number | null }
export interface PipelineSettings {
  schedule: boolean; stages: Record<string, StageRule>; salespersonNoteMax: number; qualifiedBant: number; commitBant: number; bestCaseBant: number; unansweredTouches: number; silentDays: number; coverageGoal: number;
  targets: Record<string, { total: number | null; owners: Record<string, number>; countries: Record<string, number> }>;
}
export interface SettingsView { settings: PipelineSettings; quarter: string; currency: string; stages: (StageRule & { id: string; label: string; custom: boolean })[]; owners: { id: string; name: string }[]; countries: string[] }

export interface Filter { country?: string; owner?: string; stage?: string; risk?: string; icp?: string; minValue?: string; minBant?: string; maxBant?: string; closeFrom?: string; closeTo?: string }

const query = (f: Filter) => {
  const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();
  return q ? `?${q}` : '';
};

export const pipelineApi = {
  status: () => http.get<PipelineStatus>('/pipeline/status'),
  view: (id: string, f: Filter) => http.get<ReviewView>(`/pipeline/reviews/${id}${query(f)}`),
  deal: (id: string, dealId: string) => http.get<DealDetail>(`/pipeline/reviews/${id}/deals/${encodeURIComponent(dealId)}`),
  start: (weekStart?: string) => http.post<{ id: string }>('/pipeline/reviews', weekStart ? { weekStart } : {}),
  advance: () => http.post<{ review: string | null; status: string | null }>('/pipeline/reviews/advance'),
  setAction: (id: string, status: Action['status'], note?: string) => http.put<Action>(`/pipeline/actions/${encodeURIComponent(id)}`, { status, note }),
  setSupport: (id: string, status: SupportRequest['status'], note?: string) => http.put<SupportRequest>(`/pipeline/support/${encodeURIComponent(id)}`, { status, note }),
  settings: () => http.get<SettingsView>('/pipeline/settings'),
  saveSettings: (s: PipelineSettings) => http.put<SettingsView>('/pipeline/settings', s),
  ask: (messages: { role: 'user' | 'assistant'; content: string }[]) => http.post<{ answer: string }>('/pipeline/ask', { messages }),
};

const root = ['pipeline'] as const;
/** Polls while a review is being built, and nudges it along so it also finishes where no scheduler runs. */
export const usePipelineStatus = () =>
  useQuery({
    queryKey: [...root, 'status'],
    queryFn: async () => {
      const s = await pipelineApi.status();
      if (s.open) void pipelineApi.advance().catch(() => undefined);
      return s;
    },
    refetchInterval: (q) => (q.state.data?.open ? 5000 : 60_000),
  });
export const useReview = (id: string | undefined, filter: Filter) =>
  useQuery({ queryKey: [...root, 'review', id ?? '', filter], queryFn: () => pipelineApi.view(id as string, filter), enabled: !!id, placeholderData: (prev) => prev });
export const useDeal = (id: string, dealId: string | null) =>
  useQuery({ queryKey: [...root, 'deal', id, dealId ?? ''], queryFn: () => pipelineApi.deal(id, dealId as string), enabled: !!dealId });
export const usePipelineSettings = () => useQuery({ queryKey: [...root, 'settings'], queryFn: pipelineApi.settings });

export function usePipelineMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => void qc.invalidateQueries({ queryKey: root }) });
}
