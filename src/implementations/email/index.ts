import { renderInlineTemplate } from "@antelopejs/interface-email";
import { Logging } from "@antelopejs/interface-core/logging";
import type {
  BatchEmailParams,
  BatchEmailResponse,
  EmailParams,
  EmailResponse,
  ProviderCapabilities,
  TemplateEmailParams,
} from "@antelopejs/interface-email";

import { type BrevoEmailBody, sendBatchEmail, sendEmail } from "./client";
import {
  PROVIDER_NAME,
  createBatchSendFailedResponse,
  createErrorResponse,
  createMissingRecipientResponse,
  createMissingSenderResponse,
  createSuccessResponse,
  mapApiResponse,
} from "./responses";
import {
  applyFilteredRecipientsToEmailParams,
  applyWhitelist,
  hasRecipient,
  resolveSender,
} from "./recipients";
import {
  type PersonalizeVersion,
  buildEmailBody,
  buildPersonalizedBody,
  buildTemplateBody,
} from "./message";
import {
  buildInlineTemplateEmailParams,
  buildPersonalization,
  isProviderTemplate,
  parseTemplateId,
} from "./template";
import {
  type BatchScope,
  type BatchState,
  appendBatchProgress,
  buildBatchFailureResponse,
  createBatchResponse,
  createInitialBatchState,
  executeBatchChunk,
  splitIntoRequests,
} from "./batch";

const PROVIDER_CAPABILITIES: ProviderCapabilities = {
  name: PROVIDER_NAME,
  features: {
    batch: true,
    templates: true,
    providerTemplates: true,
    scheduling: true,
    openTracking: false,
    clickTracking: false,
    inlineAttachments: false,
    tags: true,
    metadata: false,
    priority: false,
  },
};

async function deliver(
  body: BrevoEmailBody,
  personalize: PersonalizeVersion | undefined,
): Promise<EmailResponse> {
  return mapApiResponse(
    personalize
      ? await sendBatchEmail(buildPersonalizedBody(body, personalize))
      : await sendEmail(body),
  );
}

async function sendInlineTemplate(
  params: TemplateEmailParams,
): Promise<EmailResponse> {
  if (isProviderTemplate(params.template)) {
    return createErrorResponse(
      "INVALID_TEMPLATE",
      "Expected inline template",
      false,
    );
  }

  const rendered = renderInlineTemplate(
    params.template.content,
    params.variables ?? {},
  );
  return sendMessage(
    buildInlineTemplateEmailParams(params, params.template, rendered),
    buildPersonalization(params),
  );
}

async function sendProviderTemplate(
  params: TemplateEmailParams,
): Promise<EmailResponse> {
  if (!isProviderTemplate(params.template)) {
    return createErrorResponse(
      "INVALID_TEMPLATE",
      "Expected provider template",
      false,
    );
  }

  const sender = resolveSender(params.from);
  if (!sender) {
    return createMissingSenderResponse();
  }

  const templateId = parseTemplateId(params.template.id);
  if (templateId === null) {
    return createErrorResponse(
      "INVALID_TEMPLATE_ID",
      `Template ID must be a whole decimal number, got: ${params.template.id}`,
      false,
    );
  }

  if (!hasRecipient(params.to)) {
    return createMissingRecipientResponse();
  }

  const filtered = applyWhitelist(params);
  if (filtered.isEmpty) {
    Logging.Warn(
      "[brevo/email] All recipients filtered by whitelist, skipping template send",
    );
    return createSuccessResponse();
  }

  return deliver(
    buildTemplateBody(params, sender, templateId, filtered),
    buildPersonalization(params),
  );
}

async function sendMessage(
  params: EmailParams,
  personalize?: PersonalizeVersion,
): Promise<EmailResponse> {
  try {
    const sender = resolveSender(params.from);

    if (!sender) {
      return createMissingSenderResponse();
    }

    if (!hasRecipient(params.to)) {
      return createMissingRecipientResponse();
    }

    const filtered = applyWhitelist(params);
    if (filtered.isEmpty) {
      Logging.Warn(
        "[brevo/email] All recipients filtered by whitelist, skipping send",
      );
      return createSuccessResponse();
    }

    return await deliver(
      buildEmailBody(
        applyFilteredRecipientsToEmailParams(params, filtered),
        sender,
      ),
      personalize,
    );
  } catch (error) {
    return createErrorResponse(
      "SEND_FAILED",
      error instanceof Error ? error.message : String(error),
      true,
    );
  }
}

export function Send(params: EmailParams): Promise<EmailResponse> {
  return sendMessage(params);
}

export async function SendBatch(
  params: BatchEmailParams,
): Promise<BatchEmailResponse> {
  const sender = resolveSender(params.defaults?.from);
  if (!sender) {
    return buildBatchFailureResponse(params, createMissingSenderResponse());
  }

  let state: BatchState;
  try {
    state = createInitialBatchState(params);
  } catch (error) {
    return buildBatchFailureResponse(
      params,
      createBatchSendFailedResponse(
        error instanceof Error ? error.message : String(error),
      ),
    );
  }

  const continueOnError = params.continueOnError ?? true;
  if (!continueOnError && state.failed > 0) {
    return createBatchResponse(params.messages.length, state);
  }

  const scope: BatchScope = { defaults: params.defaults, sender };
  const chunks = splitIntoRequests(state.pending, params.defaults);

  for (const chunk of chunks) {
    const chunkResult = await executeBatchChunk(chunk, scope, continueOnError);
    appendBatchProgress(state, chunkResult);
    if (chunkResult.shouldStop) {
      break;
    }
  }

  return createBatchResponse(params.messages.length, state);
}

export async function SendTemplate(
  params: TemplateEmailParams,
): Promise<EmailResponse> {
  try {
    if (!isProviderTemplate(params.template)) {
      return await sendInlineTemplate(params);
    }

    return await sendProviderTemplate(params);
  } catch (error) {
    return createErrorResponse(
      "SEND_TEMPLATE_FAILED",
      error instanceof Error ? error.message : String(error),
      true,
    );
  }
}

export function GetCapabilities(): Promise<ProviderCapabilities> {
  return Promise.resolve(PROVIDER_CAPABILITIES);
}
