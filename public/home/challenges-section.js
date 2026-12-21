// Challenge content stays limited to the company, title and awards.
// Add { place: "2nd", prizes: ["Prize one", "Prize two"] } for another placement.
const challenges = [
  {
    "id": "anthropic",
    "company": "Anthropic",
    "title": "Claude for Life Sciences",
    "awards": [
      {
        "prizes": [
          "$1,000 in Claude credits"
        ]
      }
    ],
    "icon": "/home/emerald-Btgt8G2-.webp"
  },
  {
    "id": "bow-capital",
    "company": "Bow Capital",
    "title": "Best Potential to Become a Startup",
    "awards": [
      {
        "prizes": [
          "$250 per teammate",
          "an investment interview"
        ]
      }
    ],
    "icon": "/home/emerald-Btgt8G2-.webp"
  },
  {
    "id": "databricks",
    "company": "Databricks",
    "title": "Databricks Challenge",
    "awards": [
      {
        "prizes": [
          "LEGO sets"
        ]
      }
    ],
    "icon": "/home/brick-BRp3D03X.webp"
  },
  {
    "id": "gauth",
    "company": "Gauth",
    "title": "Best Use of Gauth Resources",
    "awards": [
      {
        "prizes": [
          "Prize coming soon"
        ]
      }
    ],
    "icon": "/home/chest-C_5RMeEJ.webp"
  },
  {
    "id": "qualcomm",
    "company": "Qualcomm",
    "title": "Qualcomm Challenge",
    "awards": [
      {
        "prizes": [
          "Prizes from Qualcomm"
        ]
      }
    ],
    "icon": "/home/circuit-CVQJZNt-.webp"
  },
  {
    "id": "dell-lab",
    "company": "Scripps × Dell",
    "title": "Scripps × Dell Coral Reef Challenge",
    "awards": [
      {
        "prizes": [
          "A spot in the lab",
          "coral reef trophies"
        ]
      }
    ],
    "icon": "/home/map-Ba9RsP_E.webp"
  },
  {
    "id": "pax-historia",
    "company": "Pax Historia",
    "title": "Best Creative Visualization Using AI Code",
    "awards": [
      {
        "prizes": [
          "Prize coming soon"
        ]
      }
    ],
    "icon": "/home/map-Ba9RsP_E.webp"
  },
  {
    "id": "veri-studio",
    "company": "Veri Studio",
    "title": "Veri Studio Challenge",
    "awards": [
      {
        "prizes": [
          "Credits",
          "a prize"
        ]
      }
    ],
    "icon": "/home/gold-CzqTl-Q-.webp"
  },
  {
    "id": "impulse-ai",
    "company": "Impulse AI",
    "title": "Impulse AI Challenge",
    "awards": [
      {
        "prizes": [
          "Prizes coming soon"
        ]
      }
    ],
    "icon": "/home/gift-DSel6h_j.webp"
  },
  {
    "id": "elevenlabs",
    "company": "ElevenLabs",
    "title": "Best Project Built with ElevenLabs",
    "awards": [
      {
        "prizes": [
          "3 months of ElevenLabs Scale each"
        ]
      }
    ],
    "icon": "/home/gift-DSel6h_j.webp"
  },
  {
    "id": "the-basement",
    "company": "The Basement",
    "title": "The Basement Challenge",
    "awards": [
      {
        "prizes": [
          "Prizes coming soon"
        ]
      }
    ],
    "icon": "/home/book-quill-CrGgQsfx.webp"
  },
  {
    "id": "ucsd-recreation",
    "company": "UC San Diego Recreation",
    "title": "UC San Diego Recreation Challenge",
    "awards": [
      {
        "prizes": [
          "Rec swag"
        ]
      }
    ],
    "icon": "/home/chest-C_5RMeEJ.webp"
  }
];

