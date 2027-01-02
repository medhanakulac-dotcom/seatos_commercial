import { useEffect, useState } from 'react';
import { pipelineApi, usePipelineMutation, usePipelineSettings, type PipelineSettings, type PipelineStatus, type StageRule } from '../../api/pipeline';
import { useToast } from '../../components/Toast';
import { stamp } from './ui';

const ROLES: [StageRule['role'], string][] = [['open', 'Open (worked and counted)'], ['parked', 'On hold'], ['excluded', 'Not an opportunity'], ['won', 'Won'], ['lost', 'Lost']];

/** Thresholds, qualification rules and targets. Everyone can read them; admins change them. Nothing here touches HubSpot. */
export function PipelineSettingsPanel({ canEdit, status }: { canEdit: boolean; status: PipelineStatus }) {
  const { data, isPending, error } = usePipelineSettings();
  const save = usePipelineMutation((s: PipelineSettings) => pipelineApi.saveSettings(s));
  const toast = useToast();
  const [draft, setDraft] = useState<PipelineSettings | null>(null);
  const [quarter, setQuarter] = useState('');
  useEffect(() => {
    if (data) {
      setDraft(data.settings);
      setQuarter((q) => q || data.quarter);
    }
  }, [data]);
  if (isPending) return <div className="loading">Loading…</div>;
  if (error || !data || !draft) return <div className="banner">Could not load the settings: {error?.message}</div>;

  const set = <K extends keyof PipelineSettings>(k: K, value: PipelineSettings[K]) => setDraft({ ...draft, [k]: value });
  const num = (k: 'qualifiedBant' | 'commitBant' | 'bestCaseBant' | 'unansweredTouches' | 'silentDays' | 'coverageGoal' | 'salespersonNoteMax', label: string, hint: string, step = 1) => (
    <div className="fld">
      <label htmlFor={`pr-${k}`}>{label}</label>
      <input id={`pr-${k}`} type="number" step={step} disabled={!canEdit} value={draft[k]} onChange={(e) => set(k, Number(e.target.value))} style={{ width: 110 }} />
      <div className="hint">{hint}</div>
    </div>
  );
  const target = draft.targets[quarter] ?? { total: null, owners: {}, countries: {} };
  const setTarget = (patch: Partial<typeof target>) => set('targets', { ...draft.targets, [quarter]: { ...target, ...patch } });
  const amount = (value: number | null | undefined, onChange: (n: number | null) => void, label: string) => (
    <input type="number" min={0} aria-label={label} disabled={!canEdit} value={value ?? ''} placeholder="none" onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} style={{ width: 140 }} />
  );
  const part = (map: Record<string, number>, key: string, n: number | null) => {
    const { [key]: _gone, ...rest } = map;
    return n == null ? rest : { ...rest, [key]: n };
  };
  const quarters = [...new Set([data.quarter, ...Object.keys(draft.targets), nextQuarter(data.quarter)])].sort();

  return (
    <div className="settings">
      {!canEdit && <div className="notice">Only admins can change these settings.</div>}
      <div className="card">
        <h2 className="st">Weekly schedule</h2>
        <div>
          <label><input type="checkbox" disabled={!canEdit} checked={draft.schedule} onChange={(e) => set('schedule', e.target.checked)} /> <b>Build the review every Monday at 06:00 (Asia/Bangkok)</b></label>
          <div className="d" style={{ marginTop: 6 }}>It reviews Monday to Sunday of the week before. Next run: {status.schedule.enabled ? stamp(status.schedule.next) : 'switched off'}. HubSpot was last read {stamp(status.sync.lastSuccessAt)}{status.sync.counts ? ` (${status.sync.counts.deals} deals in the pipeline, ${status.sync.counts.changed} changed, ${status.sync.counts.activitiesRead} activities read)` : ''}.</div>
        </div>
      </div>

      <div className="card">
        <h2 className="st">Stages: role and days before a deal counts as stalled</h2>
        <div className="tw" style={{ boxShadow: 'none' }}>
          <table>
            <thead><tr><th>HubSpot stage</th><th>Role in the review</th><th>Day limit</th><th /></tr></thead>
            <tbody>
              {data.stages.map((s) => {
                const rule = draft.stages[s.id] ?? { role: s.role, maxDays: s.maxDays };
                const setRule = (r: StageRule) => set('stages', { ...draft.stages, [s.id]: r });
                return (
                  <tr key={s.id}>
                    <td><b>{s.label}</b></td>
                    <td><select aria-label={`Role of ${s.label}`} disabled={!canEdit} value={rule.role} onChange={(e) => setRule({ ...rule, role: e.target.value as StageRule['role'] })}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
                    <td><input type="number" min={1} aria-label={`Day limit of ${s.label}`} disabled={!canEdit || rule.role === 'won' || rule.role === 'lost'} value={rule.maxDays ?? ''} placeholder="no limit" onChange={(e) => setRule({ ...rule, maxDays: e.target.value === '' ? null : Number(e.target.value) })} style={{ width: 110 }} /></td>
                    <td className="d">{s.id in draft.stages ? <>custom {canEdit && <button className="pr-link" onClick={() => { const { [s.id]: _gone, ...rest } = draft.stages; set('stages', rest); }}>reset</button>}</> : 'default from the stage name'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!data.stages.length && <p className="d">Stages appear after HubSpot has been read once.</p>}
      </div>

      <div className="card">
        <h2 className="st">Qualification and risk rules</h2>
        {num('qualifiedBant', 'Buyer Readiness % for "qualified"', 'Deals at or above this count as qualified pipeline.')}
        {num('commitBant', 'Buyer Readiness % needed for Commit', 'Below it, a Commit forecast is lowered.')}
        {num('bestCaseBant', 'Buyer Readiness % needed for Best Case', 'Below it, a Best Case forecast is lowered.')}
        {num('salespersonNoteMax', 'Highest Buyer Readiness score from salesperson notes alone (1–3)', 'Score 3 always needs the customer\'s own words (an email or chat from them). This caps a dimension that only our own notes support.')}
        {num('unansweredTouches', 'Unanswered outreach before "no response"', 'Emails and calls in a row without a customer reply.')}
        {num('silentDays', 'Days without customer contact before a deal is "silent"', 'Counted from the last customer email, held meeting or connected call.')}
        {num('coverageGoal', 'Pipeline coverage goal (×)', 'Open pipeline wanted per unit of target still to win.', 0.5)}
      </div>

      <div className="card">
        <h2 className="st">Sales targets <span>{data.currency} · HubSpot holds none, so they are kept here</span></h2>
        <div className="fld">
          <label htmlFor="pr-quarter">Quarter</label>
          <select id="pr-quarter" value={quarter} onChange={(e) => setQuarter(e.target.value)}>{quarters.map((q) => <option key={q} value={q}>{q}</option>)}</select>
        </div>
        <div className="fld"><label>Total</label>{amount(target.total, (n) => setTarget({ total: n }), 'Total target')}</div>
        <div className="fld"><label>By salesperson</label><div className="pr-targets">{data.owners.map((o) => <label key={o.id}><span>{o.name}</span>{amount(target.owners[o.id], (n) => setTarget({ owners: part(target.owners, o.id, n) }), `Target of ${o.name}`)}</label>)}{!data.owners.length && <span className="d">Owners appear after HubSpot has been read once.</span>}</div></div>
        <div className="fld"><label>By country</label><div className="pr-targets">{data.countries.map((c) => <label key={c}><span>{c}</span>{amount(target.countries[c], (n) => setTarget({ countries: part(target.countries, c, n) }), `Target of ${c}`)}</label>)}</div></div>
      </div>

      {canEdit && (
        <div className="row">
          <button className="b tlb" disabled={save.isPending} onClick={() => save.mutate(draft, { onSuccess: () => toast('Settings saved. They apply from the next review.'), onError: (e) => toast(e.message) })}>Save settings</button>
          <span className="d">Changes apply from the next review; regenerate last week to apply them now.</span>
        </div>
      )}
    </div>
  );
}

function nextQuarter(q: string): string {
  const [y, n] = [Number(q.slice(0, 4)), Number(q.slice(6))];
  return n === 4 ? `${y + 1}-Q1` : `${y}-Q${n + 1}`;
}
