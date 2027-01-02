import { InMemoryPipelineStore } from '../../infrastructure/pipeline/in-memory-pipeline.store';
import { SamplePipelineSource } from '../../infrastructure/pipeline/sample-pipeline.source';
import { withoutQuotedReply } from '../../infrastructure/pipeline/hubspot-pipeline.source';
import { AssessmentOutput, ground } from './assessment';
import { dealFacts, stageBook } from './facts';
import { PipelineAnalyst } from './pipeline.ports';
import { DEFAULT_PIPELINE_SETTINGS, stageRule, validatePipelineSettings } from './pipeline.settings';
import { PipelineActivity } from './pipeline.types';
import { PipelineReviewService } from './review.service';
import { addDays, bangkokDay, dayStart, lastCompletedWeek, mondayOf, scheduledWeek } from './week';

// Wednesday 13 January 2027, 10:00 in Bangkok. The reviewed week is Monday 4 to Sunday 10 January.
const NOW = new Date('2027-01-13T03:00:00Z');
const WEEK = '2027-01-04';

const dim = (score: number, evidence: AssessmentOutput['bant']['budget']['evidence'] = []) => ({ score, status: 's', answers: [], evidence, missing: score < 3 ? ['something'] : [], next_action: 'ask' });
const output = (over: Partial<AssessmentOutput> = {}): AssessmentOutput => ({
  summary: 'Summary.',
  week: { our_people: [], customer_people: [], discussed: [], requests: [], concerns: [], commitments: [], changes: '', meaningful_progress: true, progress_reason: 'r' },
  stakeholders: [], requirements: [], objections: [], last_meaningful_contact: '',
  bant: { budget: dim(0), authority: dim(0), need: dim(0), timeline: dim(0) },
  momentum: 'progressing', momentum_reason: 'm', risks: [],
  forecast: { category: 'pipeline', close_from: '', close_to: '', confidence: 'low', reasons: [], milestones: [], conditions: [], postponement_risk: 'low', loss_risk: 'low' },
  blockers: { why_not_closed: '', preventing_next_stage: '', rep_can_resolve: 'yes', support: [] },
  plan: { bucket: 'must_advance', actions: [{ action: 'Call Preecha about the import', contact: 'Preecha', reason: 'r', deadline: '2027-01-14', outcome: 'o', success: 's' }] },
  previous_actions: [],
  ...over,
});

async function sample() {
  const source = new SamplePipelineSource(NOW);
  const meta = await source.meta();
  const deals = await source.deals([...(await source.versions()).keys()]);
  const { links, items } = await source.activities(deals, new Map());
  const activitiesOf = (id: string): PipelineActivity[] => (links.get(id) ?? []).map((a) => items.find((i) => i.id === a)!);
  const facts = (id: string) => dealFacts(deals.find((d) => d.id === id)!, activitiesOf(id), dayStart(WEEK), dayStart(addDays(WEEK, 7)), meta, DEFAULT_PIPELINE_SETTINGS)!;
  return { source, meta, deals, activitiesOf, facts };
}

describe('review weeks (Bangkok)', () => {
  it('runs Monday to Sunday and is due from Monday 06:00 for a day', () => {
    expect(mondayOf(NOW)).toBe('2027-01-11');
    expect(lastCompletedWeek(NOW)).toBe(WEEK);
    expect(bangkokDay('2027-01-10T17:30:00Z')).toBe('2027-01-11');
    expect(scheduledWeek(new Date('2027-01-10T22:59:00Z'))).toBeNull(); // Monday 05:59
    expect(scheduledWeek(new Date('2027-01-10T23:00:00Z'))).toBe(WEEK); // Monday 06:00
    expect(scheduledWeek(new Date('2027-01-11T22:00:00Z'))).toBe(WEEK); // Tuesday 05:00: still catching up
    expect(scheduledWeek(NOW)).toBeNull();
  });
});

describe('settings', () => {
  it('reads stage roles from labels and lets a stage be overridden', () => {
    const stage = (label: string) => ({ id: 'x', label, order: 1, probability: 0.5 });
    expect(stageRule(stage('Closed Lost'), DEFAULT_PIPELINE_SETTINGS).role).toBe('lost');
    expect(stageRule(stage('Contract Signed'), DEFAULT_PIPELINE_SETTINGS).role).toBe('won');
    expect(stageRule(stage('Not ICP'), DEFAULT_PIPELINE_SETTINGS).role).toBe('excluded');
    expect(stageRule(stage('Stuck/On Hold'), DEFAULT_PIPELINE_SETTINGS).role).toBe('parked');
    expect(stageRule(stage('Contract Sent'), DEFAULT_PIPELINE_SETTINGS)).toEqual({ role: 'open', maxDays: 14 });
    expect(stageRule(stage('Contract Sent'), { ...DEFAULT_PIPELINE_SETTINGS, stages: { x: { role: 'open', maxDays: 30 } } }).maxDays).toBe(30);
  });
  it('rejects values that make no sense', () => {
    expect(() => validatePipelineSettings({ commitBant: 40, bestCaseBant: 60 })).toThrow(/Best Case/);
    expect(() => validatePipelineSettings({ targets: { 'Q1-2027': {} } })).toThrow(/quarter/);
    expect(validatePipelineSettings({ targets: { '2027-Q1': { total: 500000, owners: { 'o-1': 200000 }, countries: {} } } }).targets['2027-Q1'].owners['o-1']).toBe(200000);
  });
});

