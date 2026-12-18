// The glasses side with a fake session and a fake server. Run: bun test (in this folder).
import { afterEach, beforeEach, expect, mock, test } from "bun:test";

type Handler = (session: unknown) => Promise<void>;
let start: Handler;
mock.module("@mentra/miniapp/background", () => ({ registerMiniapp: (h: Handler) => { start = h; } }));
await import("./index");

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
let streamStops: string[];
let streamStatus: (s: Record<string, unknown>) => void;
const realFetch = globalThis.fetch;
const READY = { json: { status: "ready", label: "Desk 1", event_name: "DataHacks 2027" } };

beforeEach(() => {
  calls = [];
  said = [];
  lights = [];
  sent = [];
  stored = new Map();
  ui = {};
  photoOptions = [];
  streamStarts = [];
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
  // Stops the stream and its frame loop, so nothing from this test runs into the next.
  ui.live?.({ on: false });
  globalThis.fetch = realFetch;
});

async function boot(streamOverrides: Record<string, unknown> = {}) {
  await start({
    storage: {
      get: async (k: string) => stored.get(k) ?? null,
      set: async (k: string, v: string) => { stored.set(k, v); },
      delete: async (k: string) => { stored.delete(k); },
    },
    camera: { takePhoto: (o: Record<string, unknown>) => { photoOptions.push(o); return photo(); }, warmUp: async () => {} },
    stream: {
      startStream: async (o: Record<string, unknown>) => {
        streamStarts.push(o);
        const n = streamStarts.length;
        return { streamId: `s${n}`, status: "started", mode: "webrtc", webrtcUrl: `https://play.example.com/whep/s${n}` };
      },
      onStatus: (h: typeof streamStatus) => { streamStatus = h; return () => {}; },
      stop: async (id: string) => { streamStops.push(id); },
      ...streamOverrides,
    },
    onBeforeDisconnect: () => () => {},
    blob: { bytes: async () => null },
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
  expect(streamStarts).toEqual([{ ingest: "whip", video: { width: 1280, height: 720, bitrate: 1_200_000, fps: 15 }, sound: false, captureAudio: false }]);
  expect(lastState().live).toEqual({ status: "starting", url: "https://play.example.com/whep/s1" });
  streamStatus({ streamId: "s1", source: "coordinator", status: "webrtc_ready" });
  expect(lastState().live).toEqual({ status: "live", url: "https://play.example.com/whep/s1" });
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

test("a stream that ends is started again, and Stop on the screen stops it", async () => {
  stored.set("key", KEY);
  await boot();
  await settle();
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

test("a stream that won't start says why on the screen", async () => {
  stored.set("key", KEY);
  await boot({ startStream: () => Promise.reject(Object.assign(new Error("boom"), { code: "NO_NETWORK" })) });
  await settle();
  expect(lastState().live).toEqual({ status: "error", reason: "The live view didn't start (NO_NETWORK). The phone needs mobile data on." });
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
