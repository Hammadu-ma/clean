import { useDeferredValue, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, LogOut, Monitor, Search, ShieldAlert, Smartphone, Tablet, Trash2, Users } from "lucide-react";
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
interface DeviceUser {
  user_id: string; username: string; full_name: string; role: string;
  active_count: number; ended_count: number; last_active_at: string | null; total_count: number;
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
  const canTrack = canManage || hasPermission(db, currentUser, "devices.track");
  const [tab, setTab] = useState<"mine" | "all">("mine");

  return (
    <div className="mx-auto max-w-3xl">
      <PageHead kicker="Account" title="Devices" sub={canTrack && tab === "all" ? "Everyone who is signed in. Tap a person to see their devices." : "Where your account is signed in. End any session you don't recognise."} />
      {canTrack && (
        <div className="mb-4">
          <Tabs active={tab} onChange={(id) => setTab(id as typeof tab)} tabs={[{ id: "mine", label: "My devices" }, { id: "all", label: "All devices" }]} />
        </div>
      )}
      {tab === "mine" || !canTrack ? <MyDevices /> : <AllDevices canManage={canManage} />}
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
    staleTime: 30_000,
    refetchOnWindowFocus: true,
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
  if (q.isError) return <p className="p-8 text-center text-[13px] text-rust-700 dark:text-ember-300">{errText(q.error)}</p>;

  return (
    <div className="space-y-5">
      <section>
        <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-[0.16em] text-soft">{t("This device")}</p>
        <Panel className="p-4">
          {current ? (
            <div className="flex items-center gap-3.5">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-pine-100 text-pine-700 dark:text-mint-200"><DeviceIcon type={current.device_type} className="h-6 w-6" /></span>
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
type Status = "active" | "ended" | "all";

function AllDevices({ canManage }: { canManage: boolean }) {
  const { t } = useT();
  const ago = useAgo();
  const [search, setSearch] = useState("");
  const deferred = useDeferredValue(search);
  const [status, setStatus] = useState<Status>("active");
  const [limit, setLimit] = useState(50);
  const [open, setOpen] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["devices", "users", status, deferred, limit],
    placeholderData: (prev) => prev,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    queryFn: () => callRpc<DeviceUser[]>("admin_list_device_users", { p_status: status, p_search: deferred.trim() || undefined, p_limit: limit }),
  });

  const users = q.data ?? [];
  const total = users[0]?.total_count ?? 0;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-soft" />
          <TextInput value={search} onChange={(e) => { setSearch(e.target.value); setLimit(50); setOpen(null); }} placeholder="Search name, username, device or IP…" className="pl-9" />
        </div>
        <div className="w-36">
          <Select value={status} onChange={(e) => { setStatus(e.target.value as Status); setLimit(50); setOpen(null); }}>
            <option value="active">{t("Signed in")}</option>
            <option value="ended">{t("Ended")}</option>
            <option value="all">{t("All")}</option>
          </Select>
        </div>
      </div>

      {q.isLoading ? (
        <p className="p-8 text-center text-[13px] text-soft">{t("Loading…")}</p>
      ) : q.isError ? (
        <p className="p-8 text-center text-[13px] text-rust-700 dark:text-ember-300">{errText(q.error)}</p>
      ) : users.length === 0 ? (
        <Panel><EmptyState icon={<Users className="h-6 w-6" />} title="No users found" body="Nothing matches this search or filter." /></Panel>
      ) : (
        <Panel>
          {users.map((u) => {
            const isOpen = open === u.user_id;
            return (
              <div key={u.user_id} className="border-b border-mist/70 last:border-0">
                <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : u.user_id)}
                  className="flex w-full cursor-pointer items-center gap-3.5 p-4 text-left transition hover:bg-paper/60">
                  <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full text-[15px] font-bold uppercase ${u.active_count > 0 ? "bg-pine-100 text-pine-700 dark:text-mint-200" : "bg-paper text-soft"}`}>
                    {(u.full_name || u.username).trim().charAt(0)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-bold text-ink">{u.full_name}</p>
                    <p className="truncate text-[12.5px] text-soft"><span className="capitalize">{u.role}</span> · @{u.username}</p>
                    <p className="truncate text-[12px] text-soft">{u.last_active_at ? `${t("Last active")} ${ago(u.last_active_at)}` : "—"}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {u.active_count > 0
                      ? <Chip tone="pine">{u.active_count} {t(u.active_count === 1 ? "device" : "devices")}</Chip>
                      : <Chip tone="gray">{t("Signed out")}</Chip>}
                    {u.ended_count > 0 && <span className="text-[11px] text-soft">{u.ended_count} {t("ended")}</span>}
                  </div>
                  <ChevronDown className={`h-4 w-4 shrink-0 text-soft transition-transform ${isOpen ? "rotate-180" : ""}`} />
                </button>
                {isOpen && <UserDevices user={u} status={status} canManage={canManage} />}
              </div>
            );
          })}
        </Panel>
      )}

      {users.length > 0 && (
        <div className="mt-3 flex items-center justify-between text-[12px] text-soft">
          <span>{users.length} {t("of")} {total}</span>
          {users.length < total && limit < 200 && <Btn size="sm" variant="soft" onClick={() => setLimit((l) => Math.min(200, l + 50))}>{t("Show more")}</Btn>}
        </div>
      )}
    </div>
  );
}

/* One person's devices, loaded only when their row is opened. */
function UserDevices({ user, status, canManage }: { user: DeviceUser; status: Status; canManage: boolean }) {
  const { toast } = useApp();
  const { t, lang } = useT();
  const ago = useAgo();
  const qc = useQueryClient();
  const confirm = useConfirm();

  const q = useQuery({
    queryKey: ["devices", "of-user", user.user_id, status],
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    queryFn: () => callRpc<AdminDevice[]>("admin_list_devices", { p_user_id: user.user_id, p_status: status, p_limit: 200 }),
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
    mutationFn: () => callWrite<number>("admin_terminate_user_devices", { p_user_id: user.user_id }),
    onSuccess: (n) => { done(); toast(`${n} device${n === 1 ? "" : "s"} signed out.`, "ok"); }, onError: fail,
  });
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
    const ok = await confirm({
      title: `Sign ${user.full_name} out everywhere?`,
      body: "Every device this person is signed in on will be signed out right away.",
      confirmLabel: "Sign out everywhere", variant: "danger",
    });
    if (ok) endUser.mutate();
  };

  const rows = q.data ?? [];
  return (
    <div className="border-t border-mist/70 bg-paper/50 px-3 py-3 sm:px-4">
      {q.isLoading ? (
        <p className="py-4 text-center text-[13px] text-soft">{t("Loading…")}</p>
      ) : q.isError ? (
        <p className="py-4 text-center text-[13px] text-rust-700 dark:text-ember-300">{errText(q.error)}</p>
      ) : rows.length === 0 ? (
        <p className="py-4 text-center text-[13px] text-soft">{t("No devices to show.")}</p>
      ) : (
        <>
          {canManage && user.active_count > 1 && (
            <div className="mb-2 flex justify-end">
              <Btn size="sm" variant="dangerSoft" busy={endUser.isPending} disabled={busy} onClick={() => void askEndUser()}>
                <ShieldAlert className="h-3.5 w-3.5" /> Sign out everywhere
              </Btn>
            </div>
          )}
          <div className="overflow-hidden rounded-lg border border-mist bg-card">
            {rows.map((d) => {
              const info = describe(d, lang);
              return (
                <div key={d.session_id} className="flex flex-wrap items-center gap-3 border-b border-mist/70 p-3 last:border-0">
                  <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${d.active ? "bg-pine-100 text-pine-700 dark:text-mint-200" : "bg-paper text-soft"}`}><DeviceIcon type={d.device_type} className="h-5 w-5" /></span>
                  <div className="min-w-0 flex-1 basis-48">
                    <p className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-bold text-ink">
                      <span className="truncate">{d.device_name}</span>
                      {d.is_current && <Chip tone="pine">{t("This device")}</Chip>}
                      {!d.active && <Chip tone="gray">{t("Ended")}</Chip>}
                    </p>
                    <p className="truncate text-[12px] text-soft">{info.app || "—"}</p>
                    <p className="truncate text-[12px] text-soft">
                      {info.where ? `${info.where} · ` : ""}
                      {d.active ? ago(d.last_active_at) : `${t("Last active")} ${ago(d.last_active_at)}`}
                      {!d.active && d.terminated_by_name ? ` · ${t("ended by")} ${d.terminated_by_name}` : ""}
                    </p>
                  </div>
                  {canManage && !d.is_current && (
                    <div className="flex shrink-0 gap-1.5">
                      {d.active && <Btn size="sm" variant="dangerSoft" disabled={busy} onClick={() => void askEnd(d)}><LogOut className="h-3.5 w-3.5" /> Sign out</Btn>}
                      <Btn size="sm" variant="soft" disabled={busy} onClick={() => void askRemove(d)}><Trash2 className="h-3.5 w-3.5" /> Remove</Btn>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
