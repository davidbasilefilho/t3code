import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { FolderIcon } from "lucide-react";

import { useProject, useQuietThreadShellSelector } from "../../state/entities";

const selectProjectId = (shell: { readonly projectId: ProjectId } | null) =>
  shell === null ? null : shell.projectId;

/** Names a subagent's project where it runs in another one than its parent. */
export function SubagentProjectLabel(props: {
  readonly parentRef: ScopedThreadRef;
  readonly childRef: ScopedThreadRef;
}) {
  const { parentRef, childRef } = props;
  const parentProjectId = useQuietThreadShellSelector(parentRef, selectProjectId);
  const childProjectId = useQuietThreadShellSelector(childRef, selectProjectId);
  const project = useProject(
    parentProjectId === null || childProjectId === null || childProjectId === parentProjectId
      ? null
      : scopeProjectRef(childRef.environmentId, childProjectId),
  );
  return project === null ? null : <ProjectLabel title={project.title} />;
}

export function ProjectLabel({ title }: { readonly title: string }) {
  const gt = useGT();
  return (
    <span className="inline-flex max-w-1/3 min-w-0 shrink-0 items-center gap-1 text-2xs font-normal text-muted-foreground">
      <FolderIcon aria-hidden className="size-3 shrink-0" />
      <span className="sr-only">{gt({ context: "field label" })`Project`}</span>
      <span className="truncate" dir="auto">
        {title}
      </span>
    </span>
  );
}
