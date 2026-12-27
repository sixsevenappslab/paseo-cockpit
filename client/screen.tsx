import type {
  AgentRef,
  PluginOpenScreenInput,
  PluginScreenProps,
  PluginSidebarItemProps,
  PluginSidebarViewProps,
  ProjectRef,
  WorkspaceRef,
} from "@getpaseo/plugin/client";
import {
  useAgents,
  useHosts,
  useProjects,
  useRpc,
  useSettings,
  useTranslation,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Animated,
  AppState,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ViewStyle,
} from "react-native";
import {
  overview,
  prefsGet,
  prefsSet,
  type PrefsT,
  type SectionKeyT,
  type SurfaceT,
} from "../shared/cockpit";
import { resolveLanguage, t, type Language } from "../shared/i18n";
import { cockpitSettings } from "../shared/settings";
import { useSessionActions } from "./actions";
import { cockpitTranslations } from "./translations";
import {
  ageLabel,
  harnessColumnsForWidth,
  REFRESH_MS,
  sidebarSessionCounts,
  type SidebarCountItem,
} from "./model";
import {
  decodeLiveAgentGroups,
  encodeLiveAgentGroup,
  getOptimisticWorkingSnapshot,
  liveAgentSignature,
  overlayLiveAgents,
  pruneConfirmedOptimistic,
  readLiveRunningSince,
  subscribeOptimisticWorking,
  syncLiveRunningSince,
} from "./live-state";
import { useMultiHostSessions } from "./remote-hosts";
import { QuotaSection, SessionsSection, SourceNotes } from "./sections";
import { resolveSidebarHost, type SidebarViewMode } from "./sidebar-view-model";
import { WorkspacesSidebarPanel } from "./workspaces-panel";

const WEB = Platform.OS === "web";
const SPIN_PERIOD_MS = 900;
const WEB_KEYFRAMES = [
  { transform: "rotate(0deg)" },
  { transform: "rotate(360deg)" },
];
const LIVE_REFETCH_DEBOUNCE_MS = 250;

const liveRunningSinceStore = new Map<string, Map<string, number>>();
const lastLiveSignatureByHost = new Map<string, string>();
const liveRefetchTimersByHost = new Map<
  string,
  ReturnType<typeof setTimeout>
>();
const overviewObserversByHost = new Map<string, number>();

interface WebDomNode {
  setAttribute?(name: string, value: string): void;
  animate?(
    keyframes: readonly Record<string, string>[],
    options: { duration: number; easing: string; iterations: number },
  ): { startTime: number | null; cancel(): void };
}

function useCockpitLanguage(): Language {
  const settings = useSettings(cockpitSettings);
  const { locale } = useTranslation(cockpitTranslations);
  const setting =
    settings.status === "ready" ? settings.values.language : "auto";
  return resolveLanguage(setting, locale);
}

