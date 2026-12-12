/**
 * AIstudio V2 阶段 A3-R4：Gemini FallbackTrace 最小观测补丁离线专项验收测试（0 次真实模型调用）。
 *
 * 严格在 GEMINI_API_KEY="" GOOGLE_API_KEY="" 离线环境运行。
 * 所有测试均走真实 `callStudioTextAI` → `generateGeminiContentWithResilience` → `defaultWholeStoryModelInvoker` → S1 主链路，
 * 仅在底层 SDK 传输层注入离线受控 Stub，绝不发起任何外部网络请求。
 *
 * 覆盖全部 12 项验收场景（R4-T01 ~ R4-T12）及 UNAVAILABLE 遥测降级与高权重门禁保持校验。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  callStudioTextAI,
  classifyGeminiError,
  generateGeminiContentWithResilience,
  getFallbackTraceFromError,
  sanitizeGeminiErrorMessage,
  saveAiChannelConfig,
  setGeminiGenerateContentTransportForTest,
  type GeminiGenerateContentTransport,
} from '../../server/ai-channel.ts';
import {
  DirectorKernel,
  WHOLE_STORY_UNDERSTANDING_SKILL_ID,
  buildWorkContext,
  defaultWholeStoryModelInvoker,
  type StoryUnderstandingGraph,
} from '../../server/director/index.ts';

const A3R2_FIXTURE_DIR = path.resolve(process.cwd(), 'tools/director/fixtures/a3r2_raw/a3r2_t1_scriptA');

const SCRIPT_A_8_SCENES = [
  '人物：林晚（辩护律师，三年前旧案受害人家属）、顾沉（刑警队长，三年前旧案经办人）、周衡（档案科主任）、苏晴（法医助理，旧案尸检记录见证人）',
  '关系：林晚 -> 顾沉：前未婚夫妻（因三年前旧案关键笔录离奇失踪而决裂）；苏晴 -> 周衡：敬重依赖的上下级师徒',
  '设定：类型=悬疑刑侦；风格=克制写实',
  '',
  '第1场：市局档案科接待台 · 日',
  '△林晚不动声色地把苏晴刚悄悄塞给她的半张焦黑借阅单折进袖口，上面隐约可见“2023年7月14日夜间补签”字样。',
  '林晚（微笑平静）：周主任，我只是来补签一份常规结案回执。',
  '周衡（擦了擦眼镜，目光扫过档案柜）：三年前的旧档早就封存归档了，林律师按常规流程走就行，不用多费心。',
  '△周衡转身关柜门时，右手手指微微一顿，匆匆把抽屉里的旧借阅登记本往里推了半寸。',
  '',
  '第2场：市局后院走廊 · 次日清晨',
  '△顾沉迎面撞见刚进院门的周衡，注意到周衡鞋底沾着钟楼废墟特有的青苔湿泥，右手始终死死捂住上衣内袋（袋口隐约露出一枚刻着“0714”字样的旧铜钥匙）。',
  '顾沉（盯住周衡鞋底）：周主任昨晚去旧钟楼附近了？',
  '周衡（眼神躲闪，语气发紧）：昨晚十点后我一直在档案室加班，根本没出过院门。',
  '△顾沉没有当场拆穿，转身记下鞋底泥痕和钥匙编号线索。',
  '',
  '第3场：老旧钟楼外铁门 · 黄昏',
  '△林晚独自拿着手电筒和焦黑借阅单残片准备推开生锈铁门，顾沉从阴影里走出来伸手按住门闩。',
  '顾沉（脸色严峻，拦住门）：林晚，这里已经荒废三年，你一个人进去会出事。这扇门推开了，就再也回不去了。',
  '林晚（冷笑推开顾沉的手）：三年前笔录丢在你手里的时候，我们就已经回不去了。你拦我，是在怕我找到什么？',
  '△两人不欢而散，顾沉独自留守钟楼外围暗中戒备。',
  '',
  '第4场：档案科整理室与走廊 · 深夜',
  '△苏晴在替周衡核对旧案尸检补充记录时，意外发现三年前结案公章的防伪编码竟是2024年才启用的新版印章，说明当年归档件被人后期调包伪造。苏晴震惊地把印章比对照片存进手机，手不停发抖。',
  '△同一时间，走廊拐角处，顾沉手机震动，收到一条匿名威胁短信：“林晚若再查钟楼旧档，今晚就让她和三年前一样彻底闭嘴。”顾沉脸色骤变，立刻拨打林晚电话。',
  '',
  '第5场：老茶馆包间 · 深夜',
  '△顾沉把手机反扣在桌下，刻意不让林晚看到威胁短信，把一叠旧案复印件冷冷推到林晚面前。',
  '顾沉（强压焦急，语气冰冷）：旧案早已结案，我查过了，没有你想要的东西。今晚到此为止，别再插手这桩案子。',
  '林晚（盯着顾沉，眼眶微红却强忍）：所以你从头到尾都在替上面压下这件事？',
  '△顾沉攥紧桌下手机，一言不发地起身离开，留林晚独自在桌前认定顾沉背叛了自己。',
  '',
  '第6场：法医室天台 · 凌晨',
  '△苏晴抱着原始尸检底稿找到林晚，声音哽咽着把印章造假照片和昨晚撞见周衡核对0714借阅单的事全盘托出。',
  '苏晴（红着眼眶）：我一直把周主任当恩师，直到今晚我才确认，当年那份归档件的公章是后来伪造的，他一直在骗我。',
  '△顾沉赶来天台，不得已把匿名威胁短信亮给林晚看。林晚看完短信浑身一震，终于明白第5场顾沉冷漠切割是为了保护自己，三年前的误会与隔阂彻底冰释。',
  '林晚（深吸一口气，看向顾沉）：对不起，我错怪你了。周衡手里的0714铜钥匙，一定对应钟楼地下夹层。',
  '顾沉（点头）：我们三个人一起去取原件，明天听证会上当众揭穿。',
  '',
  '第7场：市局公开听证会门外与会场 · 次日上午',
  '△三人在凌晨凭0714线索于钟楼地下夹层找回被调包的原始笔录与周衡亲笔夜间补签原件。听证会门外，顾沉把密封证据袋郑重交到林晚手里。',
  '顾沉（目光坚定，轻声）：林晚，幕后的人势力不小。这扇门推开了，就再也回不去了。',
  '林晚（握紧证据袋，回望顾沉微笑）：这次，我们一起推开。',
  '△会场内，苏晴当众出示新版防伪印章鉴定证据，林晚亮出钟楼夹层找回的原始笔录与周衡补签原件，当庭揭穿三年前调包证据、嫁祸顾沉停职的正是周衡。周衡面如死灰，当场瘫坐在椅子上。',
  '',
  '第8场：审讯室 · 当日下午',
  '△周衡被戴上手铐，双手剧烈颤抖。',
  '顾沉：是谁指使你三年前调包原始笔录、昨晚又发短信威胁林晚的？',
  '周衡（崩溃低语）：我真的不知道他是谁……当年打给我的那通暗号电话用的是公用电话亭和变声器，我从来没见过他，只在听筒里听见一阵很急促的旧式怀表滴答声。他昨晚只说如果档案保不住，我就别想活。',
  '△审讯记录就此中断，拥有旧式怀表、在幕后操纵整起调包案的真正指使者身份依然成谜，没有任何已知嫌疑人可被证实。',
].join('\n');

function createTempGeminiRoot(prefix: string, primaryModel = 'gemini-4-hydrogen', apiKey = 'OFFLINE_STUB_KEY_999999'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `aistudio-a3r4-${prefix}-`));
  saveAiChannelConfig(root, {
    enabled: true,
    provider: 'gemini',
    label: 'Offline Gemini Stub',
    baseUrl: '',
    apiKey,
    textModel: primaryModel,
    imageModel: 'imagen-3',
  });
  return root;
}

function makeApiError(message: string, props: Record<string, unknown> = {}): Error {
  const err = new Error(message) as Error & Record<string, unknown>;
  Object.assign(err, props);
  return err;
}

async function withStubTransport<T>(transport: GeminiGenerateContentTransport, fn: () => Promise<T>): Promise<T> {
  setGeminiGenerateContentTransportForTest(transport);
  try {
    return await fn();
  } finally {
    setGeminiGenerateContentTransportForTest(null);
  }
}

function loadA3R2CanonicalFixtures(): Array<{ stage: string; rawText: string }> {
  return fs
    .readdirSync(A3R2_FIXTURE_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(A3R2_FIXTURE_DIR, f), 'utf8')) as { stage: string; rawText: string });
}

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  detail?: string;
}

const results: TestResult[] = [];
const tempDirs: string[] = [];

async function runCase(id: string, name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ id, name, passed: true });
    console.log(`PASS [${id}] ${name}`);
  } catch (err) {
    const detail = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ id, name, passed: false, detail });
    console.error(`FAIL [${id}] ${name}\n${detail}`);
  }
}

async function main(): Promise<void> {
  // 严格离线环境断言：禁止任何真实 API Key 存在
  assert.equal((process.env.GEMINI_API_KEY || '').trim(), '', '必须设置 GEMINI_API_KEY="" 运行离线测试');
  assert.equal((process.env.GOOGLE_API_KEY || '').trim(), '', '必须设置 GOOGLE_API_KEY="" 运行离线测试');

  // R4-T01：主模型成功
  await runCase('R4-T01', '主模型成功：degraded=false，不产生虚假错误', async () => {
    const root = createTempGeminiRoot('t01');
    tempDirs.push(root);
    const seenModels: string[] = [];
    await withStubTransport(async ({ model }) => {
      seenModels.push(model);
      return { text: '{"ok":true,"source":"primary"}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.deepEqual(seenModels, ['gemini-4-hydrogen']);
      assert.equal(res.text, '{"ok":true,"source":"primary"}');
      assert.equal(res.engine, 'Gemini (gemini-4-hydrogen)');
      assert.ok(res.fallbackTrace, '应返回 fallbackTrace');
      assert.equal(res.fallbackTrace.primaryModel, 'gemini-4-hydrogen');
      assert.equal(res.fallbackTrace.usedModel, 'gemini-4-hydrogen');
      assert.equal(res.fallbackTrace.degraded, false);
      assert.equal(res.fallbackTrace.succeeded, true);
      assert.equal(res.fallbackTrace.attempts.length, 0, '主模型成功不得产生虚假失败记录');
    });
  });

  // R4-T02：主模型 429，备用模型成功（同时校验 429 限流 vs 明确配额耗尽区分）
  await runCase('R4-T02', '主模型 429，备用模型成功：记录 RATE_LIMITED 与备用模型成功，并区分 QUOTA_EXCEEDED', async () => {
    const root = createTempGeminiRoot('t02');
    tempDirs.push(root);
    const seenModels: string[] = [];
    await withStubTransport(async ({ model }) => {
      seenModels.push(model);
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError(
          'got status: 429 Too Many Requests. {"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}',
          { status: 429 },
        );
      }
      return { text: '{"ok":true,"fallback":"lite"}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
      assert.equal(res.engine, 'Gemini (gemini-3.1-flash-lite)');
      assert.ok(res.fallbackTrace);
      assert.equal(res.fallbackTrace.primaryModel, 'gemini-4-hydrogen');
      assert.equal(res.fallbackTrace.usedModel, 'gemini-3.1-flash-lite');
      assert.equal(res.fallbackTrace.degraded, true);
      assert.equal(res.fallbackTrace.succeeded, true);
      assert.equal(res.fallbackTrace.attempts.length, 1);
      assert.equal(res.fallbackTrace.attempts[0].model, 'gemini-4-hydrogen');
      assert.equal(res.fallbackTrace.attempts[0].attempt, 1);
      assert.equal(res.fallbackTrace.attempts[0].errorCategory, 'RATE_LIMITED');
      assert.equal(res.fallbackTrace.attempts[0].statusCode, 429);
      assert.ok(res.fallbackTrace.attempts[0].durationMs >= 0);
    });

    // 额外校验明确配额耗尽走真实链路时归类为 QUOTA_EXCEEDED（证明 429 不自动等于配额耗尽，仅明确配额词时归类）
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError('got status: 429 Too Many Requests. You exceeded your current quota, please check billing.', {
          status: 429,
        });
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.equal(res.fallbackTrace?.attempts[0]?.errorCategory, 'QUOTA_EXCEEDED');
      assert.equal(res.fallbackTrace?.attempts[0]?.statusCode, 429);
    });
  });

  // R4-T03：主模型 503，备用模型成功
  await runCase('R4-T03', '主模型 503，备用模型成功：记录 SERVICE_UNAVAILABLE（且无状态码 UNAVAILABLE 不伪造 503）', async () => {
    const root = createTempGeminiRoot('t03');
    tempDirs.push(root);
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError(
          'got status: 503 Service Unavailable. {"error":{"code":503,"message":"The model is currently unavailable.","status":"UNAVAILABLE"}}',
          { status: 503 },
        );
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.equal(res.engine, 'Gemini (gemini-3.1-flash-lite)');
      assert.equal(res.fallbackTrace?.degraded, true);
      assert.equal(res.fallbackTrace?.attempts.length, 1);
      assert.equal(res.fallbackTrace?.attempts[0].errorCategory, 'SERVICE_UNAVAILABLE');
      assert.equal(res.fallbackTrace?.attempts[0].statusCode, 503);
    });

    // gRPC UNAVAILABLE 无 HTTP 状态码时不得伪造 statusCode=503
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError('Upstream gRPC UNAVAILABLE without http status');
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.equal(res.fallbackTrace?.attempts[0].errorCategory, 'SERVICE_UNAVAILABLE');
      assert.equal(res.fallbackTrace?.attempts[0].statusCode, undefined);
    });
  });

  // R4-T04：主模型 500，备用模型成功
  await runCase('R4-T04', '主模型 500，备用模型成功：记录 SERVER_ERROR', async () => {
    const root = createTempGeminiRoot('t04');
    tempDirs.push(root);
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError('HTTP 500 Internal Server Error: internal backend failure', { status: 500 });
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.equal(res.fallbackTrace?.degraded, true);
      assert.equal(res.fallbackTrace?.usedModel, 'gemini-3.1-flash-lite');
      assert.equal(res.fallbackTrace?.attempts.length, 1);
      assert.equal(res.fallbackTrace?.attempts[0].errorCategory, 'SERVER_ERROR');
      assert.equal(res.fallbackTrace?.attempts[0].statusCode, 500);
    });
  });

  // R4-T05：主模型 504，备用模型成功
  await runCase('R4-T05', '主模型 504，备用模型成功：记录 GATEWAY_TIMEOUT（不误判为 DEADLINE_EXCEEDED）', async () => {
    const root = createTempGeminiRoot('t05');
    tempDirs.push(root);
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError('504 Gateway Timeout from upstream edge proxy', { status: 504 });
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.equal(res.fallbackTrace?.degraded, true);
      assert.equal(res.fallbackTrace?.usedModel, 'gemini-3.1-flash-lite');
      assert.equal(res.fallbackTrace?.attempts.length, 1);
      assert.equal(res.fallbackTrace?.attempts[0].errorCategory, 'GATEWAY_TIMEOUT');
      assert.equal(res.fallbackTrace?.attempts[0].statusCode, 504);
    });
  });

  // R4-T06：主模型超时，备用模型成功（验证 callStudioTextAI 路径 + 真实 Promise.race 计时器路径）
  await runCase('R4-T06', '主模型超时，备用模型成功：记录 DEADLINE_EXCEEDED（含真实 Promise.race 超时）', async () => {
    const root = createTempGeminiRoot('t06');
    tempDirs.push(root);

    // 路径 A：callStudioTextAI 接收到上游 DEADLINE_EXCEEDED
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError('Request DEADLINE_EXCEEDED while waiting for upstream');
      }
      return { text: '{"ok":"timeout-fallback"}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      assert.equal(res.fallbackTrace?.degraded, true);
      assert.equal(res.fallbackTrace?.usedModel, 'gemini-3.1-flash-lite');
      assert.equal(res.fallbackTrace?.attempts[0].errorCategory, 'DEADLINE_EXCEEDED');
      assert.equal(res.fallbackTrace?.attempts[0].statusCode, undefined);
    });

    // 路径 B：真实 Promise.race 触发 GEMINI_CALL_TIMEOUT（通过既有 perCallTimeoutMs 参数，不修改 40s 默认值）
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        return new Promise(() => {
          // 刻意挂起，触发真实 Promise.race 的 GEMINI_CALL_TIMEOUT
        });
      }
      return { text: '{"ok":"timer-fallback"}' };
    }, async () => {
      const res = await generateGeminiContentWithResilience({
        geminiKey: 'OFFLINE_KEY',
        primaryModel: 'gemini-4-hydrogen',
        contents: 'hello',
        config: {},
        perCallTimeoutMs: 40,
      });
      assert.equal(res.usedModel, 'gemini-3.1-flash-lite');
      assert.equal(res.fallbackTrace.degraded, true);
      assert.equal(res.fallbackTrace.attempts.length, 1);
      assert.equal(res.fallbackTrace.attempts[0].errorCategory, 'DEADLINE_EXCEEDED');
      assert.equal(res.fallbackTrace.attempts[0].statusCode, undefined);
      assert.ok(res.fallbackTrace.attempts[0].message?.includes('GEMINI_CALL_TIMEOUT'));
    });
  });

  // R4-T07：主模型认证失败
  await runCase('R4-T07', '主模型认证失败：记录 AUTH_ERROR，不伪装成限流且不误走降级', async () => {
    const root = createTempGeminiRoot('t07');
    tempDirs.push(root);
    const seenModels: string[] = [];
    await withStubTransport(async ({ model }) => {
      seenModels.push(model);
      throw makeApiError('got status: 403 Forbidden. API_KEY_INVALID: API key not valid.', { status: 403 });
    }, async () => {
      let caught: unknown;
      try {
        await callStudioTextAI({
          activeRoot: root,
          systemInstruction: 'sys',
          prompt: 'hello',
          jsonMode: true,
        });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof Error, '认证失败必须按原行为抛出 Error');
      assert.deepEqual(seenModels, ['gemini-4-hydrogen'], '非瞬态认证错误不得静默切换备用模型');
      const trace = getFallbackTraceFromError(caught);
      assert.ok(trace, '认证失败抛出的异常应保留 fallbackTrace');
      assert.equal(trace.succeeded, false);
      assert.equal(trace.usedModel, '');
      assert.equal(trace.attempts.length, 1);
      assert.equal(trace.attempts[0].errorCategory, 'AUTH_ERROR');
      assert.notEqual(trace.attempts[0].errorCategory, 'RATE_LIMITED');
      assert.equal(trace.attempts[0].statusCode, 403);
    });
  });

  // R4-T08：无法识别的异常（含响应解析 SyntaxError、空响应、无状态码模糊文案）
  await runCase('R4-T08', '无法识别的异常：记录 UNKNOWN_ERROR，保留安全摘要且不伪造 HTTP 状态码', async () => {
    const root = createTempGeminiRoot('t08');
    tempDirs.push(root);

    // 1) 无状态码的普通未知异常（不触发降级，抛出并保留 UNKNOWN_ERROR 轨迹）
    await withStubTransport(async () => {
      throw new Error('Unexpected opaque provider anomaly without status');
    }, async () => {
      let caught: unknown;
      try {
        await callStudioTextAI({ activeRoot: root, systemInstruction: 'sys', prompt: 'hello' });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof Error);
      const trace = getFallbackTraceFromError(caught);
      assert.ok(trace);
      assert.equal(trace.attempts.length, 1);
      assert.equal(trace.attempts[0].errorCategory, 'UNKNOWN_ERROR');
      assert.equal(trace.attempts[0].statusCode, undefined);
      assert.ok(trace.attempts[0].message?.includes('Unexpected opaque provider anomaly'));
    });

    // 1b) 消息中包含普通数字 500（非 HTTP 状态码）不得误判为 HTTP 500 SERVER_ERROR
    const numOnlyClass = classifyGeminiError(new Error('Unexpected opaque provider anomaly at step 500'));
    assert.equal(numOnlyClass.errorCategory, 'UNKNOWN_ERROR');
    assert.equal(numOnlyClass.statusCode, undefined);

    // 2) 模型响应解析错误 SyntaxError 不得伪装成 HTTP 错误
    const parseErrClass = classifyGeminiError(new SyntaxError('Unexpected token < in JSON at position 0'));
    assert.equal(parseErrClass.errorCategory, 'UNKNOWN_ERROR');
    assert.equal(parseErrClass.statusCode, undefined);

    // 3) 无状态码的模糊瞬态文本（如 "high demand"）降级成功时，不得猜测 503 或 RATE_LIMITED
    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw new Error('Model is experiencing high demand, please try again later');
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({ activeRoot: root, systemInstruction: 'sys', prompt: 'hello', jsonMode: true });
      assert.equal(res.fallbackTrace?.degraded, true);
      assert.equal(res.fallbackTrace?.attempts[0].errorCategory, 'UNKNOWN_ERROR');
      assert.equal(res.fallbackTrace?.attempts[0].statusCode, undefined);
      assert.ok(res.fallbackTrace?.attempts[0].message?.includes('high demand'));
    });

    // 4) 空响应抛出后记录 UNKNOWN_ERROR（不伪装为 HTTP 错误）
    await withStubTransport(async () => ({ text: '   ' }), async () => {
      let caught: unknown;
      try {
        await callStudioTextAI({ activeRoot: root, systemInstruction: 'sys', prompt: 'hello' });
      } catch (err) {
        caught = err;
      }
      const trace = getFallbackTraceFromError(caught);
      assert.ok(trace);
      assert.equal(trace.attempts[0].errorCategory, 'UNKNOWN_ERROR');
      assert.equal(trace.attempts[0].statusCode, undefined);
    });
  });

  // R4-T09：敏感信息脱敏（覆盖 API Key、Authorization、完整请求头、完整请求正文、含凭证 URL 参数、用户隐私数据）
  await runCase('R4-T09', '敏感信息脱敏：严禁泄露 API Key、Authorization、请求头、正文、凭证 URL 及用户隐私', async () => {
    const fakeKey = 'AIzaSyFakeSecretTestKey9876543210ABCDEF';
    const customRuntimeKey = 'CUSTOM_RUNTIME_SECRET_TOKEN_XYZ123';
    const root = createTempGeminiRoot('t09', 'gemini-4-hydrogen', customRuntimeKey);
    tempDirs.push(root);

    const toxicErrorText = [
      'got status: 503 Service Unavailable',
      `url=https://admin:SuperPass99@generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?key=${fakeKey}&access_token=ya29.secretToken999&x-goog-api-key=${customRuntimeKey}`,
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sigSecret123',
      `headers: {"x-goog-api-key":"${fakeKey}","cookie":"session_id=topsecretcookie","x-trace":"abc"}`,
      'user=alice.zhang@private-corp.cn phone=13812345678 id=110101199001011234',
      'body: {"contents":[{"role":"user","parts":[{"text":"这是用户未公开剧本隐私正文绝不能泄露"}]}]}',
    ].join(' ');

    await withStubTransport(async ({ model }) => {
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError(toxicErrorText, { status: 503 });
      }
      return { text: '{"ok":true}' };
    }, async () => {
      const res = await callStudioTextAI({
        activeRoot: root,
        systemInstruction: 'sys',
        prompt: 'hello',
        jsonMode: true,
      });
      const msg = res.fallbackTrace?.attempts[0]?.message || '';
      assert.ok(msg.length > 0 && msg.length <= 220, `安全摘要应非空且 <=220 字符，当前长度 ${msg.length}`);
      const forbiddenTokens = [
        fakeKey,
        customRuntimeKey,
        'SuperPass99',
        'ya29.secretToken999',
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
        'sigSecret123',
        'topsecretcookie',
        'alice.zhang@private-corp.cn',
        '13812345678',
        '110101199001011234',
        '这是用户未公开剧本隐私正文绝不能泄露',
      ];
      for (const secret of forbiddenTokens) {
        assert.ok(!msg.includes(secret), `fallbackTrace.attempts[].message 泄露了敏感信息: ${secret}`);
      }
      assert.equal(res.fallbackTrace?.attempts[0]?.errorCategory, 'SERVICE_UNAVAILABLE');
      assert.equal(res.fallbackTrace?.attempts[0]?.statusCode, 503);
    });

    // 独立检验 PII + 凭证单独脱敏（避免被长度截断掩盖）
    const piiOnly = sanitizeGeminiErrorMessage(
      'Contact alice@example.com or 13987654321 id 11010119900101123X with sk-proj-SecretOpenAiKey1234567890',
      [customRuntimeKey],
    );
    assert.ok(!piiOnly.includes('alice@example.com'));
    assert.ok(!piiOnly.includes('13987654321'));
    assert.ok(!piiOnly.includes('11010119900101123X'));
    assert.ok(!piiOnly.includes('sk-proj-SecretOpenAiKey1234567890'));
    assert.ok(piiOnly.includes('[REDACTED_EMAIL]'));
    assert.ok(piiOnly.includes('[REDACTED_PHONE]'));
    assert.ok(piiOnly.includes('[REDACTED_ID]'));
    assert.ok(piiOnly.includes('[REDACTED_API_KEY]'));
  });

  // R4-T10：多阶段模型调用（真实 defaultWholeStoryModelInvoker → callStudioTextAI → S1 全链路 + 缺轨迹 UNAVAILABLE 校验）
  await runCase('R4-T10', '多阶段模型调用：每个阶段独立保留 fallbackTrace 不覆盖，且缺轨迹时标记 UNAVAILABLE', async () => {
    const root = createTempGeminiRoot('t10');
    tempDirs.push(root);
    const fixtures = loadA3R2CanonicalFixtures();
    assert.equal(fixtures.length, 5, '预期 5 份 A3-R2 规范阶段响应 Fixture');

    // 5 个阶段分别构造不同结果：
    // Call 0 (LOCAL_CHUNK#0): 主模型直接成功
    // Call 1 (LOCAL_CHUNK#1): 主模型 429 -> 备用成功
    // Call 2 (LOCAL_CHUNK#2): 主模型 500 -> 备用成功
    // Call 3 (CROSS_SCENE):   主模型 503 -> 备用成功
    // Call 4 (GLOBAL_SYNTH):  主模型 504 -> 备用成功
    const stagePlan: Array<{ primaryErr?: Error }> = [
      {},
      { primaryErr: makeApiError('got status: 429 Too Many Requests', { status: 429 }) },
      { primaryErr: makeApiError('HTTP 500 Internal Server Error', { status: 500 }) },
      { primaryErr: makeApiError('got status: 503 Service Unavailable', { status: 503 }) },
      { primaryErr: makeApiError('504 Gateway Timeout', { status: 504 }) },
    ];
    let stageIdx = 0;

    await withStubTransport(async ({ model }) => {
      const current = stagePlan[stageIdx];
      const fixture = fixtures[stageIdx];
      assert.ok(current && fixture, `超出预期的调用序号 ${stageIdx}`);
      if (model === 'gemini-4-hydrogen' && current.primaryErr) {
        throw current.primaryErr;
      }
      stageIdx += 1;
      return { text: fixture.rawText };
    }, async () => {
      const ctx = buildWorkContext({
        mode: 'guided',
        activeRoot: root,
        subject: { kind: 'project', name: 'A3R4多阶段遥测测试项目', workName: '钟楼旧案R4' },
      });

      // 使用默认 defaultWholeStoryModelInvoker（真实走 callStudioTextAI！）
      const execOut = await DirectorKernel.executeGoal(
        ctx,
        {
          goalType: 'UNDERSTAND_STORY',
          intent: '理解《钟楼旧案R4》完整剧情',
          inputType: 'original_script',
        },
        {
          scriptInput: { scriptText: SCRIPT_A_8_SCENES, scriptVersion: 'v1_a3r4_t10' },
          modelInvoker: defaultWholeStoryModelInvoker,
          maxScenesPerChunk: 3,
        },
      );

      assert.equal(stageIdx, 5, '5 个阶段调用应全部完成');
      const s1Step = execOut.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
      assert.ok(s1Step, '必须找到 S1 执行结果');
      const output = s1Step.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph };
      const graph = output.storyUnderstandingGraph;

      const lineageTel = graph.EvidenceLineage.modelExecutionTelemetry;
      const valTel = graph.ValidationResults.modelDegradation;
      assert.ok(lineageTel, 'EvidenceLineage.modelExecutionTelemetry 必须存在');
      assert.ok(valTel, 'ValidationResults.modelDegradation 必须存在');

      // 顶层一致性
      assert.equal(graph.ValidationResults.degradedFromPrimaryModel, true);
      assert.equal(lineageTel.degradedFromPrimaryModel, true);
      assert.equal(valTel.degradedFromPrimaryModel, true);
      assert.equal(lineageTel.expectedPrimaryModel, 'gemini-4-hydrogen');
      assert.equal(lineageTel.telemetryAvailability, 'AVAILABLE');
      assert.equal(valTel.telemetryAvailability, 'AVAILABLE');
      assert.equal(lineageTel.totalCallCount, 5);
      assert.equal(lineageTel.degradedCallCount, 4);
      assert.equal(lineageTel.highWeightStageDegraded, true);
      assert.deepEqual(lineageTel.errorCategoryCounts, {
        RATE_LIMITED: 1,
        SERVER_ERROR: 1,
        SERVICE_UNAVAILABLE: 1,
        GATEWAY_TIMEOUT: 1,
      });

      // 逐阶段独立保留、互不覆盖、与底层 fallbackTrace 严格一致
      assert.equal(lineageTel.stageExecutions.length, 5);
      const [s0, s1, s2, s3, s4] = lineageTel.stageExecutions;

      assert.equal(s0.stage, 'LOCAL_CHUNK');
      assert.equal(s0.chunkIndex, 0);
      assert.equal(s0.degradedFromPrimaryModel, false);
      assert.equal(s0.actualModelEngine, 'Gemini (gemini-4-hydrogen)');
      assert.equal(s0.telemetryAvailability, 'AVAILABLE');
      assert.equal(s0.fallbackTrace?.degraded, false);
      assert.equal(s0.fallbackTrace?.attempts.length, 0);

      assert.equal(s1.stage, 'LOCAL_CHUNK');
      assert.equal(s1.chunkIndex, 1);
      assert.equal(s1.degradedFromPrimaryModel, true);
      assert.equal(s1.actualModelEngine, 'Gemini (gemini-3.1-flash-lite)');
      assert.equal(s1.fallbackTrace?.attempts[0]?.errorCategory, 'RATE_LIMITED');
      assert.equal(s1.fallbackTrace?.attempts[0]?.statusCode, 429);

      assert.equal(s2.stage, 'LOCAL_CHUNK');
      assert.equal(s2.chunkIndex, 2);
      assert.equal(s2.degradedFromPrimaryModel, true);
      assert.equal(s2.fallbackTrace?.attempts[0]?.errorCategory, 'SERVER_ERROR');
      assert.equal(s2.fallbackTrace?.attempts[0]?.statusCode, 500);

      assert.equal(s3.stage, 'CROSS_SCENE');
      assert.equal(s3.isHighWeightStage, true);
      assert.equal(s3.degradedFromPrimaryModel, true);
      assert.equal(s3.fallbackTrace?.attempts[0]?.errorCategory, 'SERVICE_UNAVAILABLE');
      assert.equal(s3.fallbackTrace?.attempts[0]?.statusCode, 503);

      assert.equal(s4.stage, 'GLOBAL_SYNTHESIS');
      assert.equal(s4.isHighWeightStage, true);
      assert.equal(s4.degradedFromPrimaryModel, true);
      assert.equal(s4.fallbackTrace?.attempts[0]?.errorCategory, 'GATEWAY_TIMEOUT');
      assert.equal(s4.fallbackTrace?.attempts[0]?.statusCode, 504);

      // R4-4 #5：现有高权重阶段降级质量门禁保持不变（A3-R2 样本中轻量模型遗漏苏晴目标动机，仍触发 MODEL_DEGRADATION_QUALITY_RISK）
      const riskCheck = graph.ValidationResults.checks.find((c) => c.code === 'MODEL_DEGRADATION_QUALITY_RISK');
      assert.ok(riskCheck && !riskCheck.passed, '高权重阶段降级质量门禁必须保持不变');
      assert.equal(graph.ValidationResults.recommendedStatus, 'NEEDS_REVIEW');
    });

    // R4-4 #4：缺少底层 fallbackTrace 时标记 telemetryAvailability: UNAVAILABLE，不得伪造 HTTP 错误原因
    const rootNoTrace = createTempGeminiRoot('t10-notrace');
    tempDirs.push(rootNoTrace);
    const ctx2 = buildWorkContext({
      mode: 'guided',
      activeRoot: rootNoTrace,
      subject: { kind: 'project', name: 'A3R4缺轨迹遥测项目', workName: '钟楼旧案缺轨迹' },
    });
    let idx2 = 0;
    const out2 = await DirectorKernel.executeGoal(
      ctx2,
      { goalType: 'UNDERSTAND_STORY', intent: '理解完整剧情', inputType: 'original_script' },
      {
        scriptInput: { scriptText: SCRIPT_A_8_SCENES, scriptVersion: 'v1_a3r4_notrace' },
        maxScenesPerChunk: 3,
        modelInvoker: async () => {
          const rec = fixtures[idx2++];
          return { text: rec.rawText, engine: 'Gemini (gemini-3.1-flash-lite)' }; // 刻意不提供 fallbackTrace
        },
      },
    );
    const g2 = (out2.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID)?.result.output as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
    }).storyUnderstandingGraph;
    assert.equal(g2.EvidenceLineage.modelExecutionTelemetry?.telemetryAvailability, 'UNAVAILABLE');
    assert.equal(g2.ValidationResults.modelDegradation?.telemetryAvailability, 'UNAVAILABLE');
    assert.equal(g2.ValidationResults.modelDegradation?.errorCategoryCounts, undefined, '缺轨迹时不得伪造 HTTP 错误分类');
    assert.ok(
      g2.EvidenceLineage.modelExecutionTelemetry?.stageExecutions.every(
        (s) => s.telemetryAvailability === 'UNAVAILABLE' && s.fallbackTrace === undefined,
      ),
    );
  });

  // R4-T11：历史调用方兼容（原有字段、OpenAI 兼容通道、无配置异常及网络错误归类不变）
  await runCase('R4-T11', '历史调用方兼容：原有 text/engine、OpenAI 兼容分支与异常行为保持不变', async () => {
    // 1) OpenAI 兼容本地网关（起一个临时 127.0.0.1 ephemeral mock server）
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '```json\n{"legacy":true}\n```' } }],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    try {
      const rootCompat = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-a3r4-t11-'));
      tempDirs.push(rootCompat);
      saveAiChannelConfig(rootCompat, {
        enabled: true,
        provider: 'openai-compatible',
        label: 'Local Compat Mock',
        baseUrl: `http://127.0.0.1:${addr.port}`,
        apiKey: '',
        textModel: 'mock-compat-model',
        imageModel: 'mock-img',
      });
      const legacyRes: { text: string; engine: string; fallbackTrace?: unknown } = await callStudioTextAI({
        activeRoot: rootCompat,
        systemInstruction: 'sys',
        prompt: 'prompt',
        jsonMode: true,
      });
      assert.equal(legacyRes.text, '{"legacy":true}');
      assert.equal(legacyRes.engine, 'Local Compat Mock (mock-compat-model)');
      assert.equal(legacyRes.fallbackTrace, undefined, 'OpenAI 兼容分支不附加 Gemini fallbackTrace');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // 2) 未配置通道与 Key 时抛出与历史完全一致的错误提示
    const rootEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-a3r4-t11-empty-'));
    tempDirs.push(rootEmpty);
    saveAiChannelConfig(rootEmpty, {
      enabled: false,
      provider: 'gemini',
      label: 'Empty',
      baseUrl: '',
      apiKey: '',
      textModel: 'gemini-4-hydrogen',
      imageModel: 'imagen-3',
    });
    await assert.rejects(
      () => callStudioTextAI({ activeRoot: rootEmpty, systemInstruction: 's', prompt: 'p' }),
      /未配置可用的 AI 通道/,
    );

    // 3) 网络错误 ECONNRESET 通过真实链路分类为 NETWORK_ERROR，且不改变抛错行为
    const rootNet = createTempGeminiRoot('t11-net');
    tempDirs.push(rootNet);
    await withStubTransport(async () => {
      throw makeApiError('fetch failed', { cause: { code: 'ECONNRESET' } });
    }, async () => {
      let caught: unknown;
      try {
        await callStudioTextAI({ activeRoot: rootNet, systemInstruction: 's', prompt: 'p' });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof Error);
      const trace = getFallbackTraceFromError(caught);
      assert.equal(trace?.attempts[0]?.errorCategory, 'NETWORK_ERROR');
      assert.equal(trace?.attempts[0]?.statusCode, undefined);
    });
  });

  // R4-T12：所有模型均失败（保留完整 3 次尝试轨迹，原重试次数/策略/错误提示行为不变，S1 FAILED 也保留轨迹）
  await runCase('R4-T12', '所有模型均失败：保留完整失败轨迹，重试次数与原有异常行为不变', async () => {
    const root = createTempGeminiRoot('t12');
    tempDirs.push(root);
    const callLog: string[] = [];

    await withStubTransport(async ({ model }) => {
      callLog.push(model);
      if (model === 'gemini-4-hydrogen') {
        throw makeApiError('got status: 503 Service Unavailable', { status: 503 });
      }
      if (callLog.length === 2) {
        throw makeApiError('got status: 429 Too Many Requests', { status: 429 });
      }
      throw makeApiError('got status: 503 Service Unavailable on final retry', { status: 503 });
    }, async () => {
      let caught: unknown;
      try {
        await callStudioTextAI({
          activeRoot: root,
          systemInstruction: 'sys',
          prompt: 'hello',
          jsonMode: true,
        });
      } catch (err) {
        caught = err;
      }

      // 保持既有策略：主模型 1 次 + 备用模型 2 次 = 3 次
      assert.deepEqual(callLog, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);
      assert.ok(caught instanceof Error);
      assert.match(caught.message, /Gemini AI 模型暂时高峰拥堵（503\/超时）/);

      const trace = getFallbackTraceFromError(caught);
      assert.ok(trace, '全部模型失败时抛出的异常必须保留完整 fallbackTrace');
      assert.equal(trace.primaryModel, 'gemini-4-hydrogen');
      assert.equal(trace.usedModel, '');
      assert.equal(trace.succeeded, false);
      assert.equal(trace.degraded, true);
      assert.equal(trace.attempts.length, 3);
      assert.equal(trace.attempts[0].model, 'gemini-4-hydrogen');
      assert.equal(trace.attempts[0].attempt, 1);
      assert.equal(trace.attempts[0].errorCategory, 'SERVICE_UNAVAILABLE');
      assert.equal(trace.attempts[0].statusCode, 503);
      assert.equal(trace.attempts[1].model, 'gemini-3.1-flash-lite');
      assert.equal(trace.attempts[1].attempt, 1);
      assert.equal(trace.attempts[1].errorCategory, 'RATE_LIMITED');
      assert.equal(trace.attempts[1].statusCode, 429);
      assert.equal(trace.attempts[2].model, 'gemini-3.1-flash-lite');
      assert.equal(trace.attempts[2].attempt, 2);
      assert.equal(trace.attempts[2].errorCategory, 'SERVICE_UNAVAILABLE');
      assert.equal(trace.attempts[2].statusCode, 503);
    });

    // 同步验证 S1 在底层全部失败时仍诚实返回 FAILED 且保留 fallbackTrace 证据
    const rootS1Fail = createTempGeminiRoot('t12-s1');
    tempDirs.push(rootS1Fail);
    await withStubTransport(async () => {
      throw makeApiError('got status: 401 Unauthorized: invalid credentials', { status: 401 });
    }, async () => {
      const ctxFail = buildWorkContext({
        mode: 'guided',
        activeRoot: rootS1Fail,
        subject: { kind: 'project', name: 'A3R4失败轨迹项目', workName: '失败样例' },
      });
      const execOut = await DirectorKernel.executeGoal(
        ctxFail,
        { goalType: 'UNDERSTAND_STORY', intent: '理解剧情', inputType: 'original_script' },
        {
          scriptInput: { scriptText: SCRIPT_A_8_SCENES, scriptVersion: 'v1_a3r4_fail' },
          modelInvoker: defaultWholeStoryModelInvoker,
          maxScenesPerChunk: 3,
        },
      );
      const s1Step = execOut.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
      assert.ok(s1Step);
      assert.equal(s1Step.result.status, 'FAILED');
      assert.equal(s1Step.result.error?.code, 'MODEL_INVOCATION_FAILED');
      const failOut = s1Step.result.output as { fallbackTrace?: { attempts: Array<{ errorCategory: string; statusCode?: number }> } } | undefined;
      assert.ok(failOut?.fallbackTrace, 'S1 FAILED 结果应保留底层失败 fallbackTrace');
      assert.equal(failOut.fallbackTrace.attempts[0]?.errorCategory, 'AUTH_ERROR');
      assert.equal(failOut.fallbackTrace.attempts[0]?.statusCode, 401);
    });
  });

  // 清理所有临时目录
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\nA3-R4 专项离线验收汇总：${passedCount}/${results.length} PASS`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
