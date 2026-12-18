/* =====================================================================
 * OpsPulse Stage 4 KTD -- Formal Safety Kernel
 * C11 C-ABI implementation (deterministic, zero heap allocation)
 *
 * Refines:
 *   - safety/lustre/circuit_breaker.lus  (node remediation_circuit_breaker)
 *   - safety/spark/opspulse_guard.ads/.adb (Validate_Remediation)
 *
 * No malloc, no free, no I/O, no clock reads, no randomness, no globals
 * mutated. Every function is total and fail-closed.
 * ===================================================================== */

#include "opspulse_safety_kernel.h"

/* ---------------------------------------------------------------------
 * Static allowlist: the five and only five executable SSM documents.
 * --------------------------------------------------------------------- */
static const char *const OPSPULSE_ALLOWLIST[] = {
    "OpsPulse-RestartService",
    "OpsPulse-RotateLogs",
    "OpsPulse-FlushCache",
    "OpsPulse-ScaleAsgDesiredCapacity",
    "OpsPulse-CollectDiagnostics"
};

#define OPSPULSE_ALLOWLIST_COUNT \
    (sizeof(OPSPULSE_ALLOWLIST) / sizeof(OPSPULSE_ALLOWLIST[0]))

/* ---------------------------------------------------------------------
 * Small pure helpers
 * --------------------------------------------------------------------- */
