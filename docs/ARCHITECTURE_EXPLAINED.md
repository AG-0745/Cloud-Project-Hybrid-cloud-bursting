# Hybrid Cloud Bursting Framework: Architecture & How It Works (Explained Simply)

---

## 1. The Core Idea: An Everyday Analogy

Imagine your college library has **2 photo-copying / printing machines** (this is your **Local On-Premise capacity**).
- On normal days, a student comes by every few minutes. The 2 machines handle everyone smoothly.
- But on the **day of an assignment submission**, 50 students show up at the exact same minute! A huge line forms out the door.
- If you buy 10 more expensive machines just for that one rush day, they will sit gathering dust for the rest of the semester (wasted college budget).
- If you don't buy them, students wait 45 minutes in line and miss their deadline.

### The Solution: "Cloud Bursting"
Instead of buying permanent machines, the librarian calls an **on-demand commercial printing company (AWS Lambda)** the second the line crosses 10 students. The company instantly prints the excess pages in parallel. The moment the line is empty again, the librarian hangs up the phone, paying only for the exact seconds the commercial printers were running.

---

## 2. High-Level System Architecture

```
                                 +------------------------------------+
                                 |            Student / User          |
                                 +------------------------------------+
                                                   |
                                                   v (Uploads image)
                                 +------------------------------------+
                                 |          API Gateway (Express)     |
                                 |            (Running locally)       |
                                 +------------------------------------+
                                         /                    \
                     1. Upload Raw Image/                      \ 2. Push Job Message
                                       v                        v
                             +------------------+      +------------------+
                             |    Amazon S3     |      |    Amazon SQS    |
                             |  (Shared Storage)|      |    (Job Queue)   |
                             +------------------+      +------------------+
                                  ^        ^                |        |
                                  |        |                |        |
            Download Raw /        |        |                |        |
            Upload Processed WebP |        |                |        |
                                  |        |                |        |
                  +--------------------+   |                |        |
                  | Local Worker Pool  |<-------------------+        |
                  | (Capped 2 Workers) |  (Long-polls when free)     |
                  +--------------------+                             |
                                                                     |
                                                   Enabled only when |
                                                   queue backlogs    v
                                           +----------------------------------+
                                           |        AWS Lambda Worker         |
                                           |  (Serverless Elastic Compute)    |
                                           +----------------------------------+
                                                           ^
                                    Toggles Trigger State: | (Enabled: true / false)
                                                           |
                                           +----------------------------------+
                                           |      Burst Controller Engine     |
                                           |     (Watches queue every 5s)     |
                                           +----------------------------------+
```

---

## 3. How Each Component Works

### A. The Producer: API Gateway (`api/`)
- A Node.js Express server running locally on port 3000.
- When a user uploads an image:
  1. It uploads the raw image to **Amazon S3** (`inputs/` folder).
  2. It generates a small JSON ticket (manifest) containing the file location and a timestamp:
     ```json
     {
       "jobId": "job-123",
       "bucket": "cloud-burst-lab-vg-2026",
       "inputKey": "inputs/job-123.png",
       "outputKey": "outputs/job-123.webp",
       "submittedAt": 1700000000000
     }
     ```
  3. It pushes this ticket into **Amazon SQS**.

### B. Shared Storage: Amazon S3
- Why S3? Because your laptop and the AWS data center need a **shared hard drive**.
- Both your local Docker/Node.js worker and the remote AWS Lambda worker can read the raw file from `inputs/` and write the compressed result to `outputs/`.
- **Cost Guardrail**: An **S3 Lifecycle Rule** automatically purges files after 24 hours so you never pay for storage.

