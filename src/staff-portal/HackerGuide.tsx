import { useMemo } from "react";
import { usePortalTheme } from "@/portal/portalTheme";
import type { HackerGuideSlug } from "./config";
import { Navigate, useLocation } from "react-router-dom";
import { HACKER_GUIDE, travelGuide } from "./handbookContent";
import { useStaffPortal } from "./StaffPortalContext";
import { NetherGuidePage } from "./nether/NetherGuide";

/** One of the hacker portal's handbook pages (Overview, Travel, Tracks & judging). */
export default function HackerGuide({ page }: { page: HackerGuideSlug }) {
  const nether = usePortalTheme() === "nether";
  const { basePath, travelAmount } = useStaffPortal();
  const { search } = useLocation();
  const travel = useMemo(() => (travelAmount === null ? null : travelGuide(travelAmount)), [travelAmount]);
  // The layout only lets someone with an amount reach Travel; this is the same rule again, not the gate.
  if (page === "travel" && !travel) return <Navigate to={{ pathname: basePath, search }} replace />;
  const { title, intro, sections } = page === "travel" ? travel! : HACKER_GUIDE[page];
  if (nether) {
    // Keyed by page, so each page opens on its first tab.
    return <NetherGuidePage key={page} title={title} intro={intro} sections={sections} toc={sections.length > 2} current={page} eyebrow={page !== "travel"} />;
  }
  return (
    <div className="sp-page">
      <header className="sp-page-header">
        <h1>{title}</h1>
        <p>{intro}</p>
      </header>
      <div className={sections.length > 2 ? "sp-handbook" : undefined}>
        {sections.length > 2 && (
          <nav className="sp-toc" aria-label={`${title} sections`}>
            <span>On this page</span>
            {sections.map(s => <a key={s.id} href={`#${s.id}`}>{s.title}</a>)}
          </nav>
        )}
        <article className="sp-card sp-prose">
          {sections.map(s => (
            <section key={s.id} id={s.id}>
              <h2>{s.title}</h2>
              {s.content}
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
