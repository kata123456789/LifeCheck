import { test } from "node:test";
import assert from "node:assert/strict";
import { BlinkDetector, Hold, eyeAspectRatio, yawRatio } from "../public/ts/facesignals.ts";

/** Feed a sequence of [openness, durationMs] segments at a given frame interval. */
function run(d: BlinkDetector, segments: [number, number][], frameMs = 33): string {
  let t = 0;
  for (const [v, dur] of segments) {
    for (let e = 0; e < dur; e += frameMs, t += frameMs) {
      if (d.feed(v, t) === "done") return "done";
    }
  }
  return d.state;
}

test("eyeAspectRatio and yawRatio basics", () => {
  const open = [{ x: 0, y: 0 }, { x: 1, y: -1.5 }, { x: 2, y: -1.5 }, { x: 3, y: 0 }, { x: 2, y: 1.5 }, { x: 1, y: 1.5 }];
  assert.equal(eyeAspectRatio(open), 1);
  assert.equal(yawRatio({ x: 50, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 }), 0.5);
  assert.equal(yawRatio({ x: 80, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 }), 0.8);
});

test("detects a normal close-then-open", () => {
  assert.equal(run(new BlinkDetector(), [[0.3, 500], [0.1, 300], [0.3, 200]]), "done");
});

test("adapts to narrow / hooded eyes that a fixed 0.2 threshold would miss", () => {
  // Open EAR only 0.19, closed 0.1: never below a fixed 0.2*0.72 cut-off logic.
  assert.equal(run(new BlinkDetector(), [[0.19, 500], [0.1, 300], [0.19, 200]]), "done");
});

test("ignores noise and one-frame glitches", () => {
  const d = new BlinkDetector();
  assert.equal(run(d, [[0.3, 300], [0.28, 100], [0.31, 100], [0.29, 100]]), "open");
  // A single dropped frame at 30 fps (33 ms < 60 ms) is not a blink.
  assert.equal(run(d, [[0.05, 33], [0.3, 200]]), "open");
});

test("a single closed frame counts at low frame rates", () => {
  assert.equal(run(new BlinkDetector(), [[0.3, 600], [0.05, 125], [0.3, 250]], 125), "done");
});

test("closing does not drag the baseline down, and must reopen to finish", () => {
  const d = new BlinkDetector();
  assert.equal(run(d, [[0.3, 400], [0.1, 3000]]), "closed");
  assert.ok(d.baseline! > 0.25);
  assert.equal(d.feed(0.3, 3500), "done");
});

test("rearm keeps the baseline but drops an earlier closure", () => {
  const d = new BlinkDetector();
  assert.equal(run(d, [[0.3, 400], [0.1, 300]]), "closed");
  d.rearm();
  assert.equal(d.state, "open");
  assert.equal(d.feed(0.3, 1000), "open"); // reopening alone doesn't count
  assert.equal(d.feed(0.1, 1100), "closed");
  assert.equal(d.feed(0.3, 1300), "done");
});

test("non-frontal frames do not set the baseline", () => {
  const d = new BlinkDetector();
  for (let t = 0; t < 500; t += 33) d.feed(0.3, t, false);
  assert.equal(d.state, "warming");
});

test("absolute threshold catches closure for blendshape-style signals", () => {
  // Openness = 1 - eyeBlink score; droopy lids give a low open level.
  const d = new BlinkDetector({ absClosed: 0.45 });
  assert.equal(run(d, [[0.6, 400], [0.4, 200], [0.62, 200]]), "done");
});

test("Hold requires the condition to persist", () => {
  const h = new Hold(300);
  assert.equal(h.update(true, 0), false);
  assert.equal(h.update(true, 200), false);
  assert.equal(h.update(false, 250), false);
  assert.equal(h.update(true, 300), false);
  assert.equal(h.update(true, 600), true);
});
