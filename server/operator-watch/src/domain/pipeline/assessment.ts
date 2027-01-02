import { z } from 'zod/v4';
import { evidenceOf, isCustomerContact, propertyEvidence } from './facts';
import { PipelineSettings } from './pipeline.settings';
import {
  BANT_KEYS, BantDimension, BantKey, Claim, DealAssessment, DealFacts, Evidence, FORECASTS, ForecastCategory, MOMENTUM, ORIGINS, PipelineActivity, PLAN_BUCKETS, Risk, RISK_CATEGORIES, SEVERITIES, Severity, severityRank, SUPPORT_CATEGORIES,
} from './pipeline.types';
import { addDays } from './week';

/** The Buyer Readiness questions every deal is asked. One without evidence is shown as unknown, never guessed. */
export const BANT_QUESTIONS: Readonly<Record<BantKey, readonly string[]>> = {
  budget: ['Has pricing been presented?', 'Has the customer confirmed their available budget?', 'Can the customer afford the proposed solution?', 'Is pricing an objection?', 'Has budget been approved?', 'Who controls the budget?'],
  authority: ['Who is the decision-maker?', 'Who is the economic buyer?', 'Who influences the decision?', 'Who is the internal champion?', 'Has the sales team communicated directly with the decision-maker?', "What is the customer's approval process?"],
  need: ['What business problems does the customer have?', 'What is the business impact of those problems?', 'Why does the customer need SeatOS?', 'Is the customer dissatisfied with their existing solution?', 'Can SeatOS meet the requirements?', 'Is the need urgent or optional?', 'Is there a measurable business case?'],
  timeline: ['When does the customer intend to decide?', 'When will the contract be signed?', 'When does the customer expect implementation?', 'Is there a compelling event or deadline?', 'What dependencies could delay the decision?', 'Is the expected closing date realistic?'],
};

// ── what the model returns ────────────────────────────────────────────────────────────────────────────────────────────
// Every field is required ("" or [] when there is nothing to say), which keeps the output format simple.

const sources = z.array(z.string()).describe('Source ids exactly as given, e.g. "email-123" or "property:hs_next_step"');
const claim = z.object({
  text: z.string(),
  origin: z.enum(ORIGINS).describe('customer: their own words in an inbound email or logged chat · salesperson: written by our team · inference: your conclusion'),
  quote: z.string().describe('Exact words copied from one source, in the original language; "" if none'),
  sources,
});
const dimension = z.object({
  score: z.number().int().describe('0 unknown, 1 identified but unconfirmed, 2 partially confirmed, 3 confirmed with evidence'),
  status: z.string(),
  answers: z.array(z.object({ question: z.number().int().describe('Number of the question in the list'), answer: z.string() })).describe('Only the questions the evidence answers'),
  evidence: z.array(claim),
  missing: z.array(z.string()),
  next_action: z.string(),
});
const grade = z.enum(['low', 'medium', 'high']);

