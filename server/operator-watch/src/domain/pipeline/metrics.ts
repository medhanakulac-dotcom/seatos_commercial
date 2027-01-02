import { isActive } from './facts';
import { PipelineSettings } from './pipeline.settings';
import { DealState, ForecastCategory, FORECASTS, Momentum, MOMENTUM, Outcome, ReviewAction, ReviewContext, ReviewDeal, severityRank, Severity } from './pipeline.types';
import { addDays, monthOf, quarterOf } from './week';

export interface DealFilter {
  country?: string;
  /** Owner id; "none" = unassigned. */
  owner?: string;
  stage?: string;
  minValue?: number;
  maxValue?: number;
  minBant?: number;
  maxBant?: number;
  risk?: Severity;
  closeFrom?: string;
  closeTo?: string;
  icp?: string;
}

const inRange = (v: number | null, min?: number, max?: number) => (min == null && max == null) || (v != null && (min == null || v >= min) && (max == null || v <= max));

type Common = Pick<DealState, 'ownerId' | 'country' | 'stageId' | 'amount' | 'closeDate' | 'icp'>;
const matchesCommon = (d: Common, f: DealFilter): boolean => {
  const close = d.closeDate?.slice(0, 10) ?? null;
  return (
    (!f.country || (d.country ?? 'none') === f.country) &&
    (!f.owner || (d.ownerId ?? 'none') === f.owner) &&
    (!f.stage || d.stageId === f.stage) &&
    inRange(d.amount, f.minValue, f.maxValue) &&
    (!f.icp || d.icp === f.icp) &&
    (!f.closeFrom || (!!close && close >= f.closeFrom)) &&
    (!f.closeTo || (!!close && close <= f.closeTo))
  );
};
export const matches = (r: ReviewDeal, f: DealFilter): boolean =>
  matchesCommon(r.facts, f) && inRange(r.assessment?.bantScore ?? null, f.minBant, f.maxBant) && (!f.risk || riskOf(r) === f.risk);

/** The deal's risk level: the AI review's, or the measured risks alone when there is none. */
export const riskOf = (r: ReviewDeal): Severity =>
  r.assessment?.riskLevel ?? r.facts.risks.reduce<Severity>((top, x) => (severityRank(x.level) > severityRank(top) ? x.level : top), 'low');

const hadCustomerContact = (r: ReviewDeal) => r.facts.week.emailsIn + r.facts.week.meetings > 0;
export const progressed = (r: ReviewDeal): boolean => r.assessment?.week.progress ?? (r.facts.move === 'forward' || r.facts.move === 'new' || hadCustomerContact(r));
export const isStalled = (r: ReviewDeal): boolean => r.facts.stageLimitDays != null && r.facts.daysInStage > r.facts.stageLimitDays;

interface Money { count: number; value: number }
const money = <T extends { amount: number | null }>(list: readonly T[]): Money => ({ count: list.length, value: Math.round(list.reduce((s, x) => s + (x.amount ?? 0), 0)) });

export interface Coverage { quarter: string; target: number; won: number; remaining: number; openPipeline: number; ratio: number | null }

export interface Metrics {
  total: Money;
  weighted: number;
  onHold: Money;
  created: Money | null;
  won: Money | null;
  lost: Money | null;
  disqualified: Money | null;
  forward: number | null;
  backward: number | null;
  noProgress: number | null;
  stalled: number;
  postponed: number | null;
  closingMonth: Money;
  closingQuarter: Money;
  closeDateMissing: number;
  closeDatePast: number;
  needSupport: number | null;
  averageBant: number | null;
  assessed: number;
  qualified: Money | null;
  enterprise: Money;
  icp: Money;
  icpUnclassified: number;
}

/** Headline numbers for the deals in view. `day`: the day after the reviewed week ends, which "this month/quarter" refers to. */
export function metricsOf(rows: readonly ReviewDeal[], settings: PipelineSettings, day: string): Metrics {
  const facts = rows.map((r) => r.facts);
  const active = rows.filter((r) => isActive(r.facts.role));
  const a = active.map((r) => r.facts);
  const moved = (...m: string[]) => facts.filter((f) => m.includes(f.move));
  const assessed = active.filter((r) => r.assessment);
  return {
    total: money(a),
    weighted: a.reduce((s, f) => s + f.weighted, 0),
    onHold: money(a.filter((f) => f.role === 'parked')),
    created: money(facts.filter((f) => f.isNew)),
    won: money(moved('won')),
    lost: money(moved('lost')),
    disqualified: money(moved('disqualified')),
    forward: moved('forward').length,
    backward: moved('backward', 'parked').length,
    noProgress: active.filter((r) => !progressed(r)).length,
    stalled: active.filter(isStalled).length,
    postponed: a.filter((f) => f.postponedThisWeek).length,
    ...closing(a, day),
    needSupport: assessed.length ? assessed.filter((r) => r.assessment!.blockers.support.length).length : null,
    averageBant: assessed.length ? Math.round(assessed.reduce((s, r) => s + r.assessment!.bantScore, 0) / assessed.length) : null,
    assessed: assessed.length,
    qualified: assessed.length ? money(assessed.filter((r) => r.assessment!.bantScore >= settings.qualifiedBant).map((r) => r.facts)) : null,
    enterprise: money(a.filter((f) => f.enterprise)),
    icp: money(a.filter((f) => f.icp === 'ICP')),
    icpUnclassified: a.filter((f) => f.icp === 'Unclassified').length,
  };
}

