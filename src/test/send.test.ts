import sinon from "sinon";
import assert from "node:assert";
import axios from "axios";
import { Send, SendBatch, SendTemplate } from "@antelopejs/interface-email";

import { construct } from "..";

import {
  type BrevoBatchResponse,
  setConfig,
} from "../implementations/email/client";
import { brevoReply } from "./support/reply";

function stubRequest(data: BrevoBatchResponse = { messageId: "email-1" }) {
  setConfig({ apiKey: "key", defaultSender: { email: "sender@example.com" } });
  return sinon.stub(axios, "request").resolves(brevoReply(201, data));
}

describe("Send and SendTemplate inputs", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when a send without recipients reports success", async () => {
    const request = stubRequest();
    const sent = await Send({ to: [], subject: "Nobody", text: "Body" });
    const templated = await SendTemplate({ to: [], template: { id: "7" } });

    for (const result of [sent, templated]) {
      assert.equal(result.success, false);
      assert.equal(result.error?.code, "MISSING_RECIPIENT");
      assert.equal(result.error?.retryable, false);
    }
    assert.equal(request.called, false);
  });

  it("fails when a missing subject blanks the subject of the provider template", async () => {
    const request = stubRequest();
    await SendTemplate({ to: "a@example.com", template: { id: "42" } });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      to: [{ email: "a@example.com" }],
      templateId: 42,
    });
  });

  it("fails when an inline template drops sender, recipients, attachments, tags or schedule", async () => {
    const request = stubRequest();
    await SendTemplate({
      from: "custom@example.com",
      to: "a@example.com",
      cc: "cc@example.com",
      bcc: "bcc@example.com",
      replyTo: "reply@example.com",
      subject: "Welcome {{name}}",
      template: { content: "<p>Hi {{name}}</p>", type: "html" },
      variables: { name: "Ada" },
      attachments: [{ filename: "a.pdf", url: "https://example.com/a.pdf" }],
      tags: ["welcome"],
      schedule: { sendAt: new Date("2030-01-01T00:00:00Z") },
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "custom@example.com" },
      to: [{ email: "a@example.com" }],
      cc: [{ email: "cc@example.com" }],
      bcc: [{ email: "bcc@example.com" }],
      replyTo: { email: "reply@example.com" },
      subject: "Welcome {{name}}",
      htmlContent: "<p>Hi Ada</p>",
      attachment: [{ name: "a.pdf", url: "https://example.com/a.pdf" }],
      tags: ["welcome"],
      scheduledAt: "2030-01-01T00:00:00.000Z",
    });
  });
});

describe("Options left undefined", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when an undefined path or url makes an attachment lose its content", async () => {
    const request = stubRequest();
    const content = Buffer.from("A");
    await Send({
      to: "a@example.com",
      subject: "Files",
      attachments: [
        { filename: "path.txt", content, path: undefined },
        { filename: "url.txt", content, url: undefined },
        {
          filename: "link.txt",
          url: "https://example.com/link",
          path: undefined,
        },
      ],
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      to: [{ email: "a@example.com" }],
      subject: "Files",
      attachment: [
        { name: "path.txt", content: "QQ==" },
        { name: "url.txt", content: "QQ==" },
        { name: "link.txt", url: "https://example.com/link" },
      ],
    });
  });

  it("fails when an undefined id makes an inline template a Brevo one, or hides that a Brevo one lacks its id", async () => {
    const request = stubRequest();
    const inline = { id: undefined, content: "Hi", type: "text" as const };
    const sent = await SendTemplate({ to: "a@example.com", template: inline });

    assert.equal(sent.success, true);
    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      to: [{ email: "a@example.com" }],
      subject: "",
      textContent: "Hi",
    });

    const hosted = { id: "7" };
    Reflect.set(hosted, "id", undefined);
    const refused = await SendTemplate({
      to: "a@example.com",
      template: hosted,
    });

    assert.equal(refused.error?.code, "INVALID_TEMPLATE_ID");
    assert.equal(request.callCount, 1);
  });
});

