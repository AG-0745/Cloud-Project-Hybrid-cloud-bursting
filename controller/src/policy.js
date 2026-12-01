/**
 * Pure policy evaluation logic for the Cloud Burst Controller
 */

/**
 * Evaluate current system metrics against autoscaling policies
 * 
 * @param {Object} params
 * @param {number} params.queueDepth - ApproximateNumberOfMessages in SQS
 * @param {number} params.oldestAgeSec - ApproximateAgeOfOldestMessage in seconds
 * @param {boolean} params.isBurstActive - Current state of Lambda Event Source Mapping (true if enabled)
 * @param {number|null} params.queueEmptiedAt - Timestamp (ms) when queue first reached 0 (null if queue > 0)
 * @param {number} params.hourlyEstimatedCost - Cumulative estimated cost in USD for the current hour
 * @param {Object} config - Thresholds and rules from .env
 * @returns {{ action: 'ENABLE' | 'DISABLE' | 'HOLD', reason: string }}
 */
function evaluatePolicy(params, config) {
  const {
    queueDepth = 0,
    oldestAgeSec = 0,
    isBurstActive = false,
    queueEmptiedAt = null,
    hourlyEstimatedCost = 0
  } = params;

  const {
    burstTriggerQueueDepth = 10,
    burstTriggerOldestAgeSec = 30,
    cooldownPeriodSec = 60,
    maxHourlyCostCap = 0.10
  } = config;

  const now = Date.now();

  // 1. CIRCUIT BREAKER: Cost Cap Enforcement
  if (hourlyEstimatedCost >= maxHourlyCostCap) {
    if (isBurstActive) {
      return {
        action: 'DISABLE',
        reason: `CIRCUIT BREAKER TRIPPED: Estimated hourly cost ($${hourlyEstimatedCost.toFixed(4)}) reached or exceeded cap ($${maxHourlyCostCap.toFixed(2)})`
      };
    }
    return {
      action: 'HOLD',
      reason: `BURST BLOCKED: Cost cap exceeded ($${hourlyEstimatedCost.toFixed(4)} >= $${maxHourlyCostCap.toFixed(2)})`
    };
  }

  // 2. SCALE OUT: Trigger Cloud Burst to Lambda
  if (!isBurstActive) {
    const isQueueDeep = queueDepth >= burstTriggerQueueDepth;
    const isOldestJobStale = oldestAgeSec >= burstTriggerOldestAgeSec && queueDepth > 0;

    if (isQueueDeep || isOldestJobStale) {
      return {
        action: 'ENABLE',
        reason: `BURST TRIGGERED: ${isQueueDeep ? `Queue depth (${queueDepth}) >= threshold (${burstTriggerQueueDepth})` : ''}${isQueueDeep && isOldestJobStale ? ' AND ' : ''}${isOldestJobStale ? `Oldest job age (${oldestAgeSec}s) >= threshold (${burstTriggerOldestAgeSec}s)` : ''}`
      };
    }

    return {
      action: 'HOLD',
      reason: `Normal local processing: Queue depth (${queueDepth}), Oldest age (${oldestAgeSec}s)`
    };
  }

  // 3. SCALE IN: Cool-down and Deactivate Cloud Burst
  if (isBurstActive) {
    // Only consider scale in if queue is completely drained
    if (queueDepth === 0) {
      const emptyDurationSec = queueEmptiedAt 
        ? (now - queueEmptiedAt) / 1000 
        : (params.lastStateChangeTime ? (now - params.lastStateChangeTime) / 1000 : 0);

      if (emptyDurationSec >= cooldownPeriodSec) {
        return {
          action: 'DISABLE',
          reason: `BURST COOLDOWN COMPLETE: Queue has been empty for ${Math.floor(emptyDurationSec)}s (threshold: ${cooldownPeriodSec}s)`
        };
      }
      return {
        action: 'HOLD',
        reason: `In cool-down window: Queue is empty, waiting ${Math.floor(cooldownPeriodSec - emptyDurationSec)}s more before scaling in`
      };
    }

    return {
      action: 'HOLD',
      reason: `Burst actively draining queue: Remaining depth = ${queueDepth}`
    };
  }

  return { action: 'HOLD', reason: 'Stable' };
}

module.exports = { evaluatePolicy };
