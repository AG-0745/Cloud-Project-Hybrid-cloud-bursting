# Cloud Bursting Framework for Spiky Workloads (Cloud Computing Project)

A **Cloud Computing subject project** demonstrating **Hybrid Cloud Bursting** using **AWS Services** (`Amazon S3`, `Amazon SQS`, `AWS Lambda`, and `Amazon CloudWatch`) combined with a capped on-premise **Node.js** worker pool.

By default, image compression jobs run **for free on local hardware**. When a sudden traffic spike overwhelms the local queue, an automated **Burst Controller** wakes up **AWS Lambda** to drain the backlog in parallel, then scales back to zero (`$0` idle cost) once the spike clears.

---

## 1. Problem Statement & Project Objective

### The Problem
Campus and enterprise applications (like assignment portals or ID-card image uploaders) face **spiky workloads**:
- **Local-Only (On-Premise):** Handles normal daily traffic for `$0` cloud cost, but during sudden spikes (e.g., 25+ users uploading at once), fixed local servers bottleneck and users experience high queue delays (`p95` tail latency spikes). Buying extra servers just for occasional spikes wastes budget.
- **Cloud-Only (100% AWS):** Handles spikes fast, but pays cloud compute fees even for routine baseline tasks while local computers sit idle.

### The Objective
Build an automated **Hybrid Cloud Bursting Framework** that:
1. Processes normal baseline workloads on **capped local workers** (`2` concurrent slots) at `$0` compute cost.
2. Uses **Amazon SQS** and **Amazon S3** as the shared cloud bridge between local hardware and AWS.
3. Automatically **bursts to AWS Lambda** when queue depth reaches `>= 10` messages (or oldest job waits `>= 30s`).
4. Scales Lambda back to **Standby (zero instances)** after a `60s` empty cool-down window, protected by a `$0.10/hr` cost **Circuit Breaker**.
5. Visualizes real-time cloud autoscaling, latency (`p50`/`p95`), and cost on a live **Observability Dashboard**.

---

## 2. System Architecture & AWS Services Used

```
                         +------------------------------------+
                         |            Client / User           |
                         +------------------------------------+
                                           |
                                           v (Upload image)
                         +------------------------------------+
                         |          API Gateway / API         |
                         |      (Node.js / Express :3000)     |
                         +------------------------------------+
                                 |                     |
         1. Upload Raw Image     |                     | 2. Push Job Ticket
                                 v                     v
                         +---------------+     +---------------+
                         |   Amazon S3   |     |   Amazon SQS  |
                         | (Raw / Output)|     |  (Job Queue)  |
                         +---------------+     +---------------+
                           ^           ^          |         |
        Download raw /     |           |          |         |
        Upload WebP output |           |          |         |
                           |           |          |         |
        +----------------------+       |          |         |
        |  Local Worker Pool   |<-----------------+         |
        | (Capped: 2 Workers)  |  (20s Long-Polling)        |
        +----------------------+                            |
                                                            |
                                Enabled ONLY during BURST   |
                                                            v
                                        +-------------------------------+
                                        |       AWS Lambda Worker       |
                                        | (Event Source Mapping on SQS) |
                                        +-------------------------------+
                                                        ^
                                                        | Toggles ESM (Enabled: true/false)
                                                        |
                                        +-------------------------------+
                                        |     Burst Controller Engine   |
                                        |    (Checks SQS every 5 sec)   |
                                        +-------------------------------+
```

### AWS Services Used & Why
| AWS Service | Role in Project | What It Does |
| :--- | :--- | :--- |
| **Amazon S3** | Shared Cloud Storage | Stores uploaded raw images (`inputs/`) and compressed WebP results (`outputs/`) so both local workers and AWS Lambda access the same files. |
| **Amazon SQS** | Decoupled Job Queue | Holds lightweight JSON job tickets, absorbs sudden traffic bursts, uses **20s Long Polling** (reduces empty API calls), and **60s Visibility Timeout** (prevents duplicate processing). |
| **AWS Lambda** | Elastic Serverless Compute | Runs `sharp` image compression (`800px` max width, `80%` WebP) in parallel during spikes. Connected via **SQS Event Source Mapping (ESM)** and scales to zero when disabled. |
| **Amazon CloudWatch** | Telemetry & Cost Sync | Captures Lambda execution logs and duration so the dashboard can track cloud invocations and calculate real-time cost. |

---

## 3. Project Structure

- `api/` — Express REST API (`POST /api/jobs`) using `multer` to upload raw images to S3 and enqueue jobs in SQS.
- `workers/local-worker/` — Capped on-premise worker (`2` slots) long-polling SQS and compressing images locally via `sharp`.
- `workers/lambda-worker/` — AWS Lambda handler (`index.js`) packaged with Linux-x64 `sharp` binaries.
- `controller/` — Burst Controller (`controller.js`, `policy.js`, `cost-tracker.js`) inspecting SQS every `5s` and toggling Lambda ESM.
- `dashboard/` — Live Chart.js observability UI (`http://localhost:4000`).
- `load-generator/` — Synthetic workload generator (`steady`, `spike`, `ramp`) for benchmarking `local`, `cloud`, and `hybrid` modes.
- `scripts/` — Helper utilities (`kill-switch.js`, `teardown.js`, `run-all-experiments.js`, `sync-cloudwatch-metrics.js`).

