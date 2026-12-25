// The glasses side with a fake session and a fake server. Run: bun test (in this folder).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";

type Handler = (session: unknown) => Promise<void>;
let start: Handler;
mock.module("@mentra/miniapp/background", () => ({ registerMiniapp: (h: Handler) => { start = h; } }));
const { TIMING, base64, burstSummary } = await import("./index");
TIMING.restartGapMs = 0;
TIMING.relayWifiWaitMs = 200;
TIMING.photoGapMs = 20;

const KEY = "dhg_" + "0123456789abcdef".repeat(4);
const KEY2 = "dhg_" + "fedcba9876543210".repeat(4);
const PROD = "https://yrxjhrrphhbmqejresvy.supabase.co/functions/v1/glasses-checkin";
const STAGING = "https://gpoqlosneoicpzrluilj.supabase.co/functions/v1/glasses-checkin";

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };
let calls: Call[];
let server: (c: Call) => { status?: number; json: unknown } | "offline";
let said: string[];
let lights: string[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- payloads are checked by shape below
let sent: { channel: string; payload: any }[];
let stored: Map<string, string>;
let button: (d: { buttonId: string; pressType: "short" | "long" }) => void;
let ui: Record<string, (p: unknown) => unknown>;
let openUi: () => void;
let photo: () => Promise<unknown>;
let photoOptions: Record<string, unknown>[];
let streamStarts: Record<string, unknown>[];
let fovCalls: Record<string, unknown>[];
let warmUps: Record<string, unknown>[];
let fov: (r: Record<string, unknown>) => Promise<unknown>;
let order: string[];
let streamStops: string[];
let streamStatus: (s: Record<string, unknown>) => void;
let wifiChange: ((d: Record<string, unknown>) => void) | null;
let openCamera: (o: Record<string, unknown>) => unknown;
let opens: Record<string, unknown>[];
let blobBytes: (key: string) => Promise<Uint8Array | null>;
const realFetch = globalThis.fetch;
const READY = { json: { status: "ready", label: "Desk 1", event_name: "DataHacks 2027" } };

beforeEach(() => {
  wifiChange = null;
  opens = [];
  openCamera = () => { throw new Error("camera.open not set up"); };
  blobBytes = async () => null;
  calls = [];
  said = [];
  lights = [];
  sent = [];
  stored = new Map();
  ui = {};
  photoOptions = [];
  streamStarts = [];
  fovCalls = [];
  warmUps = [];
  fov = async r => ({ requestId: "f1", fov: (r.fov as number) ?? ({ wide: 118, standard: 102, narrow: 82 } as Record<string, number>)[r.preset as string], roiPosition: "center", timestamp: 0 });
  order = [];
  streamStops = [];
  photo = async () => ({ requestId: "r1", photoUrl: "https://photos.example.com/p1.jpg", mimeType: "image/jpeg", size: 3 });
  server = () => ({ json: { status: "ready", label: "Desk 1", event_name: "DataHacks 2027" } });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "https://photos.example.com/p1.jpg") return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body };
    calls.push(c);
    const a = server(c);
    if (a === "offline") throw new TypeError("Network request failed");
    return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
  }) as typeof fetch;
});
afterEach(() => {
  // Stops the stream and its frame loop, and photos mode, so nothing from this test runs into the next.
  ui.live?.({ on: false });
  ui.disconnect?.({});
  globalThis.fetch = realFetch;
});

async function boot(streamOverrides: Record<string, unknown> = {}) {
  await start({
    storage: {
      get: async (k: string) => stored.get(k) ?? null,
      set: async (k: string, v: string) => { stored.set(k, v); },
      delete: async (k: string) => { stored.delete(k); },
    },
    camera: {
      takePhoto: (o: Record<string, unknown>) => { photoOptions.push(o); return photo(); },
      warmUp: async (o: Record<string, unknown>) => { warmUps.push(o); return { release: async () => {} }; },
      setFov: (r: Record<string, unknown>) => { fovCalls.push(r); order.push("fov"); return fov(r); },
      open: (o: Record<string, unknown>) => { opens.push(o); order.push("open"); return openCamera(o); },
    },
    stream: {
      startStream: async (o: Record<string, unknown>) => {
        streamStarts.push(o);
        order.push("stream");
        const n = streamStarts.length;
        return { streamId: `s${n}`, status: "started", mode: "webrtc", webrtcUrl: `https://play.example.com/whep/s${n}` };
      },
      onStatus: (h: typeof streamStatus) => { streamStatus = h; return () => {}; },
      stop: async (id: string) => { streamStops.push(id); },
      ...streamOverrides,
    },
    glasses: {
      onWifi: (h: typeof wifiChange) => { wifiChange = h; return () => {}; },
      requestWifiSetup: async () => {},
    },
    onBeforeDisconnect: () => () => {},
    blob: { bytes: (k: string) => blobBytes(k) },
    speaker: { speak: async (t: string) => { said.push(t); } },
    led: { solid: async (c: string) => { lights.push(c); }, blink: async (c: string) => { lights.push(c); } },
    input: { onButtonPress: (h: typeof button) => { button = h; } },
    ui: {
      onOpen: (h: () => void) => { openUi = h; },
      on: (ch: string, h: (p: unknown) => unknown) => { ui[ch] = h; },
      send: (channel: string, payload: unknown) => { sent.push({ channel, payload: structuredClone(payload) }); },
    },
  });
}
const settle = () => new Promise(r => setTimeout(r, 5));
const lastState = () => sent.filter(s => s.channel === "state").at(-1)!.payload;
const lastNote = () => sent.filter(s => s.channel === "note").at(-1)!.payload;
const posts = () => calls.filter(c => c.method === "POST");
async function until(ok: () => boolean, ms = 3_000) {
  for (const end = Date.now() + ms; !ok() && Date.now() < end;) await settle();
}
async function press(type: "short" | "long" = "short") {
  button({ buttonId: "main", pressType: type });
  for (let i = 0; i < 20 && lastState().busy; i++) await settle();
  await settle();
}

