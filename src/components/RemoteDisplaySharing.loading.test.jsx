/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RemoteDisplaySharing } from "./RemoteDisplaySharing.jsx";

// Other sharing tests populate the session store. Check its initial state
// in a fresh module environment, independent of the test order.
it("hides the sharing switch before the first Remote Display status", () => {
  render(<RemoteDisplaySharing />);
  expect(screen.queryByRole("switch")).toBeNull();
});
