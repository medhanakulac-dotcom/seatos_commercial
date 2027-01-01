-- Pipeline Review: a read-only copy of the HubSpot Sales Pipeline, weekly reviews of it and what people did with them.
-- HubSpot stays the source of truth; nothing here is written back. Applied by migrator.ts or supabase/setup.sql.

create table pipeline_sync (
  id     smallint primary key default 1 check (id = 1),
  state  jsonb not null
);

create table pipeline_deals (
  id           text primary key,
  modified_at  timestamptz not null,
  data         jsonb not null,
  synced_at    timestamptz not null default now()
);

create table pipeline_activities (
  id           text primary key,
  modified_at  timestamptz not null,
  data         jsonb not null
);

create table pipeline_deal_activities (
  deal_id      text not null,
  activity_id  text not null,
  primary key (deal_id, activity_id)
);

-- One review per week is current; generating a week again adds a revision, and the old one stays current until the new
-- one is ready. At most one review is being built at a time.
create table pipeline_reviews (
  id            uuid primary key,
  week_start    date not null,
  revision      integer not null,
  current       boolean not null default false,
  status        text not null check (status in ('syncing', 'assessing', 'summarizing', 'ready', 'failed')),
  trigger       text not null check (trigger in ('schedule', 'manual')),
  requested_by  text not null,
  created_at    timestamptz not null default now(),
  finished_at   timestamptz,
  synced_at     timestamptz,
  error         text,
  attempts      integer not null default 0,
  lease_until   timestamptz,
  ai            boolean not null default false,
  context       jsonb,
  summary       jsonb,
  unique (week_start, revision)
);
create unique index pipeline_reviews_current on pipeline_reviews (week_start) where current;
create unique index pipeline_reviews_open on pipeline_reviews ((true)) where status in ('syncing', 'assessing', 'summarizing');

-- The weekly snapshot of every deal, and the work queue of its assessment (claimed under a lease, like agent_jobs).
create table pipeline_review_deals (
  review_id    uuid not null references pipeline_reviews(id) on delete cascade,
  deal_id      text not null,
  status       text not null check (status in ('pending', 'working', 'done', 'failed', 'skipped')),
  attempts     integer not null default 0,
  lease_until  timestamptz,
  error        text,
  facts        jsonb not null,
  assessment   jsonb,
  primary key (review_id, deal_id)
);
create index pipeline_review_deals_deal on pipeline_review_deals (deal_id);

create table pipeline_actions (
  id           text primary key,
  review_id    uuid not null references pipeline_reviews(id) on delete cascade,
  status       text not null default 'open' check (status in ('open', 'done', 'not_done')),
  status_by    text,
  status_note  text,
  updated_at   timestamptz not null default now(),
  data         jsonb not null
);
create index pipeline_actions_review on pipeline_actions (review_id);

-- One request per deal and kind of support, kept across weeks until someone resolves it.
create table pipeline_support (
  id           text primary key,
  deal_id      text not null,
  category     text not null,
  updated_at   timestamptz not null default now(),
  data         jsonb not null,
  unique (deal_id, category)
);
