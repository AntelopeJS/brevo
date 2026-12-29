import { Logging } from "@antelopejs/interface-core/logging";
import type { EmailAddress, EmailParams } from "@antelopejs/interface-email";

import {
  type BrevoAddress,
  getDefaultSender,
  getWhitelistPatterns,
} from "./client";

type Recipients = Pick<EmailParams, "to" | "cc" | "bcc">;

/** Reads `Name <address>`, where a name in quotes may hold any character. */
const NAMED_ADDRESS =
  /^(?:"((?:[^"\\\r\n]|\\.)*)" *|([^"<>,;\r\n]*))<([^<>]*)>$/;

function isAddressString(address: EmailAddress): address is string {
  return typeof address === "string";
}

function formatAddress(address: EmailAddress): BrevoAddress {
  if (!isAddressString(address)) {
    return { email: address.email, name: address.name };
  }

  const [, quoted, plain, email] = NAMED_ADDRESS.exec(address) ?? [];
  if (email === undefined) {
    return { email: address };
  }

  const name = quoted?.replace(/\\(.)/g, "$1") ?? plain?.trim();
  return name ? { email, name } : { email };
}

export function formatAddresses(
  addresses: EmailAddress | EmailAddress[] | undefined,
): BrevoAddress[] | undefined {
  const normalized = normalizeAddresses(addresses);
  return normalized.length > 0
    ? normalized.map((address) => formatAddress(address))
    : undefined;
}

export function formatSingleAddress(
  addresses: EmailAddress | EmailAddress[] | undefined,
): BrevoAddress | undefined {
  const normalized = normalizeAddresses(addresses);
  const firstAddress = normalized[0];
  return firstAddress ? formatAddress(firstAddress) : undefined;
}

function normalizeAddresses(
  addresses: EmailAddress | EmailAddress[] | undefined,
): EmailAddress[] {
  if (!addresses) {
    return [];
  }

  return Array.isArray(addresses) ? addresses : [addresses];
}

function extractEmail(address: EmailAddress): string {
  return formatAddress(address).email;
}

export function hasRecipient(to: EmailAddress | EmailAddress[]): boolean {
  return normalizeAddresses(to).length > 0;
}

export function countRecipients(
  params: Pick<EmailParams, "to" | "cc" | "bcc">,
): number {
  return [params.to, params.cc, params.bcc].flatMap(normalizeAddresses).length;
}

export function getFirstRecipient(to: EmailAddress | EmailAddress[]): string {
  const recipients = normalizeAddresses(to);
  const firstRecipient = recipients[0];
  return firstRecipient ? extractEmail(firstRecipient) : "";
}

export function applyWhitelist<T extends Recipients>(params: T): T | undefined {
  const patterns = getWhitelistPatterns();
  if (patterns.length === 0) {
    return params;
  }

  const keepAllowed = (field: keyof Recipients): EmailAddress[] =>
    normalizeAddresses(params[field]).filter((address) => {
      const email = extractEmail(address);
      const isAllowed = patterns.some((pattern) => pattern.test(email));

      if (!isAllowed) {
        Logging.Warn(
          `[brevo/email] Recipient "${email}" filtered by whitelist`,
        );
      }

      return isAllowed;
    });

  const to = keepAllowed("to");
  if (to.length === 0) {
    return undefined;
  }

  const cc = keepAllowed("cc");
  const bcc = keepAllowed("bcc");
  return {
    ...params,
    to,
    cc: cc.length > 0 ? cc : undefined,
    bcc: bcc.length > 0 ? bcc : undefined,
  };
}

export function resolveSender(
  from: EmailAddress | undefined,
): BrevoAddress | undefined {
  if (from) {
    return formatAddress(from);
  }

  return getDefaultSender();
}
