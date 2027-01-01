import { PipelineSettings, stageRule } from './pipeline.settings';
import {
  DealFacts, DealState, Evidence, HistoryPoint, Move, Outcome, PipelineActivity, PipelineDeal, PipelineMeta, PipelineStageInfo, Risk, RiskCategory, Severity, StageConversion, StageRole,
} from './pipeline.types';
import { bangkokDay, DAY_MS, daysBetween } from './week';

/** Measured from HubSpot's records and property history. No judgement and no model here. */

interface Stage extends PipelineStageInfo { role: StageRole; maxDays: number | null }
export type StageBook = ReadonlyMap<string, Stage>;
export const stageBook = (meta: PipelineMeta, settings: PipelineSettings): StageBook => new Map(meta.stages.map((s) => [s.id, { ...s, ...stageRule(s, settings) }]));

/** Oldest first, without repeats of the same value. */
function steps(points: readonly HistoryPoint[]): HistoryPoint[] {
  const out: HistoryPoint[] = [];
  for (const p of [...points].sort((a, b) => a.at.localeCompare(b.at))) if (!out.length || out.at(-1)!.value !== p.value) out.push(p);
  return out;
}
const before = (points: readonly HistoryPoint[], at: Date): HistoryPoint[] => steps(points).filter((p) => Date.parse(p.at) < at.getTime());

/** A value as it stood at a moment. Without any history at all, the current value is the only thing known. */
const valueAt = (points: readonly HistoryPoint[], at: Date, current: string | null): string | null => (points.length ? (before(points, at).at(-1)?.value ?? null) : current);

