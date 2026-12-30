--------------------------- MODULE BountyLifecycle ---------------------------
(***************************************************************************
 * Formal model of the FamilyOS Bounty lifecycle, completion corrections,
 * Star credit conservation, and cross-store member retirement reconciliation.
 *
 * Synced to commit: dfa546e037619033a7fdcdafd5cefd5691e142fd (dfa546e)
 *
 * Covered implementation files:
 *   - src/tasks/bounty-store.ts
 *   - src/tasks/bounty-correction-store.ts
 *   - src/tasks/bounty-schema.ts
 *   - src/tasks/bounty-offerings.ts
 *   - src/tasks/admin-store.ts
 *   - src/tasks/tasks-http.ts
 *   - src/tasks/admin-http.ts
 *   - src/rewards/store.ts
 *   - src/app/admin/api/members/route.ts
 ***************************************************************************)

EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Members,           \* Active/retirable HouseholdMember IDs (model values), e.g. {m1, m2}
  NoMember,          \* Model value sentinel representing no member assigned/credited
  MaxInterval,       \* Calendar offering intervals modeled: 1..MaxInterval
  MaxClaims,         \* Distinct BountyClaim identities modeled: 1..MaxClaims
  MaxCompletions,    \* Distinct BountyCompletion identities modeled: 1..MaxCompletions
  MaxSpentPerMember  \* Bound on cumulative Star spend per member (RewardSpend / StarAdjustment)

ASSUME Members # {} /\ NoMember \notin Members
ASSUME MaxInterval >= 1 /\ MaxClaims >= 1 /\ MaxCompletions >= 1 /\ MaxSpentPerMember >= 1

Claims == 1..MaxClaims
MemberSymm == Permutations(Members)

