//! Policy evaluation: routes remediation requests through the safety kernel.

use crate::json::Object;
use safety_kernel as sk;

/// The strict SSM document allowlist enforced by the SPARK contract.
pub const ALLOWLIST: [&str; 5] = [
    "OpsPulse-RestartService",
    "OpsPulse-RotateLogs",
    "OpsPulse-FlushCache",
    "OpsPulse-ScaleAsgDesiredCapacity",
    "OpsPulse-CollectDiagnostics",
];

/// A single remediation request under evaluation.
pub struct Request {
    pub id: String,
    pub ssm_document: String,
    pub environment: String,
    pub target_count: u32,
    pub fleet_size: u32,
    pub cooldown_ticks_left: u32,
    pub parameters_unsafe: bool,
    pub error_rate_rising: bool,
    pub reset_cmd: bool,
}

impl Request {
    /// Converts this request into the kernel's SPARK input shape.
    pub fn to_spec(&self) -> sk::RemediationSpec {
        sk::RemediationSpec {
            document_name: self.ssm_document.clone(),
            tags: vec![("env".to_string(), self.environment.clone())],
            target_count: self.target_count,
            fleet_size: self.fleet_size,
            cooldown_ticks_left: self.cooldown_ticks_left,
            parameters_unsafe: self.parameters_unsafe,
        }
    }

    /// Blast radius as a percentage, for reporting.
    pub fn target_pct(&self) -> i32 {
        if self.fleet_size == 0 {
            return 100;
        }
        ((self.target_count as u64 * 100) / self.fleet_size as u64) as i32
    }
}

/// The kernel's decision for one request.
pub struct Decision {
    pub allowed: bool,
    pub violation: u32,
    pub violation_name: String,
    pub blast_radius_bps: u32,
    pub breaker_latched: bool,
    pub reason: String,
}

/// Evaluates one request through both kernel entry points.
///
/// The SPARK contract (`spark_validate_remediation`) is the authoritative gate;
/// the Lustre breaker (`circuit_breaker_step`) is then stepped so that a latched
/// breaker or an active cooldown window also denies execution.
pub fn evaluate(req: &Request, breaker: &mut sk::CircuitBreaker) -> Decision {
    let verdict = sk::validate_remediation(&req.to_spec());

    let step = breaker.step(
        req.error_rate_rising,
        req.target_pct(),
        req.cooldown_ticks_left as i32,
        req.reset_cmd,
    );

    let (allowed, reason) = if !verdict.allowed {
        (false, format!("SPARK contract denied: {}", verdict.reason))
    } else if step.breaker_latched {
        (
            false,
            "Lustre breaker latched OPEN after 2 consecutive rising error ticks".to_string(),
        )
    } else if !step.allow_exec {
        (
            false,
            "Lustre breaker denied: cooldown window active or blast radius exceeded".to_string(),
        )
    } else {
        (
            true,
            "SPARK contract satisfied and Lustre breaker permits execution".to_string(),
        )
    };

    Decision {
        allowed,
        violation: verdict.violation,
        violation_name: verdict.violation_name,
        blast_radius_bps: verdict.blast_radius_bps,
        breaker_latched: step.breaker_latched,
        reason,
    }
}

/// Renders one decision as a JSON object.
pub fn decision_json(req: &Request, d: &Decision) -> String {
    Object::new()
        .str("id", &req.id)
        .str("ssm_document", &req.ssm_document)
        .str("environment", &req.environment)
        .num("target_count", req.target_count as u64)
        .num("fleet_size", req.fleet_size as u64)
        .num("target_pct", req.target_pct() as u64)
        .num("blast_radius_bps", d.blast_radius_bps as u64)
        .num("cooldown_ticks_left", req.cooldown_ticks_left as u64)
        .bool("error_rate_rising", req.error_rate_rising)
        .bool("reset_cmd", req.reset_cmd)
        .bool("allowed", d.allowed)
        .num("violation_code", d.violation as u64)
        .str("violation_name", &d.violation_name)
        .bool("breaker_latched", d.breaker_latched)
        .str("reason", &d.reason)
        .render()
}

/// The canonical policy-check matrix exercised by `--check-policy`.
pub fn policy_matrix() -> Vec<Request> {
    let base = |id: &str, doc: &str, env: &str, target: u32, fleet: u32| Request {
        id: id.to_string(),
        ssm_document: doc.to_string(),
        environment: env.to_string(),
        target_count: target,
        fleet_size: fleet,
        cooldown_ticks_left: 0,
        parameters_unsafe: false,
        error_rate_rising: false,
        reset_cmd: false,
    };

    vec![
        base("policy-01-allow-dev", "OpsPulse-RestartService", "dev", 5, 100),
        base("policy-02-allow-staging-max-10pct", "OpsPulse-ScaleAsgDesiredCapacity", "staging", 10, 100),
        base("policy-03-deny-prod-locked", "OpsPulse-RestartService", "prod-locked", 1, 100),
        base("policy-04-deny-blast-radius-25pct", "OpsPulse-FlushCache", "staging", 25, 100),
        base("policy-05-deny-ssm-not-allowlisted", "AWS-RunShellScript", "dev", 5, 100),
        base("policy-06-deny-invalid-targets", "OpsPulse-RotateLogs", "staging", 0, 100),
        base("policy-07-deny-invalid-fleet-size", "OpsPulse-CollectDiagnostics", "staging", 5, 0),
        Request {
            id: "policy-08-deny-cooldown-active".to_string(),
            ssm_document: "OpsPulse-RestartService".to_string(),
            environment: "staging".to_string(),
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 30,
            parameters_unsafe: false,
            error_rate_rising: false,
            reset_cmd: false,
        },
        Request {
            id: "policy-09-deny-unsafe-parameters".to_string(),
            ssm_document: "OpsPulse-RestartService".to_string(),
            environment: "staging".to_string(),
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            parameters_unsafe: true,
            error_rate_rising: false,
            reset_cmd: false,
        },
    ]
}
