import type { PluginScreenProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  getPaseoClient,
  usePaseo,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import {
  act,
  archivesSession,
  prepare,
  resumeCancel,
  resumeList,
  resumeSchedule,
  type ActionResultT,
  type ActionT,
  type PreparationT,
  type ResumeScheduleResultT,
  type RowT,
} from "../shared/cockpit";
import { t, type Language } from "../shared/i18n";
import { cockpitSettings, type CustomShortcutT } from "../shared/settings";
import { markOptimisticWorking } from "./live-state";
import {
  actionDisabled,
  actionLabel,
  actionRequest,
  needsConfirmation,
  REFRESH_MS,
  recentResumeHistory,
  resumeDisabled,
  resumeLine,
  reviewRisks,
  selectSessionRefs,
  visibleResumeJobs,
} from "./model";

/** Small icon button for the compact layout; `label` is its accessible name. */
export function IconChip({
  icon,
  text,
  label,
  onPress,
  theme,
  disabled = false,
  selected = false,
}: {
  icon: string;
  text?: string | number;
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  disabled?: boolean;
  selected?: boolean;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        minHeight: 32,
        paddingHorizontal: 8,
        borderWidth: 1,
        borderColor: selected ? c.accent : c.border,
        borderRadius: 8,
        opacity: disabled ? 0.45 : 1,
        backgroundColor: selected ? c.surface2 : c.surface0,
      }}
    >
      <Icon name={icon} size={14} color={c.foreground} />
      {text !== undefined ? (
        <Text
          style={{
            fontSize: 12,
            fontWeight: "600",
            color: c.foreground,
            fontVariant: ["tabular-nums"],
          }}
        >
          {text}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function ActionButton({
  label,
  onPress,
  theme,
  disabled = false,
  selected = false,
  destructive = false,
  focusOnMount = false,
  accessibilityLabel,
  expanded,
}: {
  label: string;
  onPress: () => void;
  theme: PluginTheme;
  disabled?: boolean;
  selected?: boolean;
  destructive?: boolean;
  focusOnMount?: boolean;
  accessibilityLabel?: string;
  expanded?: boolean;
}) {
  const focusRef = useRef<View>(null);
  useEffect(() => {
    if (focusOnMount) focusRef.current?.focus();
  }, [focusOnMount]);
  return (
    <Pressable
      ref={focusRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected, expanded }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 44,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderWidth: 1,
        borderColor: selected ? theme.colors.accent : theme.colors.border,
        borderRadius: 12,
        justifyContent: "center",
        opacity: disabled ? 0.5 : 1,
        backgroundColor: selected
          ? theme.colors.surface2
          : theme.colors.surface0,
      }}
    >
      <Text
        style={{
          fontSize: 13,
          fontWeight: "600",
          color: destructive
            ? theme.colors.statusDanger
            : theme.colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

type Props = Pick<PluginScreenProps, "host" | "navigation" | "theme">;
export function useSessionActions(
  { host, navigation, theme }: Props,
  refresh: () => void,
  lang: Language = "en",
) {
  const fetchPreparation = useRpc(prepare),
    execute = useRpc(act),
    paseo = usePaseo(),
    cache = useQueryClient(),
    scheduleResume = useRpc(resumeSchedule),
    cancelResume = useRpc(resumeCancel),
    listResume = useRpc(resumeList);
  const hostSettings = useSettings(cockpitSettings);
  const customShortcuts: readonly CustomShortcutT[] =
    hostSettings.status === "ready" ? hostSettings.values.customShortcuts : [];
  const resumeJobs = useQuery({
    queryKey: ["cockpit", host.id, "resume", lang],
    queryFn: () => listResume({ locale: lang }),
    refetchInterval: REFRESH_MS,
  });
  const [resumeNotes, setResumeNotes] = useState<
    { ref: string; name: string; reason: string; scheduled: boolean }[]
  >([]);
  const [showResumeHistory, setShowResumeHistory] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [menuOpen, setMenuOpen] = useState(false),
    [editor, setEditor] = useState<RowT[] | null>(null);
  const [text, setText] = useState(""),
    [review, setReview] = useState<PreparationT | null>(null);
  const [ack, setAck] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const resultKey = ["cockpit", host.id, "action-result"];
  const [result, setResult] = useState<ActionResultT | null>(
    () => cache.getQueryData<ActionResultT>(resultKey) ?? null,
  );
  const inFlight = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function toggle(row: RowT) {
    if (row.source !== "paseo" || row.host?.remote || inFlight.current) return;
    if (!selected.includes(row.ref) && selected.length >= 30) {
      setError(t(lang, "bulk.maxSelected"));
      return;
    }
    setSelected((old) =>
      old.includes(row.ref)
        ? old.filter((id) => id !== row.ref)
        : old.length < 30
          ? [...old, row.ref]
          : old,
    );
  }
  function clearSelection() {
    if (inFlight.current) return;
    setSelected([]);
    setMenuOpen(false);
  }
  async function open(row: RowT) {
    if (inFlight.current) return;
    if (row.source !== "paseo" || !navigation?.openAgent) {
      setError(t(lang, "action.openUnsupported"));
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setMenuOpen(false);
    setError(null);
    let navigationTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const serverId = row.host?.remote ? row.host.id : host.id;
      const api = row.host?.remote ? getPaseoClient(serverId) : paseo;
      const snapshot = await Promise.race([
        api.agents.ref(row.ref).refresh(),
        new Promise<never>((_, reject) => {
          navigationTimer = setTimeout(
            () => reject(new Error("navigation timeout")),
            6000,
          );
        }),
      ]);
      if (!alive.current) return;
      if (
        !snapshot?.agent ||
        snapshot.agent.id !== row.ref ||
        snapshot.agent.archivedAt
      )
        throw new Error();
      navigation.openAgent({ agentId: row.ref, serverId });
    } catch {
      if (alive.current) setError(t(lang, "action.openFailed"));
    } finally {
      clearTimeout(navigationTimer);
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function dispatch(
    prepared: PreparationT,
    confirmed: boolean,
    overrideText?: string,
  ) {
    const request = actionRequest(
      prepared,
      overrideText ?? text,
      confirmed,
      lang,
    );
    try {
      const response = await execute(request);
      // This cache key and RPC were captured on the originating host, even after unmount.
      cache.setQueryData(resultKey, response);
      if (!archivesSession(prepared.action)) {
        const acceptedRefs = response.results
          .filter((item) => item.status === "accepted")
          .map((item) => item.ref);
        if (acceptedRefs.length > 0) {
          markOptimisticWorking(host.id, acceptedRefs);
        }
      }
      if (!alive.current) return;
      setResult(response);
      setReview(null);
      if (
        response.results.every((item) =>
          ["accepted", "archived", "detached"].includes(item.status),
        )
      )
        setSelected([]);
      refresh();
      if (
        response.results.every(
          (item) =>
            item.status === "accepted" ||
            item.status === "archived" ||
            item.status === "detached",
        )
      ) {
        setEditor(null);
        setText("");
      }
      if (response.results.some((item) => item.status === "unknown"))
        setError(t(lang, "action.unconfirmed"));
    } catch {
      if (alive.current) {
        setError(t(lang, "action.dispatchFailed"));
        setReview(null);
        refresh();
      }
    }
  }
  async function begin(
    action: ActionT,
    rows: RowT[],
    options: {
      overrideText?: string;
      requireSelectionMatch?: boolean;
      shortcutId?: string;
    } = {},
  ) {
    if (inFlight.current) return;
    const messageText = options.overrideText ?? text;
    if (
      rows.length === 0 ||
      rows.length > 30 ||
      (options.requireSelectionMatch && rows.length !== selected.length) ||
      rows.some((row) => actionDisabled(row, action, lang))
    ) {
      setError(t(lang, "action.invalidSelection"));
      return;
    }
    if (
      action === "message" &&
      (!messageText.trim() || messageText.length > 8000)
    ) {
      setError(t(lang, "action.invalidMessage"));
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    cache.removeQueries({ queryKey: resultKey, exact: true });
    setAck(false);
    try {
      const prepared = await fetchPreparation({
        action,
        ...(action === "shortcut" && options.shortcutId
          ? { shortcutId: options.shortcutId }
          : {}),
        targets: rows.map((row) => ({
          source: "paseo" as const,
          ref: row.ref,
        })),
        locale: lang,
      });
      if (!alive.current) return;
      if (needsConfirmation(prepared)) {
        if (options.overrideText !== undefined) setText(options.overrideText);
        setReview(prepared);
      } else await dispatch(prepared, false, options.overrideText);
    } catch {
      if (alive.current) setError(t(lang, "action.prepareFailed"));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function confirm() {
    if (inFlight.current || !review || (reviewRisks(review).length > 0 && !ack))
      return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await dispatch(review, true);
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function choose(
    action: ActionT,
    rows: RowT[],
    requireSelectionMatch = true,
    shortcutId?: string,
  ) {
    if (inFlight.current) return;
    if (requireSelectionMatch && rows.length !== selected.length) {
      setError(t(lang, "action.invalidSelection"));
      return;
    }
    setMenuOpen(false);
    setResumeNotes([]);
    setResult(null);
    cache.removeQueries({ queryKey: resultKey, exact: true });
    setError(null);
    setReview(null);
    if (action === "message") {
      setEditor(rows);
      setText("");
    } else void begin(action, rows, { requireSelectionMatch, shortcutId });
  }
  function quickAction(action: "ok" | "continue", row: RowT) {
    choose(action, [row], false);
  }
  function runCommand(row: RowT, command: "clear" | "archive" | CustomShortcutT) {
    if (typeof command === "string") choose(command, [row], false);
    else choose("shortcut", [row], false, command.id);
  }
  function quickMessage(row: RowT, messageText: string) {
    if (inFlight.current) return;
    setMenuOpen(false);
    setResumeNotes([]);
    setResult(null);
    cache.removeQueries({ queryKey: resultKey, exact: true });
    setError(null);
    setReview(null);
    void begin("message", [row], {
      overrideText: messageText,
      requireSelectionMatch: false,
    });
  }
  function openReply(row: RowT, initialText = "") {
    if (inFlight.current) return;
    setMenuOpen(false);
    setResumeNotes([]);
    setResult(null);
    cache.removeQueries({ queryKey: resultKey, exact: true });
    setError(null);
    setReview(null);
    setEditor([row]);
    setText(initialText);
  }
  function closeEditor() {
    if (inFlight.current) return;
    setEditor(null);
    setText("");
    setReview(null);
    setError(null);
  }
  async function waitForQuota(rows: RowT[]) {
    if (inFlight.current) return;
    if (
      rows.length === 0 ||
      rows.length > 30 ||
      rows.length !== selected.length ||
      rows.some((row) => resumeDisabled(row, lang))
    ) {
      setError(t(lang, "action.resumeUnavailable"));
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setMenuOpen(false);
    setError(null);
    setResumeNotes([]);
    try {
      const outcomes: {
        ref: string;
        name: string;
        reason: string;
        scheduled: boolean;
      }[] = [];
      for (const row of rows) {
        try {
          const response: ResumeScheduleResultT = await scheduleResume({
            target: { source: "paseo", ref: row.ref },
            locale: lang,
          });
          outcomes.push({
            ref: row.ref,
            name: row.name,
            reason: response.reason,
            scheduled: response.job?.status === "waiting",
          });
        } catch {
          outcomes.push({
            ref: row.ref,
            name: row.name,
            reason: t(lang, "action.resumeScheduleUnconfirmed"),
            scheduled: false,
          });
        }
      }
      if (alive.current) {
        setResumeNotes(outcomes);
        if (outcomes.some((outcome) => !outcome.scheduled))
          setError(t(lang, "action.resumeSomeFailed"));
        else setSelected([]);
      }
    } catch {
      if (alive.current) setError(t(lang, "action.resumeBatchUnconfirmed"));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
      void resumeJobs.refetch();
    }
  }
  async function stopWaiting(jobId: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await cancelResume({ jobId, locale: lang });
      if (alive.current && response.job?.status !== "cancelled")
        setError(response.reason);
    } catch {
      if (alive.current) setError(t(lang, "action.cancelFailed"));
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
      void resumeJobs.refetch();
    }
  }
  const c = theme.colors,
    panel = {
      gap: 8,
      padding: 12,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 10,
      backgroundColor: c.surface1,
    };
  const line = { color: c.foreground, fontSize: 14 },
    muted = { color: c.foregroundMuted, fontSize: 13 };
  function bulkControls(rows: RowT[], compact = false) {
    const picked = rows.filter(
      (row) =>
        row.source === "paseo" &&
        !row.host?.remote &&
        selected.includes(row.ref),
    );
    const incomplete = picked.length !== selected.length;
    const quotaBlocks = picked.flatMap((row) => {
      const reason = resumeDisabled(row, lang);
      return reason ? [`${row.name}: ${reason}`] : [];
    });
    return (
      <View style={{ gap: 8 }}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: compact ? 6 : 8,
          }}
        >
          {compact ? (
            <Text style={{ ...muted, fontSize: 12 }}>
              {t(lang, "bulk.select")}
            </Text>
          ) : null}
          {(
            [
              ["all", t(lang, "bulk.presetAll"), "ListChecks"],
              ["reply", t(lang, "bulk.presetReply"), "MessageSquare"],
              ["review", t(lang, "bulk.presetReview"), "CircleDot"],
              ["idle", t(lang, "bulk.presetIdle"), "CircleCheck"],
              ["waiting", t(lang, "bulk.presetWaiting"), "CircleAlert"],
              ["blocked", t(lang, "bulk.presetBlocked"), "Gauge"],
            ] as const
          ).map(([preset, label, icon]) => {
            const refs = selectSessionRefs(rows, preset);
            const select = () => {
              if (inFlight.current) return;
              if (refs.length > 30) {
                setError(t(lang, "bulk.tooManyGroup", { n: refs.length }));
                return;
              }
              setSelected(refs);
              setMenuOpen(false);
              setError(null);
            };
            return compact ? (
              <IconChip
                key={preset}
                icon={icon}
                text={refs.length}
                label={t(lang, "bulk.presetA11y", { label, n: refs.length })}
                theme={theme}
                disabled={busy || refs.length === 0}
                onPress={select}
              />
            ) : (
              <ActionButton
                key={preset}
                label={label}
                theme={theme}
                disabled={busy || refs.length === 0}
                onPress={select}
              />
            );
          })}
        </View>
        {selected.length ? (
          <>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Text style={line}>
                {t(lang, "bulk.selectedCount", { n: selected.length })}
              </Text>
              <ActionButton
                label={t(lang, "bulk.clear")}
                theme={theme}
                disabled={busy}
                onPress={clearSelection}
              />
              <ActionButton
                label={t(lang, "bulk.actions")}
                theme={theme}
                selected={menuOpen}
                expanded={menuOpen}
                disabled={busy || incomplete}
                onPress={() => setMenuOpen((open) => !open)}
              />
            </View>
            {incomplete ? (
              <Text style={{ color: c.statusWarning }}>
                {t(lang, "bulk.missingSelected")}
              </Text>
            ) : null}
            {menuOpen ? (
              <View style={panel} accessibilityRole="menu">
                {(["message", "continue", "ok"] as ActionT[]).map((action) => {
                  const reasons = picked.flatMap((row) => {
                    const reason = actionDisabled(row, action, lang);
                    return reason ? [`${row.name}: ${reason}`] : [];
                  });
                  return (
                    <View key={action} style={{ gap: 4 }}>
                      <ActionButton
                        label={actionLabel(action, lang)}
                        theme={theme}
                        disabled={busy || incomplete || reasons.length > 0}
                        onPress={() => choose(action, picked)}
                      />
                      {reasons.length ? (
                        <Text style={muted}>{reasons.join("\n")}</Text>
                      ) : null}
                    </View>
                  );
                })}
                {customShortcuts.map((shortcut) => {
                  const reasons = picked.flatMap((row) => {
                    const reason = actionDisabled(row, "shortcut", lang);
                    return reason ? [`${row.name}: ${reason}`] : [];
                  });
                  return (
                    <View key={`shortcut:${shortcut.id}`} style={{ gap: 4 }}>
                      <ActionButton
                        label={shortcut.label}
                        theme={theme}
                        disabled={busy || incomplete || reasons.length > 0}
                        onPress={() =>
                          choose("shortcut", picked, true, shortcut.id)
                        }
                      />
                      {reasons.length ? (
                        <Text style={muted}>{reasons.join("\n")}</Text>
                      ) : null}
                    </View>
                  );
                })}
                {(["clear", "archive"] as const).map((action) => {
                  const reasons = picked.flatMap((row) => {
                    const reason = actionDisabled(row, action, lang);
                    return reason ? [`${row.name}: ${reason}`] : [];
                  });
                  return (
                    <View key={action} style={{ gap: 4 }}>
                      <ActionButton
                        label={actionLabel(action, lang)}
                        theme={theme}
                        destructive
                        disabled={busy || incomplete || reasons.length > 0}
                        onPress={() => choose(action, picked)}
                      />
                      {reasons.length ? (
                        <Text style={muted}>{reasons.join("\n")}</Text>
                      ) : null}
                    </View>
                  );
                })}
                <ActionButton
                  label={t(lang, "bulk.waitForQuota")}
                  theme={theme}
                  disabled={busy || incomplete || quotaBlocks.length > 0}
                  onPress={() => void waitForQuota(picked)}
                />
                {quotaBlocks.length ? (
                  <Text style={muted}>{quotaBlocks.join("\n")}</Text>
                ) : null}
              </View>
            ) : null}
          </>
        ) : null}
      </View>
    );
  }
  function resumeControls() {
    const jobs = resumeJobs.data?.jobs ?? [];
    const shownJobs = visibleResumeJobs(jobs);
    const history = recentResumeHistory(jobs, Date.now());
    const reviewLabel = review
      ? review.action === "shortcut" && review.shortcutLabel
        ? review.shortcutLabel
        : actionLabel(review.action, lang)
      : "";
    return (
      <View style={{ gap: 8 }}>
        {resumeJobs.data && !resumeJobs.data.available ? (
          <Text style={{ color: c.statusDanger, fontSize: 13 }}>
            {t(lang, "resume.errorPrefix", {
              detail: resumeJobs.data.detail ?? t(lang, "common.unknown"),
            })}
          </Text>
        ) : null}
        {shownJobs.length ? (
          <View style={{ gap: 4 }}>
            <Text style={line}>{t(lang, "resume.heading")}</Text>
            {shownJobs.map((job) => (
              <View
                key={job.jobId}
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Text style={muted}>
                  {resumeLine(job, Date.now(), lang)}
                  {job.status !== "waiting" ? ` — ${job.reason}` : ""}
                </Text>
                {job.status === "waiting" ? (
                  <ActionButton
                    label={t(lang, "resume.cancelWait")}
                    accessibilityLabel={t(lang, "resume.cancelWaitA11y", {
                      name: job.name,
                    })}
                    theme={theme}
                    disabled={busy}
                    onPress={() => void stopWaiting(job.jobId)}
                  />
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
        {history.length ? (
          <View style={{ gap: 4 }}>
            <ActionButton
              label={
                showResumeHistory
                  ? t(lang, "resume.hideHistory")
                  : t(lang, "resume.showHistory", { n: history.length })
              }
              theme={theme}
              disabled={busy}
              onPress={() => setShowResumeHistory((shown) => !shown)}
            />
            {showResumeHistory
              ? history.map((job) => (
                  <Text key={job.jobId} style={muted}>
                    {resumeLine(job, Date.now(), lang)} — {job.reason}
                  </Text>
                ))
              : null}
          </View>
        ) : null}
        {resumeNotes.length ? (
          <View style={{ gap: 4 }}>
            <Text style={line}>{t(lang, "resume.resultTitle")}</Text>
            {resumeNotes.map((outcome) => (
              <Text key={outcome.ref} style={muted}>
                {outcome.name}: {outcome.reason}
              </Text>
            ))}
          </View>
        ) : null}
        <Modal
          title={
            review
              ? t(lang, "action.modalReview")
              : editor
                ? t(lang, "action.modalMessage")
                : t(lang, "action.modalResult")
          }
          open={Boolean(editor || review || result || error)}
          onOpenChange={(open) => {
            if (!open && !busy) {
              setMenuOpen(false);
              setEditor(null);
              setText("");
              setReview(null);
              setResult(null);
              setError(null);
              setAck(false);
              cache.removeQueries({ queryKey: resultKey, exact: true });
            }
          }}
        >
          <Modal.Content>
            {busy ? (
              <Text accessibilityRole="alert" style={muted}>
                {t(lang, "action.processing", { host: host.label })}
              </Text>
            ) : null}
            {error ? (
              <Text accessibilityRole="alert" style={{ color: c.statusDanger }}>
                {error}
              </Text>
            ) : null}
            {error && resumeNotes.length ? (
              <View style={{ gap: 4 }}>
                {resumeNotes.map((outcome) => (
                  <Text key={outcome.ref} style={muted}>
                    {outcome.name}: {outcome.reason}
                  </Text>
                ))}
              </View>
            ) : null}
            {editor ? (
              <View style={panel}>
                <Text style={line}>
                  {t(lang, "action.messageForCount", { n: editor.length })}
                </Text>
                <Text style={muted}>
                  {editor.map((row) => row.name).join(", ")}
                </Text>
                <TextInput
                  accessibilityLabel={t(lang, "action.messageInputA11y")}
                  multiline
                  value={text}
                  onChangeText={setText}
                  editable={!busy && !review}
                  style={{
                    color: c.foreground,
                    backgroundColor: c.surface0,
                    borderWidth: 1,
                    borderColor: c.border,
                    borderRadius: 8,
                    padding: 12,
                    minHeight: 100,
                  }}
                />
                <Text
                  style={text.length > 8000 ? { color: c.statusDanger } : muted}
                >
                  {t(lang, "action.charCount", {
                    n: text.length.toLocaleString(
                      lang === "es" ? "es-ES" : "en-US",
                    ),
                  })}
                </Text>
                <View
                  style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
                >
                  <ActionButton
                    label={t(lang, "action.cancelMessage")}
                    theme={theme}
                    onPress={closeEditor}
                    disabled={busy}
                  />
                  <ActionButton
                    label={t(lang, "action.send")}
                    theme={theme}
                    disabled={
                      busy || !!review || !text.trim() || text.length > 8000
                    }
                    onPress={() => void begin("message", editor)}
                  />
                </View>
              </View>
            ) : null}
            {review ? (
              <View style={panel} accessibilityRole="alert">
                <Text style={line}>
                  {reviewLabel} · {host.label}
                </Text>
                {review.targets.map((target) => (
                  <View key={target.ref} style={{ gap: 4 }}>
                    <Text style={line}>
                      {target.name} · {target.status}
                    </Text>
                    {target.children.map((child) => (
                      <Text key={child.ref} style={muted}>
                        {t(lang, "action.subagent", {
                          name: child.name,
                          status: child.status,
                        })}
                      </Text>
                    ))}
                  </View>
                ))}
                {reviewRisks(review).includes("interruption") ? (
                  <Text style={{ color: c.statusWarning }}>
                    {t(lang, "action.warnInterruption")}
                  </Text>
                ) : null}
                {review.action === "clear" ? (
                  <Text style={line}>{t(lang, "action.warnClear")}</Text>
                ) : null}
                {archivesSession(review.action) ? (
                  <Text style={{ color: c.statusWarning }}>
                    {t(lang, "action.warnArchive")}
                  </Text>
                ) : null}
                {reviewRisks(review).length > 0 ? (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={t(lang, "action.ackEffects")}
                    accessibilityState={{ checked: ack, disabled: busy }}
                    disabled={busy}
                    onPress={() => setAck(!ack)}
                    style={{
                      minHeight: 44,
                      padding: 10,
                      borderWidth: 1,
                      borderColor: c.border,
                      borderRadius: 8,
                    }}
                  >
                    <Text style={line}>
                      {ack ? "☑" : "☐"} {t(lang, "action.ackEffects")}
                    </Text>
                  </Pressable>
                ) : null}
                <View
                  style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
                >
                  <ActionButton
                    focusOnMount
                    label={t(lang, "action.cancel")}
                    theme={theme}
                    disabled={busy}
                    onPress={() => {
                      setReview(null);
                      setAck(false);
                    }}
                  />
                  <ActionButton
                    label={
                      review.action === "clear"
                        ? t(lang, "action.confirmClear")
                        : review.action === "archive"
                        ? review.targets.some((t) => t.active)
                          ? t(lang, "action.archiveAndStop")
                          : t(lang, "action.confirmArchive")
                        : t(lang, "action.confirmSend")
                    }
                    theme={theme}
                    destructive={archivesSession(review.action)}
                    disabled={busy || (reviewRisks(review).length > 0 && !ack)}
                    onPress={() => void confirm()}
                  />
                </View>
              </View>
            ) : null}
            {result ? (
              <View style={panel}>
                <Text style={line}>
                  {t(lang, "action.resultTitle", { host: host.label })}
                </Text>
                {result.results.map((item) => (
                  <Text key={item.ref} style={muted}>
                    {item.name}: {item.reason}
                  </Text>
                ))}
                <ActionButton
                  label={t(lang, "action.refreshSessions")}
                  theme={theme}
                  onPress={refresh}
                  disabled={busy}
                />
                <ActionButton
                  label={t(lang, "action.closeResult")}
                  theme={theme}
                  onPress={() => {
                    setResult(null);
                    cache.removeQueries({ queryKey: resultKey, exact: true });
                  }}
                  disabled={busy}
                />
              </View>
            ) : null}
            {!editor && !review && !result && error ? (
              <ActionButton
                label={t(lang, "action.closeNotice")}
                theme={theme}
                disabled={busy}
                onPress={() => setError(null)}
              />
            ) : null}
          </Modal.Content>
        </Modal>
      </View>
    );
  }
  return {
    selected,
    busy,
    toggle,
    open,
    quickAction,
    quickMessage,
    runCommand,
    customShortcuts,
    openReply,
    clearSelection,
    bulkControls,
    resumeControls,
  };
}
