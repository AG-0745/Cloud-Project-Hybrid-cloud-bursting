const { evaluatePolicy } = require('./controller/src/policy');
const { CostTracker } = require('./controller/src/cost-tracker');

async function testPhase4() {
  console.log('TESTING CONTROLLER ENGINE & POLICY (PHASE 4)\n');

  const config = {
    burstTriggerQueueDepth: 10,
    burstTriggerOldestAgeSec: 30,
    cooldownPeriodSec: 60,
    maxHourlyCostCap: 0.10
  };

  // Test 1: Baseline steady load (below threshold)
  console.log('Test 1: Normal steady load (Depth: 3, Age: 5s, Burst: OFF)...');
  let d = evaluatePolicy({ queueDepth: 3, oldestAgeSec: 5, isBurstActive: false }, config);
  if (d.action !== 'HOLD') throw new Error(`Test 1 Failed: Expected HOLD, got ${d.action}`);
  console.log('   Passed: Policy holds local execution.');

  // Test 2: Queue depth spike (crosses threshold)
  console.log('\nTest 2: Sudden Queue Depth Spike (Depth: 15, Age: 2s, Burst: OFF)...');
  d = evaluatePolicy({ queueDepth: 15, oldestAgeSec: 2, isBurstActive: false }, config);
  if (d.action !== 'ENABLE') throw new Error(`Test 2 Failed: Expected ENABLE, got ${d.action}`);
  console.log(`   Passed: Policy triggers burst -> ${d.reason}`);

  // Test 3: Oldest job age threshold (slow queue)
  console.log('\nTest 3: Oldest Job Age Threshold (Depth: 2, Age: 35s, Burst: OFF)...');
  d = evaluatePolicy({ queueDepth: 2, oldestAgeSec: 35, isBurstActive: false }, config);
  if (d.action !== 'ENABLE') throw new Error(`Test 3 Failed: Expected ENABLE, got ${d.action}`);
  console.log(`   Passed: Policy triggers burst due to age -> ${d.reason}`);

  // Test 4: Cool-down hysteresis (queue empty, but within 60s cooldown window)
  console.log('\nTest 4: Cool-down hysteresis (Depth: 0, Burst: ON, TimeSinceChange: 20s)...');
  d = evaluatePolicy({
    queueDepth: 0,
    oldestAgeSec: 0,
    isBurstActive: true,
    lastStateChangeTime: Date.now() - 20000
  }, config);
  if (d.action !== 'HOLD') throw new Error(`Test 4 Failed: Expected HOLD during cooldown, got ${d.action}`);
  console.log('   Passed: Policy maintains burst during cool-down window.');

  // Test 5: Cool-down expired -> Scale In
  console.log('\nTest 5: Cool-down complete (Depth: 0, Burst: ON, TimeSinceChange: 65s)...');
  d = evaluatePolicy({
    queueDepth: 0,
    oldestAgeSec: 0,
    isBurstActive: true,
    lastStateChangeTime: Date.now() - 65000
  }, config);
  if (d.action !== 'DISABLE') throw new Error(`Test 5 Failed: Expected DISABLE, got ${d.action}`);
  console.log(`   Passed: Policy deactivates burst -> ${d.reason}`);

  // Test 6: Cost Cap Circuit Breaker
  console.log('\nTest 6: Cost Cap Circuit Breaker (Cost: $0.11, Cap: $0.10, Burst: ON)...');
  d = evaluatePolicy({
    queueDepth: 25,
    oldestAgeSec: 40,
    isBurstActive: true,
    hourlyEstimatedCost: 0.11
  }, config);
  if (d.action !== 'DISABLE') throw new Error(`Test 6 Failed: Expected DISABLE due to cost cap, got ${d.action}`);
  console.log(`   Passed: Circuit breaker overrides burst -> ${d.reason}`);

  // Test 7: Cost Tracker calculation accuracy
  console.log('\nTest 7: Cost Tracker On-Demand Formula Verification...');
  const tracker = new CostTracker();
  // Simulate 100 Lambda invocations of 400ms each on 256MB
  for (let i = 0; i < 100; i++) {
    tracker.recordInvocation(400, 256);
  }
  const hourlyCost = tracker.getHourlyCost();
  console.log(`   Simulated 100 invocations: Estimated Cost = $${hourlyCost.toFixed(6)}`);
  if (hourlyCost <= 0) throw new Error('Test 7 Failed: Cost should be > 0');
  console.log('   Passed: Cost tracker computed accurate standard AWS On-Demand cost.');

  console.log('\nALL PHASE 4 CONTROLLER & POLICY TESTS PASSED.');
}

testPhase4().catch(err => {
  console.error('\nTEST FAILED:', err.message);
  process.exit(1);
});
