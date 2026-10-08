import { RenderScheduler, VALID_TARGET_FPS } from '../../src/modules/core/renderScheduler.js';

let passed = 0;
let failed = 0;

function assert(condition, testName) {
  if (condition) {
    console.log(`[PASS] ${testName}`);
    passed++;
  } else {
    console.error(`[FAIL] ${testName}`);
    failed++;
  }
}

console.log('======================================================');
console.log('RUNNING RENDER SCHEDULER UNIT TESTS');
console.log('======================================================');

// Test 1: Target FPS interval calculation
const sched = new RenderScheduler({ targetFps: 60 });
assert(Math.abs(sched.targetInterval - 16.666) < 0.01, 'Target 60 FPS produces ~16.67ms interval');

sched.setTargetFps(45);
assert(Math.abs(sched.targetInterval - 22.222) < 0.01, 'Target 45 FPS produces ~22.22ms interval');

sched.setTargetFps(30);
assert(Math.abs(sched.targetInterval - 33.333) < 0.01, 'Target 30 FPS produces ~33.33ms interval');

// Test 2: Invalid FPS values rejected safely
const invalidResult = sched.setTargetFps(144);
assert(invalidResult === false, 'Invalid FPS (144) rejected');
assert(sched.targetFps === 30, 'Target FPS remains 30 after invalid attempt');

// Test 3: Gated rendering on 60Hz display with 30 FPS target
sched.reset();
sched.setTargetFps(30);

// Frame 0 at t=1000: first frame renders immediately
let gate0 = sched.checkRenderDue(1000);
assert(gate0.isDue === true, 'Frame 0 (t=1000) renders immediately');

// Frame 1 at t=1016.6 (16.6ms elapsed): NOT due yet (target is 33.33ms)
let gate1 = sched.checkRenderDue(1016.6);
assert(gate1.isDue === false, 'Frame 1 (t=1016.6ms) is skipped (only 16.6ms elapsed)');

// Frame 2 at t=1033.3 (33.3ms elapsed): DUE!
let gate2 = sched.checkRenderDue(1033.3);
assert(gate2.isDue === true, 'Frame 2 (t=1033.3ms) is rendered (33.3ms elapsed)');

// Frame 3 at t=1050.0 (16.7ms elapsed since frame 2): NOT due yet
let gate3 = sched.checkRenderDue(1050.0);
assert(gate3.isDue === false, 'Frame 3 (t=1050.0ms) is skipped');

// Frame 4 at t=1066.6 (33.3ms elapsed): DUE!
let gate4 = sched.checkRenderDue(1066.6);
assert(gate4.isDue === true, 'Frame 4 (t=1066.6ms) is rendered');

assert(sched.renderedFrames === 3, 'Total 3 rendered frames');
assert(sched.skippedFrames === 2, 'Total 2 skipped frames');

// Test 4: Gated rendering on 144Hz display with 60 FPS target
const sched144 = new RenderScheduler({ targetFps: 60 });
// 144Hz tick = ~6.94ms
let t = 2000;
let rendered144 = 0;
let skipped144 = 0;

for (let i = 0; i < 144; i++) {
  const g = sched144.checkRenderDue(t);
  if (g.isDue) rendered144++;
  else skipped144++;
  t += 6.944;
}

// In 1 second (144 ticks), a 60 FPS target should render approximately 60 times
assert(rendered144 >= 58 && rendered144 <= 61, `144Hz display throttled to ~60 FPS (rendered: ${rendered144} frames)`);
assert(skipped144 >= 83 && skipped144 <= 86, `144Hz display skipped ~84 redundant frames (skipped: ${skipped144} frames)`);

// Test 5: Anti-burst protection on delayed frame / tab-switch
sched.reset();
sched.setTargetFps(60);
sched.checkRenderDue(5000); // initial frame
// Simulate a 500ms stall (e.g. background tab or long GC)
const stallGate = sched.checkRenderDue(5500);
assert(stallGate.isDue === true, 'Stall recovery frame renders immediately');

// Next frame at t=5508 (8ms later) must NOT render (no burst catch-up!)
const nextGate = sched.checkRenderDue(5508);
assert(nextGate.isDue === false, 'Next frame at t=5508ms is skipped — NO catch-up burst');

// Test 6: Runtime target FPS change preserves history & doesn't crash
sched.setTargetFps(45);
assert(sched.targetFps === 45, 'Target FPS updated to 45 at runtime');
const telem = sched.getTelemetry();
assert(telem.targetFps === 45, 'Telemetry reports target FPS 45');
assert(typeof telem.actualRenderFps === 'number', 'Telemetry reports numeric render FPS');

// Test 7: Slow workload exceeding target interval (e.g. 42ms MediaPipe pipeline with 30 FPS target)
// Target interval: 33.33ms. Each RAF arrives at 42ms intervals (> 33.33ms).
sched.reset();
sched.setTargetFps(30);
let slowTicks = 10;
let slowNow = 10000;
let slowRendered = 0;
let slowSkipped = 0;
for (let i = 0; i < slowTicks; i++) {
  const g = sched.checkRenderDue(slowNow);
  if (g.isDue) slowRendered++;
  else slowSkipped++;
  slowNow += 42.0; // 42ms pipeline execution per frame (~23.8 FPS)
}
assert(slowRendered === 10, 'All 10 slow frames are rendered because every frame arrives after deadline');
assert(slowSkipped === 0, 'Zero frames are skipped when pipeline time (42ms) exceeds target interval (33.3ms)');
assert(sched.skippedFrames === 0, 'Scheduler accurately reports 0 skipped frames for heavy workloads');
assert(sched.getTelemetry().skipRatio === 0, 'Scheduler telemetry reports 0% skip ratio');

// Test 8: Target FPS change resets counters to avoid mixing multi-target metrics
sched.reset();
sched.setTargetFps(30);
sched.checkRenderDue(20000);
sched.checkRenderDue(20016.6); // skipped
sched.checkRenderDue(20033.3); // rendered
assert(sched.renderedFrames === 2 && sched.skippedFrames === 1, 'Initial session recorded 2 rendered and 1 skipped');
sched.setTargetFps(60);
assert(sched.renderedFrames === 0 && sched.skippedFrames === 0, 'Changing target FPS resets frame counters');

// Test 9: Explicit resetCounters() method
sched.checkRenderDue(30000);
assert(sched.renderedFrames === 1, 'Rendered frame recorded');
sched.resetCounters();
assert(sched.renderedFrames === 0 && sched.skippedFrames === 0, 'Explicit resetCounters() resets counters');

console.log('======================================================');
console.log(`TOTAL: ${passed} / ${passed + failed} PASSED (${failed} FAILED)`);
console.log('======================================================');

if (failed > 0) process.exit(1);
else process.exit(0);