export function useCockpitOverview(hostId: string, lang: Language = "en") {
  const fetchOverview = useRpc(overview);
  const cache = useQueryClient();
  const [active, setActive] = useState(AppState.currentState !== "background");

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) =>
      setActive(next !== "background"),
    );
    return () => sub.remove();
  }, []);

  const query = useQuery({
    queryKey: ["cockpit", hostId, "overview", lang],
    queryFn: () => fetchOverview({ locale: lang }),
    refetchInterval: active ? REFRESH_MS : false,
    enabled: active,
  });

  const hosts = useHosts();
  const hasKnownHost = hosts.some((entry) => entry.serverId === hostId);
  const liveAgentsQuery = useMemo(
    () => ({
      hosts: hasKnownHost || hostId !== "default" ? [hostId] : [],
      groupBy: encodeLiveAgentGroup,
    }),
    [hasKnownHost, hostId],
  );
  const liveGroups = useAgents(liveAgentsQuery);
  const liveById = useMemo(
    () => decodeLiveAgentGroups(liveGroups),
    [liveGroups],
  );
  const liveSignature = useMemo(() => liveAgentSignature(liveById), [liveById]);

  const subscribeOptimistic = useCallback(
    (listener: () => void) => subscribeOptimisticWorking(hostId, listener),
    [hostId],
  );
  const readOptimistic = useCallback(
    () => getOptimisticWorkingSnapshot(hostId),
    [hostId],
  );
  const optimisticWorkingById = useSyncExternalStore(
    subscribeOptimistic,
    readOptimistic,
    readOptimistic,
  );

  useEffect(() => {
    overviewObserversByHost.set(
      hostId,
      (overviewObserversByHost.get(hostId) ?? 0) + 1,
    );
    return () => {
      const remaining = (overviewObserversByHost.get(hostId) ?? 1) - 1;
      if (remaining > 0) {
        overviewObserversByHost.set(hostId, remaining);
        return;
      }
      overviewObserversByHost.delete(hostId);
      const pending = liveRefetchTimersByHost.get(hostId);
      if (pending) {
        clearTimeout(pending);
        liveRefetchTimersByHost.delete(hostId);
      }
      lastLiveSignatureByHost.delete(hostId);
      liveRunningSinceStore.delete(hostId);
    };
  }, [hostId]);

  useEffect(() => {
    const nowMs = Date.now();
    syncLiveRunningSince(
      liveRunningSinceStore,
      hostId,
      liveById,
      Math.floor(nowMs / 1000),
    );
    pruneConfirmedOptimistic(hostId, liveById, nowMs);

    if (!active) {
      const pending = liveRefetchTimersByHost.get(hostId);
      if (pending) {
        clearTimeout(pending);
        liveRefetchTimersByHost.delete(hostId);
      }
      return;
    }
    const prev = lastLiveSignatureByHost.get(hostId);
    if (prev === undefined) {
      lastLiveSignatureByHost.set(hostId, liveSignature);
      return;
    }
    if (prev === liveSignature) return;
    lastLiveSignatureByHost.set(hostId, liveSignature);
    const pending = liveRefetchTimersByHost.get(hostId);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      liveRefetchTimersByHost.delete(hostId);
      void cache.invalidateQueries({
        queryKey: ["cockpit", hostId, "overview"],
      });
    }, LIVE_REFETCH_DEBOUNCE_MS);
    liveRefetchTimersByHost.set(hostId, timer);
  }, [active, cache, hostId, liveById, liveSignature]);

  const data = useMemo(() => {
    if (!query.data) return query.data;
    return overlayLiveAgents(query.data, liveById, {
      nowMs: Date.now(),
      runningSinceById: readLiveRunningSince(liveRunningSinceStore, hostId),
      optimisticWorkingById,
      lang,
    });
  }, [hostId, lang, liveById, optimisticWorkingById, query.data]);

  return useMemo(
    () => ({
      data,
      isError: query.isError,
      refetch: query.refetch,
    }),
    [data, query.isError, query.refetch],
  );
}

/** Folded session groups of one surface; a tap folds at once and is saved on the host. */
export function useCollapsedSections(hostId: string, surface: SurfaceT) {
  const fetchPrefs = useRpc(prefsGet);
  const savePrefs = useRpc(prefsSet);
  const cache = useQueryClient();
  const key = ["cockpit", hostId, "prefs"];
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchPrefs({}),
    staleTime: 60_000,
  });
  const collapsed = query.data?.collapsed[surface] ?? [];
  const toggle = (section: SectionKeyT) => {
    // Read the cache, not the render closure: two quick taps must both count.
    const now = cache.getQueryData<PrefsT>(key)?.collapsed[surface] ?? [];
    const fold = !now.includes(section);
    cache.setQueryData<PrefsT>(key, (old) => {
      const prev = old ?? { collapsed: { screen: [], sidebar: [] } };
      const rest = prev.collapsed[surface].filter((k) => k !== section);
      return {
        collapsed: {
          ...prev.collapsed,
          [surface]: fold ? [...rest, section] : rest,
        },
      };
    });
    // The optimistic value is what the host stores; only a failure reloads the truth.
    savePrefs({ surface, section, collapsed: fold }).catch(
      () => void query.refetch(),
    );
  };
  // Until the saved folds load, a tap would start from an empty list: no folding yet.
  return { collapsed, toggle: query.data ? toggle : undefined };
}