test("without a key it's not connected and asks nothing", async () => {
  await boot();
  await settle();
  expect(lastState().connection).toEqual({ status: "none" });
  expect(calls).toHaveLength(0);
});

test("looking at a pairing code connects, and keeps the key", async () => {
  await boot();
  server = c => c.method === "POST"
    ? { json: { status: "pair", url: STAGING, key: KEY } }
    : { json: { status: "ready", label: "Desk 1", event_name: "DataHacks 2027" } };
  await press();
  expect(calls[0]).toMatchObject({ url: PROD, method: "POST" });
  expect(calls[0].headers["x-glasses-key"]).toBeUndefined();
  expect(calls[1]).toMatchObject({ url: STAGING, method: "GET", headers: { "x-glasses-key": KEY } });
  expect(said).toEqual(["Connected: Desk 1."]);
  expect(lights).toEqual(["green"]);
  expect(stored.get("key")).toBe(KEY);
  expect(stored.get("url")).toBe(STAGING);
  expect(lastState().connection).toEqual({ status: "ready", label: "Desk 1", event_name: "DataHacks 2027" });
});

test("a scan sends the photo with the key and says who it was", async () => {
  stored.set("key", KEY);
  await boot();
  server = c => c.method === "POST"
    ? { json: { status: "ok", name: "Ana Test", roles: ["hacker"], waiver_signed_at: "2027-01-10T18:00:00Z", is_18_plus_on_event_day: true } }
    : { json: { status: "ready", label: "Desk 1", event_name: "DataHacks 2027" } };
  await press();
  const post = calls.find(c => c.method === "POST")!;
  expect(post.url).toBe(PROD);
  expect(post.headers).toMatchObject({ "content-type": "image/jpeg", "x-glasses-key": KEY });
  expect(post.headers["x-scan-id"]).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  expect(Array.from(new Uint8Array(post.body as ArrayBuffer))).toEqual([0xff, 0xd8, 0xff]);
  expect(said).toEqual(["Checked in: Ana Test."]);
  expect(lights).toEqual(["green"]);
  expect(JSON.parse(stored.get("scans")!)[0]).toMatchObject({ say: "Checked in: Ana Test.", light: "green" });

  await press("long");
  expect(said).toEqual(["Checked in: Ana Test.", "Checked in: Ana Test."]);
});

test("a darker exposure takes button photos that many stops under the camera's metering, and is kept", async () => {
  stored.set("key", KEY);
  await boot();
  server = c => c.method === "POST" ? { json: { status: "no_code" } } : READY;
  await press();
  expect(photoOptions[0]).not.toHaveProperty("aeExposureDivisor");
  const starts = streamStarts.length;
  await ui["set-exposure"]({ exposure: 2 });
  expect(stored.get("exposure")).toBe("2");
  expect(lastState().exposure).toBe(2);
  expect(lastState().trail[0]).toContain("Photos 2 stops darker");
  await press();
  expect(photoOptions.at(-1)).toMatchObject({ mode: "text", aeExposureDivisor: 4 });
  await ui["set-exposure"]({ exposure: "fast" });
  expect(lastState().trail[0]).toContain("1/500 s");
  await press();
  expect(photoOptions.at(-1)).toMatchObject({ mode: "text", exposureTimeNs: 2_000_000, iso: 200 });
  expect(photoOptions.at(-1)).not.toHaveProperty("aeExposureDivisor");
  await ui["set-exposure"]({ exposure: 0 });
  await press();
  expect(photoOptions.at(-1)).not.toHaveProperty("aeExposureDivisor");
  expect(photoOptions.at(-1)).not.toHaveProperty("exposureTimeNs");
  // Nothing to restart: the live view's exposure doesn't change.
  expect(streamStarts).toHaveLength(starts);
});

test("a lost answer is sent again with the same scan id", async () => {
  stored.set("key", KEY);
  await boot();
  let posts = 0;
  server = c => c.method !== "POST" ? { json: { status: "ready", label: "Desk 1" } }
    : ++posts === 1 ? "offline" : { json: { status: "dupe", name: "Ana Test", checked_in_by_name: "Evan" } };
  await press();
  const ids = calls.filter(c => c.method === "POST").map(c => c.headers["x-scan-id"]);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  expect(said).toEqual(["Already checked in: Ana Test, by Evan."]);
  expect(lights).toEqual(["orange"]);
});

