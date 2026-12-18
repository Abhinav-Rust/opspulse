#include <stdio.h>
#include <assert.h>
#include "opspulse_safety_kernel.h"

static int fails = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL: %s (line %d)\n", #c, __LINE__); fails++; } } while (0)

int main(void)
{
    opspulse_breaker_state_t st;
    opspulse_breaker_output_t o;

    /* --- Invariant I1: target_pct <= 10 --- */
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, false, 11, 0, false);
    CHECK(o.allow_exec == false);
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, false, 10, 0, false);
    CHECK(o.allow_exec == true);
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, false, -1, 0, false);
    CHECK(o.allow_exec == false);

    /* --- Invariant I3: cooldown --- */
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, false, 5, 1, false);
    CHECK(o.allow_exec == false);
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, false, 5, 0, false);
    CHECK(o.allow_exec == true);

    /* --- Invariant I2: latch after 2 consecutive rising ticks post-action --- */
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, false, 5, 0, false);   /* action executes */
    CHECK(o.allow_exec == true && o.breaker_latched == false);
    o = circuit_breaker_step(&st, true, 5, 0, false);    /* rising #1 */
    CHECK(o.breaker_latched == false);
    o = circuit_breaker_step(&st, true, 5, 0, false);    /* rising #2 -> latch */
    CHECK(o.breaker_latched == true && o.allow_exec == false);

    /* sticky: stays latched even when error rate falls */
    o = circuit_breaker_step(&st, false, 5, 0, false);
    CHECK(o.breaker_latched == true && o.allow_exec == false);
    o = circuit_breaker_step(&st, false, 5, 0, false);
    CHECK(o.breaker_latched == true && o.allow_exec == false);

    /* clears ONLY on reset_cmd */
    o = circuit_breaker_step(&st, false, 5, 0, true);
    CHECK(o.breaker_latched == false);
    o = circuit_breaker_step(&st, false, 5, 0, false);
    CHECK(o.allow_exec == true && o.breaker_latched == false);

    /* no action executed => rising ticks alone must NOT latch */
    opspulse_breaker_init(&st);
    o = circuit_breaker_step(&st, true, 5, 5, false);  /* cooldown blocks */
    CHECK(o.allow_exec == false);
    o = circuit_breaker_step(&st, true, 5, 5, false);
    CHECK(o.breaker_latched == false);
    o = circuit_breaker_step(&st, true, 5, 5, false);
    CHECK(o.breaker_latched == false);

    /* --- SPARK validator --- */
    opspulse_tag_t tags_ok[1] = { { "team", "core" } };
    opspulse_tag_t tags_locked[1] = { { "env", "prod-locked" } };
    opspulse_tag_t tags_locked_ws[1] = { { " ENV ", "  PROD-LOCKED " } };
    opspulse_remediation_request_t r;
    opspulse_verdict_t v;

    r.document_name = "OpsPulse-RestartService";
    r.tags = tags_ok; r.tag_count = 1;
    r.target_count = 5; r.fleet_size = 100;
    r.cooldown_ticks_left = 0; r.parameters_unsafe = false;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == true && v.violation == OPSPULSE_VIOLATION_NONE);
    CHECK(v.blast_radius_bps == 500);

    r.document_name = "Evil-Document";
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_DOCUMENT_NOT_ALLOWLISTED);

    r.document_name = "OpsPulse-RestartService";
    r.tags = tags_locked;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_PROTECTED_TAG);

    r.tags = tags_locked_ws;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_PROTECTED_TAG);

    r.tags = tags_ok;
    r.target_count = 11; r.fleet_size = 100;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_BLAST_RADIUS_EXCEEDED);

    r.target_count = 10; r.fleet_size = 100;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == true);

    r.fleet_size = 0;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_INVALID_FLEET_SIZE);

    r.fleet_size = 100; r.target_count = 0;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_INVALID_TARGETS);

    r.target_count = 5; r.parameters_unsafe = true;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_UNSAFE_PARAMETER);

    r.parameters_unsafe = false; r.cooldown_ticks_left = 7;
    v = spark_validate_remediation(&r);
    CHECK(v.allowed == false && v.violation == OPSPULSE_VIOLATION_COOLDOWN_ACTIVE);

    /* NULL fail-closed */
    v = spark_validate_remediation(NULL);
    CHECK(v.allowed == false);
    o = circuit_breaker_step(NULL, false, 1, 0, false);
    CHECK(o.allow_exec == false && o.breaker_latched == true);

    printf(fails == 0 ? "ALL C KERNEL INVARIANTS PASS\n" : "FAILURES: %d\n", fails);
    return fails == 0 ? 0 : 1;
}
