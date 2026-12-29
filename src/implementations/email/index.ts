import { renderInlineTemplate } from "@antelopejs/interface-email";
import { Logging } from "@antelopejs/interface-core/logging";
import type {
  BatchEmailParams,
  BatchEmailResponse,
  EmailParams,
  EmailResponse,
  InlineTemplate,
  ProviderCapabilities,
  ProviderTemplate,
  TemplateEmailParams,
} from "@antelopejs/interface-email";

import { type BrevoEmailBody, sendEmail } from "./client";
import {
  PROVIDER_NAME,
  createErrorResponse,
  createInvalidScheduleResponse,
  createMissingRecipientResponse,
  createMissingSenderResponse,
  createSendErrorResponse,
  createSuccessResponse,
  mapApiResponse,
} from "./responses";
import { applyWhitelist, hasRecipient, resolveSender } from "./recipients";
import {
  type PersonalizeVersion,
  buildEmailBody,
  buildPersonalizedBody,
  buildTemplateBody,
  hasInvalidSchedule,
} from "./message";
import {
  buildPersonalization,
  isProviderTemplate,
  parseTemplateId,
} from "./template";
import {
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
    await sendEmail(
      personalize ? buildPersonalizedBody(body, personalize) : body,
    ),
  );
}

async function sendInlineTemplate(
  params: TemplateEmailParams,
  template: InlineTemplate,
): Promise<EmailResponse> {
  const rendered = renderInlineTemplate(
    template.content,
    params.variables ?? {},
  );
  return sendMessage(
    {
      ...params,
      subject: params.subject ?? "",
      ...(template.type === "html" ? { html: rendered } : { text: rendered }),
    },
    buildPersonalization(params),
  );
}

async function sendProviderTemplate(
  params: TemplateEmailParams,
  template: ProviderTemplate,
): Promise<EmailResponse> {
  const sender = resolveSender(params.from);
  if (!sender) {
    return createMissingSenderResponse();
  }

  const templateId = parseTemplateId(template.id);
  if (templateId === null) {
    return createErrorResponse(
      "INVALID_TEMPLATE_ID",
      `Template ID must be a whole decimal number, got: ${template.id}`,
      false,
    );
  }

  if (!hasRecipient(params.to)) {
    return createMissingRecipientResponse();
  }

  if (hasInvalidSchedule(params.schedule)) {
    return createInvalidScheduleResponse();
  }

  const filtered = applyWhitelist(params);
  if (!filtered) {
    Logging.Warn(
      "[brevo/email] All recipients filtered by whitelist, skipping template send",
    );
    return createSuccessResponse();
  }

  return deliver(
    buildTemplateBody(filtered, sender, templateId),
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

    if (hasInvalidSchedule(params.schedule)) {
      return createInvalidScheduleResponse();
    }

    const filtered = applyWhitelist(params);
    if (!filtered) {
      Logging.Warn(
        "[brevo/email] All recipients filtered by whitelist, skipping send",
      );
      return createSuccessResponse();
    }

    return await deliver(buildEmailBody(filtered, sender), personalize);
  } catch (error) {
    return createSendErrorResponse(
      "SEND_FAILED",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

export function Send(params: EmailParams): Promise<EmailResponse> {
  return sendMessage(params);
}

export async function SendBatch(
  params: BatchEmailParams,
): Promise<BatchEmailResponse> {
  const { pending, responses } = createInitialBatchState(params);
  const continueOnError = params.continueOnError ?? true;

  for (const chunk of splitIntoRequests(pending, params.defaults)) {
    if (!continueOnError && responses.some((response) => !response.success)) {
      break;
    }
    responses.push(...(await executeBatchChunk(chunk, params.defaults)));
  }

  return createBatchResponse(params.messages.length, responses);
}

export async function SendTemplate(
  params: TemplateEmailParams,
): Promise<EmailResponse> {
  try {
    if (!isProviderTemplate(params.template)) {
      return await sendInlineTemplate(params, params.template);
    }

    return await sendProviderTemplate(params, params.template);
  } catch (error) {
    return createSendErrorResponse(
      "SEND_TEMPLATE_FAILED",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

export function GetCapabilities(): Promise<ProviderCapabilities> {
  return Promise.resolve(PROVIDER_CAPABILITIES);
}
