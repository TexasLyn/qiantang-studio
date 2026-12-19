/**
 * 钱塘化韵 Studio · 浏览器端 Pi Runtime 薄适配层（admin/pi-adapter.js）
 *
 * 架构边界：
 * - 这是前端唯一直接引用 ../vendor/pi-agent-core.js（@earendil-works/pi-agent-core）的模块。
 * - 负责将钱塘化韵的 Tool Registry、权限网关（beforeToolCall）、ask_user 暂停/恢复、
 *   可暂停超时控制、上下文裁剪（transformContext）、streamProxy 与直连兼容流桥接到 Pi Agent。
 * - 绝不暴露 Pi 默认的 Bash 或任意文件系统工具。
 */

import {
  Agent,
  streamProxy,
  createAssistantMessageEventStream,
  ToolCallArgumentsStream,
  getCurrentSystemMessage,
  getCurrentTools,
} from '../vendor/pi-agent-core.js';
import { compactDomainContext, analyzeContextBreakdown, estimateTokens } from './context-manager.js';

const TOOL_RESULT_LIMIT = 6000;
const MAX_CALLS_PER_STEP = 48;
const PROXY_AUTH_MARKER = 'qth-studio';

function errorText(error) {
  return error instanceof Error ? error.message : String(error ?? '未知错误');
}

export function tokenEstimate(value) {
  return estimateTokens(value);
}

function truncateToolText(text, limit = TOOL_RESULT_LIMIT) {
  if (text.length <= limit) return text;
  const suffix = '...[已截断]';
  let head = text.slice(0, limit - suffix.length);
  if (/[\uD800-\uDBFF]/.test(head.at(-1) || '')) head = head.slice(0, -1);
  return head + suffix;
}

function zeroPiUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function validNum(v) {
  return Number.isFinite(v) && v >= 0;
}

function extractTextFromBlocks(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('');
}

/**
 * 将 Pi 的归一化 TranscriptContext 转换为 OpenAI Chat Completions 消息与工具格式
 * （供浏览器 direct 模式与单测自定义 request 注入复用）
 */
export function convertPiContextToOpenAI(context, model) {
  const messages = Array.isArray(context?.messages) ? context.messages : [];
  const sysMsg = getCurrentSystemMessage(messages);
  const tools = getCurrentTools(messages);
  const out = [];

  if (sysMsg) {
    const sysText = typeof sysMsg.content === 'string'
      ? sysMsg.content
      : extractTextFromBlocks(sysMsg.content);
    if (sysText) out.push({ role: 'system', content: sysText });
  }

  const supportsVision = Array.isArray(model?.input) && model.input.includes('image');

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (!msg || msg.role === 'system') continue;

    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        out.push({ role: 'user', content: msg.content });
      } else if (Array.isArray(msg.content)) {
        const parts = [];
        for (const p of msg.content) {
          if (p.type === 'text' && p.text) {
            parts.push({ type: 'text', text: p.text });
          } else if (p.type === 'image' && supportsVision && p.data && p.mimeType) {
            parts.push({
              type: 'image_url',
              image_url: { url: `data:${p.mimeType};base64,${p.data}` },
            });
          }
        }
        if (parts.length === 1 && parts[0].type === 'text') {
          out.push({ role: 'user', content: parts[0].text });
        } else if (parts.length > 0) {
          out.push({ role: 'user', content: parts });
        }
      }
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const toolCalls = blocks.filter((b) => b.type === 'toolCall');
      if (!text && !toolCalls.length) continue;
      const item = {
        role: 'assistant',
        content: text || null,
      };
      if (toolCalls.length) {
        item.tool_calls = toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        }));
      }
      out.push(item);
      continue;
    }

    if (msg.role === 'toolResult') {
      const imageParts = [];
      let j = i;
      for (; j < messages.length && messages[j]?.role === 'toolResult'; j++) {
        const tm = messages[j];
        const blocks = Array.isArray(tm.content) ? tm.content : [];
        const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
        const hasImgs = blocks.some((b) => b.type === 'image');
        out.push({
          role: 'tool',
          tool_call_id: tm.toolCallId,
          content: text || (hasImgs ? '(见下方附带图像)' : '(无工具输出)'),
        });
        if (hasImgs && supportsVision) {
          for (const b of blocks) {
            if (b.type === 'image' && b.data && b.mimeType) {
              imageParts.push({
                type: 'image_url',
                image_url: { url: `data:${b.mimeType};base64,${b.data}` },
              });
            }
          }
        }
      }
      i = j - 1;
      if (imageParts.length) {
        out.push({
          role: 'user',
          content: [{ type: 'text', text: '工具返回的视觉图像：' }, ...imageParts],
        });
      }
    }
  }

  const openAiTools = tools.length
    ? tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }))
    : undefined;

  return { messages: out, tools: openAiTools };
}

