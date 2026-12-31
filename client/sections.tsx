import type { PluginTheme } from "@getpaseo/plugin";
import type { ProjectRef } from "@getpaseo/plugin/client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { Icon, ProjectIcon } from "@getpaseo/plugin/client/ui";
import {
  HARNESS_NAMES,
  type AccountQuotaT,
  type HarnessName,
  type HarnessQuotaT,
  type HarnessSizeT,
  type LoginT,
  type OverviewT,
  type RowState,
  type RowT,
  type SectionKeyT,
} from "../shared/cockpit";
import {
  isStaleSnapshotDetail,
  isTurnFinishedDetail,
  t,
  type Language,
} from "../shared/i18n";
import { ActionButton, type useSessionActions } from "./actions";
import { SessionFilterBar } from "./filter-bar";
import {
  DEFAULT_FILTERS,
  applySessionFilters,
  clearSessionFilters,
  filtersCriteriaEqual,
  hasActiveFilters,
  sortRows,
  type HostOption,
  type SessionFilters,
  type StateFilter,
} from "./filters";
import { resolveHarnessBrand } from "./harness-logos";
import {
  actionDisabled,
  accountBalanceView,
  ageLabel,
  contextView,
  gitView,
  groupRows,
  harnessActivityView,
  harnessSizeLine,
  accountWindowView,
  quotaHarness,
  loginLabel,
  modelBadgeLabel,
  needsAttention,
  quotaView,
  sessionSettingsLabel,
  shortSessionPath,
  sourceNote,
  stateLabel,
  subagentsLabel,
  timeLabel,
} from "./model";

export interface SectionProps {
  theme: PluginTheme;
  compact: boolean;
  lang?: Language;
}

function useStyles(theme: PluginTheme, compact: boolean) {
  return useMemo(() => {
    const c = theme.colors;
    return {
      block: { gap: compact ? 6 : 8, marginBottom: compact ? 14 : 20 },
      heading: {
        color: c.foreground,
        fontSize: compact ? 16 : 18,
        fontWeight: "600" as const,
      },
      subheading: { color: c.foregroundMuted, fontSize: 13, marginTop: 4 },
      card: {
        backgroundColor: c.surface1,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 16,
        padding: compact ? 12 : 16,
        gap: 8,
      },
      title: { color: c.foreground, fontSize: 15, flexShrink: 1 },
      muted: { color: c.foregroundMuted, fontSize: 13, flexShrink: 1 },
      line: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        justifyContent: "space-between" as const,
        gap: 8,
      },
      warning: { color: c.statusWarning, fontSize: 13, flexShrink: 1 },
      dimmed: { opacity: 0.5 },
    };
  }, [theme, compact]);
}

function HarnessLogo({
  harness,
  size = 12,
}: {
  harness: string;
  size?: number;
}) {
  const brand = resolveHarnessBrand(harness);
  if (!brand) return null;
  return (
    <Image
      source={{ uri: brand.uri }}
      style={{ width: size, height: size, flexShrink: 0 }}
      resizeMode="contain"
      accessibilityLabel={brand.label}
    />
  );
}

function SessionTag({
  theme,
  label,
  color,
  icon,
}: {
  theme: PluginTheme;
  label: string;
  color: string;
  icon?: ReactNode;
}) {
  return (
    <View
      style={{
        alignSelf: "flex-start",
        maxWidth: "100%",
        flexShrink: 1,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 6,
        overflow: "hidden",
      }}
    >
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: color,
          opacity: 0.12,
        }}
      />
      {icon ?? (
        <View
          style={{
            width: 4,
            height: 4,
            borderRadius: 2,
            backgroundColor: color,
          }}
        />
      )}
      <Text
        numberOfLines={1}
        style={{
          color: theme.colors.foreground,
          fontSize: 11,
          fontWeight: "600",
          flexShrink: 1,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

function WorkspaceIcon({
  row,
  theme,
  projectRef,
  lang = "en",
}: {
  row: RowT;
  theme: PluginTheme;
  projectRef?: ProjectRef;
  lang?: Language;
}) {
  const name = row.project || row.workspace || t(lang, "common.session");
  const showProjectIcon = Boolean(projectRef && typeof ProjectIcon === "function");
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 20,
        height: 20,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 5,
        overflow: "hidden",
        backgroundColor: theme.colors.surface2,
      }}
    >
      {showProjectIcon && projectRef ? (
        <ProjectIcon project={projectRef} size={20} displayName={name} />
      ) : (
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: 11,
            fontWeight: "600",
          }}
        >
          {Array.from(name.trim())[0]?.toUpperCase() || "·"}
        </Text>
      )}
    </View>
  );
}

function stateColor(theme: PluginTheme, state: RowState): string {
  const c = theme.colors;
  switch (state) {
    case "waiting":
      return c.statusWarning;
    case "working":
      return c.statusSuccess;
    case "review":
      return c.accent;
    case "blocked":
    case "error":
      return c.statusDanger;
    default:
      return c.foregroundMuted;
  }
}

