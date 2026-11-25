/**
 * Integration tests for migration 060 (money accounts). Hit the REAL
 * tenant_boughtopia schema — excluded from default `npx jest`; run with
 * `npm run test:integration` AFTER 060 is applied.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { parseEnv } from "util";
import { createServiceClientForTenant } from "@/lib/supabase/server";

// Jest sets NODE_ENV=test, and Next's own env loader (`@next/env`,
// `loadEnvConfig`) deliberately skips `.env.local` under NODE_ENV=test (see
// node_modules/next/dist/docs/.../environment-variables.md: ".env.local
// (Not checked when NODE_ENV is test.)" — by design, so tests don't depend
// on a developer's local secrets). We DO want this specific file's real
// Supabase credentials for a real network integration test, so parse and
// apply it directly with Node's built-in dotenv-compatible parser
// (`util.parseEnv`, the same parser `node --env-file` uses) instead of
// going through Next's test-aware loader.
const parsedEnv = parseEnv(readFileSync(join(process.cwd(), ".env.local"), "utf8"));
for (const [key, value] of Object.entries(parsedEnv)) {
  if (process.env[key] === undefined) {
    process.env[key] = value;
  }
}

const SCHEMA = "tenant_boughtopia"; // verifier:allow hardcoded-tenant-schema

describe("060 money accounts (live)", () => {
  const client = createServiceClientForTenant(SCHEMA);
  const created: { table: string; id: string }[] = [];

  afterAll(async () => {
    for (const { table, id } of created.reverse()) await client.from(table).delete().eq("id", id);
  });

  async function account(name: string, kind: string) {
    const { data, error } = await client.from("money_accounts").insert({ name, kind, opening_balance: 0 }).select().single();
    expect(error).toBeNull();
    created.push({ table: "money_accounts", id: data!.id });
    return data!;
  }

  it("seeds exactly one eBay and one Amazon platform account", async () => {
    const { data } = await client.from("money_accounts").select("platform").eq("kind", "platform");
    expect((data ?? []).map((r) => r.platform).sort()).toEqual(["amazon", "ebay"]);
  });

  it("accepts a valid card payment and rejects a wrong direction", async () => {
    const bank = await account("ITEST bank", "bank");
    const card = await account("ITEST card", "credit_card");
    const ok = await client.from("money_movements")
      .insert({ date: "2026-11-01", amount: 10, type: "card_payment", from_account_id: bank.id, to_account_id: card.id })
      .select().single();
    expect(ok.error).toBeNull();
    created.push({ table: "money_movements", id: ok.data!.id });

    const bad = await client.from("money_movements")
      .insert({ date: "2026-11-01", amount: 10, type: "card_payment", from_account_id: card.id, to_account_id: bank.id });
    expect(bad.error?.message).toContain("MONEY_DIRECTION_INVALID");
  });

  it("rejects changing an account's kind", async () => {
    const bank = await account("ITEST locked", "bank");
    const { error } = await client.from("money_accounts").update({ kind: "credit_card" }).eq("id", bank.id);
    expect(error?.message).toContain("MONEY_ACCOUNT_KIND_LOCKED");
  });

  it("the guarded RPCs return NULL to the service role (no auth.uid → access 0)", async () => {
    const { data, error } = await client.rpc("get_account_balances", { p_currency: "EUR" });
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});
