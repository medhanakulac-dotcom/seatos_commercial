import { BANT_QUESTIONS } from './assessment';
import { BANT_KEYS, DealFacts, PipelineActivity, PipelineDeal, PipelineMeta, ReviewAction, ReviewDeal, StageConversion } from './pipeline.types';
import { addDays, bangkokDay, dayStart } from './week';
import { ownerName } from './facts';

/** What the model is given about one deal: everything that exists on it, newest first, with the id to cite for each item. */

const MAX_TOTAL = 70_000;
const MAX_THIS_WEEK = 5000;
const MAX_EARLIER = 1500;

/** HubSpot fields the model may cite as `property:<name>`. Empty ones are left out (and named as missing). */
export function citableProperties(deal: PipelineDeal, f: DealFacts): Record<string, string> {
  const all: Record<string, string | null> = {
    dealstage: f.stage,
    amount: f.amount == null ? null : String(f.amount),
    closedate: f.closeDate,
    decision_maker_name: deal.decisionMaker,
    hs_next_step: deal.nextStep,
    country: deal.country,
    client_segment: deal.segment,
    project: deal.project,
    icp: deal.icp,
    hs_arr: deal.arr == null ? null : String(deal.arr),
    monthly_fee_amount: deal.monthlyFeeUsd == null ? null : String(deal.monthlyFeeUsd),
    contacts: deal.contacts.map((c) => [c.name, c.title, c.email].filter(Boolean).join(', ')).join(' | ') || null,
  };
  return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => !!e[1]));
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)} […cut]` : s);

export interface BriefInput {
  readonly deal: PipelineDeal;
  readonly facts: DealFacts;
  readonly activities: readonly PipelineActivity[];
  readonly weekStart: string;
  readonly meta: PipelineMeta;
  readonly conversion: readonly StageConversion[];
  /** Earlier reviews of this deal, newest first. */
  readonly earlier: readonly { weekStart: string; row: ReviewDeal }[];
  readonly openActions: readonly ReviewAction[];
}

export function dealBrief(i: BriefInput): string {
  const { facts: f, meta } = i;
  const start = dayStart(i.weekStart).getTime();
  const end = dayStart(addDays(i.weekStart, 7)).getTime();
  const { risks, contacts: _c, url: _u, attachments, ...measured } = f;
  let left = MAX_TOTAL;
  let omitted = 0;
  const items = [...i.activities]
    .sort((a, b) => b.at.localeCompare(a.at))
    .flatMap((a) => {
      const t = Date.parse(a.at);
      const week = t >= start && t < end;
      const text = [
        `[${a.id}] ${a.type}${a.direction ? ` ${a.direction}` : ''} · ${bangkokDay(a.at)}${week ? ' · THIS WEEK' : t >= end ? ' · PLANNED' : ''} · by ${ownerName(meta, a.ownerId)}${a.from ? ` · from ${a.from}` : ''}${a.to ? ` · to ${a.to}` : ''}${a.status ? ` · status ${a.status}` : ''}${a.onCompany ? ' · logged on the company' : ''}`,
        a.title ? `Title: ${a.title}` : '',
        clip(a.body ?? '(no text)', week ? MAX_THIS_WEEK : MAX_EARLIER),
        a.attachments.length ? `Attached (not opened): ${a.attachments.map((x) => x.name ?? x.id).join(', ')}` : '',
      ].filter(Boolean).join('\n');
      if (text.length > left) {
        omitted++;
        return [];
      }
      left -= text.length;
      return [text];
    });

  const history = i.earlier.map(({ weekStart, row: { facts: p, assessment: a } }) => ({
    week: weekStart, stage: p.stage, amount: p.amount, close_date: p.closeDate,
    ...(a && {
      summary: a.summary, momentum: a.momentum, forecast: a.forecast.category, blocker: a.blockers.preventingNextStage, requirements: a.requirements, objections: a.objections,
      stakeholders: a.stakeholders.map((s) => `${s.name} (${s.role})`),
      bant: Object.fromEntries(BANT_KEYS.map((k) => [k, { score: a.bant[k].score, evidence: a.bant[k].evidence.map((e) => ({ text: e.text, sources: e.sources.map((s) => s.id) })) }])),
      open_commitments: a.week.commitments.filter((c) => c.status !== 'fulfilled').map((c) => ({ by: c.by, text: c.text, due: c.due, sources: c.sources.map((s) => s.id) })),
    }),
  }));

  return [
    `Reviewed week: ${i.weekStart} to ${addDays(i.weekStart, 6)} (Monday to Sunday, Bangkok). Judge the deal as of the end of that week.`,
    `Measured from HubSpot (correct; do not recompute):\n${JSON.stringify(measured)}`,
    `HubSpot fields you may cite as "property:<name>":\n${JSON.stringify(citableProperties(i.deal, f))}`,
    `Risks already flagged by rules (repeat one only to add evidence):\n${risks.map((r) => `- ${r.category} (${r.level}): ${r.rationale}`).join('\n') || 'none'}`,
    `How deals did from each stage so far (won of decided): ${i.conversion.map((c) => `${c.stage} ${c.won}/${c.decided}${c.medianDaysToWon == null ? '' : `, median ${c.medianDaysToWon} days to win`}`).join('; ')}`,
    `Earlier weekly reviews, newest first:\n${history.length ? JSON.stringify(history) : 'none: this is the first review of this deal'}`,
    `Open actions from the last review (report on each in previous_actions):\n${i.openActions.length ? JSON.stringify(i.openActions.map((a) => ({ id: a.id, action: a.action, contact: a.contact, deadline: a.deadline, success: a.success }))) : 'none'}`,
    attachments.length ? `Attached files (names only, contents not read): ${attachments.slice(0, 20).map((a) => a.name).join(', ')}` : '',
    `Activity, newest first${omitted ? ` (${omitted} more left out for length)` : ''}:\n<activity>\n${items.join('\n\n') || 'No activity is logged for this deal.'}\n</activity>`,
  ].filter(Boolean).join('\n\n');
}

export const BANT_QUESTION_LIST = BANT_KEYS.map((k) => `${k}:\n${BANT_QUESTIONS[k].map((q, n) => `  ${n + 1}. ${q}`).join('\n')}`).join('\n');
