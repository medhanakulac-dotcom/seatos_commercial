import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, ServiceUnavailableException, UseFilters, UseGuards } from '@nestjs/common';
import { AuthenticatedUser, RbacGuard, RequirePermission, SessionGuard } from '../../auth/guards';
import { DealFilter } from '../../domain/pipeline/metrics';
import { SEVERITIES, Severity } from '../../domain/pipeline/pipeline.types';
import { PipelineReviewService } from '../../domain/pipeline/review.service';
import { ClaudeLike } from '../../infrastructure/claude/claude.client';
import { CLAUDE } from '../../infrastructure/claude/claude.tokens';
import { askPipeline } from '../../infrastructure/pipeline/claude-pipeline';
import { background } from '../../infrastructure/runtime/background';
import { JsonRequestGuard } from '../workspace/dto/requests/workspace.validation';
import { PipelineErrorFilter } from './pipeline-error.filter';
import { PipelineViewService } from './pipeline-view.service';

interface AuthedRequest { user?: AuthenticatedUser }

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_QUESTION = 4000;
const MAX_TURNS = 20;

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
function number(v: unknown, name: string): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${name} must be a number`);
  return n;
}
function day(v: unknown, name: string): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (typeof v !== 'string' || !DAY.test(v)) throw new BadRequestException(`${name} must be YYYY-MM-DD`);
  return v;
}
function filterOf(q: Record<string, unknown>): DealFilter {
  if (q.risk !== undefined && q.risk !== '' && !SEVERITIES.includes(q.risk as Severity)) throw new BadRequestException('risk must be low, medium, high or critical');
  return {
    country: text(q.country, 80), owner: text(q.owner, 40), stage: text(q.stage, 40), icp: text(q.icp, 20), risk: (q.risk || undefined) as Severity | undefined,
    minValue: number(q.minValue, 'minValue'), maxValue: number(q.maxValue, 'maxValue'), minBant: number(q.minBant, 'minBant'), maxBant: number(q.maxBant, 'maxBant'),
    closeFrom: day(q.closeFrom, 'closeFrom'), closeTo: day(q.closeTo, 'closeTo'),
  };
}
function statusBody<T extends string>(body: unknown, allowed: readonly T[]): { status: T; note: string | null } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!allowed.includes(b.status as T)) throw new BadRequestException(`status must be one of: ${allowed.join(', ')}`);
  if (b.note != null && typeof b.note !== 'string') throw new BadRequestException('note must be text');
  return { status: b.status as T, note: text(b.note, 1000) ?? null };
}

/**
 * Pipeline Review: the weekly review of the HubSpot sales pipeline. Reading needs `workspace:read`; starting a review
 * and marking actions needs `workspace:review`; thresholds and targets need `admin:settings`. Nothing writes to HubSpot.
 */
@Controller('pipeline')
@UseGuards(SessionGuard, RbacGuard, JsonRequestGuard)
@RequirePermission('workspace:read')
@UseFilters(PipelineErrorFilter)
export class PipelineController {
  constructor(
    private readonly reviews: PipelineReviewService,
    private readonly views: PipelineViewService,
    @Inject(CLAUDE) private readonly claude: ClaudeLike | null,
  ) {}

  @Get('status')
  status() {
    return this.views.status();
  }

  /** `{ weekStart? }` — a finished week's Monday; default the last finished week. Replaces that week's review when done. */
  @Post('reviews')
  @HttpCode(202)
  @RequirePermission('workspace:review')
  async start(@Body() body: unknown, @Req() req: AuthedRequest) {
    const weekStart = day(((body ?? {}) as Record<string, unknown>).weekStart, 'weekStart');
    const review = await this.reviews.start('manual', req.user?.email ?? 'unknown', weekStart);
    background('Pipeline review', this.reviews.advance(240_000));
    return { id: review.id, weekStart: review.weekStart, status: review.status };
  }

  /** Continues the open review. The page calls this while it waits, so a review also finishes without the scheduler. */
  @Post('reviews/advance')
  @HttpCode(200)
  @RequirePermission('workspace:review')
  advance() {
    return this.reviews.advance(40_000);
  }

  @Get('reviews/:id')
  view(@Param('id') id: string, @Query() query: Record<string, unknown>) {
    return this.views.view(id, filterOf(query));
  }

  @Get('reviews/:id/deals/:dealId')
  deal(@Param('id') id: string, @Param('dealId') dealId: string) {
    return this.views.deal(id, dealId);
  }

  @Put('actions/:id')
  @RequirePermission('workspace:review')
  setAction(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const { status, note } = statusBody(body, ['open', 'done', 'not_done'] as const);
    return this.views.setAction(id, status, note, req.user?.email ?? 'unknown');
  }

  @Put('support/:id')
  @RequirePermission('workspace:review')
  setSupport(@Param('id') id: string, @Body() body: unknown, @Req() req: AuthedRequest) {
    const { status, note } = statusBody(body, ['open', 'in_progress', 'resolved'] as const);
    return this.views.setSupport(id, status, note, req.user?.email ?? 'unknown');
  }

  @Get('settings')
  settings() {
    return this.views.settingsView();
  }

  @Put('settings')
  @RequirePermission('admin:settings')
  async saveSettings(@Body() body: unknown, @Req() req: AuthedRequest) {
    await this.reviews.saveSettings(body, req.user?.email ?? 'unknown');
    return this.views.settingsView();
  }

  /** `{ messages: [{ role, content }] }` — the conversation so far, ending with the question. */
  @Post('ask')
  @HttpCode(200)
  async ask(@Body() body: unknown) {
    if (!this.claude) throw new ServiceUnavailableException('The assistant needs ANTHROPIC_API_KEY to be set on the server');
    const raw = ((body ?? {}) as Record<string, unknown>).messages;
    if (!Array.isArray(raw) || !raw.length || raw.length > MAX_TURNS) throw new BadRequestException(`messages must hold 1 to ${MAX_TURNS} turns`);
    const messages = raw.map((m: { role?: unknown; content?: unknown }) => {
      if ((m?.role !== 'user' && m?.role !== 'assistant') || typeof m.content !== 'string' || !m.content.trim() || m.content.length > MAX_QUESTION * 4) throw new BadRequestException('each message needs a role (user or assistant) and text');
      return { role: m.role, content: m.content } as { role: 'user' | 'assistant'; content: string };
    });
    const last = messages.at(-1)!;
    if (last.role !== 'user' || last.content.length > MAX_QUESTION) throw new BadRequestException(`the last message must be a question of at most ${MAX_QUESTION} characters`);
    return { answer: await askPipeline(this.claude, this.views.lookup(), messages) };
  }
}