export const AssessmentOutput = z.object({
  summary: z.string().describe('2–3 sentences: is this deal moving towards a commercial decision, and why or why not'),
  week: z.object({
    our_people: z.array(z.string()),
    customer_people: z.array(z.string()),
    discussed: z.array(claim),
    requests: z.array(claim),
    concerns: z.array(claim),
    commitments: z.array(z.object({ by: z.enum(['seatos', 'customer']), due: z.string().describe('YYYY-MM-DD or ""'), status: z.enum(['open', 'fulfilled', 'missed', 'unknown']), claim })),
    changes: z.string().describe('What changed compared with earlier weeks'),
    meaningful_progress: z.boolean(),
    progress_reason: z.string(),
  }),
  stakeholders: z.array(z.object({ name: z.string(), role: z.string(), sources })),
  requirements: z.array(z.string()),
  objections: z.array(z.string()),
  last_meaningful_contact: z.string().describe('Source id of the last exchange where the customer took part, or ""'),
  bant: z.object({ budget: dimension, authority: dimension, need: dimension, timeline: dimension }),
  momentum: z.enum(MOMENTUM),
  momentum_reason: z.string(),
  risks: z.array(z.object({ category: z.enum(RISK_CATEGORIES), level: z.enum(SEVERITIES), rationale: z.string(), sources })),
  forecast: z.object({
    category: z.enum(FORECASTS),
    close_from: z.string().describe('YYYY-MM-DD, or "" when the evidence supports no date'),
    close_to: z.string().describe('YYYY-MM-DD or ""'),
    confidence: grade,
    reasons: z.array(z.string()),
    milestones: z.array(z.string()),
    conditions: z.array(z.string()),
    postponement_risk: grade,
    loss_risk: grade,
  }),
  blockers: z.object({
    why_not_closed: z.string(),
    preventing_next_stage: z.string(),
    rep_can_resolve: z.enum(['yes', 'no', 'unknown']),
    support: z.array(z.object({ category: z.enum(SUPPORT_CATEGORIES), what: z.string(), who: z.string(), by_date: z.string().describe('YYYY-MM-DD or ""'), impact: z.string(), urgency: z.enum(SEVERITIES) })),
  }),
  plan: z.object({
    bucket: z.enum(PLAN_BUCKETS).describe('Never must_create for a deal'),
    actions: z.array(z.object({ action: z.string(), contact: z.string(), reason: z.string(), deadline: z.string().describe('YYYY-MM-DD'), outcome: z.string(), success: z.string() })),
  }),
  previous_actions: z.array(z.object({ id: z.string(), status: z.enum(['done', 'not_done', 'unknown']), note: z.string(), sources })),
});
export type AssessmentOutput = z.infer<typeof AssessmentOutput>;

/**
 * The assessment in three requests. As one output format it is refused by the API ("The compiled grammar is too
 * large"), so each part is asked for on its own and the answers are joined. Together the parts hold every field once.
 */
export const ASSESSMENT_PARTS = {
  week: AssessmentOutput.pick({ summary: true, week: true, stakeholders: true, requirements: true, objections: true, last_meaningful_contact: true, previous_actions: true }),
  bant: AssessmentOutput.pick({ bant: true }),
  outlook: AssessmentOutput.pick({ momentum: true, momentum_reason: true, risks: true, forecast: true, blockers: true, plan: true }),
};

// ── what the product accepts ──────────────────────────────────────────────────────────────────────────────────────────

const flat = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\u200b]+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();
const date = (s: string): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null);

/** Sources where the customer speaks for themselves. Notes, meetings and calls are our team's account of what was said. */
const customerCanSpeak = (a: PipelineActivity): boolean => (a.type === 'email' && a.direction === 'inbound') || a.type === 'message';

export interface GroundingInput {
  readonly facts: DealFacts;
  readonly activities: readonly PipelineActivity[];
  /** HubSpot fields shown to the model, by name. */
  readonly properties: Readonly<Record<string, string>>;
  readonly settings: PipelineSettings;
  /** Ids of last week's open actions for this deal. */
  readonly previousActionIds: readonly string[];
  /** Last day of the reviewed week. */
  readonly weekEnd: string;
}

/**
 * Turns the model's output into an assessment that only holds what can be checked: unknown sources are removed, a
 * documented statement without a source is dropped, a quote must really be in its source, "customer said" needs the
 * customer's own words, and Buyer Readiness scores and forecast categories are limited by the evidence that is left.
 */