/** A failed source is always visible, with its reason; it is never dropped from the screen. */
export function SourceNotes({
  theme,
  compact,
  lang = "en",
  overview,
}: SectionProps & { overview: OverviewT }) {
  const s = useStyles(theme, compact);
  const quotaRefreshing = Boolean(
    overview.refreshing && isStaleSnapshotDetail(overview.sources.quota.detail),
  );
  const notes = (
    Object.entries(overview.sources) as [
      string,
      OverviewT["sources"]["paseo"],
    ][]
  )
    .map(([name, source]) => [name, sourceNote(source, lang)] as const)
    .filter(([, note]) => note !== null);
  if (notes.length === 0) return null;
  return (
    <View style={s.block}>
      {notes.map(([name, note]) => {
        const isSoftQuota = name === "quota" && quotaRefreshing;
        return (
          <Text key={name} style={isSoftQuota ? s.muted : s.warning}>
            {isSoftQuota
              ? `${name}: ${note} · ${t(lang, "common.backgroundUpdating")}`
              : `${name}: ${note}`}
          </Text>
        );
      })}
    </View>
  );
}

function QuickActionPill({
  label,
  primary = false,
  disabled = false,
  theme,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  theme: PluginTheme;
  accessibilityLabel?: string;
  onPress: () => void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 28,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: primary ? c.accent : c.border,
        backgroundColor: primary ? c.surface2 : c.surface0,
        justifyContent: "center",
        alignItems: "center",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          fontWeight: "600",
          color: primary ? c.accent : c.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SessionRow({
  theme,
  compact,
  lang = "en",
  row,
  nowS,
  actions,
  projectRef,
  showHost = false,
}: SectionProps & {
  row: RowT;
  nowS: number;
  actions: ReturnType<typeof useSessionActions>;
  projectRef?: ProjectRef;
  showHost?: boolean;
}) {
  const s = useStyles(theme, compact);
  const subagents = subagentsLabel(row, lang);
  const context = contextView(row, lang);
  const settings = sessionSettingsLabel(row, lang)?.split(" · ") ?? [];
  const reasoningPrefix = t(lang, "settings.reasoning", { value: "" });
  const c = theme.colors;
  const paseo = row.source === "paseo";
  const remote = Boolean(row.host?.remote);
  const selected = !remote && actions.selected.includes(row.ref);
  const brand = resolveHarnessBrand(row.harness);
  const providerColor = brand?.color ?? c.accent;
  const contextColor =
    context.percent !== null && context.percent >= 95
      ? c.statusDanger
      : context.percent !== null && context.percent >= 80
        ? c.statusWarning
        : c.statusSuccess;
  const statusLabel =
    row.state === "blocked"
      ? t(lang, "state.blockedShort")
      : stateLabel(row.state, lang);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const replyHint = row.replyHint ?? null;
  const replyHintColor =
    replyHint?.kind === "ok" || replyHint?.kind === "continue"
      ? c.accent
      : c.statusWarning;
  const canQuickAct =
    paseo && Boolean(replyHint) && !actionDisabled(row, "message", lang);
  const shortTime = timeLabel(row, nowS, lang)
    .replace(/^(?:stopped |parada )/, "")
    .replace(/^(?:working for |trabaja desde )/, "");
  return (
    <View
      style={[
        s.card,
        {
          paddingVertical: compact ? 8 : 10,
          paddingHorizontal: compact ? 10 : 12,
          borderRadius: 12,
          gap: 4,
          borderLeftWidth: 3,
          borderLeftColor: stateColor(theme, row.state),
        },
        selected
          ? {
              borderColor: c.accent,
              borderLeftColor: c.accent,
              backgroundColor: c.surface2,
            }
          : null,
      ]}
    >
      <View style={{ gap: 4 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          {paseo && !remote ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityLabel={t(lang, "sessions.selectA11y", {
                name: row.name,
              })}
              accessibilityState={{
                checked: selected,
                disabled: actions.busy,
              }}
              disabled={actions.busy}
              hitSlop={8}
              onPress={() => actions.toggle(row)}
              style={{
                minHeight: 24,
                width: 20,
                flexShrink: 0,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  color: selected ? c.accent : c.foregroundMuted,
                  fontSize: 16,
                }}
              >
                {selected ? "☑" : "☐"}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(lang, "sessions.openA11y", {
              name: row.name,
            })}
            accessibilityState={{ disabled: !paseo || actions.busy }}
            disabled={!paseo || actions.busy}
            onPress={() => void actions.open(row)}
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            <View
              style={{
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
              }}
            >
              <WorkspaceIcon
                row={row}
                theme={theme}
                projectRef={projectRef}
                lang={lang}
              />
              <Text
                numberOfLines={1}
                style={{
                  color: c.foreground,
                  fontSize: compact ? 13 : 14,
                  fontWeight: "600",
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {[
                  ...new Set([row.project, row.workspace].filter(Boolean)),
                ].join(" / ") || t(lang, "common.session")}
              </Text>
              {!compact ? (
                <Text
                  numberOfLines={1}
                  style={{
                    color: c.foregroundMuted,
                    fontSize: 11,
                    flexShrink: 0,
                  }}
                >
                  {shortTime}
                </Text>
              ) : null}
            </View>
            {!compact ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  flexShrink: 0,
                }}
              >
                {replyHint ? (
                  <SessionTag
                    theme={theme}
                    label={replyHint.label}
                    color={replyHintColor}
                  />
                ) : null}
                <SessionTag
                  theme={theme}
                  label={statusLabel}
                  color={stateColor(theme, row.state)}
                />
              </View>
            ) : null}
          </Pressable>
          {paseo && !remote ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(lang, "sessions.commands", {
                name: row.name,
              })}
              accessibilityState={{ expanded: commandsOpen }}
              hitSlop={8}
              onPress={() => setCommandsOpen((open) => !open)}
              style={{
                minHeight: 24,
                minWidth: 24,
                flexShrink: 0,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 6,
                borderWidth: 1,
                borderColor: commandsOpen ? c.accent : c.border,
              }}
            >
              <Text
                style={{
                  color: commandsOpen ? c.accent : c.foregroundMuted,
                  fontSize: 13,
                  fontWeight: "600",
                }}
              >
                /
              </Text>
            </Pressable>
          ) : null}
        </View>
        <View style={{ minWidth: 0, gap: 3 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(lang, "sessions.openA11y", {
              name: row.name,
            })}
            accessibilityState={{ disabled: !paseo || actions.busy }}
            disabled={!paseo || actions.busy}
            onPress={() => void actions.open(row)}
            style={{ gap: 4 }}
          >
            {compact ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 4,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  <SessionTag
                    theme={theme}
                    label={statusLabel}
                    color={stateColor(theme, row.state)}
                  />
                  {replyHint ? (
                    <SessionTag
                      theme={theme}
                      label={replyHint.label}
                      color={replyHintColor}
                    />
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    color: c.foregroundMuted,
                    fontSize: 11,
                    flexShrink: 0,
                  }}
                >
                  {shortTime}
                </Text>
              </View>
            ) : null}
            {row.summary ? (
              <Text
                style={{
                  color: c.foregroundMuted,
                  fontSize: 11,
                  lineHeight: 14,
                }}
                numberOfLines={3}
                ellipsizeMode="tail"
                accessibilityLabel={t(lang, "sessions.summaryA11y")}
              >
                {row.summary}
              </Text>
            ) : null}
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 5,
              }}
            >
              <SessionTag
                theme={theme}
                icon={
                  brand ? (
                    <HarnessLogo harness={row.harness} size={12} />
                  ) : undefined
                }
                label={[
                  row.model ? modelBadgeLabel(row.model) : row.harness,
                  settings
                    .find((label) => label.startsWith(reasoningPrefix))
                    ?.slice(reasoningPrefix.length),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                color={providerColor}
              />
              {paseo && (context.percent !== null || context.maxMillions) ? (
                <Text
                  numberOfLines={1}
                  style={{ color: c.foregroundMuted, fontSize: 11 }}
                  accessibilityLabel={context.label}
                >
                  {context.percent !== null ? (
                    <Text style={{ color: contextColor, fontWeight: "600" }}>
                      {`${Math.round(context.percent)}%`}
                    </Text>
                  ) : null}
                  {context.percent !== null && context.maxMillions
                    ? ` · ${context.maxMillions}`
                    : context.maxMillions}
                </Text>
              ) : null}
              {(showHost || remote) && row.host ? (
                <SessionTag
                  theme={theme}
                  icon={<Icon name="Server" size={10} color={c.foregroundMuted} />}
                  label={row.host.label}
                  color={c.foregroundMuted}
                />
              ) : null}
              {row.subagents !== 0 ? (
                <SessionTag
                  theme={theme}
                  label={subagents ?? t(lang, "subagents.unknown")}
                  color={c.accent}
                />
              ) : null}
              {paseo && (row.githubRepo || row.branch) ? (
                <GitLine theme={theme} row={row} lang={lang} />
              ) : paseo && row.cwd ? (
                <Text
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  accessibilityLabel={t(lang, "sessions.folderA11y", {
                    cwd: row.cwd,
                  })}
                  style={{
                    color: c.foregroundMuted,
                    fontSize: 11,
                    flexShrink: 1,
                  }}
                >
                  {shortSessionPath(row.cwd)}
                </Text>
              ) : null}
            </View>
          </Pressable>
          {row.detail &&
          row.state !== "idle" &&
          !isTurnFinishedDetail(row.detail) ? (
            <Text
              style={[
                s.muted,
                { fontSize: 11 },
                needsAttention(row)
                  ? { color: stateColor(theme, row.state) }
                  : null,
              ]}
              numberOfLines={2}
            >
              {row.detail}
            </Text>
          ) : null}
          {!paseo ? (
            <Text style={[s.muted, { fontSize: 11 }]}>
              {t(lang, "sessions.tmuxReadOnly")}
            </Text>
          ) : null}
          {commandsOpen && !remote ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingTop: 2,
              }}
            >
              {[
                ...actions.customShortcuts.map((shortcut) => ({
                  key: `shortcut:${shortcut.id}`,
                  label: shortcut.label,
                  action: "shortcut" as const,
                  command: shortcut,
                })),
                {
                  key: "clear",
                  label: "/clear",
                  action: "clear" as const,
                  command: "clear" as const,
                },
                {
                  key: "exit",
                  label: "/exit",
                  action: "archive" as const,
                  command: "archive" as const,
                },
              ].map((item) => (
                <QuickActionPill
                  key={item.key}
                  label={item.label}
                  disabled={
                    actions.busy ||
                    Boolean(actionDisabled(row, item.action, lang))
                  }
                  theme={theme}
                  accessibilityLabel={t(lang, "sessions.commandA11y", {
                    command: item.label,
                    name: row.name,
                  })}
                  onPress={() => {
                    setCommandsOpen(false);
                    actions.runCommand(row, item.command);
                  }}
                />
              ))}
            </View>
          ) : null}
          {canQuickAct && replyHint ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                paddingTop: 2,
              }}
            >
              {replyHint.kind === "options" && replyHint.options?.length
                ? replyHint.options.map((opt, idx) => (
                    <QuickActionPill
                      key={opt}
                      label={t(lang, "sessions.quickOption", { opt })}
                      primary={idx === 0}
                      disabled={actions.busy}
                      theme={theme}
                      accessibilityLabel={t(lang, "sessions.quickOptionA11y", {
                        opt,
                        name: row.name,
                      })}
                      onPress={() => actions.quickMessage(row, opt)}
                    />
                  ))
                : null}
              <QuickActionPill
                label={t(lang, "sessions.quickOk")}
                primary={replyHint.kind === "ok"}
                disabled={
                  actions.busy || Boolean(actionDisabled(row, "ok", lang))
                }
                theme={theme}
                accessibilityLabel={t(lang, "sessions.quickOkA11y", {
                  name: row.name,
                })}
                onPress={() => actions.quickAction("ok", row)}
              />
              <QuickActionPill
                label={t(lang, "sessions.quickContinue")}
                primary={replyHint.kind === "continue"}
                disabled={
                  actions.busy || Boolean(actionDisabled(row, "continue", lang))
                }
                theme={theme}
                accessibilityLabel={t(lang, "sessions.quickContinueA11y", {
                  name: row.name,
                })}
                onPress={() => actions.quickAction("continue", row)}
              />
              <QuickActionPill
                label={t(lang, "sessions.quickReply")}
                primary={
                  replyHint.kind === "question" ||
                  replyHint.kind === "input" ||
                  (replyHint.kind === "options" && !replyHint.options?.length)
                }
                disabled={actions.busy}
                theme={theme}
                accessibilityLabel={t(lang, "sessions.quickReplyA11y", {
                  name: row.name,
                })}
                onPress={() => actions.openReply(row)}
              />
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function GitLine({
  theme,
  row,
  lang = "en",
}: {
  theme: PluginTheme;
  row: RowT;
  lang?: Language;
}) {
  const c = theme.colors;
  const git = gitView(row, lang);
  const tone = {
    success: c.statusSuccess,
    muted: c.foregroundMuted,
    accent: c.accent,
    danger: c.statusDanger,
  };
  return (
    <View
      accessibilityLabel={[
        git.repo
          ? t(lang, "git.repoLabel", { repo: row.githubRepo ?? git.repo })
          : null,
        git.branch ? t(lang, "git.branchLabel", { branch: git.branch }) : null,
        git.pr?.accessibilityLabel ?? null,
      ]
        .filter(Boolean)
        .join(", ")}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {git.repo ? (
        <Text
          numberOfLines={1}
          style={{ color: c.foregroundMuted, fontSize: 11, flexShrink: 2 }}
        >
          {git.repo}
        </Text>
      ) : null}
      {git.branch ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 3,
            flexShrink: 1,
            minWidth: 0,
            paddingHorizontal: 5,
            paddingVertical: 1,
            borderRadius: 6,
            backgroundColor: c.surface2,
          }}
        >
          <Icon name="GitBranch" size={11} color={c.accent} />
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ color: c.foreground, fontSize: 11, flexShrink: 1 }}
          >
            {git.branch}
          </Text>
        </View>
      ) : null}
      {git.pr ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
          <Icon name={git.pr.icon} size={11} color={tone[git.pr.tone]} />
          <Text
            style={{
              color: tone[git.pr.tone],
              fontSize: 11,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {git.pr.label}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const APPLIED_FILTER_NONCES = new Set<string>();

export function SessionsSection({
  theme,
  compact,
  lang = "en",
  overview,
  hosts = [],
  actions,
  collapsed = [],
  onToggleSection,
  projectsByKey,
  externalStates,
}: SectionProps & {
  overview: OverviewT;
  hosts?: readonly HostOption[];
  actions: ReturnType<typeof useSessionActions>;
  collapsed?: readonly SectionKeyT[];
  onToggleSection?: (key: SectionKeyT) => void;
  projectsByKey?: ReadonlyMap<string, ProjectRef>;
  externalStates?: { states: StateFilter[]; nonce: string } | null;
}) {
  const s = useStyles(theme, compact);
  const [filters, setFilters] = useState<SessionFilters>(DEFAULT_FILTERS);
  useEffect(() => {
    if (!externalStates || APPLIED_FILTER_NONCES.has(externalStates.nonce))
      return;
    if (APPLIED_FILTER_NONCES.size >= 200) {
      APPLIED_FILTER_NONCES.delete(APPLIED_FILTER_NONCES.values().next().value!);
    }
    APPLIED_FILTER_NONCES.add(externalStates.nonce);
    actions.clearSelection();
    setFilters((prev) => ({
      ...DEFAULT_FILTERS,
      sort: prev.sort,
      states: externalStates.states,
    }));
  }, [externalStates, actions]);
  const { rows, matchedCount, selectedOutsideFilter } = applySessionFilters(
    overview.rows,
    filters,
    actions.selected,
    overview.generatedAt,
  );
  const filtered = hasActiveFilters(filters);
  const sections = filters.sort === "priority" ? groupRows(rows, lang) : [];
  const flatRows = filters.sort === "priority" ? [] : sortRows(rows, filters.sort);
  const paseoUnknown = overview.sources.paseo.status === "unknown";
  const updateFilters = (next: SessionFilters) => {
    if (!filtersCriteriaEqual(filters, next)) {
      actions.clearSelection();
    }
    setFilters(next);
  };
  return (
    <View style={s.block}>
      <SessionFilterBar
        theme={theme}
        compact={compact}
        lang={lang}
        filters={filters}
        onChange={updateFilters}
        allRows={overview.rows}
        hosts={hosts}
        matchedCount={matchedCount}
        disabled={actions.busy}
      />
      {selectedOutsideFilter ? (
        <Text style={s.warning}>
          {t(lang, "sessions.selectedOutsideFilter", {
            n: selectedOutsideFilter,
          })}
        </Text>
      ) : null}
      {actions.bulkControls(rows, compact)}
      {rows.length === 0 ? (
        // "No sessions" and "could not ask" are different answers.
        paseoUnknown ? (
          <Text style={s.muted}>{t(lang, "sessions.emptyUnknown")}</Text>
        ) : filtered ? (
          <View style={{ gap: 8, alignItems: "flex-start" }}>
            <Text style={s.muted}>{t(lang, "filters.emptyFiltered")}</Text>
            <ActionButton
              label={t(lang, "filters.clearAll")}
              theme={theme}
              disabled={actions.busy}
              onPress={() => updateFilters(clearSessionFilters(filters))}
            />
          </View>
        ) : (
          <Text style={s.muted}>{t(lang, "sessions.emptyAll")}</Text>
        )
      ) : filters.sort !== "priority" ? (
        <View style={{ gap: compact ? 6 : 8 }}>
          {flatRows.map((row) => (
            <SessionRow
              key={`${row.host?.id ?? ""}:${row.source}:${row.ref}`}
              theme={theme}
              compact={compact}
              lang={lang}
              row={row}
              actions={actions}
              nowS={overview.generatedAt}
              showHost={hosts.length > 1}
              projectRef={
                row.projectKey ? projectsByKey?.get(row.projectKey) : undefined
              }
            />
          ))}
        </View>
      ) : (
        sections.map((section) => (
          <View key={section.key} style={s.block}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                expanded: !collapsed.includes(section.key),
              }}
              accessibilityLabel={t(lang, "sessions.sectionA11y", {
                title: section.title,
                n: section.rows.length,
              })}
              disabled={!onToggleSection}
              onPress={() => onToggleSection?.(section.key)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                minHeight: 36,
              }}
            >
              {onToggleSection ? (
                <Icon
                  name={
                    collapsed.includes(section.key)
                      ? "ChevronRight"
                      : "ChevronDown"
                  }
                  size={14}
                  color={theme.colors.foregroundMuted}
                />
              ) : null}
              <Text
                style={s.subheading}
              >{`${section.title} (${section.rows.length})`}</Text>
              {collapsed.includes(section.key) &&
              section.rows.some(
                (row) =>
                  row.source === "paseo" &&
                  !row.host?.remote &&
                  actions.selected.includes(row.ref),
              ) ? (
                <Text style={[s.muted, { fontSize: 11 }]}>
                  {t(lang, "sessions.withSelected")}
                </Text>
              ) : null}
            </Pressable>
            {(collapsed.includes(section.key) ? [] : section.rows).map(
              (row) => (
                <SessionRow
                  key={`${row.host?.id ?? ""}:${row.source}:${row.ref}`}
                  theme={theme}
                  compact={compact}
                  lang={lang}
                  row={row}
                  actions={actions}
                  nowS={overview.generatedAt}
                  showHost={hosts.length > 1}
                  projectRef={
                    row.projectKey ? projectsByKey?.get(row.projectKey) : undefined
                  }
                />
              ),
            )}
          </View>
        ))
      )}
    </View>
  );
}