test("no connection and no photo are said out loud", async () => {
  stored.set("key", KEY);
  await boot();
  server = () => "offline";
  await press();
  expect(said).toEqual(["No connection. Try again."]);
  photo = async () => { throw new Error("camera_busy"); };
  await press();
  expect(said.at(-1)).toBe("The camera didn't take a photo. Try again.");
  expect(lights).toEqual(["red", "red"]);
});

test("a code that doesn't work leaves the working key alone", async () => {
  stored.set("key", KEY);
  await boot();
  server = c => c.headers["x-glasses-key"] === KEY ? { json: { status: "ready", label: "Desk 1" } } : { status: 401, json: { status: "bad_key" } };
  await ui.connect({ text: `${PROD}#${KEY2}` });
  expect(lastNote()).toEqual({ ok: false, text: expect.stringMatching(/aren't connected/) });
  expect(stored.get("key")).toBe(KEY);
});

test("the phone screen pastes a code, checks it and disconnects", async () => {
  await boot();
  await ui.connect({ text: "not a code" });
  expect(lastNote()).toEqual({ ok: false, text: "That isn't a pairing code." });
  await ui.connect({ text: ` ${PROD}#${KEY}\n` });
  expect(lastNote()).toEqual({ ok: true, text: "Connected: Desk 1." });
  // The same code again (it stays in the live view) changes nothing.
  await ui.connect({ text: `${PROD}#${KEY}` });
  expect(sent.filter(s => s.channel === "result")).toHaveLength(1);
  expect(stored.get("key")).toBe(KEY);

  await ui["set-size"]({ size: "high" });
  expect(stored.get("size")).toBe("high");
  openUi();
  await settle();
  expect(lastState()).toMatchObject({ size: "high", connection: { status: "ready" } });

  await ui.disconnect({});
  expect(stored.has("key")).toBe(false);
  expect(lastState().connection).toEqual({ status: "none" });
});

test("a pairing code for another site is not taken", async () => {
  await boot();
  await ui.connect({ text: `https://evil.example.com/functions/v1/glasses-checkin#${KEY}` });
  expect(lastNote().ok).toBe(false);
  expect(calls).toHaveLength(0);
});

test("paired glasses start a WHIP stream, and the screen gets its address", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  // High quality by default: 1080p, for sharper codes.
  expect(streamStarts).toEqual([{ ingest: "whip", video: { width: 1920, height: 1080, bitrate: 2_500_000, initialBitrateBps: 1_500_000, minBitrateBps: 600_000, fps: 10 }, sound: false, captureAudio: false }]);
  expect(lastState().live).toEqual({ status: "starting", url: "https://play.example.com/whep/s1" });
  streamStatus({ streamId: "s1", source: "coordinator", status: "webrtc_ready" });
  expect(lastState().live).toEqual({ status: "live", url: "https://play.example.com/whep/s1" });
});

test("the camera zooms in to 62° before the stream starts, once", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  expect(fovCalls).toEqual([{ fov: 62 }]);
  expect(order).toEqual(["fov", "stream"]);
  expect(lastState().zoom).toBe(3);
  expect(lastState().trail.some(l => l.includes("Camera view 62°"))).toBe(true);
});

test("a picked zoom is kept, and 1× is the lens's full width", async () => {
  stored.set("key", KEY);
  stored.set("zoom", "1");
  await boot();
  await settle();
  expect(fovCalls).toEqual([{ preset: "wide" }]);
  await ui["set-zoom"]({ zoom: 2 });
  expect(stored.get("zoom")).toBe("2");
  expect(lastState().zoom).toBe(2);
});

test("changing zoom while live says so and restarts the live view with the new view", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  expect(streamStarts).toHaveLength(1);
  await ui["set-zoom"]({ zoom: 2 });
  await until(() => lastState().live.url === "https://play.example.com/whep/s2");
  expect(streamStarts).toHaveLength(2);
  expect(streamStops).toEqual(["s1"]);
  expect(fovCalls).toEqual([{ fov: 62 }, { preset: "narrow" }]);
  const trail = lastState().trail.join("\n");
  expect(trail).toContain("Zoom set to 2× (82°). Restarting the live view to use it.");
  expect(trail).toContain("Starting the live view: High (1080p), zoom 2×");
  expect(trail).toContain("Camera view 82°");
});

test("changing quality while live restarts it at the new size; picking the same one does nothing", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  await ui["set-size"]({ size: "high" });
  expect(streamStops).toEqual([]);
  await ui["set-size"]({ size: "medium" });
  await until(() => lastState().live.url === "https://play.example.com/whep/s2");
  expect((streamStarts[1] as { video: { width: number } }).video.width).toBe(1280);
  expect(fovCalls).toHaveLength(1);
  const trail = lastState().trail.join("\n");
  expect(trail).toContain("Quality set to Medium (720p). Restarting the live view to use it.");
  expect(trail).toContain("Camera view already 62°");
});

test("a setting changed with the live view off is logged and waits for the next start", async () => {
  await boot();
  await ui["set-zoom"]({ zoom: 1 });
  expect(streamStarts).toHaveLength(0);
  expect(lastState().trail[0]).toContain("Zoom set to 1× (118°)");
});

