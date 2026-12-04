import { createClient } from "@supabase/supabase-js";

// This endpoint returns only the signed-in user's current budget totals.
// It does not expose individual transactions, identity, or archived budgets.
export const dynamic = "force-dynamic";

function reply(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function money(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000_000;
}

function sumMoney(values: unknown[]): number | null {
  let total = 0;
  for (const value of values) {
    if (!money(value)) return null;
    total += value;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total;
}

export async function GET(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return reply({ error: "Authentication required" }, 401);

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return reply({ error: "Server configuration unavailable" }, 503);

  try {
    // One client per request; the user's JWT is forwarded to the database,
    // so existing Row Level Security still applies. Never use a service-role key.
    const supabase = createClient(url, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    const { data: auth, error: authError } = await supabase.auth.getUser(token);
    if (authError || !auth.user) return reply({ error: "Invalid or expired access token" }, 401);

    const { data: row, error } = await supabase
      .from("user_budgets")
      .select("data")
      .eq("user_id", auth.user.id)
      .maybeSingle();

    if (error) return reply({ error: "Budget could not be retrieved" }, 503);
    if (!row) return reply({ error: "No budget found" }, 404);

    const saved = row.data;
    const budget = saved?.current;
    if (saved?.version !== 2 || !budget || !money(budget.income) ||
        !Array.isArray(budget.allocations) || !Array.isArray(budget.expenses) ||
        typeof budget.start !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(budget.start) ||
        !["Monthly", "Salary cycle"].includes(budget.cycle)) {
      return reply({ error: "Stored budget is invalid" }, 500);
    }

    const allocated = sumMoney(budget.allocations);
    const spent = sumMoney(budget.expenses.map((item: { amount?: unknown } | null) => item?.amount));
    if (allocated === null || spent === null || allocated > budget.income) {
      return reply({ error: "Stored budget totals are invalid" }, 500);
    }

    // Return integer paise to preserve exact financial calculations.
    return reply({
      currency: "INR",
      amountUnit: "paise",
      cycleStart: budget.start,
      cycleType: budget.cycle,
      income: budget.income,
      allocated,
      spent,
      remainingAllocated: allocated - spent,
      unallocated: budget.income - allocated,
      remainingIncome: budget.income - spent,
    });
  } catch {
    return reply({ error: "Budget service temporarily unavailable" }, 503);
  }
}
