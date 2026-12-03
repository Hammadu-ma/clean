import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiSession, callRpc } from "./http";
import { looksSignedIn } from "./session";
import { setBootstrapOwner, shareBootstrap } from "./bootstrapDedupe";
import { supabase } from "./supabase";

/**
 * The academic year is the axis the whole system turns on.
 *
 * After 0021_year_scope.sql every record in the database carries a year_id.
 * This context holds the ONE year the user is currently looking at, and every
 * query key in api.ts includes it. Two consequences fall out of that:
 *
 *   1. Switching years is instant and total. Change it here and every list,
 *      dashboard, report and register in the app re-reads for that year —
 *      because the query key changed, not because each page remembered to
 *      re-filter. Pages cannot accidentally show a mix of years.
 *
 *   2. Nothing ever loads "all history". A query for 2024/25 attendance can
 *      never touch 2019/20 rows, so the working set stays the same size in
 *      year ten as it was in year one.
 *
 * The selection is remembered per user in sessionStorage. It defaults to the
 * school's active year and always falls back to it if the remembered year no
 * longer exists (deleted, or a different school).
 */

export interface AcademicYear {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  is_active: boolean;
  status?: "planned" | "open" | "closed";
}

interface YearContextValue {
  /** The year every query in the app is currently scoped to. */
  yearId: string | null;
  year: AcademicYear | null;
  years: AcademicYear[];
  /** The school's active year, regardless of what the user is viewing. */
  activeYearId: string | null;
  /** True when viewing a year that is closed or simply not the active one. */
  isHistorical: boolean;
  isReadOnly: boolean;
  setYearId: (id: string) => void;
  loading: boolean;
}

const YearContext = createContext<YearContextValue | null>(null);

const STORAGE_KEY = "sms.selected-year";

export function AcademicYearProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  });

  // `enabled` used to read looksSignedIn() directly, which only reflects the
  // hint cookie's state AT THE MOMENT THIS PROVIDER LAST RENDERED. Signing in
  // from the login screen (rather than arriving on an already-signed-in tab)
  // sets that cookie *after* this provider's one and only render — nothing
  // about the login flow gives it a reason to render again on its own — so
  // `enabled` stayed frozen at `false` from that first render onward. The
  // whole app is scoped to yearId, so a stuck-disabled years query showed up
  // everywhere as "loaded, but nothing has any numbers": the dashboard, and
  // anything else keyed on yearId, sat empty until a hard refresh, which
  // gives this provider a fresh mount where looksSignedIn() is already true.
  //
  // Tracking sign-in as real state, updated the same way store.tsx does,
  // fixes that: a SIGNED_IN event now re-renders this provider and flips
  // `enabled` for real, without needing a reload.
  const [signedIn, setSignedIn] = useState(looksSignedIn());
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_evt, session) => {
      setSignedIn(Boolean(session?.user?.id));
    });
    return () => { data.subscription.unsubscribe(); };
  }, []);

  // The year list is small (one row per school year, ever) and changes about
  // once a year, so it is fetched once and kept.
  const { data: years = [], isLoading } = useQuery({
    queryKey: ["academic-years"],
    enabled: signedIn,
    queryFn: async (): Promise<AcademicYear[]> => {
      // The year list is part of the bootstrap every page load already makes
      // (bootstrap.reference === get_reference(current year)), so share that
      // request instead of a separate get_reference call. The session check is
      // itself shared (http.ts), so asking who we are here costs nothing extra.
      try {
        const me = await apiSession();
        if (me) {
          setBootstrapOwner(me.id);
          const boot = await shareBootstrap<{ reference?: { years?: AcademicYear[] }; scope?: unknown }>(undefined, async () => {
            const d = await callRpc<any>("get_bootstrap_v3", { p_year_id: null });
            // Same completeness check hydrateCore() applies, since it may end
            // up sharing this exact response.
            if (!d || !d.reference || !d.scope) throw new Error("incomplete bootstrap");
            return d;
          });
          if (Array.isArray(boot?.reference?.years)) return boot.reference.years;
        }
      } catch { /* fall back to the dedicated call below */ }
      const ref = await callRpc<{ years: AcademicYear[] }>("get_reference", {});
      return ref?.years ?? [];
    },
  });

  const activeYearId = useMemo(
    () => years.find((y) => y.is_active)?.id ?? years[0]?.id ?? null,
    [years]
  );

  // Fall back to the active year whenever the remembered selection is gone.
  const yearId = useMemo(() => {
    if (selected && years.some((y) => y.id === selected)) return selected;
    return activeYearId;
  }, [selected, years, activeYearId]);

  useEffect(() => {
    if (!yearId) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, yearId);
    } catch {
      /* storage unavailable — the selection just won't survive a reload */
    }
  }, [yearId]);

  const value = useMemo<YearContextValue>(() => {
    const year = years.find((y) => y.id === yearId) ?? null;
    return {
      yearId,
      year,
      years,
      activeYearId,
      isHistorical: Boolean(yearId && activeYearId && yearId !== activeYearId),
      isReadOnly: year?.status === "closed",
      loading: isLoading,
      setYearId: (id: string) => {
        if (id === yearId) return;
        setSelected(id);
        // Drop every year-scoped cache entry so no page can render last
        // year's numbers under this year's heading for even one frame.
        qc.removeQueries({
          predicate: (q) => Array.isArray(q.queryKey) && q.queryKey.includes(yearId ?? ""),
        });
      },
    };
  }, [yearId, years, activeYearId, isLoading, qc]);

  return <YearContext.Provider value={value}>{children}</YearContext.Provider>;
}

export function useAcademicYear(): YearContextValue {
  const ctx = useContext(YearContext);
  if (!ctx) {
    throw new Error("useAcademicYear must be used inside <AcademicYearProvider>");
  }
  return ctx;
}

/**
 * Convenience for the common case: the year id, guaranteed non-null, for use
 * inside a component that only renders once the year has resolved.
 */
export function useYearId(): string {
  const { yearId } = useAcademicYear();
  return yearId ?? "";
}