test("glasses that won't change their view still stream", async () => {
  stored.set("key", KEY);
  fov = async () => { throw Object.assign(new Error("unsupported"), { code: "NOT_SUPPORTED" }); };
  await boot();
  await settle();
  expect(streamStarts).toHaveLength(1);
  expect(lastState().trail.some(l => l.includes("Camera view not changed: NOT_SUPPORTED"))).toBe(true);
});

test("a laptop relay: the glasses publish straight to it, and the phone plays from it", async () => {
  stored.set("key", KEY);
  stored.set("relay", "192.168.1.50");
  await boot();
  await settle();
  expect(streamStarts).toHaveLength(1);
  expect(streamStarts[0]).toMatchObject({ direct: "http://192.168.1.50:8889/glasses/whip", sound: false, captureAudio: false });
  expect(streamStarts[0]).not.toHaveProperty("ingest");
  // Local Wi-Fi: full 1080p at a high bitrate.
  expect(streamStarts[0]).toMatchObject({ video: { width: 1920, height: 1080, bitrate: 6_000_000, initialBitrateBps: 4_000_000, fps: 10 } });
  expect(lastState().live).toEqual({ status: "starting", url: "http://192.168.1.50:8889/glasses/whep" });
  streamStatus({ streamId: "s1", source: "glasses", status: "streaming" });
  expect(lastState().live).toEqual({ status: "live", url: "http://192.168.1.50:8889/glasses/whep" });
});

test("a relay address with odd characters is dropped; clearing it goes back to the phone", async () => {
  stored.set("key", KEY);
  await boot();
  await ui["set-relay"]({ host: "evil.example.com/x?y" });
  expect(lastState().relay).toBe("");
  expect(stored.has("relay")).toBe(false);
  await ui["set-relay"]({ host: " mac.local:9000 " });
  expect(stored.get("relay")).toBe("mac.local:9000");
  await ui["set-relay"]({ host: "" });
  expect(stored.has("relay")).toBe(false);
});

test("a word like \"on\" isn't taken as a laptop address", async () => {
  stored.set("relay", "on");
  await boot();
  expect(lastState().relay).toBe("");
  await ui["set-relay"]({ host: "on" });
  expect(stored.has("relay")).toBe(false);
  expect(lastState().trail[0]).toContain('"on" isn\'t an address');
});

test("with a laptop relay, the glasses get back on Wi-Fi before they're asked to stream", async () => {
  stored.set("key", KEY);
  stored.set("relay", "192.168.1.50");
  await boot();
  wifiChange!({ connected: false, linkConnected: true, ssid: null });
  await settle();
  // The first start already went out while the Wi-Fi was unknown; a relay change starts again.
  await ui["set-relay"]({ host: "192.168.1.51" });
  await settle();
  const before = streamStarts.length;
  expect(lastState().trail.some((l: string) => l.includes("Waiting for the glasses to join Wi-Fi"))).toBe(true);
  wifiChange!({ connected: true, linkConnected: true, ssid: "Home" });
  await until(() => streamStarts.length === before + 1);
  expect(streamStarts.at(-1)).toMatchObject({ direct: "http://192.168.1.51:8889/glasses/whip" });
});

test("with a laptop relay and glasses that stay off Wi-Fi, it says to connect them", async () => {
  stored.set("key", KEY);
  await boot();
  wifiChange!({ connected: false, linkConnected: true, ssid: null });
  await settle();
  await ui["set-relay"]({ host: "192.168.1.50" });
  await until(() => lastState().live.status === "error");
  expect(lastState().live.reason).toContain("connect them to the same Wi-Fi as the laptop");
});

test("Medium quality streams 720p", async () => {
  stored.set("key", KEY);
  stored.set("size", "medium");
  await boot();
  await settle();
  expect((streamStarts[0] as { video: { width: number; height: number } }).video).toMatchObject({ width: 1280, height: 720 });
});

test("without a key there's no stream", async () => {
  await boot();
  await settle();
  expect(streamStarts).toHaveLength(0);
  expect(lastState().live).toEqual({ status: "off" });
});

test("a code the screen reads is checked in once, as JSON with the key", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  server = c => c.method === "POST"
    ? { json: { status: "ok", code: "DH27-B001", name: "Ana Test", roles: ["mentor", "judge"], waiver_signed_at: null, is_18_plus_on_event_day: true } }
    : READY;
  await ui.code({ code: "dh27-b001" });
  expect(posts()).toHaveLength(1);
  const post = posts()[0];
  expect(post.headers).toMatchObject({ "content-type": "application/json", "x-glasses-key": KEY });
  expect(post.headers["x-scan-id"]).toMatch(/^[A-Za-z0-9-]{8,64}$/);
  expect(JSON.parse(post.body as string)).toEqual({ code: "DH27-B001" });
  expect(said).toEqual(["Checked in: Ana Test, mentor and judge. No waiver."]);
  expect(lights).toEqual(["orange"]);
  const result = sent.find(s => s.channel === "result")!.payload;
  expect(result.card).toMatchObject({ kind: "success", band: "Checked in", role: "both", roleText: "Mentor + Judge", waiver: "missing", age: "ok" });
  expect(lastState().scans[0].card.name).toBe("Ana Test");

  // Still in view: not sent again. Not a check-in code: not sent at all.
  await ui.code({ code: "DH27-B001" });
  await ui.code({ code: "https://example.com/menu" });
  expect(posts()).toHaveLength(1);
  expect(said).toHaveLength(1);
});