### C. The Task Queue: Amazon SQS
- SQS acts as the shock absorber. If 50 jobs arrive in 1 second, SQS holds them safely in memory.
- **Visibility Timeout (60 Seconds)**: When a worker (local or Lambda) grabs a job, SQS hides that job from other workers for 60 seconds. This prevents race conditions (two workers processing the same image at the same time).
- **Long Polling (20 Seconds)**: Instead of workers constantly spamming *"Any jobs? Any jobs?"* 100 times a minute (which wastes API calls), workers say *"I will wait here for 20 seconds; if a job arrives, give it to me immediately."*

### D. Primary On-Premise Capacity: Local Workers (`workers/local-worker/`)
- Simulates your college server. It is **intentionally capped** (e.g. 2 workers).
- When a job arrives, it downloads the raw image, uses `sharp` to compress it into a modern `.webp` image (saving ~75% file size), uploads it to `outputs/`, and deletes the message from SQS.
- As long as traffic is low, local workers handle 100% of the work. **AWS Lambda does not run at all ($0 cost)**.

### E. Cloud Elasticity: AWS Lambda (`workers/lambda-worker/`)
- A serverless function deployed in AWS Mumbai (`ap-south-1`).
- It has the exact same `sharp` image-compression logic as local workers, pre-packaged with Linux-x64 binaries.
- It is attached to SQS via an **Event Source Mapping (ESM)**.
- **Standby Mode**: By default, this mapping is **DISABLED**. Lambda does not poll SQS and consumes zero compute.
- **Burst Mode**: When activated, AWS automatically runs up to 5 Lambda instances in parallel to clear the backlog in seconds.

### F. The Brain: Burst Controller (`controller/src/controller.js`)
The controller runs an evaluation loop every 5 seconds. It makes decisions based on 3 clear rules:
1. **Scale Out (Trigger Burst)**:
   - If `Queue Depth >= 10` OR `Oldest Job Age >= 30 seconds`:
   - It calls AWS to **Enable** the Lambda trigger. Lambda kicks in and helps drain the queue.
2. **Scale In (Cool-down Hysteresis)**:
   - When the queue depth drops to 0, it doesn't immediately shut off Lambda (to avoid "flapping" on/off).
   - It waits for a **60-second cool-down window**. If the queue stays empty, it **Disables** the Lambda trigger.
3. **Circuit Breaker (Cost Safety)**:
   - If the estimated hourly cost ever hits **$0.10**, the controller forcefully disables the Lambda trigger and forces all jobs to stay on local hardware to protect your wallet.

### G. Live Observability Dashboard (`dashboard/`)
- Runs on port 4000 using Chart.js.
- Pulls live SQS metrics, controller state, and queries CloudWatch logs every 2 seconds.
- Displays:
  - Real-time queue depth vs. the threshold (10 messages).
  - Workload distribution donut chart (Local vs. Cloud).
  - p50 and p95 latency bar charts.
  - Estimated hourly cost vs. budget cap.

---

## 4. Activity Diagram (System Workflow)

```mermaid
flowchart TD
    Start([User Submits Image]) --> UploadS3[Upload Raw File to S3: inputs/]
    UploadS3 --> PushSQS[Push Job Message to SQS]
    
    subgraph LocalWorkerPool ["Local On-Premise Worker Pool"]
        LongPoll[Local Worker Long-Polls SQS] --> HasJob{Job Available?}
        HasJob -- Yes --> DownloadLocal[Download from S3]
        DownloadLocal --> CompressLocal[Compress via Sharp to WebP]
        CompressLocal --> UploadLocal[Upload to S3: outputs/]
        UploadLocal --> DeleteSQS[Delete Message from SQS]
        HasJob -- No --> SleepLocal[Wait 20s Long Poll]
    end
    
    subgraph ControllerLoop ["Autoscaling Controller (Every 5s)"]
        CheckMetrics[Read SQS Depth & Age] --> EvalPolicy{Queue Depth >= 10 OR Age >= 30s?}
        EvalPolicy -- Yes --> CheckCost{Hourly Cost < $0.10?}
        CheckCost -- Yes --> EnableESM[Enable Lambda SQS Trigger]
        CheckCost -- No --> CircuitBreak[Trip Circuit Breaker: Hold Local]
        
        EvalPolicy -- No --> CheckEmpty{Queue Depth == 0 AND Burst Active?}
        CheckEmpty -- Yes --> WaitCooldown{Cooldown >= 60s?}
        WaitCooldown -- Yes --> DisableESM[Disable Lambda SQS Trigger]
        WaitCooldown -- No --> HoldCooldown[Wait in Cooldown]
        CheckEmpty -- No --> HoldState[Maintain Current State]
    end

    subgraph LambdaBurst ["AWS Lambda Cloud Burst Pool"]
        EnableESM -.-> LambdaPoll[AWS ESM Polls SQS in Parallel]
        LambdaPoll --> LambdaExec[Spin up up to 5 Lambdas]
        LambdaExec --> DownloadLambda[Download Raw from S3]
        DownloadLambda --> CompressLambda[Compress via Sharp to WebP]
        CompressLambda --> UploadLambda[Upload to S3: outputs/]
        UploadLambda --> AutoAck[AWS Automatically Deletes SQS Message]
    end
```

