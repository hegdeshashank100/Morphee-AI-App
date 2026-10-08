/**
 * test_synthetic_multiperson_phase3_7.cjs — Phase 3.7 Synthetic Multi-Person Benchmark
 *
 * Runs synthetic landmark streams for 1P, 2P, 4P, and 8P to benchmark:
 * 1. Hungarian matching computation time.
 * 2. Avatar lease assignment time.
 * 3. Tracking stability and absence of ID collisions.
 * 4. Adaptive scheduler stress scaling under multi-person load.
 *
 * NOTE: Clearly labeled as SYNTHETIC BENCHMARK.
 */

const fs = require('fs');
const path = require('path');

async function runSyntheticBenchmark() {
  console.log('================================================================');
  console.log('MORPHEE AI — PHASE 3.7: SYNTHETIC MULTI-PERSON BENCHMARK (1P/2P/4P/8P)');
  console.log('STATUS: PURELY SYNTHETIC SIMULATION (NOT PHYSICAL WEBCAM)');
  console.log('================================================================\n');

  const { PersonTracker } = await import('../../src/modules/tracking/personTracker.js');
  const { AvatarAssignmentManager } = await import('../../src/modules/tracking/avatarAssignmentManager.js');
  const { InferenceScheduler } = await import('../../src/modules/core/inferenceScheduler.js');

  const avatarPool = [
    { id: 'avatar_b', name: 'Hana (Default)' },
    { id: 'avatar_a', name: 'Aoi' },
    { id: 'avatar_c', name: 'Chitose' },
    { id: 'avatar_orion', name: 'Orion' },
    { id: 'avatar_shino', name: 'Shino' },
    { id: 'avatar_victoria', name: 'Victoria' },
    { id: 'avatar_seed', name: 'Seed-san' },
    { id: 'avatar_cryptovoxels', name: 'Cryptovoxels' }
  ];

  function makeFace(cx, cy, radius = 0.08) {
    const lms = [];
    for (let i = 0; i < 478; i++) {
      const angle = (i / 478) * Math.PI * 2;
      lms.push({ x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius, z: 0.0 });
    }
    return lms;
  }

  function makePose(cx, cy) {
    const landmarks = Array.from({ length: 33 }, () => ({ x: cx, y: cy + 0.15, z: 0, visibility: 0.9 }));
    landmarks[0] = { x: cx, y: cy - 0.05, z: 0, visibility: 0.95 };
    landmarks[11] = { x: cx - 0.12, y: cy + 0.12, z: 0, visibility: 0.95 };
    landmarks[12] = { x: cx + 0.12, y: cy + 0.12, z: 0, visibility: 0.95 };
    landmarks[15] = { x: cx - 0.18, y: cy + 0.32, z: 0, visibility: 0.95 };
    landmarks[16] = { x: cx + 0.18, y: cy + 0.32, z: 0, visibility: 0.95 };
    return { landmarks, worldLandmarks: [] };
  }

  function makeHands(cx, cy) {
    return [
      { detectionIndex: 0, handedness: 'Left', score: 0.9, wrist: { x: cx - 0.18, y: cy + 0.32, z: 0 } },
      { detectionIndex: 1, handedness: 'Right', score: 0.9, wrist: { x: cx + 0.18, y: cy + 0.32, z: 0 } }
    ];
  }

  const personCounts = [1, 2, 4, 8];
  const results = {};

  for (const count of personCounts) {
    console.log(`--- Running Synthetic Benchmark for ${count}-Person Workload (500 frames) ---`);
    const tracker = new PersonTracker({ maxPeople: count, maxMissedFrames: 10 });
    const assigner = new AvatarAssignmentManager({ avatarPool, defaultAvatarId: 'avatar_b' });
    const scheduler = new InferenceScheduler({ profile: 'AUTO' });

    const trackingLatencies = [];
    const assignmentLatencies = [];
    let now = 1000;
    let collisions = 0;
    let avatarSwitches = 0;

    for (let frame = 0; frame < 500; frame++) {
      now += 16.67; // 60 FPS simulated timestep

      const faces = [];
      const poses = [];
      const hands = [];

      for (let p = 0; p < count; p++) {
        // Spread people horizontally across x in [0.1, 0.9]
        const cx = 0.1 + (0.8 / Math.max(1, count - 1)) * p + Math.sin(frame * 0.05 + p) * 0.02;
        const cy = 0.4 + Math.cos(frame * 0.05 + p) * 0.01;
        faces.push(makeFace(cx, cy));
        poses.push({ detectionIndex: p, ...makePose(cx, cy) });
        hands.push(...makeHands(cx, cy));
      }

      const faceResult = { faces, blendshapes: faces.map(() => []), count: faces.length };
      const bodyResult = { poses, poseCount: poses.length, hands, handCount: hands.length };

      const t0 = performance.now();
      const trackOutput = tracker.update(faceResult, bodyResult, now);
      const dtTrack = performance.now() - t0;
      trackingLatencies.push(dtTrack);

      const t1 = performance.now();
      const syncResult = assigner.sync(trackOutput.trackedPersons);
      const dtAssign = performance.now() - t1;
      assignmentLatencies.push(dtAssign);

      avatarSwitches = assigner.avatarIdSwitches;

      // Check unique avatar leases
      const leased = new Set();
      for (const p of trackOutput.trackedPersons) {
        if (p.state === 'TERMINATED') continue;
        const av = assigner.getAvatarIdForTrack(p.trackId);
        if (av) {
          if (leased.has(av)) collisions++;
          leased.add(av);
        }
      }

      // Update scheduler
      scheduler.updateMetrics({
        activeTracks: trackOutput.trackedPersons.length,
        workerLatencyMs: 15.0 + count * 4.5,
        droppedFramesRatio: 0.0,
        now
      });
    }

    function calcStats(arr) {
      const sorted = [...arr].sort((a, b) => a - b);
      const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
      return {
        mean: Number(mean.toFixed(3)),
        p50: Number(sorted[Math.floor(sorted.length * 0.5)].toFixed(3)),
        p95: Number(sorted[Math.floor(sorted.length * 0.95)].toFixed(3)),
        p99: Number(sorted[Math.floor(sorted.length * 0.99)].toFixed(3))
      };
    }

    const telem = scheduler.getTelemetry(now);

    results[`${count}P`] = {
      personCount: count,
      framesProcessed: 500,
      trackingMs: calcStats(trackingLatencies),
      assignmentMs: calcStats(assignmentLatencies),
      collisions,
      avatarSwitches,
      schedulerStressFactor: Number(scheduler.stressFactor.toFixed(2)),
      faceCadenceHz: telem.faceCadenceHz,
      poseCadenceHz: telem.poseCadenceHz,
      handCadenceHz: telem.handCadenceHz
    };

    console.log(`  Tracking Time (ms):   Mean=${results[`${count}P`].trackingMs.mean} | P95=${results[`${count}P`].trackingMs.p95}`);
    console.log(`  Assignment Time (ms): Mean=${results[`${count}P`].assignmentMs.mean} | P95=${results[`${count}P`].assignmentMs.p95}`);
    console.log(`  Stress Factor:        ${results[`${count}P`].schedulerStressFactor}`);
    console.log(`  Cadences:             Face=${telem.faceCadenceHz}Hz | Pose=${telem.poseCadenceHz}Hz | Hands=${telem.handCadenceHz}Hz`);
    console.log(`  Collisions:           ${collisions} (Strict 0 invariant)`);
    console.log(`  Avatar Switches:      ${avatarSwitches}\n`);
  }

  const outputPath = path.resolve(__dirname, '../../reports/phase3/phase3_7_synthetic_multiperson_metrics.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify({
    benchmarkType: 'SYNTHETIC_SIMULATION',
    date: new Date().toISOString(),
    results
  }, null, 2), 'utf-8');
  console.log(`[Phase 3.7] Synthetic metrics saved to: ${outputPath}\n`);
}

runSyntheticBenchmark().catch(err => {
  console.error('[Synthetic Benchmark Failed]', err);
  process.exit(1);
});
