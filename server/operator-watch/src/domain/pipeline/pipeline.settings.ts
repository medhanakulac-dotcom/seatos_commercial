import { WorkspaceError } from '../workspace/errors/workspace.errors';
import { PipelineStageInfo, STAGE_ROLES, StageRole } from './pipeline.types';

export interface StageRule {
  readonly role: StageRole;
  /** Days in the stage before the deal counts as stalled; null = no limit. */
  readonly maxDays: number | null;
}

export interface QuarterTarget {
  readonly total: number | null;
  readonly owners: Readonly<Record<string, number>>;
  readonly countries: Readonly<Record<string, number>>;
}

export interface PipelineSettings {
  /** Run the review by itself every Monday 06:00 Bangkok. */
  readonly schedule: boolean;
  /** Overrides by HubSpot stage id; other stages use the defaults inferred from their label. */
  readonly stages: Readonly<Record<string, StageRule>>;
  /** Highest Buyer Readiness score when nothing but the salesperson's own notes supports it. */
  readonly salespersonNoteMax: 1 | 2 | 3;
  readonly qualifiedBant: number;
  readonly commitBant: number;
  readonly bestCaseBant: number;
  /** Outbound touches without an answer before "no response" is a risk. */
  readonly unansweredTouches: number;
  /** Days without customer contact before a deal counts as silent. */
  readonly silentDays: number;
  /** Pipeline wanted per unit of remaining target. */
  readonly coverageGoal: number;
  /** Targets in company currency by quarter, e.g. "2027-Q1". HubSpot holds none, so they are entered here. */
  readonly targets: Readonly<Record<string, QuarterTarget>>;
}

export const DEFAULT_PIPELINE_SETTINGS: PipelineSettings = {
  schedule: true,
  stages: {},
  salespersonNoteMax: 2,
  qualifiedBant: 50,
  commitBant: 75,
  bestCaseBant: 50,
  unansweredTouches: 3,
  silentDays: 21,
  coverageGoal: 3,
  targets: {},
};

const LABEL_RULES: readonly [RegExp, StageRule][] = [
  [/lost/i, { role: 'lost', maxDays: null }],
  [/signed|\bwon\b/i, { role: 'won', maxDays: null }],
  [/not icp|disqualif/i, { role: 'excluded', maxDays: null }],
  [/hold|stuck/i, { role: 'parked', maxDays: 60 }],
  [/contract/i, { role: 'open', maxDays: 14 }],
  [/present/i, { role: 'open', maxDays: 21 }],
  [/proposal/i, { role: 'open', maxDays: 7 }],
];

export function stageRule(stage: PipelineStageInfo, settings: PipelineSettings): StageRule {
  return settings.stages[stage.id] ?? LABEL_RULES.find(([re]) => re.test(stage.label))?.[1] ?? { role: 'open', maxDays: 14 };
}

const fail = (message: string): never => {
  throw new WorkspaceError(message);
};
const record = (v: unknown, what: string): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(`${what} must be an object`));
const int = (v: unknown, what: string, min: number, max: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fail(`${what} must be a whole number from ${min} to ${max}`));
const amounts = (v: unknown, what: string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(record(v ?? {}, what))) out[k] = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : fail(`${what}: ${k} must be a positive amount`);
  return out;
};

export const withPipelineDefaults = (stored: unknown): PipelineSettings => ({ ...DEFAULT_PIPELINE_SETTINGS, ...((stored as Partial<PipelineSettings> | null) ?? {}) });

export function validatePipelineSettings(input: unknown): PipelineSettings {
  const b = { ...DEFAULT_PIPELINE_SETTINGS, ...record(input, 'settings') } as Record<string, unknown>;
  const stages: Record<string, StageRule> = {};
  for (const [id, raw] of Object.entries(record(b.stages, 'stages'))) {
    const r = record(raw, `stage ${id}`);
    if (!STAGE_ROLES.includes(r.role as StageRole)) fail(`stage ${id}: unknown role`);
    stages[id] = { role: r.role as StageRole, maxDays: r.maxDays == null ? null : int(r.maxDays, `stage ${id}: days`, 1, 3650) };
  }
  const targets: Record<string, QuarterTarget> = {};
  for (const [q, raw] of Object.entries(record(b.targets, 'targets'))) {
    if (!/^\d{4}-Q[1-4]$/.test(q)) fail(`"${q}" is not a quarter (use 2027-Q1)`);
    const t = record(raw, `target ${q}`);
    targets[q] = {
      total: t.total == null ? null : amounts({ total: t.total }, `target ${q}`).total,
      owners: amounts(t.owners, `target ${q} by salesperson`),
      countries: amounts(t.countries, `target ${q} by country`),
    };
  }
  const commitBant = int(b.commitBant, 'Buyer Readiness for Commit', 0, 100);
  const bestCaseBant = int(b.bestCaseBant, 'Buyer Readiness for Best Case', 0, 100);
  if (bestCaseBant > commitBant) fail('Buyer Readiness for Best Case cannot be higher than for Commit');
  return {
    schedule: typeof b.schedule === 'boolean' ? b.schedule : fail('schedule must be true or false'),
    stages,
    salespersonNoteMax: int(b.salespersonNoteMax, 'score limit for salesperson notes', 1, 3) as 1 | 2 | 3,
    qualifiedBant: int(b.qualifiedBant, 'Buyer Readiness for qualified', 0, 100),
    commitBant,
    bestCaseBant,
    unansweredTouches: int(b.unansweredTouches, 'unanswered touches', 1, 20),
    silentDays: int(b.silentDays, 'silent days', 1, 365),
    coverageGoal: typeof b.coverageGoal === 'number' && b.coverageGoal >= 1 && b.coverageGoal <= 20 ? b.coverageGoal : fail('coverage goal must be from 1 to 20'),
    targets,
  };
}
