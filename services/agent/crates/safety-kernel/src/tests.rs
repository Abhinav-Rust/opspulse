//! Invariant test suite for the OpsPulse safety kernel.
//!
//! Every test exercises the *compiled C-ABI kernel* through the safe Rust
//! wrapper — nothing is mocked. These are the safety properties that the Lustre
//! and SPARK specifications claim to prove.

use crate::*;

const DOC: &str = "OpsPulse-RestartService";
const DOC2: &str = "OpsPulse-ScaleAsgDesiredCapacity";

/// Builds a baseline request that the kernel approves.
fn ok_spec() -> RemediationSpec {
    RemediationSpec {
        document_name: DOC.to_string(),
        tags: vec![("env".to_string(), "staging".to_string())],
        target_count: 5,
        fleet_size: 100,
        cooldown_ticks_left: 0,
        parameters_unsafe: false,
    }
}

// ---------------------------------------------------------------------------
// Kernel constants must agree with the Rust-side constants.
// ---------------------------------------------------------------------------

#[test]
fn kernel_constants_match_rust_constants() {
    assert_eq!(MAX_BLAST_RADIUS_PERCENT, 10);
    assert_eq!(MAX_BLAST_RADIUS_BPS, 1000);
    assert_eq!(RISING_STREAK_LATCH, 2);
    assert_eq!(COOLDOWN_TICKS, 300);
    assert_eq!(policy_version(), "opspulse-safety-kernel/1.0.0");
}

#[test]
fn baseline_request_is_approved() {
    let v = validate_remediation(&ok_spec());
    assert!(v.allowed, "baseline must be approved, got {}", v.reason);
    assert_eq!(v.violation, VIOLATION_NONE);
    assert_eq!(v.violation_name, "NONE");
    assert_eq!(v.blast_radius_bps, 500); // 5 / 100 == 5% == 500 bps
}

// ---------------------------------------------------------------------------
// SPARK contract: spark_validate_remediation
// ---------------------------------------------------------------------------

#[test]
fn blocks_env_prod_locked() {
    let mut spec = ok_spec();
    spec.tags = vec![("env".to_string(), "prod-locked".to_string())];
    let v = validate_remediation(&spec);
    assert!(!v.allowed, "env=prod-locked must never be allowed");
    assert_eq!(v.violation, VIOLATION_PROTECTED_TAG);
    assert_eq!(v.violation_name, "PROTECTED_TAG");

    // Case-insensitive and whitespace-trimmed matching must still deny.
    for (k, val) in [
        ("ENV", "PROD-LOCKED"),
        (" env ", " prod-locked "),
        ("Env", "Prod-Locked"),
    ] {
        let mut s = ok_spec();
        s.tags = vec![(k.to_string(), val.to_string())];
        let v = validate_remediation(&s);
        assert!(!v.allowed, "tag {k}={val} must be denied");
        assert_eq!(v.violation, VIOLATION_PROTECTED_TAG);
    }

    // prod-locked must deny even a tiny blast radius and a valid document.
    let mut s = ok_spec();
    s.tags = vec![
        ("service".to_string(), "checkout".to_string()),
        ("env".to_string(), "prod-locked".to_string()),
    ];
    s.target_count = 1;
    let v = validate_remediation(&s);
    assert!(!v.allowed);
    assert_eq!(v.violation, VIOLATION_PROTECTED_TAG);
}

#[test]
fn blocks_blast_radius_above_ten_percent() {
    // 11 / 100 == 11% == 1100 bps > 1000 bps cap.
    for (target, fleet) in [(11u32, 100u32), (12, 100), (25, 100), (50, 100), (100, 100)] {
        let mut spec = ok_spec();
        spec.target_count = target;
        spec.fleet_size = fleet;
        let v = validate_remediation(&spec);
        assert!(!v.allowed, "{target}/{fleet} must be denied");
        assert_eq!(v.violation, VIOLATION_BLAST_RADIUS_EXCEEDED);
        assert_eq!(v.violation_name, "BLAST_RADIUS_EXCEEDED");
    }
    // Boundary: exactly 10% is permitted.
    let mut spec = ok_spec();
    spec.target_count = 10;
    spec.fleet_size = 100;
    let v = validate_remediation(&spec);
    assert!(v.allowed, "exactly 10% must be allowed, got {}", v.reason);
    assert_eq!(v.blast_radius_bps, 1000);
}

#[test]
fn blocks_non_allowlisted_ssm_documents() {
    for doc in [
        "AWS-RunShellScript",
        "AWS-DeleteEverything",
        "OpsPulse-RestartServiceEvil",
        "OpsPulse-Unknown",
        "",
        "   ",
    ] {
        let mut spec = ok_spec();
        spec.document_name = doc.to_string();
        let v = validate_remediation(&spec);
        assert!(!v.allowed, "doc {doc:?} must be denied");
        assert_eq!(v.violation, VIOLATION_DOCUMENT_NOT_ALLOWLISTED, "doc {doc:?}");
    }
}

