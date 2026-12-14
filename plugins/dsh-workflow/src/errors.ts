/** Errors safe to report in the shared workflow interface. @module */
import { HarnessError } from '@deepseek-ai/dsh-llm'

export class WorkflowError extends HarnessError {
  constructor(readonly status: number, code: string, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/** Reject a malformed workflow request. */
export function invalid(message: string): never { throw new WorkflowError(400, 'WORKFLOW_INVALID', message) }
/** Report a missing resource. */
export function missing(): never { throw new WorkflowError(404, 'WORKFLOW_NOT_FOUND', 'Workflow resource was not found') }
/** Reject an action reserved for another member. */
export function forbidden(): never { throw new WorkflowError(403, 'WORKFLOW_FORBIDDEN', 'You cannot perform this action') }
/** Report a revision or lifecycle conflict. */
export function conflict(message: string): never { throw new WorkflowError(409, 'WORKFLOW_CONFLICT', message) }
