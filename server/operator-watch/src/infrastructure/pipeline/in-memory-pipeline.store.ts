import { PipelineStore, ReviewPatch } from '../../domain/pipeline/pipeline.ports';
import { OPEN_REVIEW, PipelineActivity, PipelineDeal, PipelineReview, ReviewAction, ReviewDeal, SupportRequest, SyncState } from '../../domain/pipeline/pipeline.types';
import { EMPTY_SYNC } from './pg-pipeline.store';

const copy = <T>(v: T): T => structuredClone(v);

/** Pipeline Review without a database: tests and local runs. */
export class InMemoryPipelineStore implements PipelineStore {
  private saved: unknown = null;
  private sync: SyncState = EMPTY_SYNC;
  private readonly dealRows = new Map<string, PipelineDeal>();
  private readonly activityRows = new Map<string, PipelineActivity>();
  private readonly links = new Map<string, readonly string[]>();
  private reviewRows: (PipelineReview & { lease: string | null })[] = [];
  private readonly reviewDealRows = new Map<string, ReviewDeal & { lease: string | null }>();
  private readonly actionRows = new Map<string, ReviewAction>();
  private readonly supportRows = new Map<string, SupportRequest>();

  async settings() { return copy(this.saved); }
  async saveSettings(value: unknown) { this.saved = copy(value); }
  async syncState() { return copy(this.sync); }
  async saveSyncState(state: SyncState) { this.sync = copy(state); }

  async dealVersions() { return new Map([...this.dealRows].map(([id, d]) => [id, d.modifiedAt])); }
  async deals() { return copy([...this.dealRows.values()]); }
  async saveDeals(deals: readonly PipelineDeal[]) { for (const d of deals) this.dealRows.set(d.id, copy(d)); }
  async removeDeals(ids: readonly string[]) { for (const id of ids) { this.dealRows.delete(id); this.links.delete(id); } }
  async activityVersions() { return new Map([...this.activityRows].map(([id, a]) => [id, a.modifiedAt])); }
  async saveActivities(items: readonly PipelineActivity[], links: ReadonlyMap<string, readonly string[]>) {
    for (const a of items) this.activityRows.set(a.id, copy(a));
    for (const [deal, ids] of links) this.links.set(deal, [...ids]);
  }
  async activitiesOf(dealId: string) { return (this.links.get(dealId) ?? []).flatMap((id) => copy(this.activityRows.get(id)) ?? []); }
  async activitiesByDeal(ids: readonly string[]) {
    const out = new Map<string, PipelineActivity[]>();
    for (const id of ids) out.set(id, await this.activitiesOf(id));
    return out;
  }

  private strip({ lease: _lease, ...r }: PipelineReview & { lease: string | null }): PipelineReview { return copy(r); }
  async createReview(i: Parameters<PipelineStore['createReview']>[0]) {
    const sameWeek = this.reviewRows.filter((r) => r.weekStart === i.weekStart);
    if (this.reviewRows.some((r) => OPEN_REVIEW.includes(r.status)) || (i.trigger === 'schedule' && sameWeek.length)) return null;
    const row = {
      id: i.id, weekStart: i.weekStart, revision: sameWeek.length + 1, current: false, status: 'syncing' as const, trigger: i.trigger, requestedBy: i.requestedBy, createdAt: i.now,
      finishedAt: null, syncedAt: null, error: null, attempts: 0, ai: false, context: null, summary: null, lease: null,
    };
    this.reviewRows.push(row);
    return this.strip(row);
  }
  async openReview() { const r = this.reviewRows.find((x) => OPEN_REVIEW.includes(x.status)); return r ? this.strip(r) : null; }
  private patch(id: string, p: Partial<PipelineReview & { lease: string | null }>) { this.reviewRows = this.reviewRows.map((r) => (r.id === id ? { ...r, ...copy(p) } : r)); }
  async leaseReview(id: string, now: string, until: string) {
    const r = this.reviewRows.find((x) => x.id === id);
    if (!r || (r.lease && r.lease >= now)) return false;
    this.patch(id, { lease: until, attempts: r.attempts + 1 });
    return true;
  }
  async releaseReview(id: string, until: string | null, reset: boolean) { this.patch(id, { lease: until, ...(reset ? { attempts: 0 } : {}) }); }
  async updateReview(id: string, patch: ReviewPatch) { this.patch(id, patch); }
  async publishReview(id: string, at: string) {
    const week = this.reviewRows.find((r) => r.id === id)?.weekStart;
    for (const r of this.reviewRows) if (r.weekStart === week) this.patch(r.id, { current: r.id === id });
    this.patch(id, { status: 'ready', finishedAt: at, error: null });
  }
  async reviews() { return this.reviewRows.filter((r) => r.current).sort((a, b) => b.weekStart.localeCompare(a.weekStart)).map((r) => ({ ...this.strip(r), context: null })); }
  async review(id: string) { const r = this.reviewRows.find((x) => x.id === id); return r ? this.strip(r) : null; }

  async saveReviewDeals(rows: readonly ReviewDeal[]) { for (const r of rows) this.reviewDealRows.set(`${r.reviewId}/${r.dealId}`, { ...copy(r), lease: null }); }
  async claimDeals(reviewId: string, limit: number, now: string, until: string, max: number) {
    const out: ReviewDeal[] = [];
    for (const r of this.reviewDealRows.values()) {
      if (r.reviewId !== reviewId || !(r.status === 'pending' || (r.status === 'working' && r.lease! < now))) continue;
      if (r.attempts >= max) { Object.assign(r, { status: 'failed', error: r.error ?? 'The assessment did not finish in time' }); continue; }
      if (out.length >= limit) break;
      Object.assign(r, { status: 'working', attempts: r.attempts + 1, lease: until });
      out.push(copy(r));
    }
    return out;
  }
  async finishDeal(reviewId: string, dealId: string, result: Pick<ReviewDeal, 'status' | 'assessment' | 'error'>) { Object.assign(this.reviewDealRows.get(`${reviewId}/${dealId}`) ?? {}, copy(result), { lease: null }); }
  async reviewDeals(reviewId: string) { return [...this.reviewDealRows.values()].filter((r) => r.reviewId === reviewId).map(({ lease: _l, ...r }) => copy(r)); }
  async dealHistory(dealId: string) {
    return (await this.reviews()).flatMap((rev) => { const r = this.reviewDealRows.get(`${rev.id}/${dealId}`); return r ? [{ weekStart: rev.weekStart, row: copy(r) as ReviewDeal }] : []; });
  }

  async saveActions(actions: readonly ReviewAction[]) { for (const a of actions) this.actionRows.set(a.id, copy(a)); }
  async actions(reviewId: string) { return copy([...this.actionRows.values()].filter((a) => a.reviewId === reviewId)); }
  async action(id: string) { return copy(this.actionRows.get(id) ?? null); }
  async setAction(id: string, status: ReviewAction['status'], by: string, note: string | null) { const a = this.actionRows.get(id); if (a) this.actionRows.set(id, { ...a, status, statusBy: by, statusNote: note }); }
  async support() { return copy([...this.supportRows.values()]); }
  async saveSupport(items: readonly SupportRequest[]) { for (const s of items) this.supportRows.set(`${s.dealId}/${s.category}`, copy(s)); }
}
