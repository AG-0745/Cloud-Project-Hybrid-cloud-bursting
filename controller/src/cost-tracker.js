const fs = require('fs');
const path = require('path');

/**
 * Tracks theoretical on-demand costs for AWS resources
 * (Even under Free Tier, computes exact on-demand USD value for lab report)
 */
class CostTracker {
  constructor(stateFilePath) {
    this.stateFilePath = stateFilePath || path.resolve(__dirname, '../../logs/cost-state.json');
    this.state = this.loadState();
  }

  loadState() {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        return JSON.parse(fs.readFileSync(this.stateFilePath, 'utf-8'));
      }
    } catch (e) {}

    return {
      currentHourStart: Date.now(),
      hourlyInvocations: 0,
      hourlyComputeDurationMs: 0,
      hourlyEstimatedCostUsd: 0.0,
      totalInvocations: 0,
      totalComputeDurationMs: 0,
      totalEstimatedCostUsd: 0.0
    };
  }

  saveState() {
    try {
      fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
      fs.writeFileSync(this.stateFilePath, JSON.stringify(this.state, null, 2));
    } catch (e) {}
  }

  checkHourlyReset() {
    const now = Date.now();
    const oneHourMs = 60 * 60 * 1000;
    if (now - this.state.currentHourStart >= oneHourMs) {
      this.state.currentHourStart = now;
      this.state.hourlyInvocations = 0;
      this.state.hourlyComputeDurationMs = 0;
      this.state.hourlyEstimatedCostUsd = 0.0;
      this.saveState();
    }
  }

  /**
   * Record a Lambda execution
   * Standard AWS On-Demand Pricing for Mumbai (ap-south-1):
   * - Request: $0.20 per 1,000,000 invocations ($0.0000002 / req)
   * - Compute: 256 MB = 0.25 GB -> 0.25 * $0.0000166667 = $0.0000041667 / sec
   */
  recordInvocation(durationMs = 500, memoryMb = 256) {
    this.checkHourlyReset();

    const requestCost = 0.0000002;
    const gbSeconds = (durationMs / 1000) * (memoryMb / 1024);
    const computeCost = gbSeconds * 0.0000166667;
    const incrementalCost = requestCost + computeCost;

    this.state.hourlyInvocations += 1;
    this.state.hourlyComputeDurationMs += durationMs;
    this.state.hourlyEstimatedCostUsd += incrementalCost;

    this.state.totalInvocations += 1;
    this.state.totalComputeDurationMs += durationMs;
    this.state.totalEstimatedCostUsd += incrementalCost;

    this.saveState();
    return incrementalCost;
  }

  getHourlyCost() {
    this.checkHourlyReset();
    return this.state.hourlyEstimatedCostUsd;
  }

  syncFromProcessedJobs(logsPath) {
    const file = logsPath || path.resolve(__dirname, '../../logs/processed-jobs.jsonl');
    const legacyFile = path.resolve(__dirname, '../../logs/processed-jobs.json');
    const targetFile = fs.existsSync(file) ? file : (fs.existsSync(legacyFile) ? legacyFile : null);
    if (!targetFile) return this.getHourlyCost();

    try {
      const content = fs.readFileSync(targetFile, 'utf-8');
      const oneHourAgo = Date.now() - 3600000;
      let hourlyLambdaCount = 0;
      let hourlyDurationMs = 0;

      if (targetFile.endsWith('.jsonl')) {
        const lines = content.split('\n').filter(l => l.trim().length > 0);
        for (const line of lines) {
          try {
            const entry = JSON.parse(line);
            if (entry.workerType === 'lambda' && (entry.completedAt || entry.submittedAt) >= oneHourAgo) {
              hourlyLambdaCount++;
              hourlyDurationMs += (entry.processingDurationMs || entry.totalLambdaDurationMs || 350);
            }
          } catch (e) {}
        }
      } else {
        const list = JSON.parse(content || '[]');
        for (const entry of list) {
          if (entry.workerType === 'lambda' && (entry.completedAt || entry.submittedAt) >= oneHourAgo) {
            hourlyLambdaCount++;
            hourlyDurationMs += (entry.processingDurationMs || entry.totalLambdaDurationMs || 350);
          }
        }
      }

      this.checkHourlyReset();
      const requestCost = hourlyLambdaCount * 0.0000002;
      const gbSeconds = (hourlyDurationMs / 1000) * (256 / 1024);
      const computeCost = gbSeconds * 0.0000166667;
      this.state.hourlyInvocations = hourlyLambdaCount;
      this.state.hourlyComputeDurationMs = hourlyDurationMs;
      this.state.hourlyEstimatedCostUsd = requestCost + computeCost;
      this.saveState();
    } catch (e) {}

    return this.state.hourlyEstimatedCostUsd;
  }

  getStats() {
    this.checkHourlyReset();
    return { ...this.state };
  }
}

module.exports = { CostTracker };
