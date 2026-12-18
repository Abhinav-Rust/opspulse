// Throwaway validator for infra templates (not part of the shipped app).
const fs = require('fs');
const files = ['infra/template.yaml', 'infra/customer-onboarding-role.yaml'];
let failed = false;
for (const f of files) {
  const t = fs.readFileSync(f, 'utf8');
  const lines = t.split(/\r?\n/);
  console.log(`${f}: lines=${lines.length}`);
  if (lines.length >= 220) { console.log('  FAIL: exceeds 220-line limit'); failed = true; }
  const secrets = t.match(/(?<![A-Za-z])(AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?<![\w])aws_secret_access_key(?![\w])/gi);
  console.log(`  hardcoded-credential-hits: ${secrets ? JSON.stringify(secrets) : 'none'}`);
  if (secrets) failed = true;
  const tabs = t.match(/\t/g);
  console.log(`  tab-characters: ${tabs ? tabs.length : 0}`);
  if (tabs) failed = true;
  // Basic YAML sanity: no line may start with a tab; every key line matches "  Key:" or "- " patterns.
  const badIndent = lines.filter((l, i) => /^\t/.test(l));
  if (badIndent.length) { console.log(`  FAIL: tab-indented lines at ${badIndent.length} spots`); failed = true; }
  // Required resource checks
  if (f.endsWith('template.yaml')) {
    for (const must of ['AWS::Cognito::UserPool', 'AWS::Cognito::UserPoolClient', 'AWS::Serverless::HttpApi',
      'AWS::DynamoDB::Table', 'AWS::S3::Bucket', 'AWS::Events::Rule', 'AWS::Serverless::Function',
      '/health', '/api/incidents', '/api/metrics', '/api/nodes', '/v1/traces',
      '/api/incidents/{id}/diagnose', '/api/incidents/{id}/remediate', '/api/finops/scan',
      'PAY_PER_REQUEST', 'BlockPublicPolicy']) {
      if (!t.includes(must)) { console.log(`  FAIL: missing ${must}`); failed = true; }
    }
  } else {
    for (const must of ['sts:AssumeRole', 'sts:ExternalId', 'cloudwatch:GetMetricData', 'ec2:DescribeInstances',
      'ce:GetCostAndUsage', 'ssm:SendCommand', 'NoEcho: true']) {
      if (!t.includes(must)) { console.log(`  FAIL: missing ${must}`); failed = true; }
    }
  }
}
console.log(failed ? 'VALIDATION FAILED' : 'VALIDATION PASSED');
process.exit(failed ? 1 : 0);
