import sinon from "sinon";
import assert from "node:assert";
import axios, { AxiosHeaders } from "axios";
import { SendBatch } from "@antelopejs/interface-email";

import {
  type BrevoBatchResponse,
  setConfig,
} from "../implementations/email/client";

function brevoReply(status: number, data: BrevoBatchResponse) {
  return {
    status,
    data,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  };
}

function stubBatchRequest() {
  setConfig({ apiKey: "key", defaultSender: { email: "sender@example.com" } });
  return sinon
    .stub(axios, "request")
    .resolves(brevoReply(201, { messageIds: [] }));
}

describe("SendBatch body", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when every message version repeats the defaults content, and when an override is dropped", async () => {
    const request = stubBatchRequest();
    await SendBatch({
      defaults: { subject: "News", html: "<p>Shared</p>", text: "Shared" },
      messages: [
        { to: "a@example.com", subject: "News" },
        { to: "b@example.com", subject: "Custom", text: "Own" },
      ],
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      subject: "News",
      htmlContent: "<p>Shared</p>",
      textContent: "Shared",
      messageVersions: [
        { to: [{ email: "a@example.com" }] },
        {
          to: [{ email: "b@example.com" }],
          subject: "Custom",
          htmlContent: "<p>Shared</p>",
          textContent: "Own",
        },
      ],
    });
  });

  it("fails when an option left undefined on a message erases its default", async () => {
    const request = stubBatchRequest();
    await SendBatch({
      defaults: {
        from: "news@example.com",
        text: "Shared",
        replyTo: "reply@example.com",
        cc: "cc@example.com",
        tags: ["news"],
        attachments: [{ filename: "a.pdf", url: "https://example.com/a" }],
      },
      messages: [
        {
          to: "a@example.com",
          subject: "A",
          from: undefined,
          text: undefined,
          replyTo: undefined,
          cc: undefined,
          tags: undefined,
          attachments: undefined,
        },
      ],
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "news@example.com" },
      subject: "(set per message)",
      textContent: "Shared",
      attachment: [{ name: "a.pdf", url: "https://example.com/a" }],
      tags: ["news"],
      messageVersions: [
        {
          to: [{ email: "a@example.com" }],
          subject: "A",
          cc: [{ email: "cc@example.com" }],
          replyTo: { email: "reply@example.com" },
        },
      ],
    });
  });

  it("fails when versions without defaults lose their own content to the first message's", async () => {
    const request = stubBatchRequest();
    await SendBatch({
      messages: [
        { to: "a@example.com", subject: "One", html: "<p>1</p>" },
        { to: "b@example.com", subject: "Two", html: "<p>2</p>" },
      ],
    });

    assert.deepStrictEqual(request.getCall(0).args[0].data, {
      sender: { email: "sender@example.com" },
      subject: "(set per message)",
      htmlContent: "(set per message)",
      messageVersions: [
        {
          to: [{ email: "a@example.com" }],
          subject: "One",
          htmlContent: "<p>1</p>",
        },
        {
          to: [{ email: "b@example.com" }],
          subject: "Two",
          htmlContent: "<p>2</p>",
        },
      ],
    });
  });
});