const closing = (a: readonly { closeDate: string | null; amount: number | null }[], day: string) => {
  const on = a.map((f) => ({ amount: f.amount, d: f.closeDate?.slice(0, 10) ?? null }));
  const ahead = on.filter((x) => x.d && x.d >= day);
  return {
    closingMonth: money(ahead.filter((x) => monthOf(x.d!) === monthOf(day))),
    closingQuarter: money(ahead.filter((x) => quarterOf(x.d!) === quarterOf(day))),
    closeDateMissing: on.filter((x) => !x.d).length,
    closeDatePast: on.filter((x) => x.d && x.d < day).length,
  };
};

/** The week before, from HubSpot's history when no review was stored for it. Null for a filter history cannot answer. */
export function baselineMetrics(baseline: readonly DealState[], filter: DealFilter, day: string): Metrics | null {
  if (filter.risk || filter.minBant != null || filter.maxBant != null) return null;
  const a = baseline.filter((d) => isActive(d.role) && matchesCommon(d, filter));
  return {
    total: money(a),
    weighted: a.reduce((s, d) => s + d.weighted, 0),
    onHold: money(a.filter((d) => d.role === 'parked')),
    created: null, won: null, lost: null, disqualified: null, forward: null, backward: null, noProgress: null, postponed: null,
    stalled: a.filter((d) => d.stalled).length,
    ...closing(a, day),
    needSupport: null, averageBant: null, assessed: 0, qualified: null,
    enterprise: money(a.filter((d) => d.enterprise)),
    icp: money(a.filter((d) => d.icp === 'ICP')),
    icpUnclassified: a.filter((d) => d.icp === 'Unclassified').length,
  };
}

/** Coverage of what is left of the quarter's target. Null when no target was entered for exactly this view. */
export function coverageOf(rows: readonly ReviewDeal[], outcomes: readonly Outcome[], settings: PipelineSettings, day: string, view: { owner?: string; country?: string }): Coverage | null {
  const quarter = quarterOf(day);
  const t = settings.targets[quarter];
  const target = !t || (view.owner && view.country) ? null : view.owner ? t.owners[view.owner] : view.country ? t.countries[view.country] : t.total;
  if (!target) return null;
  const mine = (x: { ownerId: string | null; country: string | null }) => (!view.owner || (x.ownerId ?? 'none') === view.owner) && (!view.country || (x.country ?? 'none') === view.country);
  const won = money(outcomes.filter((o) => o.result === 'won' && quarterOf(bangkok(o.at)) === quarter && mine(o))).value;
  const openPipeline = money(rows.filter((r) => r.facts.role === 'open' && mine(r.facts)).map((r) => r.facts)).value;
  const remaining = Math.max(0, target - won);
  return { quarter, target, won, remaining, openPipeline, ratio: remaining ? Math.round((openPipeline / remaining) * 10) / 10 : null };
}
const bangkok = (iso: string) => new Date(Date.parse(iso) + 7 * 36e5).toISOString().slice(0, 10);

export interface ForecastLine extends Money { category: ForecastCategory; weighted: number }
export const forecastLines = (rows: readonly ReviewDeal[]): ForecastLine[] =>
  FORECASTS.map((category) => {
    const list = rows.filter((r) => r.assessment?.forecast.category === category).map((r) => r.facts);
    return { category, ...money(list), weighted: list.reduce((s, f) => s + f.weighted, 0) };
  });

export interface Performance {
  key: string;
  name: string;
  active: Money;
  weighted: number;
  created: Money;
  qualified: Money | null;
  icp: Money;
  icpUnclassified: number;
  enterprise: Money;
  coverage: Coverage | null;
  won: number;
  lost: number;
  disqualified: number;
  forward: number;
  backward: number;
  /** Won / (won + lost) over 90 days, in percent. Null under 5 decided deals. */
  winRate: number | null;
  decided90: number;
  stalledPct: number | null;
  averageDaysInStage: number | null;
  averageBant: number | null;
  momentum: Record<Momentum, number> | null;
  forecastAccuracy: { won: number; total: number } | null;
  /** Share of active deals with an upcoming activity or a next step, in percent. */
  nextStepPct: number | null;
  overdueTasks: number;
  previousPlan: { done: number; total: number } | null;
  patterns: string[];
}

