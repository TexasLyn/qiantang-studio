const TOOL_RESULT_LIMIT = 6000;

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function tokenEstimate(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  let units = 0;
  for (const char of text) units += (char.codePointAt(0) > 127 ? 4 : 1);
  return Math.max(1, Math.ceil(units / 4));
}

function validTokens(value) {
  return Number.isFinite(value) && value >= 0;
}

function normalizeUsage(raw, promptEstimate, completionEstimate) {
  let estimated = false;
  let prompt_tokens = raw?.prompt_tokens;
  let completion_tokens = raw?.completion_tokens;
  if (!validTokens(prompt_tokens)) {
    prompt_tokens = promptEstimate;
    estimated = true;
  }
  if (!validTokens(completion_tokens)) {
    completion_tokens = completionEstimate;
    estimated = true;
  }
  prompt_tokens = Math.floor(prompt_tokens);
  completion_tokens = Math.floor(completion_tokens);
  const total_tokens = validTokens(raw?.total_tokens)
    ? Math.floor(raw.total_tokens)
    : prompt_tokens + completion_tokens;
  return { prompt_tokens, completion_tokens, total_tokens, estimated };
}

function truncateToolResult(text,limit=TOOL_RESULT_LIMIT) {
  if (text.length <= limit) return text;
  const suffix = '...[已截断]';
  let head = text.slice(0, limit - suffix.length);
  if (/[\uD800-\uDBFF]/.test(head.at(-1))) head = head.slice(0, -1);
  return head + suffix;
}

function contextUnits(messages, taskMessage) {
  const systems = messages.filter(message => message.role === 'system');
  const rest = messages.filter(message => message.role !== 'system');
  const units = [];
  let index = 0;

  const takeAssistantGroup = () => {
    const group = [rest[index++]];
    if (group[0].role === 'assistant' && group[0].tool_calls?.length) {
      while (index < rest.length && rest[index].role === 'tool') group.push(rest[index++]);
    }
    return group;
  };

  while (index < rest.length) {
    const message = rest[index];
    if (message === taskMessage) {
      units.push([message]);
      index++;
    } else if (message.role === 'user') {
      const unit = [message];
      index++;
      while (index < rest.length && rest[index].role !== 'user' && rest[index] !== taskMessage) {
        unit.push(...takeAssistantGroup());
      }
      units.push(unit);
    } else {
      units.push(takeAssistantGroup());
    }
  }
  return { systems, units };
}

function trimContext(messages, taskMessage, budget) {
  const { systems, units } = contextUnits(messages, taskMessage);
  const selected = new Set();
  let used = tokenEstimate(systems);
  const taskIndex = units.findIndex(unit => unit.includes(taskMessage));
  if (taskIndex >= 0) {
    selected.add(taskIndex);
    used += tokenEstimate(units[taskIndex]);
  }
  for (let index = units.length - 1; index >= 0; index--) {
    if (selected.has(index)) continue;
    const cost = tokenEstimate(units[index]);
    if(index===units.length-1&&units[index].at(-1)?.role==='tool'&&used+cost>budget)throw Error('token 预算不足，无法保留最新工具结果');
    if (used + cost <= budget) {
      selected.add(index);
      used += cost;
    }
  }
  return [
    ...systems,
    ...units.filter((_, index) => selected.has(index)).flat()
  ];
}

function mergeStreamCall(calls, part) {
  if (!Number.isInteger(part?.index) || part.index < 0) {
    throw new Error('模型响应中的工具调用 index 无效');
  }
  if (!calls.has(part.index)) {
    calls.set(part.index, { id: '', name: '', arguments: '' });
  }
  const call = calls.get(part.index);
  if (part.id) call.id = part.id;
  if (part.function?.name) call.name += part.function.name;
  if (part.function?.arguments !== undefined) {
    if (typeof part.function.arguments !== 'string') {
      throw new Error('模型返回的工具参数不是字符串');
    }
    call.arguments += part.function.arguments;
  }
}

