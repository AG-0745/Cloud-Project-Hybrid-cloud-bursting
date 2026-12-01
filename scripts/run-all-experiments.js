const path = require('path');
const fs = require('fs');
const { fork } = require('child_process');
const { runExperiment } = require('../load-generator/runner');

async function runAllExperiments() {
  console.log('HYBRID CLOUD BURSTING: 3x3 EXPERIMENT MATRIX SUITE\n');

  // Archive old results if present
  const csvDir = path.resolve(__dirname, '../docs/experiments');
  const csvFile = path.join(csvDir, 'results.csv');
  if (fs.existsSync(csvFile)) {
    const backupFile = path.join(csvDir, `results.backup_${Date.now()}.csv`);
    fs.copyFileSync(csvFile, backupFile);
    console.log(`Archived previous results to: ${path.basename(backupFile)}`);
    // Reset file with header
    fs.writeFileSync(csvFile, 'experimentId,mode,pattern,totalJobs,completedJobs,p50_ms,p95_ms,avg_ms,totalDurationSec,estimatedCostUsd\n');
  }

  // Auto-spawn Local Worker and Controller if not running externally
  console.log('\n[Orchestrator] Starting background Local Worker Pool and Burst Controller...');
  let workerProc = fork(path.resolve(__dirname, '../workers/local-worker/src/worker.js'), [], { stdio: 'ignore' });
  let controllerProc = fork(path.resolve(__dirname, '../controller/src/controller.js'), [], { stdio: 'ignore' });

  // Give processes 3 seconds to initialize
  await new Promise(r => setTimeout(r, 3000));

  const modes = ['local', 'hybrid', 'cloud'];
  const patterns = ['steady', 'spike', 'ramp'];
  const results = [];

  try {
    for (const mode of modes) {
      if (mode === 'cloud' && workerProc && !workerProc.killed) {
        console.log('\n[Orchestrator] Stopping Local Worker Pool during pure Cloud mode (prevents receive-count race conditions)...');
        workerProc.kill('SIGINT');
        workerProc = null;
        await new Promise(r => setTimeout(r, 2000));
      } else if (mode !== 'cloud' && (!workerProc || workerProc.killed)) {
        console.log('\n[Orchestrator] Ensuring Local Worker Pool is active...');
        workerProc = fork(path.resolve(__dirname, '../workers/local-worker/src/worker.js'), [], { stdio: 'ignore' });
        await new Promise(r => setTimeout(r, 2000));
      }

      for (const pattern of patterns) {
        console.log(`\nStarting Matrix Run: Mode = ${mode.toUpperCase()}, Pattern = ${pattern.toUpperCase()}`);
        try {
          const res = await runExperiment(mode, pattern);
          results.push(res);
          // 6-second cooldown between runs to allow queue to settle
          console.log('Pausing 6s for queue and worker state to settle...');
          await new Promise(r => setTimeout(r, 6000));
        } catch (err) {
          console.error(`Error in ${mode}/${pattern}:`, err.message);
        }
      }
    }
  } finally {
    console.log('\n[Orchestrator] Stopping background workers...');
    if (workerProc && !workerProc.killed) workerProc.kill('SIGINT');
    if (controllerProc && !controllerProc.killed) controllerProc.kill('SIGINT');
  }

  console.log('\nFINAL 3x3 RESULTS TABLE');
  console.log('Mode\tPattern\tJobs\tp50 (ms)\tp95 (ms)\tAvg (ms)\tCost ($)');
  for (const r of results) {
    console.log(`${r.mode}\t${r.pattern}\t${r.completedJobs}\t${r.stats.p50}\t\t${r.stats.p95}\t\t${r.stats.avg}\t\t$${r.estimatedCost}`);
  }
  console.log(`\nAll results written to: ${csvFile}`);
}

module.exports = { runAllExperiments };

if (require.main === module) {
  runAllExperiments().catch(err => {
    console.error('Experiment suite failed:', err);
    process.exit(1);
  });
}
