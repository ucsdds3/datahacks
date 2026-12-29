// Confirmed challenge and prize details supplied by the organizers.
// The first eight challenges have a fixed order. The rest follow estimated first-place value.
const challenges = [
  {
    "id": "anthropic",
    "company": "Anthropic",
    "title": "Claude for Life Sciences",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "$1,000 in Claude credits per team",
          "Anthropic swag"
        ],
        "icons": [
          "/home/redstone-icon.svg",
          "/home/diamond-chestplate.svg"
        ]
      }
    ],
    "icon": "/home/book-quill-CrGgQsfx.webp"
  },
  {
    "id": "pax-historia",
    "company": "Pax Historia (YC26)",
    "title": "Best Real-Time LLM-Generated Visuals",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Steam Deck",
          "Fast track to a technical interview (subject to work authorization)"
        ],
        "icons": [
          "/home/handheld-BxDwvb7U.svg",
          "/home/briefcase-icon.svg"
        ]
      }
    ],
    "icon": "/home/handheld-BxDwvb7U.svg"
  },
  {
    "id": "bow-capital",
    "company": "Bow Capital",
    "title": "Best Potential to Become a Startup",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "$250 gift card per person",
          "Potential investment interview"
        ],
        "icons": [
          "/home/gift-DSel6h_j.webp",
          "/home/briefcase-icon.svg"
        ]
      }
    ],
    "icon": "/home/gift-DSel6h_j.webp"
  },
  {
    "id": "qualcomm",
    "company": "Qualcomm",
    "title": "Edge AI Hardware Challenge",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Meta Ray Ban AI glasses",
          "Arduino Uno Q",
          "DevRel support to continue building your team’s project"
        ],
        "icon": "/home/handheld-BxDwvb7U.svg",
        "icons": [
          "/home/glasses-icon.svg",
          "/home/circuit-CVQJZNt-.webp",
          "/home/plush-steve-CpJg1SSC.svg"
        ]
      },
      {
        "place": "2nd",
        "prizes": [
          "Arduino Uno Q",
          "DevRel support to continue building your team’s project"
        ],
        "icons": [
          "/home/circuit-CVQJZNt-.webp",
          "/home/plush-steve-CpJg1SSC.svg"
        ]
      }
    ],
    "icon": "/home/circuit-CVQJZNt-.webp"
  },
  {
    "id": "jchi",
    "company": "Joan and Irwin Jacobs Center for Health Innovation",
    "title": "AI Data Centers: Environmental & Human Health Impacts",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Apple Watch Series 3s"
        ],
        "icons": [
          "/home/watch-icon.svg"
        ]
      }
    ]
  },
  {
    "id": "samudra",
    "company": "Hugging Face × OpenAthena",
    "title": "Best Use of Samudra for Ocean Science",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Playdate handheld gaming consoles"
        ],
        "icons": [
          "/home/handheld-BxDwvb7U.svg"
        ]
      }
    ]
  },
  {
    "id": "veri-studio",
    "company": "Veri.studio",
    "title": "Best Use of Veri.studio",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "$500 per team"
        ],
        "icons": [
          "/home/gift-DSel6h_j.webp"
        ]
      }
    ],
    "icon": "/home/gold-CzqTl-Q-.webp"
  },
  {
    "id": "databricks",
    "company": "Databricks",
    "title": "Best Use of Databricks",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "LEGO Project Hail Mary set",
          "Databricks Merchandise"
        ],
        "icons": [
          "/home/brick-BRp3D03X.webp",
          "/home/diamond-chestplate.svg"
        ]
      }
    ],
    "icon": "/home/brick-BRp3D03X.webp"
  },
  {
    "id": "bright-data",
    "company": "Bright Data",
    "title": "Best Use of Bright Data for Positive Impact",
    "awards": [
      { "place": "1st", "prizes": ["$200 Amazon gift card per team member"] },
      { "place": "2nd", "prizes": ["$100 Amazon gift card per team member"] },
      { "place": "3rd", "prizes": ["$50 Amazon gift card per team member"] }
    ],
    "icon": "/home/gift-DSel6h_j.webp"
  },
  {
    "id": "the-basement",
    "company": "UCSD Office of Innovation and Commercialization",
    "title": "The Most Innovative Venture Idea",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "$75 per person",
          "Merchandise",
          "Demo Day invitation"
        ],
        "icon": "/home/gift-DSel6h_j.webp",
        "icons": [
          "/home/gift-DSel6h_j.webp",
          "/home/diamond-chestplate.svg",
          "/home/plush-steve-CpJg1SSC.svg"
        ]
      },
      {
        "place": "2nd",
        "prizes": [
          "Merchandise",
          "Priority consideration for 2027 Launchpad"
        ],
        "icon": "/home/logo-ring-CXlQcbuY.svg",
        "icons": [
          "/home/diamond-chestplate.svg",
          "/home/plush-steve-CpJg1SSC.svg"
        ]
      },
      {
        "place": "3rd",
        "prizes": [
          "Merchandise",
          "Priority consideration for 2027 Launchpad"
        ],
        "icon": "/home/logo-ring-CXlQcbuY.svg",
        "icons": [
          "/home/diamond-chestplate.svg",
          "/home/plush-steve-CpJg1SSC.svg"
        ]
      }
    ],
    "icon": "/home/dsa-BjVYrJrG.svg"
  },
  {
    "id": "valanor",
    "company": "Valanor",
    "title": "American Dynamism: AI for the Physical World",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Sony Headphones",
          "Fast track to an internship interview",
          "One-on-one startup mentorship with Valanor’s founders"
        ],
        "icon": "/home/headphones-Bh0muurY.svg",
        "icons": [
          "/home/headphones-Bh0muurY.svg",
          "/home/briefcase-icon.svg",
          "/home/plush-steve-CpJg1SSC.svg"
        ]
      }
    ],
    "icon": "/home/headphones-Bh0muurY.svg"
  },
  {
    "id": "impulse-ai",
    "company": "Impulse AI",
    "title": "Best Project Powered by an Impulse Model",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Fujifilm Instax Mini 12 camera",
          "One year of Impulse Pro per person",
          "Project featured on Impulse AI’s website"
        ],
        "icon": "/home/handheld-BxDwvb7U.svg",
        "icons": [
          "/home/tablet-BhAMlAFH.svg",
          "/home/redstone-icon.svg",
          "/home/chest-C_5RMeEJ.webp"
        ]
      }
    ],
    "icon": "/home/ps5-Dx-dYWZV.svg"
  },
  {
    "id": "ds3",
    "company": "Data Science Student Society",
    "title": "Best Solo Hack",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Apple TV"
        ],
        "icons": [
          "/home/tv-VHwo9a7m.svg"
        ]
      }
    ],
    "icon": "/home/tv-VHwo9a7m.svg"
  },
  {
    "id": "dell-chei",
    "company": "Dell Technologies × CHEI",
    "title": "Ocean & Coral Reef Data Challenge",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "3D printed coral reef trophies",
          "Birch Aquarium tickets",
          "Optional Extension Hackathon: Academic-year research internship in Stuart Sandin’s lab at CHEI"
        ],
        "icon": "/home/brick-BRp3D03X.webp",
        "icons": [
          "/home/coral-icon.svg",
          "/home/minecraft-fish.svg",
          "/home/briefcase-icon.svg"
        ]
      }
    ],
    "icon": "/home/birch-aquarium-CPd6KqPr.png"
  },
  {
    "id": "scripps",
    "company": "Scripps Institution of Oceanography",
    "title": "Best Innovation in Ocean and Earth Science",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Pothos LEGO set"
        ],
        "icons": [
          "/home/brick-BRp3D03X.webp"
        ]
      }
    ],
    "icon": "/home/brick-BRp3D03X.webp"
  },
  {
    "id": "ucsd-recreation",
    "company": "UC San Diego Recreation",
    "title": "Reimagine Campus Recreation",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "UCSD Recreation merchandise"
        ],
        "icons": [
          "/home/diamond-chestplate.svg"
        ]
      }
    ],
    "icon": "/home/ucsd-recreation-BqdmBn3F.png"
  },
  {
    "id": "tal-foundation",
    "company": "TAL Foundation",
    "title": "AI for Pharmaceutical & Healthcare Innovation",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "$75 gift card per person",
          "Solix Academy credits"
        ],
        "icons": [
          "/home/gift-DSel6h_j.webp",
          "/home/redstone-icon.svg"
        ]
      }
    ]
  },
  {
    "id": "elevenlabs",
    "company": "ElevenLabs",
    "title": "Best Use of ElevenLabs",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "3 months of Scale tier"
        ],
        "icons": [
          "/home/redstone-icon.svg"
        ]
      }
    ],
    "icon": "/home/earbuds-Dapzbkgx.svg"
  },
  {
    "id": "solari",
    "company": "Solari",
    "title": "Best Use of Solari",
    "awards": [
      {
        "place": "1st",
        "prizes": [
          "Three months of Solari Pro"
        ],
        "icons": [
          "/home/redstone-icon.svg"
        ]
      }
    ],
    "icon": "/home/emerald-Btgt8G2-.webp"
  }
];