describe("SendBatch requests", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when messages that set different fields share a request, and when results lose the message order", async () => {
    const request = stubBatchRequest();
    request.onCall(0).resolves(brevoReply(201, { messageIds: ["a", "d"] }));
    request.onCall(1).resolves(brevoReply(201, { messageIds: ["b"] }));
    request.onCall(2).resolves(brevoReply(400, { code: "missing_parameter" }));
    const result = await SendBatch({
      messages: [
        { to: "a@example.com", subject: "A", html: "<p>A</p>", text: "A" },
        { to: "b@example.com", subject: "B", text: "B" },
        { to: "c@example.com", subject: "", html: "<p>C</p>" },
        { to: "d@example.com", subject: "D", html: "<p>D</p>", text: "D" },
      ],
    });

    const sender = { email: "sender@example.com" };
    assert.deepStrictEqual(
      request.getCalls().map((call) => call.args[0].data),
      [
        {
          sender,
          subject: "(set per message)",
          htmlContent: "(set per message)",
          textContent: "(set per message)",
          messageVersions: [
            {
              to: [{ email: "a@example.com" }],
              subject: "A",
              htmlContent: "<p>A</p>",
              textContent: "A",
            },
            {
              to: [{ email: "d@example.com" }],
              subject: "D",
              htmlContent: "<p>D</p>",
              textContent: "D",
            },
          ],
        },
        {
          sender,
          subject: "(set per message)",
          textContent: "(set per message)",
          messageVersions: [
            {
              to: [{ email: "b@example.com" }],
              subject: "B",
              textContent: "B",
            },
          ],
        },
        {
          sender,
          htmlContent: "(set per message)",
          messageVersions: [
            { to: [{ email: "c@example.com" }], htmlContent: "<p>C</p>" },
          ],
        },
      ],
    );
    assert.deepStrictEqual(
      result.responses.map((response) => [
        response.recipient,
        response.messageId ?? response.error?.code,
      ]),
      [
        ["a@example.com", "a"],
        ["b@example.com", "b"],
        ["c@example.com", "missing_parameter"],
        ["d@example.com", "d"],
      ],
    );
  });

  it("fails when a field missing from partial defaults is not a placeholder, or when defaults are dropped", async () => {
    const request = stubBatchRequest();
    await SendBatch({
      defaults: { subject: "News", html: "<p>Shared</p>" },
      messages: [
        { to: "a@example.com", subject: "A", text: "A" },
        { to: "b@example.com", subject: "" },
      ],
    });

    const shared = {
      sender: { email: "sender@example.com" },
      subject: "News",
      htmlContent: "<p>Shared</p>",
    };
    assert.deepStrictEqual(
      request.getCalls().map((call) => call.args[0].data),
      [
        {
          ...shared,
          textContent: "(set per message)",
          messageVersions: [
            {
              to: [{ email: "a@example.com" }],
              subject: "A",
              htmlContent: "<p>Shared</p>",
              textContent: "A",
            },
          ],
        },
        { ...shared, messageVersions: [{ to: [{ email: "b@example.com" }] }] },
      ],
    );
  });
});

describe("SendBatch attachments", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when an attachment is set on a message version, which Brevo has no field for, or reaches another message", async () => {
    const request = stubBatchRequest();
    const flyer = { filename: "flyer.pdf", content: Buffer.from("flyer") };
    await SendBatch({
      defaults: { subject: "News", text: "Shared", attachments: [flyer] },
      messages: [
        { to: "a@example.com", subject: "News" },
        {
          to: "b@example.com",
          subject: "News",
          attachments: [{ filename: "b.pdf", url: "https://example.com/b" }],
        },
        { to: "c@example.com", subject: "News", attachments: [] },
        { to: "d@example.com", subject: "News", attachments: [{ ...flyer }] },
      ],
    });

    const shared = {
      sender: { email: "sender@example.com" },
      subject: "News",
      textContent: "Shared",
    };
    assert.deepStrictEqual(
      request.getCalls().map((call) => call.args[0].data),
      [
        {
          ...shared,
          attachment: [{ name: "flyer.pdf", content: "Zmx5ZXI=" }],
          messageVersions: [
            { to: [{ email: "a@example.com" }] },
            { to: [{ email: "d@example.com" }] },
          ],
        },
        {
          ...shared,
          attachment: [{ name: "b.pdf", url: "https://example.com/b" }],
          messageVersions: [{ to: [{ email: "b@example.com" }] }],
        },
        { ...shared, messageVersions: [{ to: [{ email: "c@example.com" }] }] },
      ],
    );
  });
});

