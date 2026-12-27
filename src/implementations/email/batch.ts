import { createHash } from "node:crypto";

import { Logging } from "@antelopejs/interface-core/logging";
import type {
  BatchEmailMessage,
  BatchEmailMessageResponse,
  BatchEmailParams,
  BatchEmailResponse,
  EmailParams,
  EmailResponse,
} from "@antelopejs/interface-email";

import {
  type BrevoAddress,
  type BrevoAttachment,
  type BrevoBatchBody,
  sendBatchEmail,
} from "./client";
import {
  createApiErrorResponse,
  createBatchItemResponse,
  createBatchSendFailedResponse,
  createMissingRecipientResponse,
  createSuccessResponse,
  isHttpSuccess,
} from "./responses";
import {
  applyFilteredRecipientsToEmailParams,
  applyWhitelist,
  countRecipients,
  getFirstRecipient,
  hasRecipient,
} from "./recipients";
import {
  buildMessageVersion,
  formatScheduledAt,
  mapAttachments,
  overrideDefaults,
} from "./message";

interface BatchPreparedMessage {
  attachment: BrevoAttachment[] | undefined;
  batchId: string | undefined;
  index: number;
  params: EmailParams;
}

interface BatchProgress {
  responses: BatchEmailMessageResponse[];
  successful: number;
  failed: number;
}

interface BatchChunkResult extends BatchProgress {
  shouldStop: boolean;
}

export interface BatchState extends BatchProgress {
  pending: BatchPreparedMessage[];
}

export interface BatchScope {
  defaults: Partial<EmailParams> | undefined;
  sender: BrevoAddress;
}

const MAX_REQUEST_MESSAGES = 1000;

const MAX_REQUEST_RECIPIENTS = 2000;

const CONTENT_FIELDS = ["subject", "html", "text"] as const;

type ContentField = (typeof CONTENT_FIELDS)[number];

const OVERRIDDEN_VALUE = "(set per message)";

export function buildBatchFailureResponse(
  params: BatchEmailParams,
  error: EmailResponse,
): BatchEmailResponse {
  const responses = params.messages.map((message, index) =>
    createBatchItemResponse(
      error,
      message.batchId,
      index,
      getFirstRecipient(message.to),
    ),
  );

  return {
    success: false,
    total: params.messages.length,
    successful: 0,
    failed: responses.length,
    responses,
  };
}

function mergeBatchMessage(
  defaults: Partial<EmailParams> | undefined,
  message: BatchEmailMessage,
): EmailParams {
  return overrideDefaults(defaults, message);
}

export function createInitialBatchState(params: BatchEmailParams): BatchState {
  const state: BatchState = {
    pending: [],
    responses: [],
    successful: 0,
    failed: 0,
  };

  params.messages.forEach((message, index) => {
    const merged = mergeBatchMessage(params.defaults, message);
    if (!hasRecipient(merged.to)) {
      state.responses.push(
        createBatchItemResponse(
          createMissingRecipientResponse(),
          message.batchId,
          index,
          "",
        ),
      );
      state.failed += 1;
      return;
    }

    const filtered = applyWhitelist(merged);

    if (filtered.isEmpty) {
      Logging.Warn(
        "[brevo/email] All recipients filtered by whitelist, skipping batch message",
      );
      state.responses.push(
        createBatchItemResponse(
          createSuccessResponse(),
          message.batchId,
          index,
          getFirstRecipient(merged.to),
        ),
      );
      state.successful += 1;
      return;
    }

    state.pending.push({
      attachment: mapAttachments(merged.attachments),
      batchId: message.batchId,
      index,
      params: applyFilteredRecipientsToEmailParams(merged, filtered),
    });
  });

  return state;
}

function splitIntoChunks(
  messages: BatchPreparedMessage[],
): BatchPreparedMessage[][] {
  const chunks: BatchPreparedMessage[][] = [];
  let chunk: BatchPreparedMessage[] = [];
  let recipients = 0;

  for (const message of messages) {
    const added = countRecipients(message.params);
    if (
      chunk.length === MAX_REQUEST_MESSAGES ||
      recipients + added > MAX_REQUEST_RECIPIENTS
    ) {
      chunk = [];
      recipients = 0;
    }
    if (chunk.length === 0) {
      chunks.push(chunk);
    }
    chunk.push(message);
    recipients += added;
  }

  return chunks;
}

