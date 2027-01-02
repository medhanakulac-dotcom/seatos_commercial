import { useEffect, useMemo, useState } from 'react';
import { pipelineTabOfPath, writePipelineTab } from '../../../pagePaths.js';
import { ApiError } from '../../api/http';
import { pipelineApi, useReview, usePipelineMutation, usePipelineStatus, type Action, type DealRow, type Filter, type Metrics, type Performance, type ReviewView, type SupportRequest } from '../../api/pipeline';
import { useMe } from '../../api/queries';
import { plural } from '../../lib/format';
import { useToast } from '../../components/Toast';
import { ActionLine, DealCard } from './DealCard';
import { PipelineAssistant } from './PipelineAssistant';
import { PipelineSettingsPanel } from './PipelineSettings';
import { BantDots, Bar, Empty, ForecastTag, HubSpotLink, LABEL, MomentumTag, RiskTag, Tag, compact, day, moneyOf, riskLabel, stamp, weekLabel } from './ui';

const TABS = [
  ['overview', 'Executive Overview'], ['changes', 'Weekly Changes'], ['deals', 'Deal Intelligence'], ['bant', 'Buyer Readiness Analysis'], ['risks', 'Risk Center'], ['forecast', 'Closing Forecast'],
  ['support', 'Management Support'], ['plan', 'Weekly Action Plan'], ['people', 'Salesperson Performance'], ['history', 'Historical Reviews'], ['ask', 'Ask AI'], ['settings', 'Settings'],
] as const;
type Tab = (typeof TABS)[number][0];
const TAB_KEYS = TABS.map(([k]) => k) as Tab[];

/** A named subset of the deals in view: what a metric tile or a bar opens in Deal Intelligence. */
interface Focus { label: string; test: (d: DealRow) => boolean }
const active = (d: DealRow) => d.role === 'open' || d.role === 'parked';
const BUCKETS = ['must_close', 'must_advance', 'must_qualify', 'must_recover', 'must_disqualify', 'must_create'] as const;
const SEVERITY = ['critical', 'high', 'medium', 'low'] as const;

