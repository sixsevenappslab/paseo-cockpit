import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const SETTINGS_LANGUAGES = ["auto", "en", "es"] as const;
export type SettingsLanguageT = (typeof SETTINGS_LANGUAGES)[number];

export const CustomShortcutSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(
      /^[a-z0-9_-]{1,32}$/,
      "Shortcut ID must use 1-32 lowercase letters, digits, '-' or '_'.",
    ),
  label: z.string().trim().min(1, "Label is required.").max(40),
  prompt: z.string().trim().min(1, "Prompt is required.").max(1000),
});
export type CustomShortcutT = z.infer<typeof CustomShortcutSchema>;

const uniqueShortcutIds = (items: readonly CustomShortcutT[]) =>
  new Set(items.map((item) => item.id)).size === items.length;

export const CockpitSettingsSchema = z.object({
  language: z.enum(SETTINGS_LANGUAGES).default("auto"),
  continuePrompt: z.string().trim().max(200).default(""),
  customShortcuts: z
    .array(CustomShortcutSchema)
    .max(10, "At most 10 custom shortcuts are allowed.")
    .refine(uniqueShortcutIds, "Shortcut IDs must be unique.")
    .default([]),
  aiBriefsEnabled: z.boolean().default(false),
  readClaudeTranscripts: z.boolean().default(false),
  queryGitHubPr: z.boolean().default(true),
  usageSnapshotEnabled: z.boolean().default(false),
  abliterationUsageEnabled: z.boolean().default(true),
});
export type CockpitSettingsT = z.infer<typeof CockpitSettingsSchema>;

export const DEFAULT_COCKPIT_SETTINGS: CockpitSettingsT =
  CockpitSettingsSchema.parse({});

export const cockpitSettings = defineSettings({
  id: "cockpit",
  scope: "host",
  version: 1,
  schema: CockpitSettingsSchema,
});
