import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabaseClient";
import { currentEventId } from "@/portal/event";
import type { StaffAccess } from "./useStaffAccess";

/**
 * The signed-in hacker's own travel reimbursement amount, in dollars
 * (my_travel_reimbursement in *_my_travel_reimbursement.sql). The database
 * only answers with one once their acceptance is released and an organizer
 * has saved an amount above $0; anything else, a failed read included, is null.
 */
export async function fetchMyTravelAmount(): Promise<number | null> {
  try {
    const { data, error } = await supabase.rpc("my_travel_reimbursement", { p_event_id: await currentEventId() });
    if (error) return null;
    return typeof data === "number" && Number.isInteger(data) && data > 0 ? data : null;
  } catch {
    return null;
  }
}

/**
 * The amount for whoever's portal this is: only asked for an accepted hacker.
 * In the dev `?preview`, `&travel=100` shows the portal as someone with $100;
 * without it, as someone with none.
 */
export function useMyTravelAmount(access: StaffAccess): { amount: number | null; loading: boolean } {
  const { session } = useAuth();
  const [params] = useSearchParams();
  const application = access.state === "ready" ? access.application : null;
  const preview = access.state === "ready" && access.preview;
  const acceptedHacker = application?.type === "hacker" && application.status === "accepted";
  const query = useQuery({
    queryKey: ["my-travel", session?.user.id, application?.id],
    queryFn: fetchMyTravelAmount,
    enabled: acceptedHacker && !preview && !!session,
    staleTime: 60_000,
  });
  if (!acceptedHacker) return { amount: null, loading: false };
  if (preview) {
    const amount = Number(params.get("travel"));
    return { amount: Number.isInteger(amount) && amount > 0 ? amount : null, loading: false };
  }
  return { amount: query.data ?? null, loading: !!session && query.isPending };
}