test("with no answer from the server, the screen's code is said to have no connection", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  server = c => c.method === "POST" ? "offline" : READY;
  await ui.code({ code: "DH27-H003" });
  expect(posts()).toHaveLength(2);
  expect(said).toEqual(["No connection. Try again."]);
});

test("when the screen isn't reading, the glasses send stream frames themselves, quietly", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  const answers = [{ status: "no_code" }, { status: "ok", code: "DH27-H001", name: "Ben Test", roles: ["hacker"], waiver_signed_at: "2027-01-10T18:00:00Z", is_18_plus_on_event_day: true }];
  server = c => c.method === "POST" ? { json: answers.shift() ?? { status: "no_code" } } : READY;
  streamStatus({ streamId: "s1", source: "coordinator", status: "webrtc_ready" });
  expect(lastState().glassesReading).toBe(true);
  await until(() => said.length > 0);
  expect(posts().length).toBeGreaterThanOrEqual(2);
  expect(posts()[0].headers["content-type"]).toBe("image/jpeg");
  // Stream frames: no shutter sound.
  expect(photoOptions[0]).toMatchObject({ sound: false });
  // "No QR code" frames are quiet; the check-in is said once.
  expect(said).toEqual(["Checked in: Ben Test."]);
  // The screen reading the same pass right after doesn't send it again.
  const before = posts().length;
  await ui.code({ code: "DH27-H001" });
  expect(posts().length).toBe(before);
});

test("while the screen is reading, the glasses don't send frames", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  ui.heartbeat({ reading: true });
  streamStatus({ streamId: "s1", source: "coordinator", status: "webrtc_ready" });
  await new Promise(r => setTimeout(r, 900));
  expect(posts()).toHaveLength(0);
  expect(lastState().glassesReading).toBe(false);
});

test("a stream that played and ends is started again, and Stop on the screen stops it", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  streamStatus({ streamId: "s1", source: "coordinator", status: "webrtc_ready" });
  expect(lastState().live.status).toBe("live");
  streamStatus({ streamId: "s1", source: "coordinator", status: "error" });
  expect(lastState().live).toEqual({ status: "starting" });
  await until(() => streamStarts.length === 2);
  expect(streamStarts).toHaveLength(2);
  // A late status from the old stream is ignored.
  streamStatus({ streamId: "s1", source: "coordinator", status: "error" });
  expect(lastState().live).toEqual({ status: "starting", url: "https://play.example.com/whep/s2" });

  ui.live({ on: false });
  expect(streamStops).toEqual(["s2"]);
  expect(lastState().live).toEqual({ status: "off" });
  ui.live({ on: true });
  await settle();
  expect(streamStarts).toHaveLength(3);
});

test("a stream the glasses stop for low battery isn't started again, and says so", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  streamStatus({ streamId: "s1", source: "coordinator", status: "webrtc_ready" });
  expect(lastState().live.status).toBe("live");
  streamStatus({ streamId: "s1", source: "glasses", status: "error", terminal: true, errorDetails: "Battery too low (14%) - streaming stopped; minimum 15% required" });
  expect(lastState().live).toEqual({ status: "error", reason: "The glasses' battery is at 14%, and they won't stream under 15%. Plug them in (they can stream while charging), then press Try again." });
  await new Promise(r => setTimeout(r, 50));
  expect(streamStarts).toHaveLength(1);
  expect(streamStops).toEqual(["s1"]);
});

test("a stream that won't start says why on the screen", async () => {
  stored.set("key", KEY);
  await boot({ startStream: () => Promise.reject(Object.assign(new Error("boom"), { code: "NO_NETWORK" })) });
  await settle();
  expect(lastState().live).toEqual({ status: "error", reason: "The live view didn't start (NO_NETWORK). Press Try again." });
});

test("a stream that fails before it plays waits for Try again", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  streamStatus({ streamId: "s1", source: "coordinator", status: "error", reason: "ERR_HOTSPOT_JOIN" });
  expect(lastState().live).toEqual({ status: "error", reason: "The iPhone couldn't join the glasses' Wi-Fi. Press Try again, then tap Join." });
  expect(streamStops).toEqual(["s1"]);
  // Reopening the screen doesn't start another stream (that would rebuild the hotspot mid-join).
  openUi();
  await ui.check({});
  await new Promise(r => setTimeout(r, 50));
  expect(streamStarts).toHaveLength(1);
  ui.live({ on: true });
  await settle();
  expect(streamStarts).toHaveLength(2);
  expect(lastState().live).toEqual({ status: "starting", url: "https://play.example.com/whep/s2" });
});

test("a hotspot code from a failed start gets its own message, and nothing retries", async () => {
  stored.set("key", KEY);
  let tries = 0;
  await boot({ startStream: () => { tries++; return Promise.reject(Object.assign(new Error("denied"), { code: "ERR_HOTSPOT_USER_DENIED" })); } });
  await settle();
  expect(lastState().live).toEqual({ status: "error", reason: "The iPhone didn't join the glasses' Wi-Fi. Press Try again, then tap Join." });
  openUi();
  await ui.check({});
  await new Promise(r => setTimeout(r, 50));
  expect(tries).toBe(1);
});