export function PipelinePage() {
  const status = usePipelineStatus();
  const { data: me } = useMe();
  const toast = useToast();
  // The tab is part of the page's address (/pipeline-review/deals), so it can be linked, reloaded and stepped back to.
  const [tab, showTab] = useState<Tab>(() => pipelineTabOfPath(TAB_KEYS));
  const setTab = (t: Tab) => { showTab(t); writePipelineTab(TAB_KEYS, t); };
  useEffect(() => {
    const onPop = () => showTab(pipelineTabOfPath(TAB_KEYS));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const [reviewId, setReviewId] = useState<string>('latest');
  const [filter, setFilter] = useState<Filter>({});
  const [focus, setFocus] = useState<Focus | null>(null);
  const [openDeal, setOpenDeal] = useState<string | null>(null);
  const has = status.data?.reviews.length ? true : false;
  const review = useReview(has ? reviewId : undefined, filter);
  const start = usePipelineMutation((week?: string) => pipelineApi.start(week));
  const setAction = usePipelineMutation(({ id, s }: { id: string; s: Action['status'] }) => pipelineApi.setAction(id, s));
  const setSupport = usePipelineMutation(({ id, s }: { id: string; s: SupportRequest['status'] }) => pipelineApi.setSupport(id, s));
  const canReview = me?.permissions.includes('workspace:review') ?? false;
  const canAdmin = me?.permissions.includes('admin:settings') ?? false;

  if (status.isPending) return <div className="loading">Loading…</div>;
  if (status.error || !status.data) return <div className="banner">Pipeline Review is unavailable: {status.error?.message ?? 'unknown error'}</div>;
  const s = status.data;
  const v = review.data;
  const money = moneyOf(s.currency);

  const run = (week?: string) =>
    start.mutate(week, { onSuccess: () => toast('Review started'), onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not start the review') });
  const drill = (label: string, test: (d: DealRow) => boolean) => {
    setFocus({ label, test });
    setOpenDeal(null);
    setTab('deals');
  };
  const openOne = (dealId: string) => {
    setFocus(null);
    setOpenDeal(dealId);
    setTab('deals');
  };
  const onSetAction = canReview ? (id: string, st: Action['status']) => setAction.mutate({ id, s: st }, { onError: (e) => toast(e.message) }) : undefined;

  return (
    <div className="pr">
      <div className="ph">
        <div>
          <h1>Pipeline Review</h1>
          <div className="sub">
            {s.pipeline ?? 'Sales Pipeline'} · {v ? <>week of <b>{weekLabel(v.review.weekStart)}</b>{v.review.revision > 1 ? ` · revision ${v.review.revision}` : ''}</> : 'no review yet'}
            {' · '}HubSpot last read {stamp(s.sync.lastSuccessAt)}
          </div>
        </div>
        <div className="row" style={{ alignItems: 'center' }}>
          {s.reviews.length > 0 && (
            <label className="ownerf">
              <span>Review week</span>
              <select aria-label="Review week" value={reviewId} onChange={(e) => { setReviewId(e.target.value); setOpenDeal(null); }}>
                <option value="latest">Latest ({weekLabel(s.reviews[0].weekStart)})</option>
                {s.reviews.slice(1).map((r) => <option key={r.id} value={r.id}>{weekLabel(r.weekStart)}</option>)}
              </select>
            </label>
          )}
          {canReview && (
            <button className="b tlb" disabled={!!s.open || start.isPending} onClick={() => run()} title={`Reads HubSpot again and rebuilds the review of the week of ${weekLabel(s.reviewableWeek)}`}>
              {s.open ? 'Building…' : has ? '↻ Regenerate last week' : 'Build the first review'}
            </button>
          )}
        </div>
      </div>

      {s.sample && <div className="notice">Sample data: the server is not connected to HubSpot (CRM_SOURCE is not "hubspot"). Companies and people shown here are invented.</div>}
      {s.sync.error && <div className="banner"><span>The last HubSpot sync failed ({stamp(s.sync.lastAttemptAt)}): {s.sync.error}. Showing the copy from {stamp(s.sync.lastSuccessAt)}.</span></div>}
      {s.open && (
        <div className="card pr-progress" role="status">
          <b>Building the review of {weekLabel(s.open.weekStart)}</b>
          <span className="d">
            {s.open.status === 'syncing' ? 'Reading deals and activity from HubSpot…' : s.open.status === 'assessing' ? `Reading deals: ${s.open.progress.done + s.open.progress.failed} of ${s.open.progress.total}` : 'Writing the plan and the summary…'}
            {s.open.error ? ` · retrying after: ${s.open.error}` : ''}
          </span>
          <div className="pbar"><i style={{ width: `${s.open.status === 'syncing' ? 5 : s.open.status === 'summarizing' ? 96 : 8 + (88 * (s.open.progress.done + s.open.progress.failed)) / Math.max(1, s.open.progress.total)}%` }} /></div>
        </div>
      )}
      {!s.ai && <div className="notice">No AI key is configured on the server, so reviews hold measured facts and rule-based risks only. Buyer Readiness, momentum, forecast categories, blockers and the action plan need ANTHROPIC_API_KEY.</div>}

      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {l}
            {v && k === 'support' && v.support.filter((x) => x.status !== 'resolved').length > 0 && <span className="n">{v.support.filter((x) => x.status !== 'resolved').length}</span>}
          </button>
        ))}
      </div>

      {tab === 'settings' ? <PipelineSettingsPanel canEdit={canAdmin} status={s} />
        : tab === 'ask' ? <PipelineAssistant available={s.ai && has} />
        : tab === 'history' ? <History status={s} money={money} current={v?.review.id} onOpen={(id) => { setReviewId(id); setTab('overview'); }} onRun={canReview && !s.open ? run : undefined} />
        : !has ? <Empty>No weekly review has been built yet. {s.schedule.enabled ? `The first one runs by itself on ${stamp(s.schedule.next)}.` : 'The Monday schedule is switched off in Settings.'}{canReview ? ' You can also build it now with the button above.' : ''}</Empty>
        : review.error ? <div className="banner">Could not load the review: {review.error.message}</div>
        : !v ? <div className="loading">Loading…</div>
        : (
          <>
            <Filters v={v} filter={filter} setFilter={(f) => { setFilter(f); setFocus(null); }} />
            {tab === 'overview' && <Overview v={v} money={money} drill={drill} openOne={openOne} goto={setTab} gaps={s.sync.gaps} />}
            {tab === 'changes' && <Changes v={v} money={money} openOne={openOne} />}
            {tab === 'deals' && <Deals v={v} money={money} focus={focus} clearFocus={() => setFocus(null)} openDeal={openDeal} setOpenDeal={setOpenDeal} onSetAction={onSetAction} />}
            {tab === 'bant' && <Bant v={v} money={money} openOne={openOne} drill={drill} />}
            {tab === 'risks' && <Risks v={v} money={money} openOne={openOne} drill={drill} />}
            {tab === 'forecast' && <ForecastSection v={v} money={money} openOne={openOne} drill={drill} />}
            {tab === 'support' && <Support v={v} money={money} openOne={openOne} onSet={canReview ? (id, st) => setSupport.mutate({ id, s: st }, { onError: (e) => toast(e.message) }) : undefined} />}
            {tab === 'plan' && <Plan v={v} openOne={openOne} onSetAction={onSetAction} />}
            {tab === 'people' && <People v={v} money={money} drill={drill} />}
          </>
        )}
    </div>
  );
}

type MoneyFn = (n: number | null | undefined, missing?: string) => string;
interface SectionProps { v: ReviewView; money: MoneyFn; openOne: (dealId: string) => void }
type Drill = (label: string, test: (d: DealRow) => boolean) => void;

function Filters({ v, filter, setFilter }: { v: ReviewView; filter: Filter; setFilter: (f: Filter) => void }) {
  const set = (k: keyof Filter) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setFilter({ ...filter, [k]: e.target.value || undefined });
  const used = Object.values(filter).filter(Boolean).length;
  return (
    <div className="tools pr-filters" aria-label="Filters">
      <select aria-label="Country" value={filter.country ?? ''} onChange={set('country')}><option value="">All countries</option>{v.options.countries.map((c) => <option key={c} value={c}>{c === 'none' ? 'No country in HubSpot' : c}</option>)}</select>
      <select aria-label="Sales owner" value={filter.owner ?? ''} onChange={set('owner')}><option value="">All owners</option>{v.options.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
      <select aria-label="Deal stage" value={filter.stage ?? ''} onChange={set('stage')}><option value="">All stages</option>{v.options.stages.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
      <select aria-label="Risk level" value={filter.risk ?? ''} onChange={set('risk')}><option value="">Any risk</option>{SEVERITY.map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)} risk</option>)}</select>
      <select aria-label="ICP classification" value={filter.icp ?? ''} onChange={set('icp')}><option value="">Any ICP</option><option value="ICP">ICP</option><option value="Not ICP">Not ICP</option><option value="Unclassified">Unclassified</option></select>
      <select aria-label="Deal value" value={filter.minValue ?? ''} onChange={set('minValue')}><option value="">Any value</option><option value="10000">≥ 10k</option><option value="25000">≥ 25k</option><option value="50000">≥ 50k</option><option value="100000">≥ 100k</option></select>
      <select aria-label="Buyer Readiness score" value={filter.minBant ? `min${filter.minBant}` : filter.maxBant ? `max${filter.maxBant}` : ''} onChange={(e) => { const x = e.target.value; setFilter({ ...filter, minBant: x.startsWith('min') ? x.slice(3) : undefined, maxBant: x.startsWith('max') ? x.slice(3) : undefined }); }}>
        <option value="">Any Buyer Readiness</option><option value="max24">Buyer Readiness under 25%</option><option value="max49">Buyer Readiness under 50%</option><option value={`min${v.thresholds.qualifiedBant}`}>Buyer Readiness ≥ {v.thresholds.qualifiedBant}%</option><option value={`min${v.thresholds.commitBant}`}>Buyer Readiness ≥ {v.thresholds.commitBant}%</option>
      </select>
      <label className="d">Close from <input type="date" aria-label="Expected close from" value={filter.closeFrom ?? ''} onChange={set('closeFrom')} /></label>
      <label className="d">to <input type="date" aria-label="Expected close to" value={filter.closeTo ?? ''} onChange={set('closeTo')} /></label>
      {used > 0 && <button className="b" onClick={() => setFilter({})}>Clear {used} filter{used > 1 ? 's' : ''}</button>}
    </div>
  );
}

