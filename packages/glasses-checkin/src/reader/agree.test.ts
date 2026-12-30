// Two-frame agreement. Run: bun test (in packages/glasses-checkin).
import { expect, test } from "bun:test";
import { Agreement } from "./agree";

test("a code counts once two different frames read it", () => {
  const a = new Agreement(2_500);
  expect(a.see("DH27-H001", 1, 0)).toBeNull();
  expect(a.see("DH27-H001", 2, 125)).toBe("DH27-H001");
});

test("two reads in the same frame count once", () => {
  const a = new Agreement(2_500);
  expect(a.see("DH27-H001", 1, 0)).toBeNull();
  expect(a.see("DH27-H001", 1, 1)).toBeNull();
  expect(a.see("DH27-H001", 2, 200)).toBe("DH27-H001");
});

test("different values don't agree, and old reads expire", () => {
  const a = new Agreement(1_000);
  expect(a.see("DH27-H001", 1, 0)).toBeNull();
  expect(a.see("DH27-H002", 2, 100)).toBeNull();
  expect(a.see("DH27-H001", 3, 1_500)).toBeNull(); // the first read is over a second old
  expect(a.see("DH27-H001", 4, 1_600)).toBe("DH27-H001");
});

test("after agreeing, it starts over", () => {
  const a = new Agreement();
  a.see("X", 1, 0);
  expect(a.see("X", 2, 10)).toBe("X");
  expect(a.see("X", 3, 20)).toBeNull();
});
