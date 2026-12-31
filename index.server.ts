import type {
  PluginHandlerContext,
  PluginServerContext,
} from "@getpaseo/plugin/server";
import {
  act,
  prepare,
  overview,
  prefsGet,
  prefsSet,
  resumeCancel,
  resumeList,
  resumeSchedule,
} from "./shared/cockpit";
import { resolveLanguage } from "./shared/i18n";
import {
  cockpitSettings,
  DEFAULT_COCKPIT_SETTINGS,
  type CockpitSettingsT,
} from "./shared/settings";
import { createAbliterationUsageSource } from "./server/abliteration-usage";
import { createActionServices } from "./server/act";
import { createOverview } from "./server/overview";
import { defaultPaseoHome } from "./server/paseo-cli";
import { stateDir } from "./server/paths";
import { createPrefsStore } from "./server/prefs";
import { createResumeScheduler } from "./server/resume";

type PaseoApi = PluginHandlerContext["paseo"];

function callerScope(
  context: PluginHandlerContext,
  serverPaseo: PaseoApi | null,
): string | undefined {
  const id = (context as { account?: { id?: unknown } }).account?.id;
  if (typeof id === "string" && id.length > 0) return id;
  if (serverPaseo && context.paseo !== serverPaseo) return "default";
  return undefined;
}

export default function contribute(server: PluginServerContext) {
  const log = (line: string) => console.error(line);
  // Paseo 0.23+ provides a long-lived `server.paseo` client while RPC handlers receive
  // a caller-scoped `context.paseo` that is disposed as soon as the handler returns.
  const serverPaseo = (server as { paseo?: PaseoApi }).paseo ?? null;
  const prefs = createPrefsStore({ dir: stateDir() });
  const hostSettings = server.registerSettings(cockpitSettings);
  let currentSettings: CockpitSettingsT = DEFAULT_COCKPIT_SETTINGS;
  let lastLocale: string | null = null;
  const applySettings = (state: Awaited<ReturnType<typeof hostSettings.read>>) => {
    currentSettings =
      state.status === "ready" ? state.values : DEFAULT_COCKPIT_SETTINGS;
  };
  const stopSettings = hostSettings.subscribe((state) => applySettings(state));
  const readySettings = hostSettings.read().then(applySettings).catch(() => {});
  const getSettings = () => currentSettings;
  const getLanguage = (locale?: string) =>
    resolveLanguage(currentSettings.language, locale ?? lastLocale);
  const rememberLocale = (locale?: string) => {
    if (locale) lastLocale = locale;
  };

  // The overview keeps caches and refresher single-flight state across calls.
  let build: ReturnType<typeof createOverview> | null = null;

  const actionsFor = createActionServices({ getSettings });
  // On Paseo 0.23+, attach the long-lived `server.paseo` immediately; on 0.22.x, wait for the first handler or hook.
  const resume = createResumeScheduler({
    dir: stateDir(),
    actionsFor,
    paseoHome: defaultPaseoHome(),
    getSettings,
    getLanguage,
    log,
  });
  if (serverPaseo) resume.attach(serverPaseo);
  const stopResume = resume.start();
  const hooks = [
    server.addHook("agent.turn.before", async (_payload, { paseo }) => {
      if (!serverPaseo) resume.attach(paseo);
    }),
    server.addHook("agent.create.after", async (_payload, { paseo }) => {
      if (!serverPaseo) resume.attach(paseo);
    }),
  ];

  if (typeof server.registerUsageSource === "function") {
    server.registerUsageSource(
      createAbliterationUsageSource({
        isEnabled: async () => {
          await readySettings;
          return getSettings().abliterationUsageEnabled;
        },
      }),
    );
  }
  server.handle(overview, async (input, { paseo }) => {
    await readySettings;
    rememberLocale(input.locale);
    if (!serverPaseo) resume.attach(paseo);
    build ??= createOverview({
      paseo: serverPaseo ?? undefined,
      log,
      getSettings,
      getLanguage,
    });
    return build({ locale: input.locale, paseo });
  });
  server.handle(prepare, async (input, context) => {
    await readySettings;
    rememberLocale(input.locale);
    return actionsFor(
      context.paseo,
      callerScope(context, serverPaseo),
    ).prepare(input);
  });
  server.handle(act, async (input, context) => {
    await readySettings;
    rememberLocale(input.locale);
    return actionsFor(context.paseo, callerScope(context, serverPaseo)).act(
      input,
    );
  });
  server.handle(prefsGet, async () => prefs.get());
  server.handle(prefsSet, async (input) =>
    prefs.set(input.surface, input.section, input.collapsed),
  );
  server.handle(resumeSchedule, async (input, { paseo }) => {
    await readySettings;
    rememberLocale(input.locale);
    return resume.schedule(paseo, input.target.ref, input.locale);
  });
  server.handle(resumeList, async (input, { paseo }) => {
    await readySettings;
    rememberLocale(input.locale);
    if (!serverPaseo) resume.attach(paseo);
    return resume.list(input.locale);
  });
  server.handle(resumeCancel, async (input) => {
    await readySettings;
    rememberLocale(input.locale);
    return resume.cancel(input.jobId, input.locale);
  });
  return () => {
    stopSettings();
    stopResume();
    hooks.forEach((off) => off());
  };
}
