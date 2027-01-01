import { Pool, QueryResultRow } from 'pg';
import { PipelineStore, ReviewPatch } from '../../domain/pipeline/pipeline.ports';
import { PipelineActivity, PipelineDeal, PipelineReview, ReviewAction, ReviewDeal, SupportRequest, SyncState } from '../../domain/pipeline/pipeline.types';

const SETTINGS_KEY = 'pipeline_review';
export const EMPTY_SYNC: SyncState = { meta: null, lastAttemptAt: null, lastSuccessAt: null, error: null, gaps: [], counts: null };

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const REVIEW_COLUMNS = `id, to_char(week_start, 'YYYY-MM-DD') as week, revision, current, status, trigger, requested_by, created_at, finished_at, synced_at, error, attempts, ai, summary`;
const toReview = (r: QueryResultRow): PipelineReview => ({
  id: r.id,
  weekStart: r.week,
  revision: r.revision,
  current: r.current,
  status: r.status,
  trigger: r.trigger,
  requestedBy: r.requested_by,
  createdAt: iso(r.created_at)!,
  finishedAt: iso(r.finished_at),
  syncedAt: iso(r.synced_at),
  error: r.error,
  attempts: r.attempts,
  ai: r.ai,
  context: r.context ?? null,
  summary: r.summary ?? null,
});
const toRow = (r: QueryResultRow): ReviewDeal => ({ reviewId: r.review_id, dealId: r.deal_id, status: r.status, attempts: r.attempts, error: r.error, facts: r.facts, assessment: r.assessment ?? null });
const toAction = (r: QueryResultRow): ReviewAction => ({ ...r.data, id: r.id, status: r.status, statusBy: r.status_by, statusNote: r.status_note });

/** Postgres rejects NUL characters in JSON text; HubSpot bodies can hold them. */
const json = (v: unknown): string => JSON.stringify(v, (_, x) => (typeof x === 'string' ? x.replace(/\u0000/g, '') : x));
const CHUNK = 200;
const chunks = <T>(list: readonly T[]): T[][] => Array.from({ length: Math.ceil(list.length / CHUNK) }, (_, i) => list.slice(i * CHUNK, (i + 1) * CHUNK));

/** Pipeline Review in Postgres (tables from migrations/014_pipeline_review.sql; settings share app_settings). */
export class PgPipelineStore implements PipelineStore {
  constructor(private readonly pool: Pool) {}

  async settings(): Promise<unknown> {
    return (await this.pool.query('select value from app_settings where key = $1', [SETTINGS_KEY])).rows[0]?.value ?? null;
  }
  async saveSettings(value: unknown, by: string): Promise<void> {
    await this.pool.query('insert into app_settings (key, value, updated_by) values ($1, $2, $3) on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()', [SETTINGS_KEY, json(value), by]);
  }

  async syncState(): Promise<SyncState> {
    return (await this.pool.query('select state from pipeline_sync where id = 1')).rows[0]?.state ?? EMPTY_SYNC;
  }
  async saveSyncState(state: SyncState): Promise<void> {
    await this.pool.query('insert into pipeline_sync (id, state) values (1, $1) on conflict (id) do update set state = excluded.state', [json(state)]);
  }

  async dealVersions(): Promise<Map<string, string>> {
    return new Map((await this.pool.query(`select id, data->>'modifiedAt' as at from pipeline_deals`)).rows.map((r) => [r.id, r.at]));
  }
  async deals(): Promise<PipelineDeal[]> {
    return (await this.pool.query('select data from pipeline_deals order by id')).rows.map((r) => r.data);
  }
  async saveDeals(deals: readonly PipelineDeal[]): Promise<void> {
    for (const part of chunks(deals))
      await this.pool.query(
        `insert into pipeline_deals (id, modified_at, data) select d->>'id', (d->>'modifiedAt')::timestamptz, d from jsonb_array_elements($1::jsonb) d
         on conflict (id) do update set modified_at = excluded.modified_at, data = excluded.data, synced_at = now()`,
        [json(part)],
      );
  }
  async removeDeals(ids: readonly string[]): Promise<void> {
    await this.pool.query('delete from pipeline_deal_activities where deal_id = any($1)', [ids]);
    await this.pool.query('delete from pipeline_deals where id = any($1)', [ids]);
  }

