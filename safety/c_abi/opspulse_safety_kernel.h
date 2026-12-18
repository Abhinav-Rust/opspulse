/* =====================================================================
 * OpsPulse Stage 4 KTD -- Formal Safety Kernel
 * C11 C-ABI header (deterministic, zero heap allocation)
 *
 * Two formally-specified components are exposed here:
 *
 *   1. circuit_breaker_step()      -- refinement of the Lustre node
 *      `remediation_circuit_breaker` in safety/lustre/circuit_breaker.lus
 *
 *   2. spark_validate_remediation() -- refinement of the SPARK function
 *      `OpsPulse_Guard.Validate_Remediation` in safety/spark/
 *
 * Both are total (defined for every input), pure (no I/O, no clock reads,
 * no randomness) and fail-closed (any unmet condition denies execution).
 * ===================================================================== */

#ifndef OPSPULSE_SAFETY_KERNEL_H
#define OPSPULSE_SAFETY_KERNEL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---------------------------------------------------------------------
 * Policy constants -- must stay in lockstep with
 * services/api/src/safety_policy.ts and safety/spark/opspulse_guard.ads
 * --------------------------------------------------------------------- */
#define OPSPULSE_POLICY_VERSION            "opspulse-safety-kernel/1.0.0"
#define OPSPULSE_MAX_BLAST_RADIUS_PERCENT  10
#define OPSPULSE_MAX_BLAST_RADIUS_BPS      1000u
#define OPSPULSE_COOLDOWN_TICKS            300u
#define OPSPULSE_RISING_STREAK_LATCH       2u
#define OPSPULSE_MAX_DOCUMENT_NAME         64u
#define OPSPULSE_MAX_TAG_KEY               32u
#define OPSPULSE_MAX_TAG_VALUE             64u
#define OPSPULSE_MAX_TAGS                  16u

/* ---------------------------------------------------------------------
 * Machine-readable violation codes (mirrors VIOLATION in safety_policy.ts)
 * --------------------------------------------------------------------- */
typedef enum opspulse_violation {
    OPSPULSE_VIOLATION_NONE                    = 0,
    OPSPULSE_VIOLATION_DOCUMENT_NOT_ALLOWLISTED = 1,
    OPSPULSE_VIOLATION_PROTECTED_TAG           = 2,
    OPSPULSE_VIOLATION_BLAST_RADIUS_EXCEEDED   = 3,
    OPSPULSE_VIOLATION_COOLDOWN_ACTIVE         = 4,
    OPSPULSE_VIOLATION_INVALID_TARGETS         = 5,
    OPSPULSE_VIOLATION_INVALID_FLEET_SIZE      = 6,
    OPSPULSE_VIOLATION_UNSAFE_PARAMETER        = 7
} opspulse_violation_t;

/* ---------------------------------------------------------------------
 * 1. Synchronous circuit breaker (Lustre refinement)
 * --------------------------------------------------------------------- */
typedef struct opspulse_breaker_state {
    uint32_t rising_streak; /* bounded 0 .. OPSPULSE_RISING_STREAK_LATCH */
    bool     prev_allow;    /* action executed on the previous tick      */
    bool     latched;       /* sticky OPEN latch                         */
} opspulse_breaker_state_t;

typedef struct opspulse_breaker_output {
    bool allow_exec;        /* may the remediation execute this tick?    */
    bool breaker_latched;   /* is the breaker latched OPEN?              */
} opspulse_breaker_output_t;

/* Reset the breaker to its fail-safe initial state (closed, no streak). */
void opspulse_breaker_init(opspulse_breaker_state_t *state);

/* One synchronous tick. Total, pure, deterministic.
 * Pre: state != NULL. If state == NULL the call fails closed. */
opspulse_breaker_output_t circuit_breaker_step(
    opspulse_breaker_state_t *state,
    bool     error_rate_rising,
    int32_t  target_pct,
    int32_t  cooldown_ticks_left,
    bool     reset_cmd);

/* ---------------------------------------------------------------------
 * 2. SPARK remediation validator (SPARK refinement)
 * --------------------------------------------------------------------- */
typedef struct opspulse_tag {
    const char *key;
    const char *value;
} opspulse_tag_t;

typedef struct opspulse_remediation_request {
    const char           *document_name;
    const opspulse_tag_t *tags;
    size_t                tag_count;
    uint32_t              target_count;
    uint32_t              fleet_size;
    uint32_t              cooldown_ticks_left;
    bool                  parameters_unsafe;
} opspulse_remediation_request_t;

typedef struct opspulse_verdict {
    bool                  allowed;
    opspulse_violation_t  violation;
    uint32_t              blast_radius_bps; /* 0 .. 10000 basis points */
    const char           *reason;           /* static string, never NULL */
} opspulse_verdict_t;

/* Total, pure, fail-closed. Pre: req != NULL (NULL fails closed). */
opspulse_verdict_t spark_validate_remediation(
    const opspulse_remediation_request_t *req);

/* ---------------------------------------------------------------------
 * Introspection helpers (all pure, all static-string returns)
 * --------------------------------------------------------------------- */
const char *opspulse_policy_version(void);
const char *opspulse_violation_code(opspulse_violation_t violation);
bool        opspulse_is_allowlisted_document(const char *document_name);
bool        opspulse_has_protected_tag(const opspulse_tag_t *tags, size_t tag_count);
uint32_t    opspulse_blast_radius_bps(uint32_t target_count, uint32_t fleet_size);

#ifdef __cplusplus
}
#endif

#endif /* OPSPULSE_SAFETY_KERNEL_H */
