import { useEffect, useRef, useState } from "react";

interface Props extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> {
  value: string;
  onCommit: (value: string) => void;
}

/** A setting that is typed: it applies when the field is left or on Enter, not at every letter
 *  (half a hotkey or half an address is not a setting). */
export function TextField({ value, onCommit, ...rest }: Props) {
  const [text, setText] = useState(value);
  // Being typed right now: a change arriving from another device must not replace it.
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setText(value);
  }, [value]);
  const commit = () => {
    if (!dirty.current) return;
    dirty.current = false;
    if (text !== value) onCommit(text);
  };
  // Leaving the screen with the cursor still in the field counts as leaving the field.
  const leave = useRef(commit);
  leave.current = commit;
  useEffect(() => () => leave.current(), []);
  return (
    <input
      {...rest}
      className="field-input"
      value={text}
      onChange={(e) => {
        dirty.current = true;
        setText(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}
