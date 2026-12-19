/**
 * 钱塘化韵 Studio · 服务端 Pi AI 统一模型网关（官网/pi-gateway.js）
 *
 * 架构边界：
 * - 这是服务端唯一直接依赖 @earendil-works/pi-ai 的薄适配层。
 * - 实现 pi-agent-core streamProxy() 的服务端 SSE 协议（POST /api/stream）。
 * - 独立执行服务端安全边界：绝不信任浏览器传入的 baseUrl/headers/apiKey/model URL；
 *   所有上游地址与密钥仅来自服务端环境变量，严格校验 Origin/Session/模型白名单/消息体上限，
 *   并强制禁止 HTTP 3xx 重定向与密钥泄露。
 */

import { normalizeContext } from '@earendil-works/pi-ai';
import { streamSimple as openaiCompletionsStreamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import {
  isPlainObject,
  resolveProvider,
  providerLabel,
  isAllowedUpstreamUrl,
  discoverModels,
  selectModel,
} from './services.js';

const MAX_MESSAGES = 200;
const MAX_TOOLS = 128;
const MAX_TEXT_CONTEXT_BYTES = 2 * 1024 * 1024;
const MAX_MULTIMODAL_CONTEXT_BYTES = 16 * 1024 * 1024;
const MAX_TOOL_BYTES = 350 * 1024;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 120000;
const ALLOWED_ROLES = new Set(['system', 'user', 'assistant', 'toolResult']);
const ALLOWED_REASONING = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

function zeroUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function byteLen(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value));
  } catch {
    return Infinity;
  }
}

export function buildPiBaseUrl(raw) {
  if (!isAllowedUpstreamUrl(raw)) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  u.hash = '';
  u.search = '';
  let p = u.pathname.replace(/\/+$/, '');
  if (p.endsWith('/chat/completions')) {
    p = p.slice(0, -'/chat/completions'.length).replace(/\/+$/, '');
  }
  u.pathname = p || '/';
  const out = u.toString().replace(/\/+$/, '');
  return isAllowedUpstreamUrl(out) ? out : null;
}

export function sanitizeUpstreamError(message, secrets = []) {
  let out = String(message || '模型上游调用失败');
  for (const s of secrets) {
    if (s && typeof s === 'string' && s.length >= 4) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]{6,}/gi, 'Bearer [REDACTED]');
  return out.slice(0, 600);
}

function hasImageBlock(messages) {
  for (const m of messages) {
    if (!Array.isArray(m?.content)) continue;
    for (const part of m.content) {
      if (part?.type === 'image') return true;
    }
  }
  return false;
}