describe("Name inside an address string", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when the whitelist reads the name and not the address", async () => {
    const request = stubRequest();
    setConfig({
      apiKey: "key",
      defaultSender: { email: "sender@example.com" },
      emailWhitelist: ["@example\\.com$", "^ada@"],
    });
    await Send({
      to: [
        "Ada <ada@example.com>",
        '"ada@example.com" <evil@other.org>',
        "ada@example.com <evil@other.org>",
        '"Lovelace, \\"Ada\\"" <lovelace@example.com>',
      ],
      cc: "<cc@example.com>",
      subject: "Names",
      text: "Body",
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      to: [
        { email: "ada@example.com", name: "Ada" },
        { email: "lovelace@example.com", name: 'Lovelace, "Ada"' },
      ],
      cc: [{ email: "cc@example.com" }],
      subject: "Names",
      textContent: "Body",
    });
  });

  it("fails when recipientVariables keyed by the address miss a recipient with a name", async () => {
    const request = stubRequest({ messageIds: ["email-a"] });
    await SendTemplate({
      to: "Ada <ada@example.com>",
      template: { content: "Hi {{name}}", type: "text" },
      recipientVariables: { "ada@example.com": { name: "Ada" } },
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      subject: "",
      textContent: "Hi {{name}}",
      messageVersions: [
        {
          to: [{ email: "ada@example.com", name: "Ada" }],
          textContent: "Hi Ada",
        },
      ],
    });
  });
});

describe("Mistakes a retry cannot fix", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when an invalid schedule date is called retryable or does not name its field", async () => {
    const request = stubRequest();
    const schedule = { sendAt: new Date("not a date") };
    const message = {
      to: "a@example.com",
      subject: "A",
      text: "A",
      schedule,
    };
    const batch = await SendBatch({ messages: [message] });

    for (const result of [
      await Send(message),
      await SendTemplate({
        to: "a@example.com",
        template: { id: "7" },
        schedule,
      }),
      batch.responses[0],
    ]) {
      const { code, field, retryable } = result?.error ?? {};
      assert.deepStrictEqual(
        [code, field, retryable],
        ["INVALID_SCHEDULE", "schedule.sendAt", false],
      );
    }
    assert.equal(request.called, false);
  });

  it("fails when an invalid whitelist pattern is found by the sends and not at start", async () => {
    await assert.rejects(
      construct({ apiKey: "key", emailWhitelist: ["("] }),
      /Invalid regular expression/,
    );
  });
});

describe("SendTemplate recipientVariables", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when recipients share one email and see each other's address, or get unfilled values", async () => {
    const request = stubRequest({
      messageIds: ["email-a", "email-b", "email-c"],
    });
    const result = await SendTemplate({
      to: [
        "a@example.com",
        { email: "b@example.com", name: "Bob" },
        "c@example.com",
      ],
      cc: "cc@example.com",
      replyTo: "reply@example.com",
      subject: "Digest",
      template: { content: "{{name}} {{week}}", type: "text" },
      variables: { name: "you", week: "12" },
      recipientVariables: {
        "a@example.com": { name: "Alice" },
        "b@example.com": { name: "Bob", week: "13" },
        "c@example.com": { name: undefined },
      },
    });

    const cc = [{ email: "cc@example.com" }];
    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      subject: "Digest",
      textContent: "you 12",
      replyTo: { email: "reply@example.com" },
      messageVersions: [
        { to: [{ email: "a@example.com" }], cc, textContent: "Alice 12" },
        {
          to: [{ email: "b@example.com", name: "Bob" }],
          cc,
          textContent: "Bob 13",
        },
        { to: [{ email: "c@example.com" }], cc, textContent: "you 12" },
      ],
    });
    assert.equal(request.callCount, 1);
    assert.equal(result.success, true);
    assert.equal(result.messageId, "email-a");
  });

  it("fails when recipients of a Brevo template share one email or its params, or when the whitelist is skipped", async () => {
    const request = stubRequest({ messageIds: ["email-a"] });
    setConfig({
      apiKey: "key",
      defaultSender: { email: "sender@example.com" },
      emailWhitelist: ["^[ac]@example\\.com$"],
    });
    await SendTemplate({
      to: ["a@example.com", "b@example.com", "c@example.com"],
      bcc: "b@example.com",
      template: { id: "42" },
      variables: { name: "you", week: "12" },
      recipientVariables: {
        "a@example.com": { name: "Alice" },
        "b@example.com": { name: "Bob" },
        "c@example.com": { name: "Carol" },
      },
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      templateId: 42,
      params: { name: "you", week: "12" },
      messageVersions: [
        {
          to: [{ email: "a@example.com" }],
          params: { name: "Alice", week: "12" },
        },
        {
          to: [{ email: "c@example.com" }],
          params: { name: "Carol", week: "12" },
        },
      ],
    });
  });
});
