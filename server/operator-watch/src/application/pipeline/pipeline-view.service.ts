import { isActive, ownerName, stageBook } from '../../domain/pipeline/facts';
import { baselineMetrics, coverageOf, DealFilter, forecastLines, isStalled, matches, metricsOf, performance, progressed, riskOf } from '../../domain/pipeline/metrics';
import { PipelineStore } from '../../domain/pipeline/pipeline.ports';
import { BANT_KEYS, HistoryPoint, OPEN_REVIEW, PipelineActivity, PipelineMeta, PipelineReview, ReviewAction, ReviewDeal, SEVERITIES, severityRank, SupportRequest } from '../../domain/pipeline/pipeline.types';
import { PipelineReviewService } from '../../domain/pipeline/review.service';
import { addDays, bangkokDay, dayStart, lastCompletedWeek, mondayOf, quarterOf } from '../../domain/pipeline/week';
import { WorkspaceError } from '../../domain/workspace/errors/workspace.errors';
import { PipelineLookup } from '../../infrastructure/pipeline/claude-pipeline';

export class ReviewNotFoundError extends WorkspaceError {}

const MAX_BODY = 6000;

/** A deal as the lists show it: everything measured, and the assessment without its evidence (the detail view has that). */
const slim = (r: ReviewDeal, before: ReviewDeal | undefined) => {
  const { contacts: _c, attachments: _a, ...facts } = r.facts;
  const a = r.assessment;
  return {
    ...facts,
    status: r.status,
    error: r.error,
    risk: riskOf(r),
    stalled: isStalled(r),
    progressed: isActive(r.facts.role) ? progressed(r) : null,
    assessment: a && {
      summary: a.summary, bantScore: a.bantScore, bant: Object.fromEntries(BANT_KEYS.map((k) => [k, { score: a.bant[k].score, status: a.bant[k].status, missing: a.bant[k].missing, nextAction: a.bant[k].nextAction, latestConfirmation: a.bant[k].latestConfirmation }])),
      momentum: a.momentum, momentumReason: a.momentumReason, riskLevel: a.riskLevel, risks: a.risks.map(({ sources, ...x }) => ({ ...x, sources: sources.length })), forecast: a.forecast, blockers: a.blockers,
      bucket: a.bucket, progress: a.week.progress, progressReason: a.week.progressReason, changes: a.week.changes, lastMeaningfulContact: a.lastMeaningfulContact, dropped: a.dropped,
    },
    previous: before ? { stage: before.facts.stage, amount: before.facts.amount, closeDate: before.facts.closeDate, bantScore: before.assessment?.bantScore ?? null, momentum: before.assessment?.momentum ?? null, forecast: before.assessment?.forecast.category ?? null, risk: riskOf(before) } : null,
  };
};

const publicReview = ({ context: _context, ...r }: PipelineReview) => ({ ...r, weekEnd: addDays(r.weekStart, 6) });