VARIABLES
  \* Household roster state in data/household.json (src/settings/settings.ts).
  memberStatus,      \* [Members -> {"active", "retired"}]

  \* TRUE between updateHousehold (src/app/admin/api/members/route.ts:10) and
  \* reconcileHouseholdTasks (route.ts:11). Cleared by any task/bounty endpoint
  \* calling reconcileRetiredMembers before its task write.
  reconcilePending,  \* BOOLEAN

  \* BountyDefinition state in bounty_definitions (src/tasks/bounty-store.ts).
  defStatus,         \* {"active", "retired"} (bounty_definitions.retired_at)
  defStars,          \* {1, 2} (bounty_definitions.stars; edited 1 -> 2)
  currentInterval,   \* 1..MaxInterval (currentOfferingKey in bounty-offerings.ts)

  \* BountyClaim rows in bounty_claims (src/tasks/bounty-store.ts, bounty-schema.ts).
  cState,            \* [Claims -> {"none", "unfinished", "completed", "reopened", "released"}]
  cInterval,         \* [Claims -> 0..MaxInterval] (bounty_offerings.interval_start)
  cMember,           \* [Claims -> Members \cup {NoMember}] (immutable claimant)
  cStars,            \* [Claims -> 0..2] (immutable captured star reward)
  cEffectiveComp,    \* [Claims -> 0..MaxCompletions] (effective_completion_id)
  cRestorableComp,   \* [Claims -> 0..MaxCompletions] (restorable_completion_id)
  cCreditedTo,       \* [Claims -> Members \cup {NoMember}] (effectiveCredit().member)
  cUndoFrom,         \* [Claims -> Members \cup {NoMember}] (latest undo's from_member for Restore)
  nextClaimId,       \* 1..(MaxClaims + 1)
  nextCompId,        \* 1..(MaxCompletions + 1)

  \* Stored balances in star_balances and ghost cumulative spends (src/rewards/store.ts).
  balance,           \* [Members -> Int]
  spent,             \* [Members -> 0..MaxSpentPerMember]

  \* In-flight POST /admin/api/tasks request split across async boundary:
  \*   AdminTasksBeginUndo  -> readHousehold() + reconcileRetiredMembers() (admin-http.ts:54-57)
  \*   await request.json() -> yield point (admin-http.ts:75)
  \*   AdminTasksFinishUndo -> correctBountyCompletion() with captured household.members (admin-http.ts:133)
  pendingAdminUndo   \* [active: BOOLEAN, claim: Claims \cup {0}, comp: 0..MaxCompletions,
                     \*  credAtRead: Members \cup {NoMember}, activeAtRead: BOOLEAN]

vars == <<
  memberStatus, reconcilePending, defStatus, defStars, currentInterval,
  cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
  cCreditedTo, cUndoFrom, nextClaimId, nextCompId, balance, spent,
  pendingAdminUndo
>>

-----------------------------------------------------------------------------
(* Domain helpers matching TypeScript/SQLite predicates *)

\* Matches offeringIsReserved (src/tasks/bounty-store.ts:1050-1083) and unique index
\* bounty_claims_one_current_per_offering ON bounty_claims(offering_id) WHERE state != 'released'.
OfferingReserved(i) ==
  \E c \in Claims : cInterval[c] = i /\ cState[c] \in {"unfinished", "reopened", "completed"}

\* Matches loadAvailableBounties (src/tasks/bounty-store.ts:985-1048).
OfferingAvailable(i) ==
  defStatus = "active" /\ i = currentInterval /\ ~OfferingReserved(i)

\* Matches releaseBountiesForRetiredMembers (src/tasks/bounty-store.ts:1496-1510).
ShouldAutoRelease(c, statusMap) ==
  cState[c] \in {"unfinished", "reopened"} /\ statusMap[cMember[c]] = "retired"

ReconciledState(statusMap) ==
  [c \in Claims |-> IF ShouldAutoRelease(c, statusMap) THEN "released" ELSE cState[c]]

ReconciledRestorable(statusMap) ==
  [c \in Claims |-> IF ShouldAutoRelease(c, statusMap) THEN 0 ELSE cRestorableComp[c]]

ReconciledUndoFrom(statusMap) ==
  [c \in Claims |-> IF ShouldAutoRelease(c, statusMap) THEN NoMember ELSE cUndoFrom[c]]

RECURSIVE SumCreditsOver(_, _)
SumCreditsOver(S, m) ==
  IF S = {} THEN 0
  ELSE LET c == CHOOSE x \in S : TRUE
           term == IF cState[c] = "completed" /\ cCreditedTo[c] = m THEN cStars[c] ELSE 0
       IN term + SumCreditsOver(S \ {c}, m)

\* Net effective Bounty completion Stars currently credited to member m.
EffectiveCredits(m) == SumCreditsOver(Claims, m)

-----------------------------------------------------------------------------
(* Initial state *)

Init ==
  /\ memberStatus = [m \in Members |-> "active"]
  /\ reconcilePending = FALSE
  /\ defStatus = "active"
  /\ defStars = 1
  /\ currentInterval = 1
  /\ cState = [c \in Claims |-> "none"]
  /\ cInterval = [c \in Claims |-> 0]
  /\ cMember = [c \in Claims |-> NoMember]
  /\ cStars = [c \in Claims |-> 0]
  /\ cEffectiveComp = [c \in Claims |-> 0]
  /\ cRestorableComp = [c \in Claims |-> 0]
  /\ cCreditedTo = [c \in Claims |-> NoMember]
  /\ cUndoFrom = [c \in Claims |-> NoMember]
  /\ nextClaimId = 1
  /\ nextCompId = 1
  /\ balance = [m \in Members |-> 0]
  /\ spent = [m \in Members |-> 0]
  /\ pendingAdminUndo = [
       active |-> FALSE,
       claim |-> 0,
       comp |-> 0,
       credAtRead |-> NoMember,
       activeAtRead |-> FALSE
     ]

-----------------------------------------------------------------------------
(* System actions *)

\* claimBounty (src/tasks/bounty-store.ts:1253-1348 via handleBountyCommand)
ClaimBounty ==
  /\ ~reconcilePending
  /\ nextClaimId <= MaxClaims
  /\ OfferingAvailable(currentInterval)
  /\ \E m \in Members :
       /\ memberStatus[m] = "active"
       /\ LET c == nextClaimId IN
            /\ cState' = [cState EXCEPT ![c] = "unfinished"]
            /\ cInterval' = [cInterval EXCEPT ![c] = currentInterval]
            /\ cMember' = [cMember EXCEPT ![c] = m]
            /\ cStars' = [cStars EXCEPT ![c] = defStars]
            /\ cEffectiveComp' = [cEffectiveComp EXCEPT ![c] = 0]
            /\ cRestorableComp' = [cRestorableComp EXCEPT ![c] = 0]
            /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = NoMember]
            /\ cUndoFrom' = [cUndoFrom EXCEPT ![c] = NoMember]
            /\ nextClaimId' = nextClaimId + 1
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars, currentInterval,
       nextCompId, balance, spent, pendingAdminUndo
     >>

