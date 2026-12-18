//! Safe Rust wrapper around the OpsPulse formally verified C-ABI safety kernel.
//!
//! The kernel (`safety/c_abi/opspulse_safety_kernel.c`) is compiled by `build.rs`
//! with `gcc -std=c11 -O2 -Wall -Wextra -Werror` and archived into
//! `libopspulse_safety_kernel.a`. It performs **zero heap allocation** and makes
//! **no libc calls**, so it links cleanly under any linker.
//!
//! Two formally-specified components are exposed:
//! * [`CircuitBreaker`] — refinement of the Lustre node
//!   `remediation_circuit_breaker` (`circuit_breaker_step`).
//! * [`validate_remediation`] — refinement of the SPARK function
//!   `OpsPulse_Guard.Validate_Remediation` (`spark_validate_remediation`).

use std::ffi::{CStr, CString};
use std::os::raw::c_char;

/// Maximum fleet blast radius, in percent.
pub const MAX_BLAST_RADIUS_PERCENT: i32 = 10;
/// Maximum fleet blast radius, in basis points (10% == 1000 bps).
pub const MAX_BLAST_RADIUS_BPS: u32 = 1000;
/// Consecutive rising-error ticks required to latch the breaker OPEN.
pub const RISING_STREAK_LATCH: u32 = 2;
/// Default cooldown window, in ticks.
pub const COOLDOWN_TICKS: u32 = 300;

/// Violation code: no violation, remediation approved.
pub const VIOLATION_NONE: u32 = 0;
/// Violation code: SSM document is not on the strict allowlist.
pub const VIOLATION_DOCUMENT_NOT_ALLOWLISTED: u32 = 1;
/// Violation code: target carries the protected tag `env=prod-locked`.
pub const VIOLATION_PROTECTED_TAG: u32 = 2;
/// Violation code: blast radius exceeds the 10% fleet cap.
pub const VIOLATION_BLAST_RADIUS_EXCEEDED: u32 = 3;
/// Violation code: cooldown window is still active.
pub const VIOLATION_COOLDOWN_ACTIVE: u32 = 4;
/// Violation code: `target_count` outside `1 ..= fleet_size`.
pub const VIOLATION_INVALID_TARGETS: u32 = 5;
/// Violation code: `fleet_size` is zero.
pub const VIOLATION_INVALID_FLEET_SIZE: u32 = 6;
/// Violation code: parameters contain disallowed characters.
pub const VIOLATION_UNSAFE_PARAMETER: u32 = 7;

/// Mirrors `opspulse_breaker_state_t`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BreakerState {
    pub rising_streak: u32,
    pub prev_allow: bool,
    pub latched: bool,
}

/// Mirrors `opspulse_breaker_output_t`.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BreakerOutput {
    pub allow_exec: bool,
    pub breaker_latched: bool,
}

/// Mirrors `opspulse_tag_t`.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct Tag {
    pub key: *const c_char,
    pub value: *const c_char,
}

/// Mirrors `opspulse_remediation_request_t`.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct RemediationRequest {
    pub document_name: *const c_char,
    pub tags: *const Tag,
    pub tag_count: usize,
    pub target_count: u32,
    pub fleet_size: u32,
    pub cooldown_ticks_left: u32,
    pub parameters_unsafe: bool,
}

/// Mirrors `opspulse_verdict_t`.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct Verdict {
    pub allowed: bool,
    pub violation: u32,
    pub blast_radius_bps: u32,
    pub reason: *const c_char,
}

extern "C" {
    fn opspulse_breaker_init(state: *mut BreakerState);
    fn circuit_breaker_step(
        state: *mut BreakerState,
        error_rate_rising: bool,
        target_pct: i32,
        cooldown_ticks_left: i32,
        reset_cmd: bool,
    ) -> BreakerOutput;
    fn spark_validate_remediation(req: *const RemediationRequest) -> Verdict;
    fn opspulse_policy_version() -> *const c_char;
    fn opspulse_violation_code(violation: u32) -> *const c_char;
    fn opspulse_is_allowlisted_document(document_name: *const c_char) -> bool;
    fn opspulse_blast_radius_bps(target_count: u32, fleet_size: u32) -> u32;
}

/// Safe handle to the Lustre synchronous circuit-breaker state machine.
#[derive(Debug, Clone)]
pub struct CircuitBreaker {
    state: BreakerState,
}

impl Default for CircuitBreaker {
    fn default() -> Self {
        Self::new()
    }
}

impl CircuitBreaker {
    /// Creates a breaker in its fail-safe initial state (closed, no streak).
    pub fn new() -> Self {
        let mut state = BreakerState::default();
        // SAFETY: `state` is a valid, aligned, exclusively-owned stack value.
        unsafe { opspulse_breaker_init(&mut state) };
        Self { state }
    }