export function ground(raw: AssessmentOutput, input: GroundingInput): DealAssessment {
  const { facts, settings } = input;
  const byId = new Map(input.activities.map((a) => [a.id, a]));
  let dropped = 0;

  const resolve = (ids: readonly string[]): Evidence[] =>
    [...new Set(ids)].flatMap((id) => {
      const a = byId.get(id);
      if (a) return [evidenceOf(a, facts.url)];
      const name = id.startsWith('property:') ? id.slice(9) : '';
      return name && name in input.properties ? [propertyEvidence(name, facts)] : [];
    });
  const textOf = (id: string): string => {
    const a = byId.get(id);
    return flat(a ? `${a.title ?? ''} ${a.body ?? ''}` : (input.properties[id.slice(9)] ?? ''));
  };
  const toClaim = (c: z.infer<typeof claim>): Claim[] => {
    const evidence = resolve(c.sources);
    if (!c.text.trim()) return [];
    if (!evidence.length) {
      if (c.origin === 'inference') return [{ text: c.text, origin: 'inference', quote: null, sources: [] }];
      dropped++;
      return [];
    }
    const wanted = flat(c.quote);
    const quotedIn = wanted.length >= 3 ? evidence.filter((e) => textOf(e.id).includes(wanted)) : [];
    const spoken = quotedIn.some((e) => byId.has(e.id) && customerCanSpeak(byId.get(e.id)!));
    // "The customer said" without their words to show for it: our team's account if one of us wrote the source, otherwise a reading of it.
    const ours = evidence.some((e) => !byId.has(e.id) || !customerCanSpeak(byId.get(e.id)!));
    return [{ text: c.text, origin: c.origin === 'customer' && !spoken ? (ours ? 'salesperson' : 'inference') : c.origin, quote: quotedIn.length ? c.quote.trim() : null, sources: evidence }];
  };
  const claims = (list: readonly z.infer<typeof claim>[]) => list.flatMap(toClaim);

  const toDimension = (key: BantKey): BantDimension => {
    const d = raw.bant[key];
    const evidence = claims(d.evidence);
    const documented = evidence.filter((e) => e.origin !== 'inference');
    const fromActivity = documented.filter((e) => e.sources.some((s) => s.type !== 'property'));
    const limit = documented.some((e) => e.origin === 'customer') ? 3 : fromActivity.length ? settings.salespersonNoteMax : documented.length ? 1 : 0;
    const proposed = Math.min(3, Math.max(0, Math.round(d.score)));
    const score = Math.min(proposed, limit);
    const answered = new Map(d.answers.filter((a) => a.answer.trim()).map((a) => [a.question, a.answer.trim()]));
    const dates = fromActivity.flatMap((e) => e.sources.map((s) => s.at)).filter((x): x is string => !!x).sort();
    return {
      score,
      status: score === 0 ? 'Unknown: no evidence in HubSpot' : d.status,
      answers: BANT_QUESTIONS[key].map((question, i) => ({ question, answer: score === 0 ? null : (answered.get(i + 1) ?? null) })),
      evidence,
      latestConfirmation: dates.at(-1) ?? null,
      missing: d.missing.length || score === 3 ? d.missing : [`No documented evidence for ${key}`],
      nextAction: d.next_action,
      cappedBecause:
        score === proposed ? null : limit === 0 ? 'No documented evidence was found.' : limit === 1 ? 'Only a HubSpot field supports it; no conversation does.' : "Supported by the salesperson's notes, not by the customer's own words.",
    };
  };
  const bant = Object.fromEntries(BANT_KEYS.map((k) => [k, toDimension(k)])) as Record<BantKey, BantDimension>;
  const bantScore = Math.round((BANT_KEYS.reduce((sum, k) => sum + bant[k].score, 0) / (3 * BANT_KEYS.length)) * 100);

  // Nothing but our own outreach happened: that is activity, not progress, whatever the model made of it.
  const customerTookPart = input.activities.some((a) => a.at >= weekStartOf(input.weekEnd) && a.at < weekEndOf(input.weekEnd) && (customerCanSpeak(a) || isCustomerContact(a) || a.type === 'note'));
  const movedOn = facts.move === 'forward' || facts.move === 'won';
  const progress = raw.week.meaningful_progress && (customerTookPart || movedOn);
  const momentum = !progress && !movedOn && (raw.momentum === 'accelerating' || raw.momentum === 'progressing') ? 'stagnant' : raw.momentum;

  const risks = mergeRisks([
    ...facts.risks,
    ...bantRisks(bant, bantScore, facts, settings),
    ...raw.risks.flatMap((r): Risk[] => {
      const evidence = resolve(r.sources);
      if (r.sources.length && !evidence.length) {
        dropped++;
        return [];
      }
      return [{ category: r.category, level: r.level, rationale: r.rationale, basis: 'ai', sources: evidence }];
    }),
    ...(progress ? [] : [{ category: 'no_weekly_progress', level: 'low', rationale: raw.week.progress_reason || 'Nothing this week moved the customer towards a decision.', basis: 'ai', sources: [] } satisfies Risk]),
  ]);
  const riskLevel = risks.reduce<Severity>((top, r) => (severityRank(r.level) > severityRank(top) ? r.level : top), 'low');

  const [category, adjusted] = limitForecast(raw.forecast.category, bantScore, momentum, riskLevel, facts, settings);
  const from = date(raw.forecast.close_from);
  const to = date(raw.forecast.close_to);
  const useful = to && to > input.weekEnd;
  const resolvedLast = resolve([raw.last_meaningful_contact])[0] ?? null;

  return {
    summary: raw.summary,
    week: {
      ours: raw.week.our_people,
      theirs: raw.week.customer_people,
      discussed: claims(raw.week.discussed),
      requests: claims(raw.week.requests),
      concerns: claims(raw.week.concerns),
      commitments: raw.week.commitments.flatMap((c) => toClaim(c.claim).filter((x) => x.sources.length).map((x) => ({ ...x, by: c.by, due: date(c.due), status: c.status }))),
      changes: raw.week.changes,
      progress,
      progressReason: raw.week.meaningful_progress && !progress ? 'Only our own outreach is logged this week; without a customer response it is not counted as progress.' : raw.week.progress_reason,
    },
    stakeholders: raw.stakeholders.map((s) => ({ name: s.name, role: s.role, sources: resolve(s.sources) })).filter((s) => s.sources.length || facts.contacts.some((c) => c.name === s.name)),
    requirements: raw.requirements,
    objections: raw.objections,
    lastMeaningfulContact: resolvedLast && resolvedLast.type !== 'property' ? resolvedLast : facts.lastCustomerContact,
    bant,
    bantScore,
    momentum,
    momentumReason: momentum === raw.momentum ? raw.momentum_reason : 'No customer-side progress is documented this week, so activity alone is not counted as momentum.',
    risks,
    riskLevel,
    forecast: {
      category,
      closeFrom: useful ? from : null,
      closeTo: useful ? to : null,
      confidence: category === 'commit' || bantScore >= settings.commitBant ? raw.forecast.confidence : raw.forecast.confidence === 'high' ? 'medium' : raw.forecast.confidence,
      reasons: raw.forecast.reasons,
      milestones: raw.forecast.milestones,
      conditions: raw.forecast.conditions,
      postponementRisk: raw.forecast.postponement_risk,
      lossRisk: raw.forecast.loss_risk,
      adjusted,
    },
    blockers: {
      whyNotClosed: raw.blockers.why_not_closed,
      preventingNextStage: raw.blockers.preventing_next_stage,
      repCanResolve: raw.blockers.rep_can_resolve,
      support: raw.blockers.support.map((s) => ({ category: s.category, what: s.what, who: s.who, byDate: date(s.by_date), impact: s.impact, urgency: s.urgency })),
    },
    bucket: raw.plan.bucket === 'must_create' ? 'must_qualify' : raw.plan.bucket === 'must_close' && category !== 'commit' && category !== 'best_case' ? 'must_advance' : raw.plan.bucket,
    actions: raw.plan.actions
      .filter((a) => a.action.trim())
      .slice(0, 4)
      .map((a) => ({ ...a, deadline: date(a.deadline) && a.deadline > input.weekEnd ? a.deadline : addDays(input.weekEnd, 5) })),
    previousActions: raw.previous_actions
      .filter((p) => input.previousActionIds.includes(p.id))
      .map((p) => {
        const evidence = resolve(p.sources);
        return { id: p.id, note: p.note, sources: evidence, status: p.status === 'done' && !evidence.length ? 'unknown' : p.status };
      }),
    dropped,
  };
}

