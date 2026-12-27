import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useState, type ReactNode } from "react";
import { Image, Pressable, Text, TextInput, View } from "react-native";
import type { RowT } from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import { IconChip } from "./actions";
import {
  AGENT_ROLES,
  SORT_MODES,
  STATE_FILTERS,
  TIME_RANGES,
  activeFilterChips,
  availableHarnesses,
  availableProjects,
  clearSessionFilters,
  countActiveFilters,
  rangeLabel,
  removeFilterChip,
  roleFilterLabel,
  sortModeLabel,
  stateFilterLabel,
  toggleFilterValue,
  type AgentRole,
  type HostOption,
  type SessionFilters,
  type SortMode,
  type StateFilter,
  type TimeRange,
} from "./filters";
import { resolveHarnessBrand } from "./harness-logos";

type FacetKey = "host" | "harness" | "state" | "project" | "role";

function HarnessMark({ harness }: { harness: string }) {
  const brand = resolveHarnessBrand(harness);
  if (!brand) return null;
  return (
    <Image
      source={{ uri: brand.uri }}
      style={{ width: 12, height: 12, flexShrink: 0 }}
      resizeMode="contain"
      accessibilityLabel={brand.label}
    />
  );
}

function harnessDisplayName(harness: string): string {
  const brand = resolveHarnessBrand(harness);
  return brand?.label ?? harness;
}

