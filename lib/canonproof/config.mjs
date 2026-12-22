/** Shared host-side environment and transport configuration for CanonProof Gated judgments. */

function readSamplesPerJudge(env) {
  const raw = env.CANONPROOF_SAMPLES;
  if (raw === undefined || String(raw).trim() === "") return 1;
  const text = String(raw).trim();
  if (!/^[1-9]$/.test(text)) {
    throw new Error("CANONPROOF_SAMPLES must be an integer from 1 through 9");
  }
  return Number(text);
}

function readTimeout(env) {
  const raw = env.CANONPROOF_TIMEOUT_MS;
  if (raw === undefined || String(raw).trim() === "") return 45_000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1_000 || n > 300_000) {
    throw new Error("CANONPROOF_TIMEOUT_MS must be an integer from 1000 through 300000");
  }
  return n;
}

/** Normalize an OpenAI-compatible base URL to include its version prefix. */
export function normalizeOpenAIBaseUrl(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return /\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

export function resolveJudgeConfig(env = process.env, { requireTransport = true, requireModel = true } = {}) {
  const model = String(env.LLM_MODEL || "").trim();
  if (!model && requireModel) throw new Error("CanonProof judgment requires LLM_MODEL");
  // Pin the immutable/returned model identifier. Defaulting to LLM_MODEL is safe:
  // any provider-reported alias or dated snapshot that differs is recorded as
  // version_drift (an invalid attempt), never silently accepted as a reading.
  const modelVersion = String(env.LLM_MODEL_VERSION || model).trim();
  if (!modelVersion && requireModel) throw new Error("CanonProof judgment requires a non-empty modelVersion");
  const baseUrl = normalizeOpenAIBaseUrl(env.LLM_BASE_URL);
  const apiKey = String(env.LLM_API_KEY || "");
  if (requireTransport) {
    if (!baseUrl) throw new Error("CanonProof judgment requires LLM_BASE_URL");
    if (!apiKey) throw new Error("CanonProof judgment requires LLM_API_KEY");
  }
  return {
    model,
    modelVersion: modelVersion || "",
    baseUrl,
    apiKey,
    samplesPerJudge: readSamplesPerJudge(env),
    timeoutMs: readTimeout(env),
  };
}
