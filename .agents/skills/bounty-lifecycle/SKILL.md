---
name: bounty-lifecycle
description: >-
  Formally verify FamilyOS Bounty lifecycle, completion corrections (Undo, Restore, Reassign),
  Star Balance conservation, offering availability, and member-retirement reconciliation with TLA+
  and TLC. Use before or after changing src/tasks/bounty-*.ts, src/tasks/admin-store.ts,
  src/tasks/tasks-http.ts, src/tasks/admin-http.ts, src/rewards/store.ts, or
  src/app/admin/api/members/route.ts.
---

# Bounty Lifecycle Formal Verification

This skill checks the FamilyOS Bounty state machine (`Claim`, `Complete`, `Release`, `Undo`, `Restore`, `Reassign`, `Spend`, definition edit/retirement, calendar interval rollover, and member-retirement reconciliation) against a TLA+ model using TLC `v1.7.4`.

## Properties checked

| Invariant | Plain-language promise | Harm if broken |
| --- | --- | --- |
| `OneActiveReservationPerOffering` | At most one non-released Bounty Claim can reserve a given offering interval. | Two members claim the same Bounty offering or earn duplicate completion Stars for one interval. |
| `StarBalanceNonNegative` | No Household Member's stored Star Balance can ever drop below zero. | Undo or Reassign puts a member's spendable balance negative or causes SQLite `CHECK (balance >= 0)` failures mid-request. |
| `StarCreditConservation` | For every member, `stored Star Balance + cumulative Stars spent = sum of effective Bounty credits`. | Stars are created out of thin air, lost during Undo/Restore/Reassign, or misattributed after a definition edit. |
| `RestoreEligibilityMatchesState` | Effective and restorable completion IDs match claim state (`unfinished`, `completed`, `reopened`, `released`). | A released or re-completed claim can still be restored, double-crediting Stars or failing DB triggers. |
| `NoLiveClaimForRetiredMemberAfterReconcile` | Once member retirement reconciliation finishes, no retired member still holds an `unfinished` or `reopened` claim. | A retired member retains live claimed work, keeping a Once or current-interval Bounty offering permanently locked out from active members. |
| `TypeOK` (+ deadlock check) | Every model variable stays in its schema domain and no unexpected state stalls with no transitions out. | Domain corruption or missing transition paths. |

## Coverage and sync commit

- **Sync commit:** `aa35c9d3b3af3ed74d48106b63fda64274e63daa` (`aa35c9d`)
- **Covered files and functions:**
  - `src/settings/settings.ts`: `withCurrentHousehold`, `updateHousehold`
  - `src/tasks/bounty-store.ts`: `claimBounty`, `completeBounty`, `releaseBounty`, `releaseBountiesForRetiredMembers`, `administerBountyDefinition`, `loadAvailableBounties`, `offeringIsReserved`
  - `src/tasks/bounty-correction-store.ts`: `correctBountyCompletion` (`undo-bounty-completion`, `restore-bounty-completion`, `reassign-bounty-completion`), `effectiveCredit`, `changeBalance`
  - `src/tasks/bounty-schema.ts`: `bounty_claims` `CHECK` constraints, `bounty_claims_update_guard`
  - `src/tasks/bounty-offerings.ts`: `currentOfferingKey`, `sameOfferingKey`
  - `src/tasks/admin-store.ts`: `reconcileRetiredMembers`, `adjustAdminStars`
  - `src/tasks/tasks-http.ts`: `handleBountyCommand`, `readTasksView`
  - `src/tasks/admin-http.ts`: `handleAdminTasks`, `reconcileHouseholdTasks`
  - `src/rewards/store.ts`: `rewardsStore` (`apply` Spend path)
  - `src/app/admin/api/members/route.ts`: `POST` (`handleAdminMembers` followed by `reconcileHouseholdTasks`)

Before relying on a pass after code edits, check whether any covered file changed since the sync commit:

```sh
git diff aa35c9d3b3af3ed74d48106b63fda64274e63daa -- \
  src/settings/settings.ts \
  src/tasks/bounty-store.ts \
  src/tasks/bounty-correction-store.ts \
  src/tasks/bounty-schema.ts \
  src/tasks/bounty-offerings.ts \
  src/tasks/admin-store.ts \
  src/tasks/tasks-http.ts \
  src/tasks/admin-http.ts \
  src/rewards/store.ts \
  src/app/admin/api/members/route.ts
```