function RunningSymbol({
  active,
  color,
  size = 12,
}: {
  active: boolean;
  color: string;
  size?: number;
}) {
  const spin = useRef(new Animated.Value(0)).current;
  const webNode = useRef<WebDomNode | null>(null);
  const setWebNode = useCallback((instance: unknown) => {
    webNode.current =
      instance && typeof instance === "object"
        ? (instance as WebDomNode)
        : null;
  }, []);

  useLayoutEffect(() => {
    if (!WEB || !active) return;
    const element = webNode.current;
    if (!element || typeof element.animate !== "function") return;
    const animation = element.animate(WEB_KEYFRAMES, {
      duration: SPIN_PERIOD_MS,
      easing: "linear",
      iterations: Number.POSITIVE_INFINITY,
    });
    animation.startTime = 0;
    return () => animation.cancel();
  }, [active]);

  useEffect(() => {
    if (WEB || !active) {
      spin.stopAnimation();
      spin.setValue(0);
      return;
    }
    spin.setValue(0);
    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: SPIN_PERIOD_MS,
        easing: Easing.linear,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, spin]);

  const mark = size - 2;
  const dot = 4;
  const stroke = 1.5;
  const circle: ViewStyle = {
    position: "absolute",
    left: (size - mark) / 2,
    top: (size - mark) / 2,
    width: mark,
    height: mark,
    borderRadius: mark / 2,
    borderWidth: stroke,
  };
  const arc: ViewStyle = {
    ...circle,
    borderColor: "transparent",
    borderTopColor: color,
    opacity: 0.95,
  };
  const rotation = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "360deg"],
  });

  return (
    <View
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View style={[circle, { borderColor: color, opacity: 0.3 }]} />
      {active ? (
        WEB ? (
          <View ref={setWebNode as never} style={arc} />
        ) : (
          <Animated.View style={[arc, { transform: [{ rotate: rotation }] }]} />
        )
      ) : null}
      <View
        style={{
          width: dot,
          height: dot,
          borderRadius: dot / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function SidebarCountBadge({
  item,
  theme,
}: {
  item: SidebarCountItem;
  theme: PluginSidebarItemProps["theme"];
}) {
  const anchor = useRef<View>(null);
  useLayoutEffect(() => {
    if (!WEB) return;
    const node = anchor.current as unknown as WebDomNode | null;
    node?.setAttribute?.("title", item.label);
  }, [item.label]);

  const c = theme.colors;
  const color =
    item.count === 0
      ? c.foregroundMuted
      : item.kind === "blocked"
        ? c.statusDanger
        : item.kind === "review"
          ? c.accent
          : item.kind === "working"
            ? c.statusSuccess
            : c.foregroundMuted;

  return (
    <View
      ref={anchor}
      testID={`cockpit-sidebar-count-${item.kind}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        opacity: item.count === 0 ? 0.45 : 1,
      }}
    >
      {item.kind === "blocked" ? (
        <Icon name="CircleAlert" size={12} color={color} />
      ) : item.kind === "review" ? (
        <View
          style={{
            width: 12,
            height: 12,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: color,
            }}
          />
        </View>
      ) : item.kind === "working" ? (
        <RunningSymbol active={item.count > 0} color={color} size={12} />
      ) : (
        <Icon name="CircleCheck" size={12} color={color} />
      )}
      <Text
        style={{
          fontSize: 11,
          fontWeight: item.count > 0 && item.kind !== "idle" ? "600" : "400",
          color,
          fontVariant: ["tabular-nums"],
        }}
      >
        {item.count}
      </Text>
    </View>
  );
}

/** Tracks the last installation host seen by Cockpit surfaces so SidebarView shares its cache key. */
let lastPluginHost: { id: string; label: string } | null = null;
/** Survives SidebarView remounting (e.g. closing and reopening the compact drawer). */
let sidebarViewMode: SidebarViewMode = "cockpit";

export function CockpitSidebarItem({
  host,
  theme,
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  useEffect(() => {
    lastPluginHost = host;
  }, [host.id, host.label]);

  const lang = useCockpitLanguage();
  const query = useCockpitOverview(host.id, lang);
  const counts = useMemo(
    () => (query.data ? sidebarSessionCounts(query.data.rows, lang) : null),
    [lang, query.data],
  );
  const onOpen = () => openScreen({ screenId: "main" });

  const visibleCounts = useMemo(
    () =>
      counts
        ? counts.items.filter((item) => item.kind !== "idle" && item.count > 0)
        : [],
    [counts],
  );
  const trailing = (
    <Pressable
      onPress={onOpen}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={
        counts
          ? t(lang, "sidebar.openCockpitCounts", {
              counts: counts.accessibilityLabel,
            })
          : t(lang, "sidebar.openCockpit")
      }
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingVertical: 4,
        marginVertical: -4,
      }}
    >
      {visibleCounts.map((item) => (
        <SidebarCountBadge key={item.kind} item={item} theme={theme} />
      ))}
      {visibleCounts.length === 0 ? (
        <Icon name="Maximize2" size={12} color={theme.colors.foregroundMuted} />
      ) : null}
    </Pressable>
  );

  return (
    <SidebarRow
      icon="LayoutDashboard"
      active={currentScreen?.screenId === "main"}
      trailing={trailing}
      onPress={onOpen}
    />
  );
}

export function CockpitSidebarView({
  theme,
  layout,
  active,
  navigation,
  openScreen,
}: PluginSidebarViewProps & {
  openScreen?: (input: PluginOpenScreenInput) => void;
}) {
  const [mode, setModeState] = useState<SidebarViewMode>(sidebarViewMode);
  const setMode = useCallback((next: SidebarViewMode) => {
    sidebarViewMode = next;
    setModeState(next);
  }, []);

  const lang = useCockpitLanguage();
  const hosts = useHosts();
  const host = useMemo(
    () => resolveSidebarHost(hosts, lastPluginHost),
    [hosts],
  );
  const query = useCockpitOverview(host.id, lang);

  const agentRefs = useAgents();
  const agentRefsRef = useRef<readonly AgentRef[]>(agentRefs);
  agentRefsRef.current = agentRefs;

  const workspaceRefs = useWorkspaces();
  const workspaceRefsRef = useRef<readonly WorkspaceRef[]>(workspaceRefs);
  workspaceRefsRef.current = workspaceRefs;

  const cockpitNavigation = useMemo<PluginScreenProps["navigation"]>(
    () => ({
      openAgent: ({ agentId, serverId }) => {
        const refs = agentRefsRef.current;
        const match =
          refs.find(
            (r) => r.id === agentId && (!serverId || r.hostId === serverId),
          ) ?? refs.find((r) => r.id === agentId);
        if (match) {
          navigation.openAgent(match);
          return;
        }
        openScreen?.({
          screenId: "main",
          params: { open: agentId, n: String(Date.now()) },
        });
      },
      openWorkspace: ({ workspaceId, serverId }) => {
        const refs = workspaceRefsRef.current;
        const match =
          refs.find(
            (r) => r.id === workspaceId && (!serverId || r.hostId === serverId),
          ) ?? refs.find((r) => r.id === workspaceId);
        if (match) {
          navigation.openWorkspace(match);
          return;
        }
        openScreen?.({ screenId: "main" });
      },
    }),
    [navigation, openScreen],
  );

  const c = theme.colors;
  const tabStyle = (selected: boolean): ViewStyle => ({
    flex: 1,
    minHeight: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: selected ? c.surface2 : "transparent",
  });

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          borderBottomWidth: 1,
          borderBottomColor: c.border,
          paddingHorizontal: 10,
          paddingVertical: 6,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            backgroundColor: c.surface1,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.border,
            padding: 2,
            gap: 2,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(lang, "sidebar.showCockpit")}
            accessibilityState={{ selected: mode === "cockpit" }}
            onPress={() => setMode("cockpit")}
            style={tabStyle(mode === "cockpit")}
          >
            <Icon
              name="LayoutDashboard"
              size={13}
              color={mode === "cockpit" ? c.foreground : c.foregroundMuted}
            />
            <Text
              numberOfLines={1}
              style={{
                fontSize: 12,
                fontWeight: mode === "cockpit" ? "600" : "500",
                color: mode === "cockpit" ? c.foreground : c.foregroundMuted,
              }}
            >
              Cockpit
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(lang, "sidebar.showWorkspaces")}
            accessibilityState={{ selected: mode === "workspaces" }}
            onPress={() => setMode("workspaces")}
            style={tabStyle(mode === "workspaces")}
          >
            <Icon
              name="FolderKanban"
              size={13}
              color={mode === "workspaces" ? c.foreground : c.foregroundMuted}
            />
            <Text
              numberOfLines={1}
              style={{
                fontSize: 12,
                fontWeight: mode === "workspaces" ? "600" : "500",
                color: mode === "workspaces" ? c.foreground : c.foregroundMuted,
              }}
            >
              Workspaces
            </Text>
          </Pressable>
        </View>
      </View>
      <View style={{ flex: 1 }}>
        {mode === "cockpit" ? (
          <CockpitBody
            theme={theme}
            compact
            lang={lang}
            surface="sidebar"
            host={host}
            navigation={cockpitNavigation}
            query={query}
          />
        ) : (
          <WorkspacesSidebarPanel
            theme={theme}
            layout={layout}
            active={active}
            navigation={navigation}
            lang={lang}
          />
        )}
      </View>
    </View>
  );
}

/**
 * Nonces of sidebar jumps already made. Back from the agent returns to the cockpit with the same
 * params; a consumed nonce keeps it there instead of jumping again.
 */
const OPENED_FROM_SIDEBAR = new Set<string>();

export function CockpitScreen(props: PluginScreenProps) {
  return <CockpitHost key={props.host.id} {...props} />;
}

function CockpitHost({
  theme,
  layout,
  host,
  navigation,
  params,
}: PluginScreenProps) {
  useEffect(() => {
    lastPluginHost = host;
  }, [host.id, host.label]);

  const lang = useCockpitLanguage();
  const query = useCockpitOverview(host.id, lang);
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <CockpitBody
        theme={theme}
        compact={layout.compact}
        lang={lang}
        surface="screen"
        host={host}
        navigation={navigation}
        query={query}
        params={params}
      />
    </View>
  );
}

function CockpitBody({
  theme,
  compact,
  lang,
  surface,
  host,
  navigation,
  query,
  params = {},
}: Pick<PluginScreenProps, "theme" | "host" | "navigation"> & {
  compact: boolean;
  lang: Language;
  surface: SurfaceT;
  query: ReturnType<typeof useCockpitOverview>;
  params?: PluginScreenProps["params"];
}) {
  const actions = useSessionActions(
    { theme, host, navigation },
    () => {
      void query.refetch();
    },
    lang,
  );
  const data = query.data;
  const sessions = useMultiHostSessions(data, host, lang);
  const projectRefs = useProjects();
  const projectsByKey = useMemo(() => {
    const map = new Map<string, ProjectRef>();
    for (const ref of projectRefs) {
      if (ref.hostId === host.id) {
        map.set(ref.id, ref);
      } else if (host.id === "default" && !map.has(ref.id)) {
        map.set(ref.id, ref);
      }
    }
    return map;
  }, [host.id, projectRefs]);
  const sectionsFold = useCollapsedSections(host.id, surface);
  const { width: windowWidth } = useWindowDimensions();
  const [contentWidth, setContentWidth] = useState<number | null>(null);
  const handleContentLayout = useCallback((event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    setContentWidth((prev) => (prev === next ? prev : next));
  }, []);
  const harnessColumns = harnessColumnsForWidth(
    contentWidth ?? windowWidth,
    compact || surface === "sidebar",
  );

  useEffect(() => {
    const { open: ref, n } = params;
    const rows = (sessions.overview ?? data)?.rows;
    if (!ref || !n || !rows || OPENED_FROM_SIDEBAR.has(n)) return;
    // A session newer than the cached poll waits for the next refetch.
    const row = rows.find((r) => r.source === "paseo" && r.ref === ref);
    if (!row) return;
    OPENED_FROM_SIDEBAR.add(n);
    void actions.open(row);
  }, [params, data, sessions.overview, actions]);

  const styles = useMemo(
    () => ({
      content: {
        padding: compact ? 12 : 24,
        gap: compact ? 8 : 12,
      },
      muted: { color: theme.colors.foregroundMuted, fontSize: 14 },
      error: { color: theme.colors.statusDanger, fontSize: 14 },
    }),
    [theme, compact],
  );

  const props = { theme, compact, lang };
  return (
    <ScrollView
      style={{ flex: 1 }}
      nestedScrollEnabled
      contentContainerStyle={styles.content}
    >
      <View
        onLayout={handleContentLayout}
        style={{ width: "100%", gap: compact ? 8 : 12 }}
      >
        {query.isError ? (
          <Text style={styles.error}>
            {data
              ? t(lang, "common.errorRefresh", {
                  age: ageLabel(Date.now() / 1000 - data.generatedAt, lang),
                })
              : t(lang, "common.errorLoad")}
          </Text>
        ) : null}
        {!data && !query.isError ? (
          <View>
            <Text style={styles.muted}>{t(lang, "common.loading")}</Text>
          </View>
        ) : null}
        {data ? (
          <>
            <SourceNotes {...props} overview={data} />
            <SessionsSection
              {...props}
              overview={sessions.overview ?? data}
              hosts={sessions.hosts}
              actions={actions}
              collapsed={sectionsFold.collapsed}
              onToggleSection={sectionsFold.toggle}
              projectsByKey={projectsByKey}
            />
            {actions.resumeControls()}
            <QuotaSection {...props} columns={harnessColumns} overview={data} />
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}