---

## 4. How to Run (Clone, Setup & Present)

> **Note on Docker:** You do **not** need Docker to run or present this project. Everything runs directly with **Node.js**. (`docker-compose.yml` is only an optional mock-worker setup.)

### Step 1: Prerequisites
- **Node.js v18+** (tested on Node.js v20/v24)
- **AWS Account** (region `ap-south-1` Mumbai recommended) with:
  - An **S3 Bucket**
  - An **SQS Queue** (Visibility Timeout: `60s`, Receive Wait Time: `20s`)
  - A deployed **AWS Lambda** function (`workers/lambda-worker/`) connected to SQS via an **Event Source Mapping (ESM)**

### Step 2: Clone & Install Dependencies
```powershell
git clone <your-repo-url>
cd "Cloud Project"
npm run install:all
```

### Step 3: Configure `.env`
Because `.env` is ignored by Git (`.gitignore`) to protect your AWS keys, create it from `.env.example`:
```powershell
copy .env.example .env
```
Open `.env` and configure for **Live AWS Mode**:
```env
USE_MOCK=false
AWS_REGION=ap-south-1
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
S3_BUCKET_NAME=your-s3-bucket-name
SQS_QUEUE_URL=https://sqs.ap-south-1.amazonaws.com/123456789012/your-queue-name
LAMBDA_FUNCTION_NAME=cloud-burst-lambda-worker
LAMBDA_ESM_UUID=your-event-source-mapping-uuid
```

*(Optional — Offline Mock Smoke Test without AWS: set `USE_MOCK=true` in `.env` and run `npm run test:pipeline` to verify local S3/SQS mocking and `sharp` compression.)*

### Step 4: Start the 4 Services (Open 4 Terminals)
```powershell
# Terminal 1: Start the API Gateway (Port 3000)
npm run start:api

# Terminal 2: Start the Local On-Premise Worker (2 slots)
npm run start:worker

# Terminal 3: Start the Burst Controller (Monitors SQS every 5s)
npm run start:controller

# Terminal 4: Start the Live Dashboard (Port 4000)
npm run start:dashboard
```
Open **http://localhost:4000** in your browser.

### Step 5: Trigger a Live Cloud Burst Demo
In a 5th terminal, fire a sudden burst of 25 concurrent jobs:
```powershell
node load-generator/runner.js hybrid spike
```
Watch the dashboard at **http://localhost:4000**:
1. Queue depth spikes above the threshold (`10`).
2. The top badge switches from **`STANDBY: Local On-Premise Only`** to **`⚡ BURST ACTIVE: Offloading to AWS Lambda`**.
3. Local workers + AWS Lambda drain the queue in parallel.
4. Once empty for `60s`, the controller disables Lambda back to Standby (`$0` idle cost).

---

## 5. What the Dashboard Shows (`http://localhost:4000`)

The dashboard acts as the live monitoring screen for demonstrating Cloud Computing concepts during a presentation:

1. **Live Burst Status Badge (Top Right)**
   - Green (`STANDBY`): Traffic is low; only local hardware is running (`$0` Lambda compute).
   - Orange (`BURST ACTIVE`): Backlog crossed threshold (`>= 10` jobs or `>= 30s` wait); AWS Lambda ESM is enabled and offloading work.
2. **4 Key Metric Cards**
   - **Current Queue Depth & Oldest Message Age:** Live number of jobs waiting in Amazon SQS and how long the oldest job has waited.
   - **Total Jobs Processed:** Total completed jobs split into **Local** vs. **Cloud (Lambda)**.
   - **Offload Ratio (%):** Exact percentage of total jobs offloaded to AWS Lambda.
   - **Hourly Cost Estimate:** Real-time estimated AWS spend vs. the **`$0.10 / hr` Circuit Breaker Cap** (if hit, bursting automatically stops to prevent overspending).
3. **Real-Time Queue Depth vs. Trigger Threshold (Line Chart)**
   - Plots live SQS queue depth against the red dashed threshold line (`10` messages), visually showing the exact moment cloud bursting triggers and drains the spike.
4. **Workload Distribution (Doughnut Chart)**
   - Shows the split between **Local On-Premise** vs. **AWS Lambda Burst** execution.
5. **Latency Comparison (Bar Chart)**
   - Compares **Median (`p50` ms)** and **Tail (`p95` ms)** turnaround time between Local Workers and AWS Lambda Workers.
6. **Recent Processed Jobs (Live Table)**
   - Streams the latest completed jobs with **Job ID**, **Worker** (`Local` or `Lambda`), **Processing Duration**, and **Total Turnaround Time**.

---

## 6. Running the 3×3 Experiment Matrix

To benchmark **Local-Only**, **Cloud-Only**, and **Hybrid** modes across **Steady**, **Spike**, and **Ramp** traffic patterns:
```powershell
npm run test:experiments
```
Results are saved to `docs/experiments/results.csv`.

---

## 7. Cost Safety & Cloud Teardown

- **Emergency Kill-Switch** (immediately disables Lambda ESM and purges SQS):
  ```powershell
  node scripts/kill-switch.js
  ```
- **Full AWS Teardown** (empties S3 bucket, deletes Lambda, ESM, and SQS queues):
  ```powershell
  node scripts/teardown.js --confirm
  ```
