const sharp = require('sharp');

/**
 * Generate a synthetic PNG image of given size and color
 */
async function generateTestImage(jobIndex, totalJobs) {
  const colors = ['#2563eb', '#7c3aed', '#db2777', '#059669', '#d97706'];
  const color = colors[jobIndex % colors.length];

  const svg = `
    <svg width="800" height="600" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="${color}"/>
      <circle cx="400" cy="300" r="160" fill="#ffffff" opacity="0.2"/>
      <text x="400" y="290" font-size="36" font-family="Arial" font-weight="bold" fill="#ffffff" text-anchor="middle">
        Cloud Bursting Job #${jobIndex + 1}
      </text>
      <text x="400" y="340" font-size="20" font-family="Arial" fill="#e2e8f0" text-anchor="middle">
        Workload Simulation (${jobIndex + 1}/${totalJobs})
      </text>
    </svg>
  `;

  return await sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Workload generation patterns:
 * Sized conservatively to guarantee $0 cost and stay within S3 PUT quotas
 */
const PATTERNS = {
  // Steady state: 15 jobs, 1 job every 2 seconds
  steady: {
    name: 'steady',
    description: 'Steady baseline load (15 jobs @ 1 job every 2s)',
    totalJobs: 15,
    async schedule(submitJob) {
      for (let i = 0; i < 15; i++) {
        await submitJob(i, 15);
        if (i < 14) await new Promise(r => setTimeout(r, 2000));
      }
    }
  },

  // Sudden Spike: 25 jobs submitted in an immediate burst
  spike: {
    name: 'spike',
    description: 'Sudden burst spike (25 jobs dropped simultaneously)',
    totalJobs: 25,
    async schedule(submitJob) {
      const promises = [];
      for (let i = 0; i < 25; i++) {
        promises.push(submitJob(i, 25));
        // slight 50ms jitter to simulate concurrent HTTP requests
        await new Promise(r => setTimeout(r, 50));
      }
      await Promise.all(promises);
    }
  },

  // Gradual Ramp: 25 jobs, increasing rate from 1/sec to 4/sec
  ramp: {
    name: 'ramp',
    description: 'Gradual ramp-up (25 jobs with increasing arrival rate)',
    totalJobs: 25,
    async schedule(submitJob) {
      let delayMs = 1200;
      for (let i = 0; i < 25; i++) {
        await submitJob(i, 25);
        await new Promise(r => setTimeout(r, delayMs));
        delayMs = Math.max(250, delayMs - 45); // Gradually speed up
      }
    }
  }
};

module.exports = { generateTestImage, PATTERNS };
