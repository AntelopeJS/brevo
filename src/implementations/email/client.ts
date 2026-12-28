import type { TemplateEmailParams } from "@antelopejs/interface-email";
import axios, { type AxiosError } from "axios";

export interface BrevoAddress {
  email: string;
  name?: string;
}

export interface BrevoAttachment {
  name: string;
  content?: string;
  url?: string;
}

export interface EmailClientConfig {
  apiKey: string;
  defaultSender?: BrevoAddress;
  emailWhitelist?: string[];
}

export interface ApiResponse<T = unknown> {
  status: number;
  data: T | undefined;
}

export interface BrevoEmailBody {
  sender?: BrevoAddress;
  to: BrevoAddress[];
  cc?: BrevoAddress[];
  bcc?: BrevoAddress[];
  replyTo?: BrevoAddress;
  subject?: string;
  htmlContent?: string;
  textContent?: string;
  attachment?: BrevoAttachment[];
  tags?: string[];
  scheduledAt?: string;
  templateId?: number;
  params?: TemplateEmailParams["variables"];
}

export interface BrevoMessageVersion {
  to: BrevoAddress[];
  cc?: BrevoAddress[];
  bcc?: BrevoAddress[];
  replyTo?: BrevoAddress;
  subject?: string;
  htmlContent?: string;
  textContent?: string;
  params?: TemplateEmailParams["variables"];
}

export interface BrevoBatchBody {
  sender?: BrevoAddress;
  subject?: string;
  htmlContent?: string;
  textContent?: string;
  attachment?: BrevoAttachment[];
  templateId?: number;
  tags?: string[];
  scheduledAt?: string;
  params?: TemplateEmailParams["variables"];
  messageVersions: BrevoMessageVersion[];
}

export interface BrevoEmailResponse {
  messageId?: string;
  code?: string;
  message?: string;
}

export interface BrevoBatchResponse {
  messageIds?: string[];
  messageId?: string;
  code?: string;
  message?: string;
}

const BASE_URL = "https://api.brevo.com/v3";
const TIMEOUT = 30000;

/** The system calls that run before a connection opens. */
const CONNECTING = new Set(["connect", "getaddrinfo"]);

/** The errors of a refused certificate, which come before the request. */
const REFUSED_CERTIFICATE = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

type HttpMethod = "get" | "post" | "put" | "delete";

let config: EmailClientConfig | undefined;

let whitelistPatterns: RegExp[] = [];

function getConfig(): EmailClientConfig {
  if (!config) {
    throw new Error("Email client config not initialized");
  }
  return config;
}

export function setConfig(newConfig: EmailClientConfig): void {
  whitelistPatterns = (newConfig.emailWhitelist ?? []).map(
    (pattern) => new RegExp(pattern),
  );
  config = newConfig;
}

export function getDefaultSender(): BrevoAddress | undefined {
  return getConfig().defaultSender;
}

export function getWhitelistPatterns(): RegExp[] {
  return whitelistPatterns;
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isEmailResponse(body: unknown): body is BrevoEmailResponse {
  if (typeof body !== "object" || body === null) {
    return false;
  }

  return (
    (!("messageId" in body) || isText(body.messageId)) &&
    (!("code" in body) || isText(body.code)) &&
    (!("message" in body) || isText(body.message))
  );
}

function isBatchResponse(body: unknown): body is BrevoBatchResponse {
  if (!isEmailResponse(body)) {
    return false;
  }

  return (
    !("messageIds" in body) ||
    (Array.isArray(body.messageIds) && body.messageIds.every(isText))
  );
}

/** Node raises an `AggregateError` when the connection to each address of the host failed. */
function hasNeverConnected({ cause, code, name }: AxiosError): boolean {
  return (
    name === "AggregateError" ||
    REFUSED_CERTIFICATE.has(code ?? "") ||
    (cause !== undefined &&
      "syscall" in cause &&
      CONNECTING.has(String(cause.syscall)))
  );
}

/** Tells whether a failed request may have reached Brevo, which then may have sent the email. */
export function mayHaveSent(error: Error): boolean {
  return axios.isAxiosError(error) && !hasNeverConnected(error);
}

async function request<T>(
  method: HttpMethod,
  path: string,
  data: BrevoEmailBody | BrevoBatchBody,
  accepts: (body: unknown) => body is T,
): Promise<ApiResponse<T>> {
  const currentConfig = getConfig();
  const response = await axios.request({
    method,
    url: `${BASE_URL}${path}`,
    data,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "api-key": currentConfig.apiKey,
    },
    timeout: TIMEOUT,
    validateStatus: () => true,
  });

  const body: unknown = response.data;
  return { status: response.status, data: accepts(body) ? body : undefined };
}

export const sendEmail = (
  body: BrevoEmailBody,
): Promise<ApiResponse<BrevoEmailResponse>> =>
  request("post", "/smtp/email", body, isEmailResponse);

export const sendBatchEmail = (
  body: BrevoBatchBody,
): Promise<ApiResponse<BrevoBatchResponse>> =>
  request("post", "/smtp/email", body, isBatchResponse);
