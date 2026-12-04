// Browser-side client for the LifeCheck server's CAIMEx-backed endpoints.
// Never talks to CAIMEx directly — the API key lives on the server.

async function call(method, path, body, timeoutMs = 45000) {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Wraps a call so the UI always gets an object back (server down -> offline marker).
const safe = (fn) => async (...args) => {
  try { return await fn(...args); }
  catch (e) { return { offline: true, error: e.message, ai: { source: "offline" } }; }
};

export const health = safe(() => call("GET", "/api/health", null, 12000));
export const aiLog = safe(() => call("GET", "/api/ai-log", null, 8000));
export const idCheck = safe((image, record, demo = false) => call("POST", "/api/id-check", { image, record, demo }, 45000));
export const risk = safe((ctx) => call("POST", "/api/risk", ctx));
export const assist = safe((messages, lang, context) => call("POST", "/api/assist", { messages, lang, context }));
export const sms = safe((facts, lang, kind = "confirmed") => call("POST", "/api/sms", { facts, lang, kind }));

/** Resize an image file/canvas to a JPEG data URL (keeps uploads small on 3G). */
export async function toJpeg(src, maxW = 1280, quality = 0.85) {
  const img = src instanceof HTMLCanvasElement ? src : await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("Could not read image"));
    i.src = typeof src === "string" ? src : URL.createObjectURL(src);
  });
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const scale = Math.min(1, maxW / w);
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", quality);
}

/** Draws a clearly-labelled specimen card for demos (not a real ID design). */
export function demoIdCard(person) {
  const c = document.createElement("canvas");
  c.width = 1000; c.height = 630;
  const g = c.getContext("2d");
  g.fillStyle = "#f4f1e6"; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#1d4d3b"; g.fillRect(0, 0, c.width, 110);
  g.fillStyle = "#fff"; g.font = "bold 40px sans-serif";
  g.fillText("DEMO IDENTITY CARD", 40, 62);
  g.font = "22px sans-serif";
  g.fillText("SPECIMEN — NOT A GOVERNMENT DOCUMENT", 40, 95);
  // photo placeholder
  g.fillStyle = "#c9c4b3"; g.fillRect(40, 150, 230, 290);
  g.fillStyle = "#a49e8a"; g.beginPath(); g.arc(155, 250, 60, 0, Math.PI * 2); g.fill();
  g.fillRect(75, 330, 160, 110);
  const [first, ...rest] = person.name.split(" ");
  const surname = rest.join(" ") || first;
  const [y, m, d] = person.dob.split("-");
  const rows = [
    ["ID NUMBER", person.id.replace(/-/g, " ").replace(/^(\d\d) (\d+) ([A-Z]) (\d\d)$/, "$1-$2 $3 $4")],
    ["SURNAME", surname.toUpperCase()],
    ["FIRST NAME(S)", first.toUpperCase()],
    ["DATE OF BIRTH", `${d}/${m}/${y}`],
    ["PLACE OF ISSUE", (person.district || "").toUpperCase()],
  ];
  rows.forEach(([k, v], i) => {
    const yy = 175 + i * 82;
    g.fillStyle = "#5b5a52"; g.font = "20px sans-serif"; g.fillText(k, 310, yy);
    g.fillStyle = "#111"; g.font = "bold 36px monospace"; g.fillText(v, 310, yy + 40);
  });
  g.save(); g.translate(520, 470); g.rotate(-0.25);
  g.fillStyle = "rgba(200,30,30,0.18)"; g.font = "bold 120px sans-serif"; g.fillText("SPECIMEN", -300, 40);
  g.restore();
  return c;
}
