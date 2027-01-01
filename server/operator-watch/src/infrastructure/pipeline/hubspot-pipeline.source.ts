import { Logger } from '@nestjs/common';
import { PipelineSource } from '../../domain/pipeline/pipeline.ports';
import { ActivityType, HistoryPoint, PipelineActivity, PipelineContact, PipelineDeal, PipelineMeta, PipelineOwner } from '../../domain/pipeline/pipeline.types';
import { plainText } from '../hubspot/hubspot-activity.source';
import { HubSpotApiError, HubSpotClient } from '../hubspot/hubspot.client';

type Props = Record<string, string | null | undefined>;
interface HsObject { id: string; properties: Props; propertiesWithHistory?: Record<string, { value: string | null; timestamp: string }[]> }
interface HsPipeline { id: string; label: string; stages: { id: string; label: string; displayOrder: number; metadata?: { probability?: string } }[] }
interface HsOwner { id: string; firstName?: string | null; lastName?: string | null; email?: string | null }
interface Associations { results: { from: { id: string }; to: { toObjectId: number | string }[] }[] }

const BATCH = 100;
/** HubSpot reads at most 50 records at a time when their history is asked for. */
const HISTORY_BATCH = 50;
/** HubSpot's search stops at this many results. */
const SEARCH_LIMIT = 10_000;
const MAX_BODY = 8000;
/** The newest activities of a deal that are read; older ones are counted as a gap. */
const MAX_PER_TYPE = 150;

const chunk = <T>(items: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));
const num = (v: string | null | undefined): number | null => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const iso = (v: string | null | undefined): string | null => {
  if (!v) return null;
  const t = new Date(/^\d+$/.test(v) ? Number(v) : v);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
};
const denied = (e: unknown): boolean => e instanceof HubSpotApiError && (e.status === 401 || e.status === 403);

/** An email without the earlier messages quoted below it: otherwise our own words come back as the customer's. */
export function withoutQuotedReply(text: string): string {
  const lines = text.split('\n');
  const cut = lines.findIndex(
    (l, i) =>
      i > 0 &&
      (/^\s*-{2,}\s*(original|forwarded) message/i.test(l) ||
        /^\s*_{10,}\s*$/.test(l) ||
        /^\s*(on|vào|pada|el|le)\b.{5,200}(wrote|viết|menulis|escribió|écrit)\s*:\s*$/i.test(`${l} ${lines[i + 1] ?? ''}`.trimEnd()) ||
        /^\s*(on|vào|pada)\b.{5,200}(wrote|viết|menulis)\s*:\s*$/i.test(l) ||
        (/^\s*(from|จาก|từ|dari)\s*:/i.test(l) && /^\s*(sent|date|to|ส่ง|วันที่|ถึง|ngày|gửi|dikirim|tanggal)\s*:?/i.test(lines[i + 1] ?? ''))),
  );
  return (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !/^\s*>/.test(l)).join('\n').trim();
}

interface Kind {
  object: string;
  type: ActivityType;
  props: string[];
  /** Words for the gap list when the token may not read it. */
  label: string;
  read: (p: Props) => Pick<PipelineActivity, 'title' | 'body' | 'direction' | 'status' | 'from' | 'to' | 'transcriptUnread'> & { at: string | null };
}
const plain = { title: null, body: null, direction: null, status: null, from: null, to: null, transcriptUnread: false } as const;
const text = (...parts: (string | null | undefined)[]) => plainText(parts.filter(Boolean).join('<br><br>'), MAX_BODY);

