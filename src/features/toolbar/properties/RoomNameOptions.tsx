import { isRoomNameTooLong, MAX_ROOM_NAME_LENGTH } from "@app/roomName";
import { useApp } from "@app/store";
import { useId, useRef, useState } from "react";
import styles from "./RoomNameOptions.module.css";
import { useCommitOnClickAway } from "./useCommitOnClickAway";

export const ROOM_NAME_FIELD_ID = "room-name-input";

export function RoomNameOptions({ name }: { name: string }) {
  const dirty = useRef(false);
  const setSelectedRoomName = useApp((s) => s.setSelectedRoomName);
  const [draft, setDraft] = useState({ saved: name, value: name });
  const errorId = useId();
  if (draft.saved !== name) setDraft({ saved: name, value: name });
  const changed = draft.value !== name;
  const tooLong = changed && isRoomNameTooLong(draft.value);
  const commit = () => {
    if (!dirty.current) return;
    // The click-away commit can run before blur.
    dirty.current = false;
    if (changed && !tooLong) setSelectedRoomName(draft.value);
    setDraft({ saved: name, value: name });
  };
  const fieldRef = useCommitOnClickAway(commit);

  return (
    <form
      ref={fieldRef}
      className={styles.roomNameOptions}
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      <label htmlFor={ROOM_NAME_FIELD_ID}>Room name</label>
      <input
        id={ROOM_NAME_FIELD_ID}
        type="text"
        enterKeyHint="done"
        value={draft.value}
        aria-invalid={tooLong || undefined}
        aria-describedby={tooLong ? errorId : undefined}
        onChange={(event) => {
          dirty.current = true;
          setDraft({ saved: name, value: event.target.value });
        }}
        onBlur={commit}
      />
      {tooLong && (
        <span id={errorId} role="alert">
          Room names can be up to {MAX_ROOM_NAME_LENGTH} characters.
        </span>
      )}
    </form>
  );
}
