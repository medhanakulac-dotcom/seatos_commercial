import type { Bucket, Claim, Evidence, Forecast, Momentum, Origin, Severity } from '../../api/pipeline';

export const LABEL = {
  momentum: { accelerating: 'Accelerating', progressing: 'Progressing', stagnant: 'Stagnant', regressing: 'Regressing', inactive: 'Inactive' } satisfies Record<Momentum, string>,
  forecast: { commit: 'Commit', best_case: 'Best Case', pipeline: 'Pipeline', at_risk: 'At Risk', unqualified: 'Unqualified' } satisfies Record<Forecast, string>,
  bucket: { must_close: 'Must Close', must_advance: 'Must Advance', must_qualify: 'Must Qualify', must_recover: 'Must Recover', must_disqualify: 'Must Disqualify', must_create: 'Must Create' } satisfies Record<Bucket, string>,
  origin: { customer: 'Customer confirmed', salesperson: 'Salesperson reported', inference: 'AI inference' } satisfies Record<Origin, string>,
  move: { new: 'New', forward: 'Moved forward', backward: 'Moved backward', parked: 'Put on hold', won: 'Closed Won', lost: 'Closed Lost', disqualified: 'Disqualified', none: 'No stage change' },
  support: { executive: 'Executive involvement', commercial: 'Commercial negotiation', pricing: 'Pricing approval', product: 'Product development', technical: 'Technical support', integration: 'API integration', legal: 'Legal / contract', partnership: 'Partnership', customer_success: 'Customer success' } as Record<string, string>,
  bant: { budget: 'Budget', authority: 'Authority', need: 'Need', timeline: 'Timeline' },
  bantScore: ['Unknown', 'Identified, unconfirmed', 'Partially confirmed', 'Confirmed with evidence'],
};
export const riskLabel = (c: string) => c.replace(/_/g, ' ').replace(/\bcrm\b/, 'CRM').replace(/^./, (x) => x.toUpperCase());

type Tone = 'ok' | 'warn' | 'bad' | 'mute' | 'ai';
const TONE: Record<Tone, React.CSSProperties> = {
  ok: { background: 'var(--okbg)', color: 'var(--ok)' },
  warn: { background: 'var(--amber-bg)', color: 'var(--amber)' },
  bad: { background: 'var(--pink)', color: 'var(--red)' },
  mute: {},
  ai: { background: 'var(--purplebg)', color: 'var(--purple)' },
};
export const Tag = ({ tone = 'mute', children, title }: { tone?: Tone; children: React.ReactNode; title?: string }) => (
  <span className="tg" style={TONE[tone]} title={title}>{children}</span>
);

const SEVERITY_TONE: Record<Severity, Tone> = { critical: 'bad', high: 'bad', medium: 'warn', low: 'mute' };
export const RiskTag = ({ level }: { level: Severity }) => <Tag tone={SEVERITY_TONE[level]}>{level === 'critical' ? '‼ Critical' : level === 'high' ? '▲ High' : level === 'medium' ? '● Medium' : '○ Low'}</Tag>;
const MOMENTUM_TONE: Record<Momentum, Tone> = { accelerating: 'ok', progressing: 'ok', stagnant: 'warn', regressing: 'bad', inactive: 'bad' };
const MOMENTUM_MARK: Record<Momentum, string> = { accelerating: '⇈', progressing: '↑', stagnant: '→', regressing: '↓', inactive: '✕' };
export const MomentumTag = ({ value }: { value: Momentum | null | undefined }) => (value ? <Tag tone={MOMENTUM_TONE[value]}>{MOMENTUM_MARK[value]} {LABEL.momentum[value]}</Tag> : <Tag>Not assessed</Tag>);
const FORECAST_TONE: Record<Forecast, Tone> = { commit: 'ok', best_case: 'ok', pipeline: 'mute', at_risk: 'bad', unqualified: 'warn' };
export const ForecastTag = ({ value }: { value: Forecast | null | undefined }) => (value ? <Tag tone={FORECAST_TONE[value]}>{LABEL.forecast[value]}</Tag> : <Tag>Not assessed</Tag>);
const ORIGIN_TONE: Record<Origin, Tone> = { customer: 'ok', salesperson: 'warn', inference: 'ai' };
export const OriginTag = ({ origin }: { origin: Origin }) => <Tag tone={ORIGIN_TONE[origin]}>{LABEL.origin[origin]}</Tag>;