## How to run

Run the model checker from the repository root:

```sh
.agents/skills/bounty-lifecycle/scripts/check.sh
```

On first run, `scripts/check.sh` installs pinned `java@temurin-25` and `tla2tools.jar` `v1.7.4` via `mise` (requires network once). You can also supply `TLA2TOOLS=/path/to/tla2tools.jar` and `JAVA=/path/to/java`.

Always read every result with the pstack `/statechart` skill against [BountyLifecycle.tla](./BountyLifecycle.tla) and [BountyLifecycle.cfg](./BountyLifecycle.cfg) (working in a temporary output folder outside the repository). `/statechart` shows the shortest counterexample path in plain words when an invariant breaks and draws a statechart of transitions when rules pass.

## Retirement regression

In the previous implementation, an Undo could read an active roster, pause while reading the request body, then reopen a completed claim after the claimant retired and reconciliation finished. The regression in `src/tasks/admin-http.test.ts` retires the claimant through the member route during that pause and checks SQLite before a later read can repair the claim.

Admin tasks and wall Bounty commands now read the body before entering the household file queue. The queue serializes the roster read, reconciliation and synchronous SQLite operation with roster updates in one server process. If retirement wins, Undo releases the claim immediately. If Undo wins, retirement reconciliation releases the reopened claim.

The model keeps the in-flight Undo but reads current membership at execution. All six invariants and deadlock checking pass across 50,766 distinct states at the bounds below.

## Telling a real bug from a modeling error

When TLC reports an invariant violation or unexpected deadlock:

1. Read the counterexample trace with `/statechart`.
2. Check whether every step in the trace is actually possible in the TypeScript/SQLite code listed under Coverage. Look specifically at:
   - Whether SQLite transactions (`BEGIN IMMEDIATE`), `UNIQUE` indexes, or triggers block that step.
   - Whether `handleBountyCommand` / `handleAdminTasks` call `reconcileRetiredMembers` or check `revision` / `correction_id` before reaching that step.
3. Replay the exact step sequence as a Vitest test against the real TypeScript handlers (`handleBountyCommand`, `handleAdminTasks`, `handleAdminMembers`, `reconcileHouseholdTasks`, `rewardsStore`).
   - If the real code allows the bad state: it is a **real bug** — report the counterexample and reproducer.
   - If the real code rejects or prevents a step in the trace: it is a **modeling error** in `BountyLifecycle.tla` — tighten the action guard in `BountyLifecycle.tla` to match the real code and re-run.

## Updating the verification

When an intentional behavior change modifies covered files:

1. Inspect `git diff <sync-commit> -- <covered files>` to see what changed in transitions, preconditions, or invariants.
2. Update `BountyLifecycle.tla` and `BountyLifecycle.cfg` so each step and atomic boundary stays 1:1 with the TypeScript/SQLite implementation.
3. Prove any new or edited invariant can still fail by testing it against a scratch broken variant (e.g., removing the new guard in code/model and confirming TLC rejects it), then revert the scratch break.
4. Run `.agents/skills/bounty-lifecycle/scripts/check.sh` and `/statechart`, confirm expected results with zero unchecked rules, and update the **Sync commit** hash in both `SKILL.md` and `BountyLifecycle.tla` (or run `/maintain-formal-verification-skill`).

## Scope and bounds

Verified bounds in `BountyLifecycle.cfg`:
- `Members = {m1, m2}` (2 retirable household members, checked under `SYMMETRY MemberSymm`)
- `MaxInterval = 2` (2 calendar offering intervals)
- `MaxClaims = 2`, `MaxCompletions = 2`
- Bounty rewards `{1, 2}` (starts at `1`, optional edit to `2`), `MaxSpentPerMember = 2` per member

Explicitly **out of scope** (not modeled here):
- Legacy v2 migration and `legacy_bounty_completion_carriers` (`src/tasks/legacy-bounty-*.ts`)
- Assigned Chore/Routine rotations, Windows, and `completion_credits` (`src/tasks/store.ts`, `src/tasks/view.ts`)
- Multiple server processes and member edits via `PATCH /api/settings` (`src/settings/settings-http.ts`, which does not invoke `reconcileHouseholdTasks` immediately)
- Retry-receipt hash/idempotency (`bounty_command_receipts`, `bounty_correction_receipts`) and process crashes mid-SQLite-commit
- Integer overflow near `Number.MAX_SAFE_INTEGER`