---

## 5. Sequence Diagram (Traffic Spike Interaction)

```mermaid
sequenceDiagram
    autonumber
    actor User as Client / User
    participant API as API Gateway (Node.js)
    participant S3 as Amazon S3 Storage
    participant SQS as Amazon SQS Queue
    participant Local as Local Worker
    participant Ctrl as Burst Controller
    participant Lambda as AWS Lambda Worker

    Note over User, SQS: Normal Traffic (Under Threshold)
    User->>API: POST /api/jobs (Image 1)
    API->>S3: PutObject (inputs/job1.png)
    API->>SQS: SendMessage (job1 payload)
    Local->>SQS: ReceiveMessage (Long Poll)
    SQS-->>Local: Return job1 (Hidden for 60s)
    Local->>S3: GetObject (inputs/job1.png)
    Local->>Local: Compress with Sharp (WebP)
    Local->>S3: PutObject (outputs/job1.webp)
    Local->>SQS: DeleteMessage (job1)

    Note over User, SQS: Sudden Spike (25 Jobs Arrive in 1s)
    loop 25 Concurrent Submissions
        User->>API: POST /api/jobs (Bulk Images)
        API->>S3: PutObject (inputs/...)
        API->>SQS: SendMessage (...)
    end

    Local->>SQS: Picks up Job 2 & 3 (Capacity saturated!)
    
    Note over Ctrl, SQS: Controller Detects Spike
    Ctrl->>SQS: GetQueueAttributes()
    SQS-->>Ctrl: ApproximateNumberOfMessages = 23 (>= 10!)
    Ctrl->>Ctrl: Policy: BURST TRIGGERED
    Ctrl->>Lambda: UpdateEventSourceMapping(Enabled: true)
    
    Note over Lambda, SQS: Cloud Burst Engaged
    Lambda->>SQS: AWS ESM Polls SQS Aggressively
    par Parallel Cloud Execution (Up to 5 Instances)
        Lambda->>S3: Download Raw Files
        Lambda->>Lambda: Parallel Sharp Compression
        Lambda->>S3: Upload outputs/*.webp
        Lambda->>SQS: Auto-delete processed messages
    and Local Workers Continue
        Local->>S3: Finish Job 2 & 3
        Local->>SQS: Pick up Job 4
    end

    Note over Ctrl, SQS: Queue Drained -> Cool-down Window
    Ctrl->>SQS: GetQueueAttributes()
    SQS-->>Ctrl: ApproximateNumberOfMessages = 0
    Ctrl->>Ctrl: Start 60s Cool-down timer
    Note over Ctrl: 60s elapses with Depth = 0
    Ctrl->>Lambda: UpdateEventSourceMapping(Enabled: false)
    Note over Lambda: Scaled back to absolute ZERO ($0 cost)
```
