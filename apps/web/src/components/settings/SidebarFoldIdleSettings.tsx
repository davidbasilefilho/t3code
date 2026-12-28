import {
  DEFAULT_UNIFIED_SETTINGS,
  SIDEBAR_FOLD_IDLE_MIN_SECONDS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { Switch } from "../ui/switch";
import { IntervalSecondsField } from "./IntervalSecondsField";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export const SIDEBAR_FOLD_IDLE_DEFAULTS = {
  sidebarFoldIdleSettled: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSettled,
  sidebarFoldIdleSnoozed: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSnoozed,
  sidebarFoldIdleWorking: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleWorking,
  sidebarFoldIdleSeconds: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSeconds,
} as const;

export function sidebarFoldIdleChangedLabels(
  settings: Pick<
    UnifiedSettings,
    | "sidebarFoldIdleSettled"
    | "sidebarFoldIdleSnoozed"
    | "sidebarFoldIdleWorking"
    | "sidebarFoldIdleSeconds"
  >,
  gt: ReturnType<typeof useGT>,
): ReadonlyArray<string> {
  return [
    ...(settings.sidebarFoldIdleSettled !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSettled
      ? [gt`Fold Settled when idle`]
      : []),
    ...(settings.sidebarFoldIdleSnoozed !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSnoozed
      ? [gt`Fold Snoozed when idle`]
      : []),
    ...(settings.sidebarFoldIdleWorking !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleWorking
      ? [gt`Fold Working when idle`]
      : []),
    ...(settings.sidebarFoldIdleSeconds !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSeconds
      ? [gt`Fold after`]
      : []),
  ];
}

export function SidebarFoldIdleRows() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <>
      <SettingsRow
        {...setting("fold-idle-settled")}
        description={<T>Close the Settled section when the sidebar goes unused for a while.</T>}
        resetAction={
          settings.sidebarFoldIdleSettled !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSettled ? (
            <SettingResetButton
              ariaLabel={gt`Reset folding Settled to default`}
              onClick={() =>
                updateSettings({
                  sidebarFoldIdleSettled: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSettled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sidebarFoldIdleSettled}
            onCheckedChange={(checked) =>
              updateSettings({ sidebarFoldIdleSettled: Boolean(checked) })
            }
            aria-label={gt`Fold Settled when idle`}
          />
        }
      />
      <SettingsRow
        {...setting("fold-idle-snoozed")}
        description={<T>Close the Snoozed section when the sidebar goes unused for a while.</T>}
        resetAction={
          settings.sidebarFoldIdleSnoozed !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSnoozed ? (
            <SettingResetButton
              ariaLabel={gt`Reset folding Snoozed to default`}
              onClick={() =>
                updateSettings({
                  sidebarFoldIdleSnoozed: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSnoozed,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sidebarFoldIdleSnoozed}
            onCheckedChange={(checked) =>
              updateSettings({ sidebarFoldIdleSnoozed: Boolean(checked) })
            }
            aria-label={gt`Fold Snoozed when idle`}
          />
        }
      />
      <SettingsRow
        {...setting("fold-idle-working")}
        description={<T>Close the Working section when the sidebar goes unused for a while.</T>}
        resetAction={
          settings.sidebarFoldIdleWorking !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleWorking ? (
            <SettingResetButton
              ariaLabel={gt`Reset folding Working to default`}
              onClick={() =>
                updateSettings({
                  sidebarFoldIdleWorking: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleWorking,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.sidebarFoldIdleWorking}
            onCheckedChange={(checked) =>
              updateSettings({ sidebarFoldIdleWorking: Boolean(checked) })
            }
            aria-label={gt`Fold Working when idle`}
          />
        }
      />
      <SettingsRow
        {...setting("fold-idle-seconds")}
        description={
          <T>Seconds without using the sidebar before the sections chosen above close.</T>
        }
        resetAction={
          settings.sidebarFoldIdleSeconds !== DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSeconds ? (
            <SettingResetButton
              ariaLabel={gt`Reset fold time to default`}
              onClick={() =>
                updateSettings({
                  sidebarFoldIdleSeconds: DEFAULT_UNIFIED_SETTINGS.sidebarFoldIdleSeconds,
                })
              }
            />
          ) : null
        }
        control={
          <IntervalSecondsField
            labels={{
              decrease: gt`Decrease fold time`,
              input: gt`Fold time in seconds`,
              increase: gt`Increase fold time`,
            }}
            value={settings.sidebarFoldIdleSeconds}
            min={SIDEBAR_FOLD_IDLE_MIN_SECONDS}
            step={5}
            onCommit={(seconds) => updateSettings({ sidebarFoldIdleSeconds: seconds })}
          />
        }
      />
    </>
  );
}