const miniActivities = [
  {
    "id": "creative-build",
    "company": "Mini Activity",
    "title": "Most Creative Minecraft Build",
    "description": "Join the official DataHacks Minecraft server and showcase your creativity in Creative Mode. The most impressive and original build will win!",
    "awards": [
      {
        "place": "Prize",
        "prizes": [
          "Official Minecraft lamp",
          "Minecraft plushie"
        ],
        "icons": [
          "/home/lamp-icon.svg",
          "/home/plush-chicken-jockey-DY9dXOOq.svg"
        ]
      }
    ]
  },
  {
    "id": "krillion",
    "company": "Mini Activity",
    "title": "Krillion High Score Challenge",
    "description": "Head over to the Help Center and play Krillion on our designated laptop. Compete against fellow hackers to secure a spot at the top of the leaderboard!",
    "awards": [
      {
        "place": "Top three scorers",
        "prizes": [
          "Official Krillion hats"
        ],
        "icons": [
          "/home/krillion-hat.svg"
        ]
      }
    ]
  },
  {
    "id": "devmaxx",
    "company": "Mini Activity",
    "title": "Highest Score on DevMaxx",
    "awards": [
      { "prizes": ["1st $200", "2nd $100", "3rd $50"], "icons": ["/home/gift-DSel6h_j.webp", "/home/gift-DSel6h_j.webp", "/home/gift-DSel6h_j.webp"] }
    ]
  },
  {
    "id": "poker-night",
    "company": "Mini Activity",
    "title": "Poker Night Challenge",
    "description": "Join a friendly poker night with no buy-in. The winner takes home a Google Beach Blanket.",
    "awards": [
      {
        "place": "Winner",
        "prizes": [
          "Google Beach Blanket"
        ],
        "icons": [
          "/home/beach-blanket.svg"
        ]
      }
    ]
  }
];

