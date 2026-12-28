import { renderInlineTemplate } from "@antelopejs/interface-email";
import type {
  EmailParams,
  InlineTemplate,
  ProviderTemplate,
  TemplateEmailParams,
} from "@antelopejs/interface-email";

import { type PersonalizeVersion, overrideDefaults } from "./message";

export function isProviderTemplate(
  template: ProviderTemplate | InlineTemplate,
): template is ProviderTemplate {
  return (
    "id" in template && (template.id !== undefined || !("content" in template))
  );
}

export function buildInlineTemplateEmailParams(
  params: TemplateEmailParams,
  template: InlineTemplate,
  renderedContent: string,
): EmailParams {
  const emailParams: EmailParams = {
    to: params.to,
    subject: params.subject ?? "",
    from: params.from,
    replyTo: params.replyTo,
    cc: params.cc,
    bcc: params.bcc,
    attachments: params.attachments,
    priority: params.priority,
    tags: params.tags,
    metadata: params.metadata,
    schedule: params.schedule,
    providerOptions: params.providerOptions,
  };

  if (template.type === "html") {
    emailParams.html = renderedContent;
  } else {
    emailParams.text = renderedContent;
  }

  return emailParams;
}

export function parseTemplateId(templateId: string): number | null {
  if (!/^\d+$/.test(templateId)) {
    return null;
  }
  const parsedTemplateId = Number(templateId);
  return Number.isSafeInteger(parsedTemplateId) ? parsedTemplateId : null;
}

/** Returns how to fill the template for one `to` address, or `undefined` when all of them share one email. */
export function buildPersonalization({
  recipientVariables = {},
  template,
  variables,
}: TemplateEmailParams): PersonalizeVersion | undefined {
  if (Object.keys(recipientVariables).length === 0) {
    return undefined;
  }

  return (email) => {
    const params = overrideDefaults(variables, recipientVariables[email] ?? {});
    if (isProviderTemplate(template)) {
      return { params };
    }

    const content = renderInlineTemplate(template.content, params);
    return template.type === "html"
      ? { htmlContent: content }
      : { textContent: content };
  };
}