describe('measured facts', () => {
  it('reads moves, stage age and closing-date history from HubSpot history', async () => {
    const { facts } = await sample();
    const andaman = facts('9001');
    expect(andaman).toMatchObject({ move: 'forward', stage: 'Proposal Presented', previousStage: 'Solution Proposal Created', daysInStage: 4, enterprise: true, icp: 'ICP', isNew: false });
    expect(andaman.week).toMatchObject({ emailsIn: 1, emailsOut: 1, meetings: 1 });
    expect(andaman.nextActivity?.title).toMatch(/imported agent list/);
    expect(facts('9005').move).toBe('won');
    expect(facts('9006').move).toBe('lost');
    expect(facts('9004')).toMatchObject({ isNew: true, move: 'new' });
    expect(facts('9008').move).toBe('backward');
  });

  it('does not take unanswered follow-ups for progress, and flags them', async () => {
    const { facts } = await sample();
    const mekong = facts('9002');
    expect(mekong.lastCustomerContact).toBeNull();
    expect(mekong.outreachSinceContact).toBeGreaterThanOrEqual(3);
    expect(mekong.closePushes).toBe(2);
    const risks = mekong.risks.map((r) => r.category);
    expect(risks).toEqual(expect.arrayContaining(['no_response', 'stage_aging', 'repeated_postponement', 'single_contact']));
    expect(mekong.risks.every((r) => r.basis === 'rule' && r.rationale.length > 10)).toBe(true);
  });

  it('names what HubSpot does not hold', async () => {
    const { facts } = await sample();
    expect(facts('9004').dataGaps).toEqual(expect.arrayContaining(['Deal amount', 'Expected closing date', 'Associated contact', 'Decision maker']));
    expect(facts('9007').dataGaps).toContain('Country');
  });
});

describe('grounding the model output', () => {
  const input = async (id: string) => {
    const s = await sample();
    const deal = s.deals.find((d) => d.id === id)!;
    return { facts: s.facts(id), activities: s.activitiesOf(id), properties: { decision_maker_name: deal.decisionMaker ?? '' }, settings: DEFAULT_PIPELINE_SETTINGS, previousActionIds: ['a-1'], weekEnd: '2027-01-10' };
  };
  const inbound = 'email-90011';
  const meeting = 'meeting-90010';

  it('drops statements without a real source and unverifiable quotes', async () => {
    const a = ground(output({
      week: {
        ...output().week,
        discussed: [
          { text: 'Budget approved', origin: 'customer', quote: 'The board approved the budget of 50,000 USD for this year', sources: [inbound] },
          { text: 'They will sign next week', origin: 'customer', quote: 'We will sign next week', sources: [inbound] },
          { text: 'CEO loves it', origin: 'salesperson', quote: '', sources: ['email-does-not-exist'] },
        ],
      },
    }), await input('9001'));
    expect(a.week.discussed.map((c) => [c.text, c.origin, !!c.quote])).toEqual([['Budget approved', 'customer', true], ['They will sign next week', 'inference', false]]);
    expect(a.dropped).toBe(1);
  });

  it('counts only the customer’s own words as customer-confirmed, and caps Buyer Readiness accordingly', async () => {
    const fromMeeting = { text: 'Budget approved', origin: 'customer' as const, quote: 'the budget for a new booking system is approved', sources: [meeting] };
    const fromCustomer = { text: 'Budget approved', origin: 'customer' as const, quote: 'The board approved the budget of 50,000 USD', sources: [inbound] };
    const a = ground(output({ bant: { budget: dim(3, [fromMeeting]), authority: dim(3, [fromCustomer]), need: dim(3), timeline: dim(2, [{ text: 'guess', origin: 'inference', quote: '', sources: [] }]) } }), await input('9001'));
    expect(a.bant.budget.evidence[0].origin).toBe('salesperson');
    expect(a.bant.budget.score).toBe(2);
    expect(a.bant.budget.cappedBecause).toBeTruthy();
    expect(a.bant.authority.score).toBe(3);
    expect(a.bant.need.score).toBe(0);
    expect(a.bant.timeline.score).toBeLessThanOrEqual(1);
    expect(a.bantScore).toBe(Math.round(((2 + 3 + 0 + a.bant.timeline.score) / 12) * 100));
  });

  it('does not call outreach progress or an unqualified deal a commit', async () => {
    const a = ground(output({ momentum: 'accelerating', forecast: { ...output().forecast, category: 'commit', close_from: '2027-01-20', close_to: '2027-01-15' } }), await input('9002'));
    expect(a.week.progress).toBe(false);
    expect(['stagnant', 'inactive']).toContain(a.momentum);
    expect(a.forecast.category).not.toBe('commit');
    expect(a.forecast.adjusted).toBeTruthy();
    expect(a.risks.map((r) => r.category)).toEqual(expect.arrayContaining(['no_response', 'unconfirmed_budget', 'missing_decision_maker']));
    expect(['high', 'critical']).toContain(a.riskLevel);
  });

  it('accepts "done" for a previous action only with evidence', async () => {
    const a = ground(output({ previous_actions: [{ id: 'a-1', status: 'done', note: 'sent', sources: [] }, { id: 'other', status: 'done', note: '', sources: [inbound] }] }), await input('9001'));
    expect(a.previousActions).toEqual([expect.objectContaining({ id: 'a-1', status: 'unknown' })]);
  });
});

