function safeEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/key|token|secret|password|credential|^NODE_OPTIONS$|^NODE_TEST_|^OPENAI|^GEMINI|^GOOGLE_APPLICATION|^PLAYWRIGHT_HTML_OPEN$/i.test(key)));
}

module.exports = { safeEnv };
