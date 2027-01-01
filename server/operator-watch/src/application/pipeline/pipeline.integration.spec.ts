import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from '../../app.module';
import { AUTH_REPOSITORY, InMemoryAuthRepository, Role } from '../../auth/auth.repository';
import { IDENTITY_VERIFIER, StaticIdentityVerifier } from '../../auth/identity.verifier';
import { TMS_DIRECTORY } from '../../domain/workspace/types/repositories/workspace.ports';

type Method = 'GET' | 'POST' | 'PUT';

/** Pipeline Review end to end on the in-memory store and the sample pipeline, without an AI key. */
describe('Pipeline Review HTTP integration', () => {
  let app: NestFastifyApplication;
  const tokens: Partial<Record<Role, string>> = {};
  const saved = { ...process.env };

  const call = (method: Method, url: string, role: Role | null, payload?: unknown) =>
    app.getHttpAdapter().getInstance().inject({
      method,
      url,
      headers: { ...(role ? { authorization: tokens[role] } : {}), ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });

  beforeAll(async () => {
    for (const k of ['DATABASE_URL', 'CRM_SOURCE', 'HUBSPOT_ACCESS_TOKEN', 'ANTHROPIC_API_KEY']) delete process.env[k];
    process.env.WORKSPACE_WORKERS = 'false';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(TMS_DIRECTORY).useValue({ connected: false, findOperators: async () => [] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const repo = app.get<InMemoryAuthRepository>(AUTH_REPOSITORY);
    for (const role of ['admin', 'analyst', 'viewer'] as const) {
      const user = await repo.upsertUser({ subject: `${role}-sub`, email: `${role}.user@seatos.com`, role });
      tokens[role] = app.get<StaticIdentityVerifier>(IDENTITY_VERIFIER).add(`${role}-token`, { sub: user.subject, email: user.email });
    }
  });
  afterAll(async () => {
    await app.close();
    process.env = saved;
  });

  it('needs a signed-in user, and the right to review before anything is started', async () => {
    expect((await call('GET', '/pipeline/status', null)).statusCode).toBe(401);
    expect((await call('POST', '/pipeline/reviews', 'viewer', {})).statusCode).toBe(403);
    expect((await call('PUT', '/pipeline/settings', 'analyst', {})).statusCode).toBe(403);
    const status = (await call('GET', '/pipeline/status', 'viewer')).json();
    expect(status).toMatchObject({ ai: false, open: null, reviews: [], schedule: { enabled: true, timezone: 'Asia/Bangkok' } });
    expect((await call('GET', '/pipeline/reviews/latest', 'viewer')).statusCode).toBe(404);
  });

  it('builds a review and serves the dashboard, filters, a deal and its sources', async () => {
    const started = await call('POST', '/pipeline/reviews', 'analyst', {});
    expect(started.statusCode).toBe(202);
    for (let i = 0; i < 20 && (await call('GET', '/pipeline/status', 'viewer')).json().open; i++) await call('POST', '/pipeline/reviews/advance', 'analyst', {});
    const status = (await call('GET', '/pipeline/status', 'viewer')).json();
    expect(status.reviews).toHaveLength(1);
    expect(status.sample).toBe(true);
    expect(status.sync.lastSuccessAt).toBeTruthy();
    expect(status.reviews[0]).toMatchObject({ id: started.json().id, status: 'ready', requestedBy: 'analyst.user@seatos.com', ai: false });
    expect(status.reviews[0].context).toBeUndefined();

    const view = (await call('GET', '/pipeline/reviews/latest', 'viewer')).json();
    expect(view.metrics).toMatchObject({ total: { count: 6, value: 127000 }, won: { count: 1, value: 60000 }, lost: { count: 1 }, created: { count: 1 }, forward: 1, backward: 1, averageBant: null });
    expect(view.previous).toMatchObject({ source: 'history', metrics: { total: { count: 7 } } });
    expect(view.deals).toHaveLength(8);
    expect(view.deals[0].url).toMatch(/^https:\/\/app\.hubspot\.com\//);
    expect(view.owners.map((o: { name: string }) => o.name)).toEqual(expect.arrayContaining(['Mali Sample', 'Quan Sample', 'Unassigned']));
    expect(view.coverage).toBeNull();
    expect(view.actions.map((a: { bucket: string }) => a.bucket)).toEqual(['must_create']);

    const thai = (await call('GET', '/pipeline/reviews/latest?country=Thailand&risk=high', 'viewer')).json();
    expect(thai.deals.every((d: { country: string; risk: string }) => d.country === 'Thailand' && d.risk === 'high')).toBe(true);
    expect((await call('GET', '/pipeline/reviews/latest?risk=terrible', 'viewer')).statusCode).toBe(400);
    expect((await call('GET', '/pipeline/reviews/not-an-id', 'viewer')).statusCode).toBe(404);

    const deal = (await call('GET', `/pipeline/reviews/${view.review.id}/deals/9002`, 'viewer')).json();
    expect(deal.deal.facts.risks.map((r: { category: string }) => r.category)).toContain('no_response');
    expect(deal.activities.filter((a: { inWeek: boolean }) => a.inWeek)).toHaveLength(3);
    expect(deal.timeline.some((t: { kind: string }) => t.kind === 'close_date')).toBe(true);
    expect(deal.history).toHaveLength(1);
    expect((await call('GET', `/pipeline/reviews/${view.review.id}/deals/nope`, 'viewer')).statusCode).toBe(404);
  });

  it('lets a reviewer mark an action, and an admin set targets that produce coverage', async () => {
    const view = (await call('GET', '/pipeline/reviews/latest', 'viewer')).json();
    const id = encodeURIComponent(view.actions[0].id);
    expect((await call('PUT', `/pipeline/actions/${id}`, 'viewer', { status: 'done' })).statusCode).toBe(403);
    expect((await call('PUT', `/pipeline/actions/${id}`, 'analyst', { status: 'finished' })).statusCode).toBe(400);
    expect((await call('PUT', `/pipeline/actions/${id}`, 'analyst', { status: 'done', note: 'Two new deals' })).json()).toMatchObject({ status: 'done', statusBy: 'analyst.user@seatos.com' });

    const current = (await call('GET', '/pipeline/settings', 'viewer')).json();
    expect(current.stages.find((s: { label: string }) => s.label === 'Not ICP')).toMatchObject({ role: 'excluded', custom: false });
    expect((await call('PUT', '/pipeline/settings', 'admin', { ...current.settings, commitBant: 10 })).statusCode).toBe(400);
    const saved = await call('PUT', '/pipeline/settings', 'admin', { ...current.settings, targets: { [view.quarter]: { total: 200000, owners: {}, countries: {} } } });
    expect(saved.statusCode).toBe(200);
    const after = (await call('GET', '/pipeline/reviews/latest', 'viewer')).json();
    expect(after.coverage).toMatchObject({ target: 200000, won: 60000, remaining: 140000 });
    expect(after.coverage.ratio).toBeCloseTo(0.7, 1);
  });

  it('says so when the assistant has no AI key', async () => {
    expect((await call('POST', '/pipeline/ask', 'viewer', { messages: [{ role: 'user', content: 'Which deals are stuck?' }] })).statusCode).toBe(503);
  });
});
