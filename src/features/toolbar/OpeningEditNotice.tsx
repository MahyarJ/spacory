import { useApp } from "@app/store";
import { IconButton } from "@ui/Button";
import { ICON_SIZE } from "@ui/constants";
import { ErrorNotice } from "@ui/ErrorNotice";
import { X } from "lucide-react";
import styles from "./OpeningEditNotice.module.css";

export function OpeningEditNotice({
  message,
  id,
}: {
  message: string;
  id?: string;
}) {
  const setOpeningEditError = useApp((s) => s.setOpeningEditError);
  return (
    <div className={styles.openingEditError}>
      <ErrorNotice
        id={id}
        message={message}
        className={styles.openingEditMessage}
      />
      <IconButton
        className={styles.dismissOpeningEditError}
        label="Dismiss opening edit error"
        onClick={() => setOpeningEditError(null)}
      >
        <X size={ICON_SIZE} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
