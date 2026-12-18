import { useEffect, useRef, useState } from "react";

/**
 * The phone's back camera, reading QR codes (jsQR, loaded when the camera
 * opens). Calls onCode with each new code; the same code isn't reported again
 * for a couple of seconds, so holding a pass in view is one scan.
 */
export default function QrCamera({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const report = useRef(onCode);
  report.current = onCode;
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let last = { code: "", at: 0 };
    const canvas = document.createElement("canvas");

    (async () => {
      try {
        const [{ default: jsQR }, media] = await Promise.all([
          import("jsqr"),
          navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false }),
        ]);
        stream = media;
        if (stopped) { media.getTracks().forEach(t => t.stop()); return; }
        const el = video.current!;
        el.srcObject = media;
        await el.play();
        const tick = () => {
          if (stopped) return;
          const width = el.videoWidth, height = el.videoHeight;
          if (width && height) {
            // Half size is plenty for a pass held up to the camera, and four times faster.
            canvas.width = Math.round(width / 2);
            canvas.height = Math.round(height / 2);
            const context = canvas.getContext("2d", { willReadFrequently: true })!;
            context.drawImage(el, 0, 0, canvas.width, canvas.height);
            const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: "dontInvert" });
            const code = found?.data.trim();
            if (code && (code !== last.code || Date.now() - last.at > 2500)) {
              last = { code, at: Date.now() };
              report.current(code);
            }
          }
          timer = window.setTimeout(tick, 150);
        };
        tick();
      } catch (error) {
        if (!stopped) setProblem(error instanceof DOMException && error.name === "NotAllowedError"
          ? "Camera access is blocked. Allow it in the browser, or type the code."
          : "Couldn't open the camera. Type the code instead.");
      }
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(t => t.stop());
    };
  }, []);

  return problem
    ? <p className="sp-error" role="alert">{problem}</p>
    : <video ref={video} className="og-hw-camera" muted playsInline aria-label="Camera" />;
}