const number = (v: string | null): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const isoDate = (v: string | null): string | null => {
  if (!v) return null;
  const t = new Date(/^\d+$/.test(v) ? Number(v) : v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};

/** The amount at a moment, converted with today's rate (HubSpot keeps history in the deal's own currency). */
function amountAt(deal: PipelineDeal, at: Date): number | null {
  const raw = number(valueAt(deal.history.amount, at, deal.amountRaw == null ? null : String(deal.amountRaw)));
  if (raw == null || deal.amount == null) return raw == null ? null : deal.amountRaw === raw ? deal.amount : null;
  return deal.amountRaw ? Math.round(raw * (deal.amount / deal.amountRaw) * 100) / 100 : raw;
}

const isEnterprise = (deal: PipelineDeal) => /enterprise/i.test(deal.project ?? '');
const icpOf = (deal: PipelineDeal): DealFacts['icp'] => deal.icp ?? 'Unclassified';

/** The deal as it stood just before `at`, or null when it was not in this pipeline yet. */
export function stateAt(deal: PipelineDeal, at: Date, stages: StageBook): (DealState & { since: string; previousStageId: string | null }) | null {
  const path = before(deal.history.stage, at);
  const point = path.at(-1) ?? (deal.history.stage.length ? undefined : { value: deal.stageId, at: deal.createdAt });
  const stage = point?.value ? stages.get(point.value) : undefined;
  if (!point || !stage || Date.parse(point.at) >= at.getTime()) return null;
  const amount = amountAt(deal, at);
  const daysInStage = daysBetween(point.at, at);
  return {
    dealId: deal.id,
    name: deal.name,
    ownerId: valueAt(deal.history.owner, at, deal.ownerId),
    country: deal.country,
    stageId: stage.id,
    stage: stage.label,
    role: stage.role,
    amount,
    weighted: stage.role === 'open' || stage.role === 'parked' ? Math.round((amount ?? 0) * stage.probability) : 0,
    closeDate: isoDate(valueAt(deal.history.closeDate, at, deal.closeDate)),
    icp: icpOf(deal),
    enterprise: isEnterprise(deal),
    daysInStage,
    stalled: stage.maxDays != null && daysInStage > stage.maxDays,
    since: point.at,
    previousStageId: path.at(-2)?.value ?? null,
  };
}

export const isActive = (role: StageRole): boolean => role === 'open' || role === 'parked';

function moveOf(from: ReturnType<typeof stateAt>, to: NonNullable<ReturnType<typeof stateAt>>, stages: StageBook): Move {
  if (to.role === 'won') return from?.role === 'won' ? 'none' : 'won';
  if (to.role === 'lost') return from?.role === 'lost' ? 'none' : 'lost';
  if (to.role === 'excluded') return from?.role === 'excluded' ? 'none' : 'disqualified';
  if (!from) return 'new';
  if (from.stageId === to.stageId) return 'none';
  if (to.role === 'parked') return 'parked';
  if (from.role !== 'open') return from.role === 'won' ? 'backward' : 'forward'; // reopened or taken off hold
  return stages.get(to.stageId)!.order > stages.get(from.stageId)!.order ? 'forward' : 'backward';
}

// ── activities ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** HubSpot's built-in "Connected" call outcome. */
const CONNECTED = 'f240bbac-87c9-4f6e-bf70-924b57d47db7';
const NOT_HELD = /cancel|no.?show|reschedul/i;

/** Known by the end of the week: happened before it, or was already planned by then. */
export const knownBy = (a: PipelineActivity, asOf: Date): boolean => Date.parse(a.at) < asOf.getTime() || Date.parse(a.createdAt) < asOf.getTime();
const happened = (a: PipelineActivity, asOf: Date): boolean => a.type !== 'task' && Date.parse(a.at) < asOf.getTime();

/** Two-way contact that HubSpot itself records as such. A note or a logged chat may also describe one; the AI weighs those. */
export const isCustomerContact = (a: PipelineActivity): boolean =>
  (a.type === 'email' && a.direction === 'inbound') ||
  (a.type === 'meeting' && !NOT_HELD.test(a.status ?? '')) ||
  (a.type === 'call' && (a.direction === 'inbound' || a.status === CONNECTED || /^connected$/i.test(a.status ?? '')));
const isOutreach = (a: PipelineActivity): boolean => (a.type === 'email' && a.direction === 'outbound') || (a.type === 'call' && !isCustomerContact(a));
const isDone = (a: PipelineActivity) => /complete/i.test(a.status ?? '');

const TYPE_LABEL = { note: 'Note', email: 'Email', call: 'Call', meeting: 'Meeting', task: 'Task', message: 'Message' } as const;
export const evidenceOf = (a: PipelineActivity, dealUrl: string): Evidence => ({ id: a.id, type: a.type, at: a.at, title: a.title || `${TYPE_LABEL[a.type]} ${bangkokDay(a.at)}`, url: dealUrl });
export const propertyEvidence = (name: string, deal: { url: string }): Evidence => ({ id: `property:${name}`, type: 'property', at: null, title: `HubSpot field: ${name}`, url: deal.url });

export function dealFacts(deal: PipelineDeal, activities: readonly PipelineActivity[], weekStart: Date, asOf: Date, meta: PipelineMeta, settings: PipelineSettings, stages = stageBook(meta, settings)): DealFacts | null {
  const now = stateAt(deal, asOf, stages);
  if (!now) return null;
  const then = stateAt(deal, weekStart, stages);
  const stage = stages.get(now.stageId)!;
  const active = isActive(now.role);
  const known = activities.filter((a) => knownBy(a, asOf)).sort((a, b) => b.at.localeCompare(a.at));
  const past = known.filter((a) => happened(a, asOf));
  const ev = (a: PipelineActivity) => evidenceOf(a, deal.url);

  const contact = past.find(isCustomerContact) ?? null;
  const outreach = past.filter((a) => isOutreach(a) && (!contact || a.at > contact.at));
  const inWeek = past.filter((a) => Date.parse(a.at) >= weekStart.getTime());
  const count = (test: (a: PipelineActivity) => boolean) => inWeek.filter(test).length;
  const openTasks = known.filter((a) => a.type === 'task' && !isDone(a));
  const overdueTasks = openTasks.filter((a) => Date.parse(a.at) < asOf.getTime()).map(ev);
  const upcoming = known.filter((a) => Date.parse(a.at) >= asOf.getTime() && (a.type === 'task' ? !isDone(a) : a.type === 'meeting' && !NOT_HELD.test(a.status ?? ''))).at(-1);

  const dates = before(deal.history.closeDate, asOf).map((p) => isoDate(p.value)).filter((d): d is string => !!d).map((d) => bangkokDay(d));
  const closePushes = dates.filter((d, i) => i > 0 && d > dates[i - 1]).length;
  const closeDate = now.closeDate ? bangkokDay(now.closeDate) : null;
  const previousCloseDate = then?.closeDate ? bangkokDay(then.closeDate) : null;
  const closeDateStatus = !closeDate ? 'missing' : closeDate < bangkokDay(asOf) ? 'past' : 'future';

  const arr = deal.arr ?? (deal.monthlyFeeUsd ? deal.monthlyFeeUsd * 12 : null);
  const dataGaps = [
    now.amount == null || now.amount === 0 ? 'Deal amount' : '',
    closeDateStatus === 'missing' ? 'Expected closing date' : closeDateStatus === 'past' && active ? 'Expected closing date is in the past' : '',
    !deal.country ? 'Country' : '',
    !deal.icp ? 'ICP classification' : '',
    !now.ownerId ? 'Deal owner' : '',
    !deal.decisionMaker ? 'Decision maker' : '',
    !deal.contacts.length ? 'Associated contact' : '',
    !deal.companies.length ? 'Associated company' : '',
  ].filter(Boolean);

  const facts: Omit<DealFacts, 'risks'> = {
    dealId: deal.id,
    name: deal.name,
    url: deal.url,
    company: deal.companies[0]?.name ?? null,
    country: deal.country,
    ownerId: now.ownerId,
    owner: ownerName(meta, now.ownerId),
    amount: now.amount,
    arr,
    arrBasis: deal.arr != null ? 'HubSpot annual recurring revenue' : arr != null ? '12 × monthly fee in HubSpot' : null,
    icp: icpOf(deal),
    enterprise: now.enterprise,
    segment: deal.segment,
    stageId: now.stageId,
    stage: now.stage,
    role: now.role,
    stageRank: now.role === 'parked' ? -1 : stage.order,
    previousStage: now.previousStageId ? (stages.get(now.previousStageId)?.label ?? 'Another pipeline') : null,
    daysInStage: now.daysInStage,
    stageLimitDays: stage.maxDays,
    ageDays: daysBetween(deal.createdAt, asOf),
    probability: stage.probability,
    weighted: now.weighted,
    move: moveOf(then, now, stages),
    isNew: !then,
    closeDate,
    closeDateStatus,
    closePushes,
    postponedThisWeek: !!closeDate && !!previousCloseDate && closeDate > previousCloseDate,
    previousCloseDate,
    previousAmount: then?.amount ?? null,
    lastActivityAt: past[0]?.at ?? null,
    lastCustomerContact: contact && ev(contact),
    outreachSinceContact: outreach.length,
    week: {
      emailsOut: count((a) => a.type === 'email' && a.direction !== 'inbound'),
      emailsIn: count((a) => a.type === 'email' && a.direction === 'inbound'),
      calls: count((a) => a.type === 'call'),
      meetings: count((a) => a.type === 'meeting' && !NOT_HELD.test(a.status ?? '')),
      notes: count((a) => a.type === 'note'),
      messages: count((a) => a.type === 'message'),
      tasksDone: known.filter((a) => a.type === 'task' && isDone(a) && Date.parse(a.at) >= weekStart.getTime() && Date.parse(a.at) < asOf.getTime()).length,
    },
    nextActivity: upcoming ? ev(upcoming) : null,
    nextStep: deal.nextStep,
    overdueTasks,
    contacts: deal.contacts,
    attachments: past.flatMap((a) => a.attachments.map((f) => ({ name: f.name ?? `File ${f.id}`, url: f.url, at: a.at }))),
    activityCount: known.length,
    dataGaps,
  };
  return { ...facts, risks: active ? ruleRisks(facts, settings, asOf, outreach.slice(0, 5).map(ev)) : [] };
}

export const ownerName = (meta: PipelineMeta, id: string | null): string => (id ? (meta.owners.find((o) => o.id === id)?.name ?? `Owner ${id}`) : 'Unassigned');

function ruleRisks(f: Omit<DealFacts, 'risks'>, s: PipelineSettings, asOf: Date, outreach: Evidence[]): Risk[] {
  const risks: Risk[] = [];
  const prop = (name: string) => [propertyEvidence(name, f)];
  const add = (category: RiskCategory, level: Severity, rationale: string, sources: readonly Evidence[]) => risks.push({ category, level, rationale, basis: 'rule', sources });

  if (f.stageLimitDays != null && f.daysInStage > f.stageLimitDays)
    add('stage_aging', f.daysInStage > f.stageLimitDays * 4 ? 'high' : 'medium', `${f.daysInStage} days in ${f.stage}; the limit is ${f.stageLimitDays}.`, prop('dealstage'));
  const silent = f.lastCustomerContact?.at ? daysBetween(f.lastCustomerContact.at, asOf) : null;
  if (f.outreachSinceContact >= s.unansweredTouches)
    add('no_response', 'high', `${f.outreachSinceContact} outbound emails or unconnected calls ${silent == null ? 'and no customer contact is logged' : `since the last customer contact ${silent} days ago`}.`, outreach);
  else if (silent == null || silent > s.silentDays)
    add('no_response', 'medium', silent == null ? 'No customer contact (reply, held meeting or connected call) is logged in HubSpot.' : `No logged customer contact for ${silent} days.`, f.lastCustomerContact ? [f.lastCustomerContact] : []);
  if (f.closeDateStatus === 'past') add('unrealistic_close_date', 'medium', `The expected closing date, ${f.closeDate}, has passed and the deal is still open.`, prop('closedate'));
  if (f.closePushes >= 2) add('repeated_postponement', f.closePushes >= 4 ? 'high' : 'medium', `The expected closing date was moved later ${f.closePushes} times.`, prop('closedate'));
  if (!f.nextActivity && !f.nextStep) add('no_next_step', 'medium', 'No upcoming meeting or open task, and the next-step field is empty.', prop('hs_next_step'));
  if (f.contacts.length === 1) add('single_contact', 'low', `Only one contact is linked: ${f.contacts[0].name}.`, prop('num_associated_contacts'));
  if (f.overdueTasks.length) add('unfulfilled_commitment', f.overdueTasks.length >= 3 ? 'medium' : 'low', `${f.overdueTasks.length} task${f.overdueTasks.length > 1 ? 's are' : ' is'} overdue in HubSpot.`, f.overdueTasks.slice(0, 5));
  if (f.dataGaps.length) add('missing_crm_data', f.dataGaps.length >= 4 ? 'medium' : 'low', `Missing or inconsistent: ${f.dataGaps.join(', ')}.`, []);
  return risks;
}

// ── history across the whole pipeline ─────────────────────────────────────────────────────────────────────────────────

/** Every deal decided in the year before `asOf`, by when it entered the final stage it is still in. */
export function outcomes(deals: readonly PipelineDeal[], asOf: Date, stages: StageBook): Outcome[] {
  return deals.flatMap((d) => {
    const s = stateAt(d, asOf, stages);
    if (!s || isActive(s.role) || asOf.getTime() - Date.parse(s.since) > 365 * DAY_MS) return [];
    return [{ dealId: d.id, ownerId: s.ownerId, country: s.country, amount: s.amount, at: s.since, result: s.role === 'won' ? 'won' : s.role === 'lost' ? 'lost' : 'disqualified' } satisfies Outcome];
  });
}

/** For each working stage: of the deals that were ever in it and are decided, how many were won and how long that took. */
export function conversion(deals: readonly PipelineDeal[], asOf: Date, stages: StageBook): StageConversion[] {
  const states = deals.map((d) => ({ path: before(d.history.stage, asOf), end: stateAt(d, asOf, stages) })).filter((x) => x.end && !isActive(x.end.role));
  return [...stages.values()]
    .filter((s) => isActive(s.role))
    .sort((a, b) => a.order - b.order)
    .map((s) => {
      const through = states.filter((x) => x.path.some((p) => p.value === s.id));
      const won = through.filter((x) => x.end!.role === 'won');
      const days = won.map((x) => daysBetween(x.path.find((p) => p.value === s.id)!.at, x.end!.since)).sort((a, b) => a - b);
      return { stageId: s.id, stage: s.label, decided: through.length, won: won.length, medianDaysToWon: days.length ? days[Math.floor(days.length / 2)] : null };
    });
}
