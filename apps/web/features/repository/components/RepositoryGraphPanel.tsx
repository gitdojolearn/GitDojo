"use client";

import {
  Badge,
  cn,
  Panel,
  PanelBody,
  PanelDescription,
  PanelHeader,
  PanelTitle,
} from "@gitdojo/ui";
import { GitBranch, GitCommitHorizontal } from "lucide-react";
import dynamic from "next/dynamic";
import { useRepositoryStore } from "../state/use-repository-store";
import { type RepositoryGraphProps } from "./RepositoryGraph";

// React Flow measures the DOM, so the graph renders on the client only.
const RepositoryGraph = dynamic(
  () => import("./RepositoryGraph").then((module) => module.RepositoryGraph),
  { ssr: false },
);

export function RepositoryGraphPanel({
  className,
  description = "Click a commit to inspect it",
  ...graph
}: RepositoryGraphProps & { className?: string; description?: string }) {
  const count = useRepositoryStore((state) => state.repositoryState.allCommits.length);
  const branch = useRepositoryStore((state) => state.repositoryState.currentBranch);
  // A cherry-pick or revert of several commits: how much of it is still to come.
  const operation = useRepositoryStore((state) => state.repositoryState.merge);
  const remaining = operation?.sequence?.remaining ?? 0;

  return (
    <Panel aria-label="Repository graph" className={cn(className)}>
      <PanelHeader>
        <div className="min-w-0">
          <PanelTitle>
            <GitCommitHorizontal aria-hidden="true" />
            Repository Graph
          </PanelTitle>
          <PanelDescription>{description}</PanelDescription>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {branch ? (
            <Badge
              tone="branch"
              mono
              data-testid="current-branch"
              aria-label={`On branch ${branch}`}
            >
              <GitBranch aria-hidden="true" />
              {branch}
            </Badge>
          ) : null}
          {operation?.sequence && remaining > 0 ? (
            <Badge tone="warning" data-testid="sequence-remaining">
              {operation.kind}: {remaining} left
            </Badge>
          ) : null}
          <Badge tone="neutral">
            {count} commit{count === 1 ? "" : "s"}
          </Badge>
        </div>
      </PanelHeader>
      <PanelBody className="p-0">
        <RepositoryGraph {...graph} />
      </PanelBody>
    </Panel>
  );
}
