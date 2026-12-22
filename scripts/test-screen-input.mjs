// node --test scripts/test-screen-input.mjs (Node 24+, no device or browser required)
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as next } from 'node:timers/promises';
import {
  devicePoint, LatestStill, ScrollSteps, TouchQueue,
} from '../frontend/src/dynamic/screenInteraction.ts';

test('physical coordinates compensate for padding, reduced capture and fractional zoom', () => {
  const size = { w: 320, h: 720 };
  const device = { w: 1080, h: 2400 };
  for (const zoom of [1, 1.25, 1.5, 1.75]) {
    const box = { left: 37, top: 15, width: 640 * zoom, height: 720 * zoom };
    const at = (x, y) => devicePoint({ x: 37 + x * zoom, y: 15 + y * zoom }, box, size, device);
    assert.deepEqual(at(320, 360), { x: 540, y: 1200 });
    assert.deepEqual(at(160, 0), { x: 0, y: 0 });
    assert.equal(at(159, 360), null);
    assert.equal(at(480, 360), null);
    assert.equal(at(320, 720), null);
  }
});

test('drag starts before release, coalesces delayed moves and always ends in order', () => {
  const sent = [];
  const queue = new TouchQueue(p => sent.push(p));
  assert.ok(queue.start({ x: 10, y: 20 }));
  assert.ok(!queue.start({ x: 1, y: 2 }));
  for (let y = 21; y <= 300; y++) queue.update({ x: 10, y });
  assert.equal(sent.length, 1);
  queue.acknowledge();
  assert.deepEqual(sent[1], { phase: 'move', x: 10, y: 300 });
  queue.finish({ x: 10, y: 301 });
  queue.acknowledge();
  assert.deepEqual(sent[2], { phase: 'up', x: 10, y: 301 });
  queue.acknowledge();
  assert.ok(queue.start({ x: 1, y: 2 }));
});

test('cancel drops the queued move and cannot be turned into a tap by a late up', () => {
  const sent = [];
  const queue = new TouchQueue(p => sent.push(p.phase));
  queue.start({ x: 10, y: 20 });
  queue.update({ x: 20, y: 30 });
  queue.finish(null);
  queue.finish({ x: 30, y: 40 });
  queue.acknowledge();
  queue.acknowledge();
  assert.deepEqual(sent, ['down', 'cancel']);
});

test('older system short scrolls are serialized and cancel suppresses unsent work', async () => {
  const sent = [];
  const steps = new ScrollSteps({ x: 50, y: 900 }, async (a, b) => sent.push([a.y, b.y]));
  steps.update({ x: 50, y: 890 });
  assert.equal(steps.started, false);
  steps.update({ x: 50, y: 700 });
  steps.update({ x: 50, y: 620 });
  steps.update({ x: 50, y: 480 });
  assert.deepEqual(sent, [[900, 700]]);
  await next();
  assert.deepEqual(sent, [[900, 700], [700, 480]]);
  steps.update({ x: 50, y: 210 });
  steps.update({ x: 50, y: 110 });
  steps.cancel();
  await next();
  assert.deepEqual(sent, [[900, 700], [700, 480], [480, 210]]);
});

test('slow still decoder keeps the final image and discards stale pending images on close', async () => {
  const started = [];
  const stills = new LatestStill(async number => started.push(number));
  assert.equal(stills.enqueue(1), false);
  assert.equal(stills.enqueue(2), false);
  assert.equal(stills.enqueue(3), true);
  await next();
  assert.deepEqual(started, [1, 3]);
  stills.enqueue(4);
  stills.enqueue(5);
  stills.close();
  await next();
  assert.deepEqual(started, [1, 3, 4]);
});