async function readEventStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const calls = new Map();
  let buffer = '';
  let dataLines = [];
  let text = '';
  let usage;
  let finishReason;
  let sawDone = false;

  const dispatch = () => {
    if (!dataLines.length) return;
    const data = dataLines.join('\n');
    dataLines = [];
    if (data === '[DONE]') {
      sawDone = true;
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch (error) {
      throw new Error(`模型响应格式错误：${errorText(error)}`);
    }
    if (chunk.error) throw new Error(`模型响应错误：${errorText(chunk.error.message ?? chunk.error)}`);
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (typeof delta?.content === 'string' && delta.content) {
      text += delta.content;
      onEvent({ type: 'delta', text: delta.content });
    }
    for (const part of delta?.tool_calls ?? []) mergeStreamCall(calls, part);
  };

  const consumeLine = line => {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line === '') dispatch();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  };

  const consumeLines = () => {
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      consumeLine(line);
    }
  };

  try {
    while (!sawDone) {
      const { done, value } = await reader.read();
      if (done) break;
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
  if (finishReason === 'length') throw new Error('模型输出因长度限制被截断');
  return {
    text,
    calls: [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call),
    usage,
    finishReason
  };
}

async function readModelResponse(response, onEvent) {
  if (!response || response.ok === false) {
    throw new Error(`模型请求失败：HTTP ${response?.status ?? '未知'}`);
  }
  const contentType = response.headers?.get?.('content-type') ?? '';
  if (contentType.includes('application/json') || !response.body?.getReader) {
    const data = await response.json();
    if (data.error) throw new Error(`模型响应错误：${errorText(data.error.message ?? data.error)}`);
    const choice = data.choices?.[0];
    if (!choice) throw new Error('模型响应缺少 choices');
    if (choice.finish_reason === 'length') throw new Error('模型输出因长度限制被截断');
    const message = choice.message ?? {};
    const text = typeof message.content === 'string' ? message.content : '';
    if (text) onEvent({ type: 'delta', text });
    const calls = (message.tool_calls ?? []).map(call => ({
      id: call.id ?? '',
      name: call.function?.name ?? '',
      arguments: call.function?.arguments ?? ''
    }));
    return { text, calls, usage: data.usage, finishReason: choice.finish_reason };
  }
  return readEventStream(response, onEvent);
}

function prepareCalls(calls) {
  const ids = new Set();
  return calls.map(call => {
    if (!call.id || !call.name || ids.has(call.id)) {
      throw new Error('模型返回了无效或重复的工具调用');
    }
    ids.add(call.id);
    if (typeof call.arguments !== 'string') throw new Error(`工具 ${call.name} 参数格式错误`);
    let args;
    try {
      args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
    } catch {
      throw new Error(`工具 ${call.name} 参数 JSON 解析失败`);
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error(`工具 ${call.name} 参数必须是 JSON 对象`);
    }
    return { ...call, args };
  });
}

export async function runAgent({
  messages,
  tools = [],
  execute,
  request,
  signal,
  onEvent = () => {},
  isReadOnly = null,
  maxSteps = 10,
  maxTokens = 32000,
  repairArguments = false,
  timeoutMs = 120000
}) {
  if (!Array.isArray(messages) || !messages.length) throw new Error('messages 必须是非空数组');
  if (!Array.isArray(tools)) throw new Error('tools 必须是数组');
  if (typeof execute !== 'function' || typeof request !== 'function') {
    throw new Error('必须提供 execute 和 request 函数');
  }
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('maxSteps 必须是正整数');
  if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new Error('maxTokens 必须是正整数');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeoutMs 必须是正数');
  let repairCount=0,repairHint=''
  const taskMessage = [...messages].reverse().find(message => message.role === 'user');
  if (!taskMessage) throw new Error('messages 中缺少当前 user 任务');

  const controller = new AbortController();
  let timedOut = false;
  const abortFromOutside = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromOutside();
  else signal?.addEventListener('abort', abortFromOutside, { once: true });

  // 支持等待人工交互时暂停计时，避免用户思考/审阅消耗执行超时预算。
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

  // 工具和自定义适配器可能不监听 AbortSignal，任务本身必须仍可及时结束。
  function cancellable(work) {
    const {signal}=controller;
    signal.throwIfAborted();
    let stop;
    const cancelled=new Promise((_,reject)=>{
      stop=()=>reject(signal.reason);
      signal.addEventListener('abort',stop,{once:true});
    });
    return Promise.race([Promise.resolve().then(work),cancelled])
      .finally(()=>signal.removeEventListener('abort',stop));
  }
  const conversation = messages.slice();
  const total = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  let estimated = false;
  let steps = 0;
  const throwIfStopped = () => {
    if (timedOut) throw new Error('操作超时');
    if (signal?.aborted) throw new Error('操作已取消');
  };
  const publicUsage = () => ({
    prompt_tokens: total.prompt_tokens,
    completion_tokens: total.completion_tokens,
    total_tokens: total.total_tokens,
    ...(estimated ? { estimated: true } : {})
  });

  try {
    for (;;) {
      throwIfStopped();
      if (steps >= maxSteps) throw new Error(`达到最大步数 ${maxSteps}`);
      if (total.total_tokens >= maxTokens) throw new Error('token 预算已用尽');
      const remaining = maxTokens - total.total_tokens;
      const reserve = Math.min(1024, Math.max(1, Math.floor(remaining / 4)));
      const promptBudget = remaining - reserve - tokenEstimate(tools);
      if (promptBudget < 1) throw new Error('token 预算不足，无法发送上下文');
      const requestMessages = trimContext(conversation, taskMessage, promptBudget);
      const payload = {
        messages: repairHint?[{role:'system',content:repairHint},...requestMessages]:requestMessages,
        stream: true,
        stream_options: {include_usage: true},
        ...(tools.length ? { tools } : {})
      };
      const promptEstimate = tokenEstimate(payload);
      const completionBudget = remaining - promptEstimate;
      if (completionBudget < 1) throw new Error('token 预算不足，无法生成回复');
      payload.max_tokens = Math.min(4096,completionBudget);

      let parsed;
      try {
        const response = await cancellable(()=>request(payload, controller.signal));
        throwIfStopped();
        parsed = await cancellable(()=>readModelResponse(response, onEvent));
        throwIfStopped();
      } catch (error) {
        throwIfStopped();
        if (/^模型/.test(errorText(error))) throw error;
        throw new Error(`模型请求失败：${errorText(error)}`);
      }
      steps++;
      const completionEstimate = tokenEstimate({ content: parsed.text, tool_calls: parsed.calls });
      const current = normalizeUsage(parsed.usage, promptEstimate, completionEstimate);
      total.prompt_tokens += current.prompt_tokens;
      total.completion_tokens += current.completion_tokens;
      total.total_tokens += current.total_tokens;
      estimated ||= current.estimated;
      onEvent({ type: 'usage', usage: publicUsage() });
      if (total.total_tokens > maxTokens) throw new Error(`超过 token 上限 ${maxTokens}`);

      if (!parsed.calls.length) {
        conversation.push({ role: 'assistant', content: parsed.text });
        return { messages: conversation, text: parsed.text, usage: publicUsage(), steps };
      }

      if(parsed.calls.length>48)throw Error('单步工具调用过多');
      let prepared
      try{
        prepared=prepareCalls(parsed.calls)
        repairHint=''
      }catch(error){
        if(!repairArguments||repairCount>=2||!/参数 JSON 解析失败/.test(error.message))throw error
        repairCount++
        repairHint='上一条回复的工具参数不是合法 JSON，该条回复中的所有操作均未执行。请检查 JSON 语法（双引号、换行转义、闭合括号）后重新调用工具，可将大段写入拆分为较小的独立工具调用。'
        onEvent({type:'retry',text:'工具参数格式有误，正在请求模型重新生成（'+repairCount+'/2）'})
        continue
      }
      conversation.push({
        role: 'assistant',
        content: parsed.text || null,
        tool_calls: prepared.map(call => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments }
        }))
      });

      const runOne = async call => {
        throwIfStopped();
        const started = Date.now();
        onEvent({ type: 'call', callId: call.id, name: call.name, args: call.args });
        let result;
        let content;
        try {
          result = await cancellable(() => execute(call.name, call.args, controller.signal, {
            callId: call.id,
            pauseTimeout,
            resumeTimeout
          }));
          throwIfStopped();
          content = JSON.stringify(result);
          if (content === undefined) throw new Error('返回值不是 JSON 对象');
          content = truncateToolResult(content, call.name === 'read_exam_pages' ? 32000 : TOOL_RESULT_LIMIT);
        } catch (error) {
          throwIfStopped();
          result = { error: `工具执行失败：${errorText(error)}` };
          content = JSON.stringify(result);
        } finally {
          resumeTimeout();
        }
        const durationMs = Math.max(0, Date.now() - started);
        onEvent({ type: 'result', callId: call.id, name: call.name, result, durationMs });
        return { role: 'tool', tool_call_id: call.id, content };
      };

      // 连续只读工具可安全并发执行，结果仍按 tool_call_id 原序回填；写操作严格顺序执行。
      let idx = 0;
      while (idx < prepared.length) {
        throwIfStopped();
        if (typeof isReadOnly === 'function' && isReadOnly(prepared[idx].name)) {
          const batch = [];
          while (idx < prepared.length && isReadOnly(prepared[idx].name)) {
            batch.push(prepared[idx++]);
          }
          const messagesOut = await Promise.all(batch.map(runOne));
          conversation.push(...messagesOut);
        } else {
          conversation.push(await runOne(prepared[idx++]));
        }
      }
    }
  } catch (error) {
    if (timedOut) throw new Error('操作超时');
    if (signal?.aborted) throw new Error('操作已取消');
    if (/[\u3400-\u9fff]/.test(errorText(error))) throw error;
    throw new Error(`Agent 运行失败：${errorText(error)}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromOutside);
  }
}
