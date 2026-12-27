import { EMPTY_REPOSITORY_STATE } from "@gitdojo/shared-types";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useRepositoryStore } from "../state/use-repository-store";
import { RepositoryGraphPanel } from "./RepositoryGraphPanel";

function show(remaining: number) {
  useRepositoryStore.getState().setRepositoryState({
    ...EMPTY_REPOSITORY_STATE,
    initialized: true,
    currentBranch: "main",
    merge: { kind: "cherry-pick", branch: "x", oid: "a", sequence: { remaining } },
  });
  return render(<RepositoryGraphPanel />);
}

describe("RepositoryGraphPanel", () => {
  it("counts the commits a cherry-pick or revert still has to apply", () => {
    const { unmount } = show(2);
    expect(screen.getByTestId("sequence-remaining")).toHaveTextContent("cherry-pick: 2 left");
    unmount();
    show(0);
    expect(screen.queryByTestId("sequence-remaining")).not.toBeInTheDocument();
  });
});