\* completeBounty (src/tasks/bounty-store.ts:1350-1420 via handleBountyCommand)
CompleteBounty ==
  /\ ~reconcilePending
  /\ nextCompId <= MaxCompletions
  /\ \E c \in Claims :
       /\ cState[c] \in {"unfinished", "reopened"}
       /\ LET m == cMember[c]
              s == cStars[c]
              comp == nextCompId
          IN
            /\ cState' = [cState EXCEPT ![c] = "completed"]
            /\ cEffectiveComp' = [cEffectiveComp EXCEPT ![c] = comp]
            /\ cRestorableComp' = [cRestorableComp EXCEPT ![c] = 0]
            /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = m]
            /\ cUndoFrom' = [cUndoFrom EXCEPT ![c] = NoMember]
            /\ balance' = [balance EXCEPT ![m] = @ + s]
            /\ nextCompId' = nextCompId + 1
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars, currentInterval,
       cInterval, cMember, cStars, nextClaimId, spent, pendingAdminUndo
     >>

\* releaseBounty (src/tasks/bounty-store.ts:1449-1493 via handleBountyCommand)
ReleaseBounty ==
  /\ ~reconcilePending
  /\ \E c \in Claims :
       /\ cState[c] \in {"unfinished", "reopened"}
       /\ cState' = [cState EXCEPT ![c] = "released"]
       /\ cEffectiveComp' = [cEffectiveComp EXCEPT ![c] = 0]
       /\ cRestorableComp' = [cRestorableComp EXCEPT ![c] = 0]
       /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = NoMember]
       /\ cUndoFrom' = [cUndoFrom EXCEPT ![c] = NoMember]
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars, currentInterval,
       cInterval, cMember, cStars, nextClaimId, nextCompId, balance, spent,
       pendingAdminUndo
     >>

\* Phase 1 of handleAdminTasks (src/tasks/admin-http.ts:54-57):
\* Reads household.json, reconciles retired members, and yields at await request.json() (line 75).
AdminTasksBeginUndo ==
  /\ ~pendingAdminUndo.active
  /\ \E c \in Claims :
       /\ cState[c] = "completed"
       /\ balance[cCreditedTo[c]] >= cStars[c]
       /\ cState' = ReconciledState(memberStatus)
       /\ cRestorableComp' = ReconciledRestorable(memberStatus)
       /\ cUndoFrom' = ReconciledUndoFrom(memberStatus)
       /\ reconcilePending' = FALSE
       /\ pendingAdminUndo' = [
            active |-> TRUE,
            claim |-> c,
            comp |-> cEffectiveComp[c],
            credAtRead |-> cCreditedTo[c],
            activeAtRead |-> (memberStatus[cMember[c]] = "active")
          ]
  /\ UNCHANGED <<
       memberStatus, defStatus, defStars, currentInterval,
       cInterval, cMember, cStars, cEffectiveComp, cCreditedTo,
       nextClaimId, nextCompId, balance, spent
     >>