test("a key that stops working stops the stream", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
  server = c => c.method === "POST" ? { status: 401, json: { status: "bad_key" } } : READY;
  await ui.code({ code: "DH27-H004" });
  expect(streamStops).toEqual(["s1"]);
  expect(lastState().live).toEqual({ status: "off" });
  expect(said).toEqual(["These glasses aren't connected. Look at a pairing code from the console."]);
});

test("base64 matches the standard encoding at every padding length", () => {
  for (const s of ["", "f", "fo", "foo", "foob", "fooba", "foobar"]) {
    expect(base64(new TextEncoder().encode(s))).toBe(Buffer.from(s).toString("base64"));
  }
  const bytes = new Uint8Array(1000).map((_, i) => (i * 37) & 255);
  expect(base64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
});

test("a start the glasses refuse for low battery says so", async () => {
  stored.set("key", KEY);
  stored.set("relay", "192.168.1.50");
  await boot({ startStream: () => Promise.reject(Object.assign(new Error("Battery level too low (14%) - minimum 15% required"), { code: "ERR_UNEXPECTED" })) });
  await settle();
  await until(() => lastState().live.status === "error");
  expect(lastState().live).toMatchObject({ status: "error", reason: expect.stringContaining("battery is at 14%") });
});

// ---------- Photos mode ----------

const NO_CODE = (c: Call) => (c.method === "POST" ? { json: { status: "no_code" } } : READY);
const BEN = { status: "ok", code: "DH27-H001", name: "Ben Test", roles: ["hacker"], waiver_signed_at: "2027-01-10T18:00:00Z", is_18_plus_on_event_day: true };
const loopShots = () => photoOptions.filter(o => o.timeoutMs === 8_000);

test("photos mode stops the live view and keeps taking quiet photos with the exposure", async () => {
  stored.set("key", KEY);
  stored.set("exposure", "2");
  await boot();
  server = NO_CODE;
  await settle();
  expect(streamStarts).toHaveLength(1);
  await ui["set-mode"]({ mode: "photos" });
  expect(stored.get("mode")).toBe("photos");
  expect(streamStops).toEqual(["s1"]);
  expect(lastState()).toMatchObject({ scanMode: "photos", photos: "taking", live: { status: "off" } });
  await until(() => loopShots().length >= 3);
  expect(loopShots()[0]).toEqual({ size: "high", mode: "text", sound: false, timeoutMs: 8_000, aeExposureDivisor: 4 });
  // The camera stays warm with the same settings (scan-mode stills take no ZSL).
  expect(warmUps[0]).toEqual({ size: "high", mode: "text", zsl: false });
  expect(warmUps).toHaveLength(1);
  // Each photo is sent and shown on the screen; "No QR code" is quiet.
  expect(posts().length).toBeGreaterThanOrEqual(3);
  expect(sent.filter(m => m.channel === "photo").at(-1)!.payload).toMatchObject({ exposure: 2, from: "loop", src: expect.stringMatching(/^data:image\/jpeg;base64,/) });
  expect(said).toEqual([]);
  // No stream comes back on its own.
  await ui.check({});
  expect(streamStarts).toHaveLength(1);

  // The button takes a photo with the shutter sound and says what it found.
  await press();
  expect(photoOptions.filter(o => o.sound === true)).toEqual([{ size: "high", mode: "text", sound: true, timeoutMs: 20_000, aeExposureDivisor: 4 }]);
  expect(said).toEqual(["No QR code. Try again closer."]);
});

test("a pass in a photo is checked in out loud, and the photos pause for a moment after it", async () => {
  stored.set("key", KEY);
  stored.set("mode", "photos");
  const answers: unknown[] = [{ status: "no_code" }, BEN];
  await boot();
  server = c => (c.method === "POST" ? { json: answers.shift() ?? { status: "no_code" } } : READY);
  await until(() => said.length > 0);
  expect(said).toEqual(["Checked in: Ben Test."]);
  const shots = loopShots().length;
  await new Promise(r => setTimeout(r, 300));
  expect(loopShots().length).toBe(shots);
});

test("opening in photos mode starts no stream; with a 1/500 exposure the photos use it", async () => {
  stored.set("key", KEY);
  stored.set("mode", "photos");
  stored.set("exposure", "fast");
  await boot();
  server = NO_CODE;
  await until(() => loopShots().length >= 1);
  expect(streamStarts).toHaveLength(0);
  expect(loopShots()[0]).toMatchObject({ mode: "text", sound: false, exposureTimeNs: 2_000_000, iso: 200 });
  expect(loopShots()[0]).not.toHaveProperty("aeExposureDivisor");
  // Photos mode sets the camera's view itself.
  expect(fovCalls).toEqual([{ fov: 62 }]);
});

test("photos pause after a quiet spell; the Scan tab or the button starts them again", async () => {
  const idle = TIMING.photoIdleMs;
  TIMING.photoIdleMs = 150;
  try {
    stored.set("key", KEY);
    stored.set("mode", "photos");
    await boot();
    server = NO_CODE;
    await until(() => lastState().photos === "paused");
    expect(lastState().photos).toBe("paused");
    expect(lastState().trail[0]).toContain("photos paused");
    const shots = loopShots().length;
    expect(shots).toBeGreaterThan(0);
    await new Promise(r => setTimeout(r, 100));
    expect(loopShots().length).toBe(shots);

    ui.wake({});
    expect(lastState().photos).toBe("taking");
    await until(() => loopShots().length > shots);
    expect(loopShots().length).toBeGreaterThan(shots);

    await until(() => lastState().photos === "paused");
    button({ buttonId: "main", pressType: "short" });
    expect(lastState().photos).toBe("taking");
  } finally {
    TIMING.photoIdleMs = idle;
  }
});

test("back to the live view: photos stop and the stream starts again, even after Stop", async () => {
  stored.set("key", KEY);
  await boot();
  server = NO_CODE;
  await settle();
  ui.live({ on: false });
  await ui["set-mode"]({ mode: "photos" });
  await until(() => loopShots().length >= 1);
  await ui["set-mode"]({ mode: "live" });
  expect(lastState()).toMatchObject({ scanMode: "live", photos: "off" });
  await until(() => streamStarts.length === 2);
  expect(streamStarts).toHaveLength(2);
  const shots = loopShots().length;
  await new Promise(r => setTimeout(r, 100));
  expect(loopShots().length).toBe(shots);
});

test("photos never overlap: switching modes, zoom and the button each wait for the photo on its way", async () => {
  stored.set("key", KEY);
  stored.set("mode", "photos");
  let inFlight = 0;
  let most = 0;
  photo = async () => {
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise(r => setTimeout(r, 30));
    inFlight--;
    return { requestId: "r1", photoUrl: "https://photos.example.com/p1.jpg", mimeType: "image/jpeg", size: 3 };
  };
  await boot();
  server = NO_CODE;
  await until(() => inFlight === 1);
  await ui["set-mode"]({ mode: "live" });
  await ui["set-mode"]({ mode: "photos" });
  await ui["set-zoom"]({ zoom: 2 });
  await until(() => inFlight === 1);
  await press();
  const shots = loopShots().length;
  // The loop goes on after the button's photo.
  await until(() => loopShots().length >= shots + 2);
  expect(loopShots().length).toBeGreaterThanOrEqual(shots + 2);
  expect(photoOptions.filter(o => o.sound === true)).toHaveLength(1);
  expect(most).toBe(1);
  expect(fovCalls.at(-1)).toEqual({ preset: "narrow" });
});

test("disconnecting stops the photos", async () => {
  stored.set("key", KEY);
  stored.set("mode", "photos");
  await boot();
  server = NO_CODE;
  await until(() => loopShots().length >= 1);
  await ui.disconnect({});
  expect(lastState().photos).toBe("off");
  await settle();
  const shots = loopShots().length;
  await new Promise(r => setTimeout(r, 100));
  expect(loopShots().length).toBe(shots);
});

// ---------- Burst test ----------

/** The start of a 2560x1920 JPEG: enough for jpegSize. */
const JPEG_2560 = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x07, 0x80, 0x0a, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]);

