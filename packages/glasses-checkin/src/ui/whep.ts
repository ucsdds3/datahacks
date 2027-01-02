/**
 * Plays the glasses' live stream: WHEP (WebRTC playback over one HTTP POST)
 * against the address the stream came with (Cloudflare, through Mentra).
 *
 *   1. receive-only video and audio, offer
 *   2. wait for ICE candidates to gather (or a short timeout)
 *   3. POST the offer as application/sdp; the answer comes back (201)
 *   4. set the answer; tracks arrive on `onTrack`
 *
 * `close()` ends the connection and DELETEs the session the server made.
 * The peer connection and fetch can be passed in, so tests run without WebRTC.
 */

export class WhepError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type WhepOptions = {
  onTrack: (track: MediaStreamTrack, streams: readonly MediaStream[]) => void;
  /** Connection state changes ("connected", "failed", ...). */
  onState?: (state: RTCPeerConnectionState) => void;
  makePeer?: () => RTCPeerConnection;
  fetch?: typeof fetch;
  /** Longest wait for ICE gathering before sending what there is. */
  iceWaitMs?: number;
};

export type WhepSession = { peer: RTCPeerConnection; close: () => void };

const defaultPeer = () =>
  new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }], bundlePolicy: "max-bundle" });

/** Resolves when ICE gathering is complete, or after `ms`. */
export function iceGathered(peer: RTCPeerConnection, ms: number): Promise<void> {
  if (peer.iceGatheringState === "complete") return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      peer.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (peer.iceGatheringState === "complete") done();
    };
    const timer = setTimeout(done, ms);
    peer.addEventListener("icegatheringstatechange", onChange);
  });
}

export async function playWhep(url: string, options: WhepOptions): Promise<WhepSession> {
  const doFetch = options.fetch ?? fetch;
  const peer = (options.makePeer ?? defaultPeer)();
  let resource: string | null = null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    peer.close();
    if (resource) doFetch(resource, { method: "DELETE" }).catch(() => {});
  };

  try {
    peer.addTransceiver("video", { direction: "recvonly" });
    peer.addTransceiver("audio", { direction: "recvonly" });
    peer.addEventListener("track", event => {
      const e = event as RTCTrackEvent;
      options.onTrack(e.track, e.streams);
    });
    peer.addEventListener("connectionstatechange", () => options.onState?.(peer.connectionState));

    await peer.setLocalDescription(await peer.createOffer());
    await iceGathered(peer, options.iceWaitMs ?? 2_000);
    const offer = peer.localDescription?.sdp;
    if (!offer) throw new WhepError(0, "No offer");

    const res = await doFetch(url, { method: "POST", headers: { "content-type": "application/sdp" }, body: offer });
    if (res.status !== 201 && res.status !== 200) {
      throw new WhepError(res.status, res.status === 404 || res.status === 409 ? "The stream isn't playing yet" : `Playback answered ${res.status}`);
    }
    const location = res.headers.get("location");
    if (location) resource = new URL(location, url).toString();
    const answer = await res.text();
    if (closed) throw new WhepError(0, "Closed");
    await peer.setRemoteDescription({ type: "answer", sdp: answer });
    return { peer, close };
  } catch (error) {
    close();
    throw error;
  }
}