\* Phase 2 of handleAdminTasks -> correctBountyCompletion ("undo-bounty-completion",
\* src/tasks/admin-http.ts:133 & src/tasks/bounty-correction-store.ts:459-502):
\* Uses the stale household.members snapshot captured before await request.json().
AdminTasksFinishUndo ==
  /\ pendingAdminUndo.active
  /\ LET req == pendingAdminUndo
         c == req.claim
         cred == cCreditedTo[c]
         s == cStars[c]
         noPending == [
           active |-> FALSE,
           claim |-> 0,
           comp |-> 0,
           credAtRead |-> NoMember,
           activeAtRead |-> FALSE
         ]
     IN
       IF \/ cState[c] # "completed"
          \/ cEffectiveComp[c] # req.comp
          \/ cred # req.credAtRead
          \/ balance[cred] < s
       THEN
         \* Rejected atomically (optimistic conflict or insufficient balance).
         /\ pendingAdminUndo' = noPending
         /\ UNCHANGED <<
              memberStatus, reconcilePending, defStatus, defStars, currentInterval,
              cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
              cCreditedTo, cUndoFrom, nextClaimId, nextCompId, balance, spent
            >>
       ELSE
         \* Debit credited member; reopen claim, then auto-release only if activeAtRead = FALSE.
         /\ balance' = [balance EXCEPT ![cred] = @ - s]
         /\ IF req.activeAtRead THEN
              /\ cState' = [cState EXCEPT ![c] = "reopened"]
              /\ cEffectiveComp' = [cEffectiveComp EXCEPT ![c] = 0]
              /\ cRestorableComp' = [cRestorableComp EXCEPT ![c] = req.comp]
              /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = NoMember]
              /\ cUndoFrom' = [cUndoFrom EXCEPT ![c] = cred]
            ELSE
              /\ cState' = [cState EXCEPT ![c] = "released"]
              /\ cEffectiveComp' = [cEffectiveComp EXCEPT ![c] = 0]
              /\ cRestorableComp' = [cRestorableComp EXCEPT ![c] = 0]
              /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = NoMember]
              /\ cUndoFrom' = [cUndoFrom EXCEPT ![c] = NoMember]
         /\ pendingAdminUndo' = noPending
         /\ UNCHANGED <<
              memberStatus, reconcilePending, defStatus, defStars, currentInterval,
              cInterval, cMember, cStars, nextClaimId, nextCompId, spent
            >>

\* restore-bounty-completion (src/tasks/bounty-correction-store.ts:503-548)
RestoreBountyCompletion ==
  /\ ~reconcilePending
  /\ \E c \in Claims :
       /\ cState[c] = "reopened"
       /\ cRestorableComp[c] # 0
       /\ cUndoFrom[c] # NoMember
       /\ LET u == cUndoFrom[c]
              s == cStars[c]
              comp == cRestorableComp[c]
          IN
            /\ balance' = [balance EXCEPT ![u] = @ + s]
            /\ cState' = [cState EXCEPT ![c] = "completed"]
            /\ cEffectiveComp' = [cEffectiveComp EXCEPT ![c] = comp]
            /\ cRestorableComp' = [cRestorableComp EXCEPT ![c] = 0]
            /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = u]
            /\ cUndoFrom' = [cUndoFrom EXCEPT ![c] = NoMember]
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars, currentInterval,
       cInterval, cMember, cStars, nextClaimId, nextCompId, spent,
       pendingAdminUndo
     >>

\* reassign-bounty-completion (src/tasks/bounty-correction-store.ts:549-587)
ReassignBountyCompletion ==
  /\ ~reconcilePending
  /\ \E c \in Claims, to \in Members :
       /\ cState[c] = "completed"
       /\ to # cCreditedTo[c]
       /\ LET from == cCreditedTo[c]
              s == cStars[c]
          IN
            /\ balance[from] >= s
            /\ balance' = [balance EXCEPT ![from] = @ - s, ![to] = @ + s]
            /\ cCreditedTo' = [cCreditedTo EXCEPT ![c] = to]
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars, currentInterval,
       cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
       cUndoFrom, nextClaimId, nextCompId, spent, pendingAdminUndo
     >>

