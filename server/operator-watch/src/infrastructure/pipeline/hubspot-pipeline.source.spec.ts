import { HubSpotApiError, HubSpotClient } from '../hubspot/hubspot.client';
import { HubSpotPipelineSource } from './hubspot-pipeline.source';

/** A HubSpot stand-in. `denied` object types answer 403, as a token without that scope would. */
function fakeHubSpot(denied: string[] = []) {
  const calls: { method: string; path: string; body?: any }[] = [];
  const assoc: Record<string, Record<string, string[]>> = {
    'deals/companies': { '1': ['c1'], '2': ['c1'], '3': ['c3'] },
    'deals/contacts': { '1': ['p1'] },
    'deals/notes': { '1': ['10'] },
    'deals/emails': { '1': ['20', '21'] },
    'deals/meetings': { '3': ['30'] },
    'companies/notes': { c1: ['11'], c3: ['12'] }, // c1 has two deals here, so its note belongs to neither
  };
  const objects: Record<string, Record<string, Record<string, string | null>>> = {
    companies: { c1: { name: 'Andaman Ferry' }, c3: { name: 'Mekong Express' } },
    contacts: { p1: { firstname: 'Preecha', lastname: 'S', email: 'p@andaman.example', jobtitle: 'MD' } },
    notes: {
      '10': { hs_note_body: '<p>Budget <b>approved</b></p>', hs_timestamp: '2027-01-05T03:00:00Z', hs_createdate: '2027-01-05T03:00:00Z', hs_lastmodifieddate: '2027-01-05T03:00:00Z', hs_attachment_ids: '900' },
      '12': { hs_note_body: 'Company note', hs_timestamp: '2027-01-06T03:00:00Z', hs_createdate: '2027-01-06T03:00:00Z', hs_lastmodifieddate: '2027-01-06T03:00:00Z' },
    },
    emails: {
      '20': { hs_email_subject: 'Re: Proposal', hs_email_text: 'Yes, approved.\n\nOn Mon, 4 Jan 2027, Mali wrote:\n> please confirm', hs_email_direction: 'INCOMING_EMAIL', hs_email_from_email: 'p@andaman.example', hs_timestamp: '2027-01-06T03:00:00Z', hs_createdate: '2027-01-06T03:00:00Z', hs_lastmodifieddate: '2027-01-06T03:00:00Z' },
      '21': { hs_email_subject: 'Proposal', hs_email_text: 'Please confirm', hs_email_direction: 'EMAIL', hs_timestamp: '2027-01-04T03:00:00Z', hs_createdate: '2027-01-04T03:00:00Z', hs_lastmodifieddate: '2027-01-04T03:00:00Z' },
    },
    meetings: { '30': { hs_meeting_title: 'Demo', hs_meeting_body: 'Showed agents module', hs_meeting_outcome: 'COMPLETED', hs_meeting_start_time: '2027-01-07T03:00:00Z', hs_createdate: '2027-01-02T03:00:00Z', hs_lastmodifieddate: '2027-01-07T04:00:00Z', hs_has_meeting_transcript: 'false' } },
  };
  const deal = (id: string, stage: string, extra: Record<string, string | null> = {}) => ({
    id,
    properties: { dealname: `Deal ${id}`, dealstage: stage, amount: '1000', amount_in_home_currency: '1000', deal_currency_code: 'USD', hubspot_owner_id: '7', createdate: '2026-12-01T00:00:00Z', hs_lastmodifieddate: `2027-01-0${id}T00:00:00Z`, ...extra },
    propertiesWithHistory: { dealstage: [{ value: stage, timestamp: '2027-01-05T00:00:00Z' }, { value: 's1', timestamp: '2026-12-01T00:00:00Z' }], amount: [], closedate: [], hubspot_owner_id: [] },
  });
  const deals: Record<string, ReturnType<typeof deal>> = { '1': deal('1', 's2', { project: 'Enterprise Project H2 2026', icp: 'Yes' }), '2': deal('2', 's1'), '3': deal('3', 's1', { amount_in_home_currency: null, deal_currency_code: 'THB' }) };
  const client = {
    get: async (path: string) => {
      calls.push({ method: 'GET', path });
      if (path === '/account-info/v3/details') return { portalId: 123, uiDomain: 'app-na2.hubspot.com', companyCurrency: 'USD' };
      if (path === '/crm/v3/pipelines/deals') return { results: [{ id: 'other', label: 'Client Pipeline', stages: [] }, { id: 'pl', label: 'Sales Pipeline', stages: [{ id: 's1', label: 'Contact Made ', displayOrder: 0, metadata: { probability: '0.2' } }, { id: 's2', label: 'Contract Sent', displayOrder: 1, metadata: { probability: '0.9' } }] }] };
      if (path.startsWith('/files/v3/files/')) {
        if (denied.includes('files')) throw new HubSpotApiError(403, 'missing scope');
        return { name: 'proposal', extension: 'pdf' };
      }
      throw new Error(`unexpected GET ${path}`);
    },
    listAll: async () => [{ id: '7', firstName: 'Mali', lastName: 'K', email: 'Mali@seatos.com' }],
    searchAll: async (path: string, body: any) => {
      calls.push({ method: 'SEARCH', path, body });
      if (path.includes('/deals/')) return Object.values(deals).map((d) => ({ id: d.id, properties: { hs_lastmodifieddate: d.properties.hs_lastmodifieddate } }));
      return path.includes('/emails/') ? [{ id: '20', properties: {} }] : [];
    },
    post: async (path: string, body: any) => {
      calls.push({ method: 'POST', path, body });
      const a = path.match(/^\/crm\/v4\/associations\/(\w+)\/(\w+)\/batch\/read$/);
      if (a) {
        if (denied.includes(a[2])) throw new HubSpotApiError(403, 'missing scope');
        const table = assoc[`${a[1]}/${a[2]}`] ?? {};
        return { results: body.inputs.filter((i: { id: string }) => table[i.id]).map((i: { id: string }) => ({ from: { id: i.id }, to: table[i.id].map((t) => ({ toObjectId: t })) })) };
      }
      const o = path.match(/^\/crm\/v3\/objects\/(\w+)\/batch\/read$/)![1];
      if (o === 'deals') return { results: body.inputs.map((i: { id: string }) => deals[i.id]) };
      return { results: body.inputs.filter((i: { id: string }) => objects[o]?.[i.id]).map((i: { id: string }) => ({ id: i.id, properties: objects[o][i.id] })) };
    },
  } as unknown as HubSpotClient;
  return { client, calls };
}

