import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '../../components/Toast';
import { PipelinePage } from './PipelinePage';

const ev = (id: string, title: string) => ({ id, type: 'email', at: '2027-01-06T03:00:00Z', title, url: 'https://hs.example/deal/1' });
const facts = (over: Record<string, unknown> = {}) => ({
  dealId: '1', name: 'Andaman Ferry', url: 'https://hs.example/deal/1', company: 'Andaman Ferry Lines', country: 'Thailand', ownerId: 'o1', owner: 'Mali', amount: 48000, arr: null, arrBasis: null, icp: 'ICP', enterprise: true, segment: null,
  stageId: 's2', stage: 'Proposal Presented', role: 'open', previousStage: 'Contact Made', daysInStage: 4, stageLimitDays: 21, ageDays: 70, probability: 0.8, weighted: 38400, move: 'forward', isNew: false, closeDate: '2027-01-24',
  closeDateStatus: 'future', closePushes: 0, postponedThisWeek: false, previousCloseDate: '2027-01-24', previousAmount: 48000, lastActivityAt: null, lastCustomerContact: null, outreachSinceContact: 0,
  week: { emailsOut: 1, emailsIn: 1, calls: 0, meetings: 1, notes: 0, messages: 0, tasksDone: 0 }, nextActivity: null, nextStep: null, overdueTasks: [], activityCount: 2, dataGaps: [], risks: [], ...over,
});
const forecast = { category: 'best_case', closeFrom: '2027-01-20', closeTo: '2027-02-10', confidence: 'medium', reasons: ['Budget approved'], milestones: [], conditions: [], postponementRisk: 'low', lossRisk: 'low', adjusted: null };
const blockers = { whyNotClosed: 'Import demo pending', preventingNextStage: 'Import not reviewed', repCanResolve: 'no', support: [] };
const dimFull = (score: number) => ({ score, status: 'Status text', answers: [], evidence: score === 3 ? [{ text: 'Budget approved', origin: 'customer', quote: 'The board approved the budget', sources: [ev('email-20', 'Re: Proposal')] }] : [], latestConfirmation: null, missing: score < 3 ? ['Decision date'] : [], nextAction: 'Ask', cappedBecause: null });
const slimDim = (score: number) => ({ score, status: 's', missing: [], nextAction: 'Ask for the decision date', latestConfirmation: null });
const money = (count: number, value: number) => ({ count, value });
const stalled = { ...facts({ dealId: '2', name: 'Mekong Express', ownerId: 'o2', owner: 'Quan', amount: 22000, stage: 'Solution Proposal Created', daysInStage: 66, stageLimitDays: 7, move: 'none', enterprise: false, closeDateStatus: 'missing', closeDate: null }), status: 'done', error: null, risk: 'high', stalled: true, progressed: false, assessment: null, previous: null };
const view = {
  review: { id: '11111111-1111-4111-8111-111111111111', weekStart: '2027-01-04', weekEnd: '2027-01-10', revision: 1, status: 'ready', trigger: 'schedule', requestedBy: 'schedule', createdAt: '', finishedAt: '2027-01-11T00:00:00Z', syncedAt: '', error: null, ai: true, summary: { headline: 'One deal has a confirmed budget.', points: [{ kind: 'risk', text: 'Mekong is silent.', dealIds: ['2'] }], owners: [] } },
  currency: 'USD', sample: false, quarter: '2027-Q1',
  options: { stages: [{ id: 's2', label: 'Proposal Presented', role: 'open', maxDays: 21 }], owners: [{ id: 'o1', name: 'Mali' }, { id: 'o2', name: 'Quan' }], countries: ['Thailand'], risks: ['low', 'medium', 'high', 'critical'] },
  thresholds: { qualifiedBant: 50, commitBant: 75, bestCaseBant: 50, coverageGoal: 3, silentDays: 21 },
  metrics: { total: money(2, 70000), weighted: 50000, onHold: money(0, 0), created: money(0, 0), won: money(0, 0), lost: money(0, 0), disqualified: money(0, 0), forward: 1, backward: 0, noProgress: 1, stalled: 1, postponed: 0, closingMonth: money(1, 48000), closingQuarter: money(1, 48000), closeDateMissing: 1, closeDatePast: 0, needSupport: 0, averageBant: 75, assessed: 1, qualified: money(1, 48000), enterprise: money(1, 48000), icp: money(1, 48000), icpUnclassified: 1 },
  previous: { source: 'history', weekStart: '2026-12-28', metrics: null }, coverage: null, hasTargets: false, forecast: [], conversion: [],
  deals: [
    { ...facts(), status: 'done', error: null, risk: 'medium', stalled: false, progressed: true, previous: null, assessment: { summary: 'Budget approved.', bantScore: 75, bant: { budget: slimDim(3), authority: slimDim(2), need: slimDim(2), timeline: slimDim(2) }, momentum: 'accelerating', momentumReason: '', riskLevel: 'medium', risks: [], forecast, blockers, bucket: 'must_advance', progress: true, progressReason: 'Budget confirmed', changes: '', lastMeaningfulContact: null, dropped: 0 } },
    stalled,
  ],
  actions: [], previousActions: [], support: [], owners: [], countries: [],
};
const detail = {
  review: view.review,
  deal: { status: 'done', error: null, facts: { ...facts(), contacts: [], attachments: [] }, assessment: { summary: 'Budget approved.', week: { ours: ['Mali'], theirs: ['Preecha'], discussed: [{ text: 'Budget approved by the board', origin: 'customer', quote: 'The board approved the budget', sources: [ev('email-20', 'Re: Proposal')] }], requests: [], concerns: [], commitments: [], changes: '', progress: true, progressReason: 'Budget confirmed' }, stakeholders: [], requirements: [], objections: [], lastMeaningfulContact: null, bant: { budget: dimFull(3), authority: dimFull(2), need: dimFull(2), timeline: dimFull(2) }, bantScore: 75, momentum: 'accelerating', momentumReason: '', risks: [], riskLevel: 'medium', forecast, blockers, bucket: 'must_advance', previousActions: [], dropped: 0 } },
  activities: [{ id: 'email-20', type: 'email', at: '2027-01-06T03:00:00Z', title: 'Re: Proposal', body: 'The board approved the budget of 50,000 USD.', direction: 'inbound', status: null, owner: 'Mali', from: 'p@andaman.example', to: 'mali@seatos.example', attachments: [], onCompany: false, inWeek: true }],
  actions: [], previousActions: [], support: [], timeline: [], history: [],
};
const status = (over: Record<string, unknown> = {}) => ({
  ai: true, sample: false, pipeline: 'Sales Pipeline', currency: 'USD', sync: { lastAttemptAt: '2027-01-11T00:00:00Z', lastSuccessAt: '2027-01-11T00:00:00Z', error: null, gaps: ['Emails: the HubSpot token may not read them.'], counts: null },
  schedule: { enabled: true, next: '2027-01-17T23:00:00Z', timezone: 'Asia/Bangkok' }, reviewableWeek: '2027-01-04', open: null, reviews: [view.review], ...over,
});

