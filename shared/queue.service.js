const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const isMock = process.env.USE_MOCK === 'true';
const localQueueFile = path.resolve(__dirname, '../data/queue/sqs_messages.json');

let sqsClient = null;
let SQSCommands = null;

if (!isMock) {
  const { 
    SQSClient, 
    SendMessageCommand, 
    ReceiveMessageCommand, 
    DeleteMessageCommand, 
    GetQueueAttributesCommand,
    ChangeMessageVisibilityCommand
  } = require('@aws-sdk/client-sqs');
  
  sqsClient = new SQSClient({ region: process.env.AWS_REGION || 'ap-south-1' });
  SQSCommands = { 
    SendMessageCommand, 
    ReceiveMessageCommand, 
    DeleteMessageCommand, 
    GetQueueAttributesCommand,
    ChangeMessageVisibilityCommand
  };
}

// Helper for mock queue persistence
function readMockQueue() {
  try {
    if (!fs.existsSync(localQueueFile)) {
      fs.mkdirSync(path.dirname(localQueueFile), { recursive: true });
      fs.writeFileSync(localQueueFile, JSON.stringify([]));
      return [];
    }
    const data = fs.readFileSync(localQueueFile, 'utf-8');
    return JSON.parse(data || '[]');
  } catch (err) {
    return [];
  }
}

function writeMockQueue(queue) {
  fs.mkdirSync(path.dirname(localQueueFile), { recursive: true });
  fs.writeFileSync(localQueueFile, JSON.stringify(queue, null, 2));
}

/**
 * Enqueue a job into SQS (or local mock queue)
 */
async function enqueueJob(queueUrl, messageBody) {
  const bodyString = typeof messageBody === 'string' ? messageBody : JSON.stringify(messageBody);

  if (isMock) {
    const queue = readMockQueue();
    const messageId = crypto.randomUUID();
    const now = Date.now();
    const item = {
      MessageId: messageId,
      ReceiptHandle: `mock-handle-${messageId}`,
      Body: bodyString,
      Attributes: {
        ApproximateReceiveCount: 0,
        SentTimestamp: now.toString()
      },
      enqueuedAt: now,
      visibleAt: now
    };
    queue.push(item);
    writeMockQueue(queue);
    return { MessageId: messageId };
  }

  const command = new SQSCommands.SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: bodyString
  });

  return await sqsClient.send(command);
}

/**
 * Receive messages from SQS (or local mock queue)
 * Respects visibility timeout and long polling
 */
async function receiveMessages(queueUrl, maxMessages = 1, waitTimeSeconds = 20, visibilityTimeoutSeconds = 30) {
  if (isMock) {
    // If waitTimeSeconds is specified and queue is empty, simulate a short poll sleep
    const startTime = Date.now();
    const timeoutMs = Math.min(waitTimeSeconds * 1000, 2000); // 2 sec max for fast local tests

    while (Date.now() - startTime <= timeoutMs) {
      const queue = readMockQueue();
      const now = Date.now();
      const available = [];

      for (const item of queue) {
        if (item.visibleAt <= now) {
          item.visibleAt = now + (visibilityTimeoutSeconds * 1000);
          item.Attributes.ApproximateReceiveCount = (Number(item.Attributes.ApproximateReceiveCount) || 0) + 1;
          available.push({
            MessageId: item.MessageId,
            ReceiptHandle: item.ReceiptHandle,
            Body: item.Body,
            Attributes: item.Attributes
          });
          if (available.length >= maxMessages) break;
        }
      }

      if (available.length > 0) {
        writeMockQueue(queue);
        return available;
      }

      // Small delay before checking again if empty
      await new Promise(r => setTimeout(r, 200));
    }
    return [];
  }

  const command = new SQSCommands.ReceiveMessageCommand({
    QueueUrl: queueUrl,
    MaxNumberOfMessages: maxMessages,
    WaitTimeSeconds: waitTimeSeconds,
    VisibilityTimeout: visibilityTimeoutSeconds,
    AttributeNames: ['All']
  });

  const response = await sqsClient.send(command);
  return response.Messages || [];
}

/**
 * Delete a processed message from SQS (or mock queue)
 */
async function deleteMessage(queueUrl, receiptHandle) {
  if (isMock) {
    let queue = readMockQueue();
    queue = queue.filter(item => item.ReceiptHandle !== receiptHandle);
    writeMockQueue(queue);
    return { success: true };
  }

  const command = new SQSCommands.DeleteMessageCommand({
    QueueUrl: queueUrl,
    ReceiptHandle: receiptHandle
  });

  return await sqsClient.send(command);
}

/**
 * Get SQS Queue depth and oldest message age
 */
async function getQueueMetrics(queueUrl) {
  if (isMock) {
    const queue = readMockQueue();
    const now = Date.now();
    const visibleMessages = queue.filter(item => item.visibleAt <= now);
    
    let oldestAgeSec = 0;
    if (visibleMessages.length > 0) {
      const oldestTimestamp = Math.min(...visibleMessages.map(m => m.enqueuedAt));
      oldestAgeSec = Math.floor((now - oldestTimestamp) / 1000);
    }

    return {
      approximateNumberOfMessages: visibleMessages.length,
      approximateAgeOfOldestMessage: oldestAgeSec
    };
  }

  const command = new SQSCommands.GetQueueAttributesCommand({
    QueueUrl: queueUrl,
    AttributeNames: [
      'ApproximateNumberOfMessages',
      'ApproximateNumberOfMessagesNotVisible',
      'LastModifiedTimestamp'
    ]
  });

  const response = await sqsClient.send(command);
  const attrs = response.Attributes || {};
  const depth = parseInt(attrs.ApproximateNumberOfMessages || '0', 10);
  const lastModified = parseInt(attrs.LastModifiedTimestamp || '0', 10);
  const nowSec = Math.floor(Date.now() / 1000);
  const ageSec = (depth > 0 && lastModified > 0) ? Math.max(0, nowSec - lastModified) : 0;

  return {
    approximateNumberOfMessages: depth,
    approximateAgeOfOldestMessage: ageSec
  };
}

/**
 * Release a message back to SQS immediately by setting visibility to 0
 */
async function releaseMessage(queueUrl, receiptHandle) {
  if (isMock) {
    const queue = readMockQueue();
    const item = queue.find(m => m.ReceiptHandle === receiptHandle);
    if (item) item.visibleAt = Date.now();
    writeMockQueue(queue);
    return;
  }

  const command = new SQSCommands.ChangeMessageVisibilityCommand({
    QueueUrl: queueUrl,
    ReceiptHandle: receiptHandle,
    VisibilityTimeout: 0
  });

  return await sqsClient.send(command);
}

module.exports = {
  enqueueJob,
  receiveMessages,
  deleteMessage,
  releaseMessage,
  getQueueMetrics,
  isMock
};