const KINDS: readonly Kind[] = [
  { object: 'notes', type: 'note', label: 'Notes', props: ['hs_note_body', 'hs_timestamp'], read: (p) => ({ ...plain, at: iso(p.hs_timestamp), body: text(p.hs_note_body) }) },
  {
    object: 'emails', type: 'email', label: 'Emails', props: ['hs_email_subject', 'hs_email_text', 'hs_email_html', 'hs_email_direction', 'hs_email_status', 'hs_email_from_email', 'hs_email_to_email', 'hs_timestamp'],
    read: (p) => ({
      ...plain,
      at: iso(p.hs_timestamp),
      title: plainText(p.hs_email_subject, 300),
      body: withoutQuotedReply(p.hs_email_text || plainText(p.hs_email_html, 100_000) || '').slice(0, MAX_BODY) || null,
      direction: p.hs_email_direction === 'INCOMING_EMAIL' ? 'inbound' : 'outbound',
      status: p.hs_email_status ?? null,
      from: p.hs_email_from_email ?? null,
      to: p.hs_email_to_email ?? null,
    }),
  },
  {
    object: 'calls', type: 'call', label: 'Calls', props: ['hs_call_title', 'hs_call_body', 'hs_call_summary', 'hs_call_direction', 'hs_call_disposition', 'hs_call_status', 'hs_call_has_transcript', 'hs_timestamp'],
    read: (p) => ({
      ...plain,
      at: iso(p.hs_timestamp),
      title: plainText(p.hs_call_title, 300),
      body: text(p.hs_call_body, p.hs_call_summary && `HubSpot's AI summary of the transcript: ${p.hs_call_summary}`),
      direction: p.hs_call_direction === 'INBOUND' ? 'inbound' : p.hs_call_direction ? 'outbound' : null,
      status: p.hs_call_disposition || p.hs_call_status || null,
      transcriptUnread: p.hs_call_has_transcript === 'true',
    }),
  },
  {
    object: 'meetings', type: 'meeting', label: 'Meetings', props: ['hs_meeting_title', 'hs_meeting_body', 'hs_internal_meeting_notes', 'hs_meeting_summary', 'hs_meeting_outcome', 'hs_meeting_start_time', 'hs_has_meeting_transcript', 'hs_timestamp'],
    read: (p) => ({
      ...plain,
      at: iso(p.hs_meeting_start_time) ?? iso(p.hs_timestamp),
      title: plainText(p.hs_meeting_title, 300),
      body: text(p.hs_meeting_body, p.hs_internal_meeting_notes, p.hs_meeting_summary && `HubSpot's AI summary of the transcript: ${p.hs_meeting_summary}`),
      status: p.hs_meeting_outcome ?? null,
      transcriptUnread: p.hs_has_meeting_transcript === 'true',
    }),
  },
  { object: 'tasks', type: 'task', label: 'Tasks', props: ['hs_task_subject', 'hs_task_body', 'hs_task_status', 'hs_timestamp'], read: (p) => ({ ...plain, at: iso(p.hs_timestamp), title: plainText(p.hs_task_subject, 300), body: text(p.hs_task_body), status: p.hs_task_status ?? null }) },
  {
    object: 'communications', type: 'message', label: 'Logged chats (WhatsApp, LINE, SMS)', props: ['hs_communication_body', 'hs_communication_channel_type', 'hs_timestamp'],
    read: (p) => ({ ...plain, at: iso(p.hs_timestamp), body: text(p.hs_communication_body), status: p.hs_communication_channel_type ?? null }),
  },
];

const DEAL_PROPS = [
  'dealname', 'dealstage', 'pipeline', 'amount', 'amount_in_home_currency', 'deal_currency_code', 'hubspot_owner_id', 'country', 'createdate', 'closedate', 'hs_lastmodifieddate', 'icp', 'project', 'client_segment',
  'decision_maker_name', 'hs_next_step', 'hs_arr', 'monthly_fee_amount', 'hs_deal_stage_probability', 'closed_lost_reason',
];
const HISTORY = { stage: 'dealstage', amount: 'amount', closeDate: 'closedate', owner: 'hubspot_owner_id' } as const;

/**
 * The HubSpot Sales Pipeline over the API client Operator Watch already uses. Only reads: GET requests, searches and batch
 * reads. Something the token may not read is skipped and reported as a gap; a real failure stops the sync.
 */
export class HubSpotPipelineSource implements PipelineSource {
  private readonly logger = new Logger(HubSpotPipelineSource.name);
  private contactsDenied = false;
  private known?: { meta: PipelineMeta; pipelineId: string; url: (dealId: string) => string };