export function validatePiStreamRequest(body) {
  if (!isPlainObject(body)) return { error: '请求格式不正确' };
  const rawProvider = body.model?.provider ?? body.provider ?? 'magpie';
  if (rawProvider !== 'magpie' && rawProvider !== 'newapi') {
    return { error: '不支持的模型服务' };
  }
  const selectedModel = typeof body.model?.id === 'string' && body.model.id.trim()
    ? body.model.id.trim()
    : (typeof body.selectedModel === 'string' ? body.selectedModel.trim() : undefined);

  const context = body.context;
  if (!isPlainObject(context) || !Array.isArray(context.messages) || !context.messages.length) {
    return { error: '上下文消息列表不正确' };
  }
  if (context.messages.length > MAX_MESSAGES) {
    return { error: '上下文消息数量超过限制' };
  }
  for (const msg of context.messages) {
    if (!isPlainObject(msg) || !ALLOWED_ROLES.has(msg.role)) {
      return { error: '存在无效的消息角色' };
    }
    if (msg.role === 'system' && msg.toolsAdded !== undefined) {
      if (!Array.isArray(msg.toolsAdded) || msg.toolsAdded.length > MAX_TOOLS) {
        return { error: '工具定义数量超出限制' };
      }
      if (byteLen(msg.toolsAdded) > MAX_TOOL_BYTES) {
        return { error: '工具定义体积过大' };
      }
    }
  }
  if (context.tools !== undefined) {
    if (!Array.isArray(context.tools) || context.tools.length > MAX_TOOLS) {
      return { error: '工具定义数量超出限制' };
    }
    if (byteLen(context.tools) > MAX_TOOL_BYTES) {
      return { error: '工具定义体积过大' };
    }
  }
  const hasImages = hasImageBlock(context.messages);
  const limitBytes = hasImages ? MAX_MULTIMODAL_CONTEXT_BYTES : MAX_TEXT_CONTEXT_BYTES;
  const totalBytes = byteLen(context);
  if (!Number.isFinite(totalBytes) || totalBytes > limitBytes) {
    return { error: '上下文体积过大，请缩短历史或压缩图片后重试' };
  }

  // 仅白名单放行安全的采样参数，彻底忽略浏览器传入的 headers / apiKey / baseUrl / env
  const rawOpts = isPlainObject(body.options) ? body.options : {};
  const safeOptions = {};
  if (rawOpts.temperature !== undefined) {
    if (typeof rawOpts.temperature !== 'number' || !Number.isFinite(rawOpts.temperature) || rawOpts.temperature < 0 || rawOpts.temperature > 2) {
      return { error: 'temperature 参数无效' };
    }
    safeOptions.temperature = rawOpts.temperature;
  }
  if (rawOpts.maxTokens !== undefined) {
    if (!Number.isInteger(rawOpts.maxTokens) || rawOpts.maxTokens < 1 || rawOpts.maxTokens > 200000) {
      return { error: 'maxTokens 参数无效' };
    }
    safeOptions.maxTokens = rawOpts.maxTokens;
  }
  if (rawOpts.reasoning !== undefined && ALLOWED_REASONING.has(rawOpts.reasoning)) {
    safeOptions.reasoning = rawOpts.reasoning;
  }
  if (typeof rawOpts.sessionId === 'string' && rawOpts.sessionId.length > 0 && rawOpts.sessionId.length <= 128) {
    safeOptions.sessionId = rawOpts.sessionId;
  }

  return {
    provider: rawProvider,
    selectedModel,
    context,
    options: safeOptions,
    clientVisionHint: Array.isArray(body.model?.input) && body.model.input.includes('image'),
  };
}

export function buildServerPiModel({ provider, modelId, baseUrl, detail, clientVisionHint = false, compatOverrides = {} }) {
  const visionSupported = typeof detail?.vision === 'boolean' ? detail.vision : Boolean(clientVisionHint);
  const reasoningSupported = typeof detail?.reasoning === 'boolean' ? detail.reasoning : false;
  return {
    id: modelId,
    name: detail?.name || modelId,
    api: 'openai-completions',
    provider,
    baseUrl,
    reasoning: reasoningSupported,
    input: visionSupported ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: Number.isSafeInteger(detail?.context) && detail.context > 0 ? detail.context : 128000,
    maxTokens: Number.isSafeInteger(detail?.maxOutputTokens) && detail.maxOutputTokens > 0
      ? Math.min(32000, detail.maxOutputTokens)
      : 8192,
    compat: {
      supportsStore: false,
      maxTokensField: 'max_tokens',
      supportsDeveloperRole: false,
      supportsStrictMode: false,
      supportsUsageInStreaming: true,
      requiresReasoningContentOnAssistantMessages: false,
      ...compatOverrides,
    },
  };
}

/**
 * 将 pi-ai 的 AssistantMessageEvent 转换为 pi-agent-core streamProxy 协议的 ProxyAssistantMessageEvent
 * （剥离庞大的 partial 快照以显著降低 SSE 带宽）
 */
