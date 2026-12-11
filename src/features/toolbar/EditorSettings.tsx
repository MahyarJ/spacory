import { ICON_SIZE } from "@ui/constants";
import { Popover } from "@ui/Popover";
import { Settings } from "lucide-react";
import { useState } from "react";
import styles from "./EditorSettings.module.css";
import { MeasurementSystemSwitch } from "./MeasurementSystemSwitch";
import { ThemeSwitch } from "./ThemeSwitch";

export function EditorSettings() {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Settings"
      trigger="icon"
      triggerIcon={<Settings size={ICON_SIZE} aria-hidden="true" />}
      open={open}
      onOpenChange={setOpen}
      contentClassName={styles.settingsPanel}
    >
      <section aria-label="Settings">
        <div>
          <p>Theme</p>
          <ThemeSwitch />
        </div>
        <div>
          <p>Measurement system</p>
          <MeasurementSystemSwitch />
        </div>
      </section>
    </Popover>
  );
}
