import { useRef, useState } from 'react';
import { useDeal, type Action, type BantKey, type DealRow } from '../../api/pipeline';
import { BantDots, ClaimList, ForecastTag, HubSpotLink, LABEL, MomentumTag, RiskTag, Sources, Tag, day, riskLabel } from './ui';

const TYPE = { note: 'Note', email: 'Email', call: 'Call', meeting: 'Meeting', task: 'Task', message: 'Chat' } as const;
const KIND = { stage: 'Stage', amount: 'Amount', close_date: 'Closing date', owner: 'Owner' } as const;

export function ActionLine({ a, onSet, showDeal }: { a: Action; onSet?: (status: Action['status']) => void; showDeal?: boolean }) {
  return (
    <div className={`pr-action ${a.status}`}>
      <div className="h">
        <Tag tone={a.status === 'done' ? 'ok' : a.status === 'not_done' ? 'bad' : 'mute'}>{a.status === 'done' ? '✓ Done' : a.status === 'not_done' ? '✕ Not done' : 'Open'}</Tag>
        <b>{a.action}</b>
      </div>
      <div className="d">
        {showDeal && a.dealName && <>{a.dealName} · </>}
        With {a.contact || 'no named contact'} · due {day(a.deadline)} · Why: {a.reason}
      </div>
      <div className="d">Expected outcome: {a.outcome} · Counts as done when: {a.success}</div>
      {a.statusBy && <div className="d">Marked by {a.statusBy === 'ai' ? 'the next review, from HubSpot activity' : a.statusBy}{a.statusNote ? `: ${a.statusNote}` : ''}</div>}
      {onSet && (
        <div className="row">
          {(['done', 'not_done', 'open'] as const).filter((s) => s !== a.status).map((s) => (
            <button key={s} className="b" onClick={() => onSet(s)}>{s === 'done' ? 'Mark done' : s === 'not_done' ? 'Mark not done' : 'Reopen'}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** One deal: the row everyone scans, and on opening, the full reading with its evidence and the HubSpot activity behind it. */
export function DealCard({ deal, reviewId, money, open, onToggle, onSetAction }: { deal: DealRow; reviewId: string; money: (n: number | null | undefined, missing?: string) => string; open: boolean; onToggle: () => void; onSetAction?: (id: string, s: Action['status']) => void }) {
  const a = deal.assessment;
  return (
    <div className={`pr-deal ${open ? 'open' : ''}`}>
      <div className="pr-deal-h" onClick={onToggle} role="button" tabIndex={0} aria-expanded={open} onKeyDown={(e) => e.key === 'Enter' && onToggle()}>
        <div className="n">
          <b>{deal.name}</b>
          <span className="d">{[deal.company !== deal.name ? deal.company : null, deal.country ?? 'No country', deal.owner].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="c"><span className="lab">Value</span>{money(deal.amount, 'No amount')}</div>
        <div className="c">
          <span className="lab">Stage</span>{deal.stage}
          <span className={`d ${deal.stalled ? 'pr-late' : ''}`}>{deal.daysInStage}d{deal.stageLimitDays ? ` / limit ${deal.stageLimitDays}d` : ''}</span>
        </div>
        <div className="c"><span className="lab">Buyer Readiness</span>{a ? <><b>{a.bantScore}%</b> <BantDots scores={a.bant} /></> : <span className="d">Not assessed</span>}</div>
        <div className="c tags">
          {deal.role === 'won' || deal.role === 'lost' || deal.role === 'excluded' ? <Tag tone={deal.role === 'won' ? 'ok' : 'bad'}>{LABEL.move[deal.move]}</Tag> : <><MomentumTag value={a?.momentum} /> <RiskTag level={deal.risk} /> {a && <ForecastTag value={a.forecast.category} />}</>}
        </div>
        <span className="x" aria-hidden>{open ? '▾' : '▸'}</span>
      </div>
      {open && <DealBody deal={deal} reviewId={reviewId} money={money} onSetAction={onSetAction} />}
    </div>
  );
}

function DealBody({ deal, reviewId, money, onSetAction }: { deal: DealRow; reviewId: string; money: (n: number | null | undefined, missing?: string) => string; onSetAction?: (id: string, s: Action['status']) => void }) {
  const { data, isPending, error } = useDeal(reviewId, deal.dealId);
  const [tab, setTab] = useState<'week' | 'bant' | 'forecast' | 'history' | 'sources'>('week');
  const [focus, setFocus] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const sources = useRef<HTMLDivElement>(null);
  if (isPending) return <div className="pr-deal-b loading">Loading…</div>;
  if (error || !data) return <div className="pr-deal-b banner">Could not load this deal: {error?.message}</div>;
  const f = data.deal.facts;
  const a = data.deal.assessment;
  const openSource = (id: string) => {
    setTab('sources');
    setAll(true);
    setFocus(id);
    setTimeout(() => sources.current?.querySelector(`[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
  };
  const shown = all ? data.activities : data.activities.filter((x) => x.inWeek);
  const fact = (label: string, value: React.ReactNode) => (<div><span className="lab">{label}</span><div>{value}</div></div>);

  return (
    <div className="pr-deal-b">
      <div className="pr-facts">
        {fact('Company', f.company ?? 'None associated')}
        {fact('Value', money(f.amount, 'Not in HubSpot'))}
        {fact('Potential ARR', f.arr != null ? <>{money(f.arr)} <span className="d">({f.arrBasis})</span></> : 'Not in HubSpot')}
        {fact('Stage', <>{f.stage} <span className="d">{f.previousStage ? `from ${f.previousStage}` : 'first stage'}</span></>)}
        {fact('Days in stage', <span className={deal.stalled ? 'pr-late' : ''}>{f.daysInStage}{f.stageLimitDays ? ` (limit ${f.stageLimitDays})` : ''}</span>)}
        {fact('Deal age', `${f.ageDays} days`)}
        {fact('Expected close (HubSpot)', <>{day(f.closeDate, 'Not set')}{f.closeDateStatus === 'past' && <span className="pr-late"> · in the past</span>}{f.closePushes > 0 && <span className="d"> · pushed {f.closePushes}×</span>}</>)}
        {fact('Last customer engagement', a?.lastMeaningfulContact ? <Sources sources={[a.lastMeaningfulContact]} onOpen={openSource} /> : f.lastCustomerContact ? <Sources sources={[f.lastCustomerContact]} onOpen={openSource} /> : 'None logged')}
        {fact('ICP / Enterprise', `${f.icp}${f.enterprise ? ' · Enterprise project' : ''}`)}
        {fact('Next scheduled', f.nextActivity ? `${f.nextActivity.title} · ${day(f.nextActivity.at)}` : (f.nextStep ?? 'Nothing scheduled'))}
        {fact('Contacts', f.contacts.length ? f.contacts.map((c) => `${c.name}${c.title ? ` (${c.title})` : ''}`).join(', ') : 'None associated')}
        {fact('HubSpot', <HubSpotLink url={f.url} />)}
      </div>
      {f.dataGaps.length > 0 && <div className="notice">Missing in HubSpot: {f.dataGaps.join(' · ')}</div>}
      {!a && <div className="notice">{data.deal.status === 'failed' ? `The AI reading of this deal failed (${data.deal.error}). Measured facts and rule-based risks are shown.` : data.review.ai ? 'This deal was not read by the AI (it is closed or excluded). Measured facts are shown.' : 'No AI key is configured, so this review holds measured facts and rule-based risks only.'}</div>}
      {a && <p className="pr-sum">{a.summary}</p>}
      {a && a.dropped > 0 && <p className="d">{a.dropped} statement{a.dropped > 1 ? 's were' : ' was'} removed because no HubSpot record supports {a.dropped > 1 ? 'them' : 'it'}.</p>}

      <div className="tabs">
        {([['week', 'This week'], ['bant', 'Buyer Readiness'], ['forecast', 'Risks, forecast & blockers'], ['history', 'History'], ['sources', `Source activity (${data.activities.length})`]] as const).map(([k, l]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'week' && (
        <div className="pr-cols">
          <div>
            <h2 className="st">Logged this week</h2>
            <p className="d">Emails sent {f.week.emailsOut} · received {f.week.emailsIn} · meetings held {f.week.meetings} · calls {f.week.calls} · notes {f.week.notes} · chats {f.week.messages} · tasks completed {f.week.tasksDone}{f.outreachSinceContact > 0 ? ` · outreach since the customer last engaged: ${f.outreachSinceContact}` : ''}</p>
            {a ? (
              <>
                <p><Tag tone={a.week.progress ? 'ok' : 'warn'}>{a.week.progress ? '✓ Meaningful progress' : '○ No meaningful progress'}</Tag> {a.week.progressReason}</p>
                <p className="d">From SeatOS: {a.week.ours.join(', ') || 'nobody logged'} · From the customer: {a.week.theirs.join(', ') || 'nobody logged'}</p>
                {a.week.changes && <p><b>What changed:</b> {a.week.changes}</p>}
                <h2 className="st">Discussed</h2><ClaimList claims={a.week.discussed} onOpen={openSource} empty="Nothing documented." />
                <h2 className="st">Customer requests</h2><ClaimList claims={a.week.requests} onOpen={openSource} empty="None documented." />
                <h2 className="st">Concerns and objections</h2><ClaimList claims={a.week.concerns} onOpen={openSource} empty="None documented." />
              </>
            ) : null}
          </div>
          <div>
            {a && (
              <>
                <h2 className="st">Commitments</h2>
                {a.week.commitments.length ? (
                  <ul className="pr-claims">
                    {a.week.commitments.map((c, i) => (
                      <li key={i}>
                        <Tag tone={c.status === 'fulfilled' ? 'ok' : c.status === 'missed' ? 'bad' : 'mute'}>{c.by === 'seatos' ? 'SeatOS' : 'Customer'} · {c.status}</Tag> {c.text}{c.due ? ` (due ${day(c.due)})` : ''}
                        <Sources sources={c.sources} onOpen={openSource} />
                      </li>
                    ))}
                  </ul>
                ) : <p className="d">None documented.</p>}
                <h2 className="st">Stakeholders</h2>
                {a.stakeholders.length ? <ul className="pr-claims">{a.stakeholders.map((s, i) => <li key={i}><b>{s.name}</b> · {s.role} <Sources sources={s.sources} onOpen={openSource} /></li>)}</ul> : <p className="d">None identified in the records.</p>}
              </>
            )}
            <h2 className="st">Actions for the coming week</h2>
            {data.actions.length ? data.actions.map((x) => <ActionLine key={x.id} a={x} onSet={onSetAction && ((s) => onSetAction(x.id, s))} />) : <p className="d">No actions planned.</p>}
            {data.previousActions.length > 0 && <><h2 className="st">Last week's actions</h2>{data.previousActions.map((x) => <ActionLine key={x.id} a={x} />)}</>}
          </div>
        </div>
      )}

      {tab === 'bant' && (a ? (
        <div className="pr-cols">
          {(Object.keys(LABEL.bant) as BantKey[]).map((k) => {
            const d = a.bant[k];
            return (
              <div key={k} className="pr-dim">
                <h2 className="st"><span>{LABEL.bant[k]}</span><span>{d.score}/3 · {LABEL.bantScore[d.score]}</span></h2>
                <p>{d.status}</p>
                {d.cappedBecause && <p className="d">Score limited: {d.cappedBecause}</p>}
                <ClaimList claims={d.evidence} onOpen={openSource} empty="No supporting evidence in HubSpot." />
                <p className="d">Latest confirmation: {day(d.latestConfirmation, 'never')}</p>
                {d.answers.filter((x) => x.answer).map((x, i) => <p key={i} className="d"><b>{x.question}</b> {x.answer}</p>)}
                {d.missing.length > 0 && <><b className="pr-late">Missing</b><ul className="pr-list">{d.missing.map((m, i) => <li key={i}>{m}</li>)}</ul></>}
                {d.nextAction && <p><b>Next:</b> {d.nextAction}</p>}
              </div>
            );
          })}
        </div>
      ) : <p className="d">Buyer Readiness needs the AI reading of the deal's communication; none is available for this deal.</p>)}

      {tab === 'forecast' && (
        <div className="pr-cols">
          <div>
            <h2 className="st">Risks</h2>
            {(a?.risks ?? f.risks).length ? (
              <ul className="pr-claims">
                {(a?.risks ?? f.risks).map((r, i) => (
                  <li key={i}><RiskTag level={r.level} /> <b>{riskLabel(r.category)}</b> <Tag tone={r.basis === 'ai' ? 'ai' : 'mute'}>{r.basis === 'ai' ? 'AI judgement' : 'Measured'}</Tag><div>{r.rationale}</div><Sources sources={r.sources} onOpen={openSource} /></li>
                ))}
              </ul>
            ) : <p className="d">No risks found.</p>}
          </div>
          <div>
            {a && (
              <>
                <h2 className="st">Closing forecast</h2>
                <p><ForecastTag value={a.forecast.category} /> <MomentumTag value={a.momentum} /></p>
                <p className="d">{a.momentumReason}</p>
                <p>HubSpot: <b>{day(f.closeDate, 'no date')}</b> · AI estimate: <b>{a.forecast.closeFrom ? `${day(a.forecast.closeFrom)} – ${day(a.forecast.closeTo)}` : 'no date can be supported yet'}</b> · confidence {a.forecast.confidence}</p>
                <p className="d">Postponement risk {a.forecast.postponementRisk} · loss risk {a.forecast.lossRisk}{a.forecast.adjusted ? ` · ${a.forecast.adjusted}` : ''}</p>
                {[['Why', a.forecast.reasons], ['Milestones before closing', a.forecast.milestones], ['Conditions', a.forecast.conditions]].map(([t, list]) => (list as string[]).length > 0 && <div key={t as string}><b>{t as string}</b><ul className="pr-list">{(list as string[]).map((x, i) => <li key={i}>{x}</li>)}</ul></div>)}
                <h2 className="st">Blockers</h2>
                <p><b>Why it has not closed:</b> {a.blockers.whyNotClosed || 'Not documented.'}</p>
                <p><b>What prevents the next stage:</b> {a.blockers.preventingNextStage || 'Not documented.'}</p>
                <p className="d">Can the salesperson resolve it alone? {a.blockers.repCanResolve}</p>
                {a.blockers.support.map((s, i) => <p key={i}><RiskTag level={s.urgency} /> <b>{LABEL.support[s.category] ?? s.category}:</b> {s.what} · from {s.who}{s.byDate ? ` by ${day(s.byDate)}` : ''} · {s.impact}</p>)}
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'history' && (
        <div className="pr-cols">
          <div>
            <h2 className="st">Weekly reviews</h2>
            <div className="tl">
              {data.history.map((h) => (
                <div key={h.weekStart} className={`ev ${h.assessment ? 'ai' : ''}`}>
                  <div className="t">Week of {day(h.weekStart)}</div>
                  <div><b>{h.stage}</b> · {money(h.amount, 'no amount')} · close {day(h.closeDate, 'not set')} · <RiskTag level={h.risk} /></div>
                  {h.assessment && (
                    <>
                      <div>Buyer Readiness <b>{h.assessment.bantScore}%</b> <BantDots scores={h.assessment.bant} /> <MomentumTag value={h.assessment.momentum} /> <ForecastTag value={h.assessment.forecast} /></div>
                      <div className="d">{h.assessment.summary}</div>
                      {h.assessment.blocker && <div className="d">Blocker: {h.assessment.blocker}</div>}
                      {h.assessment.objections.length > 0 && <div className="d">Objections: {h.assessment.objections.join('; ')}</div>}
                      {h.assessment.requirements.length > 0 && <div className="d">Requirements: {h.assessment.requirements.join('; ')}</div>}
                      {h.assessment.stakeholders.length > 0 && <div className="d">Stakeholders: {h.assessment.stakeholders.join(', ')}</div>}
                    </>
                  )}
                  {h.actions.map((x) => <div key={x.id} className="d">{x.status === 'done' ? '✓' : x.status === 'not_done' ? '✕' : '○'} {x.action}</div>)}
                </div>
              ))}
            </div>
            {data.history.length < 2 && <p className="d">This is the first stored review of this deal. Earlier changes come from HubSpot's own history, on the right.</p>}
          </div>
          <div>
            <h2 className="st">Changes recorded in HubSpot</h2>
            <div className="tl">
              {data.timeline.map((t, i) => (
                <div key={i} className="ev signal"><div className="t">{day(t.at)}</div>{KIND[t.kind]}: {t.from ? `${t.kind === 'amount' ? money(Number(t.from)) : t.from} → ` : ''}<b>{t.to == null ? 'cleared' : t.kind === 'amount' ? money(Number(t.to)) : t.to}</b></div>
              ))}
            </div>
            {!data.timeline.length && <p className="d">No history available.</p>}
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <div ref={sources}>
          <div className="tools">
            <button className={`b ${!all ? 'on' : ''}`} onClick={() => setAll(false)}>This week ({data.activities.filter((x) => x.inWeek).length})</button>
            <button className={`b ${all ? 'on' : ''}`} onClick={() => setAll(true)}>All ({data.activities.length})</button>
            <span className="d">Copied from HubSpot as it was when the week ended. <HubSpotLink url={f.url}>See the originals</HubSpotLink></span>
          </div>
          {shown.map((x) => (
            <div key={x.id} data-id={x.id} className={`pr-act ${focus === x.id ? 'focus' : ''}`}>
              <div className="h">
                <Tag tone={x.direction === 'inbound' ? 'ok' : 'mute'}>{TYPE[x.type]}{x.direction ? ` · ${x.direction === 'inbound' ? 'from customer' : 'sent'}` : ''}</Tag>
                <b>{x.title ?? TYPE[x.type]}</b>
                <span className="d">{day(x.at)} · {x.owner}{x.status ? ` · ${x.status}` : ''}{x.onCompany ? ' · logged on the company' : ''}</span>
              </div>
              {(x.from || x.to) && <div className="d">{x.from ?? '?'} → {x.to ?? '?'}</div>}
              <div className="body">{x.body ?? <span className="d">No text was logged.</span>}</div>
              {x.attachments.length > 0 && <div className="d">Attached (not opened by the review): {x.attachments.map((f2) => f2.name ?? `file ${f2.id}`).join(', ')}</div>}
            </div>
          ))}
          {!shown.length && <p className="d">{all ? 'Nothing is logged on this deal in HubSpot.' : 'Nothing was logged on this deal during the week.'}</p>}
        </div>
      )}
    </div>
  );
}