function mapFinishReason(reason) {
  if (!reason || reason === 'stop' || reason === 'end') return 'stop';
  if (reason === 'length') return 'length';
  if (reason === 'tool_calls' || reason === 'function_call') return 'toolUse';
  return 'error';
}

function parseOpenAiUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const promptTokens = validNum(raw.prompt_tokens) ? Math.floor(raw.prompt_tokens) : 0;
  const cacheRead = validNum(raw.prompt_tokens_details?.cached_tokens)
    ? Math.floor(raw.prompt_tokens_details.cached_tokens)
    : validNum(raw.prompt_cache_hit_tokens)
      ? Math.floor(raw.prompt_cache_hit_tokens)
      : validNum(raw.cached_tokens)
        ? Math.floor(raw.cached_tokens)
        : 0;
  const cacheWrite = validNum(raw.prompt_tokens_details?.cache_write_tokens)
    ? Math.floor(raw.prompt_tokens_details.cache_write_tokens)
    : 0;
  const input = Math.max(0, promptTokens - cacheRead - cacheWrite);
  const output = validNum(raw.completion_tokens) ? Math.floor(raw.completion_tokens) : 0;
  const reasoning = validNum(raw.completion_tokens_details?.reasoning_tokens)
    ? Math.floor(raw.completion_tokens_details.reasoning_tokens)
    : validNum(raw.reasoning_tokens)
      ? Math.floor(raw.reasoning_tokens)
      : 0;
  const totalTokens = validNum(raw.total_tokens)
    ? Math.floor(raw.total_tokens)
    : input + output + cacheRead + cacheWrite;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/**
 * 浏览器直连 / 自定义 fetch 的 Pi StreamFunction
 * 将 OpenAI 兼容 SSE 或 JSON 响应归一化为标准 Pi AssistantMessageEventStream
 */