const weekEndOf = (day: string) => new Date(Date.parse(`${addDays(day, 1)}T00:00:00+07:00`)).toISOString();
const weekStartOf = (day: string) => new Date(Date.parse(`${addDays(day, -6)}T00:00:00+07:00`)).toISOString();

/** Proposal stage and later: where budget, decision-maker and need should no longer be open questions. */
const isLate = (f: DealFacts) => f.probability >= 0.6;

function bantRisks(bant: Record<BantKey, BantDimension>, score: number, f: DealFacts, s: PipelineSettings): Risk[] {
  const late = isLate(f);
  const risk = (category: Risk['category'], level: Severity, rationale: string, key?: BantKey): Risk => ({ category, level, rationale, basis: 'rule', sources: key ? bant[key].evidence.flatMap((e) => e.sources).slice(0, 3) : [] });
  return [
    ...(bant.authority.score === 0 ? [risk('missing_decision_maker', late ? 'high' : 'medium', 'No decision-maker is identified in HubSpot.')] : []),
    ...(bant.budget.score < 2 ? [risk('unconfirmed_budget', late ? 'high' : 'low', bant.budget.score === 0 ? 'Nothing in HubSpot shows a budget.' : 'A budget is mentioned but not confirmed.', 'budget')] : []),
    ...(bant.need.score < 2 ? [risk('weak_need', late ? 'high' : 'low', bant.need.score === 0 ? 'No business need is documented.' : 'The business need is only identified, not confirmed.', 'need')] : []),
    ...(late && score < s.qualifiedBant ? [risk('stage_misalignment', 'high', `The deal is in ${f.stage}, but Buyer Readiness is ${score}% (qualified from ${s.qualifiedBant}%).`)] : []),
  ];
}

