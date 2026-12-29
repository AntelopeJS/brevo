import { Logging } from "@antelopejs/interface-core/logging";
import type {
  Attachment,
  EmailParams,
  TemplateEmailParams,
} from "@antelopejs/interface-email";

import {
  type BrevoAddress,
  type BrevoAttachment,
  type BrevoBatchBody,
  type BrevoEmailBody,
  type BrevoMessageVersion,
} from "./client";
import { formatAddresses, formatSingleAddress } from "./recipients";

/** The fields Brevo takes once per request, so messages that differ on one cannot share a request. */
export type RequestFields = Pick<
  BrevoBatchBody,
  "attachment" | "scheduledAt" | "sender" | "tags"
>;

export type PersonalizeVersion = (
  email: string,
) => Pick<BrevoMessageVersion, "htmlContent" | "params" | "textContent">;

function mapAttachmentContent(attachment: Attachment): string | undefined {
  if (!("content" in attachment)) {
    return undefined;
  }

  if (attachment.content instanceof Buffer) {
    return attachment.content.toString("base64");
  }

  if ("encoding" in attachment && attachment.encoding === "base64") {
    return attachment.content;
  }

  return undefined;
}

function mapAttachment(attachment: Attachment): BrevoAttachment | null {
  if ("path" in attachment && attachment.path !== undefined) {
    Logging.Error(
      `[brevo/email] PathAttachment not supported, "${attachment.filename}" ignored`,
    );
    return null;
  }

  if (
    "url" in attachment &&
    (attachment.url !== undefined || !("content" in attachment))
  ) {
    return { name: attachment.filename, url: attachment.url };
  }

  const content = mapAttachmentContent(attachment);
  if (!content) {
    return null;
  }

  return { name: attachment.filename, content };
}

function mapAttachments(
  attachments: Attachment[] | undefined,
): BrevoAttachment[] | undefined {
  if (!attachments || attachments.length === 0) {
    return undefined;
  }

  const mapped = attachments
    .map((attachment) => mapAttachment(attachment))
    .filter((attachment): attachment is BrevoAttachment => attachment !== null);

  return mapped.length > 0 ? mapped : undefined;
}

/** Spreads `own` over `defaults`. An option that `own` leaves `undefined` keeps its default. */
export function overrideDefaults<T extends object>(
  defaults: Partial<T> | undefined,
  own: T,
): T {
  const given = Object.entries(own).filter(([, value]) => value !== undefined);
  return { ...own, ...defaults, ...Object.fromEntries(given) };
}

export function hasInvalidSchedule(schedule: EmailParams["schedule"]): boolean {
  return (
    schedule?.sendAt instanceof Date && Number.isNaN(schedule.sendAt.getTime())
  );
}

function formatScheduledAt(
  schedule: EmailParams["schedule"],
): string | undefined {
  if (!schedule?.sendAt) {
    return undefined;
  }

  return schedule.sendAt instanceof Date
    ? schedule.sendAt.toISOString()
    : schedule.sendAt;
}

export function buildRequestFields(
  params: Pick<EmailParams, "attachments" | "schedule" | "tags">,
  sender: BrevoAddress,
): RequestFields {
  const fields: RequestFields = { sender };
  const attachment = mapAttachments(params.attachments);
  const scheduledAt = formatScheduledAt(params.schedule);

  if (attachment) fields.attachment = attachment;
  if (params.tags) fields.tags = params.tags;
  if (scheduledAt) fields.scheduledAt = scheduledAt;

  return fields;
}

export function buildEmailBody(
  params: EmailParams,
  sender: BrevoAddress,
): BrevoEmailBody {
  const body: BrevoEmailBody = {
    ...buildRequestFields(params, sender),
    to: formatAddresses(params.to) ?? [],
    subject: params.subject,
  };

  const cc = formatAddresses(params.cc);
  const bcc = formatAddresses(params.bcc);
  const replyTo = formatSingleAddress(params.replyTo);

  if (params.html) body.htmlContent = params.html;
  if (params.text) body.textContent = params.text;
  if (cc) body.cc = cc;
  if (bcc) body.bcc = bcc;
  if (replyTo) body.replyTo = replyTo;

  return body;
}

/**
 * Builds one Brevo message version. The subject, and the html and text pair, are left out when they equal
 * `defaults`, because the batch body carries them at the top level and Brevo applies them to every version.
 */
export function buildMessageVersion(
  params: EmailParams,
  defaults: Partial<EmailParams> | undefined,
): BrevoMessageVersion {
  const version: BrevoMessageVersion = {
    to: formatAddresses(params.to) ?? [],
  };

  const cc = formatAddresses(params.cc);
  const bcc = formatAddresses(params.bcc);
  const replyTo = formatSingleAddress(params.replyTo);
  const hasOwnContent =
    params.html !== defaults?.html || params.text !== defaults?.text;

  if (params.subject && params.subject !== defaults?.subject)
    version.subject = params.subject;
  if (hasOwnContent && params.html) version.htmlContent = params.html;
  if (hasOwnContent && params.text) version.textContent = params.text;
  if (cc) version.cc = cc;
  if (bcc) version.bcc = bcc;
  if (replyTo) version.replyTo = replyTo;

  return version;
}

export function buildTemplateBody(
  params: TemplateEmailParams,
  sender: BrevoAddress,
  templateId: number,
): BrevoEmailBody {
  const body: BrevoEmailBody = {
    ...buildRequestFields(params, sender),
    to: formatAddresses(params.to) ?? [],
    templateId,
  };

  const cc = formatAddresses(params.cc);
  const bcc = formatAddresses(params.bcc);
  const replyTo = formatSingleAddress(params.replyTo);

  if (params.subject) body.subject = params.subject;
  if (params.variables) body.params = params.variables;
  if (cc) body.cc = cc;
  if (bcc) body.bcc = bcc;
  if (replyTo) body.replyTo = replyTo;

  return body;
}

/** Turns one email into one message version per `to` address. Each version keeps the `cc` and `bcc` of the email. */
export function buildPersonalizedBody(
  { to, cc, bcc, ...shared }: BrevoEmailBody,
  personalize: PersonalizeVersion,
): BrevoBatchBody {
  return {
    ...shared,
    messageVersions: to.map((address) => ({
      to: [address],
      ...(cc && { cc }),
      ...(bcc && { bcc }),
      ...personalize(address.email),
    })),
  };
}