function mount(statusBody: unknown, permissions = ['workspace:read']) {
  const calls: { method: string; path: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace('/api/ow', '');
    calls.push({ method: init?.method ?? 'GET', path });
    const body = path === '/auth/me' ? { id: 'u', email: 'a@seatos.com', name: 'A', role: 'viewer', permissions } : path === '/pipeline/status' ? statusBody : path.includes('/deals/') ? detail : path.startsWith('/pipeline/reviews/') ? view : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><PipelinePage /></ToastProvider>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('Pipeline Review page', () => {
  it('shows the overview with the sync time and what could not be read, and drills from a tile to its deals', async () => {
    mount(status());
    expect(await screen.findByText('One deal has a confirmed budget.')).toBeInTheDocument();
    expect(screen.getByText(/HubSpot last read/)).toBeInTheDocument();
    expect(screen.getByText('Emails: the HubSpot token may not read them.')).toBeInTheDocument();
    expect(screen.getByText(/HubSpot holds no sales targets/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Regenerate/ })).not.toBeInTheDocument(); // a viewer cannot start reviews

    fireEvent.click(screen.getByText('Stalled').closest('[role=button]')!);
    expect(screen.getByRole('tab', { name: 'Deal Intelligence' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Mekong Express')).toBeInTheDocument();
    expect(screen.queryByText('Andaman Ferry')).not.toBeInTheDocument();
  });

  it('opens a deal, labels who said what, and leads from a statement to its HubSpot source', async () => {
    mount(status());
    await screen.findByText('One deal has a confirmed budget.');
    fireEvent.click(screen.getByRole('tab', { name: 'Deal Intelligence' }));
    fireEvent.click(screen.getByText('Andaman Ferry'));
    const claim = (await screen.findByText(/Budget approved by the board/)).closest('li')!;
    expect(within(claim).getByText('Customer confirmed')).toBeInTheDocument();
    expect(within(claim).getByText(/The board approved the budget/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open in HubSpot/ })).toHaveAttribute('href', 'https://hs.example/deal/1');
    fireEvent.click(within(claim).getByRole('button', { name: /Re: Proposal/ }));
    expect(await screen.findByText('The board approved the budget of 50,000 USD.')).toBeInTheDocument();
  });

  it('sends the filters to the server', async () => {
    const calls = mount(status());
    await screen.findByText('One deal has a confirmed budget.');
    fireEvent.change(screen.getByLabelText('Sales owner'), { target: { value: 'o2' } });
    fireEvent.change(screen.getByLabelText('Risk level'), { target: { value: 'high' } });
    await waitFor(() => expect(calls.some((c) => c.path === '/pipeline/reviews/latest?owner=o2&risk=high')).toBe(true));
  });

  it('lets a reviewer start a review and shows progress while one is built', async () => {
    const calls = mount(status({ reviews: [] }), ['workspace:read', 'workspace:review']);
    fireEvent.click(await screen.findByRole('button', { name: 'Build the first review' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/pipeline/reviews')).toBe(true));
    expect(screen.getByText(/No weekly review has been built yet/)).toBeInTheDocument();
  });

  it('says when no AI key is configured', async () => {
    mount(status({ ai: false, open: { ...view.review, status: 'assessing', progress: { total: 10, done: 4, failed: 0, waiting: 6 } } }));
    expect(await screen.findByText(/No AI key is configured/)).toBeInTheDocument();
    expect(screen.getByText(/Reading deals: 4 of 10/)).toBeInTheDocument();
  });
});
