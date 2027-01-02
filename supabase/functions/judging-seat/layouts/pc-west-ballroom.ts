// Default judging room: Price Center West Ballroom, from the venue's Social Tables diagram.
// Plain data, so an organizer can replace it with another room.
//
// Drawing frame: the front of the room (Podium, Tech) is the bottom of the map, Check In
// on the west wall is the left, and the wall tables run along the back wall (the top).
// Row 1 is the back row, by the entry; row 10 is next to the stage. pos is physical: 0 is the
// west end of a half's row, perHalfRow - 1 its east end.
//
// The room has two halves split by a center aisle. From the diagram: 10 rows, each with 4
// tables left of the aisle and 4 right of it, 6 seats per table (3 per side), so 80 tables
// and 480 seats, plus 8 two-seat wall tables. With the two by the
// stage, the four at Check In and Tech, that's the diagram's 95 tables and 510 chairs.
//
// Tables are numbered left to right across the whole row, from the back row down: row 1
// (by the entry) is 1 to 8, row 2 is 9 to 16, ... row 10 (next to the stage) is 73 to 80.
// The table next to the center aisle has aisle: true (left half pos 3, right half pos 0).
// Map view, front at the bottom:
//
//   row 1:   1  2  3  4 |  5  6  7  8
//   ...
//   row 10: 73 74 75 76 | 77 78 79 80
//                  [ Podium ]    [Tech]

import { type ExtraTable, type RoomLayout, twoHalfTables } from "../seating.ts";

export const ROWS = 10;
export const TABLES_PER_HALF_ROW = 4;
export const SEATS_PER_TABLE = 6;

/**
 * Small tables along the back wall (the top of the map), left to right, 2 chairs each.
 */
export const WALL_TABLES: ExtraTable[] = Array.from({ length: 8 }, (_, pos) => ({
  id: `W${pos + 1}`,
  seats: 2,
  side: "top" as const,
  pos,
}));

/** The ballroom with a given number of rows, tables per half-row and seats per table. */
export function pcWestBallroom(
  opts: { rows?: number; perHalfRow?: number; seats?: number } = {},
): RoomLayout {
  const rows = opts.rows ?? ROWS;
  const perHalfRow = opts.perHalfRow ?? TABLES_PER_HALF_ROW;
  const seats = opts.seats ?? SEATS_PER_TABLE;
  return {
    id: perHalfRow === TABLES_PER_HALF_ROW && rows === ROWS ? "pc-west-ballroom" : `pc-west-ballroom-${rows}x${perHalfRow}x2`,
    name: "Price Center West Ballroom",
    tables: twoHalfTables({ rows, perHalfRow, seats }),
    extra_tables: WALL_TABLES,
    landmarks: [
      { name: "Check In", side: "left", note: "west wall, left of the rows" },
      { name: "Aisle", side: "center", note: "splits every row into the left and right halves" },
      { name: "Podium", side: "bottom", note: `front of the room, in front of row ${rows} at the aisle (tables ${(rows * 2 - 1) * perHalfRow} and ${(rows * 2 - 1) * perHalfRow + 1})` },
      { name: "Tech", side: "bottom", note: "front right corner, in front of the last row" },
    ],
    notes: [
      "Source: the venue's Social Tables diagram for the event (Ballroom West AB).",
      `${rows} rows of ${perHalfRow} + ${perHalfRow} tables, ${seats} seats each.`,
      "Wall tables W1-W8 along the back wall, 2 seats each.",
    ],
  };
}

/** 10 rows x (4 + 4) tables, 6 seats each: 80 tables, as counted on the diagram. */
export const PC_WEST_BALLROOM: RoomLayout = pcWestBallroom();

/** 10 rows x (5 + 5) tables, 6 seats each: 100 tables, the organizer's "10 per row" (to confirm). */
export const PC_WEST_BALLROOM_10_PER_ROW: RoomLayout = pcWestBallroom({ perHalfRow: 5 });