export function createOpenAiCompatStreamFn(requestFn, { onStepStart } = {}) {
  return (model, context, options = {}) => {
    const stream = createAssistantMessageEventStream();
    (async () => {
      const output = {
        role: 'assistant',
        content: [],
        api: model.api || 'openai-completions',
        provider: model.provider || 'direct',
        model: model.id || 'custom',
        usage: zeroPiUsage(),
        stopReason: 'pending',
        timestamp: Date.now(),
      };

      try {
        options.signal?.throwIfAborted?.();
        onStepStart?.();
        const { messages, tools } = convertPiContextToOpenAI(context, model);
        const payload = {
          messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(tools?.length ? { tools } : {}),
          ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        };

        const response = await requestFn(payload, options.signal);
        options.signal?.throwIfAborted?.();
        if (!response || response.ok === false) {
          throw new Error(`模型请求失败：HTTP ${response?.status ?? '未知'}`);
        }

        const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
        stream.push({ type: 'start', partial: output });

        if (contentType.includes('application/json') || !response.body?.getReader) {
          const data = await response.json();
          if (data?.error) {
            throw new Error(`模型响应错误：${errorText(data.error.message ?? data.error)}`);
          }
          const choice = data?.choices?.[0];
          if (!choice) throw new Error('模型响应缺少 choices');
          const msg = choice.message || {};
          if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) {
            const idx = output.content.length;
            output.content.push({ type: 'thinking', thinking: msg.reasoning_content });
            stream.push({ type: 'thinking_start', contentIndex: idx, partial: output });
            stream.push({ type: 'thinking_delta', contentIndex: idx, delta: msg.reasoning_content, partial: output });
            stream.push({ type: 'thinking_end', contentIndex: idx, content: msg.reasoning_content, partial: output });
          }
          if (typeof msg.content === 'string' && msg.content) {
            const idx = output.content.length;
            output.content.push({ type: 'text', text: msg.content });
            stream.push({ type: 'text_start', contentIndex: idx, partial: output });
            stream.push({ type: 'text_delta', contentIndex: idx, delta: msg.content, partial: output });
            stream.push({ type: 'text_end', contentIndex: idx, content: msg.content, partial: output });
          }
          const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
          if (calls.length > MAX_CALLS_PER_STEP) throw new Error('单步工具调用过多');
          const seenIds = new Set();
          for (const rawCall of calls) {
            const id = rawCall?.id || '';
            const name = rawCall?.function?.name || '';
            const rawArgs = rawCall?.function?.arguments ?? '';
            if (!id || !name || seenIds.has(id)) throw new Error('模型返回了无效或重复的工具调用');
            seenIds.add(id);
            const argStream = new ToolCallArgumentsStream();
            if (typeof rawArgs === 'string' && rawArgs) argStream.append(rawArgs);
            const finished = argStream.finish();
            const tc = {
              type: 'toolCall',
              id,
              name,
              arguments: finished.arguments || {},
              ...(finished.argumentsError ? { argumentsError: finished.argumentsError } : {}),
            };
            const idx = output.content.length;
            output.content.push(tc);
            stream.push({ type: 'toolcall_start', contentIndex: idx, partial: output });
            stream.push({ type: 'toolcall_end', contentIndex: idx, toolCall: tc, partial: output });
          }
          const parsedUsage = parseOpenAiUsage(data.usage);
          if (parsedUsage) output.usage = parsedUsage;
          const finish = mapFinishReason(choice.finish_reason || (calls.length ? 'tool_calls' : 'stop'));
          if (finish === 'error') {
            throw new Error(`模型终止异常：${choice.finish_reason}`);
          }
          output.stopReason = finish;
          stream.push({ type: 'done', reason: finish, message: output });
          stream.end();
          return;
        }

        // SSE 流式解析（完整支持 UTF-8 跨块碎片、多 index 工具参数拼接与推理增量）
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let dataLines = [];
        let sawDone = false;
        let finishReason = null;
        let textIdx = -1;
        let thinkingIdx = -1;
        const toolByIndex = new Map(); // stream index -> { contentIndex, tc, argStream }

        const dispatch = () => {
          if (!dataLines.length) return;
          const rawData = dataLines.join('\n');
          dataLines = [];
          if (rawData === '[DONE]') {
            sawDone = true;
            return;
          }
          let chunk;
          try {
            chunk = JSON.parse(rawData);
          } catch (err) {
            throw new Error(`模型响应格式错误：${errorText(err)}`);
          }
          if (chunk?.error) {
            throw new Error(`模型响应错误：${errorText(chunk.error.message ?? chunk.error)}`);
          }
          if (chunk?.usage) {
            const u = parseOpenAiUsage(chunk.usage);
            if (u) output.usage = u;
          }
          const choice = chunk?.choices?.[0];
          if (!choice) return;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta || {};

          const reasoningDelta = typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
          if (reasoningDelta) {
            if (thinkingIdx === -1) {
              thinkingIdx = output.content.length;
              output.content.push({ type: 'thinking', thinking: '' });
              stream.push({ type: 'thinking_start', contentIndex: thinkingIdx, partial: output });
            }
            output.content[thinkingIdx].thinking += reasoningDelta;
            stream.push({ type: 'thinking_delta', contentIndex: thinkingIdx, delta: reasoningDelta, partial: output });
          }

          if (typeof delta.content === 'string' && delta.content) {
            if (textIdx === -1) {
              textIdx = output.content.length;
              output.content.push({ type: 'text', text: '' });
              stream.push({ type: 'text_start', contentIndex: textIdx, partial: output });
            }
            output.content[textIdx].text += delta.content;
            stream.push({ type: 'text_delta', contentIndex: textIdx, delta: delta.content, partial: output });
          }

          for (const part of delta.tool_calls || []) {
            if (!Number.isInteger(part?.index) || part.index < 0) {
              throw new Error('模型响应中的工具调用 index 无效');
            }
            let entry = toolByIndex.get(part.index);
            if (!entry) {
              const tc = {
                type: 'toolCall',
                id: part.id || '',
                name: part.function?.name || '',
                arguments: {},
              };
              const contentIndex = output.content.length;
              output.content.push(tc);
              entry = { contentIndex, tc, argStream: new ToolCallArgumentsStream(), started: false };
              toolByIndex.set(part.index, entry);
            } else {
              if (part.id) entry.tc.id = part.id;
              if (part.function?.name) entry.tc.name += part.function.name;
            }
            if (!entry.started && entry.tc.name) {
              entry.started = true;
              stream.push({ type: 'toolcall_start', contentIndex: entry.contentIndex, partial: output });
            }
            if (part.function?.arguments !== undefined) {
              if (typeof part.function.arguments !== 'string') {
                throw new Error('模型返回的工具参数不是字符串');
              }
              if (part.function.arguments) {
                entry.tc.arguments = entry.argStream.append(part.function.arguments);
                stream.push({
                  type: 'toolcall_delta',
                  contentIndex: entry.contentIndex,
                  delta: part.function.arguments,
                  partial: output,
                });
              }
            }
          }
        };

        const consumeLine = (line) => {
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line === '') dispatch();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
        };

        const consumeLines = () => {
          let nl;
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            consumeLine(line);
          }
        };

        try {
          while (!sawDone) {
            const { done, value } = await reader.read();
            if (done) break;
            options.signal?.throwIfAborted?.();
            buffer += decoder.decode(value, { stream: true });
            consumeLines();
          }
          if (!sawDone) {
            buffer += decoder.decode();
            consumeLines();
            if (buffer) consumeLine(buffer);
            dispatch();
          }
        } finally {
          reader.releaseLock();
        }

        if (!sawDone) throw new Error('模型响应流意外中断');

        if (thinkingIdx !== -1) {
          stream.push({
            type: 'thinking_end',
            contentIndex: thinkingIdx,
            content: output.content[thinkingIdx].thinking,
            partial: output,
          });
        }
        if (textIdx !== -1) {
          stream.push({
            type: 'text_end',
            contentIndex: textIdx,
            content: output.content[textIdx].text,
            partial: output,
          });
        }

        // 按 stream index 排序整理工具调用，保障多 index 顺序一致且无重复 ID
        const orderedTools = [...toolByIndex.entries()].sort(([a], [b]) => a - b);
        if (orderedTools.length > MAX_CALLS_PER_STEP) throw new Error('单步工具调用过多');
        const seenIds = new Set();
        const normalizedContent = output.content.filter((b) => b.type !== 'toolCall');
        for (const [, entry] of orderedTools) {
          if (!entry.tc.id || !entry.tc.name || seenIds.has(entry.tc.id)) {
            throw new Error('模型返回了无效或重复的工具调用');
          }
          seenIds.add(entry.tc.id);
          const finished = entry.argStream.finish();
          entry.tc.arguments = finished.arguments || {};
          if (finished.argumentsError) entry.tc.argumentsError = finished.argumentsError;
          const idx = normalizedContent.length;
          normalizedContent.push(entry.tc);
          if (!entry.started) {
            stream.push({ type: 'toolcall_start', contentIndex: idx, partial: output });
          }
          stream.push({ type: 'toolcall_end', contentIndex: idx, toolCall: entry.tc, partial: output });
        }
        output.content = normalizedContent;

        const mapped = mapFinishReason(finishReason || (orderedTools.length ? 'tool_calls' : 'stop'));
        if (mapped === 'error') {
          throw new Error(`模型终止异常：${finishReason}`);
        }
        output.stopReason = mapped;
        stream.push({ type: 'done', reason: mapped, message: output });
        stream.end();
      } catch (err) {
        const aborted = Boolean(options.signal?.aborted);
        output.stopReason = aborted ? 'aborted' : 'error';
        output.errorMessage = errorText(err);
        stream.push({
          type: 'error',
          reason: aborted ? 'aborted' : 'error',
          error: output,
        });
        stream.end();
      }
    })();
    return stream;
  };
}

