import { useMemo } from "react";
import { usePortalTheme } from "@/portal/portalTheme";
import { useStaffPortal } from "./StaffPortalContext";
import { HANDBOOK_TITLE } from "./config";
import { staffHandbook } from "./handbookContent";
import { NetherGuidePage } from "./nether/NetherGuide";

const INTRO = "When to come, what to bring and how check-in works.";

/** The mentor, judge and hybrid handbook: the basics plus each role's part. Hackers get HackerGuide's pages instead. */
export default function Handbook() {
  const { portal } = useStaffPortal();
  const nether = usePortalTheme() === "nether";
  const sections = useMemo(() => staffHandbook(portal), [portal]);
  if (nether) {
    return <NetherGuidePage title={HANDBOOK_TITLE[portal]} intro={INTRO} sections={sections} toc current="handbook" />;
  }
  return (
    <div className="sp-page">
      <header className="sp-page-header">
        <h1>{HANDBOOK_TITLE[portal]}</h1>
        <p>{INTRO}</p>
      </header>
      <div className="sp-handbook">
        <nav className="sp-toc" aria-label="Handbook sections">
          <span>On this page</span>
          {sections.map(s => <a key={s.id} href={`#${s.id}`}>{s.title}</a>)}
        </nav>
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
