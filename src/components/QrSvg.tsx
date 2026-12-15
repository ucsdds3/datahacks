import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * A QR code drawn in the page as an SVG (dark squares on white, with the quiet
 * zone scanners need). Made in the browser, so what it holds (a check-in code,
 * the walk-in link's secret) never goes to an image service.
 */
export default function QrSvg({ value, size = 220, label }: { value: string; size?: number; label: string }) {
  const { count, path } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        if (qr.isDark(row, col)) d += `M${col} ${row}h1v1h-1z`;
      }
    }
    return { count: n, path: d };
  }, [value]);
  const quiet = 4;
  return (
    <svg
      role="img" aria-label={label} width={size} height={size}
      viewBox={`${-quiet} ${-quiet} ${count + quiet * 2} ${count + quiet * 2}`}
      shapeRendering="crispEdges" style={{ background: "#fff", display: "block" }}
    >
      <rect x={-quiet} y={-quiet} width={count + quiet * 2} height={count + quiet * 2} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