/**
 * 服务端模式（magpie / newapi）：通过 pi-agent-core 原生 streamProxy() 桥接至 POST /api/stream
 */
export function createServerProxyStreamFn({ proxyUrl, onStepStart } = {}) {
  const baseUrl = proxyUrl || (typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1');
  return (model, context, options = {}) => {
    onStepStart?.();
    return streamProxy(model, context, {
      ...options,
      proxyUrl: baseUrl,
      authToken: PROXY_AUTH_MARKER,
    });
  };
}

/**
 * 折叠较早轮次中的大体积只读工具返回，保留最近 2 个助手轮次与当前用户任务
 */
export function compactPiMessages(messages, isReadOnly, contextWindow = 128000, contextState = null, extra = {}) {
  return compactDomainContext(messages, contextState, { isReadOnly, contextWindow, ...extra });
}

/**
 * 将历史 OpenAI 风格简明消息（user/assistant）转为 Pi AgentMessage[]
 */
export function historyToPiMessages(messages) {
  let systemPrompt = '';
  const piMessages = [];
  const now = Date.now();
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system') {
      systemPrompt = systemPrompt ? `${systemPrompt}\n\n${m.content}` : String(m.content || '');
    } else if (m.role === 'user') {
      piMessages.push({
        role: 'user',
        content: m.content ?? '',
        timestamp: m.timestamp || now,
      });
    } else if (m.role === 'assistant') {
      const content = [];
      if (typeof m.content === 'string' && m.content) {
        content.push({ type: 'text', text: m.content });
      } else if (Array.isArray(m.content)) {
        content.push(...m.content);
      }
      piMessages.push({
        role: 'assistant',
        content,
        api: m.api || 'openai-completions',
        provider: m.provider || 'direct',
        model: m.model || 'history',
        usage: m.usage || zeroPiUsage(),
        stopReason: m.stopReason || 'stop',
        timestamp: m.timestamp || now,
      });
    }
  }
  return { systemPrompt, piMessages };
}

/**
 * 统一入口：基于 @earendil-works/pi-agent-core 驱动一轮钱塘化韵 Agent 任务
 */
