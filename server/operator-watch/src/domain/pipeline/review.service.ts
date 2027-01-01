import { ground, weekEndDay } from './assessment';
import { citableProperties, dealBrief } from './brief';
import { conversion, dealFacts, isActive, outcomes, ownerName, stageBook, stateAt } from './facts';
import { coverageOf, isStalled, metricsOf, performance, riskOf } from './metrics';
import { PipelineAnalyst, PipelineSource, PipelineStore } from './pipeline.ports';
import { PipelineSettings, validatePipelineSettings, withPipelineDefaults } from './pipeline.settings';
import { DealState, PipelineDeal, PipelineMeta, PipelineReview, ReviewAction, ReviewContext, ReviewDeal, ReviewSummary, severityRank, SupportRequest, SyncState } from './pipeline.types';
import { addDays, bangkokDay, dayStart, lastCompletedWeek, mondayOf, quarterOf, scheduledWeek } from './week';
import { WorkspaceError } from '../workspace/errors/workspace.errors';
import { newId } from '../workspace/services/workspace.shared';

const MAX_REVIEW_ATTEMPTS = 4;
const MAX_DEAL_ATTEMPTS = 3;
/** Long enough for a first full read of the pipeline; a crashed step is picked up again after it. */
const STEP_LEASE_MS = 280_000;
const DEAL_LEASE_MS = 240_000;
const RETRY_MS = 60_000;
/** Earlier weeks a deal's brief and the forecast check look back on. */
const HISTORY_WEEKS = 6;
const CHECK_WEEKS = 26;

export interface ReviewProgress { total: number; done: number; failed: number; waiting: number }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/**
 * The weekly review, built in steps that each fit in one scheduler beat: copy HubSpot, measure every deal, have the
 * model read each active deal, then write the plan and the summary. Every step can be repeated after a crash.
 * HubSpot is only read here.
 */
export class PipelineReviewService {
  constructor(
    private readonly store: PipelineStore,
    private readonly source: PipelineSource,
    private readonly analyst: PipelineAnalyst | null,
    private readonly now: () => Date = () => new Date(),
    private readonly concurrency = Math.max(1, Number(process.env.OW_AGENT_CONCURRENCY) || 4),
  ) {}

  get hasAi(): boolean { return !!this.analyst; }

  async settings(): Promise<PipelineSettings> { return withPipelineDefaults(await this.store.settings()); }
  async saveSettings(input: unknown, by: string): Promise<PipelineSettings> {
    const settings = validatePipelineSettings(input);
    await this.store.saveSettings(settings, by);
    return settings;
  }

  /** Copies what changed in HubSpot since the last sync. A failure keeps the previous copy and is recorded. */
  async sync(): Promise<SyncState> {
    const before = await this.store.syncState();
    const startedAt = this.now().toISOString();
    try {
      const [meta, versions, stored] = await Promise.all([this.source.meta(), this.source.versions(), this.store.dealVersions()]);
      const changed = [...versions].filter(([id, v]) => stored.get(id) !== v).map(([id]) => id);
      const removed = [...stored.keys()].filter((id) => !versions.has(id));
      if (changed.length) await this.store.saveDeals(await this.source.deals(changed));
      if (removed.length) await this.store.removeDeals(removed);

      // Activities are read for deals that are open, or were decided recently enough to appear in a review.
      const stages = stageBook(meta, await this.settings());
      const recent = this.now().getTime() - 21 * 864e5;
      const deals = (await this.store.deals()).filter((d) => isActive(stages.get(d.stageId)?.role ?? 'open') || Date.parse(d.history.stage.at(-1)?.at ?? d.modifiedAt) >= recent);
      const known = await this.store.activityVersions();
      const { links, items, gaps } = await this.source.activities(deals, known, before.lastSuccessAt);
      await this.store.saveActivities(items, links);
      const state: SyncState = {
        meta, lastAttemptAt: startedAt, lastSuccessAt: startedAt, error: null,
        gaps: [...gaps, ...(meta.sample ? [] : ['Call and meeting transcripts: HubSpot holds none for this account, so calls and meetings are read from their logged notes.', 'Attached files are listed by name; their contents are not opened.'])],
        counts: { deals: versions.size, changed: changed.length, removed: removed.length, activities: new Set([...links.values()].flat()).size, activitiesRead: items.length },
      };
      await this.store.saveSyncState(state);
      return state;
    } catch (error) {
      const state = { ...before, lastAttemptAt: startedAt, error: message(error) };
      await this.store.saveSyncState(state);
      throw error;
    }
  }

