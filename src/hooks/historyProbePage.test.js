import { expect, it } from "vitest";
import { prepareHistoryPage, selectHistoryPage } from "./historyProbePage.js";

it("keeps peak context and selects the row and hold boundary independently", () => {
  const pages = prepareHistoryPage([
    {
      key: "L",
      bands: 1,
      previous: 5,
      next: 40,
      times: [10, 20, 30],
      rows: [[-300], [-100, -600], [-400, -200]],
      before: [-200],
      sealed: 2,
    },
  ]);
  const select = (time, through) => selectHistoryPage(pages, time, through);
  expect([...select(10, 6)[0].peak]).toEqual([-200]);
  expect([...select(30, 28)[0].peak]).toEqual([-100, -600]);
  expect([...select(30, 30)[0].peak]).toEqual([-100, -200]);
  expect(select(30, 31)[0].from_file).toBe(false);
  expect(select(20, 18)[0].from_file).toBe(true);
  expect(select(15, 15)).toEqual([]);
  expect(select(5, 5)).toBeNull();
  expect(select(10, 4)).toBeNull();
  expect(select(30, 40)).toBeNull();
  expect(select(40, 39)).toBeNull();
});