export function createChallengesSection({ React, jsx, Decoration }) {
  const { jsx: h, jsxs: hs } = jsx;
  const columns = () => window.matchMedia("(min-width: 1024px)").matches ? 4
    : window.matchMedia("(min-width: 768px)").matches ? 3
    : window.matchMedia("(min-width: 560px)").matches ? 2 : 1;
  const subscribe = notify => {
    window.addEventListener("resize", notify);
    return () => window.removeEventListener("resize", notify);
  };
  function ChallengeBoard({ challenge }) {
    const [open, setOpen] = React.useState(false);
    const [first, ...others] = challenge.awards;
    const more = first.prizes.length > 1 || others.length > 0;
    const prize = (award, k) => hs("div", { className: "challenge-prize", children: [
      h("img", { src: award.icons?.[k] || challenge.icon, alt: "", loading: "lazy", className: "challenge-prize-icon" }),
      h("span", { children: award.prizes[k] })
    ] }, award.place + "-" + k);
    const extraId = "extra-" + challenge.id;
    return hs("div", { className: "sg-board sg-small challenge-board", children: [
      hs("div", { className: "challenge-heading", children: [
        h("p", { className: "challenge-company", children: challenge.company }),
        h("h3", { className: "challenge-title", children: challenge.title })
      ] }),
      hs("div", { className: "challenge-awards", children: [
        hs("div", { className: "challenge-preview", children: [
          h("p", { className: "challenge-place", children: first.place + " place" }),
          prize(first, 0)
        ] }),
        more && h("button", {
          type: "button", className: "challenge-toggle",
          "aria-expanded": open, "aria-controls": extraId,
          onClick: () => setOpen(value => !value),
          children: open ? "Show less" : "More prizes"
        }),
        more && hs("div", { id: extraId, hidden: !open, className: "challenge-extra", children: [
          ...first.prizes.slice(1).map((_, k) => prize(first, k + 1)),
          ...others.flatMap(award => [
            h("p", { className: "challenge-place", children: award.place + " place" }, award.place),
            ...award.prizes.map((_, k) => prize(award, k))
          ])
        ] })
      ] })
    ] });
  }

  return function ChallengesSection() {
    const count = React.useSyncExternalStore(subscribe, columns, () => 4);
    const signs = React.useRef(null);
    // Measure only intrinsic text blocks so opening a prize list never resizes other boards.
    React.useLayoutEffect(() => {
      const grid = signs.current;
      const headings = [...grid.querySelectorAll(".challenge-heading")];
      const previews = [...grid.querySelectorAll(".challenge-preview")];
      const tallest = nodes => Math.max(...nodes.map(node => node.offsetHeight));
      const sync = () => {
        grid.style.setProperty("--heading-height", tallest(headings) + "px");
        grid.style.setProperty("--preview-height", tallest(previews) + "px");
      };
      sync();
      const observer = new ResizeObserver(sync);
      [...headings, ...previews].forEach(node => observer.observe(node));
      return () => observer.disconnect();
    }, [count]);
    const rows = Array.from({ length: Math.ceil(challenges.length / count) },
      (_, i) => challenges.slice(i * count, (i + 1) * count));
    const activityColumns = () => window.matchMedia("(min-width: 900px)").matches ? 4
      : window.matchMedia("(min-width: 560px)").matches ? 2 : 1;
    const activityCount = React.useSyncExternalStore(subscribe, activityColumns, () => 4);
    const activityRows = Array.from({ length: Math.ceil(miniActivities.length / activityCount) },
      (_, i) => miniActivities.slice(i * activityCount, (i + 1) * activityCount));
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
        h("div", { ref: signs, role: "list", "aria-label": "Challenges", className: "challenge-signs", children: rows.map((row, i) =>
          hs("div", { className: "sg-row", style: { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }, children: [
            h("span", { "aria-hidden": true, className: "sg-beam" }),
            ...row.map(challenge => h("article", { role: "listitem", className: "sg-cell", children:
              h("div", { className: "sg-hang", children: h(ChallengeBoard, { challenge }) })
            }, challenge.id))
          ] }, i)) }),
        hs("div", { className: "mini-activities", children: [
          hs("div", { className: "relative text-center", children: [
            h("h3", { className: "mini-activities-title", children: "Mini Activities" }),
            h("p", { className: "mini-activities-note", children: "Optional fun, separate from hackathon project judging." })
          ] }),
          h("div", { role: "list", "aria-label": "Mini activities", className: "challenge-signs", children: activityRows.map((row, i) =>
            hs("div", { className: "sg-row", style: { gridTemplateColumns: `repeat(${activityCount}, minmax(0, 1fr))` }, children: [
              h("span", { "aria-hidden": true, className: "sg-beam" }),
              ...row.map(activity => h("article", { role: "listitem", className: "sg-cell", children:
                h("div", { className: "sg-hang", children: hs("div", { className: "sg-board sg-small activity-sign", children: [
                  h("p", { className: "challenge-company", children: "Mini Activity" }),
                  h("h3", { className: "challenge-title", children: activity.title }),
                  h("div", { className: "challenge-awards", children: activity.awards.flatMap((award, j) => [
                    h("p", { className: "challenge-place", children: award.place }, `place-${j}`),
                    ...award.prizes.map((prize, k) => hs("div", { className: "challenge-prize", children: [
                      h("img", { src: award.icons[k], alt: "", loading: "lazy", className: "challenge-prize-icon" }),
                      h("span", { children: prize })
                    ] }, `prize-${j}-${k}`))
                  ]) })
                ] }) })
              }, activity.id))
            ] }, i)) })
        ] }),
        h(Decoration, { src: "/home/villager-B0_FiBjr.webp", x: 1270, y: 24, w: 100, fromBottom: true })
      ]
    });
  };
}