  constructor(
    private readonly hubspot: HubSpotClient,
    private readonly pipelineLabel = process.env.HUBSPOT_SALES_PIPELINE?.trim() || 'Sales Pipeline',
  ) {}

  async meta(): Promise<PipelineMeta> {
    const info = await this.hubspot.get<{ portalId: number; uiDomain?: string; companyCurrency?: string }>('/account-info/v3/details');
    const { results } = await this.hubspot.get<{ results: HsPipeline[] }>('/crm/v3/pipelines/deals');
    const pipeline = results.find((p) => p.label.trim().toLowerCase() === this.pipelineLabel.toLowerCase());
    if (!pipeline) throw new Error(`HubSpot has no deal pipeline called "${this.pipelineLabel}" (set HUBSPOT_SALES_PIPELINE)`);
    const owners: PipelineOwner[] = [];
    // People who left still own old deals, so archived owners are needed for their names.
    for (const archived of ['false', 'true'])
      for (const o of await this.hubspot.listAll<HsOwner>('/crm/v3/owners', { archived }))
        if (!owners.some((x) => x.id === o.id)) owners.push({ id: o.id, name: [o.firstName, o.lastName].filter(Boolean).join(' ') || o.email || `Owner ${o.id}`, email: o.email?.toLowerCase() ?? null });
    const meta: PipelineMeta = {
      sample: false,
      pipeline: pipeline.label,
      currency: info.companyCurrency ?? 'USD',
      stages: pipeline.stages.map((s) => ({ id: s.id, label: s.label.trim(), order: s.displayOrder, probability: Number(s.metadata?.probability ?? 0) })),
      owners,
    };
    this.known = { meta, pipelineId: pipeline.id, url: (id) => `https://${info.uiDomain ?? 'app.hubspot.com'}/contacts/${info.portalId}/record/0-3/${id}` };
    return meta;
  }

  private async context() {
    if (!this.known) await this.meta();
    return this.known!;
  }

  async versions(): Promise<Map<string, string>> {
    const { pipelineId } = await this.context();
    const found = await this.hubspot.searchAll<HsObject>('/crm/v3/objects/deals/search', {
      filterGroups: [{ filters: [{ propertyName: 'pipeline', operator: 'EQ', value: pipelineId }] }],
      properties: ['hs_lastmodifieddate'],
      sorts: [{ propertyName: 'hs_object_id', direction: 'ASCENDING' }],
    });
    // A cut-off list would look like deleted deals.
    if (found.length >= SEARCH_LIMIT) throw new Error(`The pipeline holds more than ${SEARCH_LIMIT} deals, which HubSpot's search cannot list completely`);
    return new Map(found.map((d) => [d.id, iso(d.properties.hs_lastmodifieddate) ?? '']));
  }

