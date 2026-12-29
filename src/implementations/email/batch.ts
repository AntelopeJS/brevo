import { createHash } from "node:crypto";

import { Logging } from "@antelopejs/interface-core/logging";
import type {
  BatchEmailMessageResponse,
  BatchEmailParams,
  BatchEmailResponse,
  EmailParams,
  EmailResponse,
} from "@antelopejs/interface-email";

import { type BrevoBatchBody, sendEmail } from "./client";
import {
  createApiErrorResponse,
  createInvalidScheduleResponse,
  createMissingRecipientResponse,
  createMissingSenderResponse,
  createSendErrorResponse,
  createSuccessResponse,
  isHttpSuccess,
} from "./responses";
import {
  applyWhitelist,
  countRecipients,
  getFirstRecipient,
  hasRecipient,
  resolveSender,
} from "./recipients";
import {
  type RequestFields,
  buildMessageVersion,
  buildRequestFields,
  hasInvalidSchedule,
  overrideDefaults,
} from "./message";

interface BatchPreparedMessage {
  batchId: string | undefined;
  index: number;
  params: EmailParams;
  requestFields: RequestFields;
}

interface BatchState {
  pending: BatchPreparedMessage[];
  responses: BatchEmailMessageResponse[];
}

const MAX_REQUEST_MESSAGES = 1000;

const MAX_REQUEST_RECIPIENTS = 2000;

const CONTENT_FIELDS = ["subject", "html", "text"] as const;

type ContentField = (typeof CONTENT_FIELDS)[number];

const OVERRIDDEN_VALUE = "(set per message)";

export function createInitialBatchState(params: BatchEmailParams): BatchState {
  const state: BatchState = {
    pending: [],
    responses: [],
  };

  params.messages.forEach((message, index) => {
    const merged = overrideDefaults<EmailParams>(params.defaults, message);
    const settle = (response: EmailResponse): void => {
      state.responses.push({
        ...response,
        batchId: message.batchId,
        index,
        recipient: getFirstRecipient(merged.to),
      });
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
      if (!filtered) {
        Logging.Warn(
          "[brevo/email] All recipients filtered by whitelist, skipping batch message",
        );
        settle(createSuccessResponse());
        return;
      }

      state.pending.push({
        batchId: message.batchId,
        index,
        params: filtered,
        requestFields: buildRequestFields(filtered, sender),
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
 * {@link RequestFields}.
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

function settleChunk(
  chunk: BatchPreparedMessage[],
  toResponse: (index: number) => EmailResponse,
): BatchEmailMessageResponse[] {
  return chunk.map((entry, index) => ({
    ...toResponse(index),
    batchId: entry.batchId,
    index: entry.index,
    recipient: getFirstRecipient(entry.params.to),
  }));
}

export async function executeBatchChunk(
  chunk: BatchPreparedMessage[],
  defaults: BatchEmailParams["defaults"],
): Promise<BatchEmailMessageResponse[]> {
  try {
    const response = await sendEmail(buildBatchBody(chunk, defaults));

    if (isHttpSuccess(response.status)) {
      const messageIds = response.data?.messageIds ?? [];
      return settleChunk(chunk, (index) =>
        createSuccessResponse(messageIds[index]),
      );
    }

    return settleChunk(chunk, () => createApiErrorResponse(response));
  } catch (error) {
    const sendError = error instanceof Error ? error : new Error(String(error));
    return settleChunk(chunk, () =>
      createSendErrorResponse("BATCH_SEND_FAILED", sendError),
    );
  }
}

export function createBatchResponse(
  total: number,
  responses: BatchEmailMessageResponse[],
): BatchEmailResponse {
  const failed = responses.filter((response) => !response.success).length;
  return {
    success: failed === 0,
    total,
    successful: responses.length - failed,
    failed,
    responses: [...responses].sort((left, right) => left.index - right.index),
  };
}
