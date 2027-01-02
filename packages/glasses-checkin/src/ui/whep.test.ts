// WHEP playback with a fake peer connection and a fake server. Run: bun test (in this folder).
import { expect, test } from "bun:test";
import { WhepError, iceGathered, playWhep } from "./whep";

const URL_ = "https://customer-example.cloudflarestream.com/abc123/webRTC/play";

class FakePeer extends EventTarget {
  transceivers: [string, RTCRtpTransceiverInit | undefined][] = [];
  iceGatheringState: RTCIceGatheringState = "new";
  connectionState: RTCPeerConnectionState = "new";
  localDescription: { type: string; sdp: string } | null = null;
  remote: RTCSessionDescriptionInit | null = null;
  closed = false;
  addTransceiver(kind: string, init?: RTCRtpTransceiverInit) {
    this.transceivers.push([kind, init]);
  }
  async createOffer() {
    return { type: "offer", sdp: "v=0 offer" };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
    this.iceGatheringState = "gathering";
    // Candidates arrive a moment later.
    setTimeout(() => {
      this.localDescription = { ...d, sdp: d.sdp + " +candidates" };
      this.iceGatheringState = "complete";
      this.dispatchEvent(new Event("icegatheringstatechange"));
    }, 5);
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) {
    this.remote = d;
  }
  close() {
    this.closed = true;
  }
}

type Call = { url: string; method: string; type?: string; body?: unknown };
function server(answer: { status: number; body?: string; location?: string }) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", type: (init.headers as Record<string, string> | undefined)?.["content-type"], body: init.body });
    if (init.method === "DELETE") return new Response(null, { status: 200 });
    return new Response(answer.body ?? "", { status: answer.status, headers: answer.location ? { location: answer.location } : {} });
  }) as unknown as typeof fetch;
  return { calls, f };
}

test("asks for video and audio only, sends the offer with its candidates, and sets the answer", async () => {
  const peer = new FakePeer();
  const { calls, f } = server({ status: 201, body: "v=0 answer", location: "/abc123/webRTC/play/session-1" });
  const s = await playWhep(URL_, { onTrack: () => {}, makePeer: () => peer as unknown as RTCPeerConnection, fetch: f });
  expect(peer.transceivers).toEqual([["video", { direction: "recvonly" }], ["audio", { direction: "recvonly" }]]);
  expect(calls).toEqual([{ url: URL_, method: "POST", type: "application/sdp", body: "v=0 offer +candidates" }]);
  expect(peer.remote).toEqual({ type: "answer", sdp: "v=0 answer" });

  s.close();
  s.close();
  expect(peer.closed).toBe(true);
  // The server's session is ended once, at the address it gave.
  expect(calls.slice(1)).toEqual([{ url: "https://customer-example.cloudflarestream.com/abc123/webRTC/play/session-1", method: "DELETE", type: undefined, body: undefined }]);
});

test("a stream that isn't playing yet is an error, and the peer is closed", async () => {
  const peer = new FakePeer();
  const { f } = server({ status: 409 });
  const err = await playWhep(URL_, { onTrack: () => {}, makePeer: () => peer as unknown as RTCPeerConnection, fetch: f }).catch(e => e);
  expect(err).toBeInstanceOf(WhepError);
  expect(err.status).toBe(409);
  expect(peer.closed).toBe(true);
});

test("tracks and connection states reach the caller", async () => {
  const peer = new FakePeer();
  const { f } = server({ status: 201, body: "v=0 answer" });
  const tracks: unknown[] = [];
  const states: string[] = [];
  await playWhep(URL_, {
    onTrack: (track, streams) => tracks.push([track, streams]),
    onState: s => states.push(s),
    makePeer: () => peer as unknown as RTCPeerConnection,
    fetch: f,
  });
  const track = { kind: "video" };
  const e = new Event("track") as Event & { track: unknown; streams: unknown[] };
  e.track = track;
  e.streams = ["stream-1"];
  peer.dispatchEvent(e);
  peer.connectionState = "connected";
  peer.dispatchEvent(new Event("connectionstatechange"));
  expect(tracks).toEqual([[track, ["stream-1"]]]);
  expect(states).toEqual(["connected"]);
});

test("ICE gathering that never finishes still lets the offer go after the wait", async () => {
  const peer = new FakePeer();
  peer.iceGatheringState = "gathering";
  const started = Date.now();
  await iceGathered(peer as unknown as RTCPeerConnection, 30);
  expect(Date.now() - started).toBeGreaterThanOrEqual(25);
});