export function toProxyEvent(event, secrets = []) {
  switch (event.type) {
    case 'start':
      return { type: 'start' };
    case 'text_start':
      return { type: 'text_start', contentIndex: event.contentIndex };
    case 'text_delta':
      return { type: 'text_delta', contentIndex: event.contentIndex, delta: event.delta };
    case 'text_end': {
      const blk = event.partial?.content?.[event.contentIndex];
      return {
        type: 'text_end',
        contentIndex: event.contentIndex,
        ...(blk?.textSignature !== undefined ? { contentSignature: blk.textSignature } : {}),
      };
    }
    case 'thinking_start':
      return { type: 'thinking_start', contentIndex: event.contentIndex };
    case 'thinking_delta':
      return { type: 'thinking_delta', contentIndex: event.contentIndex, delta: event.delta };
    case 'thinking_end': {
      const blk = event.partial?.content?.[event.contentIndex];
      return {
        type: 'thinking_end',
        contentIndex: event.contentIndex,
        ...(blk?.thinkingSignature !== undefined ? { contentSignature: blk.thinkingSignature } : {}),
      };
    }
    case 'toolcall_start': {
      const blk = event.partial?.content?.[event.contentIndex];
      return {
        type: 'toolcall_start',
        contentIndex: event.contentIndex,
        id: blk?.id || '',
        toolName: blk?.name || '',
      };
    }
    case 'toolcall_delta':
      return { type: 'toolcall_delta', contentIndex: event.contentIndex, delta: event.delta };
    case 'toolcall_end':
      return { type: 'toolcall_end', contentIndex: event.contentIndex, toolCall: event.toolCall };
    case 'done': {
      const reason = event.reason === 'deferred' ? 'stop' : event.reason;
      return {
        type: 'done',
        reason,
        usage: event.message?.usage || zeroUsage(),
        ...(event.message?.providerThinkingLevel !== undefined
          ? { providerThinkingLevel: event.message.providerThinkingLevel }
          : {}),
      };
    }
    case 'error':
      return {
        type: 'error',
        reason: event.reason === 'aborted' ? 'aborted' : 'error',
        errorMessage: sanitizeUpstreamError(event.error?.errorMessage, secrets),
        usage: event.error?.usage || zeroUsage(),
        ...(event.error?.providerThinkingLevel !== undefined
          ? { providerThinkingLevel: event.error.providerThinkingLevel }
          : {}),
      };
    default:
      return null;
  }
}

