// Mock registry data for the demo, shared by the web app and the server (the
// USSD channel). In production this would come from the pension fund's
// beneficiary database via an authenticated API. The server serves this file
// to the browser as /shared/registry.ts (types stripped).
import type { Agent, Pensioner, StatusCode } from "./types.ts";

/** The built-in demo registry. Never changed at run time (seeding and fallbacks use it). */
export const DEMO_PENSIONERS: readonly Pensioner[] = [
  {
    id: "63-123456-A-42",
    pensionNo: "NP-100234",
    name: "Tendai Moyo",
    dob: "1951-03-14",
    district: "Harare",
    phone: "+263 77 123 4567",
    payPoint: "Harare First St Branch",
    lastVerified: "2025-11-20",
  },
  {
    id: "08-765432-K-18",
    pensionNo: "NP-100871",
    name: "Grace Ncube",
    dob: "1948-07-02",
    district: "Bulawayo",
    phone: "+263 71 234 5678",
    payPoint: "Bulawayo Main St Branch",
    lastVerified: "2025-09-03", // overdue -> payments suspended
  },
  {
    id: "75-246810-Z-07",
    pensionNo: "NP-101552",
    name: "Joseph Chikomba",
    dob: "1956-11-25",
    district: "Mutare",
    phone: "+263 78 345 6789",
    payPoint: "Mutare Herbert Chitepo Branch",
    lastVerified: "2026-02-11",
  },
  {
    id: "29-135790-M-63",
    pensionNo: "NP-102019",
    name: "Ruth Mutasa",
    dob: "1944-01-30",
    district: "Masvingo",
    phone: "+263 77 456 7890",
    payPoint: "Masvingo Robertson St Branch",
    lastVerified: "2025-12-01",
  },
  {
    id: "42-112233-D-50",
    pensionNo: "NP-102788",
    name: "Samuel Dube",
    dob: "1953-05-09",
    district: "Gweru",
    phone: "+263 71 567 8901",
    payPoint: "Gweru Main St Branch",
    lastVerified: "2025-10-15", // overdue
  },
];

export const DEMO_AGENTS: readonly Agent[] = [
  { id: "AG-1021", pin: "1234", name: "Rudo Makoni", branch: "Harare First St Branch", lat: -17.8292, lng: 31.0522 },
  { id: "AG-2044", pin: "1234", name: "Themba Sibanda", branch: "Bulawayo Main St Branch", lat: -20.1539, lng: 28.5868 },
  { id: "FA-3007", pin: "1234", name: "Nyasha Gumbo", branch: "Field Agent – Mutare Rural", lat: -18.9707, lng: 32.6709 },
];

/** The live registry: starts as the demo data; refreshed in place from Supabase when it is configured. */
export const PENSIONERS: Pensioner[] = DEMO_PENSIONERS.map((p) => ({ ...p }));
export const AGENTS: Agent[] = DEMO_AGENTS.map((a) => ({ ...a }));

// Proof of life is valid for 12 months; a 60-day grace period follows before
// payments are suspended.
export const VALID_DAYS = 365;
export const GRACE_DAYS = 60;
const DAY = 86400000;

/** Upper-case letters and digits only: "63-123456 A 42" -> "63123456A42". */
export const normKey = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Digits only, so "+263 77 123 4567" and "263771234567" compare equal. */
export const normPhone = (s: string): string => s.replace(/\D/g, "").replace(/^0/, "263");

export function pensionerById(query: string): Pensioner | null {
  const q = normKey(query);
  if (!q) return null;
  return PENSIONERS.find((p) => normKey(p.id) === q || normKey(p.pensionNo) === q) || null;
}

export function pensionerByPhone(phone: string): Pensioner | null {
  const n = normPhone(phone);
  return (n && PENSIONERS.find((p) => normPhone(p.phone) === n)) || null;
}

/** Agent by full ID ("AG-1021") or just its number ("1021", easier on a keypad). */
export function agentById(query: string): Agent | null {
  const q = normKey(query);
  if (!q) return null;
  return AGENTS.find((a) => normKey(a.id) === q || normKey(a.id).replace(/^[A-Z]+/, "") === q) || null;
}

export interface StatusDates {
  code: StatusCode;
  due: Date;
  suspendOn: Date;
}

/** Proof-of-life status from the date of the last verification. */
export function statusFrom(last: Date, now = new Date()): StatusDates {
  const due = new Date(last.getTime() + VALID_DAYS * DAY);
  const suspendOn = new Date(due.getTime() + GRACE_DAYS * DAY);
  let code: StatusCode = "valid";
  if (now > suspendOn) code = "suspended";
  else if (now > due) code = "overdue";
  else if (due.getTime() - now.getTime() < 30 * DAY) code = "due";
  return { code, due, suspendOn };
}