function AccountQuotaBlock({
  account,
  theme,
  nowMs,
  lang = "en",
}: {
  account: AccountQuotaT;
  theme: PluginTheme;
  nowMs: number;
  lang?: Language;
}) {
  const s = useStyles(theme, false);
  const fetchedMs = Date.parse(account.fetchedAt);
  const fresh = Number.isFinite(fetchedMs) && nowMs - fetchedMs < 15 * 60_000;
  const available =
    account.status === "available" && (account.refresh === "manual" || fresh);
  const balances = account.balances ?? [];
  return (
    <View
      style={{
        gap: 7,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        paddingTop: 10,
      }}
    >
      <Text style={{ ...s.title, fontSize: 13, fontWeight: "600" }}>
        {[account.sourceLabel, account.planLabel].filter(Boolean).join(" · ")}
      </Text>
      {account.accountLabel ? (
        <Text numberOfLines={1} ellipsizeMode="middle" style={s.muted}>
          {account.accountLabel}
        </Text>
      ) : null}
      {account.status === "not_fetched" ? (
        <Text style={s.muted}>{t(lang, "quota.notFetched")}</Text>
      ) : !available ? (
        <Text style={s.warning}>
          {!fresh
            ? t(lang, "quota.stale")
            : account.status === "error"
              ? t(lang, "quota.error")
              : t(lang, "quota.unavailable")}
        </Text>
      ) : account.windows.length === 0 && balances.length === 0 ? (
        <Text style={s.muted}>{t(lang, "quota.noWindows")}</Text>
      ) : (
        <>
          {account.windows.map((window) => {
            const view = accountWindowView(window, nowMs, lang);
            const color =
              view.used == null
                ? theme.colors.foregroundMuted
                : view.used >= 95
                  ? theme.colors.statusDanger
                  : view.used >= 80
                    ? theme.colors.statusWarning
                    : theme.colors.statusSuccess;
            return (
              <View key={window.id} style={{ gap: 4 }}>
                <Text style={s.muted}>{view.label}</Text>
                <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
                  {view.value}
                </Text>
                {view.used !== null ? (
                  <View
                    accessibilityRole="progressbar"
                    accessibilityLabel={t(lang, "quota.progressA11y", {
                      source: account.sourceLabel,
                      label: view.label,
                    })}
                    accessibilityValue={{
                      min: 0,
                      max: 100,
                      now: Math.min(100, view.used),
                    }}
                    style={{
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: theme.colors.surface2,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        height: 6,
                        width: `${Math.min(100, view.used)}%`,
                        backgroundColor: color,
                      }}
                    />
                  </View>
                ) : null}
                {view.reset ? <Text style={s.muted}>{view.reset}</Text> : null}
              </View>
            );
          })}
          {balances.map((balance) => {
            const view = accountBalanceView(balance, nowMs, lang);
            const color =
              view.tone === "danger"
                ? theme.colors.statusDanger
                : view.tone === "warning"
                  ? theme.colors.statusWarning
                  : view.tone === "ok"
                    ? theme.colors.statusSuccess
                    : view.usedPct === null
                      ? theme.colors.foregroundMuted
                      : view.usedPct >= 95
                        ? theme.colors.statusDanger
                        : view.usedPct >= 80
                          ? theme.colors.statusWarning
                          : theme.colors.statusSuccess;
            return (
              <View key={balance.id} style={{ gap: 4 }}>
                <Text style={s.muted}>{view.label}</Text>
                <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
                  {view.value}
                </Text>
                {view.usedPct !== null ? (
                  <View
                    accessibilityRole="progressbar"
                    accessibilityLabel={t(lang, "quota.progressA11y", {
                      source: account.sourceLabel,
                      label: view.label,
                    })}
                    accessibilityValue={{
                      min: 0,
                      max: 100,
                      now: Math.min(100, Math.max(0, view.usedPct)),
                    }}
                    style={{
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: theme.colors.surface2,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        height: 6,
                        width: `${Math.min(100, Math.max(0, view.usedPct))}%`,
                        backgroundColor: color,
                      }}
                    />
                  </View>
                ) : null}
                {view.reset ? <Text style={s.muted}>{view.reset}</Text> : null}
              </View>
            );
          })}
        </>
      )}
    </View>
  );
}