/**
 * Splits the messages into one chunk per Brevo request. All messages of a chunk set the same content fields
 * beyond `defaults`, so each one overrides every placeholder of {@link buildBatchBody}. They also share the same
 * attachments, because Brevo takes attachments for the whole request and not per message version.
 */
export function splitIntoRequests(
  pending: BatchPreparedMessage[],
  defaults: BatchScope["defaults"],
): BatchPreparedMessage[][] {
  const groups = new Map<string, BatchPreparedMessage[]>();

  for (const entry of pending) {
    const ownFields = CONTENT_FIELDS.filter(
      (field) => entry.params[field] && !defaults?.[field],
    );
    const key = createHash("sha256")
      .update(JSON.stringify([ownFields, entry.attachment]))
      .digest("hex");
    const group = groups.get(key);
    if (group) {
      group.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }

  return [...groups.values()].flatMap(splitIntoChunks);
}

/**
 * Builds the body for one chunk of {@link splitIntoRequests}. Brevo requires a top-level subject and content
 * before a version can set its own, so a field that `defaults` lacks holds a placeholder there.
 */
function buildBatchBody(
  chunk: BatchPreparedMessage[],
  scope: BatchScope,
): BrevoBatchBody {
  const topLevelValue = (field: ContentField): string | undefined =>
    scope.defaults?.[field] ||
    (chunk[0]?.params[field] ? OVERRIDDEN_VALUE : undefined);
  const body: BrevoBatchBody = {
    sender: scope.sender,
    messageVersions: chunk.map((entry) =>
      buildMessageVersion(entry.params, scope.defaults),
    ),
  };

  const subject = topLevelValue("subject");
  const htmlContent = topLevelValue("html");
  const textContent = topLevelValue("text");
  const scheduledAt = formatScheduledAt(scope.defaults?.schedule);

  if (subject) body.subject = subject;
  if (htmlContent) body.htmlContent = htmlContent;
  if (textContent) body.textContent = textContent;
  if (chunk[0]?.attachment) body.attachment = chunk[0].attachment;
  if (scope.defaults?.tags) body.tags = scope.defaults.tags;
  if (scheduledAt) body.scheduledAt = scheduledAt;

  return body;
}

function buildChunkSuccessProgress(
  chunk: BatchPreparedMessage[],
  messageIds: string[],
): BatchProgress {
  const responses = chunk.map((entry, index) =>
    createBatchItemResponse(
      createSuccessResponse(messageIds[index]),
      entry.batchId,
      entry.index,
      getFirstRecipient(entry.params.to),
    ),
  );

  return {
    responses,
    successful: responses.length,
    failed: 0,
  };
}

function buildChunkFailureProgress(
  chunk: BatchPreparedMessage[],
  error: EmailResponse,
): BatchProgress {
  const responses = chunk.map((entry) =>
    createBatchItemResponse(
      error,
      entry.batchId,
      entry.index,
      getFirstRecipient(entry.params.to),
    ),
  );

  return {
    responses,
    successful: 0,
    failed: responses.length,
  };
}

export async function executeBatchChunk(
  chunk: BatchPreparedMessage[],
  scope: BatchScope,
  continueOnError: boolean,
): Promise<BatchChunkResult> {
  try {
    const response = await sendBatchEmail(buildBatchBody(chunk, scope));

    if (isHttpSuccess(response.status)) {
      const messageIds = response.data?.messageIds ?? [];
      return {
        ...buildChunkSuccessProgress(chunk, messageIds),
        shouldStop: false,
      };
    }

    return {
      ...buildChunkFailureProgress(chunk, createApiErrorResponse(response)),
      shouldStop: !continueOnError,
    };
  } catch (error) {
    return {
      ...buildChunkFailureProgress(
        chunk,
        createBatchSendFailedResponse(
          error instanceof Error ? error.message : String(error),
        ),
      ),
      shouldStop: !continueOnError,
    };
  }
}

export function appendBatchProgress(
  target: BatchProgress,
  source: BatchProgress,
): void {
  target.responses.push(...source.responses);
  target.successful += source.successful;
  target.failed += source.failed;
}

export function createBatchResponse(
  total: number,
  progress: BatchProgress,
): BatchEmailResponse {
  return {
    success: progress.failed === 0,
    total,
    successful: progress.successful,
    failed: progress.failed,
    responses: [...progress.responses].sort(
      (left, right) => left.index - right.index,
    ),
  };
}