/** A fake camera session: each photo takes `ms`, and photo number `failAt` (or every capture, with `busy`) fails. */
function fakeCamera(o: { ms?: number; failAt?: number; busy?: boolean; onPhoto?: (n: number) => void } = {}) {
  const log = { readies: 0, captures: [] as Record<string, unknown>[], released: 0, closed: 0, unreleased: 0, mostUnreleased: 0 };
  let closed = false;
  openCamera = opened => ({
    ready: async () => {
      log.readies++;
      if (closed) throw new Error("closed");
    },
    capture: async (opts: Record<string, unknown>) => {
      log.captures.push(opts);
      if (o.busy) throw Object.assign(new Error("busy"), { code: "CAMERA_BUSY" });
      const n = log.captures.length;
      log.unreleased++;
      log.mostUnreleased = Math.max(log.mostUnreleased, log.unreleased);
      return {
        photoId: `p${n}`,
        captured: Promise.resolve(),
        // Only a session opened with preview: true gives its photos one.
        ...(opened.preview === true ? { preview: new Promise(r => setTimeout(() => r({ url: "data:image/jpeg;base64,", width: 500, height: 375 }), 1)) } : {}),
        photo: async () => {
          await new Promise(r => setTimeout(r, o.ms ?? 2));
          o.onPhoto?.(n);
          if (n === o.failAt) throw Object.assign(new Error("timeout"), { code: "PHOTO_TIMEOUT" });
          return { requestId: `r${n}`, key: `burst/${n}`, mimeType: "image/jpeg", size: JPEG_2560.length };
        },
        release: async () => {
          log.unreleased--;
          log.released++;
        },
      };
    },
    close: async () => {
      closed = true;
      log.closed++;
    },
  });
  blobBytes = async k => (k.startsWith("burst/") ? JPEG_2560 : null);
  return log;
}
const burstDone = () => until(() => lastState().burst?.status === "done");

