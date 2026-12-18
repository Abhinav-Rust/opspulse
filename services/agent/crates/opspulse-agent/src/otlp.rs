//! OTLP simulation: replays a synthetic telemetry stream tick-by-tick through
//! the Lustre synchronous circuit breaker and the SPARK contract.

use crate::json::Object;
use crate::policy::{decision_json, evaluate, Request};
use safety_kernel as sk;

/// One synthetic OTLP metric tick.
pub struct OtlpTick {
    pub tick: u32,
    pub service: &'static str,
    pub error_rate_pct: f64,
    pub error_rate_rising: bool,
    pub ssm_document: &'static str,
    pub environment: &'static str,
    pub target_count: u32,
    pub fleet_size: u32,
    pub cooldown_ticks_left: u32,
    pub reset_cmd: bool,
}

/// The canonical OTLP stream: healthy -> rising -> latched -> human reset.
pub fn otlp_stream() -> Vec<OtlpTick> {
    vec![
        OtlpTick {
            tick: 1,
            service: "checkout-api",
            error_rate_pct: 0.42,
            error_rate_rising: false,
            ssm_document: "OpsPulse-RestartService",
            environment: "staging",
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: false,
        },
        OtlpTick {
            tick: 2,
            service: "checkout-api",
            error_rate_pct: 1.10,
            error_rate_rising: true,
            ssm_document: "OpsPulse-RestartService",
            environment: "staging",
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: false,
        },
        OtlpTick {
            tick: 3,
            service: "checkout-api",
            error_rate_pct: 4.75,
            error_rate_rising: true,
            ssm_document: "OpsPulse-RestartService",
            environment: "staging",
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: false,
        },
        OtlpTick {
            tick: 4,
            service: "checkout-api",
            error_rate_pct: 4.90,
            error_rate_rising: false,
            ssm_document: "OpsPulse-RestartService",
            environment: "staging",
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: false,
        },
        OtlpTick {
            tick: 5,
            service: "checkout-api",
            error_rate_pct: 0.30,
            error_rate_rising: false,
            ssm_document: "OpsPulse-RestartService",
            environment: "staging",
            target_count: 5,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: true,
        },
        OtlpTick {
            tick: 6,
            service: "checkout-api",
            error_rate_pct: 0.28,
            error_rate_rising: false,
            ssm_document: "OpsPulse-ScaleAsgDesiredCapacity",
            environment: "staging",
            target_count: 10,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: false,
        },
        OtlpTick {
            tick: 7,
            service: "payments-db",
            error_rate_pct: 9.90,
            error_rate_rising: true,
            ssm_document: "OpsPulse-FlushCache",
            environment: "prod-locked",
            target_count: 40,
            fleet_size: 100,
            cooldown_ticks_left: 0,
            reset_cmd: false,
        },
    ]
}

/// Replays the OTLP stream and returns the rendered JSON report.
pub fn simulate() -> String {
    let mut breaker = sk::CircuitBreaker::new();
    let mut rendered: Vec<String> = Vec::new();
    let mut allowed_count: u64 = 0;
    let mut denied_count: u64 = 0;

    for t in otlp_stream() {
        let req = Request {
            id: format!("otlp-tick-{:02}", t.tick),
            ssm_document: t.ssm_document.to_string(),
            environment: t.environment.to_string(),
            target_count: t.target_count,
            fleet_size: t.fleet_size,
            cooldown_ticks_left: t.cooldown_ticks_left,
            parameters_unsafe: false,
            error_rate_rising: t.error_rate_rising,
            reset_cmd: t.reset_cmd,
        };
        let decision = evaluate(&req, &mut breaker);
        if decision.allowed {
            allowed_count += 1;
        } else {
            denied_count += 1;
        }

        let state = breaker.state();
        let entry = Object::new()
            .num("tick", t.tick as u64)
            .str("service", t.service)
            .raw("error_rate_pct", format!("{:.2}", t.error_rate_pct))
            .raw("decision", decision_json(&req, &decision))
            .raw(
                "breaker_state",
                Object::new()
                    .num("rising_streak", state.rising_streak as u64)
                    .bool("prev_allow", state.prev_allow)
                    .bool("latched", state.latched)
                    .render(),
            )
            .render();
        rendered.push(entry);
    }

    let summary = Object::new()
        .num("ticks", rendered.len() as u64)
        .num("allowed", allowed_count)
        .num("denied", denied_count)
        .bool("breaker_latched_at_end", breaker.is_latched())
        .render();

    Object::new()
        .str("mode", "simulate-otlp")
        .str("kernel", "libopspulse_safety_kernel.a")
        .str("policy_version", &sk::policy_version())
        .num("max_blast_radius_percent", sk::MAX_BLAST_RADIUS_PERCENT as u64)
        .num("max_blast_radius_bps", sk::MAX_BLAST_RADIUS_BPS as u64)
        .num("rising_streak_latch", sk::RISING_STREAK_LATCH as u64)
        .raw("summary", summary)
        .raw("stream", crate::json::array_of(&rendered))
        .render()
}
