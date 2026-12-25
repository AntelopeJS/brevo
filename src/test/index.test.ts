import sinon from "sinon";
import assert from "node:assert";
import axios, { AxiosHeaders, type AxiosResponse } from "axios";
import {
  GetCapabilities,
  Send,
  SendBatch,
  SendTemplate,
} from "@antelopejs/interface-email";

import { setConfig } from "../implementations/email/client";
import type {
  BrevoBatchResponse,
  BrevoEmailResponse,
} from "../implementations/email/client";

const API_KEY = "test-api-key";
const DEFAULT_SENDER_EMAIL = "sender@example.com";
const DEFAULT_SENDER_NAME = "Sender";
const DEFAULT_RECIPIENT = "recipient@example.com";
const SMTP_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

describe("Email Interface", () => {
  useEmailClientSandbox();

  describe("GetCapabilities", () => {
    it("returns brevo capabilities", async () => {
      const capabilities = await GetCapabilities();

      assert.equal(capabilities.name, "brevo");
      assert.equal(capabilities.features.batch, true);
      assert.equal(capabilities.features.templates, true);
      assert.equal(capabilities.features.scheduling, true);
      assert.equal(capabilities.features.openTracking, false);
      assert.equal(capabilities.features.clickTracking, false);
      assert.equal(capabilities.features.inlineAttachments, false);
      assert.equal(capabilities.features.tags, true);
      assert.equal(capabilities.features.metadata, false);
      assert.equal(capabilities.features.priority, false);
    });

    it("claims no tracking or inline attachments, which Send cannot pass to Brevo", async () => {
      stubRequest({ status: 201, data: { messageId: "email-1" } });

      await Send({
        to: DEFAULT_RECIPIENT,
        subject: "Logo",
        html: '<img src="cid:logo">',
        tracking: { opens: false, clicks: false },
        attachments: [
          {
            filename: "logo.png",
            content: Buffer.from("png"),
            cid: "logo",
            inline: true,
          },
        ],
      });

      assert.deepStrictEqual(getRequestConfig(0).data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        to: [{ email: DEFAULT_RECIPIENT }],
        subject: "Logo",
        htmlContent: '<img src="cid:logo">',
        attachment: [
          { name: "logo.png", content: Buffer.from("png").toString("base64") },
        ],
      });

      const { features } = await GetCapabilities();

      assert.deepStrictEqual(
        {
          openTracking: features.openTracking,
          clickTracking: features.clickTracking,
          inlineAttachments: features.inlineAttachments,
        },
        { openTracking: false, clickTracking: false, inlineAttachments: false },
      );
    });

    it("claims provider templates, which SendTemplate passes to Brevo as templateId", async () => {
      stubRequest({ status: 201, data: { messageId: "template-1" } });

      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Hosted",
        template: { id: "7" },
      });

      assert.equal(result.success, true);
      assert.deepStrictEqual(getRequestConfig(0).data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        to: [{ email: DEFAULT_RECIPIENT }],
        subject: "Hosted",
        templateId: 7,
      });

      const { features } = await GetCapabilities();

      assert.equal(features.providerTemplates, true);
    });
  });
});

describe("Email Interface", () => {
  useEmailClientSandbox();

  describe("Send", () => {
    it("sends email with default sender", async () => {
      stubRequest({ status: 201, data: { messageId: "email-1" } });

      const result = await Send({
        to: DEFAULT_RECIPIENT,
        subject: "Welcome",
        text: "Body",
      });

      assert.equal(result.success, true);
      assert.equal(result.status, "queued");
      assert.equal(result.messageId, "email-1");
      assert.equal(result.provider, "brevo");

      const config = getRequestConfig(0);

      assert.equal(config.method, "post");
      assert.equal(config.url, SMTP_ENDPOINT);
      assert.deepStrictEqual(config.data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        to: [{ email: DEFAULT_RECIPIENT }],
        subject: "Welcome",
        textContent: "Body",
      });
    });

    it("returns missing sender error when sender is not configured", async () => {
      setConfig({ apiKey: API_KEY });

      const result = await Send({
        to: DEFAULT_RECIPIENT,
        subject: "No sender",
      });

      assert.equal(result.success, false);
      assert.equal(result.error?.code, "MISSING_SENDER");
      assert.equal(requestStub.called, false);
    });

    it("maps API error responses", async () => {
      stubRequest({
        status: 429,
        data: {
          code: "RATE_LIMIT",
          message: "Too many requests",
        },
      });

      const result = await Send({
        to: DEFAULT_RECIPIENT,
        subject: "Rate limited",
      });

      assert.equal(result.success, false);
      assert.equal(result.error?.code, "RATE_LIMIT");
      assert.equal(result.error?.message, "Too many requests");
      assert.equal(result.error?.retryable, true);
    });

    it("reports a client error response as not retryable", async () => {
      stubRequest({ status: 400, data: {} });

      const result = await Send({
        to: DEFAULT_RECIPIENT,
        subject: "Bad request",
      });

      assert.equal(result.error?.code, "API_ERROR");
      assert.equal(result.error?.message, "HTTP 400");
      assert.equal(result.error?.retryable, false);
    });

    it("skips sending when whitelist filters all recipients", async () => {
      setConfig({
        apiKey: API_KEY,
        defaultSender: {
          email: DEFAULT_SENDER_EMAIL,
          name: DEFAULT_SENDER_NAME,
        },
        emailWhitelist: ["^allowed@example.com$"],
      });

      const result = await Send({
        to: DEFAULT_RECIPIENT,
        subject: "Filtered",
      });

      assert.equal(result.success, true);
      assert.equal(result.status, "queued");
      assert.equal(requestStub.called, false);
    });
  });
});

