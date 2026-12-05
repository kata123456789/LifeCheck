// Mock registry data for the demo. In production this would come from the
// pension fund's beneficiary database via an authenticated API.
import type { Agent, Pensioner } from "./types.ts";

export const PENSIONERS: Pensioner[] = [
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

export const AGENTS: Agent[] = [
  { id: "AG-1021", pin: "1234", name: "Rudo Makoni", branch: "Harare First St Branch", lat: -17.8292, lng: 31.0522 },
  { id: "AG-2044", pin: "1234", name: "Themba Sibanda", branch: "Bulawayo Main St Branch", lat: -20.1539, lng: 28.5868 },
  { id: "FA-3007", pin: "1234", name: "Nyasha Gumbo", branch: "Field Agent – Mutare Rural", lat: -18.9707, lng: 32.6709 },
];

// Proof of life is valid for 12 months; a 60-day grace period follows before
// payments are suspended.
export const VALID_DAYS = 365;
export const GRACE_DAYS = 60;
