import { PipelineSource } from '../../domain/pipeline/pipeline.ports';
import { ActivityType, HistoryPoint, PipelineActivity, PipelineDeal, PipelineMeta } from '../../domain/pipeline/pipeline.types';
import { addDays, dayStart, lastCompletedWeek } from '../../domain/pipeline/week';

/**
 * A small invented pipeline for local runs and tests (CRM_SOURCE=mock). Companies and people are fictional, and dates
 * are laid out around the last completed week so a review always has something to read.
 */

const STAGES = [
  ['s-hold', 'Stuck/On Hold', 0.2], ['s-noticp', 'Not ICP', 0.2], ['s-qualified', 'Qualified Leads', 0.2], ['s-contact', 'Contact Made', 0.2], ['s-appointment', 'Appointment Scheduled', 0.4],
  ['s-proposal', 'Solution Proposal Created', 0.6], ['s-presented', 'Proposal Presented', 0.8], ['s-contract', 'Contract Sent', 0.9], ['s-won', 'Contract Signed', 1], ['s-lost', 'Closed Lost', 0],
] as const;
type StageId = (typeof STAGES)[number][0];

const META: PipelineMeta = {
  sample: true,
  pipeline: 'Sales Pipeline (sample data)',
  currency: 'USD',
  stages: STAGES.map(([id, label, probability], order) => ({ id, label, order, probability })),
  owners: [{ id: 'o-1', name: 'Mali Sample', email: null }, { id: 'o-2', name: 'Quan Sample', email: null }],
};

interface Act { type: ActivityType; day: number; title?: string; body: string; direction?: 'inbound' | 'outbound'; status?: string; from?: string; to?: string }
interface Spec {
  id: string; name: string; company: string; owner: string | null; country: string | null; amount: number | null; created: number;
  /** [day offset from the reviewed Monday, stage], oldest first. */
  stages: [number, StageId][];
  /** [day offset when set, closing date as day offset or null]. */
  close?: [number, number | null][];
  amounts?: [number, number][];
  contacts?: [string, string, string][];
  decisionMaker?: string; nextStep?: string; project?: string; icp?: 'ICP' | 'Not ICP';
  acts: Act[];
}