  async deals(ids: readonly string[]): Promise<PipelineDeal[]> {
    if (!ids.length) return [];
    const { url, meta } = await this.context();
    const objects: HsObject[] = [];
    for (const part of chunk(ids, HISTORY_BATCH))
      objects.push(...(await this.hubspot.post<{ results: HsObject[] }>('/crm/v3/objects/deals/batch/read', { inputs: part.map((id) => ({ id })), properties: DEAL_PROPS, propertiesWithHistory: Object.values(HISTORY) })).results);
    const companyIds = await this.associated('deals', ids, 'companies');
    const contactIds = await this.optional(() => this.associated('deals', ids, 'contacts'), new Map<string, string[]>());
    const companies = await this.objects('companies', [...companyIds.values()].flat(), ['name']);
    const contacts = await this.optional(() => this.objects('contacts', [...contactIds.values()].flat(), ['firstname', 'lastname', 'email', 'jobtitle']), new Map<string, Props>());

    return objects.map((o): PipelineDeal => {
      const p = o.properties;
      const history = (name: string): HistoryPoint[] => (o.propertiesWithHistory?.[name] ?? []).map((h) => ({ value: h.value || null, at: iso(h.timestamp)! })).filter((h) => h.at);
      const amount = num(p.amount);
      return {
        id: o.id,
        name: p.dealname?.trim() || `Deal ${o.id}`,
        url: url(o.id),
        stageId: p.dealstage ?? '',
        amount: num(p.amount_in_home_currency) ?? (!p.deal_currency_code || p.deal_currency_code === meta.currency ? amount : null),
        amountRaw: amount,
        currency: p.deal_currency_code ?? null,
        ownerId: p.hubspot_owner_id || null,
        country: p.country || null,
        createdAt: iso(p.createdate) ?? new Date(0).toISOString(),
        closeDate: iso(p.closedate),
        modifiedAt: iso(p.hs_lastmodifieddate) ?? '',
        icp: p.icp ? (/^(icp|yes|true)$/i.test(p.icp) ? 'ICP' : 'Not ICP') : null,
        project: p.project || null,
        segment: p.client_segment || null,
        decisionMaker: p.decision_maker_name || null,
        nextStep: p.hs_next_step || null,
        arr: num(p.hs_arr),
        monthlyFeeUsd: num(p.monthly_fee_amount),
        probability: num(p.hs_deal_stage_probability),
        lostReason: p.closed_lost_reason || null,
        companies: (companyIds.get(o.id) ?? []).map((id) => ({ id, name: companies.get(id)?.name?.trim() || `Company ${id}` })),
        contacts: (contactIds.get(o.id) ?? []).map((id): PipelineContact => {
          const c = contacts.get(id) ?? {};
          return { id, name: [c.firstname, c.lastname].filter(Boolean).join(' ').trim() || c.email || `Contact ${id}`, email: c.email ?? null, title: c.jobtitle ?? null };
        }),
        history: { stage: history(HISTORY.stage), amount: history(HISTORY.amount), closeDate: history(HISTORY.closeDate), owner: history(HISTORY.owner) },
      };
    });
  }

  async activities(deals: readonly PipelineDeal[], known: ReadonlyMap<string, string>, since: string | null) {
    const gaps = new Set<string>(this.contactsDenied ? ['Contacts: the HubSpot token may not read them, so deals can look as if they had none.'] : []);
    const links = new Map<string, string[]>(deals.map((d) => [d.id, []]));
    const items: PipelineActivity[] = [];
    const attachments = new Map<string, string[]>();
    // A company's own notes belong to a deal only when it has exactly one deal here; otherwise they could be about another.
    const dealsOfCompany = new Map<string, string[]>();
    for (const d of deals) for (const c of d.companies) dealsOfCompany.set(c.id, [...(dealsOfCompany.get(c.id) ?? []), d.id]);
    const soleDeal = new Map([...dealsOfCompany].filter(([, ids]) => ids.length === 1).map(([c, ids]) => [c, ids[0]]));

    for (const kind of KINDS) {
      try {
        const perDeal = new Map<string, Set<string>>();
        const direct = new Set<string>();
        for (const [deal, ids] of await this.associated('deals', deals.map((d) => d.id), kind.object)) {
          perDeal.set(deal, new Set(ids));
          ids.forEach((id) => direct.add(id));
        }
        for (const [company, ids] of await this.associated('companies', [...soleDeal.keys()], kind.object)) {
          const deal = soleDeal.get(company)!;
          perDeal.set(deal, new Set([...(perDeal.get(deal) ?? []), ...ids.filter((id) => !direct.has(id) || perDeal.get(deal)?.has(id))]));
        }
        for (const [deal, ids] of perDeal) {
          // Ids grow over time, so the highest are the newest.
          const newest = [...ids].sort((a, b) => Number(b) - Number(a)).slice(0, MAX_PER_TYPE);
          if (newest.length < ids.size) gaps.add(`${kind.label}: some deals have more than ${MAX_PER_TYPE}; only the newest are read.`);
          links.get(deal)?.push(...newest.map((id) => `${kind.type}-${id}`));
        }

        const wanted = new Set([...perDeal.values()].flatMap((s) => [...s]));
        const edited = since && [...wanted].some((id) => known.has(`${kind.type}-${id}`)) ? await this.editedSince(kind.object, since) : new Set<string>();
        const linked = new Set([...links.values()].flat());
        const toRead = [...wanted].filter((id) => linked.has(`${kind.type}-${id}`) && (!known.has(`${kind.type}-${id}`) || edited.has(id)));
        for (const part of chunk(toRead, BATCH)) {
          const { results } = await this.hubspot.post<{ results: HsObject[] }>(`/crm/v3/objects/${kind.object}/batch/read`, {
            inputs: part.map((id) => ({ id })),
            properties: [...kind.props, 'hubspot_owner_id', 'hs_createdate', 'hs_lastmodifieddate', 'hs_attachment_ids'],
          });
          for (const o of results) {
            const p = o.properties;
            const { at, ...fields } = kind.read(p);
            const created = iso(p.hs_createdate) ?? at;
            if (!created) continue;
            const id = `${kind.type}-${o.id}`;
            attachments.set(id, (p.hs_attachment_ids ?? '').split(';').map((s) => s.trim()).filter(Boolean));
            items.push({ ...fields, id, type: kind.type, at: at ?? created, createdAt: created, modifiedAt: iso(p.hs_lastmodifieddate) ?? created, ownerId: p.hubspot_owner_id || null, attachments: [], onCompany: !direct.has(o.id) });
          }
        }
      } catch (error) {
        if (!denied(error)) throw error;
        gaps.add(`${kind.label}: the HubSpot token may not read them.`);
        this.logger.warn(`HubSpot ${kind.object} not readable with this token; skipped`);
      }
    }
    const named = await this.files([...new Set([...attachments.values()].flat())], gaps);
    return { links, gaps: [...gaps], items: items.map((a) => ({ ...a, attachments: (attachments.get(a.id) ?? []).map((id) => ({ id, name: named.get(id)?.name ?? null, url: named.get(id)?.url ?? null })) })) };
  }

