import type {
  PluginSidebarViewProps,
  ProjectRef,
  WorkspaceRef,
} from "@getpaseo/plugin/client";
import {
  useProject,
  useProjects,
  useWorkspace,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { t, type Language } from "../shared/i18n";
import {
  workspaceDisplayTitle,
  workspaceIndicatorColorKey,
  workspaceSubtitle,
} from "./sidebar-view-model";

/** Persists folded projects across Cockpit <-> Workspaces switches in this session. */
const collapsedProjects = new Set<string>();

function WorkspaceRow({
  reference,
  theme,
  active,
  navigation,
}: {
  reference: WorkspaceRef;
  theme: PluginSidebarViewProps["theme"];
  active: PluginSidebarViewProps["active"];
  navigation: PluginSidebarViewProps["navigation"];
}) {
  const workspace = useWorkspace(reference);
  const onPress = useCallback(
    () => navigation.openWorkspace(reference),
    [navigation, reference],
  );
  if (!workspace) return null;

  const isActive = active.workspace?.key === reference.key;
  const title = workspaceDisplayTitle(workspace);
  const subtitle = workspaceSubtitle(workspace);
  const dotColor =
    theme.colors[workspaceIndicatorColorKey(workspace.indicator)];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title}
      accessibilityState={{ selected: isActive }}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 36,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        backgroundColor: isActive ? theme.colors.surface2 : "transparent",
      }}
    >
      <View
        style={{
          width: 8,
          height: 8,
          borderRadius: 4,
          backgroundColor: dotColor,
          flexShrink: 0,
        }}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text
          numberOfLines={1}
          style={{
            color: theme.colors.foreground,
            fontSize: 13,
            fontWeight: isActive ? "600" : "500",
          }}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
            }}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function ProjectSection({
  reference,
  theme,
  active,
  navigation,
  lang = "en",
}: {
  reference: ProjectRef;
  theme: PluginSidebarViewProps["theme"];
  active: PluginSidebarViewProps["active"];
  navigation: PluginSidebarViewProps["navigation"];
  lang?: Language;
}) {
  const project = useProject(reference);
  const workspaces = useWorkspaces({
    where: (w) =>
      w.project?.key === reference.key && !w.pinnedAt && !w.background,
    orderBy: ["lastPromptAt", "desc"],
  });
  const [collapsed, setCollapsed] = useState(() =>
    collapsedProjects.has(reference.key),
  );

  const toggle = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      if (next) collapsedProjects.add(reference.key);
      else collapsedProjects.delete(reference.key);
      return next;
    });
  }, [reference.key]);

  const createWorkspace = useCallback(
    () => navigation.openProject(reference),
    [navigation, reference],
  );

  if (!project) return null;

  return (
    <View style={{ gap: 2 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 32,
          paddingLeft: 4,
          paddingRight: 2,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={project.displayName}
          accessibilityState={{ expanded: !collapsed }}
          onPress={toggle}
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingVertical: 6,
            paddingHorizontal: 4,
          }}
        >
          <Icon
            name={collapsed ? "ChevronRight" : "ChevronDown"}
            size={13}
            color={theme.colors.foregroundMuted}
          />
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              minWidth: 0,
              color: theme.colors.foregroundMuted,
              fontSize: 12,
              fontWeight: "600",
            }}
          >
            {project.displayName}
          </Text>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
              fontVariant: ["tabular-nums"],
            }}
          >
            {workspaces.length}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(lang, "sidebar.newWorkspace", {
            project: project.displayName,
          })}
          hitSlop={6}
          onPress={createWorkspace}
          style={{
            width: 28,
            height: 28,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 6,
          }}
        >
          <Icon name="Plus" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {!collapsed
        ? workspaces.map((workspaceRef) => (
            <WorkspaceRow
              key={workspaceRef.key}
              reference={workspaceRef}
              theme={theme}
              active={active}
              navigation={navigation}
            />
          ))
        : null}
    </View>
  );
}

export function WorkspacesSidebarPanel({
  theme,
  layout,
  active,
  navigation,
  lang = "en",
}: Pick<PluginSidebarViewProps, "theme" | "layout" | "active" | "navigation"> & {
  lang?: Language;
}) {
  const projects = useProjects({ orderBy: "displayName" });
  const pinned = useWorkspaces({
    where: (w) => Boolean(w.pinnedAt) && !w.background,
    orderBy: ["pinnedAt", "desc"],
  });

  const contentStyle = useMemo(
    () => ({
      paddingHorizontal: layout.compact ? 8 : 10,
      paddingVertical: 8,
      gap: 10,
    }),
    [layout.compact],
  );

  if (pinned.length === 0 && projects.length === 0) {
    return (
      <View
        style={{
          flex: 1,
          padding: 16,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          {t(lang, "sidebar.noWorkspaces")}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1 }}
      nestedScrollEnabled
      contentContainerStyle={contentStyle}
    >
      {pinned.length > 0 ? (
        <View style={{ gap: 2 }}>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: 11,
              fontWeight: "600",
              paddingHorizontal: 8,
              paddingVertical: 4,
            }}
          >
            {t(lang, "sidebar.pinned")}
          </Text>
          {pinned.map((workspaceRef) => (
            <WorkspaceRow
              key={workspaceRef.key}
              reference={workspaceRef}
              theme={theme}
              active={active}
              navigation={navigation}
            />
          ))}
        </View>
      ) : null}
      {projects.map((projectRef) => (
        <ProjectSection
          key={projectRef.key}
          reference={projectRef}
          theme={theme}
          active={active}
          navigation={navigation}
          lang={lang}
        />
      ))}
    </ScrollView>
  );
}