\* Spend 1 Star via Rewards or negative Star Adjustment (src/rewards/store.ts:162-239,
\* src/tasks/admin-store.ts:190-224).
SpendStar ==
  /\ \E m \in Members :
       /\ balance[m] >= 1
       /\ spent[m] < MaxSpentPerMember
       /\ balance' = [balance EXCEPT ![m] = @ - 1]
       /\ spent' = [spent EXCEPT ![m] = @ + 1]
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars, currentInterval,
       cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
       cCreditedTo, cUndoFrom, nextClaimId, nextCompId, pendingAdminUndo
     >>

\* administerBountyDefinition "edit-bounty" (src/tasks/bounty-store.ts:751-756):
\* Edits the definition reward (1 -> 2) without mutating existing claims' captured stars.
EditBounty ==
  /\ defStatus = "active"
  /\ defStars = 1
  /\ nextClaimId <= MaxClaims
  /\ defStars' = 2
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, currentInterval,
       cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
       cCreditedTo, cUndoFrom, nextClaimId, nextCompId, balance, spent,
       pendingAdminUndo
     >>

\* administerBountyDefinition "retire-bounty" (src/tasks/bounty-store.ts:757-763):
\* Stops offerings while preserving existing claims.
RetireBounty ==
  /\ defStatus = "active"
  /\ defStatus' = "retired"
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStars, currentInterval,
       cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
       cCreditedTo, cUndoFrom, nextClaimId, nextCompId, balance, spent,
       pendingAdminUndo
     >>

\* Calendar interval rollover (currentOfferingKey in src/tasks/bounty-offerings.ts:9-32).
AdvanceInterval ==
  /\ currentInterval < MaxInterval
  /\ currentInterval' = currentInterval + 1
  /\ UNCHANGED <<
       memberStatus, reconcilePending, defStatus, defStars,
       cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
       cCreditedTo, cUndoFrom, nextClaimId, nextCompId, balance, spent,
       pendingAdminUndo
     >>

\* handleAdminMembers "retire" -> updateHousehold (src/members/admin-http.ts:31-62,
\* src/app/admin/api/members/route.ts:10).
RetireMember ==
  /\ \E m \in Members :
       /\ memberStatus[m] = "active"
       /\ memberStatus' = [memberStatus EXCEPT ![m] = "retired"]
       /\ reconcilePending' = TRUE
  /\ UNCHANGED <<
       defStatus, defStars, currentInterval,
       cState, cInterval, cMember, cStars, cEffectiveComp, cRestorableComp,
       cCreditedTo, cUndoFrom, nextClaimId, nextCompId, balance, spent,
       pendingAdminUndo
     >>

\* reconcileHouseholdTasks / reconcileRetiredMembers (src/app/admin/api/members/route.ts:11,
\* src/tasks/admin-store.ts:133-173, src/tasks/bounty-store.ts:1496-1510).
ReconcileRetiredMembers ==
  /\ reconcilePending \/ \E c \in Claims : ShouldAutoRelease(c, memberStatus)
  /\ cState' = ReconciledState(memberStatus)
  /\ cRestorableComp' = ReconciledRestorable(memberStatus)
  /\ cUndoFrom' = ReconciledUndoFrom(memberStatus)
  /\ reconcilePending' = FALSE
  /\ UNCHANGED <<
       memberStatus, defStatus, defStars, currentInterval,
       cInterval, cMember, cStars, cEffectiveComp, cCreditedTo,
       nextClaimId, nextCompId, balance, spent, pendingAdminUndo
     >>

\* Valid quiescent end states so TLC deadlock checking flags only unexpected deadlocks.
Quiescent ==
  /\ defStatus = "retired"
  /\ currentInterval = MaxInterval
  /\ \A m \in Members : memberStatus[m] = "retired"
  /\ ~reconcilePending
  /\ ~pendingAdminUndo.active
  /\ \A c \in Claims :
       cState[c] \in {"none", "released"}
       \/ (cState[c] = "completed" /\ balance[cCreditedTo[c]] < cStars[c])
  /\ \A m \in Members : balance[m] = 0 \/ spent[m] = MaxSpentPerMember
  /\ UNCHANGED vars

