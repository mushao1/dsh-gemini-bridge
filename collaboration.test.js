import test from 'node:test';
import assert from 'node:assert/strict';
import { collaborationPolicy, COLLABORATION_REMINDER } from './collaboration.js';
import { receiverStatus, deliveryGuard, RECEIVER_FRESH_MS, DELIVERY_TIMEOUT_MS } from './bridge-state.js';

test('policy explicitly requests a call before drafting even when capable, with exemptions and integration', () => {
  const policy = collaborationPolicy(true);
  for (const term of ['初稿或定方案前执行一次 consult_gemini', '即使你自己会做', '复杂知识解释', '方案比较', '交付前自检', '禁止外发', '无法安全摘要', '共享已有结果', '权威原始来源', '不重试']) assert.ok(policy.includes(term), term);
  assert.match(COLLABORATION_REMINDER, /不能用“我能独立完成”跳过/);
  assert.match(collaborationPolicy(false), /不要调用/);
  assert.match(collaborationPolicy(true, false), /没有近期扩展接收轮询/);
});

test('receiver freshness is transient, resettable, and allows poll scheduling slack', () => {
  let now = 1000;
  const receiver = receiverStatus(() => now);
  assert.equal(receiver.recent(), false);
  receiver.mark();
  now += 60000;
  assert.equal(receiver.recent(), true);
  now += RECEIVER_FRESH_MS - 60000;
  assert.equal(receiver.recent(), false);
  receiver.mark();
  receiver.reset();
  assert.equal(receiver.recent(), false);
});

test('delivery guard expires undelivered work once and cancels on delivery or termination', () => {
  let callback, delay, cleared = 0, expired = 0;
  const schedule = (fn, ms) => { callback = fn; delay = ms; return 1; };
  const cancel = () => { cleared++; callback = undefined; };
  const delivered = deliveryGuard(() => expired++, schedule, cancel);
  assert.equal(delay, DELIVERY_TIMEOUT_MS);
  delivered(); delivered();
  assert.equal(cleared, 1);
  assert.equal(callback, undefined);
  assert.equal(expired, 0);
  const stop = deliveryGuard(() => expired++, schedule, cancel);
  callback();
  assert.equal(expired, 1);
  stop();
  assert.equal(cleared, 1);
});