export async function runPiAgent({
  messages,
  tools = [],
  execute,
  request,
  sessionConfig = null,
  contextState = null,
  proxyUrl,
  signal,
  onEvent = () => {},
  isReadOnly = null,
  beforeToolCall = null,
  maxSteps = 28,
  contextWindow = null,
  maxTokens = 128000, // 兼容旧调用方：作为单次上下文上限默认回退，绝不再作为累计消费硬锁
  maxCumulativeTokens = null,
  timeoutMs = 240000,
  sessionId,
}) {
  if (!Array.isArray(messages) || !messages.length) throw new Error('messages 必须是非空数组');
  if (!Array.isArray(tools)) throw new Error('tools 必须是数组');
  if (typeof execute !== 'function') throw new Error('必须提供 execute 函数');
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('maxSteps 必须是正整数');
  if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new Error('maxTokens 必须是正整数');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs 必须是正数');

  // 严格区分：单次模型上下文窗口 vs 整轮累计消费安全熔断线
  const effectiveContextWindow = Math.max(
    4096,
    Number(contextWindow) || Number(sessionConfig?.capabilities?.context) || maxTokens || 128000,
  );
  const singleRequestCap = maxTokens
    ? Math.min(effectiveContextWindow, Math.max(4096, maxTokens))
    : effectiveContextWindow;
  const cumulativeSafetyFuse = Number.isInteger(maxCumulativeTokens) && maxCumulativeTokens > 0
    ? maxCumulativeTokens
    : Math.max(1_500_000, effectiveContextWindow * 12);

  let { systemPrompt, piMessages } = historyToPiMessages(messages);
  const lastMsg = piMessages.at(-1);
  if (!lastMsg || lastMsg.role !== 'user') {
    throw new Error('messages 中缺少当前 user 任务');
  }
  const initialHistory = piMessages.slice(0, -1);

  // 可暂停超时器：等待用户审批或 ask_user 时不消耗执行超时预算
  const controller = new AbortController();
  let timedOut = false;
  let stepLimitHit = false;
  let budgetLimitHit = false;
  let fatalError = null;
  let agentRef = null;

  const abortFromOutside = () => {
    controller.abort(signal?.reason);
    agentRef?.abort();
  };
  if (signal?.aborted) abortFromOutside();
  else signal?.addEventListener('abort', abortFromOutside, { once: true });

  let remainingMs = timeoutMs;
  let timerStartedAt = Date.now();
  let timerPaused = false;
  let timer = null;
  const armTimer = () => {
    clearTimeout(timer);
    if (timerPaused || controller.signal.aborted) return;
    timerStartedAt = Date.now();
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      agentRef?.abort();
    }, Math.max(1, remainingMs));
  };
  const pauseTimeout = () => {
    if (timerPaused) return;
    timerPaused = true;
    remainingMs = Math.max(1, remainingMs - (Date.now() - timerStartedAt));
    clearTimeout(timer);
    timer = null;
  };
  const resumeTimeout = () => {
    if (!timerPaused) return;
    timerPaused = false;
    armTimer();
  };
  armTimer();

  const timeoutControls = { pauseTimeout, resumeTimeout };

  // Token 统计聚合：严格区分【整轮任务累计消耗】与【单次请求上下文窗口占用】
  const totalUsage = {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    cache_read_tokens: 0,
    reasoning_tokens: 0,
    estimated: false,
  };
  let lastRequestPromptTokens = 0;
  let peakContextTokens = 0;
  let lastContextBreakdown = null;
  const stepMetrics = [];
  let steps = 0;
  const executedCallIds = new Set();
  const toolTrace = [];
  const activeToolMap = new Map();
  let toolsDirty = false;

  const publicUsage = () => ({
    prompt_tokens: totalUsage.prompt_tokens,
    completion_tokens: totalUsage.completion_tokens,
    total_tokens: totalUsage.total_tokens,
    ...(totalUsage.cache_read_tokens ? { cache_read_tokens: totalUsage.cache_read_tokens } : {}),
    ...(totalUsage.reasoning_tokens ? { reasoning_tokens: totalUsage.reasoning_tokens } : {}),
    ...(totalUsage.estimated ? { estimated: true } : {}),
    last_context_tokens: lastRequestPromptTokens,
    peak_context_tokens: peakContextTokens,
    context_window: effectiveContextWindow,
  });

  // 适配钱塘 Tool Registry -> Pi AgentTool（支持 discover_tools 运行时动态挂载新工具组）
  const wrapSpec = (spec) => {
    const fn = spec.function || spec;
    const name = fn.name;
    const readOnly = typeof isReadOnly === 'function' ? Boolean(isReadOnly(name)) : false;
    return {
      name,
      label: name,
      description: fn.description || '',
      parameters: fn.parameters || { type: 'object', properties: {} },
      executionMode: readOnly ? 'parallel' : 'sequential',
      async execute(toolCallId, params, toolSignal) {
        controller.signal.throwIfAborted();
        if (executedCallIds.has(toolCallId)) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: '重复的工具调用已被跳过' }) }],
            details: { duplicate: true },
          };
        }
        executedCallIds.add(toolCallId);

        const started = Date.now();
        let rawResult;
        try {
          rawResult = await execute(name, params || {}, toolSignal || controller.signal, {
            callId: toolCallId,
            pauseTimeout,
            resumeTimeout,
            activateTools: (extraSpecs) => {
              if (!Array.isArray(extraSpecs) || !extraSpecs.length || !agentRef) return [];
              const added = [];
              for (const s of extraSpecs) {
                const n = s?.function?.name || s?.name;
                if (!n || activeToolMap.has(n)) continue;
                const wrapped = wrapSpec(s);
                activeToolMap.set(n, wrapped);
                added.push(n);
              }
              if (added.length) {
                toolsDirty = true;
                if (agentRef?.state) agentRef.state.tools = [...activeToolMap.values()];
              }
              return added;
            },
            // Only the trusted session may replace the profile. Pi exposes
            // state.systemPrompt as a getter and keeps tool deltas in messages.
            replaceContext: (next) => {
              const wrapped = next.tools.map(wrapSpec);
              activeToolMap.clear();
              for (const tool of wrapped) activeToolMap.set(tool.name, tool);
              systemPrompt = next.systemPrompt;
              toolsDirty = true;
              agentRef.state.tools = wrapped;
            },
            getActiveToolNames: () => [...activeToolMap.keys()],
          });
        } catch (err) {
          resumeTimeout();
          if (controller.signal.aborted || err?.name === 'AbortError') throw err;
          const errObj = { error: `工具执行失败：${errorText(err)}` };
          const durationMs = Math.max(0, Date.now() - started);
          toolTrace.push({ callId: toolCallId, name, ok: false, durationMs, error: errObj.error });
          contextState?.recordToolOutcome?.(name, params, errObj, { isError: true });
          return {
            content: [{ type: 'text', text: JSON.stringify(errObj) }],
            details: { rawResult: errObj, durationMs },
            isError: true,
          };
        } finally {
          resumeTimeout();
        }

        const durationMs = Math.max(0, Date.now() - started);
        // 支持 P3.2 多模态工具直接返回 { __piContent: [...], data: {...} }，同时 100% 兼容现有 JSON 返回值
        let contentBlocks;
        let summaryResult = rawResult;
        if (rawResult && typeof rawResult === 'object' && Array.isArray(rawResult.__piContent)) {
          contentBlocks = rawResult.__piContent;
          summaryResult = rawResult.data ?? { ok: true };
        } else {
          const jsonStr = JSON.stringify(rawResult);
          if (jsonStr === undefined) {
            throw new Error('返回值不是合法 JSON');
          }
          const limit = name === 'read_exam_pages' ? 32000 : TOOL_RESULT_LIMIT;
          contentBlocks = [{ type: 'text', text: truncateToolText(jsonStr, limit) }];
        }

        const isErr = Boolean(summaryResult?.error || summaryResult?.denied);
        toolTrace.push({ callId: toolCallId, name, ok: !isErr, durationMs });
        contextState?.recordToolOutcome?.(name, params, summaryResult, { isError: isErr });
        return {
          content: contentBlocks,
          details: { rawResult: summaryResult, durationMs },
          isError: isErr,
        };
      },
    };
  };

  for (const spec of tools) {
    const wrapped = wrapSpec(spec);
    activeToolMap.set(wrapped.name, wrapped);
  }
  const piTools = [...activeToolMap.values()];
  const getValidToolNames = () => [...activeToolMap.keys()];

  const useServerProxy = Boolean(
    !request && sessionConfig && (sessionConfig.provider === 'magpie' || sessionConfig.provider === 'newapi'),
  );
  const modelId = sessionConfig
    ? (sessionConfig.provider === 'direct' ? sessionConfig.model : (sessionConfig.selectedModel || 'auto'))
    : 'custom';
  const piModel = {
    id: modelId || 'auto',
    name: modelId || 'auto',
    api: 'openai-completions',
    provider: useServerProxy ? sessionConfig.provider : 'direct',
    baseUrl: '',
    reasoning: false,
    input: sessionConfig?.vision ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: effectiveContextWindow,
    maxTokens: Math.min(8192, Math.max(512, Math.floor(effectiveContextWindow * 0.15))),
  };

  const onStepStart = () => {
    if (steps >= maxSteps) {
      stepLimitHit = true;
      throw new Error(`达到最大步数 ${maxSteps}`);
    }
    if (totalUsage.total_tokens >= cumulativeSafetyFuse) {
      budgetLimitHit = true;
      throw new Error(`累计任务消耗已触发安全熔断上限 ${cumulativeSafetyFuse}`);
    }
  };

  const streamFn = useServerProxy
    ? createServerProxyStreamFn({ proxyUrl, onStepStart })
    : createOpenAiCompatStreamFn(request, { onStepStart });

  const agent = new Agent({
    initialState: {
      systemPrompt,
      model: piModel,
      tools: piTools,
      messages: initialHistory,
    },
    streamFn,
    sessionId,
    maxTokens: Math.min(8192, Math.max(512, Math.floor(effectiveContextWindow * 0.15))),
    toolExecution: 'parallel',
    prepareNextTurnWithContext: ({ context: curCtx }) => {
      if (!toolsDirty) return undefined;
      toolsDirty = false;
      return {
        context: {
          ...curCtx,
          tools: [...activeToolMap.values()],
        },
      };
    },
    transformContext: async (ctxMessages) => {
      if (steps >= maxSteps) {
        stepLimitHit = true;
        throw new Error(`达到最大步数 ${maxSteps}`);
      }
      if (totalUsage.total_tokens >= cumulativeSafetyFuse) {
        budgetLimitHit = true;
        throw new Error(`累计任务消耗已触发安全熔断上限 ${cumulativeSafetyFuse}`);
      }
      // 兼容 pi-agent-core@1.10.0 默认英文 "Tool X not found"：补充可用工具白名单帮助模型自纠
      const enriched = ctxMessages.map((m) => {
        if (m?.role !== 'toolResult' || !m.isError || !Array.isArray(m.content)) return m;
        const txt = extractTextFromBlocks(m.content);
        const hit = txt.match(/^Tool\s+(.+?)\s+not found$/);
        if (!hit) return m;
        const names = getValidToolNames();
        const hint = names.includes('discover_tools') ? '（如需未挂载的分组工具，可先调用 discover_tools 按需启用）' : '';
        return {
          ...m,
          content: [
            {
              type: 'text',
              text: `未知工具 "${hit[1]}"。当前已挂载的钱塘化韵工具：${names.join('、')}${hint}。请改用可用工具。`,
            },
          ],
        };
      });
      const currentToolDefs = [...activeToolMap.values()].map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));
      // Flatten tool declaration deltas to the current set. A stale declaration
      // must not survive compaction or reappear after a document-kind switch.
      const activeMessages = [
        { role: 'system', content: systemPrompt, toolsAdded: currentToolDefs, timestamp: enriched[0]?.timestamp || Date.now() },
        ...enriched.filter(m => m.role !== 'system')
      ];
      const compacted = compactPiMessages(activeMessages, isReadOnly, singleRequestCap, contextState, {
        systemPrompt,
        tools: currentToolDefs,
        step: steps + 1,
      });
      lastContextBreakdown = analyzeContextBreakdown({
        systemPrompt,
        tools: currentToolDefs,
        messages: compacted,
        contextWindow: effectiveContextWindow,
      });
      onEvent({type:'context',step:steps+1,model:piModel.id,contextWindow:effectiveContextWindow,
        maxTokens:piModel.maxTokens,maxSteps,timeoutMs,cumulativeSafetyFuse,
        systemPrompt,tools:currentToolDefs.map(t=>t.name),breakdown:lastContextBreakdown,
        messages:compacted.map(m=>({role:m.role,name:m.toolName}))});
      return compacted;
    },
    missingToolError: (toolCall) =>
      `未知工具 "${toolCall?.name || ''}"。当前已挂载的钱塘化韵工具：${getValidToolNames().join('、')}。请改用上述可用工具之一。`,
    beforeToolCall: async ({ toolCall }) => {
      controller.signal.throwIfAborted();
      if (executedCallIds.has(toolCall.id)) {
        return { block: true, reason: '重复的工具调用已被拦截' };
      }
      if (typeof beforeToolCall !== 'function') return undefined;
      try {
        const verdict = await beforeToolCall({ toolCall, ...timeoutControls });
        if (verdict?.block) {
          const reason = verdict.reason || '权限网关已拦截该操作';
          toolTrace.push({ callId: toolCall.id, name: toolCall.name, ok: false, denied: true, reason });
          return {
            block: true,
            reason: JSON.stringify({ ok: false, denied: true, error: reason }),
            ...(verdict.terminate ? { terminate: true } : {}),
          };
        }
      } finally {
        resumeTimeout();
      }
      return undefined;
    },
  });
  agentRef = agent;

  let finalText = '';
  let finalStopReason = 'stop';

  const unsubscribe = agent.subscribe((ev) => {
    if (controller.signal.aborted) return;

    if (ev.type === 'message_update') {
      const ae = ev.assistantMessageEvent;
      if (ae?.type === 'text_delta' && ae.delta) {
        onEvent({ type: 'delta', text: ae.delta });
      } else if (ae?.type === 'thinking_delta' && ae.delta) {
        onEvent({ type: 'thinking', text: ae.delta });
      }
      return;
    }

    if (ev.type === 'tool_execution_start') {
      onEvent({
        type: 'call',
        callId: ev.toolCallId,
        name: ev.toolName,
        args: ev.args || {},
      });
      return;
    }

    if (ev.type === 'tool_execution_end') {
      const details = ev.result?.details;
      let resultObj = details?.rawResult;
      if (resultObj === undefined) {
        const txt = extractTextFromBlocks(ev.result?.content);
        try {
          resultObj = txt ? JSON.parse(txt) : { ok: !ev.isError };
        } catch {
          resultObj = ev.isError ? { error: txt || '工具执行失败' } : { text: txt };
        }
      }
      if (ev.isError && resultObj && !resultObj.error && !resultObj.denied) {
        const txt = extractTextFromBlocks(ev.result?.content);
        if (/拒绝|拦截|权限/.test(txt)) resultObj = { denied: true, error: txt };
        else resultObj = { error: txt || '工具执行失败' };
      }
      onEvent({
        type: 'result',
        callId: ev.toolCallId,
        name: ev.toolName,
        result: resultObj,
        durationMs: details?.durationMs || 0,
        isError: Boolean(ev.isError),
      });
      return;
    }

    if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
      steps++;
      const msg = ev.message;
      finalStopReason = msg.stopReason || 'stop';
      const u = msg.usage;
      const reportedTotal = (u?.totalTokens || 0) || ((u?.input || 0) + (u?.output || 0) + (u?.cacheRead || 0) + (u?.cacheWrite || 0));
      if (reportedTotal > 0) {
        const promptPart = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
        const compPart = u.output || 0;
        lastRequestPromptTokens = promptPart;
        if (promptPart > peakContextTokens) peakContextTokens = promptPart;
        totalUsage.prompt_tokens += promptPart;
        totalUsage.completion_tokens += compPart;
        totalUsage.total_tokens += reportedTotal;
        totalUsage.cache_read_tokens += u.cacheRead || 0;
        totalUsage.reasoning_tokens += u.reasoning || 0;
        stepMetrics.push({
          step: steps,
          singlePromptTokens: promptPart,
          singleOutputTokens: compPart,
          cacheReadTokens: u.cacheRead || 0,
          reasoningTokens: u.reasoning || 0,
          estimatedContextTokens: lastContextBreakdown?.totalEstimatedTokens || 0,
          visionFramesResident: lastContextBreakdown?.visionFramesResident || 0,
        });
      } else {
        const estPrompt = lastContextBreakdown?.totalEstimatedTokens || tokenEstimate(agent.state.messages);
        const estComp = tokenEstimate(msg.content);
        lastRequestPromptTokens = estPrompt;
        if (estPrompt > peakContextTokens) peakContextTokens = estPrompt;
        totalUsage.prompt_tokens += estPrompt;
        totalUsage.completion_tokens += estComp;
        totalUsage.total_tokens += estPrompt + estComp;
        totalUsage.estimated = true;
        stepMetrics.push({
          step: steps,
          singlePromptTokens: estPrompt,
          singleOutputTokens: estComp,
          cacheReadTokens: 0,
          reasoningTokens: 0,
          estimatedContextTokens: estPrompt,
          visionFramesResident: lastContextBreakdown?.visionFramesResident || 0,
          estimated: true,
        });
      }
      onEvent({ type: 'usage', usage: publicUsage(), contextBreakdown: lastContextBreakdown });

      if (msg.stopReason === 'error') {
        fatalError = new Error(msg.errorMessage || '模型响应失败');
      } else if (msg.stopReason === 'length' && !msg.content?.some((c) => c.type === 'toolCall')) {
        fatalError = new Error('模型输出因长度限制被截断');
      } else if (totalUsage.total_tokens > cumulativeSafetyFuse) {
        budgetLimitHit = true;
        fatalError = new Error(`累计任务消耗已触发安全熔断上限 ${cumulativeSafetyFuse}`);
        agent.abort();
      } else if (!msg.content?.some((c) => c.type === 'toolCall')) {
        finalText = extractTextFromBlocks(msg.content);
      }
    }
  });

  try {
    await agent.prompt(lastMsg);

    if (timedOut) throw new Error('操作超时');
    if (signal?.aborted) throw new Error('操作已取消');
    if (stepLimitHit) throw new Error(`达到最大步数 ${maxSteps}`);
    if (budgetLimitHit) throw new Error(`累计任务消耗已触发安全熔断上限 ${cumulativeSafetyFuse}`);
    if (fatalError) throw fatalError;
    if (agent.state.errorMessage) {
      throw new Error(agent.state.errorMessage);
    }

    const lastAssistant = [...agent.state.messages].reverse().find((m) => m.role === 'assistant');
    if (!finalText && lastAssistant) {
      finalText = extractTextFromBlocks(lastAssistant.content);
    }
    if (lastAssistant?.stopReason === 'length') {
      throw new Error('模型输出因长度限制被截断');
    }

    return {
      text: finalText,
      messages: agent.state.messages,
      piMessages: agent.state.messages,
      usage: publicUsage(),
      contextMetrics: {
        modelContextWindow: effectiveContextWindow,
        singleRequestCap,
        lastRequestPromptTokens,
        peakContextTokens,
        lastBreakdown: lastContextBreakdown,
        compactionEvents: contextState?.compactionEvents || [],
        stepMetrics,
      },
      steps,
      stopReason: finalStopReason,
      toolTrace,
    };
  } catch (err) {
    if (timedOut) throw new Error('操作超时');
    if (signal?.aborted) throw new Error('操作已取消');
    if (stepLimitHit) throw new Error(`达到最大步数 ${maxSteps}`);
    if (budgetLimitHit) throw new Error(`累计任务消耗已触发安全熔断上限 ${cumulativeSafetyFuse}`);
    const msg = errorText(err);
    if (/[\u3400-\u9fff]/.test(msg)) throw err;
    throw new Error(`Agent 运行失败：${msg}`);
  } finally {
    unsubscribe();
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromOutside);
  }
}