  async activityVersions(): Promise<Map<string, string>> {
    return new Map((await this.pool.query(`select id, data->>'modifiedAt' as at from pipeline_activities`)).rows.map((r) => [r.id, r.at]));
  }
  async saveActivities(items: readonly PipelineActivity[], links: ReadonlyMap<string, readonly string[]>): Promise<void> {
    for (const part of chunks(items))
      await this.pool.query(
        `insert into pipeline_activities (id, modified_at, data) select a->>'id', (a->>'modifiedAt')::timestamptz, a from jsonb_array_elements($1::jsonb) a
         on conflict (id) do update set modified_at = excluded.modified_at, data = excluded.data`,
        [json(part)],
      );
    for (const part of chunks([...links]))
      // Replace each deal's links in one statement, so a reader never sees a deal without its activities.
      await this.pool.query(
        `with wanted as (select l->>0 as deal_id, jsonb_array_elements_text(l->1) as activity_id from jsonb_array_elements($1::jsonb) l),
              gone as (delete from pipeline_deal_activities p where p.deal_id = any($2) and not exists (select 1 from wanted w where w.deal_id = p.deal_id and w.activity_id = p.activity_id))
         insert into pipeline_deal_activities (deal_id, activity_id) select deal_id, activity_id from wanted on conflict do nothing`,
        [json(part), part.map(([id]) => id)],
      );
  }
  async activitiesOf(dealId: string): Promise<PipelineActivity[]> {
    return (await this.activitiesByDeal([dealId])).get(dealId) ?? [];
  }
  async activitiesByDeal(dealIds: readonly string[]): Promise<Map<string, PipelineActivity[]>> {
    const { rows } = await this.pool.query('select l.deal_id, a.data from pipeline_deal_activities l join pipeline_activities a on a.id = l.activity_id where l.deal_id = any($1)', [dealIds]);
    const out = new Map<string, PipelineActivity[]>();
    for (const r of rows) out.set(r.deal_id, [...(out.get(r.deal_id) ?? []), r.data]);
    return out;
  }

  async createReview(i: Parameters<PipelineStore['createReview']>[0]): Promise<PipelineReview | null> {
    // The unique indexes settle a race between two callers: the loser inserts nothing.
    const { rows } = await this.pool.query(
      `insert into pipeline_reviews (id, week_start, revision, status, trigger, requested_by, created_at)
       select $1, $2::date, coalesce(max(revision), 0) + 1, 'syncing', $3, $4, $5 from pipeline_reviews where week_start = $2::date
       having $3 = 'manual' or count(*) = 0
       on conflict do nothing returning ${REVIEW_COLUMNS}`,
      [i.id, i.weekStart, i.trigger, i.requestedBy, i.now],
    );
    return rows[0] ? toReview(rows[0]) : null;
  }
  async openReview(): Promise<PipelineReview | null> {
    const { rows } = await this.pool.query(`select ${REVIEW_COLUMNS}, context from pipeline_reviews where status in ('syncing', 'assessing', 'summarizing') limit 1`);
    return rows[0] ? toReview(rows[0]) : null;
  }
  async leaseReview(id: string, now: string, until: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('update pipeline_reviews set lease_until = $3, attempts = attempts + 1 where id = $1 and (lease_until is null or lease_until < $2)', [id, now, until]);
    return rowCount === 1;
  }
  async releaseReview(id: string, until: string | null, resetAttempts: boolean): Promise<void> {
    await this.pool.query('update pipeline_reviews set lease_until = $2, attempts = case when $3 then 0 else attempts end where id = $1', [id, until, resetAttempts]);
  }
  async updateReview(id: string, p: ReviewPatch): Promise<void> {
    const columns: [string, unknown][] = [];
    if (p.status !== undefined) columns.push(['status', p.status]);
    if (p.error !== undefined) columns.push(['error', p.error]);
    if (p.syncedAt !== undefined) columns.push(['synced_at', p.syncedAt]);
    if (p.finishedAt !== undefined) columns.push(['finished_at', p.finishedAt]);
    if (p.ai !== undefined) columns.push(['ai', p.ai]);
    if (p.context !== undefined) columns.push(['context', json(p.context)]);
    if (p.summary !== undefined) columns.push(['summary', p.summary && json(p.summary)]);
    if (columns.length) await this.pool.query(`update pipeline_reviews set ${columns.map(([c], n) => `${c} = $${n + 2}`).join(', ')} where id = $1`, [id, ...columns.map(([, v]) => v)]);
  }
  async publishReview(id: string, at: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query('update pipeline_reviews set current = false where current and week_start = (select week_start from pipeline_reviews where id = $1)', [id]);
      await client.query(`update pipeline_reviews set current = true, status = 'ready', finished_at = $2, error = null where id = $1`, [id, at]);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }
  async reviews(): Promise<PipelineReview[]> {
    return (await this.pool.query(`select ${REVIEW_COLUMNS} from pipeline_reviews where current order by week_start desc`)).rows.map(toReview);
  }
  async review(id: string): Promise<PipelineReview | null> {
    const { rows } = await this.pool.query(`select ${REVIEW_COLUMNS}, context from pipeline_reviews where id = $1`, [id]);
    return rows[0] ? toReview(rows[0]) : null;
  }