/** One entry per category: the most severe reading wins, and both rationales are kept. */
function mergeRisks(all: readonly Risk[]): Risk[] {
  const out = new Map<string, Risk>();
  for (const r of all) {
    const seen = out.get(r.category);
    if (!seen) {
      out.set(r.category, r);
      continue;
    }
    const [top, other] = severityRank(r.level) > severityRank(seen.level) ? [r, seen] : [seen, r];
    out.set(r.category, { ...top, rationale: top.rationale === other.rationale ? top.rationale : `${top.rationale} ${other.rationale}`, sources: [...new Map([...top.sources, ...other.sources].map((e) => [e.id, e])).values()] });
  }
  return [...out.values()].sort((a, b) => severityRank(b.level) - severityRank(a.level));
}

/** The highest category the evidence allows; the model may always be more careful. */
function limitForecast(proposed: ForecastCategory, bant: number, momentum: string, risk: Severity, f: DealFacts, s: PipelineSettings): [ForecastCategory, string | null] {
  const moving = momentum === 'accelerating' || momentum === 'progressing';
  if (proposed === 'commit') {
    const why = [bant < s.commitBant ? `Buyer Readiness is ${bant}% (Commit needs ${s.commitBant}%)` : '', !moving ? `momentum is ${momentum}` : '', risk === 'critical' ? 'a critical risk is open' : '', !isLate(f) ? `the stage is ${f.stage}` : '', f.role === 'parked' ? 'the deal is on hold' : ''].filter(Boolean);
    if (!why.length) return ['commit', null];
    const next = limitForecast('best_case', bant, momentum, risk, f, s);
    return [next[0], `Lowered from Commit: ${why.join('; ')}.`];
  }
  if (proposed === 'best_case') {
    const why = [bant < s.bestCaseBant ? `Buyer Readiness is ${bant}% (Best Case needs ${s.bestCaseBant}%)` : '', momentum === 'inactive' || momentum === 'regressing' ? `momentum is ${momentum}` : '', f.role === 'parked' ? 'the deal is on hold' : ''].filter(Boolean);
    return why.length ? [momentum === 'inactive' || momentum === 'regressing' ? 'at_risk' : 'pipeline', `Lowered from Best Case: ${why.join('; ')}.`] : ['best_case', null];
  }
  return [proposed, null];
}

/** Last day (Sunday) of a review week, from its Monday. */
export const weekEndDay = (weekStart: string): string => addDays(weekStart, 6);