describe("Email Interface", () => {
  useEmailClientSandbox();

  describe("SendBatch", () => {
    it("sends batch emails and maps response IDs", async () => {
      stubRequest({
        status: 201,
        data: {
          messageIds: ["batch-1", "batch-2"],
        },
      });

      const result = await SendBatch({
        messages: [
          {
            to: DEFAULT_RECIPIENT,
            subject: "First",
            text: "A",
            batchId: "first",
          },
          {
            to: DEFAULT_RECIPIENT,
            subject: "Second",
            text: "B",
            batchId: "second",
          },
        ],
      });

      assert.equal(result.success, true);
      assert.equal(result.total, 2);
      assert.equal(result.successful, 2);
      assert.equal(result.failed, 0);
      assert.equal(result.responses[0]?.messageId, "batch-1");
      assert.equal(result.responses[1]?.messageId, "batch-2");

      const config = getRequestConfig(0);

      assert.equal(config.method, "post");
      assert.equal(config.url, SMTP_ENDPOINT);
      assert.deepStrictEqual(config.data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        messageVersions: [
          {
            to: [{ email: DEFAULT_RECIPIENT }],
            subject: "First",
            textContent: "A",
          },
          {
            to: [{ email: DEFAULT_RECIPIENT }],
            subject: "Second",
            textContent: "B",
          },
        ],
        subject: "(set per message)",
        textContent: "(set per message)",
      });
    });
  });
});

describe("Email Interface", () => {
  useEmailClientSandbox();

  describe("SendBatch failures", () => {
    it("fails every batch message when sender is missing", async () => {
      setConfig({ apiKey: API_KEY });

      const result = await SendBatch({
        messages: [
          {
            to: DEFAULT_RECIPIENT,
            subject: "First",
            text: "A",
            batchId: "first",
          },
          {
            to: DEFAULT_RECIPIENT,
            subject: "Second",
            text: "B",
            batchId: "second",
          },
        ],
      });

      assert.equal(result.success, false);
      assert.equal(result.total, 2);
      assert.equal(result.successful, 0);
      assert.equal(result.failed, 2);
      assert.equal(result.responses[0]?.error?.code, "MISSING_SENDER");
      assert.equal(requestStub.called, false);
    });

    it("reports a rate-limited batch as retryable", async () => {
      stubRequest({ status: 429, data: {} });

      const result = await SendBatch({
        messages: [
          { to: DEFAULT_RECIPIENT, subject: "First", text: "A" },
          { to: DEFAULT_RECIPIENT, subject: "Second", text: "B" },
        ],
      });

      assert.equal(result.failed, 2);
      assert.deepStrictEqual(
        result.responses.map((response) => response.error?.retryable),
        [true, true],
      );
      assert.equal(result.responses[0]?.error?.message, "HTTP 429");
    });

    it("fails every batch message when a whitelist pattern is invalid", async () => {
      setConfig({
        apiKey: API_KEY,
        defaultSender: { email: DEFAULT_SENDER_EMAIL },
        emailWhitelist: ["("],
      });

      const result = await SendBatch({
        messages: [
          { to: DEFAULT_RECIPIENT, subject: "First", batchId: "first" },
          { to: DEFAULT_RECIPIENT, subject: "Second", batchId: "second" },
        ],
      });

      assert.equal(result.success, false);
      assert.equal(result.total, 2);
      assert.equal(result.successful, 0);
      assert.equal(result.failed, 2);
      assert.deepStrictEqual(
        result.responses.map((response) => [
          response.batchId,
          response.index,
          response.recipient,
          response.error?.code,
        ]),
        [
          ["first", 0, DEFAULT_RECIPIENT, "BATCH_SEND_FAILED"],
          ["second", 1, DEFAULT_RECIPIENT, "BATCH_SEND_FAILED"],
        ],
      );
      assert.match(
        result.responses[0]?.error?.message ?? "",
        /Invalid regular expression/,
      );
      assert.equal(requestStub.called, false);
    });
  });
});