Next ==
  \/ ClaimBounty
  \/ CompleteBounty
  \/ ReleaseBounty
  \/ AdminTasksBeginUndo
  \/ AdminTasksFinishUndo
  \/ RestoreBountyCompletion
  \/ ReassignBountyCompletion
  \/ SpendStar
  \/ EditBounty
  \/ RetireBounty
  \/ AdvanceInterval
  \/ RetireMember
  \/ ReconcileRetiredMembers
  \/ Quiescent

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Invariants *)

TypeOK ==
  /\ memberStatus \in [Members -> {"active", "retired"}]
  /\ reconcilePending \in BOOLEAN
  /\ defStatus \in {"active", "retired"}
  /\ defStars \in {1, 2}
  /\ currentInterval \in 1..MaxInterval
  /\ cState \in [Claims -> {"none", "unfinished", "completed", "reopened", "released"}]
  /\ cInterval \in [Claims -> 0..MaxInterval]
  /\ cMember \in [Claims -> Members \cup {NoMember}]
  /\ cStars \in [Claims -> 0..2]
  /\ cEffectiveComp \in [Claims -> 0..MaxCompletions]
  /\ cRestorableComp \in [Claims -> 0..MaxCompletions]
  /\ cCreditedTo \in [Claims -> Members \cup {NoMember}]
  /\ cUndoFrom \in [Claims -> Members \cup {NoMember}]
  /\ nextClaimId \in 1..(MaxClaims + 1)
  /\ nextCompId \in 1..(MaxCompletions + 1)
  /\ balance \in [Members -> 0..10]
  /\ spent \in [Members -> 0..MaxSpentPerMember]
  /\ pendingAdminUndo \in [
       active: BOOLEAN,
       claim: Claims \cup {0},
       comp: 0..MaxCompletions,
       credAtRead: Members \cup {NoMember},
       activeAtRead: BOOLEAN
     ]

\* At most one non-released BountyClaim may reserve any offering interval.
OneActiveReservationPerOffering ==
  \A c1, c2 \in Claims :
    ( /\ c1 # c2
      /\ cState[c1] \in {"unfinished", "reopened", "completed"}
      /\ cState[c2] \in {"unfinished", "reopened", "completed"} )
    => cInterval[c1] # cInterval[c2]

\* No member's stored Star Balance can ever go negative.
StarBalanceNonNegative ==
  \A m \in Members : balance[m] >= 0

\* Every Star in (stored balance + spent) equals the sum of effective completion credits.
StarCreditConservation ==
  \A m \in Members : balance[m] + spent[m] = EffectiveCredits(m)

\* Database CHECK constraint shape: effective/restorable completion IDs match claim state.
RestoreEligibilityMatchesState ==
  \A c \in Claims :
    /\ (cState[c] \in {"none", "unfinished", "released"}) =>
         (cEffectiveComp[c] = 0 /\ cRestorableComp[c] = 0 /\ cCreditedTo[c] = NoMember /\ cUndoFrom[c] = NoMember)
    /\ (cState[c] = "completed") =>
         (cEffectiveComp[c] # 0 /\ cRestorableComp[c] = 0 /\ cCreditedTo[c] \in Members /\ cUndoFrom[c] = NoMember)
    /\ (cState[c] = "reopened") =>
         (cEffectiveComp[c] = 0 /\ cRestorableComp[c] # 0 /\ cCreditedTo[c] = NoMember /\ cUndoFrom[c] \in Members)

\* After member retirement reconciliation has run, no retired member holds a live
\* (unfinished or reopened) Bounty claim.
NoLiveClaimForRetiredMemberAfterReconcile ==
  (~reconcilePending) =>
    \A c \in Claims :
      (cState[c] \in {"unfinished", "reopened"}) => memberStatus[cMember[c]] = "active"

=============================================================================
