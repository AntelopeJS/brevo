import sinon from "sinon";
import assert from "node:assert";
import axios, { AxiosError, AxiosHeaders } from "axios";
import {
  type EmailResponse,
  Send,
  SendBatch,
  SendTemplate,
} from "@antelopejs/interface-email";

import { setConfig } from "../implementations/email/client";

async function sendEveryWay(): Promise<EmailResponse[]> {
  const message = { to: "a@example.com", subject: "A", text: "A" };
  const batch = await SendBatch({ messages: [message, message] });
  return [
    await Send(message),
    await SendTemplate({ to: "a@example.com", template: { id: "7" } }),
    ...batch.responses,
  ];
}

function connectionError(
  message: string,
  code: string,
  syscall: string,
): AxiosError {
  return AxiosError.from(Object.assign(new Error(message), { code, syscall }));
}

function summarize({ status, error }: EmailResponse) {
  return [status, error?.code, error?.retryable];
}

describe("Outcome of a request without a clear answer", () => {
  beforeEach(() => {
    setConfig({
      apiKey: "key",
      defaultSender: { email: "sender@example.com" },
    });
  });

  afterEach(() => {
    sinon.restore();
  });

  for (const error of [
    new AxiosError("timeout of 30000ms exceeded", "ECONNABORTED"),
    connectionError("read ECONNRESET", "ECONNRESET", "read"),
    connectionError("read ETIMEDOUT", "ETIMEDOUT", "read"),
  ]) {
    it(`fails when "${error.message}" is called retryable, because Brevo may have sent the email`, async () => {
      sinon.stub(axios, "request").rejects(error);
      const results = await sendEveryWay();

      assert.deepStrictEqual(
        results.map(summarize),
        results.map(() => ["unknown", "UNKNOWN_OUTCOME", false]),
      );
      assert.match(results[0]?.error?.message ?? "", new RegExp(error.message));
    });
  }

  it("fails when a server error is called retryable, because Brevo had the request", async () => {
    sinon.stub(axios, "request").resolves({
      status: 502,
      data: {},
      statusText: "",
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
    const results = await sendEveryWay();

    assert.deepStrictEqual(
      results.map(summarize),
      results.map(() => ["unknown", "UNKNOWN_OUTCOME", false]),
    );
    assert.match(results[0]?.error?.message ?? "", /HTTP 502/);
  });

  for (const error of [
    connectionError("connect ECONNREFUSED", "ECONNREFUSED", "connect"),
    connectionError("connect ETIMEDOUT", "ETIMEDOUT", "connect"),
    connectionError("getaddrinfo ENOTFOUND", "ENOTFOUND", "getaddrinfo"),
    AxiosError.from(
      Object.assign(new Error("every address timed out"), {
        name: "AggregateError",
        code: "ETIMEDOUT",
      }),
    ),
    new AxiosError("certificate has expired", "CERT_HAS_EXPIRED"),
  ]) {
    it(`fails when ${error.code} (${error.message}) before the request left is not retryable`, async () => {
      sinon.stub(axios, "request").rejects(error);

      assert.deepStrictEqual((await sendEveryWay()).map(summarize), [
        ["failed", "SEND_FAILED", true],
        ["failed", "SEND_TEMPLATE_FAILED", true],
        ["failed", "BATCH_SEND_FAILED", true],
        ["failed", "BATCH_SEND_FAILED", true],
      ]);
    });
  }
});
