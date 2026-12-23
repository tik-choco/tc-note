import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { useT } from "../hooks/useAppSettings";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { NOTE_ICONS } from "../lib/noteIcons";
import { isImeComposing } from "../lib/util";
import { Icon } from "./Icon";
import "../styles/small-popovers.css";

const segmenter = new Intl.Segmenter();
const emojiBase = String.raw`(?![0-9#*]|\p{Regional_Indicator}|\p{Emoji_Modifier})\p{Emoji}\uFE0F?`;
const modifiedEmoji = String.raw`\p{Emoji_Modifier_Base}\uFE0F?\p{Emoji_Modifier}`;
const emojiPart = "(" + modifiedEmoji + "|" + emojiBase + ")";
const emojiSequence = new RegExp("^" + emojiPart + "(?:\\u200D" + emojiPart + ")*$", "u");
const keycap = /^[0-9#*]\uFE0F?\u20E3$/u;
const flag = /^\p{Regional_Indicator}{2}$/u;
const subdivisionFlag = /^🏴\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}$/u;

export function firstEmoji(value: string): string | null {
  const first = segmenter.segment(value)[Symbol.iterator]().next().value?.segment;
  if (!first || first.length > 16) return null;
  return emojiSequence.test(first) || keycap.test(first) || flag.test(first) || subdivisionFlag.test(first)
    ? first
    : null;
}

export function IconPicker({ icon, onPick, label }: {
  icon: string | undefined;
  onPick(icon: string | null): void;
  label?: string;
}) {
  const t = useT();
  const name = label ?? t("share.icon");
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [custom, setCustom] = useState("");
  const selected = anchor ? firstEmoji(custom) : null;

  function close() {
    if (ref.current?.contains(document.activeElement)) trigger.current?.focus();
    setAnchor(null);
  }

  usePopoverDismiss(ref, !!anchor, close);

  function pick(value: string | null) {
    close();
    onPick(value);
  }

  const position: JSX.CSSProperties | undefined = anchor ? {
    "--small-popover-x": anchor.left + "px",
    "--small-popover-y": (anchor.bottom + 6) + "px",
  } : undefined;

  return (
    <div class="icon-picker" ref={ref} onClick={event => event.stopPropagation()}>
      <button type="button" ref={trigger} class={icon ? "icon-picker-btn" : "icon-picker-btn icon-picker-btn--empty"}
        aria-label={name} title={name} aria-haspopup="dialog" aria-expanded={!!anchor}
        onClick={event => {
          if (anchor) close();
          else {
            setCustom("");
            setAnchor(event.currentTarget.getBoundingClientRect());
          }
        }}>
        <span aria-hidden="true">{icon || "＋"}</span>
      </button>
      {anchor && (
        <div class="small-popover icon-picker-popover" role="dialog" aria-label={name} style={position}>
          <div class="icon-picker-grid">
            {NOTE_ICONS.map(item => (
              <button key={item} type="button" title={item} aria-label={item} aria-pressed={item === icon}
                onClick={() => pick(item)}>{item}</button>
            ))}
          </div>
          <div class="icon-picker-custom">
            <input value={custom} placeholder={t("share.customEmoji")} aria-label={t("share.customEmoji")}
              onInput={event => setCustom(event.currentTarget.value)} onKeyDown={event => {
                if (event.key === "Enter" && !isImeComposing(event)) {
                  event.preventDefault();
                  if (selected) pick(selected);
                }
              }} />
            <button type="button" disabled={!selected} title={t("share.applyIcon")} aria-label={t("share.applyIcon")}
              onClick={() => { if (selected) pick(selected); }}>
              <Icon name="check" size={16} />
            </button>
          </div>
          {icon && <button type="button" class="icon-picker-remove" onClick={() => pick(null)}>
            {t("share.removeIcon")}
          </button>}
        </div>
      )}
    </div>
  );
}