describe('quoted replies', () => {
  it('keeps only the new part of an email', () => {
    expect(withoutQuotedReply('Yes, approved.\n\nOn Mon, 4 Jan 2027 at 10:00, Mali <m@x.example> wrote:\n> Can you confirm?')).toBe('Yes, approved.');
    expect(withoutQuotedReply('Plain text')).toBe('Plain text');
  });
});

describe('the weekly review', () => {
  const make = (analyst: PipelineAnalyst | null, now = NOW) => {
    const store = new InMemoryPipelineStore();
    const clock = { now };
    const service = new PipelineReviewService(store, new SamplePipelineSource(NOW), analyst, () => clock.now, 2);
    return { store, service, clock };
  };
  const analyst = (assess: PipelineAnalyst['assess'] = async () => output()): PipelineAnalyst & { briefs: string[] } => {
    const briefs: string[] = [];
    return { briefs, assess: async (b) => { briefs.push(b); return assess(b); }, summarize: async () => ({ headline: 'Headline', points: [{ kind: 'risk', text: 'Point', deal_ids: ['9002', 'nope'] }], owners: [{ owner_id: 'o-1', pattern: 'p', correction: 'c' }, { owner_id: 'ghost', pattern: 'p', correction: 'c' }] }) };
  };

  it('syncs, assesses every active deal, plans and publishes', async () => {
    const ai = analyst(async (brief) => output({
      blockers: brief.includes('Borneo') ? { why_not_closed: 'x', preventing_next_stage: 'Integration unknown', rep_can_resolve: 'no', support: [{ category: 'integration', what: 'Confirm SQL Accounting integration', who: 'Product lead', by_date: '2027-01-15', impact: '15k', urgency: 'high' }] } : output().blockers,
    }));
    const { store, service } = make(ai);
    const started = await service.start('manual', 'lead@seatos.com');
    expect(started).toMatchObject({ weekStart: WEEK, status: 'syncing', revision: 1 });
    await expect(service.start('manual', 'lead@seatos.com')).rejects.toThrow(/already being built/);
    expect((await service.advance()).status).toBe('ready');

    const review = (await store.reviews())[0];
    expect(review).toMatchObject({ id: started.id, current: true, ai: true });
    expect(review.summary).toMatchObject({ headline: 'Headline', points: [{ dealIds: ['9002'] }], owners: [{ ownerId: 'o-1' }] });
    const rows = await store.reviewDeals(review.id);
    // Six active deals are read by the model; the won and the lost deal are in the review without an assessment.
    expect(rows.filter((r) => r.status === 'done').map((r) => r.dealId).sort()).toEqual(['9001', '9002', '9003', '9004', '9007', '9008']);
    expect(rows.filter((r) => r.status === 'skipped').map((r) => r.facts.move).sort()).toEqual(['lost', 'won']);
    expect(ai.briefs).toHaveLength(6);
    expect(ai.briefs.find((b) => b.includes('Andaman'))).toContain('[email-90011] email inbound');

    const actions = await store.actions(review.id);
    expect(actions.filter((a) => a.dealId).length).toBe(6);
    expect(actions.filter((a) => a.bucket === 'must_create').map((a) => a.ownerId)).toEqual(['o-1']); // o-2 created a deal this week
    expect(await store.support()).toEqual([expect.objectContaining({ dealId: '9003', category: 'integration', status: 'open', firstWeek: WEEK })]);
    expect((await store.syncState()).lastSuccessAt).toBe(NOW.toISOString());
  });

  it('works without an AI key: measured facts and rule risks only', async () => {
    const { store, service } = make(null);
    await service.start('manual', 'x');
    expect((await service.advance()).status).toBe('ready');
    const review = (await store.reviews())[0];
    expect(review.ai).toBe(false);
    expect(review.summary?.headline).toBe('');
    expect(review.summary?.totals.deals).toBe(6);
    expect((await store.reviewDeals(review.id)).every((r) => r.status === 'skipped' && r.assessment === null)).toBe(true);
  });

  it('retries a failing deal, then reports it as failed without blocking the review', async () => {
    let calls = 0;
    const ai = analyst(async (brief) => { if (brief.includes('Mekong')) { calls++; throw new Error('model unavailable'); } return output(); });
    const { store, service } = make(ai);
    await service.start('manual', 'x');
    expect((await service.advance()).status).toBe('ready');
    expect(calls).toBe(3);
    const row = (await store.reviewDeals((await store.reviews())[0].id)).find((r) => r.dealId === '9002')!;
    expect(row).toMatchObject({ status: 'failed', error: 'model unavailable', assessment: null });
  });

  it('opens Monday’s review once, and a rebuild replaces it as a new revision', async () => {
    const monday = new Date('2027-01-10T23:05:00Z');
    const { store, service, clock } = make(analyst(), monday);
    expect((await service.tick()).status).toBe('ready');
    expect((await service.tick()).review).toBeNull();
    expect(await store.reviews()).toHaveLength(1);
    expect((await store.reviews())[0]).toMatchObject({ trigger: 'schedule', weekStart: WEEK, revision: 1 });

    clock.now = NOW;
    await service.start('manual', 'lead@seatos.com');
    await service.advance();
    const list = await store.reviews();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ trigger: 'manual', revision: 2 });
    await expect(service.start('manual', 'x', '2027-01-11')).rejects.toThrow(/not over/);
    await expect(service.start('manual', 'x', '2027-01-05')).rejects.toThrow(/Monday/);
  });

  it('does not schedule when the schedule is switched off', async () => {
    const { service } = make(null, new Date('2027-01-10T23:05:00Z'));
    await service.saveSettings({ schedule: false }, 'admin');
    expect((await service.tick()).review).toBeNull();
  });

  it('carries last week’s actions and support requests into the next review', async () => {
    const ai = analyst(async (brief) => {
      const id = /"id":"([^"]+:9001:0)"/.exec(brief)?.[1];
      return output({
        previous_actions: id ? [{ id, status: 'done', note: 'Template sent', sources: ['email-90012'] }] : [],
        blockers: brief.includes('Borneo') ? { ...output().blockers, rep_can_resolve: 'no', support: [{ category: 'integration', what: 'w', who: 'Product lead', by_date: '', impact: 'i', urgency: 'high' }] } : output().blockers,
      });
    });
    const { store, service, clock } = make(ai, new Date('2027-01-06T03:00:00Z'));
    await service.start('manual', 'x'); // week of 28 December
    await service.advance();
    const first = (await store.reviews())[0];
    expect(first.weekStart).toBe('2026-12-28');
    const support = (await store.support())[0];
    await store.saveSupport([{ ...support, status: 'in_progress', statusBy: 'cto@seatos.com' }]);

    clock.now = NOW;
    await service.start('manual', 'x');
    await service.advance();
    expect((await store.reviews()).map((r) => r.weekStart)).toEqual([WEEK, '2026-12-28']);
    expect(ai.briefs.at(-1)).toContain('Earlier weekly reviews');
    expect((await store.actions(first.id)).find((a) => a.dealId === '9001')).toMatchObject({ status: 'done', statusBy: 'ai', statusNote: 'Template sent' });
    expect(await store.support()).toEqual([expect.objectContaining({ firstWeek: '2026-12-28', lastWeek: WEEK, status: 'in_progress', statusBy: 'cto@seatos.com' })]);
  });

  it('keeps the previous copy and records the error when HubSpot cannot be read', async () => {
    const store = new InMemoryPipelineStore();
    const source = new SamplePipelineSource(NOW);
    const service = new PipelineReviewService(store, source, null, () => NOW);
    await service.sync();
    source.versions = async () => { throw new Error('HubSpot 429'); };
    await expect(service.sync()).rejects.toThrow('HubSpot 429');
    expect(await store.syncState()).toMatchObject({ error: 'HubSpot 429', lastSuccessAt: NOW.toISOString() });
    expect(await store.deals()).toHaveLength(8);
  });
});
