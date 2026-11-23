import { useDeferredValue, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, Monitor, Search, ShieldAlert, Smartphone, Tablet, Trash2, X } from "lucide-react";
import { fmtDate, useApp } from "../store";
import { hasPermission } from "../rbac";
import { callRpc, callWrite } from "../lib/http";
import { useT } from "../lib/i18n";
import { Btn, Chip, EmptyState, PageHead, Panel, Select, Tabs, TextInput, useConfirm } from "../ui";

interface MyDevice {
  session_id: string; device_name: string; device_model: string | null; device_type: "phone" | "tablet" | "desktop";
  os: string | null; os_version: string | null; browser: string | null; browser_version: string | null;
  ip: string | null; city: string | null; region: string | null; country: string | null;
  created_at: string; last_active_at: string; is_current: boolean;
}
interface AdminDevice extends MyDevice {
  user_id: string; username: string; full_name: string; role: string; active: boolean;
  terminated_at: string | null; terminated_by_name: string | null; total_count: number;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");

function DeviceIcon({ type, className = "h-5 w-5" }: { type: MyDevice["device_type"]; className?: string }) {
  const Icon = type === "phone" ? Smartphone : type === "tablet" ? Tablet : Monitor;
  return <Icon className={className} />;
}

function countryName(code: string | null, lang: string) {
  if (!code) return null;
  try { return new Intl.DisplayNames([lang === "am" ? "am" : "en"], { type: "region" }).of(code.toUpperCase()) ?? code; }
  catch { return code; }
}

function describe(d: MyDevice, lang: string) {
  const app = [d.browser && `${d.browser}${d.browser_version ? " " + d.browser_version : ""}`, d.os && `${d.os}${d.os_version ? " " + d.os_version : ""}`]
    .filter(Boolean).join(" · ");
  const place = [d.city, countryName(d.country, lang)].filter(Boolean).join(", ");
  return { app, where: [place, d.ip].filter(Boolean).join(" · ") };
}

function useAgo() {
  const { t } = useT();
  return (iso: string) => {
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
    if (mins < 5) return t("Online");
    if (mins < 60) return `${mins} ${t("min ago")}`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} ${t("h ago")}`;
    if (hrs < 48) return t("Yesterday");
    return fmtDate(iso);
  };
}

/* ------------------------------------------------------------------ page */
export function DevicesPage() {
  const { db, currentUser } = useApp();
  const { t } = useT();
  const canManage = hasPermission(db, currentUser, "devices.manage");
  const [tab, setTab] = useState<"mine" | "all">("mine");

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead kicker="Account" title="Devices" sub="Where your account is signed in. End any session you don't recognise." />
      {canManage && (
        <div className="mb-4">
          <Tabs active={tab} onChange={(id) => setTab(id as typeof tab)} tabs={[{ id: "mine", label: "My devices" }, { id: "all", label: "All devices" }]} />
        </div>
      )}
      {tab === "mine" || !canManage ? <MyDevices /> : <AllDevices />}
      <p className="mt-4 text-center text-[11.5px] text-soft">{t("Phones and tablets from Apple don't share their exact model with websites, so they show as iPhone or iPad.")}</p>
    </div>
  );
}

/* ------------------------------------------------------------ my devices */
function MyDevices() {
  const { toast } = useApp();
  const { t, lang } = useT();
  const ago = useAgo();
  const qc = useQueryClient();
  const confirm = useConfirm();

  const q = useQuery({
    queryKey: ["devices", "mine"],
    refetchInterval: 30_000,
    queryFn: () => callRpc<MyDevice[]>("list_my_devices"),
  });

  const done = () => void qc.invalidateQueries({ queryKey: ["devices"] });
  const endOne = useMutation({
    mutationFn: (id: string) => callWrite("terminate_my_device", { p_session_id: id }),
    onSuccess: () => { done(); toast("Device signed out.", "ok"); },
    onError: (e) => toast(errText(e), "warn"),
  });
  const endOthers = useMutation({
    mutationFn: () => callWrite<number>("terminate_other_devices"),
    onSuccess: (n) => { done(); toast(`${n} device${n === 1 ? "" : "s"} signed out.`, "ok"); },
    onError: (e) => toast(errText(e), "warn"),
  });

  const current = (q.data ?? []).find((d) => d.is_current);
  const others = (q.data ?? []).filter((d) => !d.is_current);

  const askEnd = async (d: MyDevice) => {
    const ok = await confirm({
      title: "Sign this device out?",
      body: `${d.device_name} will be signed out right away and will need the username and password to get back in.`,
      confirmLabel: "Sign out", variant: "danger",
    });
    if (ok) endOne.mutate(d.session_id);
  };
  const askEndOthers = async () => {
    const ok = await confirm({
      title: "Sign out all other devices?",
      body: "Every device except this one will be signed out immediately.",
      confirmLabel: "Sign out all others", variant: "danger",
    });
    if (ok) endOthers.mutate();
  };

  if (q.isLoading) return <p className="p-8 text-center text-[13px] text-soft">{t("Loading…")}</p>;
  if (q.isError) return <p className="p-8 text-center text-[13px] text-rust-700">{errText(q.error)}</p>;

  return (
    <div className="space-y-5">
      <section>
        <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-[0.16em] text-soft">{t("This device")}</p>
        <Panel className="p-4">
          {current ? (
            <div className="flex items-center gap-3.5">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-pine-100 text-pine-700"><DeviceIcon type={current.device_type} className="h-6 w-6" /></span>
              <div className="min-w-0">
                <p className="truncate text-[15px] font-bold text-ink">{current.device_name}</p>
                <p className="truncate text-[12.5px] text-soft">{describe(current, lang).app || "—"}</p>
                <p className="truncate text-[12px] text-soft">{describe(current, lang).where || "—"}</p>
              </div>
              <Chip tone="pine" className="ml-auto shrink-0">{t("Online")}</Chip>
            </div>
          ) : (
            <p className="text-[13px] text-soft">{t("This device will appear here after your next sign-in.")}</p>
          )}
        </Panel>
        {others.length > 0 && (
          <div className="mt-3">
            <Btn variant="dangerSoft" busy={endOthers.isPending} onClick={() => void askEndOthers()}>
              <ShieldAlert className="h-4 w-4" /> Sign out all other devices
            </Btn>
          </div>
        )}
      </section>

      <section>
        <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-[0.16em] text-soft">{t("Active sessions")}</p>
        {others.length === 0 ? (
          <Panel><EmptyState icon={<Smartphone className="h-6 w-6" />} title="No other devices" body="You're only signed in on this device." /></Panel>
        ) : (
          <Panel>
            {others.map((d) => {
              const info = describe(d, lang);
              return (
                <div key={d.session_id} className="flex items-center gap-3.5 border-b border-mist/70 p-4 last:border-0">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-paper text-soft"><DeviceIcon type={d.device_type} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-bold text-ink">{d.device_name}</p>
                    <p className="truncate text-[12.5px] text-soft">{info.app || "—"}</p>
                    <p className="truncate text-[12px] text-soft">{info.where ? `${info.where} · ` : ""}{ago(d.last_active_at)}</p>
                  </div>
                  <Btn size="sm" variant="dangerSoft" disabled={endOne.isPending} onClick={() => void askEnd(d)}>
                    <LogOut className="h-3.5 w-3.5" /> Sign out
                  </Btn>
                </div>
              );
            })}
          </Panel>
        )}
      </section>
    </div>
  );
}

/* ----------------------------------------------------------- all devices */
function AllDevices() {
  const { toast } = useApp();
  const { t, lang } = useT();
  const ago = useAgo();
  const qc = useQueryClient();
  const confirm = useConfirm();

  const [search, setSearch] = useState("");
  const deferred = useDeferredValue(search);
  const [status, setStatus] = useState<"active" | "ended" | "all">("active");
  const [limit, setLimit] = useState(50);
  const [user, setUser] = useState<{ id: string; name: string } | null>(null);

  const q = useQuery({
    queryKey: ["devices", "all", status, deferred, limit, user?.id ?? null],
    placeholderData: (prev) => prev,
    queryFn: () => callRpc<AdminDevice[]>("admin_list_devices", {
      p_status: status, p_search: deferred.trim() || undefined, p_limit: limit, p_user_id: user?.id,
    }),
  });

  const done = () => void qc.invalidateQueries({ queryKey: ["devices"] });
  const fail = (e: unknown) => toast(errText(e), "warn");
  const endOne = useMutation({
    mutationFn: (id: string) => callWrite("admin_terminate_device", { p_session_id: id }),
    onSuccess: () => { done(); toast("Device signed out.", "ok"); }, onError: fail,
  });
  const remove = useMutation({
    mutationFn: (id: string) => callWrite("admin_remove_device", { p_session_id: id }),
    onSuccess: () => { done(); toast("Device removed.", "ok"); }, onError: fail,
  });
  const endUser = useMutation({
    mutationFn: (id: string) => callWrite<number>("admin_terminate_user_devices", { p_user_id: id }),
    onSuccess: (n) => { done(); toast(`${n} device${n === 1 ? "" : "s"} signed out.`, "ok"); }, onError: fail,
  });

  const rows = q.data ?? [];
  const total = rows[0]?.total_count ?? 0;
  const busy = endOne.isPending || remove.isPending || endUser.isPending;

  const askEnd = async (d: AdminDevice) => {
    const ok = await confirm({
      title: "Sign this device out?",
      body: `${d.device_name} (${d.full_name}) will be signed out right away.`,
      confirmLabel: "Sign out", variant: "danger",
    });
    if (ok) endOne.mutate(d.session_id);
  };
  const askRemove = async (d: AdminDevice) => {
    const ok = await confirm({
      title: "Remove this device?",
      body: d.active
        ? `${d.device_name} (${d.full_name}) is still signed in. Removing it signs it out and deletes it from the list.`
        : `${d.device_name} (${d.full_name}) will be deleted from the list.`,
      confirmLabel: "Remove", variant: "danger",
    });
    if (ok) remove.mutate(d.session_id);
  };
  const askEndUser = async () => {
    if (!user) return;
    const ok = await confirm({
      title: `Sign ${user.name} out everywhere?`,
      body: "Every device this person is signed in on will be signed out right away.",
      confirmLabel: "Sign out everywhere", variant: "danger",
    });
    if (ok) endUser.mutate(user.id);
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput value={search} onChange={(e) => { setSearch(e.target.value); setLimit(50); }} placeholder="Search name, device or IP…" className="pl-9" />
        </div>
        <div className="w-36">
          <Select value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setLimit(50); }}>
            <option value="active">{t("Active")}</option>
            <option value="ended">{t("Ended")}</option>
            <option value="all">{t("All")}</option>
          </Select>
        </div>
      </div>

      {user && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-gold-200 bg-gold-100/60 px-3 py-2">
          <p className="text-[12.5px] font-semibold text-ink">{t("Showing devices of")} {user.name}</p>
          <div className="ml-auto flex gap-2">
            <Btn size="sm" variant="dangerSoft" busy={endUser.isPending} onClick={() => void askEndUser()}>
              <ShieldAlert className="h-3.5 w-3.5" /> Sign out everywhere
            </Btn>
            <Btn size="sm" variant="ghost" onClick={() => setUser(null)}><X className="h-3.5 w-3.5" /> Clear</Btn>
          </div>
        </div>
      )}

      {q.isLoading ? (
        <p className="p-8 text-center text-[13px] text-soft">{t("Loading…")}</p>
      ) : q.isError ? (
        <p className="p-8 text-center text-[13px] text-rust-700">{errText(q.error)}</p>
      ) : rows.length === 0 ? (
        <Panel><EmptyState icon={<Monitor className="h-6 w-6" />} title="No devices found" body="Nothing matches this search or filter." /></Panel>
      ) : (
        <Panel>
          {rows.map((d) => {
            const info = describe(d, lang);
            return (
              <div key={d.session_id} className="flex flex-wrap items-center gap-3 border-b border-mist/70 p-4 last:border-0">
                <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${d.active ? "bg-pine-100 text-pine-700" : "bg-paper text-soft"}`}><DeviceIcon type={d.device_type} /></span>
                <div className="min-w-0 flex-1 basis-56">
                  <p className="flex flex-wrap items-center gap-1.5 text-[14px] font-bold text-ink">
                    <span className="truncate">{d.device_name}</span>
                    {d.is_current && <Chip tone="pine">{t("This device")}</Chip>}
                    {!d.active && <Chip tone="gray">{t("Ended")}</Chip>}
                  </p>
                  <button type="button" onClick={() => { setUser({ id: d.user_id, name: d.full_name }); setLimit(50); }}
                    className="cursor-pointer text-left text-[12.5px] font-semibold text-pine-700 hover:underline">
                    {d.full_name} <span className="font-normal capitalize text-soft">· {d.role} · @{d.username}</span>
                  </button>
                  <p className="truncate text-[12px] text-soft">{info.app || "—"}</p>
                  <p className="truncate text-[12px] text-soft">
                    {info.where ? `${info.where} · ` : ""}
                    {d.active ? ago(d.last_active_at) : `${t("Last active")} ${ago(d.last_active_at)}`}
                    {!d.active && d.terminated_by_name ? ` · ${t("ended by")} ${d.terminated_by_name}` : ""}
                  </p>
                </div>
                {!d.is_current && (
                  <div className="flex shrink-0 gap-1.5">
                    {d.active && (
                      <Btn size="sm" variant="dangerSoft" disabled={busy} onClick={() => void askEnd(d)}><LogOut className="h-3.5 w-3.5" /> Sign out</Btn>
                    )}
                    <Btn size="sm" variant="ghost" disabled={busy} onClick={() => void askRemove(d)}><Trash2 className="h-3.5 w-3.5" /> Remove</Btn>
                  </div>
                )}
              </div>
            );
          })}
        </Panel>
      )}

      {rows.length > 0 && (
        <div className="mt-3 flex items-center justify-between text-[12px] text-soft">
          <span>{rows.length} {t("of")} {total}</span>
          {rows.length < total && limit < 200 && <Btn size="sm" variant="ghost" onClick={() => setLimit((l) => Math.min(200, l + 50))}>{t("Show more")}</Btn>}
        </div>
      )}
    </div>
  );
}
