import type { PluginServerContext } from "@getpaseo/plugin/server";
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

export default function contribute(server: PluginServerContext) {
  const log = (line: string) => console.error(line);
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

  // The overview keeps the refresher's single-flight state, so it is built once, on the first call.
  let build: ReturnType<typeof createOverview> | null = null;

  const actionsFor = createActionServices({ getSettings });
  // Paseo hands its API only through handlers and hooks; the scheduler waits for the first one.
  const resume = createResumeScheduler({
    dir: stateDir(),
    actionsFor,
    paseoHome: defaultPaseoHome(),
    getSettings,
    getLanguage,
    log,
  });
  const stopResume = resume.start();
  const hooks = [
    server.addHook("agent.turn.before", async (_payload, { paseo }) => {
      resume.attach(paseo);
    }),
    server.addHook("agent.create.after", async (_payload, { paseo }) => {
      resume.attach(paseo);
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
    resume.attach(paseo);
    build ??= createOverview({ paseo, log, getSettings, getLanguage });
    return build({ locale: input.locale });
  });
  server.handle(prepare, async (input, { paseo }) => {
    await readySettings;
    rememberLocale(input.locale);
    return actionsFor(paseo).prepare(input);
  });
  server.handle(act, async (input, { paseo }) => {
    await readySettings;
    rememberLocale(input.locale);
    return actionsFor(paseo).act(input);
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
    resume.attach(paseo);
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
