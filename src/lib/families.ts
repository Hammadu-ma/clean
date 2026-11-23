import type { DB, Student, User } from "../types";

/* A "family" is every student who shares the same guardian (matched on phone
 * number, falling back to guardian name). It exists whether or not the
 * guardian has a login; a login is linked to the family through its children. */
export type Family = {
  key: string;
  name: string;
  relation: string;
  phone: string;
  address: string;
  mother: string;
  children: Student[];
  account?: User;
};

export const onlyDigits = (s?: string | null) => (s ?? "").replace(/\D/g, "");
export const phoneKey = (s?: string | null) => {
  const d = onlyDigits(s);
  return d.length >= 7 ? d.slice(-9) : "";
};
export const familyKeyOf = (g: { father?: string | null; phone?: string | null }) => {
  const p = phoneKey(g.phone);
  return p ? `p${p}` : `n${(g.father ?? "").trim().toLowerCase().replace(/\s+/g, "-")}`;
};

export function buildFamilies(db: DB): Family[] {
  const map = new Map<string, Family>();
  for (const st of db.students) {
    const g = st.guardian;
    const hasName = !!g.father?.trim();
    const key = !hasName && !phoneKey(g.phone) ? `s${st.id}` : familyKeyOf(g);
    let f = map.get(key);
    if (!f) {
      f = {
        key,
        name: g.father?.trim() || "Guardian not recorded",
        relation: g.relation || "",
        phone: g.phone ?? "",
        address: g.address ?? "",
        mother: g.mother ?? "",
        children: [],
      };
      map.set(key, f);
    }
    f.children.push(st);
    if (!f.address && g.address) f.address = g.address;
    if (!f.mother && g.mother) f.mother = g.mother;
  }

  const accounts = db.users.filter((u) => u.role === "guardian");
  const byChild = new Map<string, User>();
  const byPhone = new Map<string, User>();
  for (const u of accounts) {
    for (const c of u.childrenIds ?? []) byChild.set(c, u);
    const p = phoneKey(u.phone);
    if (p) byPhone.set(p, u);
  }
  const used = new Set<string>();
  for (const f of map.values()) {
    const u = f.children.map((c) => byChild.get(c.id)).find(Boolean) ?? byPhone.get(phoneKey(f.phone));
    if (u) {
      f.account = u;
      used.add(u.id);
    }
  }
  // Guardian logins that aren't linked to any student record still appear.
  for (const u of accounts) {
    if (used.has(u.id)) continue;
    map.set(`u${u.id}`, {
      key: `u${u.id}`, name: u.name, relation: "", phone: u.phone ?? "", address: "", mother: "", children: [], account: u,
    });
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