const SPECS: Spec[] = [
  {
    id: '9001', name: 'Andaman Ferry Lines – seatOS', company: 'Andaman Ferry Lines', owner: 'o-1', country: 'Thailand', amount: 48000, created: -70, project: 'Enterprise Project H2 2026', icp: 'ICP',
    stages: [[-70, 's-contact'], [-40, 's-appointment'], [-20, 's-proposal'], [2, 's-presented']], close: [[-40, 20]], decisionMaker: 'Khun Preecha (Managing Director)',
    contacts: [['Preecha S.', 'preecha@andaman-ferry.example', 'Managing Director'], ['Nok T.', 'nok@andaman-ferry.example', 'Operations Manager']],
    acts: [
      { type: 'meeting', day: 2, title: 'Proposal walkthrough', status: 'COMPLETED', body: 'Presented the proposal to Preecha and Nok. Preecha said the budget for a new booking system is approved for this financial year, about 50k USD. They need the agent portal live before high season starts in November. Nok asked whether we can import their existing agent list. We promised to send the import template by Friday.' },
      { type: 'email', day: 3, direction: 'inbound', from: 'preecha@andaman-ferry.example', to: 'mali@seatos.example', title: 'Re: Proposal', body: 'Thank you for the presentation. The board approved the budget of 50,000 USD for this year. I will decide together with our finance director after we see the agent import working. Please send the template.' },
      { type: 'email', day: 4, direction: 'outbound', from: 'mali@seatos.example', to: 'preecha@andaman-ferry.example', title: 'Agent import template', body: 'Dear Khun Preecha, attached is the agent import template as promised. Could we meet next Wednesday to review the imported list?' },
      { type: 'task', day: 9, title: 'Review imported agent list with Andaman', status: 'NOT_STARTED', body: '' },
      { type: 'call', day: -22, direction: 'outbound', status: 'Connected', title: 'Discovery call', body: 'Nok explained they sell 60% through agents and reconcile by spreadsheet. Pain is overbooking in high season.' },
    ],
  },
  {
    id: '9002', name: 'Mekong Express – online booking', company: 'Mekong Express', owner: 'o-2', country: 'Vietnam', amount: 22000, created: -120,
    stages: [[-120, 's-contact'], [-90, 's-appointment'], [-60, 's-proposal']], close: [[-90, -45], [-46, -10], [-11, 18]], contacts: [['Linh P.', 'linh@mekong-express.example', 'Marketing Executive']],
    acts: [
      { type: 'email', day: 1, direction: 'outbound', from: 'quan@seatos.example', to: 'linh@mekong-express.example', title: 'Following up on our proposal', body: 'Hi Linh, just following up on the proposal we sent. Do you have any feedback?' },
      { type: 'email', day: 3, direction: 'outbound', from: 'quan@seatos.example', to: 'linh@mekong-express.example', title: 'Re: Following up on our proposal', body: 'Hi Linh, checking in again. Happy to jump on a call.' },
      { type: 'call', day: 4, direction: 'outbound', status: 'No answer', title: 'Call Linh', body: '' },
      { type: 'email', day: -12, direction: 'outbound', from: 'quan@seatos.example', to: 'linh@mekong-express.example', title: 'Proposal', body: 'Hi Linh, any update from your manager on the proposal?' },
      { type: 'note', day: -58, body: 'Linh likes the product. She says her boss will decide but I have not met him. Price seems ok for them I think.' },
    ],
  },
  {
    id: '9003', name: 'Borneo Coachways', company: 'Borneo Coachways', owner: 'o-1', country: 'Malaysia', amount: 15000, created: -30, stages: [[-30, 's-qualified'], [-8, 's-contact']],
    contacts: [['Farid A.', 'farid@borneo-coach.example', 'General Manager']],
    acts: [
      { type: 'email', day: 1, direction: 'inbound', from: 'farid@borneo-coach.example', to: 'mali@seatos.example', title: 'Re: Intro', body: 'We are interested but your price is higher than what we pay now to our current vendor. Also we need integration with our accounting system before we can move. Can you do SQL Accounting?' },
      { type: 'note', day: 1, body: 'Farid raised price and SQL Accounting integration. Need product team to confirm whether the integration is possible.' },
    ],
  },
  {
    id: '9004', name: 'Siam Van Network', company: 'Siam Van Network', owner: 'o-2', country: 'Thailand', amount: null, created: 2, stages: [[2, 's-qualified']],
    acts: [{ type: 'note', day: 2, body: 'Inbound lead from the website form. No call yet.' }],
  },
  {
    id: '9005', name: 'Java Intercity – renewal and expansion', company: 'Java Intercity', owner: 'o-1', country: 'Indonesia', amount: 60000, created: -90, icp: 'ICP',
    stages: [[-90, 's-appointment'], [-50, 's-presented'], [-30, 's-contract'], [4, 's-won']], close: [[-50, 5]], amounts: [[-90, 60000]],
    contacts: [['Dewi K.', 'dewi@java-intercity.example', 'CEO']], decisionMaker: 'Dewi K. (CEO)',
    acts: [{ type: 'email', day: 4, direction: 'inbound', from: 'dewi@java-intercity.example', to: 'mali@seatos.example', title: 'Signed contract', body: 'Please find the signed contract attached. We look forward to starting on the first of next month.' }],
  },
  {
    id: '9006', name: 'Lanna Green Bus', company: 'Lanna Green Bus', owner: 'o-2', country: 'Thailand', amount: 9000, created: -200, stages: [[-200, 's-contact'], [-150, 's-proposal'], [1, 's-lost']], acts: [
      { type: 'email', day: 0, direction: 'inbound', from: 'owner@lanna-green.example', to: 'quan@seatos.example', title: 'Re: Proposal', body: 'We decided to stay with our current system this year. Thank you.' },
    ],
  },
  {
    id: '9007', name: 'Cebu Island Hopper', company: 'Cebu Island Hopper', owner: 'o-1', country: null, amount: 30000, created: -160, stages: [[-160, 's-contact'], [-140, 's-appointment'], [-100, 's-hold']],
    contacts: [['Ramon D.', 'ramon@cebu-hopper.example', 'Owner']], acts: [{ type: 'note', day: -100, body: 'Ramon said they will revisit after their new vessel is delivered. On hold.' }],
  },
  {
    id: '9008', name: 'Phnom Penh Sorya', company: 'Phnom Penh Sorya', owner: null, country: 'Cambodia', amount: 12000, created: -45, stages: [[-45, 's-appointment'], [3, 's-contact']], close: [[-45, 40]],
    contacts: [['Sokha V.', 'sokha@sorya.example', 'IT Manager']],
    acts: [{ type: 'meeting', day: -44, status: 'COMPLETED', title: 'Intro meeting', body: 'Sokha showed their current ticketing. No budget discussed. He needs to ask the owner.' }],
  },
];