#[test]
fn allowlist_contains_exactly_five_documents() {
    for doc in [
        "OpsPulse-RestartService",
        "OpsPulse-RotateLogs",
        "OpsPulse-FlushCache",
        "OpsPulse-ScaleAsgDesiredCapacity",
        "OpsPulse-CollectDiagnostics",
    ] {
        assert!(is_allowlisted_document(doc), "{doc} must be allowlisted");
    }
    assert!(!is_allowlisted_document("OpsPulse-DrainNode"));
    assert!(!is_allowlisted_guard());
    assert!(!is_allowlisted_document(""));
}

/// Helper documenting that arbitrary AWS-managed documents are never allowlisted.
fn is_allowlisted_guard() -> bool {
    is_allowlisted_document("AWS-RunShellScript")
}

#[test]
fn blocks_invalid_fleet_size_and_targets() {
    let mut spec = ok_spec();
    spec.fleet_size = 0;
    let v = validate_remediation(&spec);
    assert!(!v.allowed);
    assert_eq!(v.violation, VIOLATION_INVALID_FLEET_SIZE);

    let mut spec = ok_spec();
    spec.target_count = 0;
    let v = validate_remediation(&spec);
    assert!(!v.allowed);
    assert_eq!(v.violation, VIOLATION_INVALID_TARGETS);

    let mut spec = ok_spec();
    spec.target_count = 101;
    spec.fleet_size = 100;
    let v = validate_remediation(&spec);
    assert!(!v.allowed);
    assert_eq!(v.violation, VIOLATION_INVALID_TARGETS);
}

#[test]
fn blocks_unsafe_parameters_and_active_cooldown() {
    let mut spec = ok_spec();
    spec.parameters_unsafe = true;
    let v = validate_remediation(&spec);
    assert!(!v.allowed);
    assert_eq!(v.violation, VIOLATION_UNSAFE_PARAMETER);

    let mut spec = ok_spec();
    spec.cooldown_ticks_left = 1;
    let v = validate_remediation(&spec);
    assert!(!v.allowed);
    assert_eq!(v.violation, VIOLATION_COOLDOWN_ACTIVE);
}

#[test]
fn blast_radius_bps_is_overflow_free() {
    // u32::MAX * 10000 would overflow 32 bits; the kernel uses 64-bit math.
    assert_eq!(blast_radius_bps(u32::MAX, u32::MAX), 10_000);
    assert_eq!(blast_radius_bps(1, 0), 10_000); // fail-closed on zero fleet
    assert_eq!(blast_radius_bps(1, 3), 3333);
    assert_eq!(blast_radius_bps(0, 100), 0);
}

#[test]
fn second_allowlisted_document_is_accepted() {
    let mut spec = ok_spec();
    spec.document_name = DOC2.to_string();
    let v = validate_remediation(&spec);
    assert!(v.allowed, "got {}", v.reason);
    assert_eq!(v.violation, VIOLATION_NONE);
}

// ---------------------------------------------------------------------------
// Lustre synchronous dataflow: circuit_breaker_step
// ---------------------------------------------------------------------------

#[test]
fn breaker_allows_healthy_tick() {
    let mut b = CircuitBreaker::new();
    let out = b.step(false, 5, 0, false);
    assert!(out.allow_exec, "healthy tick must allow execution");
    assert!(!out.breaker_latched);
    assert!(!b.is_latched());
}

#[test]
fn breaker_latches_on_two_consecutive_rising_error_ticks() {
    let mut b = CircuitBreaker::new();

    // Tick 1: healthy action executes -> prev_allow becomes true.
    let t1 = b.step(false, 5, 0, false);
    assert!(t1.allow_exec, "precondition: action must execute first");
    assert!(!t1.breaker_latched);

    // Tick 2: first rising tick -> streak 1, not yet latched.
    let t2 = b.step(true, 5, 0, false);
    assert!(!t2.breaker_latched, "must not latch after a single rising tick");
    assert_eq!(b.state().rising_streak, 1);

    // Tick 3: second consecutive rising tick -> latch OPEN.
    let t3 = b.step(true, 5, 0, false);
    assert!(t3.breaker_latched, "must latch after 2 consecutive rising ticks");
    assert!(!t3.allow_exec, "latched breaker must deny execution");
    assert!(b.is_latched());
    assert_eq!(b.state().rising_streak, RISING_STREAK_LATCH);
}

