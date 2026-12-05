// Where a pensioner can go in person. One list, used by the "Find an office"
// screen, the help assistant's system prompt, and the
// offline FAQ fallback, so all three always give the same answer. The server
// serves this file to the browser as /shared/places.ts (types stripped).
//
// Sources (checked 2026-12-05):
// - NSSA offices: NSSA's contacts page (nssa.org.zw/contacts) as quoted in search
//   results, plus thedirectory.co.zw listings (about 2019) for street addresses.
//   The NSSA site blocks automated fetches, so the list may be incomplete.
// - Pay-day service points, home visits, diaspora route: NSSA's 2025 life
//   certificate notices (Herald, Bulawayo24, @nssazw on X).
// Coordinates are town centres (about 1–3 km accuracy), used only to sort by
// distance. Directions links search the address, not the coordinates.
import type { Place } from "./types.ts";

export const NSSA_PHONE = "(0242) 706523/5";

export const PLACES: Place[] = [
  // --- NSSA offices -------------------------------------------------------
  { id: "nssa-harare", kind: "nssa_office", name: "NSSA House (Head Office, Harare Region)", town: "Harare", province: "Harare", address: "Cnr Sam Nujoma St & Selous Ave", lat: -17.8252, lng: 31.0447 },
  { id: "nssa-chitungwiza", kind: "nssa_office", name: "NSSA Chitungwiza", town: "Chitungwiza", province: "Harare", lat: -18.0127, lng: 31.0756 },
  { id: "nssa-bulawayo", kind: "nssa_office", name: "NSSA House (Bulawayo Region)", town: "Bulawayo", province: "Bulawayo", address: "Cnr Joshua Nkomo St & Leopold Takawira Ave", lat: -20.1530, lng: 28.5850 },
  { id: "nssa-gweru", kind: "nssa_office", name: "NSSA Gweru Region", town: "Gweru", province: "Midlands", address: "Compensation House, 45 5th Street", lat: -19.4560, lng: 29.8130 },
  { id: "nssa-kwekwe", kind: "nssa_office", name: "NSSA Kwekwe", town: "Kwekwe", province: "Midlands", lat: -18.9281, lng: 29.8149 },
  { id: "nssa-gokwe", kind: "nssa_office", name: "NSSA Gokwe", town: "Gokwe", province: "Midlands", lat: -18.2048, lng: 28.9349 },
  { id: "nssa-zvishavane", kind: "nssa_office", name: "NSSA Zvishavane", town: "Zvishavane", province: "Midlands", lat: -20.3267, lng: 30.0665 },
  { id: "nssa-masvingo", kind: "nssa_office", name: "NSSA Masvingo Region", town: "Masvingo", province: "Masvingo", address: "Compensation House, Robertson Street", lat: -20.0744, lng: 30.8328 },
  { id: "nssa-mutare", kind: "nssa_office", name: "NSSA Mutare Region", town: "Mutare", province: "Manicaland", address: "Cnr Aerodrome Rd & 3rd Street", lat: -18.9707, lng: 32.6709 },
  { id: "nssa-chipinge", kind: "nssa_office", name: "NSSA Chipinge", town: "Chipinge", province: "Manicaland", address: "81 Moodie Street", lat: -20.1883, lng: 32.6236 },
  { id: "nssa-kadoma", kind: "nssa_office", name: "NSSA Kadoma", town: "Kadoma", province: "Mashonaland West", address: "21 Mashonganyika Road", lat: -18.3333, lng: 29.9167 },
  { id: "nssa-kariba", kind: "nssa_office", name: "NSSA Kariba", town: "Kariba", province: "Mashonaland West", address: "Zambezi Valley Hotel Complex, 643 Nyamhunga Drive", lat: -16.5167, lng: 28.8000 },
  { id: "nssa-karoi", kind: "nssa_office", name: "NSSA Karoi", town: "Karoi", province: "Mashonaland West", lat: -16.8099, lng: 29.6925 },
  { id: "nssa-chivhu", kind: "nssa_office", name: "NSSA Chivhu", town: "Chivhu", province: "Mashonaland East", lat: -19.0211, lng: 30.8922 },
  { id: "nssa-murehwa", kind: "nssa_office", name: "NSSA Murehwa", town: "Murehwa", province: "Mashonaland East", lat: -17.6431, lng: 31.7847 },
  { id: "nssa-vicfalls", kind: "nssa_office", name: "NSSA Victoria Falls", town: "Victoria Falls", province: "Matabeleland North", address: "Adam Stander Drive", lat: -17.9318, lng: 25.8307 },
  { id: "nssa-gwanda", kind: "nssa_office", name: "NSSA Gwanda", town: "Gwanda", province: "Matabeleland South", lat: -20.9333, lng: 29.0000 },

  // --- LifeCheck partner bank branches (DEMO: the same mock branches as data.ts) ---
  { id: "pb-harare", kind: "partner_branch", name: "Harare First St Branch", town: "Harare", province: "Harare", lat: -17.8292, lng: 31.0522, demo: true },
  { id: "pb-bulawayo", kind: "partner_branch", name: "Bulawayo Main St Branch", town: "Bulawayo", province: "Bulawayo", lat: -20.1539, lng: 28.5868, demo: true },
  { id: "pb-mutare", kind: "partner_branch", name: "Mutare Herbert Chitepo Branch", town: "Mutare", province: "Manicaland", lat: -18.9720, lng: 32.6690, demo: true },
  { id: "pb-masvingo", kind: "partner_branch", name: "Masvingo Robertson St Branch", town: "Masvingo", province: "Masvingo", lat: -20.0730, lng: 30.8310, demo: true },
  { id: "pb-gweru", kind: "partner_branch", name: "Gweru Main St Branch", town: "Gweru", province: "Midlands", lat: -19.4540, lng: 29.8160, demo: true },
];

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Places sorted nearest-first from a point (ties keep list order). */
export function nearest(from: { lat: number; lng: number }, places: Place[] = PLACES): (Place & { km: number })[] {
  return places.map((p) => ({ ...p, km: distanceKm(from, p) })).sort((a, b) => a.km - b.km);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

// Shona and Ndebele attach a locative prefix to place names: "kuGweru",
// "muHarare", "eGwanda", "eBulawayo", "kwaMutare".
const LOCATIVE = "(?:ku|ko|kwa|mu|e|se|ka)?";

/** Places whose town or province is named in free text (e.g. a help-chat message). */
export function placesNamedIn(text: string, places: Place[] = PLACES): Place[] {
  const t = ` ${text.toLowerCase().replace(/[^a-z]+/g, " ")} `;
  const hit = (name: string) =>
    new RegExp(` ${LOCATIVE}${name.toLowerCase().replace(/[^a-z]+/g, " ").trim()} `).test(t);
  const byTown = places.filter((p) => hit(p.town));
  return byTown.length ? byTown : places.filter((p) => hit(p.province));
}

/** Search box filter: town, province or name contains the query. */
export function matchesQuery(p: Place, q: string): boolean {
  const n = norm(q);
  return !n || [p.town, p.province, p.name].some((f) => norm(f).includes(n));
}

/** One line per office for the assistant's system prompt. */
export function placesForPrompt(): string {
  return PLACES.map((p) => `- ${p.kind === "nssa_office" ? "NSSA office" : "Partner bank branch (demo)"}: ${p.name}, ${p.town} (${p.province})${p.address ? ` — ${p.address}` : " — street address not confirmed"}`).join("\n");
}
