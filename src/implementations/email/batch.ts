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

import { type BrevoBatchBody, sendBatchEmail } from "./client";
import {
  createApiErrorResponse,
  createBatchItemResponse,
  createMissingRecipientResponse,
  createMissingSenderResponse,
  createSendErrorResponse,
  createSuccessResponse,
  createInvalidScheduleResponse,
  isHttpSuccess,
} from "./responses";
import {
  applyFilteredRecipientsToEmailParams,
  applyWhitelist,
  countRecipients,
  getFirstRecipient,
  hasRecipient,
  resolveSender,
} from "./recipients";
import {
  buildMessageVersion,
  formatScheduledAt,
  hasInvalidSchedule,
  mapAttachments,
  overrideDefaults,
} from "./message";

/** The fields Brevo takes once per request, so messages that differ on one cannot share a request. */
type BatchRequestFields = Pick<
  BrevoBatchBody,
  "attachment" | "scheduledAt" | "sender" | "tags"
>;

interface BatchPreparedMessage {
  batchId: string | undefined;
  index: number;
  params: EmailParams;
  requestFields: BatchRequestFields;
}

interface BatchProgress {
  responses: BatchEmailMessageResponse[];
  successful: number;
  failed: number;
}

interface BatchChunkResult extends BatchProgress {
  shouldStop: boolean;
}

interface BatchState extends BatchProgress {
  pending: BatchPreparedMessage[];
}

const MAX_REQUEST_MESSAGES = 1000;

const MAX_REQUEST_RECIPIENTS = 2000;

const CONTENT_FIELDS = ["subject", "html", "text"] as const;

type ContentField = (typeof CONTENT_FIELDS)[number];

const OVERRIDDEN_VALUE = "(set per message)";

function buildRequestFields(
  params: EmailParams,
  sender: BatchRequestFields["sender"],
): BatchRequestFields {
  const fields: BatchRequestFields = { sender };
  const attachment = mapAttachments(params.attachments);
  const scheduledAt = formatScheduledAt(params.schedule);

  if (attachment) fields.attachment = attachment;
  if (params.tags) fields.tags = params.tags;
  if (scheduledAt) fields.scheduledAt = scheduledAt;

  return fields;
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
    const settle = (response: EmailResponse): void => {
      state.responses.push(
        createBatchItemResponse(
          response,
          message.batchId,
          index,
          getFirstRecipient(merged.to),
        ),
      );
      state[response.success ? "successful" : "failed"] += 1;
    };

    try {
      const sender = resolveSender(merged.from);
      if (!sender) {
        settle(createMissingSenderResponse());
        return;
      }

      if (!hasRecipient(merged.to)) {
        settle(createMissingRecipientResponse());
        return;
      }

      if (hasInvalidSchedule(merged.schedule)) {
        settle(createInvalidScheduleResponse());
        return;
      }

      const filtered = applyWhitelist(merged);
      if (filtered.isEmpty) {
        Logging.Warn(
          "[brevo/email] All recipients filtered by whitelist, skipping batch message",
        );
        settle(createSuccessResponse());
        return;
      }

      state.pending.push({
        batchId: message.batchId,
        index,
        params: applyFilteredRecipientsToEmailParams(merged, filtered),
        requestFields: buildRequestFields(merged, sender),
      });
    } catch (error) {
      settle(
        createSendErrorResponse(
          "BATCH_SEND_FAILED",
          error instanceof Error ? error : new Error(String(error)),
        ),
      );
    }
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
 * {@link BatchRequestFields}.
 */
export function splitIntoRequests(
  pending: BatchPreparedMessage[],
  defaults: BatchEmailParams["defaults"],
): BatchPreparedMessage[][] {
  const groups = new Map<string, BatchPreparedMessage[]>();

  for (const entry of pending) {
    const ownFields = CONTENT_FIELDS.filter(
      (field) => entry.params[field] && !defaults?.[field],
    );
    const key = createHash("sha256")
      .update(JSON.stringify([ownFields, entry.requestFields]))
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
  defaults: BatchEmailParams["defaults"],
): BrevoBatchBody {
  const topLevelValue = (field: ContentField): string | undefined =>
    defaults?.[field] ||
    (chunk[0]?.params[field] ? OVERRIDDEN_VALUE : undefined);
  const body: BrevoBatchBody = {
    ...chunk[0]?.requestFields,
    messageVersions: chunk.map((entry) =>
      buildMessageVersion(entry.params, defaults),
    ),
  };

  const subject = topLevelValue("subject");
  const htmlContent = topLevelValue("html");
  const textContent = topLevelValue("text");

  if (subject) body.subject = subject;
  if (htmlContent) body.htmlContent = htmlContent;
  if (textContent) body.textContent = textContent;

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
  defaults: BatchEmailParams["defaults"],
  continueOnError: boolean,
): Promise<BatchChunkResult> {
  try {
    const response = await sendBatchEmail(buildBatchBody(chunk, defaults));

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
        createSendErrorResponse(
          "BATCH_SEND_FAILED",
          error instanceof Error ? error : new Error(String(error)),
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
