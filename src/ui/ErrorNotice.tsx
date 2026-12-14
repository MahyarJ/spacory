import clsx from "clsx";
import styles from "./ErrorNotice.module.css";

type ErrorNoticeProps = {
  message: string;
  id?: string;
  className?: string;
};

export function ErrorNotice({ message, id, className }: ErrorNoticeProps) {
  return (
    <div className={clsx(styles.notice, className)} id={id} role="alert">
      {message}
    </div>
  );
}