describe('HubSpotPipelineSource', () => {
  it('finds the Sales Pipeline by name and reads deals with their history', async () => {
    const { client, calls } = fakeHubSpot();
    const source = new HubSpotPipelineSource(client, 'sales pipeline');
    const meta = await source.meta();
    expect(meta).toMatchObject({ sample: false, pipeline: 'Sales Pipeline', currency: 'USD', owners: [{ id: '7', name: 'Mali K', email: 'mali@seatos.com' }] });
    expect(meta.stages).toEqual([{ id: 's1', label: 'Contact Made', order: 0, probability: 0.2 }, { id: 's2', label: 'Contract Sent', order: 1, probability: 0.9 }]);
    expect([...(await source.versions()).keys()]).toEqual(['1', '2', '3']);
    expect(calls.find((c) => c.method === 'SEARCH')!.body.filterGroups[0].filters[0]).toEqual({ propertyName: 'pipeline', operator: 'EQ', value: 'pl' });

    const [one, , three] = await source.deals(['1', '2', '3']);
    expect(one).toMatchObject({ name: 'Deal 1', url: 'https://app-na2.hubspot.com/contacts/123/record/0-3/1', stageId: 's2', amount: 1000, icp: 'ICP', project: 'Enterprise Project H2 2026', companies: [{ id: 'c1', name: 'Andaman Ferry' }], contacts: [{ name: 'Preecha S', title: 'MD' }] });
    expect(one.history.stage).toHaveLength(2);
    // An amount in another currency that HubSpot did not convert is not passed off as company currency.
    expect(three).toMatchObject({ amount: null, amountRaw: 1000, currency: 'THB' });
    await expect(new HubSpotPipelineSource(client, 'Nope').meta()).rejects.toThrow(/no deal pipeline called "Nope"/);
  });

  it('reads activity content, strips quoted replies, and only re-reads what changed', async () => {
    const { client, calls } = fakeHubSpot();
    const source = new HubSpotPipelineSource(client);
    const deals = await source.deals(['1', '2', '3']);
    const first = await source.activities(deals, new Map(), null);
    expect(first.links.get('1')!.sort()).toEqual(['email-20', 'email-21', 'note-10']);
    expect(first.links.get('2')).toEqual([]);
    expect(first.links.get('3')!.sort()).toEqual(['meeting-30', 'note-12']); // the company's note counts: it has one deal
    const byId = new Map(first.items.map((a) => [a.id, a]));
    expect(byId.get('email-20')).toMatchObject({ direction: 'inbound', body: 'Yes, approved.', from: 'p@andaman.example', title: 'Re: Proposal' });
    expect(byId.get('email-21')).toMatchObject({ direction: 'outbound' });
    expect(byId.get('note-10')).toMatchObject({ body: 'Budget approved', attachments: [{ id: '900', name: 'proposal.pdf' }] });
    expect(byId.get('note-12')).toMatchObject({ onCompany: true });
    expect(byId.get('meeting-30')).toMatchObject({ at: '2027-01-07T03:00:00.000Z', status: 'COMPLETED', transcriptUnread: false });
    expect(first.gaps).toEqual([]);

    const known = new Map(first.items.map((a) => [a.id, a.modifiedAt]));
    const second = await source.activities(deals, known, '2027-01-08T00:00:00Z');
    expect(second.items.map((a) => a.id)).toEqual(['email-20']); // the one HubSpot reports as edited since
    expect(calls.every((c) => c.method !== 'PATCH' && c.method !== 'PUT' && c.method !== 'DELETE')).toBe(true);
    expect(calls.filter((c) => c.method === 'POST').every((c) => /\/batch\/read$/.test(c.path))).toBe(true);
  });

  it('reports what the token may not read instead of failing or guessing', async () => {
    const { client } = fakeHubSpot(['emails', 'contacts', 'files', 'communications']);
    const source = new HubSpotPipelineSource(client);
    const deals = await source.deals(['1']);
    expect(deals[0].contacts).toEqual([]);
    const { items, gaps } = await source.activities(deals, new Map(), null);
    expect(items.map((a) => a.id)).toEqual(['note-10']);
    expect(gaps.join(' ')).toMatch(/Emails: the HubSpot token may not read them/);
    expect(gaps.join(' ')).toMatch(/Contacts/);
    expect(gaps.join(' ')).toMatch(/Attachments/);
    expect(gaps.join(' ')).toMatch(/Logged chats/);
  });
});