/** 禁止 3xx 重定向的安全 fetch 封装，防止上游跳转内网/未授权目标 */
function createSafeFetch(baseFetch = globalThis.fetch) {
  return async (url, init = {}) => {
    const res = await baseFetch(url, { ...init, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      try {
        await res.body?.cancel();
      } catch {}
      throw new Error('上游服务返回了不允许的重定向');
    }
    return res;
  };
}

function shouldRetryWithoutStreamOptions(errorMessage) {
  const s = String(errorMessage || '').toLowerCase();
  return s.includes('stream_options') || s.includes('include_usage');
}

function shouldRetryWithMaxCompletionTokens(errorMessage) {
  const s = String(errorMessage || '').toLowerCase();
  return s.includes('max_tokens') && s.includes('max_completion_tokens');
}

/**
 * 处理 POST /api/stream 请求（pi-agent-core streamProxy 服务端点）
 */
export async function handlePiStream(res, body, send, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const sendError = (status, error) => send({ error }, status);
  const checked = validatePiStreamRequest(body);
  if (checked.error) return sendError(400, checked.error);

  const cfg = resolveProvider(checked.provider, env);
  if (!cfg) return sendError(502, '尚未配置 ' + providerLabel(checked.provider));

  const piBaseUrl = buildPiBaseUrl(cfg.baseUrl);
  if (!piBaseUrl) return sendError(502, '上游服务地址不安全');

  let modelId;
  try {
    modelId = await selectModel(cfg, checked.selectedModel);
  } catch (e) {
    return sendError(e.status || 502, e.message || '模型选择失败');
  }

  let detail = null;
  try {
    const catalog = await discoverModels(cfg);
    detail = catalog?.details?.find((d) => d.id === modelId) || null;
  } catch {
    // 若固定模型模式且上游未开放 /models，则使用安全默认能力描述
  }

  let normalizedContext;
  try {
    normalizedContext = normalizeContext(checked.context);
  } catch (e) {
    return sendError(400, '上下文格式无效：' + (e?.message || '无法规范化'));
  }

  const timeoutMs = Math.max(
    5000,
    Math.min(600000, Number(env.UPSTREAM_TIMEOUT_MS) || DEFAULT_UPSTREAM_TIMEOUT_MS),
  );
  const controller = new AbortController();
  let timedOut = false;
  let clientClosed = false;
  let finished = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    finished = true;
  };
  res.on('close', () => {
    if (!finished && !res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const writeSse = (payload) => {
    if (clientClosed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const secrets = cfg.key ? [cfg.key] : [];
  const safeFetch = createSafeFetch(fetchImpl);
  // 本地无鉴权 Magpie：传占位 apiKey 满足 pi-ai 校验，同时用 authorization: null 禁止发送空 Bearer 头
  const authOptions = cfg.key
    ? { apiKey: cfg.key }
    : { apiKey: 'magpie-local', headers: { authorization: null } };

  const runOnce = async (compatOverrides = {}) => {
    const serverModel = buildServerPiModel({
      provider: checked.provider,
      modelId,
      baseUrl: piBaseUrl,
      detail,
      clientVisionHint: checked.clientVisionHint,
      compatOverrides,
    });
    const eventStream = openaiCompletionsStreamSimple(serverModel, normalizedContext, {
      ...checked.options,
      ...authOptions,
      fetch: safeFetch,
      signal: controller.signal,
      maxRetries: 1,
      timeoutMs,
    });

    let emittedAnyContent = false;
    let firstError = null;
    const buffered = [];
    let headersFlushed = false;

    for await (const ev of eventStream) {
      if (clientClosed) return { aborted: true };
      if (ev.type === 'error' && !emittedAnyContent) {
        firstError = ev;
        break;
      }
      const proxyEv = toProxyEvent(ev, secrets);
      if (!proxyEv) continue;
      if (ev.type !== 'start') emittedAnyContent = true;
      if (!headersFlushed && ev.type === 'start') {
        buffered.push(proxyEv);
      } else {
        if (!headersFlushed) {
          headersFlushed = true;
          for (const b of buffered) writeSse(b);
          buffered.length = 0;
        }
        writeSse(proxyEv);
      }
    }
    if (!firstError && buffered.length) {
      for (const b of buffered) writeSse(b);
    }
    return { firstError, emittedAnyContent };
  };

  try {
    let outcome = await runOnce();
    if (outcome.firstError && !outcome.emittedAnyContent && !clientClosed && !timedOut) {
      const errMsg = outcome.firstError.error?.errorMessage || '';
      if (shouldRetryWithoutStreamOptions(errMsg)) {
        outcome = await runOnce({ supportsUsageInStreaming: false });
      } else if (shouldRetryWithMaxCompletionTokens(errMsg)) {
        outcome = await runOnce({ maxTokensField: 'max_completion_tokens' });
      }
    }
    if (outcome.firstError && !clientClosed) {
      const finalMsg = timedOut
        ? '上游服务响应超时'
        : sanitizeUpstreamError(outcome.firstError.error?.errorMessage, secrets);
      writeSse({
        type: 'error',
        reason: timedOut ? 'error' : (outcome.firstError.reason === 'aborted' ? 'aborted' : 'error'),
        errorMessage: finalMsg,
        usage: outcome.firstError.error?.usage || zeroUsage(),
      });
    }
  } catch (err) {
    if (!clientClosed) {
      writeSse({
        type: 'error',
        reason: controller.signal.aborted && !timedOut ? 'aborted' : 'error',
        errorMessage: timedOut ? '上游服务响应超时' : sanitizeUpstreamError(err?.message || String(err), secrets),
        usage: zeroUsage(),
      });
    }
  } finally {
    cleanup();
    if (!res.writableEnded) res.end();
  }
}
