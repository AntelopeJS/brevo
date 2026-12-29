import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "brevo-test",
  cacheFolder: ".antelope/cache",
  logging: {
    channelFilter: {
      "*": "INFO",
    },
  },
  modules: {
    local: {
      source: { type: "local", path: "." },
      config: {
        apiKey: "",
        defaultSender: {
          email: "email-test@antelopejs.com",
          name: "AntelopeJS Test",
        },
      },
    },
  },
  test: {
    folder: "dist/test",
  },
});
