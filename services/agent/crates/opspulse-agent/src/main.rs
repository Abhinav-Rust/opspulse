//! OpsPulse autonomous remediation agent CLI.
//!
//! Every remediation decision is gated by the formally verified safety kernel
//! (`libopspulse_safety_kernel.a`), reached through the safe `safety-kernel`
//! Rust wrapper. The CLI is std-only and prints structured JSON.

mod json;
mod otlp;
mod policy;

use json::Object;
use safety_kernel as sk;

const USAGE: &str = "\
opspulse-agent — OpsPulse autonomous remediation agent (safety-kernel gated)

USAGE:
    opspulse-agent <COMMAND>

COMMANDS:
    --check-policy     Evaluate the canonical remediation policy matrix through
                       the SPARK contract and the Lustre circuit breaker.
                       Prints a structured JSON report.
    --simulate-otlp    Replay a synthetic OTLP telemetry stream tick-by-tick
                       through the safety kernel. Prints a structured JSON report.
    --help             Print this usage message.

SAFETY INVARIANTS (enforced by the C-ABI kernel, not by this CLI):
    * Never remediate more than 10% of the fleet (blast radius <= 1000 bps).
    * Latch the circuit breaker OPEN after an executed action followed by 2
      consecutive rising error ticks; clear it only on an explicit human
      reset_cmd.
    * Enforce the cooldown window (cooldown_ticks_left == 0).
    * Deny any target carrying the protected tag env=prod-locked.
    * Deny any SSM document not on the strict allowlist:
        OpsPulse-RestartService, OpsPulse-RotateLogs, OpsPulse-FlushCache,
        OpsPulse-ScaleAsgDesiredCapacity, OpsPulse-CollectDiagnostics

EXAMPLES:
    opspulse-agent --check-policy
    opspulse-agent --simulate-otlp
";

/// Runs `--check-policy` and returns the rendered JSON report.
fn run_check_policy() -> String {
    let mut breaker = sk::CircuitBreaker::new();
    let mut rendered: Vec<String> = Vec::new();
    let mut allowed_count: u64 = 0;
    let mut denied_count: u64 = 0;

    for req in policy::policy_matrix() {
        let decision = policy::evaluate(&req, &mut breaker);
        if decision.allowed {
            allowed_count += 1;
        } else {
            denied_count += 1;
        }
        rendered.push(policy::decision_json(&req, &decision));
    }

    let summary = Object::new()
        .num("cases", rendered.len() as u64)
        .num("allowed", allowed_count)
        .num("denied", denied_count)
        .render();

    Object::new()
        .str("mode", "check-policy")
        .str("kernel", "libopspulse_safety_kernel.a")
        .str("policy_version", &sk::policy_version())
        .num("max_blast_radius_percent", sk::MAX_BLAST_RADIUS_PERCENT as u64)
        .num("max_blast_radius_bps", sk::MAX_BLAST_RADIUS_BPS as u64)
        .num("rising_streak_latch", sk::RISING_STREAK_LATCH as u64)
        .arr(
            "ssm_allowlist",
            &policy::ALLOWLIST
                .iter()
                .map(|d| json::escape(d))
                .collect::<Vec<_>>(),
        )
        .raw("summary", summary)
        .raw("decisions", json::array_of(&rendered))
        .render()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();

    if args.is_empty() {
        eprintln!("error: no command supplied\n");
        eprintln!("{USAGE}");
        std::process::exit(2);
    }

    match args[0].as_str() {
        "--help" | "-h" | "help" => {
            println!("{USAGE}");
        }
        "--check-policy" => {
            println!("{}", run_check_policy());
        }
        "--simulate-otlp" => {
            println!("{}", otlp::simulate());
        }
        other => {
            eprintln!("error: unrecognised command {other:?}\n");
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    }
}