  /** Engagements changed after a moment. */
  private async editedSince(object: string, since: string): Promise<Set<string>> {
    const found = await this.hubspot.searchAll<HsObject>(`/crm/v3/objects/${object}/search`, {
      filterGroups: [{ filters: [{ propertyName: 'hs_lastmodifieddate', operator: 'GTE', value: String(Date.parse(since)) }] }],
      properties: ['hs_lastmodifieddate'],
    });
    return new Set(found.map((o) => o.id));
  }

  /** Attachment names and links. The files themselves are not opened. */
  private async files(ids: readonly string[], gaps: Set<string>): Promise<Map<string, { name: string | null; url: string | null }>> {
    const out = new Map<string, { name: string | null; url: string | null }>();
    for (const id of ids) {
      try {
        const f = await this.hubspot.get<{ name?: string; extension?: string }>(`/files/v3/files/${encodeURIComponent(id)}`);
        out.set(id, { name: [f.name, f.extension].filter(Boolean).join('.') || null, url: null });
      } catch (error) {
        if (denied(error)) {
          gaps.add('Attachments: the HubSpot token may not read file names (scope "files").');
          break;
        }
        if (!(error instanceof HubSpotApiError && error.status === 404)) throw error;
      }
    }
    return out;
  }

  private async associated(from: 'deals' | 'companies', ids: readonly string[], to: string): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (const part of chunk(ids, BATCH))
      for (const row of (await this.hubspot.post<Associations>(`/crm/v4/associations/${from}/${to}/batch/read`, { inputs: part.map((id) => ({ id })) })).results)
        out.set(String(row.from.id), [...new Set(row.to.map((t) => String(t.toObjectId)))]);
    return out;
  }

  private async objects(type: string, ids: readonly string[], properties: string[]): Promise<Map<string, Props>> {
    const out = new Map<string, Props>();
    for (const part of chunk([...new Set(ids)], BATCH))
      for (const o of (await this.hubspot.post<{ results: HsObject[] }>(`/crm/v3/objects/${type}/batch/read`, { inputs: part.map((id) => ({ id })), properties })).results) out.set(o.id, o.properties);
    return out;
  }

  private async optional<T>(read: () => Promise<T>, otherwise: T): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (!denied(error)) throw error;
      this.contactsDenied = true;
      this.logger.warn('HubSpot contacts not readable with this token; skipped');
      return otherwise;
    }
  }
}
