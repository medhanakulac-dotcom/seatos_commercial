import { Pool } from 'pg';
import { PipelineReviewService } from '../../domain/pipeline/review.service';
import { migrate } from '../database/migrator';
import { PgPipelineStore } from './pg-pipeline.store';
import { SamplePipelineSource } from './sample-pipeline.source';

/** Runs against a real Postgres when TEST_DATABASE_URL is set (see pg-workspace.store.spec.ts). */
const url = process.env.TEST_DATABASE_URL;
const describeDb = url ? describe : describe.skip;
const NOW = new Date('2027-01-13T03:00:00Z');

describeDb('PgPipelineStore', () => {
  let pool: Pool;
  let store: PgPipelineStore;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    await migrate(pool);
    store = new PgPipelineStore(pool);
    await pool.query("delete from pipeline_support; delete from pipeline_reviews; delete from pipeline_deal_activities; delete from pipeline_activities; delete from pipeline_deals; delete from pipeline_sync; delete from app_settings where key = 'pipeline_review'");
  });
  afterAll(async () => {
    await pool?.end();
  });

  it('stores a whole review and reads it back', async () => {
    const service = new PipelineReviewService(store, new SamplePipelineSource(NOW), null, () => NOW);
    await service.saveSettings({ coverageGoal: 4 }, 'admin@seatos.com');
    expect((await service.settings()).coverageGoal).toBe(4);
    const started = await service.start('manual', 'lead@seatos.com');
    expect(await store.createReview({ id: '00000000-0000-4000-8000-000000000001', weekStart: '2026-12-28', trigger: 'manual', requestedBy: 'x', now: NOW.toISOString() })).toBeNull(); // one at a time
    expect((await service.advance()).status).toBe('ready');

    const [review] = await store.reviews();
    expect(review).toMatchObject({ id: started.id, weekStart: '2027-01-04', revision: 1, current: true, status: 'ready', context: null });
    expect((await store.review(review.id))!.context!.baseline.length).toBeGreaterThan(0);
    const rows = await store.reviewDeals(review.id);
    expect(rows).toHaveLength(8);
    expect(rows.find((r) => r.dealId === '9002')!.facts.risks.length).toBeGreaterThan(0);
    expect((await store.activitiesOf('9001')).length).toBe(5);
    expect((await store.dealHistory('9001'))[0]).toMatchObject({ weekStart: '2027-01-04' });
    expect((await store.syncState()).meta?.stages.length).toBe(10);

    const [action] = await store.actions(review.id);
    await store.setAction(action.id, 'done', 'lead@seatos.com', 'ok');
    expect(await store.action(action.id)).toMatchObject({ status: 'done', statusBy: 'lead@seatos.com', statusNote: 'ok' });

    // The schedule never adds a second review to a week; a manual rebuild becomes the next revision and replaces it.
    expect(await store.createReview({ id: '00000000-0000-4000-8000-000000000002', weekStart: '2027-01-04', trigger: 'schedule', requestedBy: 'schedule', now: NOW.toISOString() })).toBeNull();
    await service.start('manual', 'lead@seatos.com');
    await service.advance();
    const list = await store.reviews();
    expect(list).toHaveLength(1);
    expect(list[0].revision).toBe(2);
  });

  it('hands each deal to one worker at a time', async () => {
    const [review] = await store.reviews();
    await pool.query("update pipeline_review_deals set status = 'pending' where review_id = $1", [review.id]);
    const until = new Date(NOW.getTime() + 60_000).toISOString();
    const [a, b] = await Promise.all([store.claimDeals(review.id, 5, NOW.toISOString(), until, 3), store.claimDeals(review.id, 5, NOW.toISOString(), until, 3)]);
    const ids = [...a, ...b].map((r) => r.dealId);
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
    expect(await store.leaseReview(review.id, NOW.toISOString(), until)).toBe(true);
    expect(await store.leaseReview(review.id, NOW.toISOString(), until)).toBe(false);
  });
});
