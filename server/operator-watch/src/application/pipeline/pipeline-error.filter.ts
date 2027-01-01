import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import { WorkspaceError } from '../../domain/workspace/errors/workspace.errors';
import { ReviewNotFoundError } from './pipeline-view.service';

interface ReplyLike { status(code: number): ReplyLike; send(body: unknown): void }

@Catch(WorkspaceError)
export class PipelineErrorFilter implements ExceptionFilter {
  catch(error: WorkspaceError, host: ArgumentsHost): void {
    const status = error instanceof ReviewNotFoundError ? HttpStatus.NOT_FOUND : HttpStatus.BAD_REQUEST;
    host.switchToHttp().getResponse<ReplyLike>().status(status).send({ statusCode: status, message: error.message });
  }
}
