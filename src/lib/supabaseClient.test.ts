import { describe, expect, it, vi } from "vitest";

const createClient = vi.hoisted(() => vi.fn((..._args: unknown[]) => ({})));
vi.mock("@supabase/supabase-js", () => ({ createClient }));

describe("the Supabase client", () => {
  it("signs in with PKCE, so a link carrying someone's tokens can't sign a visitor in", async () => {
    await import("./supabaseClient");
    const options = createClient.mock.calls[0][2] as { auth?: { flowType?: string } };
    expect(options.auth?.flowType).toBe("pkce");
  });
});
