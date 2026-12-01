const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { CloudWatchLogsClient, DescribeLogStreamsCommand, GetLogEventsCommand } = require('@aws-sdk/client-cloudwatch-logs');

async function checkLogs() {
  const region = process.env.AWS_REGION || 'ap-south-1';
  const credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  };

  const client = new CloudWatchLogsClient({ region, credentials });
  const logGroupName = '/aws/lambda/cloud-burst-lambda-worker';

  console.log(`Checking CloudWatch Log Group: ${logGroupName}...`);

  try {
    const streamsRes = await client.send(new DescribeLogStreamsCommand({
      logGroupName,
      orderBy: 'LastEventTime',
      descending: true,
      limit: 3
    }));

    if (!streamsRes.logStreams || streamsRes.logStreams.length === 0) {
      console.log('No log streams found yet. Lambda might not have been invoked.');
      return;
    }

    const latestStream = streamsRes.logStreams[0];
    console.log(`Latest stream: ${latestStream.logStreamName}\n--- LOGS ---`);

    const eventsRes = await client.send(new GetLogEventsCommand({
      logGroupName,
      logStreamName: latestStream.logStreamName,
      limit: 50
    }));

    for (const event of eventsRes.events || []) {
      console.log(event.message.trim());
    }
  } catch (err) {
    console.error('Error fetching logs:', err.message);
  }
}

checkLogs();