test("a burst test's line: count, rate, each photo's time, the camera's pace, size and link", () => {
  const KB = 1024;
  const shots = [
    { askedAt: 0, capturedAt: 100, arrivedAt: 1_000, bytes: 600 * KB, size: "2560x1920" },
    { askedAt: 100, capturedAt: 600, arrivedAt: 2_000, bytes: 600 * KB, size: "2560x1920" },
    { askedAt: 200, capturedAt: 1_100, arrivedAt: 3_000, bytes: 600 * KB, size: "2560x1920" },
  ];
  expect(burstSummary(0, shots, "high")).toBe(
    "3 of 3 photos in 3.0 s: 1.0 a second (1.0 after the first). Each took 1900 ms median, 2800 ms worst. The camera took one every 500 ms. 2560x1920 (Wi-Fi), 600 KB each. No errors.",
  );
  expect(burstSummary(0, [{ askedAt: 0, error: "CAMERA_BUSY" }], "medium", 20)).toBe("0 of 20 photos arrived. 1 failed: CAMERA_BUSY.");
  expect(burstSummary(0, [{ ...shots[0], size: "1600x1200" }], "high")).toContain("1600x1200 (Bluetooth)");
});

test("a burst sets the zoom, opens the camera once, queues every photo, releases each and closes", async () => {
  const log = fakeCamera();
  await boot();
  await settle();
  ui.burst({ count: 5 });
  await burstDone();
  expect(order.indexOf("fov")).toBeLessThan(order.indexOf("open"));
  expect(opens).toEqual([{ size: "high", mode: "text", sound: false, preview: false }]);
  expect(log.captures).toEqual(Array(5).fill({ queue: true }));
  expect(log.readies).toBe(5);
  expect(log.released).toBe(5);
  expect(log.closed).toBe(1);
  const text: string = lastState().burst.text;
  expect(text).toMatch(/^5 of 5 photos in \d+\.\d s: /);
  expect(text).toContain("2560x1920 (Wi-Fi), 0 KB each. No errors.");
  expect(lastState().trail[0]).toContain("Burst test: 5 of 5 photos");
  // The last photo is shown; unpaired, it isn't sent anywhere.
  expect(sent.filter(m => m.channel === "photo").at(-1)!.payload).toMatchObject({ from: "burst", src: expect.stringMatching(/^data:image\/jpeg;base64,/) });
  expect(posts()).toHaveLength(0);
  // A count out of range is held to 1..60.
  const again = fakeCamera();
  ui.burst({ count: 500 });
  await until(() => again.closed === 1);
  expect(again.captures).toHaveLength(60);
});

test("a burst with previews asks for them and times them; the exposure applies to the session", async () => {
  stored.set("exposure", "fast");
  fakeCamera();
  await boot();
  await settle();
  ui.burst({ count: 3, preview: true });
  await burstDone();
  expect(opens).toEqual([{ size: "high", mode: "text", sound: false, preview: true, exposureTimeNs: 2_000_000, iso: 200 }]);
  expect(lastState().burst.text).toMatch(/Previews in \d+ ms \(500x375\)\./);
});

test("a failed photo is counted, every photo is still released, and the camera closes", async () => {
  const log = fakeCamera({ failAt: 2 });
  await boot();
  await settle();
  ui.burst({ count: 4 });
  await burstDone();
  expect(log.released).toBe(4);
  expect(log.closed).toBe(1);
  expect(lastState().burst.text).toMatch(/^3 of 4 photos/);
  expect(lastState().burst.text).toContain("1 failed: PHOTO_TIMEOUT.");

  // A camera that takes none: it gives up after 3 and still closes.
  const none = fakeCamera({ busy: true });
  ui.burst({ count: 20 });
  await until(() => none.closed === 1);
  await burstDone();
  expect(none.captures).toHaveLength(3);
  expect(lastState().burst.text).toBe("0 of 20 photos arrived. 3 failed: CAMERA_BUSY.");
});

test("a burst won't run with the live view on", async () => {
  stored.set("key", KEY);
  fakeCamera();
  await boot();
  await settle();
  expect(streamStarts).toHaveLength(1);
  ui.burst({ count: 3 });
  await settle();
  expect(opens).toHaveLength(0);
  expect(lastState().trail[0]).toContain("The burst test needs the live view off.");
  expect(lastState().burst).toEqual({ status: "idle" });
});

test("photos mode and the button wait during a burst; the last photo is sent and the loop goes on", async () => {
  stored.set("key", KEY);
  stored.set("mode", "photos");
  const loopAt: number[] = [];
  const log = fakeCamera({ ms: 15, onPhoto: () => loopAt.push(loopShots().length) });
  await boot();
  server = NO_CODE;
  await until(() => loopShots().length >= 1);
  ui.burst({ count: 4 });
  await until(() => lastState().burst?.status === "running" && log.captures.length > 0);
  button({ buttonId: "main", pressType: "short" });
  const postsBefore = posts().length;
  await burstDone();
  expect(log.closed).toBe(1);
  expect(log.released).toBe(4);
  // No photos-mode photo between the burst's photos, and no button photo.
  expect(new Set(loopAt).size).toBe(1);
  expect(photoOptions.filter(o => o.sound === true)).toHaveLength(0);
  // The last burst photo is sent like a photos-mode photo.
  await until(() => posts().length > postsBefore);
  expect(posts().length).toBeGreaterThan(postsBefore);
  const shots = loopShots().length;
  await until(() => loopShots().length > shots);
  expect(loopShots().length).toBeGreaterThan(shots);
  expect(lastState().photos).toBe("taking");
});