export function performance(
  by: 'owner' | 'country',
  rows: readonly ReviewDeal[],
  context: ReviewContext,
  previousActions: readonly ReviewAction[],
  settings: PipelineSettings,
  day: string,
  nameOf: (key: string) => string,
): Performance[] {
  const keyOf = (x: { ownerId: string | null; country: string | null }) => (by === 'owner' ? x.ownerId : x.country) ?? 'none';
  const countryOf = new Map(rows.map((r) => [r.dealId, r.facts.country]));
  const since90 = addDays(day, -90);
  return [...new Set(rows.map((r) => keyOf(r.facts)))]
    .map((key): Performance => {
      const mine = rows.filter((r) => keyOf(r.facts) === key);
      const active = mine.filter((r) => isActive(r.facts.role));
      const m = metricsOf(mine, settings, day);
      const decided = context.outcomes.filter((o) => keyOf(o) === key && o.result !== 'disqualified' && bangkok(o.at) >= since90);
      const won90 = decided.filter((o) => o.result === 'won').length;
      const checks = context.forecastChecks.filter((c) => keyOf(c) === key);
      const plan = previousActions.filter((a) => a.dealId && (by === 'owner' ? a.ownerId ?? 'none' : (countryOf.get(a.dealId) ?? 'none')) === key);
      const pct = (n: number) => (active.length ? Math.round((n / active.length) * 100) : null);
      const assessed = active.filter((r) => r.assessment);
      const p: Performance = {
        key,
        name: nameOf(key),
        active: m.total,
        weighted: m.weighted,
        created: m.created!,
        qualified: m.qualified,
        icp: m.icp,
        icpUnclassified: m.icpUnclassified,
        enterprise: m.enterprise,
        coverage: key === 'none' ? null : coverageOf(mine, context.outcomes, settings, day, by === 'owner' ? { owner: key } : { country: key }),
        won: m.won!.count,
        lost: m.lost!.count,
        disqualified: m.disqualified!.count,
        forward: m.forward!,
        backward: m.backward!,
        winRate: decided.length >= 5 ? Math.round((won90 / decided.length) * 100) : null,
        decided90: decided.length,
        stalledPct: pct(m.stalled),
        averageDaysInStage: active.length ? Math.round(active.reduce((s, r) => s + r.facts.daysInStage, 0) / active.length) : null,
        averageBant: m.averageBant,
        momentum: assessed.length ? (Object.fromEntries(MOMENTUM.map((x) => [x, assessed.filter((r) => r.assessment!.momentum === x).length])) as Record<Momentum, number>) : null,
        forecastAccuracy: checks.length ? { won: checks.filter((c) => c.won).length, total: checks.length } : null,
        nextStepPct: pct(active.filter((r) => r.facts.nextActivity || r.facts.nextStep).length),
        overdueTasks: active.reduce((s, r) => s + r.facts.overdueTasks.length, 0),
        previousPlan: plan.length ? { done: plan.filter((a) => a.status === 'done').length, total: plan.length } : null,
        patterns: [],
      };
      const moving = p.momentum ? p.momentum.accelerating + p.momentum.progressing : null;
      const closeGap = m.closeDateMissing + m.closeDatePast;
      if (active.length >= 3) {
        if (p.stalledPct! >= 50) p.patterns.push(`${m.stalled} of ${active.length} active deals are past their stage limit. Decide for each: agree a dated next step, put it on hold, or close it.`);
        if (closeGap / active.length >= 0.5) p.patterns.push(`${closeGap} of ${active.length} deals have no usable closing date, so they cannot be forecast. Ask each customer for a decision date and record it.`);
        if (p.nextStepPct! < 50) p.patterns.push(`Only ${p.nextStepPct}% of deals have a next step or upcoming activity. Book the next customer meeting before ending each conversation.`);
        if (moving != null && moving / assessed.length < 0.25) p.patterns.push(`Only ${moving} of ${assessed.length} deals are really moving. Concentrate on the few with a responsive decision-maker.`);
        if (p.averageBant != null && p.averageBant < 35) p.patterns.push(`Average Buyer Readiness is ${p.averageBant}%. Budget, decision-maker and timing need to be asked and written down.`);
        if (!p.created.count) p.patterns.push('No new deal entered the pipeline this week.');
      }
      if (p.coverage?.ratio != null && p.coverage.ratio < settings.coverageGoal) p.patterns.push(`Pipeline covers the remaining ${p.coverage.quarter} target ${p.coverage.ratio}×; the goal is ${settings.coverageGoal}×.`);
      return p;
    })
    .sort((a, b) => b.active.value - a.active.value);
}