describe("SendBatch limits and failures", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when a message without recipients counts as sent, or when continueOnError false still sends the others", async () => {
    const request = stubBatchRequest();
    const messages = [
      { to: "a@example.com", subject: "A", text: "A" },
      { to: [], subject: "B", text: "B", batchId: "b" },
    ];
    const stopped = await SendBatch({ messages, continueOnError: false });

    assert.equal(stopped.success, false);
    assert.equal(request.called, false);

    const result = await SendBatch({ messages });

    assert.equal(result.successful, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.responses[1]?.batchId, "b");
    assert.equal(result.responses[1]?.error?.code, "MISSING_RECIPIENT");
    assert.equal(request.callCount, 1);
  });

  it("fails when an invalid schedule date rejects the call instead of failing its messages", async () => {
    const request = stubBatchRequest();
    const result = await SendBatch({
      defaults: { schedule: { sendAt: new Date("not a date") } },
      messages: [{ to: "a@example.com", subject: "A", text: "A" }],
    });

    assert.equal(result.failed, 1);
    assert.equal(result.responses[0]?.error?.code, "BATCH_SEND_FAILED");
    assert.equal(result.responses[0]?.error?.message, "Invalid time value");
    assert.equal(request.called, false);
  });

  it("fails when a request holds more than 2000 to, cc and bcc recipients or 1000 messages", async () => {
    const request = stubBatchRequest();
    for (const call of [0, 1, 2]) {
      const messageIds = Array.from({ length: 1000 }, () => `request-${call}`);
      request.onCall(call).resolves(brevoReply(201, { messageIds }));
    }
    const threeRecipients = {
      to: "a@example.com",
      cc: ["b@example.com"],
      bcc: "c@example.com",
      subject: "A",
      text: "A",
    };
    const oneRecipient = { to: "a@example.com", subject: "A", text: "A" };
    const result = await SendBatch({
      messages: [
        ...Array.from({ length: 667 }, () => threeRecipients),
        ...Array.from({ length: 1000 }, () => oneRecipient),
      ],
    });

    const sentPerRequest = [0, 1, 2].map(
      (call) =>
        result.responses.filter(
          (response) => response.messageId === `request-${call}`,
        ).length,
    );
    assert.deepStrictEqual(sentPerRequest, [666, 1000, 1]);
    assert.equal(request.callCount, 3);
    assert.equal(result.successful, 1667);
  });
});

describe("SendBatch sender, tags and schedule", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("fails when a message's own sender, tags or schedule is dropped, or reaches another message", async () => {
    const request = stubBatchRequest();
    await SendBatch({
      defaults: { subject: "News", text: "Shared", tags: ["news"] },
      messages: [
        { to: "a@example.com", subject: "News" },
        {
          to: "b@example.com",
          subject: "News",
          from: "own@example.com",
          tags: ["own"],
          schedule: { sendAt: new Date("2030-01-01T00:00:00Z") },
        },
        { to: "c@example.com", subject: "News" },
      ],
    });

    const content = { subject: "News", textContent: "Shared" };
    assert.deepStrictEqual(
      request.getCalls().map((call) => call.args[0].data),
      [
        {
          ...content,
          sender: { email: "sender@example.com" },
          tags: ["news"],
          messageVersions: [
            { to: [{ email: "a@example.com" }] },
            { to: [{ email: "c@example.com" }] },
          ],
        },
        {
          ...content,
          sender: { email: "own@example.com" },
          tags: ["own"],
          scheduledAt: "2030-01-01T00:00:00.000Z",
          messageVersions: [{ to: [{ email: "b@example.com" }] }],
        },
      ],
    );
  });

  it("fails when one message without a sender or with an invalid schedule fails the others", async () => {
    const request = stubBatchRequest();
    setConfig({ apiKey: "key" });
    const from = "own@example.com";
    const schedule = { sendAt: new Date("not a date") };
    const result = await SendBatch({
      messages: [
        { to: "a@example.com", subject: "A", text: "A", from },
        { to: "b@example.com", subject: "B", text: "B" },
        { to: "c@example.com", subject: "C", text: "C", from, schedule },
      ],
    });

    assert.deepStrictEqual(
      result.responses.map((response) => [
        response.recipient,
        response.success,
        response.error?.code,
      ]),
      [
        ["a@example.com", true, undefined],
        ["b@example.com", false, "MISSING_SENDER"],
        ["c@example.com", false, "BATCH_SEND_FAILED"],
      ],
    );
    assert.equal(request.callCount, 1);
  });
});
