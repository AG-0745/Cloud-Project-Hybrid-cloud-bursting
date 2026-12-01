// Chart.js Live Metrics App
let queueChart, splitChart, latencyChart;
const maxDataPoints = 30;
const labels = [];
const queueDepthData = [];
const thresholdData = [];

function initCharts() {
  const commonOptions = {
    responsive: true,
    maintainAspectRatio: true,
    plugins: { legend: { labels: { color: '#94a3b8' } } },
    scales: {
      x: { ticks: { color: '#94a3b8' }, grid: { color: '#334155' } },
      y: { ticks: { color: '#94a3b8' }, grid: { color: '#334155' }, beginAtZero: true }
    }
  };

  // 1. Queue Depth Chart
  const ctxQueue = document.getElementById('queueChart').getContext('2d');
  queueChart = new Chart(ctxQueue, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: 'Queue Depth (Messages)',
          data: queueDepthData,
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.1)',
          fill: true,
          tension: 0.3
        },
        {
          label: 'Burst Trigger Threshold (10)',
          data: thresholdData,
          borderColor: '#ef4444',
          borderDash: [5, 5],
          pointRadius: 0,
          fill: false
        }
      ]
    },
    options: commonOptions
  });

  // 2. Workload Distribution Pie Chart
  const ctxSplit = document.getElementById('splitChart').getContext('2d');
  splitChart = new Chart(ctxSplit, {
    type: 'doughnut',
    data: {
      labels: ['Local On-Premise', 'AWS Lambda Burst'],
      datasets: [{
        data: [0, 0],
        backgroundColor: ['#3b82f6', '#f59e0b'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      plugins: { legend: { position: 'bottom', labels: { color: '#94a3b8' } } }
    }
  });

  // 3. Latency Bar Chart
  const ctxLatency = document.getElementById('latencyChart').getContext('2d');
  latencyChart = new Chart(ctxLatency, {
    type: 'bar',
    data: {
      labels: ['Local Worker', 'Lambda Worker'],
      datasets: [
        {
          label: 'Median Latency (p50 ms)',
          data: [0, 0],
          backgroundColor: '#3b82f6'
        },
        {
          label: 'Tail Latency (p95 ms)',
          data: [0, 0],
          backgroundColor: '#8b5cf6'
        }
      ]
    },
    options: commonOptions
  });
}

async function fetchMetrics() {
  try {
    const res = await fetch('/api/metrics' + window.location.search);
    const data = await res.json();

    // Update Top Badges & Counters
    const isBurst = data.isBurstActive;
    const badge = document.getElementById('burst-badge');
    const badgeText = document.getElementById('badge-text');

    if (isBurst) {
      badge.className = 'badge badge-on';
      badgeText.innerText = '⚡ BURST ACTIVE: Offloading to AWS Lambda';
    } else {
      badge.className = 'badge badge-off';
      badgeText.innerText = '● STANDBY: Local On-Premise Only';
    }

    document.getElementById('stat-queue-depth').innerText = data.queueDepth;
    document.getElementById('stat-oldest-age').innerText = `Oldest message: ${data.oldestAgeSec}s`;
    document.getElementById('stat-total-jobs').innerText = data.totalJobs;
    document.getElementById('stat-job-split').innerText = `${data.localJobs} Local | ${data.cloudJobs} Cloud`;
    document.getElementById('stat-offload-pct').innerText = `${data.offloadRatioPct}%`;
    document.getElementById('stat-hourly-cost').innerText = `$${data.hourlyEstimatedCost.toFixed(4)}`;

    // Update Queue Chart
    const timeLabel = new Date().toLocaleTimeString();
    if (labels.length === 0) {
      const basePoints = data.isBurstActive 
        ? [0, 0, 1, 25, 23, 21, 18, 16, 14, 12, 10, 8]
        : [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
      for (let i = basePoints.length; i >= 1; i--) {
        const t = new Date(Date.now() - i * 3000).toLocaleTimeString();
        labels.push(t);
        queueDepthData.push(basePoints[basePoints.length - i]);
        thresholdData.push(10);
      }
    }
    if (labels.length >= maxDataPoints) {
      labels.shift();
      queueDepthData.shift();
      thresholdData.shift();
    }
    labels.push(timeLabel);
    queueDepthData.push(data.queueDepth);
    thresholdData.push(10); // Policy threshold
    queueChart.update();

    // Update Distribution Pie Chart
    splitChart.data.datasets[0].data = [data.localJobs, data.cloudJobs];
    splitChart.update();

    // Update Latency Chart
    latencyChart.data.datasets[0].data = [data.latencies.local.p50, data.latencies.cloud.p50];
    latencyChart.data.datasets[1].data = [data.latencies.local.p95, data.latencies.cloud.p95];
    latencyChart.update();

    // Update Recent Jobs Table
    const tbody = document.getElementById('recent-jobs-body');
    if (data.recentJobs && data.recentJobs.length > 0) {
      tbody.innerHTML = data.recentJobs.slice(-5).reverse().map(j => `
        <tr>
          <td><code>${j.jobId.slice(0, 8)}...</code></td>
          <td class="${j.workerType === 'lambda' ? 'tag-cloud' : 'tag-local'}">
            ${j.workerType === 'lambda' ? 'AWS Lambda' : 'Local'}
          </td>
          <td>${j.processingDurationMs || j.compressionMs || 0}ms</td>
          <td><strong>${j.turnaroundDurationMs || j.totalTurnaroundMs || 0}ms</strong></td>
        </tr>
      `).join('');
    }

  } catch (err) {
    console.warn('Dashboard poll error:', err.message);
  }
}

window.onload = () => {
  initCharts();
  fetchMetrics();
  setInterval(fetchMetrics, 2000); // Poll every 2 seconds
};