  /** Starts a review of a finished week (default: the last one). One review is built at a time. */
  async start(trigger: 'schedule' | 'manual', by: string, weekStart?: string): Promise<PipelineReview> {
    const now = this.now();
    const week = weekStart ?? lastCompletedWeek(now);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || mondayOf(dayStart(week)) !== week) throw new WorkspaceError('weekStart must be a Monday (YYYY-MM-DD)');
    if (week > lastCompletedWeek(now)) throw new WorkspaceError('That week is not over yet');
    const review = await this.store.createReview({ id: newId(), weekStart: week, trigger, requestedBy: by, now: now.toISOString() });
    if (!review) throw new WorkspaceError(trigger === 'manual' ? 'A review is already being built. Wait for it to finish.' : 'This week already has a review');
    return review;
  }

  /** One scheduler beat: opens Monday's review when it is due, then works on whatever review is open. */
  async tick(budgetMs = 45_000): Promise<{ review: string | null; status: string | null }> {
    const week = scheduledWeek(this.now());
    if (week && (await this.settings()).schedule && !(await this.store.openReview()) && !(await this.store.reviews()).some((r) => r.weekStart === week)) {
      await this.store.createReview({ id: newId(), weekStart: week, trigger: 'schedule', requestedBy: 'schedule', now: this.now().toISOString() });
    }
    return this.advance(budgetMs);
  }

  async advance(budgetMs = 45_000): Promise<{ review: string | null; status: string | null }> {
    const deadline = Date.now() + budgetMs;
    let review = await this.store.openReview();
    if (!review) return { review: null, status: null };
    const id = review.id;
    const now = this.now();
    if (!(await this.store.leaseReview(id, now.toISOString(), new Date(now.getTime() + STEP_LEASE_MS).toISOString()))) return { review: id, status: review.status };
    try {
      if (review.attempts >= MAX_REVIEW_ATTEMPTS) throw new Error(review.error ?? 'The review did not finish');
      while (review && review.status !== 'ready' && review.status !== 'failed') {
        if (review.status === 'syncing') await this.prepare(review);
        else if (review.status === 'assessing') {
          if (!(await this.assess(review, deadline))) break;
        } else await this.finish(review);
        review = await this.store.review(id);
        if (Date.now() >= deadline) break;
      }
      await this.store.releaseReview(id, null, true);
    } catch (error) {
      const failed = review!.attempts + 1 >= MAX_REVIEW_ATTEMPTS;
      await this.store.updateReview(id, failed ? { status: 'failed', error: message(error), finishedAt: this.now().toISOString() } : { error: message(error) });
      await this.store.releaseReview(id, failed ? null : new Date(this.now().getTime() + RETRY_MS).toISOString(), false);
    }
    return { review: id, status: (await this.store.review(id))?.status ?? null };
  }

  async progress(reviewId: string): Promise<ReviewProgress> {
    const rows = (await this.store.reviewDeals(reviewId)).filter((r) => r.status !== 'skipped');
    const n = (...s: string[]) => rows.filter((r) => s.includes(r.status)).length;
    return { total: rows.length, done: n('done'), failed: n('failed'), waiting: n('pending', 'working') };
  }

  // ── step 1: copy HubSpot and measure ────────────────────────────────────────────────────────────────────────────────

  private async prepare(review: PipelineReview): Promise<void> {
    const sync = await this.sync();
    const meta = sync.meta!;
    const settings = await this.settings();
    const stages = stageBook(meta, settings);
    const weekStart = dayStart(review.weekStart);
    const asOf = dayStart(addDays(review.weekStart, 7));
    const deals = await this.store.deals();
    const activities = await this.store.activitiesByDeal(deals.map((d) => d.id));

    const rows: ReviewDeal[] = deals.flatMap((deal) => {
      const facts = dealFacts(deal, activities.get(deal.id) ?? [], weekStart, asOf, meta, settings, stages);
      // In the review: every active deal, and every deal that was won, lost or disqualified during the week.
      if (!facts || (!isActive(facts.role) && facts.move === 'none')) return [];
      return [{ reviewId: review.id, dealId: deal.id, status: isActive(facts.role) && this.analyst ? 'pending' : 'skipped', attempts: 0, error: null, facts, assessment: null }];
    });
    await this.store.saveReviewDeals(rows);
    await this.store.updateReview(review.id, { status: 'assessing', syncedAt: sync.lastSuccessAt!, ai: !!this.analyst, error: null, context: await this.context(review, deals, meta, settings, weekStart, asOf) });
  }

  private async context(review: PipelineReview, deals: readonly PipelineDeal[], meta: PipelineMeta, settings: PipelineSettings, weekStart: Date, asOf: Date): Promise<ReviewContext> {
    const stages = stageBook(meta, settings);
    const baseline = deals.flatMap((d): DealState[] => {
      const s = stateAt(d, weekStart, stages);
      if (!s || !isActive(s.role)) return [];
      const { since: _since, previousStageId: _previous, ...state } = s;
      return [state];
    });
    const decided = outcomes(deals, asOf, stages);
    const wonIds = new Set(decided.filter((o) => o.result === 'won').map((o) => o.dealId));
    // How earlier commit / best-case forecasts turned out, once their latest date has passed.
    const day = bangkokDay(asOf);
    const seen = new Set<string>();
    const forecastChecks: ReviewContext['forecastChecks'][number][] = [];
    for (const earlier of (await this.store.reviews()).filter((r) => r.weekStart < review.weekStart).slice(0, CHECK_WEEKS).reverse()) {
      for (const r of await this.store.reviewDeals(earlier.id)) {
        const f = r.assessment?.forecast;
        if (!f || seen.has(r.dealId) || (f.category !== 'commit' && f.category !== 'best_case') || !f.closeTo || f.closeTo >= day) continue;
        seen.add(r.dealId);
        forecastChecks.push({ dealId: r.dealId, ownerId: r.facts.ownerId, country: r.facts.country, category: f.category, won: wonIds.has(r.dealId) });
      }
    }
    return { baseline, outcomes: decided, conversion: conversion(deals, asOf, stages), forecastChecks };
  }

  // ── step 2: read each active deal ───────────────────────────────────────────────────────────────────────────────────

  /** True when every deal is done; false when time ran out or another worker still holds some. */
  private async assess(review: PipelineReview, deadline: number): Promise<boolean> {
    if (!this.analyst) {
      await this.store.updateReview(review.id, { status: 'summarizing' });
      return true;
    }
    const sync = await this.store.syncState();
    const settings = await this.settings();
    const previous = await this.previousActions(review);
    const deals = new Map((await this.store.deals()).map((d) => [d.id, d]));
    for (;;) {
      if (Date.now() >= deadline) return false;
      const now = this.now();
      const claimed = await this.store.claimDeals(review.id, this.concurrency, now.toISOString(), new Date(now.getTime() + DEAL_LEASE_MS).toISOString(), MAX_DEAL_ATTEMPTS);
      if (!claimed.length) {
        if ((await this.progress(review.id)).waiting) return false;
        await this.store.updateReview(review.id, { status: 'summarizing' });
        return true;
      }
      await Promise.all(claimed.map((row) => this.assessOne(review, row, deals.get(row.dealId), sync.meta!, settings, previous.filter((a) => a.dealId === row.dealId))));
    }
  }

  private async assessOne(review: PipelineReview, row: ReviewDeal, deal: PipelineDeal | undefined, meta: PipelineMeta, settings: PipelineSettings, openActions: readonly ReviewAction[]): Promise<void> {
    try {
      if (!deal) throw new Error('The deal is no longer in the pipeline');
      const asOf = dayStart(addDays(review.weekStart, 7));
      // Only what existed when the week ended, so a rebuilt review reads the same as the original.
      const activities = (await this.store.activitiesOf(row.dealId)).filter((a) => Date.parse(a.createdAt) < asOf.getTime());
      const earlier = (await this.store.dealHistory(row.dealId)).filter((h) => h.weekStart < review.weekStart).slice(0, HISTORY_WEEKS);
      const brief = dealBrief({ deal, facts: row.facts, activities, weekStart: review.weekStart, meta, conversion: review.context?.conversion ?? [], earlier, openActions });
      const raw = await this.analyst!.assess(brief);
      const assessment = ground(raw, { facts: row.facts, activities, properties: citableProperties(deal, row.facts), settings, previousActionIds: openActions.map((a) => a.id), weekEnd: weekEndDay(review.weekStart) });
      await this.store.finishDeal(review.id, row.dealId, { status: 'done', assessment, error: null });
    } catch (error) {
      // Back to the queue until its attempts are used up; the claim then marks it failed.
      await this.store.finishDeal(review.id, row.dealId, { status: row.attempts >= MAX_DEAL_ATTEMPTS ? 'failed' : 'pending', assessment: null, error: message(error) });
    }
  }

  private async previousActions(review: PipelineReview): Promise<ReviewAction[]> {
    const last = (await this.store.reviews()).find((r) => r.weekStart < review.weekStart);
    return last ? (await this.store.actions(last.id)).filter((a) => a.status === 'open') : [];
  }

  // ── step 3: plan, support requests, summary ─────────────────────────────────────────────────────────────────────────

  private async finish(review: PipelineReview): Promise<void> {
    const rows = await this.store.reviewDeals(review.id);
    const settings = await this.settings();
    const meta = (await this.store.syncState()).meta!;
    const day = addDays(review.weekStart, 7);
    const context = review.context!;

    const actions: ReviewAction[] = rows.flatMap((r) =>
      (r.assessment?.actions ?? []).map((a, n): ReviewAction => ({
        ...a, id: `${review.id}:${r.dealId}:${n}`, reviewId: review.id, weekStart: review.weekStart, dealId: r.dealId, dealName: r.facts.name, ownerId: r.facts.ownerId,
        bucket: r.assessment!.bucket ?? 'must_advance', status: 'open', statusBy: null, statusNote: null,
      })),
    );
    // Must Create comes from numbers, not from a deal: the target gap, or a week without any new deal.
    const owners = [...new Set(rows.filter((r) => isActive(r.facts.role)).map((r) => r.facts.ownerId).filter((o): o is string => !!o))];
    for (const owner of owners) {
      const mine = rows.filter((r) => r.facts.ownerId === owner);
      const coverage = coverageOf(mine, context.outcomes, settings, day, { owner });
      const created = mine.filter((r) => r.facts.isNew).length;
      const gap = coverage ? Math.round(coverage.remaining * settings.coverageGoal - coverage.openPipeline) : 0;
      if (gap <= 0 && created > 0) continue;
      const name = ownerName(meta, owner);
      actions.push({
        id: `${review.id}:create:${owner}`, reviewId: review.id, weekStart: review.weekStart, dealId: null, dealName: null, ownerId: owner, bucket: 'must_create', status: 'open', statusBy: null, statusNote: null,
        action: gap > 0 ? `Add ${meta.currency} ${gap.toLocaleString('en-US')} of new pipeline: book first meetings with operators that match the ICP and create each deal with an amount and a closing date.` : 'Create at least one new deal from a first meeting with an operator that matches the ICP, with an amount and a closing date.',
        contact: name,
        reason: gap > 0 ? `Open pipeline of ${coverage!.openPipeline.toLocaleString('en-US')} covers the remaining ${coverage!.quarter} target (${coverage!.remaining.toLocaleString('en-US')}) ${coverage!.ratio ?? 0}×; the goal is ${settings.coverageGoal}×.` : `No deal of ${name} entered the pipeline in the week of ${review.weekStart}.`,
        deadline: addDays(review.weekStart, 13),
        outcome: 'New deals in HubSpot with a named contact, an amount and a closing date.',
        success: gap > 0 ? `New deals worth at least ${gap.toLocaleString('en-US')} exist in HubSpot by the deadline.` : 'At least one new deal exists in HubSpot by the deadline.',
      });
    }
    await this.store.saveActions(actions);

    // What last week's plan came to, where this week's activity shows it. People's own marks are never overwritten.
    const previous = new Map((await this.previousActions(review)).map((a) => [a.id, a]));
    for (const r of rows) for (const p of r.assessment?.previousActions ?? []) {
      if (p.status !== 'unknown' && previous.has(p.id)) await this.store.setAction(p.id, p.status, 'ai', p.note || null);
    }

    const existing = new Map((await this.store.support()).map((s) => [s.id, s]));
    const support: SupportRequest[] = rows.flatMap((r) =>
      (r.assessment?.blockers.support ?? []).map((need): SupportRequest => {
        const id = `${r.dealId}:${need.category}`;
        const old = existing.get(id);
        return {
          ...need, id, dealId: r.dealId, dealName: r.facts.name, ownerId: r.facts.ownerId, amount: r.facts.amount, firstWeek: old?.firstWeek ?? review.weekStart, lastWeek: review.weekStart,
          // Raised again after it was resolved: it is open again.
          status: !old || old.status === 'resolved' ? 'open' : old.status, statusBy: old && old.status !== 'resolved' ? old.statusBy : null, statusNote: old && old.status !== 'resolved' ? old.statusNote : null,
        };
      }),
    );
    await this.store.saveSupport(support);

    const m = metricsOf(rows, settings, day);
    const written = await this.summary(review, rows, actions, meta, settings, day);
    await this.store.updateReview(review.id, {
      summary: { ...(written ?? { headline: '', points: [], owners: [] }), totals: { deals: m.total.count, value: m.total.value, weighted: Math.round(m.weighted), averageBant: m.averageBant, won: m.won?.value ?? 0, lost: m.lost?.count ?? 0 } },
    });
    await this.store.publishReview(review.id, this.now().toISOString());
  }

  private async summary(review: PipelineReview, rows: readonly ReviewDeal[], actions: readonly ReviewAction[], meta: PipelineMeta, settings: PipelineSettings, day: string): Promise<Omit<ReviewSummary, 'totals'> | null> {
    if (!this.analyst || !rows.some((r) => r.assessment)) return null;
    const line = (r: ReviewDeal) => ({
      deal_id: r.dealId, name: r.facts.name, owner_id: r.facts.ownerId, owner: r.facts.owner, country: r.facts.country, stage: r.facts.stage, amount: r.facts.amount, move: r.facts.move,
      days_in_stage: r.facts.daysInStage, stalled: isStalled(r), close_date: r.facts.closeDate, postponed: r.facts.postponedThisWeek, risk: riskOf(r),
      ...(r.assessment && {
        summary: r.assessment.summary, bant: r.assessment.bantScore, momentum: r.assessment.momentum, forecast: r.assessment.forecast.category, progress: r.assessment.week.progress,
        blocker: r.assessment.blockers.preventingNextStage, support: r.assessment.blockers.support.map((s) => `${s.category}: ${s.what}`),
        top_risks: r.assessment.risks.filter((x) => severityRank(x.level) >= 2).map((x) => x.category),
      }),
    });
    const ordered = [...rows].sort((a, b) => (b.facts.amount ?? 0) - (a.facts.amount ?? 0));
    const brief = [
      `Week reviewed: ${review.weekStart} to ${addDays(review.weekStart, 6)}. Currency: ${meta.currency}. Quarter: ${quarterOf(day)}.`,
      `Numbers (already on the dashboard):\n${JSON.stringify(metricsOf(rows, settings, day))}`,
      `Per salesperson:\n${JSON.stringify(performance('owner', rows, review.context!, [], settings, day, (k) => ownerName(meta, k === 'none' ? null : k)).map(({ patterns, momentum, ...p }) => ({ owner_id: p.key, name: p.name, active: p.active, created: p.created, stalled_pct: p.stalledPct, average_bant: p.averageBant, next_step_pct: p.nextStepPct, overdue_tasks: p.overdueTasks, momentum, coverage: p.coverage, measured_patterns: patterns })))}`,
      `Deals, largest first:\n${JSON.stringify(ordered.slice(0, 120).map(line))}`,
      `Actions planned: ${actions.length}.`,
    ].join('\n\n');
    try {
      const out = await this.analyst.summarize(brief);
      const ids = new Set(rows.map((r) => r.dealId));
      const owners = new Set(rows.map((r) => r.facts.ownerId));
      return {
        headline: out.headline,
        points: out.points.map((p) => ({ kind: p.kind, text: p.text, dealIds: p.deal_ids.filter((x) => ids.has(x)) })).filter((p) => p.text.trim()),
        owners: out.owners.filter((o) => owners.has(o.owner_id)).map((o) => ({ ownerId: o.owner_id, pattern: o.pattern, correction: o.correction })),
      };
    } catch {
      // The review stands without its opening paragraph.
      return null;
    }
  }
}