export const moneyOf = (currency: string) => {
  const sign = currency === 'USD' ? '$' : `${currency} `;
  return (n: number | null | undefined, missing = '—') => (n == null ? missing : `${sign}${Math.round(n).toLocaleString('en-US')}`);
};
export const compact = (currency: string) => {
  const sign = currency === 'USD' ? '$' : `${currency} `;
  return (n: number) => `${sign}${n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : Math.round(n).toLocaleString('en-US')}`;
};
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric' });
const STAMP = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
export const day = (v: string | null | undefined, missing = '—') => (v ? DAY.format(new Date(v.length === 10 ? `${v}T12:00:00+07:00` : v)) : missing);
export const stamp = (v: string | null | undefined) => (v ? `${STAMP.format(new Date(v))} (Bangkok)` : 'never');
export const weekLabel = (start: string) => `${day(start).replace(/ \d{4}$/, '')} – ${day(new Date(Date.parse(`${start}T12:00:00+07:00`) + 6 * 864e5).toISOString())}`;

/** Buyer Readiness as four labelled steps (0–3). The number is always printed, so it never rests on colour. */
export function BantDots({ scores }: { scores: Record<string, { score: number } | number> }) {
  return (
    <span className="pr-bant" aria-label="Buyer Readiness scores">
      {(['budget', 'authority', 'need', 'timeline'] as const).map((k) => {
        const raw = scores[k];
        const s = typeof raw === 'number' ? raw : raw.score;
        return <span key={k} className={`s${s}`} title={`${LABEL.bant[k]}: ${s}/3 · ${LABEL.bantScore[s]}`}>{k[0].toUpperCase()}{s}</span>;
      })}
    </span>
  );
}

/** One horizontal bar with its value printed beside it. */
export function Bar({ label, value, max, text, onClick, note }: { label: React.ReactNode; value: number; max: number; text: string; onClick?: () => void; note?: string }) {
  return (
    <div className={`pr-bar ${onClick ? 'click' : ''}`} onClick={onClick} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={(e) => onClick && e.key === 'Enter' && onClick()} title={note}>
      <span className="l">{label}</span>
      <span className="tr"><i style={{ width: `${max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0}%` }} /></span>
      <span className="v">{text}</span>
    </div>
  );
}

export function Sources({ sources, onOpen }: { sources: Evidence[]; onOpen?: (id: string) => void }) {
  if (!sources.length) return null;
  return (
    <span className="pr-src">
      {sources.map((s) =>
        s.type === 'property' ? (
          <a key={s.id} href={s.url} target="_blank" rel="noreferrer" title="Open the deal in HubSpot">{s.title} ↗</a>
        ) : (
          <button key={s.id} type="button" onClick={() => onOpen?.(s.id)} title="Show this source below">{s.title}{s.at ? ` · ${day(s.at).replace(/ \d{4}$/, '')}` : ''}</button>
        ),
      )}
    </span>
  );
}

export function ClaimList({ claims, onOpen, empty }: { claims: Claim[]; onOpen?: (id: string) => void; empty: string }) {
  if (!claims.length) return <p className="d">{empty}</p>;
  return (
    <ul className="pr-claims">
      {claims.map((c, i) => (
        <li key={i}>
          <OriginTag origin={c.origin} /> {c.text}
          {c.quote && <blockquote>“{c.quote}”</blockquote>}
          <Sources sources={c.sources} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

export const HubSpotLink = ({ url, children = 'Open in HubSpot' }: { url: string; children?: React.ReactNode }) => (
  <a className="pr-hs" href={url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{children} ↗</a>
);

export const Empty = ({ children }: { children: React.ReactNode }) => <div className="card d" style={{ textAlign: 'center', padding: 32 }}>{children}</div>;