describe("Email Interface", () => {
  useEmailClientSandbox();

  describe("SendTemplate", () => {
    it("sends inline template content", async () => {
      stubRequest({ status: 202, data: { messageId: "template-1" } });

      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Template",
        template: {
          content: "Hello {{ name }}",
          type: "html",
        },
        variables: {
          name: "Ada",
        },
      });

      assert.equal(result.success, true);
      assert.equal(result.messageId, "template-1");

      assert.deepStrictEqual(getRequestConfig(0).data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        to: [{ email: DEFAULT_RECIPIENT }],
        subject: "Template",
        htmlContent: "Hello Ada",
      });
    });

    it("substitutes variable names and values literally", async () => {
      stubRequest({ status: 202, data: { messageId: "template-3" } });

      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Literal",
        template: {
          content:
            "{{q}} {{a.b}} {{ a+ }} {{price}} {{a(}} {{axb}} {{ x {{{a+}}}",
          type: "html",
        },
        variables: {
          q: "{{price}}",
          "a.b": "$&",
          "a+": "y",
          price: "$1",
          "a(": "z",
        },
      });

      assert.equal(result.success, true);
      assert.deepStrictEqual(getRequestConfig(0).data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        to: [{ email: DEFAULT_RECIPIENT }],
        subject: "Literal",
        htmlContent: "{{price}} $& y $1 z {{axb}} {{ x {y}",
      });
    });

    it("renders a template of 3000 spaces inside a token in under 100 ms", async () => {
      stubRequest({ status: 202, data: { messageId: "template-4" } });

      const startedAt = performance.now();
      await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Slow",
        template: { content: `{{${" ".repeat(3000)}x`, type: "html" },
      });
      assert.ok(performance.now() - startedAt < 100);
    });
  });
});

describe("Email Interface", () => {
  useEmailClientSandbox();

  describe("SendTemplate provider IDs and failures", () => {
    it("returns a validation error for invalid provider template IDs", async () => {
      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Invalid provider template",
        template: {
          id: "not-a-number",
        },
      });

      assert.equal(result.success, false);
      assert.equal(result.error?.code, "INVALID_TEMPLATE_ID");
      assert.equal(requestStub.called, false);
    });

    for (const id of [
      "7abc",
      "1.5",
      " 7",
      "-3",
      "1e3",
      "",
      "99999999999999999999",
    ]) {
      it(`rejects provider template ID ${JSON.stringify(id)} that is not a whole decimal`, async () => {
        const result = await SendTemplate({
          to: DEFAULT_RECIPIENT,
          subject: "Invalid provider template",
          template: { id },
        });

        assert.equal(result.success, false);
        assert.equal(result.error?.code, "INVALID_TEMPLATE_ID");
        assert.equal(requestStub.called, false);
      });
    }

    it("sends provider template with numeric template ID", async () => {
      stubRequest({ status: 202, data: { messageId: "template-2" } });

      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Provider template",
        template: {
          id: "42",
        },
        variables: {
          plan: "pro",
        },
      });

      assert.equal(result.success, true);
      assert.equal(result.messageId, "template-2");

      assert.deepStrictEqual(getRequestConfig(0).data, {
        sender: { email: DEFAULT_SENDER_EMAIL, name: DEFAULT_SENDER_NAME },
        to: [{ email: DEFAULT_RECIPIENT }],
        subject: "Provider template",
        templateId: 42,
        params: { plan: "pro" },
      });
    });

    it("returns SEND_TEMPLATE_FAILED when the provider template request rejects", async () => {
      requestStub.rejects(new Error("net"));

      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Provider template",
        template: { id: "42" },
      });

      assert.equal(result.success, false);
      assert.deepStrictEqual(result.error, {
        code: "SEND_TEMPLATE_FAILED",
        message: "net",
        retryable: true,
      });
    });

    it("returns SEND_TEMPLATE_FAILED when inline template rendering throws", async () => {
      const result = await SendTemplate({
        to: DEFAULT_RECIPIENT,
        subject: "Template",
        template: { content: "{{ name }}", type: "html" },
        variables: {
          get name(): never {
            throw new Error("unreadable variable");
          },
        },
      });

      assert.equal(result.success, false);
      assert.deepStrictEqual(result.error, {
        code: "SEND_TEMPLATE_FAILED",
        message: "unreadable variable",
        retryable: true,
      });
      assert.equal(requestStub.called, false);
    });
  });
});

function useEmailClientSandbox(): void {
  beforeEach(() => {
    setConfig({
      apiKey: API_KEY,
      defaultSender: {
        email: DEFAULT_SENDER_EMAIL,
        name: DEFAULT_SENDER_NAME,
      },
    });

    requestStub = stubAxiosRequest();
  });

  afterEach(() => {
    sinon.restore();
  });
}

function stubAxiosRequest() {
  return sinon.stub(axios, "request");
}

let requestStub: ReturnType<typeof stubAxiosRequest>;

function getRequestConfig(index: number) {
  const call = requestStub.getCall(index);
  assert(call, `Request call ${index} not found`);
  return call.args[0];
}

function stubRequest(response: StubResponse): void {
  requestStub.resolves(createAxiosResponse(response));
}

interface StubResponse {
  status: number;
  data: BrevoEmailResponse | BrevoBatchResponse;
}

function createAxiosResponse(
  response: StubResponse,
): AxiosResponse<BrevoEmailResponse | BrevoBatchResponse> {
  return {
    status: response.status,
    data: response.data,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  };
}