  async saveReviewDeals(rows: readonly ReviewDeal[]): Promise<void> {
    for (const part of chunks(rows))
      await this.pool.query(
        `insert into pipeline_review_deals (review_id, deal_id, status, facts) select (r->>'reviewId')::uuid, r->>'dealId', r->>'status', r->'facts' from jsonb_array_elements($1::jsonb) r
         on conflict (review_id, deal_id) do update set status = excluded.status, facts = excluded.facts, attempts = 0, error = null, assessment = null`,
        [json(part)],
      );
  }
  async claimDeals(reviewId: string, limit: number, now: string, until: string, maxAttempts: number): Promise<ReviewDeal[]> {
    await this.pool.query(
      `update pipeline_review_deals set status = 'failed', error = coalesce(error, 'The assessment did not finish in time') where review_id = $1 and status = 'working' and lease_until < $2 and attempts >= $3`,
      [reviewId, now, maxAttempts],
    );
    const { rows } = await this.pool.query(
      `update pipeline_review_deals set status = 'working', attempts = attempts + 1, lease_until = $3
       where review_id = $1 and deal_id in (
         select deal_id from pipeline_review_deals where review_id = $1 and attempts < $5 and (status = 'pending' or (status = 'working' and lease_until < $2))
         order by attempts, deal_id limit $4 for update skip locked)
       returning *`,
      [reviewId, now, until, limit, maxAttempts],
    );
    return rows.map(toRow);
  }
  async finishDeal(reviewId: string, dealId: string, r: Pick<ReviewDeal, 'status' | 'assessment' | 'error'>): Promise<void> {
    await this.pool.query('update pipeline_review_deals set status = $3, assessment = $4, error = $5, lease_until = null where review_id = $1 and deal_id = $2', [reviewId, dealId, r.status, r.assessment && json(r.assessment), r.error]);
  }
  async reviewDeals(reviewId: string): Promise<ReviewDeal[]> {
    return (await this.pool.query('select * from pipeline_review_deals where review_id = $1 order by deal_id', [reviewId])).rows.map(toRow);
  }
  async dealHistory(dealId: string): Promise<{ weekStart: string; row: ReviewDeal }[]> {
    const { rows } = await this.pool.query(
      `select d.*, to_char(r.week_start, 'YYYY-MM-DD') as week from pipeline_review_deals d join pipeline_reviews r on r.id = d.review_id where d.deal_id = $1 and r.current order by r.week_start desc`,
      [dealId],
    );
    return rows.map((r) => ({ weekStart: r.week, row: toRow(r) }));
  }

  async saveActions(actions: readonly ReviewAction[]): Promise<void> {
    for (const part of chunks(actions))
      await this.pool.query(
        `insert into pipeline_actions (id, review_id, status, data) select a->>'id', (a->>'reviewId')::uuid, a->>'status', a from jsonb_array_elements($1::jsonb) a on conflict (id) do nothing`,
        [json(part)],
      );
  }
  async actions(reviewId: string): Promise<ReviewAction[]> {
    return (await this.pool.query('select * from pipeline_actions where review_id = $1 order by id', [reviewId])).rows.map(toAction);
  }
  async action(id: string): Promise<ReviewAction | null> {
    const { rows } = await this.pool.query('select * from pipeline_actions where id = $1', [id]);
    return rows[0] ? toAction(rows[0]) : null;
  }
  async setAction(id: string, status: ReviewAction['status'], by: string, note: string | null): Promise<void> {
    await this.pool.query('update pipeline_actions set status = $2, status_by = $3, status_note = $4, updated_at = now() where id = $1', [id, status, by, note]);
  }

  async support(): Promise<SupportRequest[]> {
    return (await this.pool.query('select data from pipeline_support')).rows.map((r) => r.data);
  }
  async saveSupport(items: readonly SupportRequest[]): Promise<void> {
    for (const part of chunks(items))
      await this.pool.query(
        `insert into pipeline_support (id, deal_id, category, data) select s->>'id', s->>'dealId', s->>'category', s from jsonb_array_elements($1::jsonb) s
         on conflict (deal_id, category) do update set data = excluded.data, updated_at = now()`,
        [json(part)],
      );
  }
}