function Delta({ now, before, money, invert }: { now: number | null; before: number | null | undefined; money?: MoneyFn; invert?: boolean }) {
  if (now == null || before == null) return null;
  const diff = now - before;
  if (!diff) return <span className="pr-delta">no change</span>;
  const good = invert ? diff < 0 : diff > 0;
  return <span className={`pr-delta ${good ? 'up' : 'down'}`}>{diff > 0 ? '▲' : '▼'} {money ? money(Math.abs(diff)) : Math.abs(diff)} vs last week</span>;
}

function Tile({ label, value, detail, delta, onClick }: { label: string; value: React.ReactNode; detail?: React.ReactNode; delta?: React.ReactNode; onClick?: () => void }) {
  return (
    <div className={`card pr-tile ${onClick ? 'click' : ''}`} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={(e) => onClick && e.key === 'Enter' && onClick()}>
      <div className="lab">{label}</div>
      <div className="big">{value}</div>
      <div className="d">{detail}{onClick && <span className="go"> view →</span>}</div>
      {delta}
    </div>
  );
}

function Overview({ v, money, drill, openOne, goto, gaps }: SectionProps & { drill: Drill; goto: (t: Tab) => void; gaps: string[] }) {
  const m = v.metrics;
  const p: Metrics | null = v.previous.metrics;
  const short = compact(v.currency);
  const na = 'needs the AI reading';
  const dealName = useMemo(() => new Map(v.deals.map((d) => [d.dealId, d.name])), [v.deals]);
  const nextDay = new Date(Date.parse(`${v.review.weekEnd}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  const inQuarter = (d: string) => `${d.slice(0, 4)}-Q${Math.ceil(Number(d.slice(5, 7)) / 3)}` === v.quarter;
  return (
    <>
      {v.review.summary?.headline && (
        <div className="card pr-head">
          <div className="lab">This week · written by the AI from the checked assessments</div>
          <p className="pr-headline">{v.review.summary.headline}</p>
          <ul className="pr-points">
            {v.review.summary.points.map((x, i) => (
              <li key={i}>
                <Tag tone={x.kind === 'risk' ? 'bad' : x.kind === 'opportunity' ? 'ok' : 'mute'}>{x.kind === 'risk' ? 'Risk' : x.kind === 'opportunity' ? 'Opportunity' : 'Change'}</Tag> {x.text}{' '}
                {x.dealIds.map((id) => <button key={id} className="pr-link" onClick={() => openOne(id)}>{dealName.get(id) ?? id}</button>)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="d">Compared with {v.previous.source === 'review' ? `the review of ${weekLabel(v.previous.weekStart)}` : `the pipeline as HubSpot's history shows it on ${day(v.review.weekStart)} (no earlier review is stored)`}.</p>
      <div className="grid g4">
        <Tile label="Total pipeline" value={short(m.total.value)} detail={`${plural(m.total.count, 'active deal')}${m.onHold.count ? `, ${m.onHold.count} on hold` : ''}`} delta={<Delta now={m.total.value} before={p?.total.value} money={money} />} onClick={() => drill('Active deals', active)} />
        <Tile label="Weighted value" value={short(m.weighted)} detail="value × HubSpot stage probability" delta={<Delta now={Math.round(m.weighted)} before={p && Math.round(p.weighted)} money={money} />} />
        <Tile label="New pipeline" value={short(m.created?.value ?? 0)} detail={`${plural(m.created?.count ?? 0, 'new deal')} this week`} onClick={() => drill('New this week', (d) => d.isNew)} />
        <Tile label="Closed Won" value={short(m.won?.value ?? 0)} detail={`${m.won?.count ?? 0} won · ${m.lost?.count ?? 0} lost · ${m.disqualified?.count ?? 0} disqualified`} onClick={() => drill('Closed this week', (d) => ['won', 'lost', 'disqualified'].includes(d.move))} />
        <Tile label="Moved forward" value={m.forward ?? '—'} detail={`${m.backward ?? 0} moved backward or put on hold`} onClick={() => drill('Stage moved this week', (d) => ['forward', 'backward', 'parked'].includes(d.move))} />
        <Tile label="No meaningful progress" value={m.noProgress ?? '—'} detail={`of ${m.total.count} active deals`} onClick={() => drill('No meaningful progress', (d) => active(d) && d.progressed === false)} />
        <Tile label="Stalled" value={m.stalled} detail="past their stage's day limit" delta={<Delta now={m.stalled} before={p?.stalled} invert />} onClick={() => drill('Stalled', (d) => active(d) && d.stalled)} />
        <Tile label="Closing dates postponed" value={m.postponed ?? '—'} detail={`${m.closeDateMissing} without a date · ${m.closeDatePast} with a past date`} onClick={() => drill('Closing date postponed, missing or past', (d) => active(d) && (d.postponedThisWeek || d.closeDateStatus !== 'future'))} />
        <Tile label="Closing this month" value={short(m.closingMonth.value)} detail={`${plural(m.closingMonth.count, 'deal')} by HubSpot closing date`} delta={<Delta now={m.closingMonth.value} before={p?.closingMonth.value} money={money} />} onClick={() => drill('Closing this month', (d) => active(d) && !!d.closeDate && d.closeDate >= nextDay && d.closeDate.slice(0, 7) === nextDay.slice(0, 7))} />
        <Tile label={`Closing in ${v.quarter}`} value={short(m.closingQuarter.value)} detail={`${plural(m.closingQuarter.count, 'deal')} by HubSpot closing date`} onClick={() => drill(`Closing in ${v.quarter}`, (d) => active(d) && !!d.closeDate && d.closeDate >= nextDay && inQuarter(d.closeDate))} />
        <Tile label="Need management support" value={m.needSupport ?? '—'} detail={m.needSupport == null ? na : 'deals the salesperson cannot unblock alone'} onClick={m.needSupport ? () => goto('support') : undefined} />
        <Tile label="Average Buyer Readiness" value={m.averageBant == null ? '—' : `${m.averageBant}%`} detail={m.averageBant == null ? na : `${m.assessed} deals assessed · qualified (≥${v.thresholds.qualifiedBant}%): ${m.qualified?.count ?? 0}`} delta={<Delta now={m.averageBant} before={p?.averageBant} />} onClick={m.averageBant == null ? undefined : () => goto('bant')} />
        <Tile label="Enterprise" value={short(m.enterprise.value)} detail={`${plural(m.enterprise.count, 'deal')} · ${m.total.value ? Math.round((m.enterprise.value / m.total.value) * 100) : 0}% of pipeline`} onClick={() => drill('Enterprise deals', (d) => active(d) && d.enterprise)} />
        <Tile label="ICP" value={short(m.icp.value)} detail={m.icpUnclassified ? `${plural(m.icp.count, 'ICP deal')} · ${m.icpUnclassified} not classified in HubSpot` : plural(m.icp.count, 'deal')} onClick={() => drill('ICP not classified', (d) => active(d) && d.icp === 'Unclassified')} />
        <div className="card pr-tile pr-wide">
          <div className="lab">Pipeline coverage · {v.quarter}</div>
          {v.coverage ? (
            <>
              <div className="big">{v.coverage.ratio == null ? 'Target met' : `${v.coverage.ratio}×`}</div>
              <div className="d">Open pipeline {money(v.coverage.openPipeline)} against {money(v.coverage.remaining)} still to win (target {money(v.coverage.target)}, won {money(v.coverage.won)}). Goal: {v.thresholds.coverageGoal}×.</div>
              <div className={`pbar ${v.coverage.ratio != null && v.coverage.ratio < v.thresholds.coverageGoal ? 'red' : ''}`}><i style={{ width: `${Math.min(100, ((v.coverage.ratio ?? v.thresholds.coverageGoal) / v.thresholds.coverageGoal) * 100)}%` }} /></div>
            </>
          ) : (
            <>
              <div className="big">—</div>
              <div className="d">{v.hasTargets ? 'No target is entered for exactly this combination of filters.' : `HubSpot holds no sales targets. Enter the ${v.quarter} target under Settings to see coverage.`} <button className="pr-link" onClick={() => goto('settings')}>Open Settings</button></div>
            </>
          )}
        </div>
      </div>
      {gaps.length > 0 && (
        <details className="card pr-gaps">
          <summary><b>What could not be read</b> <span className="d">({gaps.length})</span></summary>
          <ul className="pr-list">{gaps.map((g, i) => <li key={i}>{g}</li>)}</ul>
        </details>
      )}
    </>
  );
}

function DealTable({ rows, money, openOne, extra }: { rows: DealRow[]; money: MoneyFn; openOne: (id: string) => void; extra?: { head: string; cell: (d: DealRow) => React.ReactNode } }) {
  if (!rows.length) return <Empty>No deals.</Empty>;
  return (
    <div className="tw">
      {/* Fixed columns, so the tables stacked on one tab line up with each other whatever their rows hold. */}
      <table className="pr-deals">
        <colgroup><col /><col className="c-owner" /><col className="c-stage" /><col className="c-value" />{extra && <col className="c-extra" />}<col className="c-tag" /><col className="c-tag" /><col className="c-link" /></colgroup>
        <thead><tr><th>Deal</th><th>Owner</th><th>Stage</th><th>Value</th>{extra && <th>{extra.head}</th>}<th>Momentum</th><th>Risk</th><th /></tr></thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.dealId} data-open onClick={() => openOne(d.dealId)}>
              <td className="pr-wrap"><b>{d.name}</b><div className="d">{d.country ?? 'No country'}</div></td>
              <td>{d.owner}</td>
              <td>{d.stage}<div className={`d ${d.stalled ? 'pr-late' : ''}`}>{d.daysInStage}d in stage</div></td>
              <td>{money(d.amount, 'No amount')}</td>
              {extra && <td className="pr-wrap">{extra.cell(d)}</td>}
              <td><MomentumTag value={d.assessment?.momentum} /></td>
              <td><RiskTag level={d.risk} /></td>
              <td><HubSpotLink url={d.url}>HubSpot</HubSpotLink></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Changes({ v, money, openOne }: SectionProps) {
  const group = (title: string, rows: DealRow[], cell: (d: DealRow) => React.ReactNode, head = 'What changed') => rows.length > 0 && (
    <section key={title}><h2 className="st">{title} <span>{rows.length}</span></h2><DealTable rows={rows} money={money} openOne={openOne} extra={{ head, cell }} /></section>
  );
  const a = v.deals.filter(active);
  const bantMoved = a.filter((d) => d.assessment && d.previous?.bantScore != null && d.assessment.bantScore !== d.previous.bantScore);
  const sections = [
    group('Closed Won', v.deals.filter((d) => d.move === 'won'), (d) => `From ${d.previousStage ?? '—'}`),
    group('Closed Lost or disqualified', v.deals.filter((d) => d.move === 'lost' || d.move === 'disqualified'), (d) => `${LABEL.move[d.move]} from ${d.previousStage ?? '—'}`),
    group('New deals', v.deals.filter((d) => d.isNew && active(d)), (d) => `Created in ${d.stage}`),
    group('Moved forward', a.filter((d) => d.move === 'forward'), (d) => `${d.previousStage} → ${d.stage}`),
    group('Moved backward or put on hold', a.filter((d) => d.move === 'backward' || d.move === 'parked'), (d) => `${d.previousStage} → ${d.stage}`),
    group('Closing date postponed', a.filter((d) => d.postponedThisWeek), (d) => `${day(d.previousCloseDate)} → ${day(d.closeDate)}${d.closePushes > 1 ? ` (pushed ${d.closePushes}× in total)` : ''}`),
    group('Amount changed', a.filter((d) => !d.isNew && d.previousAmount !== d.amount), (d) => `${money(d.previousAmount, 'none')} → ${money(d.amount, 'none')}`),
    group('Buyer Readiness changed', bantMoved, (d) => `${d.previous!.bantScore}% → ${d.assessment!.bantScore}%`),
    group('Momentum or forecast changed', a.filter((d) => d.assessment && d.previous && ((d.previous.momentum && d.previous.momentum !== d.assessment.momentum) || (d.previous.forecast && d.previous.forecast !== d.assessment.forecast.category))), (d) => <>{d.previous!.momentum && LABEL.momentum[d.previous!.momentum]} → {LABEL.momentum[d.assessment!.momentum]} · {d.previous!.forecast && LABEL.forecast[d.previous!.forecast]} → {LABEL.forecast[d.assessment!.forecast.category]}</>),
    group('Activity without progress', a.filter((d) => d.progressed === false && d.week.emailsOut + d.week.calls > 0), (d) => d.assessment?.progressReason ?? `${d.week.emailsOut} emails sent, ${d.week.calls} calls, no customer reply logged`, 'Why it does not count'),
  ].filter(Boolean);
  return sections.length ? <>{sections}</> : <Empty>Nothing changed in the deals in view during this week.</Empty>;
}

function Deals({ v, money, focus, clearFocus, openDeal, setOpenDeal, onSetAction }: { v: ReviewView; money: MoneyFn; focus: Focus | null; clearFocus: () => void; openDeal: string | null; setOpenDeal: (id: string | null) => void; onSetAction?: (id: string, s: Action['status']) => void }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'value' | 'risk' | 'bant' | 'age'>('value');
  const [closed, setClosed] = useState(false);
  const rows = useMemo(() => {
    const words = q.toLowerCase().trim();
    const list = v.deals
      .filter((d) => (focus ? focus.test(d) : closed || active(d) || d.dealId === openDeal))
      .filter((d) => !words || `${d.name} ${d.company ?? ''} ${d.owner} ${d.country ?? ''}`.toLowerCase().includes(words));
    const rank = (d: DealRow) => SEVERITY.indexOf(d.risk);
    return [...list].sort((a, b) => (sort === 'risk' ? rank(a) - rank(b) : sort === 'bant' ? (a.assessment?.bantScore ?? -1) - (b.assessment?.bantScore ?? -1) : sort === 'age' ? b.daysInStage - a.daysInStage : 0) || (b.amount ?? 0) - (a.amount ?? 0));
  }, [v.deals, focus, q, sort, closed, openDeal]);
  return (
    <>
      <div className="tools">
        <input placeholder="Search deal, company, owner…" aria-label="Search deals" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}><option value="value">Largest first</option><option value="risk">Highest risk first</option><option value="bant">Lowest Buyer Readiness first</option><option value="age">Longest in stage first</option></select>
        {focus ? <span className="chip">{focus.label} · {rows.length} <button className="pr-link" onClick={clearFocus} aria-label="Remove this selection">✕</button></span> : <label className="d"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> include deals closed this week</label>}
        <span className="d sp">{plural(rows.length, 'deal')} · {money(rows.reduce((s2, d) => s2 + (d.amount ?? 0), 0))}</span>
      </div>
      {rows.length ? rows.map((d) => <DealCard key={d.dealId} deal={d} reviewId={v.review.id} money={money} open={openDeal === d.dealId} onToggle={() => setOpenDeal(openDeal === d.dealId ? null : d.dealId)} onSetAction={onSetAction} />) : <Empty>No deals match.</Empty>}
    </>
  );
}

const needsAi = <Empty>This section needs the AI reading of each deal's emails, notes and meetings, which this review does not have.</Empty>;

function Bant({ v, money, openOne, drill }: SectionProps & { drill: Drill }) {
  const rows = v.deals.filter((d) => active(d) && d.assessment);
  if (!rows.length) return needsAi;
  const keys = ['budget', 'authority', 'need', 'timeline'] as const;
  return (
    <>
      <div className="grid g4">
        {keys.map((k) => {
          const counts = [0, 1, 2, 3].map((s) => rows.filter((d) => d.assessment!.bant[k].score === s).length);
          return (
            <div key={k} className="card">
              <div className="lab">{LABEL.bant[k]}</div>
              <div className="big">{Math.round((rows.reduce((s, d) => s + d.assessment!.bant[k].score, 0) / (rows.length * 3)) * 100)}%</div>
              {[3, 2, 1, 0].map((s) => <Bar key={s} label={`${s} · ${LABEL.bantScore[s]}`} value={counts[s]} max={rows.length} text={String(counts[s])} onClick={() => drill(`${LABEL.bant[k]}: ${LABEL.bantScore[s]}`, (d) => active(d) && d.assessment?.bant[k].score === s)} />)}
            </div>
          );
        })}
      </div>
      <h2 className="st" style={{ marginTop: 20 }}>Deals by Buyer Readiness, weakest first <span>0 unknown · 1 identified · 2 partly confirmed · 3 confirmed with evidence</span></h2>
      <div className="tw">
        <table>
          <thead><tr><th>Deal</th><th>Value</th><th>Stage</th><th>Buyer Readiness</th><th>vs last week</th><th>Missing</th><th>Next action</th></tr></thead>
          <tbody>
            {[...rows].sort((a, b) => a.assessment!.bantScore - b.assessment!.bantScore || (b.amount ?? 0) - (a.amount ?? 0)).map((d) => {
              const a = d.assessment!;
              const weakest = keys.reduce((w, k) => (a.bant[k].score < a.bant[w].score ? k : w), keys[0]);
              const delta = d.previous?.bantScore == null ? null : a.bantScore - d.previous.bantScore;
              return (
                <tr key={d.dealId} data-open onClick={() => openOne(d.dealId)}>
                  <td className="pr-wrap"><b>{d.name}</b><div className="d">{d.owner}</div></td>
                  <td>{money(d.amount, 'No amount')}</td>
                  <td>{d.stage}</td>
                  <td><b>{a.bantScore}%</b> <BantDots scores={a.bant} /></td>
                  <td>{delta == null ? <span className="d">first review</span> : delta === 0 ? <span className="d">no change</span> : <span className={`pr-delta ${delta > 0 ? 'up' : 'down'}`}>{delta > 0 ? '▲' : '▼'} {Math.abs(delta)} pts</span>}</td>
                  <td className="pr-wrap">{keys.flatMap((k) => a.bant[k].missing.slice(0, 1).map((x) => `${LABEL.bant[k]}: ${x}`)).slice(0, 2).join(' · ') || '—'}</td>
                  <td className="pr-wrap">{a.bant[weakest].nextAction || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Risks({ v, money, openOne, drill }: SectionProps & { drill: Drill }) {
  const a = v.deals.filter(active);
  const risksOf = (d: DealRow) => d.assessment?.risks ?? d.risks.map((r) => ({ ...r, sources: r.sources.length }));
  const byCategory = new Map<string, { count: number; value: number }>();
  for (const d of a) for (const c of new Set(risksOf(d).map((r) => r.category))) {
    const x = byCategory.get(c) ?? { count: 0, value: 0 };
    byCategory.set(c, { count: x.count + 1, value: x.value + (d.amount ?? 0) });
  }
  const cats = [...byCategory].sort((x, y) => y[1].count - x[1].count);
  const max = Math.max(1, ...cats.map(([, x]) => x.count));
  const top = [...a].filter((d) => d.risk === 'critical' || d.risk === 'high').sort((x, y) => SEVERITY.indexOf(x.risk) - SEVERITY.indexOf(y.risk) || (y.amount ?? 0) - (x.amount ?? 0));
  return (
    <>
      <div className="grid g4">
        {SEVERITY.map((lv) => {
          const list = a.filter((d) => d.risk === lv);
          return <Tile key={lv} label={`${lv} risk`} value={list.length} detail={money(list.reduce((s, d) => s + (d.amount ?? 0), 0))} onClick={() => drill(`${lv[0].toUpperCase() + lv.slice(1)} risk`, (d) => active(d) && d.risk === lv)} />;
        })}
      </div>
      <div className="grid g2" style={{ marginTop: 16 }}>
        <div className="card">
          <h2 className="st">Risks by type <span>deals affected</span></h2>
          {cats.map(([c, x]) => <Bar key={c} label={riskLabel(c)} value={x.count} max={max} text={`${x.count} · ${compact(v.currency)(x.value)}`} onClick={() => drill(`Risk: ${riskLabel(c)}`, (d) => active(d) && risksOf(d).some((r) => r.category === c))} />)}
          {!cats.length && <p className="d">No risks found in the deals in view.</p>}
        </div>
        <div className="card">
          <h2 className="st">Critical and high risk deals <span>{top.length}</span></h2>
          {top.slice(0, 12).map((d) => {
            const worst = [...risksOf(d)].sort((x, y) => SEVERITY.indexOf(x.level) - SEVERITY.indexOf(y.level)).slice(0, 2);
            return (
              <div key={d.dealId} className="pr-row" onClick={() => openOne(d.dealId)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && openOne(d.dealId)}>
                <div><RiskTag level={d.risk} /> <b>{d.name}</b> <span className="d">{money(d.amount, 'no amount')} · {d.owner}</span></div>
                {worst.map((r, i) => <div key={i} className="d"><b>{riskLabel(r.category)}</b> ({r.basis === 'ai' ? 'AI judgement' : 'measured'}): {r.rationale}</div>)}
              </div>
            );
          })}
          {!top.length && <p className="d">None.</p>}
          {top.length > 12 && <button className="pr-link" onClick={() => drill('Critical and high risk', (d) => active(d) && (d.risk === 'critical' || d.risk === 'high'))}>Show all {top.length}</button>}
        </div>
      </div>
    </>
  );
}

function ForecastSection({ v, money, openOne, drill }: SectionProps & { drill: Drill }) {
  const rows = v.deals.filter((d) => active(d) && d.assessment);
  if (!rows.length) return needsAi;
  const max = Math.max(1, ...v.forecast.map((x) => x.value));
  const short = compact(v.currency);
  const dated = [...rows].filter((d) => d.assessment!.forecast.category !== 'unqualified').sort((a, b) => ['commit', 'best_case', 'pipeline', 'at_risk'].indexOf(a.assessment!.forecast.category) - ['commit', 'best_case', 'pipeline', 'at_risk'].indexOf(b.assessment!.forecast.category) || (b.amount ?? 0) - (a.amount ?? 0));
  return (
    <>
      <div className="grid g2">
        <div className="card">
          <h2 className="st">Forecast by category <span>deal value</span></h2>
          {v.forecast.map((x) => <Bar key={x.category} label={<ForecastTag value={x.category} />} value={x.value} max={max} text={`${short(x.value)} · ${x.count}`} onClick={() => drill(`Forecast: ${LABEL.forecast[x.category]}`, (d) => active(d) && d.assessment?.forecast.category === x.category)} />)}
          <p className="d">Commit needs Buyer Readiness ≥ {v.thresholds.commitBant}% and Best Case ≥ {v.thresholds.bestCaseBant}%, with the customer's own words as evidence; otherwise the category is lowered and the deal says why.</p>
        </div>
        <div className="card">
          <h2 className="st">How deals have ended from each stage</h2>
          {v.conversion.filter((c) => c.decided > 0).map((c) => <Bar key={c.stageId} label={c.stage} value={c.won} max={c.decided} text={`${Math.round((c.won / c.decided) * 100)}% of ${c.decided}`} note={c.medianDaysToWon == null ? undefined : `Median ${c.medianDaysToWon} days from this stage to a win`} />)}
          <p className="d">Share won of all deals that were ever in the stage and have since been decided, from HubSpot's stage history.</p>
        </div>
      </div>
      <h2 className="st" style={{ marginTop: 20 }}>HubSpot date against the AI estimate</h2>
      <DealTable rows={dated} money={money} openOne={openOne} extra={{ head: 'Category · HubSpot date · AI estimate', cell: (d) => {
        const f = d.assessment!.forecast;
        return <><ForecastTag value={f.category} /> {day(d.closeDate, 'no date')} · {f.closeFrom ? `${day(f.closeFrom)} – ${day(f.closeTo)}` : 'no supportable date'} <span className="d">({f.confidence} confidence{f.postponementRisk === 'high' ? ', likely to slip' : ''}{f.lossRisk === 'high' ? ', likely to be lost' : ''})</span></>;
      } }} />
    </>
  );
}

function Support({ v, money, openOne, onSet }: SectionProps & { onSet?: (id: string, s: SupportRequest['status']) => void }) {
  if (!v.support.length) return <Empty>{v.review.ai ? 'No deal in view needs management support this week.' : 'Management support requests come from the AI reading of each deal, which this review does not have.'}</Empty>;
  return (
    <>
      <p className="d">Most urgent first, then by deal value. A request stays open across weeks until someone resolves it.</p>
      {v.support.map((r) => (
        <div key={r.id} className={`card pr-support ${r.status}`}>
          <div className="h">
            <div>
              <RiskTag level={r.urgency} /> <Tag>{LABEL.support[r.category] ?? r.category}</Tag> <Tag tone={r.status === 'resolved' ? 'ok' : r.status === 'in_progress' ? 'warn' : 'mute'}>{r.status === 'in_progress' ? 'In progress' : r.status === 'resolved' ? '✓ Resolved' : 'Open'}</Tag>
              <button className="pr-link" onClick={() => openOne(r.dealId)}><b>{r.dealName}</b></button> <span className="d">{money(r.amount, 'no amount')} · {v.options.owners.find((o) => o.id === (r.ownerId ?? 'none'))?.name ?? 'Unassigned'}</span>
            </div>
            {onSet && (
              <div className="row">
                {(['in_progress', 'resolved', 'open'] as const).filter((x) => x !== r.status).map((x) => <button key={x} className="b" onClick={() => onSet(r.id, x)}>{x === 'in_progress' ? 'Take it' : x === 'resolved' ? 'Resolve' : 'Reopen'}</button>)}
              </div>
            )}
          </div>
          <p><b>{r.what}</b></p>
          <p className="d">From: {r.who || 'not named'} · needed by {day(r.byDate, 'no date given')} · Impact: {r.impact || 'not stated'}</p>
          <p className="d">First raised in the week of {day(r.firstWeek)}{r.firstWeek !== r.lastWeek ? `, still raised in the week of ${day(r.lastWeek)}` : ''}{r.statusBy ? ` · status set by ${r.statusBy}` : ''}</p>
        </div>
      ))}
    </>
  );
}

function Plan({ v, openOne, onSetAction }: { v: ReviewView; openOne: (id: string) => void; onSetAction?: (id: string, s: Action['status']) => void }) {
  if (!v.actions.length) return <Empty>{v.review.ai ? 'No actions were planned for the deals in view.' : 'Per-deal actions come from the AI reading, which this review does not have.'}</Empty>;
  const owners = [...new Set(v.actions.map((a) => a.ownerId ?? 'none'))];
  const name = (id: string) => v.options.owners.find((o) => o.id === id)?.name ?? 'Unassigned';
  return (
    <>
      {owners.map((o) => {
        const mine = v.actions.filter((a) => (a.ownerId ?? 'none') === o);
        const last = v.previousActions.filter((a) => (a.ownerId ?? 'none') === o);
        return (
          <section key={o} className="card pr-plan">
            <h2 className="st">{name(o)}<span>{plural(mine.length, 'action')} · due by {day(mine.map((a) => a.deadline).sort().at(-1))}</span></h2>
            {last.length > 0 && <p className="d">Last week's plan: {last.filter((a) => a.status === 'done').length} of {last.length} done{last.some((a) => a.status === 'open') ? `, ${last.filter((a) => a.status === 'open').length} without evidence either way` : ''}.</p>}
            {BUCKETS.map((b) => {
              const list = mine.filter((a) => a.bucket === b);
              return list.length > 0 && (
                <div key={b}>
                  <h3 className="pr-bucket">{LABEL.bucket[b]} <span>{list.length}</span></h3>
                  {list.map((a) => (
                    <div key={a.id}>
                      {a.dealId && <button className="pr-link" onClick={() => openOne(a.dealId!)}>{a.dealName}</button>}
                      <ActionLine a={a} onSet={onSetAction && ((st) => onSetAction(a.id, st))} />
                    </div>
                  ))}
                </div>
              );
            })}
          </section>
        );
      })}
    </>
  );
}

function People({ v, money, drill }: { v: ReviewView; money: MoneyFn; drill: Drill }) {
  const [by, setBy] = useState<'owner' | 'country'>('owner');
  const list: Performance[] = by === 'owner' ? v.owners : v.countries;
  const note = new Map((v.review.summary?.owners ?? []).map((o) => [o.ownerId, o]));
  const pct = (n: number | null) => (n == null ? '—' : `${n}%`);
  return (
    <>
      <div className="tools"><button className={`b ${by === 'owner' ? 'on' : ''}`} onClick={() => setBy('owner')}>By salesperson</button><button className={`b ${by === 'country' ? 'on' : ''}`} onClick={() => setBy('country')}>By country</button></div>
      <div className="tw">
        <table>
          <thead><tr><th>{by === 'owner' ? 'Salesperson' : 'Country'}</th><th>Active pipeline</th><th>Created</th><th>Qualified</th><th>ICP</th><th>Enterprise</th><th>Coverage</th><th>Won / lost (week)</th><th>Win rate 90d</th><th>Stalled</th><th>Avg days in stage</th><th>Avg Buyer Readiness</th><th>Moving</th><th>Next step set</th><th>Overdue tasks</th><th>Forecast accuracy</th><th>Last plan done</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.key} data-open onClick={() => drill(p.name, (d) => ((by === 'owner' ? d.ownerId : d.country) ?? 'none') === p.key)}>
                <td><b>{p.name}</b></td>
                <td>{money(p.active.value)} <span className="d">· {p.active.count}</span></td>
                <td>{money(p.created.value)} <span className="d">· {p.created.count}</span></td>
                <td>{p.qualified ? <>{money(p.qualified.value)} <span className="d">· {p.qualified.count}</span></> : '—'}</td>
                <td>{p.icp.count}{p.icpUnclassified ? <span className="d"> · {p.icpUnclassified} unclassified</span> : ''}</td>
                <td>{money(p.enterprise.value)}</td>
                <td>{p.coverage ? (p.coverage.ratio == null ? 'target met' : `${p.coverage.ratio}×`) : <span className="d">no target</span>}</td>
                <td>{p.won} / {p.lost}</td>
                <td>{p.winRate == null ? <span className="d">{p.decided90} decided, too few</span> : `${p.winRate}%`}</td>
                <td className={p.stalledPct != null && p.stalledPct >= 50 ? 'pr-late' : ''}>{pct(p.stalledPct)}</td>
                <td>{p.averageDaysInStage ?? '—'}</td>
                <td>{pct(p.averageBant)}</td>
                <td>{p.momentum ? `${p.momentum.accelerating + p.momentum.progressing} of ${Object.values(p.momentum).reduce((s, n) => s + n, 0)}` : '—'}</td>
                <td>{pct(p.nextStepPct)}</td>
                <td>{p.overdueTasks}</td>
                <td>{p.forecastAccuracy ? `${p.forecastAccuracy.won} of ${p.forecastAccuracy.total} won` : <span className="d">no past forecasts yet</span>}</td>
                <td>{p.previousPlan ? `${p.previousPlan.done} of ${p.previousPlan.total}` : <span className="d">no earlier plan</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 className="st" style={{ marginTop: 20 }}>Patterns and corrections</h2>
      <div className="pr-cols">
        {list.filter((p) => p.patterns.length || note.has(p.key)).map((p) => (
          <div key={p.key} className="card">
            <b>{p.name}</b>
            {p.patterns.length > 0 && <><div className="lab" style={{ marginTop: 8 }}>Measured</div><ul className="pr-list">{p.patterns.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
            {by === 'owner' && note.has(p.key) && <><div className="lab" style={{ marginTop: 8 }}>AI reading of the pipeline</div><p>{note.get(p.key)!.pattern}</p><p><b>Correction:</b> {note.get(p.key)!.correction}</p></>}
          </div>
        ))}
        {!list.some((p) => p.patterns.length || note.has(p.key)) && <p className="d">No unhealthy pattern stands out in the deals in view.</p>}
      </div>
      <p className="d">Forecast accuracy counts earlier Commit and Best Case forecasts whose latest date has passed; it fills in as weekly reviews accumulate.</p>
    </>
  );
}

function History({ status, money, current, onOpen, onRun }: { status: NonNullable<ReturnType<typeof usePipelineStatus>['data']>; money: MoneyFn; current?: string; onOpen: (id: string) => void; onRun?: (week: string) => void }) {
  const weeks = useMemo(() => {
    const out: string[] = [];
    for (let i = 0; i < 8; i++) out.push(new Date(Date.parse(`${status.reviewableWeek}T00:00:00Z`) - i * 7 * 864e5).toISOString().slice(0, 10));
    return out.filter((w) => !status.reviews.some((r) => r.weekStart === w));
  }, [status]);
  const [week, setWeek] = useState('');
  return (
    <>
      <p className="d">One review is kept per week; regenerating a week replaces it as a new revision. {status.schedule.enabled ? `Next scheduled review: ${stamp(status.schedule.next)}.` : 'The Monday schedule is switched off.'}</p>
      {status.reviews.length ? (
        <div className="tw">
          <table>
            <thead><tr><th>Week</th><th>Active deals</th><th>Pipeline</th><th>Weighted</th><th>Avg Buyer Readiness</th><th>Won</th><th>Lost</th><th>Built</th><th>By</th><th /></tr></thead>
            <tbody>
              {status.reviews.map((r) => (
                <tr key={r.id} data-open onClick={() => onOpen(r.id)}>
                  <td><b>{weekLabel(r.weekStart)}</b>{r.revision > 1 && <span className="d"> · revision {r.revision}</span>}{r.id === current && <> <Tag tone="ok">shown</Tag></>}</td>
                  <td>{r.summary?.totals?.deals ?? '—'}</td>
                  <td>{money(r.summary?.totals?.value)}</td>
                  <td>{money(r.summary?.totals?.weighted)}</td>
                  <td>{r.summary?.totals?.averageBant == null ? '—' : `${r.summary.totals.averageBant}%`}</td>
                  <td>{money(r.summary?.totals?.won)}</td>
                  <td>{r.summary?.totals?.lost ?? '—'}</td>
                  <td>{stamp(r.finishedAt)}</td>
                  <td>{r.trigger === 'schedule' ? 'Monday schedule' : r.requestedBy}{!r.ai && <span className="d"> · without AI</span>}</td>
                  <td><button className="pr-link">Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No review has been stored yet.</Empty>}
      {onRun && weeks.length > 0 && (
        <div className="tools" style={{ marginTop: 16 }}>
          <span className="d">Build a review for an earlier week (activity is read as it was logged by the end of that week):</span>
          <select aria-label="Earlier week" value={week} onChange={(e) => setWeek(e.target.value)}><option value="">Choose a week</option>{weeks.map((w) => <option key={w} value={w}>{weekLabel(w)}</option>)}</select>
          <button className="b" disabled={!week} onClick={() => onRun(week)}>Build</button>
        </div>
      )}
    </>
  );
}