export class SamplePipelineSource implements PipelineSource {
  private readonly deals_: PipelineDeal[];
  private readonly acts = new Map<string, PipelineActivity[]>();

  constructor(now: Date = new Date()) {
    const monday = lastCompletedWeek(now);
    const at = (day: number, hour = 10) => new Date(dayStart(addDays(monday, day)).getTime() + hour * 36e5).toISOString();
    const points = <T>(list: readonly [number, T][] | undefined, value: (v: T) => string | null): HistoryPoint[] => (list ?? []).map(([day, v]) => ({ at: at(day), value: value(v) }));
    this.deals_ = SPECS.map((s) => {
      const close = s.close?.at(-1)?.[1];
      this.acts.set(s.id, s.acts.map((a, n): PipelineActivity => ({
        id: `${a.type}-${s.id}${n}`, type: a.type, at: at(a.day, 11 + n), createdAt: at(Math.min(a.day, 6), 11 + n), modifiedAt: at(Math.min(a.day, 6), 11 + n), title: a.title ?? null, body: a.body || null,
        direction: a.direction ?? null, status: a.status ?? null, ownerId: s.owner, from: a.from ?? null, to: a.to ?? null, attachments: [], transcriptUnread: false, onCompany: false,
      })));
      return {
        id: s.id, name: s.name, url: `https://app.hubspot.com/contacts/sample/record/0-3/${s.id}`, stageId: s.stages.at(-1)![1], amount: s.amount, amountRaw: s.amount, currency: 'USD', ownerId: s.owner,
        country: s.country, createdAt: at(s.created), closeDate: close == null ? null : at(close), modifiedAt: at(6), icp: s.icp ?? null, project: s.project ?? null, segment: null,
        decisionMaker: s.decisionMaker ?? null, nextStep: s.nextStep ?? null, arr: null, monthlyFeeUsd: null, probability: null, lostReason: null,
        companies: [{ id: `c-${s.id}`, name: s.company }], contacts: (s.contacts ?? []).map(([name, email, title], n) => ({ id: `p-${s.id}${n}`, name, email, title })),
        history: {
          stage: points(s.stages, (v) => v), closeDate: points(s.close, (v) => (v == null ? null : at(v))),
          amount: points(s.amounts ?? (s.amount == null ? [] : [[s.created, s.amount]]), (v) => String(v)), owner: s.owner ? [{ at: at(s.created), value: s.owner }] : [],
        },
      };
    });
  }

  async meta() { return META; }
  async versions() { return new Map(this.deals_.map((d) => [d.id, d.modifiedAt])); }
  async deals(ids: readonly string[]) { return this.deals_.filter((d) => ids.includes(d.id)); }
  async activities(deals: readonly PipelineDeal[], known: ReadonlyMap<string, string>) {
    const links = new Map(deals.map((d) => [d.id, (this.acts.get(d.id) ?? []).map((a) => a.id)]));
    const items = deals.flatMap((d) => this.acts.get(d.id) ?? []).filter((a) => known.get(a.id) !== a.modifiedAt);
    return { links, items, gaps: ['Sample data: nothing here comes from HubSpot.'] };
  }
}