function HarnessOverviewCard({
  theme,
  compact,
  lang = "en",
  fillHeight = false,
  harness,
  q,
  login,
  size,
  rows,
  paseoStatus,
  ageS,
  accounts,
  nowS,
  refreshing,
  usageEnabled,
}: SectionProps & {
  fillHeight?: boolean;
  harness: HarnessName;
  q: HarnessQuotaT | undefined;
  login: LoginT | undefined;
  size: HarnessSizeT | undefined;
  rows: readonly RowT[];
  paseoStatus: OverviewT["sources"]["paseo"]["status"];
  ageS: number | null;
  accounts: AccountQuotaT[];
  nowS: number;
  refreshing: boolean;
  usageEnabled: boolean;
}) {
  const s = useStyles(theme, compact);
  const nowMs = nowS * 1000;
  const hasOfficial = accounts.some(
    (a) =>
      a.status === "available" &&
      (a.refresh === "manual" || nowMs - Date.parse(a.fetchedAt) < 15 * 60_000),
  );
  const fallbackQuota: HarnessQuotaT = q ?? {
    harness,
    status: "unknown",
    detail: t(lang, "quota.noUsageData"),
    dataUntil: null,
    windows: null,
  };
  const softStaleRefresh =
    usageEnabled &&
    refreshing &&
    fallbackQuota.status === "unknown" &&
    isStaleSnapshotDetail(fallbackQuota.detail);
  const view = usageEnabled ? quotaView(fallbackQuota, ageS, lang) : null;
  const activity = harnessActivityView(rows, harness, nowS, paseoStatus, lang);
  const brand = resolveHarnessBrand(harness);
  const activeModels = [
    ...new Set(
      rows
        .filter((r) => r.harness === harness && r.model)
        .map((r) => modelBadgeLabel(r.model!)),
    ),
  ];
  const maxCtxPrefix = t(lang, "harness.activityMaxCtx", { pct: 0 }).split(
    "0",
  )[0];
  const contextPart = activity.modelsLine
    ?.split(" · ")
    .find((part) => part.startsWith(maxCtxPrefix));
  const extraActivityLine = [contextPart, activity.lastActivityLine]
    .filter(Boolean)
    .join(" · ");
  const loginColor =
    !login || login.status === "desconocido"
      ? theme.colors.foregroundMuted
      : login.status === "ok"
        ? theme.colors.statusSuccess
        : theme.colors.statusDanger;
  return (
    <View
      style={[
        s.card,
        fillHeight ? { flex: 1, justifyContent: "space-between" } : null,
        view?.dimmed && !hasOfficial ? s.dimmed : null,
      ]}
    >
      <View style={{ gap: 8 }}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              flexShrink: 1,
              minWidth: 0,
            }}
          >
            <HarnessLogo harness={harness} size={16} />
            <Text
              numberOfLines={1}
              style={{ ...s.title, fontWeight: "600", minWidth: 0 }}
            >
              {harness}
            </Text>
          </View>
          <SessionTag
            theme={theme}
            label={t(lang, "quota.loginBadge", {
              status: login
                ? loginLabel(login.status, lang)
                : t(lang, "common.unknown"),
            })}
            color={loginColor}
          />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={s.muted}>{activity.sessionsLine}</Text>
          {activeModels.length > 0 ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 5,
              }}
            >
              {activeModels.map((model) => (
                <SessionTag
                  key={model}
                  theme={theme}
                  icon={
                    brand ? (
                      <HarnessLogo harness={harness} size={12} />
                    ) : undefined
                  }
                  label={model}
                  color={brand?.color ?? theme.colors.accent}
                />
              ))}
            </View>
          ) : null}
          {extraActivityLine ? (
            <Text style={s.muted}>{extraActivityLine}</Text>
          ) : null}
        </View>
        {accounts.map((account) => (
          <AccountQuotaBlock
            key={account.id}
            account={account}
            theme={theme}
            nowMs={nowMs}
            lang={lang}
          />
        ))}
        {accounts.length === 0 ? (
          <Text style={s.muted}>{t(lang, "quota.accountUnavailable")}</Text>
        ) : null}
        {view && view.lines.length > 0 ? (
          <View
            style={{
              gap: 4,
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
              paddingTop: 8,
            }}
          >
            <View style={s.line}>
              <Text style={{ ...s.muted, fontWeight: "600" }}>
                {t(lang, "quota.tokensTitle")}
              </Text>
              {fallbackQuota.dataUntil !== null ? (
                <Text style={s.muted}>
                  {t(lang, "quota.lastRecord", {
                    age: ageLabel(nowS - fallbackQuota.dataUntil, lang),
                  })}
                </Text>
              ) : null}
            </View>
            {view.lines.map((line) => (
              <View key={line.label} style={s.line}>
                <Text style={s.muted}>{line.label}</Text>
                <Text style={s.muted}>{line.value}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {view?.note && (!hasOfficial || fallbackQuota.status === "unknown") ? (
          <Text
            style={
              fallbackQuota.status === "unknown" && !softStaleRefresh
                ? s.warning
                : s.muted
            }
          >
            {softStaleRefresh
              ? `${view.note} · ${t(lang, "common.updatingShort")}`
              : view.note}
          </Text>
        ) : null}
      </View>
      <View
        style={{
          gap: 4,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          paddingTop: 8,
        }}
      >
        <View style={s.line}>
          <Text style={s.muted}>{t(lang, "quota.cliLogin")}</Text>
          <Text style={s.muted}>
            {login
              ? `${loginLabel(login.status, lang)} · ${login.detail}`
              : t(lang, "common.unknown")}
          </Text>
        </View>
        <View style={s.line}>
          <Text style={s.muted}>{t(lang, "quota.sizeAndConfig")}</Text>
          <Text style={s.muted}>
            {size ? harnessSizeLine(size, lang) : t(lang, "common.unknown")}
          </Text>
        </View>
      </View>
    </View>
  );
}

export function QuotaSection({
  theme,
  compact,
  lang = "en",
  columns: columnsProp,
  overview,
}: SectionProps & { columns?: 1 | 2 | 4; overview: OverviewT }) {
  const s = useStyles(theme, compact);
  const columns = columnsProp ?? (compact ? 1 : 4);
  const usageEnabled = overview.sources.quota.status !== "disabled";
  const ageS = overview.sources.quota.ageSeconds ?? null;
  const reports = overview.accountQuotas?.reports ?? [];
  const quotas = overview.quota ?? [];
  const logins = overview.logins ?? [];
  const sizes = overview.harness ?? [];
  const nowS = overview.generatedAt;
  const nowMs = nowS * 1000;
  const renderCard = (harness: HarnessName) => (
    <HarnessOverviewCard
      key={harness}
      theme={theme}
      compact={compact || columns === 4}
      lang={lang}
      fillHeight={columns > 1}
      harness={harness}
      q={quotas.find((item) => item.harness === harness)}
      login={logins.find((item) => item.cli === harness)}
      size={sizes.find((item) => item.harness === harness)}
      rows={overview.rows}
      paseoStatus={overview.sources.paseo.status}
      ageS={ageS}
      nowS={nowS}
      refreshing={Boolean(overview.refreshing)}
      usageEnabled={usageEnabled}
      accounts={reports.filter(
        (account) => quotaHarness(account.sourceId) === harness,
      )}
    />
  );
  return (
    <View style={s.block}>
      <Text style={s.heading}>{t(lang, "quota.heading")}</Text>
      <Text style={s.muted}>
        {usageEnabled
          ? ageS !== null
            ? t(lang, "quota.subtitleWithAge", { age: ageLabel(ageS, lang) })
            : t(lang, "quota.subtitleWithUsage")
          : t(lang, "quota.subtitleOfficial")}
      </Text>
      {usageEnabled &&
      overview.sources.quota.status === "ok" &&
      overview.sources.quota.detail ? (
        <Text style={s.warning}>
          {t(lang, "quota.refreshFailedPrefix", {
            detail: overview.sources.quota.detail,
          })}
        </Text>
      ) : null}
      {usageEnabled && overview.refreshing ? (
        <Text style={s.muted}>{t(lang, "quota.refreshingBackground")}</Text>
      ) : null}
      {overview.accountQuotas?.detail ? (
        <Text style={s.warning}>{overview.accountQuotas.detail}</Text>
      ) : null}
      {columns === 4 ? (
        <View
          testID="cockpit-harness-grid-4"
          style={{
            flexDirection: "row",
            alignItems: "stretch",
            gap: 12,
          }}
        >
          {HARNESS_NAMES.map((harness) => (
            <View key={harness} style={{ flex: 1, minWidth: 0 }}>
              {renderCard(harness)}
            </View>
          ))}
        </View>
      ) : columns === 2 ? (
        <View testID="cockpit-harness-grid-2" style={{ gap: 12 }}>
          {[HARNESS_NAMES.slice(0, 2), HARNESS_NAMES.slice(2, 4)].map(
            (pair, rowIdx) => (
              <View
                key={rowIdx}
                style={{
                  flexDirection: "row",
                  alignItems: "stretch",
                  gap: 12,
                }}
              >
                {pair.map((harness) => (
                  <View key={harness} style={{ flex: 1, minWidth: 0 }}>
                    {renderCard(harness)}
                  </View>
                ))}
              </View>
            ),
          )}
        </View>
      ) : (
        HARNESS_NAMES.map((harness) => renderCard(harness))
      )}
      {reports
        .filter(
          (account) =>
            !quotaHarness(account.sourceId) &&
            (account.windows.length > 0 ||
              (account.balances?.length ?? 0) > 0),
        )
        .map((account) => (
          <View key={account.id} style={s.card}>
            <AccountQuotaBlock
              account={account}
              theme={theme}
              nowMs={nowMs}
              lang={lang}
            />
          </View>
        ))}
    </View>
  );
}