function SelectPill({
  theme,
  label,
  selected,
  disabled,
  icon,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  selected: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  onPress: () => void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        maxWidth: "100%",
        minHeight: 30,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: selected ? c.accent : c.border,
        backgroundColor: selected ? c.surface2 : c.surface0,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {icon}
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          fontSize: 12,
          fontWeight: selected ? "600" : "500",
          color: selected ? c.foreground : c.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function FacetTrigger({
  theme,
  label,
  count,
  open,
  disabled,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  count: number;
  open: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const c = theme.colors;
  const active = open || count > 0;
  const display = count > 0 ? `${label} (${count})` : label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={display}
      accessibilityState={{ expanded: open, selected: count > 0, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        minHeight: 32,
        paddingHorizontal: 10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: active ? c.accent : c.border,
        backgroundColor: open ? c.surface2 : c.surface0,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          fontSize: 12,
          fontWeight: active ? "600" : "500",
          color: c.foreground,
          fontVariant: ["tabular-nums"],
        }}
      >
        {display}
      </Text>
      <Icon
        name={open ? "ChevronUp" : "ChevronDown"}
        size={13}
        color={c.foregroundMuted}
      />
    </Pressable>
  );
}

function SegmentedOption({
  theme,
  label,
  selected,
  disabled,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 28,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        justifyContent: "center",
        backgroundColor: selected ? c.surface2 : "transparent",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          fontSize: 11.5,
          fontWeight: selected ? "600" : "500",
          color: selected ? c.foreground : c.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SearchBox({
  theme,
  lang,
  value,
  disabled,
  compact,
  onChangeText,
}: {
  theme: PluginTheme;
  lang: Language;
  value: string;
  disabled?: boolean;
  compact: boolean;
  onChangeText: (next: string) => void;
}) {
  const c = theme.colors;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: 32,
        minWidth: compact ? 0 : 160,
        maxWidth: compact ? undefined : 280,
        flexGrow: 1,
        flexShrink: 1,
        paddingHorizontal: 9,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: value.trim() ? c.accent : c.border,
        backgroundColor: c.surface0,
      }}
    >
      <Icon name="Search" size={13} color={c.foregroundMuted} />
      <TextInput
        accessibilityLabel={t(lang, "filters.searchLabel")}
        editable={!disabled}
        value={value}
        onChangeText={onChangeText}
        placeholder={t(lang, "filters.searchPlaceholder")}
        placeholderTextColor={c.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          flex: 1,
          minWidth: 0,
          color: c.foreground,
          fontSize: 12.5,
          paddingVertical: 4,
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(lang, "filters.searchClear")}
          hitSlop={6}
          disabled={disabled}
          onPress={() => onChangeText("")}
        >
          <Icon name="X" size={13} color={c.foregroundMuted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function SessionFilterBar({
  theme,
  compact,
  lang,
  filters,
  onChange,
  allRows,
  hosts,
  matchedCount,
  disabled = false,
}: {
  theme: PluginTheme;
  compact: boolean;
  lang: Language;
  filters: SessionFilters;
  onChange: (next: SessionFilters) => void;
  allRows: readonly RowT[];
  /** The host facet only shows when there is more than one to choose from. */
  hosts: readonly HostOption[];
  matchedCount: number;
  disabled?: boolean;
}) {
  const c = theme.colors;
  const [openFacet, setOpenFacet] = useState<FacetKey | null>(null);
  const [trayOpen, setTrayOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const harnesses = useMemo(
    () => availableHarnesses(allRows, filters.harnesses),
    [allRows, filters.harnesses],
  );
  const projects = useMemo(
    () => availableProjects(allRows, filters.projects),
    [allRows, filters.projects],
  );
  const chips = useMemo(() => activeFilterChips(filters, lang, hosts), [filters, lang, hosts]);
  const activeCount = countActiveFilters(filters);
  const showCounter = activeCount > 0;
  const showHostFacet = hosts.length > 1 || filters.hosts.length > 0;
  const activeFacet = openFacet === "host" && !showHostFacet ? null : openFacet;

  const setRange = (range: TimeRange) => onChange({ ...filters, range });
  const setSort = (sort: SortMode) => onChange({ ...filters, sort });
  const toggleHost = (id: string) =>
    onChange({ ...filters, hosts: toggleFilterValue(filters.hosts, id) });
  const toggleHarness = (h: string) =>
    onChange({ ...filters, harnesses: toggleFilterValue(filters.harnesses, h) });
  const toggleState = (s: StateFilter) =>
    onChange({ ...filters, states: toggleFilterValue(filters.states, s) });
  const toggleProject = (p: string) =>
    onChange({ ...filters, projects: toggleFilterValue(filters.projects, p) });
  const toggleRole = (r: AgentRole) =>
    onChange({ ...filters, roles: toggleFilterValue(filters.roles, r) });

  const renderFacetOptions = (facet: FacetKey) => {
    if (facet === "host") {
      const hostOptions = [
        ...hosts,
        ...filters.hosts
          .filter((id) => !hosts.some((host) => host.id === id))
          .map((id) => ({ id, label: id })),
      ];
      return hostOptions.map((host) => (
        <SelectPill
          key={host.id}
          theme={theme}
          label={host.label}
          selected={filters.hosts.includes(host.id)}
          disabled={disabled}
          onPress={() => toggleHost(host.id)}
        />
      ));
    }
    if (facet === "harness") {
      return harnesses.map((h) => (
        <SelectPill
          key={h}
          theme={theme}
          label={harnessDisplayName(h)}
          selected={filters.harnesses.includes(h)}
          disabled={disabled}
          icon={<HarnessMark harness={h} />}
          onPress={() => toggleHarness(h)}
        />
      ));
    }
    if (facet === "state") {
      return STATE_FILTERS.map((s) => (
        <SelectPill
          key={s}
          theme={theme}
          label={stateFilterLabel(s, lang)}
          selected={filters.states.includes(s)}
          disabled={disabled}
          onPress={() => toggleState(s)}
        />
      ));
    }
    if (facet === "project") {
      if (projects.length === 0) {
        return (
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
            {t(lang, "filters.noProjects")}
          </Text>
        );
      }
      return projects.map((p) => (
        <SelectPill
          key={p}
          theme={theme}
          label={p}
          selected={filters.projects.includes(p)}
          disabled={disabled}
          onPress={() => toggleProject(p)}
        />
      ));
    }
    return AGENT_ROLES.map((r) => (
      <SelectPill
        key={r}
        theme={theme}
        label={roleFilterLabel(r, lang)}
        selected={filters.roles.includes(r)}
        disabled={disabled}
        onPress={() => toggleRole(r)}
      />
    ));
  };

  const segmentedShell = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    flexWrap: "wrap" as const,
    padding: 2,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface0,
    gap: 2,
  };

  const chipsStrip =
    chips.length > 0 ? (
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
        }}
      >
        {chips.map((chip) => (
          <Pressable
            key={chip.id}
            accessibilityRole="button"
            accessibilityLabel={t(lang, "filters.removeChipA11y", {
              label: chip.label,
            })}
            disabled={disabled}
            onPress={() => onChange(removeFilterChip(filters, chip))}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              maxWidth: "100%",
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: c.accent,
              backgroundColor: c.surface2,
              opacity: disabled ? 0.45 : 1,
            }}
          >
            <Text
              numberOfLines={1}
              style={{
                color: c.foreground,
                fontSize: 11.5,
                fontWeight: "500",
                flexShrink: 1,
              }}
            >
              {chip.label}
            </Text>
            <Icon name="X" size={11} color={c.foregroundMuted} />
          </Pressable>
        ))}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(lang, "filters.clearAll")}
          disabled={disabled}
          onPress={() => onChange(clearSessionFilters(filters))}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.surface0,
            opacity: disabled ? 0.45 : 1,
          }}
        >
          <Text
            style={{
              color: c.foregroundMuted,
              fontSize: 11.5,
              fontWeight: "500",
            }}
          >
            {t(lang, "filters.clearAll")}
          </Text>
        </Pressable>
      </View>
    ) : null;

  const counterBadge = showCounter ? (
    <View
      accessibilityLabel={t(lang, "filters.counterA11y", {
        shown: matchedCount,
        total: allRows.length,
      })}
      style={{
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: c.surface2,
        borderWidth: 1,
        borderColor: c.border,
      }}
    >
      <Text
        style={{
          color: c.foreground,
          fontSize: 11,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {t(lang, "filters.counter", {
          shown: matchedCount,
          total: allRows.length,
        })}
      </Text>
    </View>
  ) : null;

  if (compact) {
    const showSearch = searchOpen || filters.query.length > 0;
    return (
      <View style={{ gap: 6, width: "100%", minWidth: 0 }}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              flex: 1,
              minWidth: 0,
            }}
          >
            <Text
              numberOfLines={1}
              style={{ color: c.foreground, fontSize: 16, fontWeight: "600" }}
            >
              {t(lang, "sessions.heading")}
            </Text>
            {counterBadge}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <IconChip
              icon="Search"
              label={t(lang, "filters.searchLabel")}
              theme={theme}
              selected={showSearch}
              disabled={disabled}
              onPress={() => setSearchOpen((prev) => !prev)}
            />
            <IconChip
              icon="SlidersHorizontal"
              text={activeCount > 0 ? activeCount : undefined}
              label={
                activeCount > 0
                  ? t(lang, "filters.toggleCount", { n: activeCount })
                  : t(lang, "filters.toggleLabel")
              }
              theme={theme}
              selected={trayOpen || activeCount > 0}
              disabled={disabled}
              onPress={() => setTrayOpen((prev) => !prev)}
            />
          </View>
        </View>
        {showSearch ? (
          <SearchBox
            theme={theme}
            lang={lang}
            value={filters.query}
            disabled={disabled}
            compact
            onChangeText={(query) => onChange({ ...filters, query })}
          />
        ) : null}
        {trayOpen ? (
          <View
            style={{
              backgroundColor: c.surface1,
              borderColor: c.border,
              borderWidth: 1,
              borderRadius: 12,
              padding: 10,
              gap: 10,
              minWidth: 0,
            }}
          >
            {(
              [
                ...(showHostFacet
                  ? [["host", t(lang, "filters.facetHost")] as const]
                  : []),
                ["harness", t(lang, "filters.facetHarness")],
                ["state", t(lang, "filters.facetState")],
                ["role", t(lang, "filters.facetType")],
                ["project", t(lang, "filters.facetProject")],
              ] as const
            ).map(([key, label]) => (
              <View key={key} style={{ gap: 5 }}>
                <Text
                  style={{
                    color: c.foregroundMuted,
                    fontSize: 11,
                    fontWeight: "600",
                  }}
                >
                  {label}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                  {renderFacetOptions(key)}
                </View>
              </View>
            ))}
            <View style={{ gap: 5 }}>
              <Text
                style={{
                  color: c.foregroundMuted,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                {t(lang, "filters.facetRange")}
              </Text>
              <View style={segmentedShell}>
                {TIME_RANGES.map((r) => (
                  <SegmentedOption
                    key={r}
                    theme={theme}
                    label={rangeLabel(r, lang)}
                    selected={filters.range === r}
                    disabled={disabled}
                    onPress={() => setRange(r)}
                  />
                ))}
              </View>
            </View>
            <View style={{ gap: 5 }}>
              <Text
                style={{
                  color: c.foregroundMuted,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                {t(lang, "filters.facetSort")}
              </Text>
              <View style={segmentedShell}>
                {SORT_MODES.map((m) => (
                  <SegmentedOption
                    key={m}
                    theme={theme}
                    label={sortModeLabel(m, lang)}
                    selected={filters.sort === m}
                    disabled={disabled}
                    onPress={() => setSort(m)}
                  />
                ))}
              </View>
            </View>
          </View>
        ) : null}
        {chipsStrip}
      </View>
    );
  }

  return (
    <View style={{ gap: 8, width: "100%", minWidth: 0 }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            style={{ color: c.foreground, fontSize: 18, fontWeight: "600" }}
          >
            {t(lang, "sessions.heading")}
          </Text>
          {counterBadge}
        </View>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View style={segmentedShell}>
            {TIME_RANGES.map((r) => (
              <SegmentedOption
                key={r}
                theme={theme}
                label={rangeLabel(r, lang)}
                selected={filters.range === r}
                disabled={disabled}
                onPress={() => setRange(r)}
              />
            ))}
          </View>
          <View style={segmentedShell}>
            {SORT_MODES.map((m) => (
              <SegmentedOption
                key={m}
                theme={theme}
                label={sortModeLabel(m, lang)}
                selected={filters.sort === m}
                disabled={disabled}
                onPress={() => setSort(m)}
              />
            ))}
          </View>
        </View>
      </View>

      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          minWidth: 0,
        }}
      >
        <SearchBox
          theme={theme}
          lang={lang}
          value={filters.query}
          disabled={disabled}
          compact={false}
          onChangeText={(query) => onChange({ ...filters, query })}
        />
        {showHostFacet ? (
          <FacetTrigger
            theme={theme}
            label={t(lang, "filters.facetHost")}
            count={filters.hosts.length}
            open={activeFacet === "host"}
            disabled={disabled}
            onPress={() =>
              setOpenFacet((prev) => (prev === "host" ? null : "host"))
            }
          />
        ) : null}
        <FacetTrigger
          theme={theme}
          label={t(lang, "filters.facetHarness")}
          count={filters.harnesses.length}
          open={openFacet === "harness"}
          disabled={disabled}
          onPress={() =>
            setOpenFacet((prev) => (prev === "harness" ? null : "harness"))
          }
        />
        <FacetTrigger
          theme={theme}
          label={t(lang, "filters.facetState")}
          count={filters.states.length}
          open={openFacet === "state"}
          disabled={disabled}
          onPress={() =>
            setOpenFacet((prev) => (prev === "state" ? null : "state"))
          }
        />
        <FacetTrigger
          theme={theme}
          label={t(lang, "filters.facetProject")}
          count={filters.projects.length}
          open={openFacet === "project"}
          disabled={disabled}
          onPress={() =>
            setOpenFacet((prev) => (prev === "project" ? null : "project"))
          }
        />
        <FacetTrigger
          theme={theme}
          label={t(lang, "filters.facetType")}
          count={filters.roles.length}
          open={openFacet === "role"}
          disabled={disabled}
          onPress={() =>
            setOpenFacet((prev) => (prev === "role" ? null : "role"))
          }
        />
      </View>

      {activeFacet ? (
        <View
          style={{
            backgroundColor: c.surface1,
            borderColor: c.border,
            borderWidth: 1,
            borderRadius: 12,
            padding: 10,
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
          }}
        >
          {renderFacetOptions(activeFacet)}
        </View>
      ) : null}

      {chipsStrip}
    </View>
  );
}
