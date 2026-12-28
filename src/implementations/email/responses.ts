import type {
  BatchEmailMessageResponse,
  EmailResponse,
} from "@antelopejs/interface-email";

import {
  type ApiResponse,
  type BrevoBatchResponse,
  type BrevoEmailResponse,
  mayHaveSent,
} from "./client";

export const PROVIDER_NAME = "brevo";

const HTTP_SUCCESS_MIN = 200;

const HTTP_SUCCESS_MAX = 299;

const HTTP_TOO_MANY_REQUESTS = 429;

const HTTP_SERVER_ERROR_MIN = 500;

const MISSING_SENDER_CODE = "MISSING_SENDER";

const MISSING_SENDER_MESSAGE =
  "No sender address provided and no default sender configured";

export function isHttpSuccess(status: number): boolean {
  return status >= HTTP_SUCCESS_MIN && status <= HTTP_SUCCESS_MAX;
}

export function createErrorResponse(
  code: string,
  message: string,
  retryable: boolean,
  field?: string,
): EmailResponse {
  return {
    success: false,
    status: "failed",
    error: { code, message, retryable, ...(field && { field }) },
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

export function createSuccessResponse(messageId?: string): EmailResponse {
  return {
    success: true,
    status: "queued",
    messageId,
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

export function createBatchItemResponse(
  base: EmailResponse,
  batchId: string | undefined,
  index: number,
  recipient: string,
): BatchEmailMessageResponse {
  return { ...base, batchId, index, recipient };
}

/** Builds the response for emails Brevo may have sent. It is not retryable, because a retry could send them twice. */
function createUnknownOutcomeResponse(reason: string): EmailResponse {
  return {
    ...createErrorResponse(
      "UNKNOWN_OUTCOME",
      `Brevo may or may not have accepted the email: ${reason}`,
      false,
    ),
    status: "unknown",
  };
}

/** Builds the response for a non-2xx Brevo API reply. */
export function createApiErrorResponse(
  response: ApiResponse<BrevoEmailResponse>,
): EmailResponse {
  const message = response.data?.message ?? `HTTP ${response.status}`;
  if (response.status >= HTTP_SERVER_ERROR_MIN) {
    return createUnknownOutcomeResponse(message);
  }

  return createErrorResponse(
    response.data?.code ?? "API_ERROR",
    message,
    response.status === HTTP_TOO_MANY_REQUESTS,
  );
}

/** Builds the response for an error thrown by a send. `code` names the send when nothing reached Brevo. */
export function createSendErrorResponse(
  code: string,
  error: Error,
): EmailResponse {
  return mayHaveSent(error)
    ? createUnknownOutcomeResponse(error.message)
    : createErrorResponse(code, error.message, true);
}

/** Maps one Brevo reply. A request that sends several emails reports the ID of the first one. */
export function mapApiResponse(
  response: ApiResponse<BrevoBatchResponse>,
): EmailResponse {
  if (isHttpSuccess(response.status)) {
    return createSuccessResponse(
      response.data?.messageId ?? response.data?.messageIds?.[0],
    );
  }

  return createApiErrorResponse(response);
}

export function createMissingRecipientResponse(): EmailResponse {
  return createErrorResponse(
    "MISSING_RECIPIENT",
    "No recipient address provided in `to`",
    false,
  );
}

export function createInvalidScheduleResponse(): EmailResponse {
  return createErrorResponse(
    "INVALID_SCHEDULE",
    "`schedule.sendAt` is not a valid date",
    false,
    "schedule.sendAt",
  );
}

export function createMissingSenderResponse(): EmailResponse {
  return createErrorResponse(
    MISSING_SENDER_CODE,
    MISSING_SENDER_MESSAGE,
    false,
  );
}
