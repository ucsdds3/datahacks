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
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  said = [];
  lights = [];
  sent = [];
  stored = new Map();
  ui = {};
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
afterEach(() => { globalThis.fetch = realFetch; });

async function boot() {
  await start({
    storage: {
      get: async (k: string) => stored.get(k) ?? null,
      set: async (k: string, v: string) => { stored.set(k, v); },
      delete: async (k: string) => { stored.delete(k); },
    },
    camera: { takePhoto: () => photo(), warmUp: async () => {} },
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
  expect(sent.find(s => s.channel === "note")!.payload).toEqual({ ok: false, text: expect.stringMatching(/aren't connected/) });
  expect(stored.get("key")).toBe(KEY);
});

test("the phone screen pastes a code, checks it and disconnects", async () => {
  await boot();
  await ui.connect({ text: "not a code" });
  expect(sent.at(-1)).toEqual({ channel: "note", payload: { ok: false, text: "That isn't a pairing code." } });
  await ui.connect({ text: ` ${PROD}#${KEY}\n` });
  expect(sent.at(-1)).toEqual({ channel: "note", payload: { ok: true, text: "Connected: Desk 1." } });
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
  expect(sent.at(-1)!.payload.ok).toBe(false);
  expect(calls).toHaveLength(0);
});