static bool op_is_space(char c)
{
    return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

static char op_lower(char c)
{
    if (c >= 'A' && c <= 'Z') {
        return (char)(c - 'A' + 'a');
    }
    return c;
}

/* Case-insensitive, whitespace-trimmed equality. NULL-safe, fail-closed. */
static bool op_equal_trimmed_ignore_case(const char *a, const char *b)
{
    size_t a_lo = 0u, a_hi, b_lo = 0u, b_hi, i;

    if (a == NULL || b == NULL) {
        return false;
    }

    a_hi = 0u;
    while (a[a_hi] != '\0') { a_hi++; }
    b_hi = 0u;
    while (b[b_hi] != '\0') { b_hi++; }

    while (a_lo < a_hi && op_is_space(a[a_lo])) { a_lo++; }
    while (a_hi > a_lo && op_is_space(a[a_hi - 1u])) { a_hi--; }
    while (b_lo < b_hi && op_is_space(b[b_lo])) { b_lo++; }
    while (b_hi > b_lo && op_is_space(b[b_hi - 1u])) { b_hi--; }

    if ((a_hi - a_lo) != (b_hi - b_lo)) {
        return false;
    }
    for (i = 0u; i < (a_hi - a_lo); i++) {
        if (op_lower(a[a_lo + i]) != op_lower(b[b_lo + i])) {
            return false;
        }
    }
    return true;
}

/* ---------------------------------------------------------------------
 * Introspection helpers
 * --------------------------------------------------------------------- */
const char *opspulse_policy_version(void)
{
    return OPSPULSE_POLICY_VERSION;
}

const char *opspulse_violation_code(opspulse_violation_t violation)
{
    switch (violation) {
        case OPSPULSE_VIOLATION_NONE:
            return "NONE";
        case OPSPULSE_VIOLATION_DOCUMENT_NOT_ALLOWLISTED:
            return "DOCUMENT_NOT_ALLOWLISTED";
        case OPSPULSE_VIOLATION_PROTECTED_TAG:
            return "PROTECTED_TAG";
        case OPSPULSE_VIOLATION_BLAST_RADIUS_EXCEEDED:
            return "BLAST_RADIUS_EXCEEDED";
        case OPSPULSE_VIOLATION_COOLDOWN_ACTIVE:
            return "COOLDOWN_ACTIVE";
        case OPSPULSE_VIOLATION_INVALID_TARGETS:
            return "INVALID_TARGETS";
        case OPSPULSE_VIOLATION_INVALID_FLEET_SIZE:
            return "INVALID_FLEET_SIZE";
        case OPSPULSE_VIOLATION_UNSAFE_PARAMETER:
            return "UNSAFE_PARAMETER";
        default:
            return "UNKNOWN_VIOLATION";
    }
}

bool opspulse_is_allowlisted_document(const char *document_name)
{
    size_t i;

    if (document_name == NULL || document_name[0] == '\0') {
        return false;
    }
    for (i = 0u; i < OPSPULSE_ALLOWLIST_COUNT; i++) {
        if (op_equal_trimmed_ignore_case(document_name, OPSPULSE_ALLOWLIST[i])) {
            return true;
        }
    }
    return false;
}

bool opspulse_has_protected_tag(const opspulse_tag_t *tags, size_t tag_count)
{
    size_t i;

    if (tags == NULL) {
        return false;
    }
    for (i = 0u; i < tag_count; i++) {
        if (op_equal_trimmed_ignore_case(tags[i].key, "env") &&
            op_equal_trimmed_ignore_case(tags[i].value, "prod-locked")) {
            return true;
        }
    }
    return false;
}

/* Blast radius in basis points, clamped to 0 .. 10000.
 * Overflow-free: target_count is bounded before the multiply. */
uint32_t opspulse_blast_radius_bps(uint32_t target_count, uint32_t fleet_size)
{
    uint64_t num;
    uint64_t bps;

    if (fleet_size == 0u) {
        return 10000u; /* fail-closed: unknown fleet => 100% */
    }
    num = (uint64_t)target_count * 10000ull;
    bps = num / (uint64_t)fleet_size;
    if (bps > 10000ull) {
        return 10000u;
    }
    return (uint32_t)bps;
}

/* ---------------------------------------------------------------------
 * 1. Synchronous circuit breaker -- Lustre refinement
 * --------------------------------------------------------------------- */
void opspulse_breaker_init(opspulse_breaker_state_t *state)
{
    if (state == NULL) {
        return;
    }
    state->rising_streak = 0u;
    state->prev_allow    = false;
    state->latched       = false;
}

opspulse_breaker_output_t circuit_breaker_step(
    opspulse_breaker_state_t *state,
    bool     error_rate_rising,
    int32_t  target_pct,
    int32_t  cooldown_ticks_left,
    bool     reset_cmd)
{
    opspulse_breaker_output_t out;
    uint32_t prev_streak;
    uint32_t rising_streak;
    bool     prev_allow;
    bool     latched;

    out.allow_exec      = false;
    out.breaker_latched = true;

    if (state == NULL) {
        return out; /* fail-closed */
    }

    prev_streak = state->rising_streak;
    prev_allow  = state->prev_allow;

    /* (I2a) Bounded consecutive rising-error counter, clamped to 2. */
    if (reset_cmd) {
        rising_streak = 0u;
    } else if (error_rate_rising) {
        rising_streak = (prev_streak >= OPSPULSE_RISING_STREAK_LATCH)
                            ? OPSPULSE_RISING_STREAK_LATCH
                            : (prev_streak + 1u);
    } else {
        rising_streak = 0u;
    }

    /* (I2b) Sticky OPEN latch: set only after an executed action followed
     * by 2 consecutive rising error ticks; cleared only by reset_cmd. */
    if (reset_cmd) {
        latched = false;
    } else {
        latched = state->latched ||
                  (prev_allow &&
                   rising_streak >= OPSPULSE_RISING_STREAK_LATCH);
    }

    /* (I1) + (I3) Execution gate. Fail-closed on every unmet condition. */
    out.allow_exec = (!latched) &&
                     (target_pct >= 0) &&
                     (target_pct <= OPSPULSE_MAX_BLAST_RADIUS_PERCENT) &&
                     (cooldown_ticks_left == 0);
    out.breaker_latched = latched;

    /* Commit next state. */
    state->rising_streak = rising_streak;
    state->prev_allow    = out.allow_exec;
    state->latched       = latched;

    return out;
}

/* ---------------------------------------------------------------------
 * 2. SPARK remediation validator -- SPARK refinement
 * --------------------------------------------------------------------- */
opspulse_verdict_t spark_validate_remediation(
    const opspulse_remediation_request_t *req)
{
    opspulse_verdict_t v;

    v.allowed          = false;
    v.violation        = OPSPULSE_VIOLATION_DOCUMENT_NOT_ALLOWLISTED;
    v.blast_radius_bps = 10000u;
    v.reason           = "request is null (fail-closed)";

    if (req == NULL) {
        return v;
    }

    v.blast_radius_bps = opspulse_blast_radius_bps(req->target_count,
                                                   req->fleet_size);

    /* Gate 1: strict SSM document allowlist. */
    if (!opspulse_is_allowlisted_document(req->document_name)) {
        v.violation = OPSPULSE_VIOLATION_DOCUMENT_NOT_ALLOWLISTED;
        v.reason    = "SSM document is not on the allowlist";
        return v;
    }

    /* Gate 2: env=prod-locked protection. */
    if (opspulse_has_protected_tag(req->tags, req->tag_count)) {
        v.violation = OPSPULSE_VIOLATION_PROTECTED_TAG;
        v.reason    = "target carries protected tag env=prod-locked";
        return v;
    }

    /* Gate 3: fleet size sanity. */
    if (req->fleet_size == 0u) {
        v.violation = OPSPULSE_VIOLATION_INVALID_FLEET_SIZE;
        v.reason    = "fleet_size must be positive";
        return v;
    }

    /* Gate 4: target sanity. */
    if (req->target_count == 0u || req->target_count > req->fleet_size) {
        v.violation = OPSPULSE_VIOLATION_INVALID_TARGETS;
        v.reason    = "target_count must be in 1 .. fleet_size";
        return v;
    }

    /* Gate 5: blast-radius cap (<= 10%). */
    if (v.blast_radius_bps > OPSPULSE_MAX_BLAST_RADIUS_BPS) {
        v.violation = OPSPULSE_VIOLATION_BLAST_RADIUS_EXCEEDED;
        v.reason    = "blast radius exceeds the 10% fleet cap";
        return v;
    }

    /* Gate 6: parameter injection guard. */
    if (req->parameters_unsafe) {
        v.violation = OPSPULSE_VIOLATION_UNSAFE_PARAMETER;
        v.reason    = "parameters contain disallowed characters";
        return v;
    }

    /* Gate 7: cooldown window. */
    if (req->cooldown_ticks_left > 0u) {
        v.violation = OPSPULSE_VIOLATION_COOLDOWN_ACTIVE;
        v.reason    = "cooldown window is still active";
        return v;
    }

    v.allowed   = true;
    v.violation = OPSPULSE_VIOLATION_NONE;
    v.reason    = "approved by OpsPulse safety kernel";
    return v;
}