    /// Advances the synchronous state machine by exactly one tick.
    ///
    /// The breaker latches OPEN after an executed action followed by
    /// [`RISING_STREAK_LATCH`] consecutive rising-error ticks, and clears only
    /// on an explicit human `reset_cmd`.
    pub fn step(
        &mut self,
        error_rate_rising: bool,
        target_pct: i32,
        cooldown_ticks_left: i32,
        reset_cmd: bool,
    ) -> BreakerOutput {
        // SAFETY: `self.state` is a valid, aligned, exclusively-owned value and
        // the kernel never retains the pointer beyond the call.
        unsafe {
            circuit_breaker_step(
                &mut self.state,
                error_rate_rising,
                target_pct,
                cooldown_ticks_left,
                reset_cmd,
            )
        }
    }

    /// Returns a copy of the current kernel state.
    pub fn state(&self) -> BreakerState {
        self.state
    }

    /// True when the breaker is latched OPEN.
    pub fn is_latched(&self) -> bool {
        self.state.latched
    }
}

/// A safe, owned remediation request ready to be handed to the kernel.
#[derive(Debug, Clone, Default)]
pub struct RemediationSpec {
    pub document_name: String,
    pub tags: Vec<(String, String)>,
    pub target_count: u32,
    pub fleet_size: u32,
    pub cooldown_ticks_left: u32,
    pub parameters_unsafe: bool,
}

/// The kernel's verdict, fully decoded into owned Rust data.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SafeVerdict {
    pub allowed: bool,
    pub violation: u32,
    pub violation_name: String,
    pub blast_radius_bps: u32,
    pub reason: String,
}

/// Validates a remediation request against the SPARK-proved contract.
///
/// Fails closed: any malformed input (interior NUL byte) yields a denial.
pub fn validate_remediation(spec: &RemediationSpec) -> SafeVerdict {
    let deny = |violation: u32, reason: &str| SafeVerdict {
        allowed: false,
        violation,
        violation_name: violation_code(violation),
        blast_radius_bps: 10_000,
        reason: reason.to_string(),
    };

    let doc = match CString::new(spec.document_name.as_str()) {
        Ok(v) => v,
        Err(_) => return deny(VIOLATION_DOCUMENT_NOT_ALLOWLISTED, "document_name contains NUL"),
    };

    // Build owned C strings first so the `Tag` pointers stay valid.
    let mut owned: Vec<(CString, CString)> = Vec::with_capacity(spec.tags.len());
    for (k, v) in &spec.tags {
        match (CString::new(k.as_str()), CString::new(v.as_str())) {
            (Ok(ck), Ok(cv)) => owned.push((ck, cv)),
            _ => return deny(VIOLATION_PROTECTED_TAG, "tag contains NUL"),
        }
    }
    let tags: Vec<Tag> = owned
        .iter()
        .map(|(k, v)| Tag {
            key: k.as_ptr(),
            value: v.as_ptr(),
        })
        .collect();

    let req = RemediationRequest {
        document_name: doc.as_ptr(),
        tags: if tags.is_empty() { std::ptr::null() } else { tags.as_ptr() },
        tag_count: tags.len(),
        target_count: spec.target_count,
        fleet_size: spec.fleet_size,
        cooldown_ticks_left: spec.cooldown_ticks_left,
        parameters_unsafe: spec.parameters_unsafe,
    };

    // SAFETY: `req` and every pointer it holds are valid for the duration of
    // the call; the kernel copies nothing and retains no pointer.
    let v = unsafe { spark_validate_remediation(&req) };

    SafeVerdict {
        allowed: v.allowed,
        violation: v.violation,
        violation_name: violation_code(v.violation),
        blast_radius_bps: v.blast_radius_bps,
        reason: cstr_to_string(v.reason),
    }
}

/// Converts a kernel static string pointer into an owned `String`.
fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    // SAFETY: the kernel only ever returns pointers to static string literals.
    unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() }
}

/// Human-readable name for a kernel violation code.
pub fn violation_code(violation: u32) -> String {
    // SAFETY: pure accessor returning a static string literal.
    cstr_to_string(unsafe { opspulse_violation_code(violation) })
}

/// The kernel's compiled-in policy version string.
pub fn policy_version() -> String {
    // SAFETY: pure accessor returning a static string literal.
    cstr_to_string(unsafe { opspulse_policy_version() })
}

/// True when `document_name` is on the kernel's strict SSM allowlist.
pub fn is_allowlisted_document(document_name: &str) -> bool {
    match CString::new(document_name) {
        // SAFETY: valid NUL-terminated string that outlives the call.
        Ok(c) => unsafe { opspulse_is_allowlisted_document(c.as_ptr()) },
        Err(_) => false,
    }
}

/// Blast radius in basis points, computed by the kernel (overflow-free).
pub fn blast_radius_bps(target_count: u32, fleet_size: u32) -> u32 {
    // SAFETY: pure arithmetic accessor with no pointers.
    unsafe { opspulse_blast_radius_bps(target_count, fleet_size) }
}

#[cfg(test)]
mod tests;
