import { isRoomNameTooLong, MAX_ROOM_NAME_LENGTH } from "@app/roomName";
import { useApp } from "@app/store";
import { useId, useRef, useState } from "react";
import styles from "./RoomNameOptions.module.css";

export const ROOM_NAME_FIELD_ID = "room-name-input";

export function RoomNameOptions({ name }: { name: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const setSelectedRoomName = useApp((s) => s.setSelectedRoomName);
  const [draft, setDraft] = useState({ saved: name, value: name });
  const errorId = useId();
  if (draft.saved !== name) setDraft({ saved: name, value: name });
  const changed = draft.value !== name;
  const tooLong = changed && isRoomNameTooLong(draft.value);

  return (
    <form
      className={styles.roomNameOptions}
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !tooLong) setSelectedRoomName(draft.value);
      }}
    >
      <label>
        Room name
        <input
          id={ROOM_NAME_FIELD_ID}
          ref={inputRef}
          type="text"
          value={draft.value}
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong ? errorId : undefined}
          onChange={(event) =>
            setDraft({ saved: name, value: event.target.value })
          }
        />
      </label>
      <button type="submit" disabled={!changed || tooLong}>
        Save
      </button>
      {name && (
        <button
          type="button"
          onClick={() => {
            setSelectedRoomName("");
            inputRef.current?.focus();
          }}
        >
          Clear
        </button>
      )}
      {tooLong && (
        <span id={errorId} className={styles.error} role="alert">
          Room names can be up to {MAX_ROOM_NAME_LENGTH} characters.
        </span>
      )}
    </form>
  );
}