#[test]
fn breaker_does_not_latch_without_a_prior_executed_action() {
    // The Lustre spec latches only after an *executed action* followed by two
    // consecutive rising ticks. An active cooldown denies execution, so
    // `prev_allow` stays false and the latch must remain clear.
    let mut b = CircuitBreaker::new();

    // Tick 1: rising, but cooldown active -> action does NOT execute.
    let t1 = b.step(true, 5, 5, false);
    assert!(!t1.allow_exec, "cooldown must deny execution");
    assert!(!t1.breaker_latched);
    assert!(!b.state().prev_allow, "no action executed => prev_allow false");

    // Tick 2: second consecutive rising tick, cooldown now clear. The latch is
    // computed from the *previous* tick's allow, which was false.
    let t2 = b.step(true, 5, 0, false);
    assert!(
        !t2.breaker_latched,
        "no prior executed action => breaker must not latch"
    );
    assert!(t2.allow_exec, "cooldown cleared => action executes now");
    assert!(!b.is_latched());
}

#[test]
fn breaker_does_not_latch_on_non_consecutive_rising_ticks() {
    let mut b = CircuitBreaker::new();
    b.step(false, 5, 0, false); // execute -> prev_allow = true
    b.step(true, 5, 0, false); // rising, streak = 1
    b.step(false, 5, 0, false); // streak resets to 0
    let out = b.step(true, 5, 0, false); // streak = 1 again
    assert!(!out.breaker_latched, "non-consecutive rising ticks must not latch");
    assert_eq!(b.state().rising_streak, 1);
}

#[test]
fn breaker_resets_only_on_explicit_reset_cmd() {
    let mut b = CircuitBreaker::new();
    b.step(false, 5, 0, false);
    b.step(true, 5, 0, false);
    b.step(true, 5, 0, false);
    assert!(b.is_latched(), "precondition: breaker latched");

    // Healthy ticks alone must NOT clear the latch.
    for _ in 0..5 {
        let out = b.step(false, 5, 0, false);
        assert!(out.breaker_latched, "latch must persist without reset_cmd");
        assert!(!out.allow_exec, "latched breaker must keep denying");
    }
    assert!(b.is_latched());

    // Explicit human reset clears it.
    let out = b.step(false, 5, 0, true);
    assert!(!out.breaker_latched, "reset_cmd must clear the latch");
    assert!(out.allow_exec, "post-reset healthy tick must allow execution");
    assert_eq!(b.state().rising_streak, 0);
}

#[test]
fn breaker_enforces_cooldown_window() {
    let mut b = CircuitBreaker::new();
    for remaining in [1i32, 2, 5, 60, 300] {
        let out = b.step(false, 5, remaining, false);
        assert!(!out.allow_exec, "cooldown_ticks_left={remaining} must deny");
        assert!(!out.breaker_latched, "cooldown must not latch the breaker");
    }
    let out = b.step(false, 5, 0, false);
    assert!(out.allow_exec, "cooldown_ticks_left=0 must allow execution");
}

#[test]
fn breaker_denies_blast_radius_above_ten() {
    let mut b = CircuitBreaker::new();
    for pct in [11i32, 25, 100, i32::MAX] {
        let out = b.step(false, pct, 0, false);
        assert!(!out.allow_exec, "target_pct={pct} must be denied");
        assert!(!out.breaker_latched, "blast-radius denial must not latch");
    }
    // Negative target_pct is also denied (fail-closed).
    let out = b.step(false, -1, 0, false);
    assert!(!out.allow_exec, "negative target_pct must be denied");
}

#[test]
fn breaker_never_allows_execution_while_latched() {
    let mut b = CircuitBreaker::new();
    b.step(false, 5, 0, false);
    b.step(true, 5, 0, false);
    b.step(true, 5, 0, false);
    assert!(b.is_latched());

    for rising in [false, true] {
        for pct in [0i32, 5, 10, 11, 100] {
            for cooldown in [0i32, 1, 10] {
                let out = b.step(rising, pct, cooldown, false);
                assert!(
                    !out.allow_exec,
                    "latched breaker allowed exec (rising={rising}, pct={pct}, cooldown={cooldown})"
                );
                assert!(out.breaker_latched);
            }
        }
    }
}

#[test]
fn violation_names_are_stable() {
    assert_eq!(violation_code(VIOLATION_NONE), "NONE");
    assert_eq!(violation_code(VIOLATION_DOCUMENT_NOT_ALLOWLISTED), "DOCUMENT_NOT_ALLOWLISTED");
    assert_eq!(violation_code(VIOLATION_PROTECTED_TAG), "PROTECTED_TAG");
    assert_eq!(violation_code(VIOLATION_BLAST_RADIUS_EXCEEDED), "BLAST_RADIUS_EXCEEDED");
    assert_eq!(violation_code(VIOLATION_COOLDOWN_ACTIVE), "COOLDOWN_ACTIVE");
    assert_eq!(violation_code(VIOLATION_INVALID_TARGETS), "INVALID_TARGETS");
    assert_eq!(violation_code(VIOLATION_INVALID_FLEET_SIZE), "INVALID_FLEET_SIZE");
    assert_eq!(violation_code(VIOLATION_UNSAFE_PARAMETER), "UNSAFE_PARAMETER");
    assert_eq!(violation_code(9999), "UNKNOWN_VIOLATION");
}
