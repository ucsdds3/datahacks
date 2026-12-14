import { useEffect, useRef, useState } from "react";

/**
 * An email as it will look, from the same HTML the server sends
 * (supabase/functions/_shared/emailLayout.ts). It's drawn in a sandboxed frame
 * with nothing allowed: no scripts, no forms, no access to the console's page
 * or session, so whatever an email's text holds, it can only be looked at.
 */
export default function EmailPreview({ html, title, narrow = false }: { html: string; title: string; narrow?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(520);

  // The frame can't be measured from outside (it has no shared origin), so its height follows the text's length.
  useEffect(() => {
    const text = html.replace(/<[^>]+>/g, " ");
    const lines = Math.ceil(text.length / (narrow ? 42 : 70)) + (html.match(/<p |<li |<br>/g)?.length ?? 0);
    setHeight(Math.min(1400, Math.max(420, 300 + lines * 22)));
  }, [html, narrow]);

  return (
    <iframe
      ref={frame}
      className={`og-email-frame${narrow ? " narrow" : ""}`}
      title={title}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={html}
      style={{ height }}
    />
  );
}
