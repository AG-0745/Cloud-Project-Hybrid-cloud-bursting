const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { LambdaClient, UpdateFunctionCodeCommand, GetFunctionCommand } = require('@aws-sdk/client-lambda');

async function updateLambda() {
  console.log('Uploading updated lambda-worker.zip to AWS Lambda...');

  const region = process.env.AWS_REGION || 'ap-south-1';
  const credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  };

  const client = new LambdaClient({ region, credentials });
  const zipPath = path.resolve(__dirname, '../workers/lambda-worker/lambda-worker.zip');
  const zipBuffer = fs.readFileSync(zipPath);

  const res = await client.send(new UpdateFunctionCodeCommand({
    FunctionName: process.env.LAMBDA_FUNCTION_NAME || 'cloud-burst-lambda-worker',
    ZipFile: zipBuffer
  }));

  console.log(`Upload initiated. Function ARN: ${res.FunctionArn}`);
  console.log('Waiting for Lambda update status to become Successful...');

  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const fn = await client.send(new GetFunctionCommand({
      FunctionName: process.env.LAMBDA_FUNCTION_NAME || 'cloud-burst-lambda-worker'
    }));
    const status = fn.Configuration.LastUpdateStatus;
    process.stdout.write(`   Status: ${status}... \n`);
    if (status === 'Successful') {
      console.log('Lambda update completed successfully.');
      return;
    }
  }
}

updateLambda().catch(err => {
  console.error('Failed to update Lambda:', err.message);
  process.exit(1);
});
