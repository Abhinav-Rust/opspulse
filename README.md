# OpsPulse — AI Cloud Observability & Autonomous SRE Platform

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Cloud: AWS Native](https://img.shields.io/badge/Cloud-AWS%20Native-orange.svg)](https://aws.amazon.com/)
[![Hosting: AWS Amplify](https://img.shields.io/badge/Hosting-AWS%20Amplify-cyan.svg)](https://www.opspulse.in)
[![Status: Prototype / In Development](https://img.shields.io/badge/Status-Prototype%20%2F%20In%20Development-emerald.svg)](https://www.opspulse.in)

**OpsPulse Technologies** is an early-stage cloud software initiative founded in India in 2026 by Abhinav Sharma. We are building an autonomous cloud observability and incident remediation platform architected for Amazon Web Services (AWS).

---

## 🌐 Current State

- **Live Web Application**: Hosted publicly on **AWS Amplify** at [https://www.opspulse.in](https://www.opspulse.in) with Amazon CloudFront global edge delivery and automated TLS/SSL certificate management.
- **Demo Sandbox (default)**: When `VITE_OPSPULSE_API_URL` is **not** set at build time, the SPA runs entirely client-side against seeded telemetry. This is the seamless default for unauthenticated/static Amplify visitors — no backend, no credentials, no AWS resources touched.
- **Live API mode (opt-in)**: Set `VITE_OPSPULSE_API_URL` to the deployed API Gateway base URL and the same UI transparently switches to the real serverless backend (`src/api/client.ts`). If the live call fails, the client fails soft back to the Demo Sandbox.

---

## 🏗️ Implemented Architecture

```
src/                              React 19 + TypeScript + Vite SPA
  api/client.ts                   Typed API client + Demo Sandbox fallback
  components/                     Console, topology mesh, terminal modal, modals
  data/mockData.ts                Seeded Demo Sandbox telemetry
infra/
  template.yaml                   AWS SAM stack (HTTP API, Lambda, DynamoDB, S3, Cognito)
  customer-onboarding-role.yaml   Cross-account read-only onboarding IAM role
services/api/                     Serverless API (TypeScript, Node >= 20)
  src/handlers.ts                 GET /api/incidents, POST .../diagnose, .../remediate, /api/finops/scan
  src/safety_policy.ts            Deterministic pre-execution safety kernel (TS mirror)
  src/diagnose.ts                 Amazon Bedrock Converse + deterministic fallback
  src/trace_ingestor.ts           POST /v1/traces OTLP ingestion
  src/alarm_processor.ts          CloudWatch alarm -> incident pipeline
  src/store_dynamo.ts             DynamoDB incident / audit-log persistence
  tests/                          node --test suites (36 tests)
services/agent/                   Rust workspace (std-only, no external crates)
  crates/safety-kernel/           Safe Rust wrapper over the C-ABI kernel
  crates/opspulse-agent/          CLI: --check-policy, --simulate-otlp
safety/                           Formally-specified safety kernel
  lustre/circuit_breaker.lus      Lustre synchronous circuit breaker
  spark/opspulse_guard.ads|adb    Ada/SPARK remediation policy contract
  c_abi/opspulse_safety_kernel.*  C11 C-ABI kernel (zero heap allocation)
```

### Safety Kernel Gate

Every remediation is gated **before** execution by a total, pure, fail-closed kernel. The same policy is expressed four ways and kept in lockstep:

| Rule | Value |
| :--- | :--- |
| Policy version | `opspulse-safety-kernel/1.0.0` |
| Blast radius cap | `<= 10%` of fleet (1000 bps) |
| Prod-locked guard | denies targets tagged `env=prod-locked` |
| SSM allowlist | 5 documents only (`OpsPulse-RestartService`, `-RotateLogs`, `-FlushCache`, `-ScaleAsgDesiredCapacity`, `-CollectDiagnostics`) |
| Cooldown | 300 s per workspace + document |
| Circuit breaker | latches OPEN after an executed action followed by 2 consecutive rising-error ticks |

The Autonomous Terminal Modal surfaces this gate in its header strip and execution log.

---

## 📊 Honest Status Table

| Component | State | Notes |
| :--- | :---: | :--- |
| React SPA (`src/`) | **Live / Verified** | `npm run lint` 0 errors, `npm run build` succeeds |
| Demo Sandbox mode | **Live / Verified** | Default when `VITE_OPSPULSE_API_URL` unset |
| Typed API client (`src/api/client.ts`) | **Live / Verified** | Live + sandbox paths both build-verified |
| Serverless API (`services/api/`) | **Verified locally** | 36/36 `node --test` pass; typecheck clean |
| Safety kernel (`safety/`, `services/agent/`) | **Verified locally** | 19/19 `cargo test --workspace` pass |
| AWS SAM stack (`infra/template.yaml`) | **Deployable, not deployed** | Requires `sam build && sam deploy --guided` |
| Amazon Bedrock diagnostics | **Deployable, not deployed** | Falls back to deterministic diagnosis if unavailable |
| SSM Run Command remediation | **Deployable, not deployed** | Gated by the safety kernel; dry-run supported |
| FinOps read-only scan | **Deployable, not deployed** | EC2 Describe only, no mutations |

> **Honesty note**: the backend is fully implemented and unit-tested, but it is **not** currently deployed to a live AWS account. `opspulse.in` serves the Demo Sandbox. Nothing in this repository claims live production traffic.

---

## 🛠️ Tech Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, Lucide Icons
- **Backend**: AWS Lambda (Node 20), API Gateway HTTP API, DynamoDB, S3, Cognito, Bedrock, SSM, EC2
- **Agent / Kernel**: Rust (std-only), Lustre, Ada/SPARK, C11 C-ABI
- **Hosting & CI/CD**: AWS Amplify Hosting, Route 53 DNS for `opspulse.in`

---

## 💻 Local Build & Test Commands

```bash
# Frontend
npm install
npm run dev          # local Vite dev server
npm run lint         # oxlint — expect 0 errors
npm run build        # tsc -b && vite build

# Serverless API
cd services/api
npm install
npm run typecheck    # tsc --noEmit
node --test tests/api.test.mjs tests/alarm.test.mjs

# Rust agent + safety kernel (add ~/.cargo/bin to PATH on Windows)
cd services/agent
cargo test --workspace
```

### Enabling Live API Mode

```bash
# Build-time env var; leave unset to keep the Demo Sandbox default.
VITE_OPSPULSE_API_URL=https://<api-id>.execute-api.<region>.amazonaws.com/prod npm run build
```

---

## ☁️ AWS SAM Deployment

```bash
cd infra
sam build --template template.yaml
sam deploy --guided
```

`sam deploy` provisions the HTTP API, Lambda functions, DynamoDB tables, S3 telemetry bucket, and Cognito user pool, and outputs `ApiBaseUrl`. Feed that value into `VITE_OPSPULSE_API_URL` to switch the SPA to live mode.

---

## 📄 Organization & Inquiries

- **Domain**: [https://www.opspulse.in](https://www.opspulse.in)
- **Organization**: OpsPulse Technologies (Bootstrapped, India)
- **Founder & Systems Architect**: Abhinav Sharma ([GitHub](https://github.com/Abhinav-Rust))
- **Founder Direct Email**: `founder@opspulse.in`
- **General Inquiries**: `contact@opspulse.in`
