import type {
  PluginClientContext,
  PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import {
  CockpitScreen,
  CockpitSidebarItem,
  CockpitSidebarView,
} from "./client/screen";
import { CockpitSettingsScreen } from "./client/settings-screen";
import { cockpitTranslations } from "./client/translations";

export default function contribute(client: PluginClientContext) {
  const cleanups: (() => void)[] = [];
  cleanups.push(
    client.addScreen({
      id: "main",
      title: "Cockpit",
      Component: CockpitScreen,
    }),
  );
  cleanups.push(
    client.addSidebarHeaderItem({
      id: "main",
      title: "Cockpit",
      Component: CockpitSidebarItem,
    }),
  );
  if (typeof client.addSidebarView === "function") {
    const SidebarView = (props: PluginSidebarViewProps) => (
      <CockpitSidebarView {...props} openScreen={client.openScreen} />
    );
    cleanups.push(
      client.addSidebarView({
        id: "cockpit",
        title: "Cockpit",
        description: cockpitTranslations.message("sidebarViewDescription"),
        Component: SidebarView,
      }),
    );
  }
  if (typeof client.addSettingsScreen === "function") {
    cleanups.push(
      client.addSettingsScreen({
        id: "cockpit",
        title: cockpitTranslations.message("settingsTitle"),
        icon: "LayoutDashboard",
        Component: CockpitSettingsScreen,
      }),
    );
  }
  return () => {
    for (const remove of cleanups) remove();
  };
}