export function createChallengesSection({ React, jsx, Decoration }) {
  const { jsx: h, jsxs: hs } = jsx;
  const columns = () => window.matchMedia("(min-width: 768px)").matches ? 3
    : window.matchMedia("(min-width: 560px)").matches ? 2 : 1;
  const subscribe = notify => {
    window.addEventListener("resize", notify);
    return () => window.removeEventListener("resize", notify);
  };
  return function ChallengesSection() {
    const count = React.useSyncExternalStore(subscribe, columns, () => 3);
    const rows = Array.from({ length: Math.ceil(challenges.length / count) },
      (_, i) => challenges.slice(i * count, (i + 1) * count));
    return hs("section", {
      "aria-labelledby": "challenges-title",
      className: "challenge-section relative px-[16px] pt-[64px] pb-[88px] md:px-0 md:pt-110 md:pb-150",
      children: [
        h(Decoration, { src: "/home/trail-left-1UTJP1bO.webp", x: 60, y: 30, w: 190 }),
        h(Decoration, { src: "/home/bee-eabChQRm.png", x: 214, y: 168, w: 58 }),
        h(Decoration, { src: "/home/loop-CaIy4VAf.webp", x: 1190, y: 10, w: 170 }),
        h(Decoration, { src: "/home/sparkles-a-C7Da1oW_.webp", x: 1060, y: 40, w: 90 }),
        hs("div", { className: "relative text-center", children: [
          hs("h2", { id: "challenges-title", className: "relative mx-auto w-fit px-[28px] pb-[18px] md:px-48 md:pb-26", children: [
            h("span", { className: "font-title text-[44px] leading-none text-[#5b3a1f] italic md:text-u-64", children: "Challenges" }),
            h("svg", { "aria-hidden": true, viewBox: "0 0 400 60", preserveAspectRatio: "none", className: "absolute inset-x-0 -bottom-[6px] h-[34px] w-full md:h-44", children:
              h("path", { d: "M18 22 C2 30 6 52 30 50 C110 40 190 58 270 46 C320 38 360 52 382 40 C398 30 390 12 374 16 C362 20 366 34 378 30", fill: "none", stroke: "#62463b", strokeOpacity: .7, strokeWidth: 2, strokeDasharray: "7 6", strokeLinecap: "round" }) })
          ] }),
          h("p", { className: "mt-[12px] font-serif text-[16px] leading-snug text-[#5b3a1f]/85 italic md:mt-16 md:text-u-20", children: "Build with a sponsor’s tools for a shot at their prize." })
        ] }),
        h("div", { role: "list", "aria-label": "Challenges", className: "challenge-signs", children: rows.map((row, i) =>
          hs("div", { className: "sg-row", style: { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }, children: [
            h("span", { "aria-hidden": true, className: "sg-beam" }),
            ...row.map(challenge => h("article", { role: "listitem", className: "sg-cell", children:
              h("div", { className: "sg-hang", children: hs("div", { className: "sg-board sg-small", children: [
                h("p", { className: "challenge-company", children: challenge.company }),
                h("h3", { className: "challenge-title", children: challenge.title }),
                hs("div", { className: "challenge-awards", children: [
                  h("img", { src: challenge.icon, alt: "", loading: "lazy", className: "challenge-prize-icon" }),
                  h("div", { className: "challenge-award-groups", children: challenge.awards.map((award, j) =>
                    hs("div", { className: "challenge-award", children: [
                      award.place && h("p", { className: "challenge-place", children: `${award.place} place` }),
                      h("ul", { className: award.prizes.length > 1 ? "challenge-prizes is-many" : "challenge-prizes", children: award.prizes.map((prize, k) => h("li", { children: prize }, k)) })
                    ] }, j)) })
                ] })
              ] }) })
            }, challenge.id))
          ] }, i)) }),
        h(Decoration, { src: "/home/villager-B0_FiBjr.webp", x: 1270, y: 24, w: 100, fromBottom: true })
      ]
    });
  };
}
