import { rewardsStore } from "@/rewards/store";
import { readHousehold } from "@/settings/settings";
import { adminJson, requireAdmin } from "@/shared/admin-auth";
import { readStarEntries } from "@/tasks/star-audit-store";
import { loadStoredStarBalances, tasksDatabase } from "@/tasks/store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const denied = requireAdmin(request);
  if (denied) return denied;
  try {
    const { members, timeZone } = await readHousehold();
    const member = new URL(request.url).searchParams.get("member");
    if (member === null)
      return adminJson({ members, balances: loadStoredStarBalances() });
    if (!members.some((person) => person.id === member))
      return adminJson({ error: "Member not found. Refresh balances." }, 404);
    const db = tasksDatabase();
    const rewardIds = rewardsStore(db).spendIds(member);
    return adminJson({
      timeZone,
      entries: readStarEntries(db, member, rewardIds),
    });
  } catch (error) {
    console.error("Could not read star history", error);
    return adminJson(
      { error: "Could not load star activity. Try again." },
      500,
    );
  }
}
