import { ROOM_LABEL_FONT_FAMILY } from "@geometry/roomLabels";

export function editorFontFamily() {
  return (
    getComputedStyle(document.documentElement).fontFamily ||
    ROOM_LABEL_FONT_FAMILY
  );
}