/** Everything the Pipeline Review page reads. Nothing here writes to HubSpot. */
export class PipelineViewService {
  constructor(
    private readonly store: PipelineStore,
    private readonly reviews: PipelineReviewService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async status() {
    const [sync, list, open, settings] = await Promise.all([this.store.syncState(), this.store.reviews(), this.store.openReview(), this.reviews.settings()]);
    const now = this.now();
    const monday = mondayOf(now);
    const thisRun = new Date(dayStart(monday).getTime() + 6 * 36e5);
    return {
      ai: this.reviews.hasAi,
      sample: sync.meta?.sample ?? false,
      pipeline: sync.meta?.pipeline ?? null,
      currency: sync.meta?.currency ?? 'USD',
      sync: { lastAttemptAt: sync.lastAttemptAt, lastSuccessAt: sync.lastSuccessAt, error: sync.error, gaps: sync.gaps, counts: sync.counts },
      schedule: { enabled: settings.schedule, next: (now < thisRun ? thisRun : new Date(thisRun.getTime() + 7 * 864e5)).toISOString(), timezone: 'Asia/Bangkok' },
      reviewableWeek: lastCompletedWeek(now),
      open: open && { ...publicReview(open), progress: await this.reviews.progress(open.id) },
      reviews: list.map(publicReview),
    };
  }

  private async load(id: string): Promise<PipelineReview> {
    const review = id === 'latest' ? (await this.store.reviews())[0] && (await this.store.review((await this.store.reviews())[0].id)) : /^[0-9a-f-]{36}$/i.test(id) ? await this.store.review(id) : null;
    if (!review || OPEN_REVIEW.includes(review.status)) throw new ReviewNotFoundError(id === 'latest' ? 'No weekly review has been built yet' : 'Review not found');
    return review;
  }

  private async meta(): Promise<PipelineMeta> {
    const meta = (await this.store.syncState()).meta;
    if (!meta) throw new ReviewNotFoundError('The pipeline has not been read from HubSpot yet');
    return meta;
  }

  /** The stored review for the week before, if there is one. */
  private async before(review: PipelineReview): Promise<PipelineReview | null> {
    return (await this.store.reviews()).find((r) => r.weekStart === addDays(review.weekStart, -7)) ?? null;
  }

  async view(id: string, filter: DealFilter) {
    const review = await this.load(id);
    const [meta, settings, all, actions, support, before] = await Promise.all([this.meta(), this.reviews.settings(), this.store.reviewDeals(review.id), this.store.actions(review.id), this.store.support(), this.before(review)]);
    const day = addDays(review.weekStart, 7);
    const context = review.context ?? { baseline: [], outcomes: [], conversion: [], forecastChecks: [] };
    const rows = all.filter((r) => matches(r, filter));
    const beforeRows = before ? await this.store.reviewDeals(before.id) : [];
    const beforeById = new Map(beforeRows.map((r) => [r.dealId, r]));
    const beforeActions = before ? await this.store.actions(before.id) : [];
    const shown = new Set(rows.map((r) => r.dealId));
    const ownerOk = (o: string | null) => !filter.owner || (o ?? 'none') === filter.owner;
    const name = (k: string) => ownerName(meta, k === 'none' ? null : k);
    const stages = stageBook(meta, settings);
    const byUrgency = (a: SupportRequest, b: SupportRequest) => severityRank(b.urgency) - severityRank(a.urgency) || (b.amount ?? 0) - (a.amount ?? 0);
    const forAction = (a: ReviewAction) => (a.dealId ? shown.has(a.dealId) : ownerOk(a.ownerId) && !filter.country && !filter.stage && !filter.risk);

    return {
      review: publicReview(review),
      currency: meta.currency,
      sample: meta.sample,
      quarter: quarterOf(day),
      filter,
      options: {
        stages: meta.stages.map((s) => ({ id: s.id, label: s.label, role: stages.get(s.id)!.role, maxDays: stages.get(s.id)!.maxDays })),
        owners: [...new Set(all.map((r) => r.facts.ownerId ?? 'none'))].map((id) => ({ id, name: name(id) })).sort((a, b) => a.name.localeCompare(b.name)),
        countries: [...new Set(all.map((r) => r.facts.country ?? 'none'))].sort(),
        risks: SEVERITIES,
      },
      thresholds: { qualifiedBant: settings.qualifiedBant, commitBant: settings.commitBant, bestCaseBant: settings.bestCaseBant, coverageGoal: settings.coverageGoal, silentDays: settings.silentDays },
      metrics: metricsOf(rows, settings, day),
      previous: before
        ? { source: 'review' as const, weekStart: before.weekStart, metrics: metricsOf(beforeRows.filter((r) => matches(r, filter)), settings, review.weekStart) }
        : { source: 'history' as const, weekStart: addDays(review.weekStart, -7), metrics: baselineMetrics(context.baseline, filter, review.weekStart) },
      coverage: coverageOf(rows, context.outcomes, settings, day, { owner: filter.owner, country: filter.country }),
      hasTargets: !!settings.targets[quarterOf(day)],
      forecast: forecastLines(rows.filter((r) => isActive(r.facts.role))),
      conversion: context.conversion,
      deals: rows.map((r) => slim(r, beforeById.get(r.dealId))).sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)),
      actions: actions.filter(forAction),
      previousActions: beforeActions.filter(forAction),
      support: support.filter((s) => shown.has(s.dealId) && (s.status !== 'resolved' || s.lastWeek === review.weekStart)).sort(byUrgency),
      owners: performance('owner', rows, context, beforeActions, settings, day, name),
      countries: performance('country', rows, context, beforeActions, settings, day, (k) => (k === 'none' ? 'No country in HubSpot' : k)),
    };
  }

  async deal(id: string, dealId: string) {
    const review = await this.load(id);
    const row = (await this.store.reviewDeals(review.id)).find((r) => r.dealId === dealId);
    if (!row) throw new ReviewNotFoundError('That deal is not in this review');
    const asOf = dayStart(addDays(review.weekStart, 7)).getTime();
    const [activities, history, actions, support, deals, meta] = await Promise.all([this.store.activitiesOf(dealId), this.store.dealHistory(dealId), this.store.actions(review.id), this.store.support(), this.store.deals(), this.meta()]);
    const before = await this.before(review);
    const deal = deals.find((d) => d.id === dealId);
    const stageName = (v: string | null) => (v ? (meta.stages.find((s) => s.id === v)?.label ?? 'Another pipeline') : null);
    const changes = (kind: 'stage' | 'amount' | 'close_date' | 'owner', points: readonly HistoryPoint[], show: (v: string | null) => string | null) =>
      points.map((p, i) => ({ at: p.at, kind, from: i ? show(points[i - 1].value) : null, to: show(p.value) }));
    const pastActions = new Map<string, ReviewAction[]>();
    for (const rev of (await this.store.reviews()).filter((r) => history.some((h) => h.weekStart === r.weekStart)).slice(0, 26))
      pastActions.set(rev.weekStart, (await this.store.actions(rev.id)).filter((a) => a.dealId === dealId));
    return {
      review: publicReview(review),
      deal: row,
      activities: activities
        .filter((a) => Date.parse(a.createdAt) < asOf)
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((a: PipelineActivity) => ({ ...a, body: a.body && a.body.length > MAX_BODY ? `${a.body.slice(0, MAX_BODY)} …` : a.body, owner: ownerName(meta, a.ownerId), inWeek: Date.parse(a.at) >= dayStart(review.weekStart).getTime() && Date.parse(a.at) < asOf })),
      actions: actions.filter((a) => a.dealId === dealId),
      previousActions: before ? (await this.store.actions(before.id)).filter((a) => a.dealId === dealId) : [],
      support: support.filter((s) => s.dealId === dealId),
      // From HubSpot's own property history: exact, and available before the first stored review.
      timeline: deal
        ? [
            ...changes('stage', deal.history.stage, stageName),
            ...changes('amount', deal.history.amount, (v) => v),
            ...changes('close_date', deal.history.closeDate, (v) => (v && !Number.isNaN(Date.parse(v)) ? bangkokDay(v) : v)),
            ...changes('owner', deal.history.owner, (v) => (v ? ownerName(meta, v) : null)),
          ].sort((a, b) => b.at.localeCompare(a.at))
        : [],
      history: history.map(({ weekStart, row: h }) => ({
        weekStart,
        stage: h.facts.stage, amount: h.facts.amount, closeDate: h.facts.closeDate, daysInStage: h.facts.daysInStage, move: h.facts.move, risk: riskOf(h),
        assessment: h.assessment && {
          summary: h.assessment.summary, bantScore: h.assessment.bantScore, bant: Object.fromEntries(BANT_KEYS.map((k) => [k, h.assessment!.bant[k].score])), momentum: h.assessment.momentum,
          forecast: h.assessment.forecast.category, blocker: h.assessment.blockers.preventingNextStage, requirements: h.assessment.requirements, objections: h.assessment.objections,
          stakeholders: h.assessment.stakeholders.map((s) => `${s.name} (${s.role})`), commitments: h.assessment.week.commitments, changes: h.assessment.week.changes,
        },
        actions: pastActions.get(weekStart) ?? [],
      })),
    };
  }

  async setAction(id: string, status: ReviewAction['status'], note: string | null, by: string) {
    const action = await this.store.action(id);
    if (!action) throw new ReviewNotFoundError('Action not found');
    await this.store.setAction(id, status, by, note);
    return { ...action, status, statusBy: by, statusNote: note };
  }

  async setSupport(id: string, status: SupportRequest['status'], note: string | null, by: string) {
    const request = (await this.store.support()).find((s) => s.id === id);
    if (!request) throw new ReviewNotFoundError('Support request not found');
    const next = { ...request, status, statusBy: by, statusNote: note };
    await this.store.saveSupport([next]);
    return next;
  }

  async settingsView() {
    const [settings, sync, deals] = await Promise.all([this.reviews.settings(), this.store.syncState(), this.store.deals()]);
    const stages = sync.meta ? stageBook(sync.meta, settings) : new Map();
    return {
      settings,
      quarter: quarterOf(bangkokDay(this.now())),
      currency: sync.meta?.currency ?? 'USD',
      stages: (sync.meta?.stages ?? []).map((s) => ({ id: s.id, label: s.label, role: stages.get(s.id).role, maxDays: stages.get(s.id).maxDays, custom: s.id in settings.stages })),
      owners: (sync.meta?.owners ?? []).filter((o) => deals.some((d) => d.ownerId === o.id)).map((o) => ({ id: o.id, name: o.name })),
      countries: [...new Set(deals.map((d) => d.country).filter((c): c is string => !!c))].sort(),
    };
  }

  /** What the assistant can look up: the latest finished review. */
  lookup(): PipelineLookup {
    const latest = async () => {
      const review = await this.load('latest');
      return { review, rows: await this.store.reviewDeals(review.id), meta: await this.meta() };
    };
    const has = (value: string | null, part?: string) => !part || (value ?? '').toLowerCase().includes(part.toLowerCase());
    return {
      overview: async () => {
        const v = await this.view('latest', {});
        const { deals: _d, actions: _a, previousActions: _p, support: _s, options: _o, conversion: _c, ...rest } = v;
        return { ...rest, note: v.hasTargets ? undefined : `No sales target is entered for ${v.quarter} (Pipeline Review → Settings), so coverage cannot be computed.` };
      },
      deals: async (f) => {
        const { review, rows } = await latest();
        const list = rows
          .filter((r) => isActive(r.facts.role))
          .filter((r) => (!f.momentum || r.assessment?.momentum === f.momentum) && (!f.forecast || r.assessment?.forecast.category === f.forecast) && (!f.risk || riskOf(r) === f.risk))
          .filter((r) => !f.risk_category || [...r.facts.risks, ...(r.assessment?.risks ?? [])].some((x) => x.category === f.risk_category))
          .filter((r) => has(r.facts.owner, f.owner) && has(r.facts.country, f.country) && has(r.facts.stage, f.stage) && (f.enterprise == null || r.facts.enterprise === f.enterprise))
          .filter((r) => (f.min_bant == null || (r.assessment?.bantScore ?? -1) >= f.min_bant) && (f.max_bant == null || (r.assessment != null && r.assessment.bantScore <= f.max_bant)))
          .sort((a, b) => (b.facts.amount ?? 0) - (a.facts.amount ?? 0));
        return {
          review_week: review.weekStart, matching: list.length,
          deals: list.slice(0, Math.min(f.limit ?? 40, 80)).map((r) => ({
            deal_id: r.dealId, name: r.facts.name, url: r.facts.url, owner: r.facts.owner, country: r.facts.country, stage: r.facts.stage, days_in_stage: r.facts.daysInStage, stalled: isStalled(r), amount: r.facts.amount,
            close_date: r.facts.closeDate, close_date_pushes: r.facts.closePushes, last_customer_contact: r.facts.lastCustomerContact?.at ?? null, unanswered_outreach: r.facts.outreachSinceContact, risk: riskOf(r),
            risks: [...new Set([...r.facts.risks, ...(r.assessment?.risks ?? [])].map((x) => x.category))], missing_in_hubspot: r.facts.dataGaps,
            ...(r.assessment && {
              summary: r.assessment.summary, bant: r.assessment.bantScore, bant_scores: Object.fromEntries(BANT_KEYS.map((k) => [k, r.assessment!.bant[k].score])), momentum: r.assessment.momentum,
              forecast: r.assessment.forecast.category, ai_close_range: [r.assessment.forecast.closeFrom, r.assessment.forecast.closeTo], blocker: r.assessment.blockers.preventingNextStage,
              support_needed: r.assessment.blockers.support.map((s) => `${s.category}: ${s.what}`),
            }),
          })),
        };
      },
      deal: async (dealId) => {
        const { review, rows } = await latest();
        const row = rows.find((r) => r.dealId === dealId);
        if (!row) throw new Error('No such deal in the latest review');
        return { review_week: review.weekStart, facts: row.facts, assessment: row.assessment, actions: (await this.store.actions(review.id)).filter((a) => a.dealId === dealId) };
      },
      history: async (dealId) => {
        const d = await this.deal('latest', dealId);
        return { history: d.history, hubspot_changes: d.timeline.slice(0, 60) };
      },
      activity: async ({ query, deal_id }) => {
        const { rows, meta } = await latest();
        const ids = deal_id ? [deal_id] : rows.map((r) => r.dealId);
        const names = new Map(rows.map((r) => [r.dealId, r.facts]));
        const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const found: unknown[] = [];
        for (const [dealId, items] of await this.store.activitiesByDeal(ids))
          for (const a of items) {
            const text = `${a.title ?? ''} ${a.body ?? ''}`.toLowerCase();
            if (words.every((w) => text.includes(w))) found.push({ deal_id: dealId, deal: names.get(dealId)?.name, url: names.get(dealId)?.url, id: a.id, type: a.type, direction: a.direction, at: a.at, by: ownerName(meta, a.ownerId), from: a.from, title: a.title, text: (a.body ?? '').slice(0, deal_id ? 3000 : 700) });
          }
        return (found as { at: string }[]).sort((a, b) => b.at.localeCompare(a.at)).slice(0, deal_id ? 40 : 25);
      },
      plan: async () => {
        const { review, meta } = await latest();
        return (await this.store.actions(review.id)).map((a) => ({ ...a, owner: ownerName(meta, a.ownerId) }));
      },
      support: async () => (await this.view('latest', {})).support,
    };
  }
}
