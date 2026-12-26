import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { overview } from "../shared/cockpit";
import {
  defaultContinuePrompt,
  resolveLanguage,
  t,
  type Language,
} from "../shared/i18n";
import {
  cockpitSettings,
  CustomShortcutSchema,
  DEFAULT_COCKPIT_SETTINGS,
  type CockpitSettingsT,
  type CustomShortcutT,
  type SettingsLanguageT,
} from "../shared/settings";
import { cockpitTranslations } from "./translations";

function cloneSettings(values: CockpitSettingsT): CockpitSettingsT {
  return {
    ...values,
    customShortcuts: values.customShortcuts.map((item) => ({ ...item })),
  };
}

function sameSettings(a: CockpitSettingsT, b: CockpitSettingsT): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function CockpitSettingsScreen({ theme, host, layout }: PluginSurfaceProps) {
  const settings = useSettings(cockpitSettings);
  const { locale } = useTranslation(cockpitTranslations);
  const fetchOverview = useRpc(overview);
  const cache = useQueryClient();

  const [draft, setDraft] = useState<CockpitSettingsT>(DEFAULT_COCKPIT_SETTINGS);
  const [loadedRevision, setLoadedRevision] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [newId, setNewId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const continueRef = useRef<SettingsInputHandle>(null);

  useEffect(() => {
    if (settings.status === "ready" && settings.revision !== loadedRevision) {
      setDraft(cloneSettings(settings.values));
      setLoadedRevision(settings.revision);
      continueRef.current?.replaceText(settings.values.continuePrompt);
    }
  }, [loadedRevision, settings]);

  const lang: Language = resolveLanguage(draft.language, locale);
  const usageQuery = useQuery({
    queryKey: ["cockpit", host.id, "capabilities"],
    queryFn: () => fetchOverview({ locale: lang }),
    staleTime: 30_000,
  });
  const usageScriptConfigured = Boolean(usageQuery.data?.usageScriptConfigured);

  const c = theme.colors;
  const padding = layout.compact ? 16 : 24;
  const dirty =
    settings.status === "ready" && !sameSettings(draft, settings.values);

  const languageOptions = useMemo(
    () =>
      [
        { label: t(lang, "settings.languageAuto"), value: "auto" },
        { label: t(lang, "settings.languageEn"), value: "en" },
        { label: t(lang, "settings.languageEs"), value: "es" },
      ] as const satisfies readonly { label: string; value: SettingsLanguageT }[],
    [lang],
  );

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status === "error") {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: c.surface0 }}
        contentContainerStyle={{ padding, gap: 12 }}
      >
        <SettingsSection title={t(lang, "settings.titleGeneral")}>
          <SettingsCard>
            <SettingsAction
              label={t(lang, "settings.errorLoad", { error: settings.error })}
              actionLabel={t(lang, "settings.retryAction")}
              onPress={() => void settings.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  if (settings.status === "invalid") {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: c.surface0 }}
        contentContainerStyle={{ padding, gap: 12 }}
      >
        <SettingsSection title={t(lang, "settings.invalidTitle")}>
          <SettingsCard>
            <SettingsAction
              label={t(lang, "settings.invalidTitle")}
              hint={t(lang, "settings.invalidHint", { error: settings.error })}
              actionLabel={t(lang, "settings.resetAction")}
              disabled={settings.saving}
              onPress={() => {
                setNotice(null);
                void settings.reset().then((ok) => {
                  if (ok) {
                    setLoadedRevision(null);
                    setNotice(t(lang, "settings.saved"));
                    void cache.invalidateQueries({
                      queryKey: ["cockpit", host.id, "overview"],
                    });
                  }
                });
              }}
            />
          </SettingsCard>
        </SettingsSection>
      </ScrollView>
    );
  }

  const addShortcut = () => {
    setShortcutError(null);
    setNotice(null);
    if (draft.customShortcuts.length >= 10) {
      setShortcutError(t(lang, "settings.shortcutMaxReached"));
      return;
    }
    const parsed = CustomShortcutSchema.safeParse({
      id: newId,
      label: newLabel,
      prompt: newPrompt,
    });
    if (!parsed.success) {
      setShortcutError(parsed.error.issues[0]?.message ?? "Invalid shortcut.");
      return;
    }
    if (draft.customShortcuts.some((item) => item.id === parsed.data.id)) {
      setShortcutError(t(lang, "settings.shortcutDuplicate"));
      return;
    }
    setDraft((prev) => ({
      ...prev,
      customShortcuts: [...prev.customShortcuts, parsed.data],
    }));
    setNewId("");
    setNewLabel("");
    setNewPrompt("");
  };

  const removeShortcut = (shortcut: CustomShortcutT) => {
    setNotice(null);
    setShortcutError(null);
    setDraft((prev) => ({
      ...prev,
      customShortcuts: prev.customShortcuts.filter(
        (item) => item.id !== shortcut.id,
      ),
    }));
  };

  const saveAll = async () => {
    setNotice(null);
    const ok = await settings.save(draft, settings.revision);
    if (ok) {
      setNotice(t(lang, "settings.saved"));
      await cache.invalidateQueries({
        queryKey: ["cockpit", host.id, "overview"],
      });
    }
  };

  const resetAll = async () => {
    setNotice(null);
    setShortcutError(null);
    const ok = await settings.reset();
    if (ok) {
      setLoadedRevision(null);
      setNotice(t(lang, "settings.saved"));
      await cache.invalidateQueries({
        queryKey: ["cockpit", host.id, "overview"],
      });
    }
  };

  const inputStyle = {
    color: c.foreground,
    backgroundColor: c.surface0,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding, gap: 20 }}
    >
      <SettingsSection title={t(lang, "settings.titleGeneral")}>
        <SettingsCard>
          <SettingsSelect
            label={t(lang, "settings.languageLabel")}
            hint={t(lang, "settings.languageHint")}
            value={draft.language}
            options={languageOptions}
            onValueChange={(language) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, language }));
            }}
          />
          <SettingsInput
            ref={continueRef}
            label={t(lang, "settings.continueLabel")}
            hint={t(lang, "settings.continueHint", {
              default: defaultContinuePrompt(lang),
            })}
            initialValue={draft.continuePrompt}
            placeholder={defaultContinuePrompt(lang)}
            onChangeText={(continuePrompt) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, continuePrompt }));
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(lang, "settings.titlePrivacy")}>
        <SettingsCard>
          <SettingsSwitch
            label={t(lang, "settings.aiBriefsLabel")}
            hint={t(lang, "settings.aiBriefsHint")}
            value={draft.aiBriefsEnabled}
            onValueChange={(aiBriefsEnabled) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, aiBriefsEnabled }));
            }}
          />
          <SettingsSwitch
            label={t(lang, "settings.transcriptsLabel")}
            hint={t(lang, "settings.transcriptsHint")}
            value={draft.readClaudeTranscripts}
            onValueChange={(readClaudeTranscripts) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, readClaudeTranscripts }));
            }}
          />
          <SettingsSwitch
            label={t(lang, "settings.githubPrLabel")}
            hint={t(lang, "settings.githubPrHint")}
            value={draft.queryGitHubPr}
            onValueChange={(queryGitHubPr) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, queryGitHubPr }));
            }}
          />
          <SettingsSwitch
            label={t(lang, "settings.usageSnapshotLabel")}
            hint={
              usageScriptConfigured
                ? t(lang, "settings.usageSnapshotConfigured")
                : t(lang, "settings.usageSnapshotMissing")
            }
            disabled={!usageScriptConfigured}
            value={usageScriptConfigured ? draft.usageSnapshotEnabled : false}
            onValueChange={(usageSnapshotEnabled) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, usageSnapshotEnabled }));
            }}
          />
          <SettingsSwitch
            label={t(lang, "settings.abliterationUsageLabel")}
            hint={t(lang, "settings.abliterationUsageHint")}
            value={draft.abliterationUsageEnabled}
            onValueChange={(abliterationUsageEnabled) => {
              setNotice(null);
              setDraft((prev) => ({ ...prev, abliterationUsageEnabled }));
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(lang, "settings.titleShortcuts")}>
        <SettingsCard>
          {draft.customShortcuts.length === 0 ? (
            <SettingsRow label={t(lang, "settings.shortcutsEmpty")} />
          ) : (
            draft.customShortcuts.map((shortcut) => (
              <SettingsAction
                key={shortcut.id}
                label={`${shortcut.label} (${shortcut.id})`}
                hint={shortcut.prompt}
                actionLabel={t(lang, "settings.shortcutRemove")}
                onPress={() => removeShortcut(shortcut)}
              />
            ))
          )}
          <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: c.border }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
              {t(lang, "settings.shortcutAddTitle")}
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              {t(lang, "settings.shortcutIdLabel")}
            </Text>
            <TextInput
              accessibilityLabel={t(lang, "settings.shortcutIdLabel")}
              value={newId}
              onChangeText={setNewId}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={t(lang, "settings.shortcutIdPlaceholder")}
              placeholderTextColor={c.foregroundMuted}
              style={inputStyle}
            />
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              {t(lang, "settings.shortcutLabelLabel")}
            </Text>
            <TextInput
              accessibilityLabel={t(lang, "settings.shortcutLabelLabel")}
              value={newLabel}
              onChangeText={setNewLabel}
              placeholder={t(lang, "settings.shortcutLabelPlaceholder")}
              placeholderTextColor={c.foregroundMuted}
              style={inputStyle}
            />
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              {t(lang, "settings.shortcutPromptLabel")}
            </Text>
            <TextInput
              accessibilityLabel={t(lang, "settings.shortcutPromptLabel")}
              value={newPrompt}
              onChangeText={setNewPrompt}
              placeholder={t(lang, "settings.shortcutPromptPlaceholder")}
              placeholderTextColor={c.foregroundMuted}
              multiline
              style={[inputStyle, { minHeight: 56 }]}
            />
            {shortcutError ? (
              <Text style={{ color: c.statusDanger, fontSize: 12 }}>
                {shortcutError}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(lang, "settings.shortcutAddAction")}
              disabled={draft.customShortcuts.length >= 10}
              onPress={addShortcut}
              style={{
                alignSelf: "flex-start",
                minHeight: 36,
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.border,
                backgroundColor: c.surface2,
                opacity: draft.customShortcuts.length >= 10 ? 0.5 : 1,
              }}
            >
              <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
                {t(lang, "settings.shortcutAddAction")}
              </Text>
            </Pressable>
          </View>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(lang, "settings.saveAction")}>
        <SettingsCard>
          <SettingsAction
            label={t(lang, "settings.saveRowLabel")}
            hint={notice ?? t(lang, "settings.saveRowHint")}
            error={settings.saveError}
            actionLabel={
              settings.saving
                ? t(lang, "settings.saving")
                : t(lang, "settings.saveAction")
            }
            disabled={settings.saving || !dirty}
            onPress={() => void saveAll()}
          />
          <SettingsAction
            label={t(lang, "settings.resetLabel")}
            hint={t(lang, "settings.resetHint")}
            actionLabel={t(lang, "settings.resetAction")}
            disabled={settings.saving}
            onPress={() => void resetAll()}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
