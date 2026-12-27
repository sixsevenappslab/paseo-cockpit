import { useAgents, useHosts, useWorkspaces } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import type { OverviewT } from "../shared/cockpit";
import type { Language } from "../shared/i18n";
import type { HostOption } from "./filters";
import {
  buildRemoteRows,
  decodeGroups,
  encodeRemoteAgent,
  encodeRemoteWorkspace,
  type RemoteAgent,
  type RemoteWorkspace,
} from "./remote-rows";

/** Adds the sessions of every other connected host to this host's overview. */
export function useMultiHostSessions(
  overview: OverviewT | undefined,
  local: HostOption,
  lang: Language,
): { overview: OverviewT | undefined; hosts: readonly HostOption[] } {
  const known = useHosts();
  // Without knowing which entry is local, its sessions would show up twice.
  const remoteKey = known.some((host) => host.serverId === local.id)
    ? JSON.stringify(
        known
          .filter(
            (host) => host.serverId !== local.id && host.status === "online",
          )
          .map(({ serverId, label }) => ({ id: serverId, label })),
      )
    : "[]";
  const remotes = useMemo(
    () => JSON.parse(remoteKey) as HostOption[],
    [remoteKey],
  );
  const hostIds = useMemo(() => remotes.map((host) => host.id), [remotes]);
  const agentGroups = useAgents(
    useMemo(
      () => ({
        hosts: hostIds,
        where: (agent) => !agent.background,
        groupBy: encodeRemoteAgent,
      }),
      [hostIds],
    ),
  );
  const workspaceGroups = useWorkspaces(
    useMemo(
      () => ({ hosts: hostIds, groupBy: encodeRemoteWorkspace }),
      [hostIds],
    ),
  );
  const remoteRows = useMemo(
    () =>
      remotes.length === 0
        ? []
        : buildRemoteRows(
            decodeGroups<RemoteAgent>(agentGroups),
            decodeGroups<RemoteWorkspace>(workspaceGroups),
            new Map(remotes.map((host) => [host.id, host.label])),
            lang,
          ),
    [agentGroups, lang, remotes, workspaceGroups],
  );
  const { id, label } = local;
  const localLabel =
    known.find((entry) => entry.serverId === id)?.label || label;
  return useMemo(
    () => ({
      overview: overview && {
        ...overview,
        rows: [
          ...overview.rows.map((row) => ({
            ...row,
            host: { id, label: localLabel, remote: false },
          })),
          ...remoteRows,
        ],
      },
      hosts: [{ id, label: localLabel }, ...remotes],
    }),
    [id, localLabel, overview, remoteRows, remotes],
  );
}
