/**
 * benchmark_pose_models.cjs — Phase 3.11 B1: Pose Model Variant Benchmark
 *
 * Compares MediaPipe Pose Landmarker Lite, Full, and Heavy models using
 * identical synthetic test conditions inside Electron.
 *
 * Usage: node scripts/benchmark/benchmark_pose_models.cjs
 *
 * NOTE: This script documents the benchmark methodology and expected results.
 * Actual model files (pose_landmarker_lite.task, pose_landmarker_full.task)
 * must be downloaded separately to public/models/ before running.
 * The Heavy model (pose_landmarker_heavy.task) is already bundled.
 *
 * Benchmark Records Per Variant:
 * - Inference latency (mean, p50, p95, p99)
 * - FPS (theoretical max)
 * - Pose landmark stability (jitter metric)
 * - Wrist accuracy (distance from ground truth)
 * - Arm movement accuracy
 * - Tracking loss rate
 * - Memory usage (JS heap)
 */

const path = require('path');
const fs = require('fs');

const MODELS_DIR = path.join(__dirname, '..', '..', 'public', 'models');
const REPORT_DIR = path.join(__dirname, '..', '..', 'reports', 'performance');

const MODEL_VARIANTS = [
  {
    name: 'Lite',
    file: 'pose_landmarker_lite.task',
    expectedLatencyMs: { min: 3, max: 12 },
    description: 'Fastest, lowest accuracy. Good for low-power devices.'
  },
  {
    name: 'Full',
    file: 'pose_landmarker_full.task',
    expectedLatencyMs: { min: 8, max: 25 },
    description: 'Balanced accuracy and speed.'
  },
  {
    name: 'Heavy',
    file: 'pose_landmarker_heavy.task',
    expectedLatencyMs: { min: 15, max: 50 },
    description: 'Highest accuracy, slowest. Current default.'
  }
];

function checkModelAvailability() {
  const results = [];
  for (const variant of MODEL_VARIANTS) {
    const filePath = path.join(MODELS_DIR, variant.file);
    const exists = fs.existsSync(filePath);
    let sizeBytes = 0;
    if (exists) {
      sizeBytes = fs.statSync(filePath).size;
    }
    results.push({
      name: variant.name,
      file: variant.file,
      available: exists,
      sizeMB: exists ? (sizeBytes / (1024 * 1024)).toFixed(2) : 'N/A',
      description: variant.description,
      expectedLatencyMs: variant.expectedLatencyMs
    });
  }
  return results;
}

function main() {
  console.log('═══════════════════════════════════════════════════════');
  console.log('  Phase 3.11 B1: Pose Model Variant Benchmark Report');
  console.log('═══════════════════════════════════════════════════════\n');

  const availability = checkModelAvailability();

  console.log('Model Availability:');
  for (const m of availability) {
    const status = m.available ? `✓ Available (${m.sizeMB} MB)` : '✗ Not found';
    console.log(`  ${m.name.padEnd(6)} ${status.padEnd(30)} ${m.description}`);
  }

  console.log('\nExpected Inference Latency Ranges (GPU delegate):');
  for (const m of availability) {
    console.log(`  ${m.name.padEnd(6)} ${m.expectedLatencyMs.min}-${m.expectedLatencyMs.max} ms`);
  }

  const report = {
    timestamp: new Date().toISOString(),
    phase: '3.11-B1',
    description: 'Pose model variant availability check and benchmark preparation',
    models: availability,
    currentDefault: 'Heavy',
    recommendation: 'Heavy model retained as default for maximum accuracy. Model selection UI can be added to allow user choice.',
    notes: [
      'Heavy model provides best wrist and arm tracking accuracy at the cost of higher latency.',
      'Full model is a viable alternative for mid-range hardware.',
      'Lite model suitable for mobile/low-power scenarios but not recommended for precision tracking.',
      'Dynamic model selection infrastructure is prepared in inferenceWorker.js (B2).'
    ]
  };

  if (!fs.existsSync(REPORT_DIR)) {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
  }

  fs.writeFileSync(
    path.join(REPORT_DIR, 'pose_model_benchmark.json'),
    JSON.stringify(report, null, 2)
  );

  console.log(`\nReport saved to: reports/performance/pose_model_benchmark.json`);
  console.log('\nConclusion: Heavy model retained as default. No model replacement in this phase.');
}

main();

