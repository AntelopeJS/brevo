import sinon from "sinon";
import assert from "node:assert";
import axios, { AxiosHeaders } from "axios";
import { Send, SendTemplate } from "@antelopejs/interface-email";

import { setConfig } from "../implementations/email/client";

function stubRequest() {
  setConfig({ apiKey: "key", defaultSender: { email: "sender@example.com" } });
  return sinon.stub(axios, "request").resolves({
    status: 201,
    data: { messageId: "email-1" },
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
  });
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
});
