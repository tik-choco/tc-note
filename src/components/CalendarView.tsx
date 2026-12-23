import type { JSX } from "preact";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useAppSettings, useT } from "../hooks/useAppSettings";
import { usePopoverDismiss } from "../hooks/usePopoverDismiss";
import { calendarMonth, calendarWeeks } from "../lib/calendar";
import { dailyNoteId, dateKey, isTemplateNote, weekKey, weeklyNoteId, type PeriodicKind } from "../lib/dailyNotes";
import type { Folder, NoteMeta } from "../lib/mistlib";
import { openPeriodic, openTemplate } from "../lib/periodicNotes";
import { Icon } from "./Icon";
import "../styles/calendar.css";

export interface CalendarViewProps {
  notes: NoteMeta[];
  folders: Folder[];
  activeId: string | null;
  onOpen(id: string, options: { newTab: boolean }): void;
  onChanged(): void;
  onError(error: unknown): void;
}

export function CalendarView({ notes, folders, activeId, onOpen, onChanged, onError }: CalendarViewProps) {
  const { language } = useAppSettings();
  const t = useT();
  const [month, setMonth] = useState(() => calendarMonth(new Date()));
  const [compact, setCompact] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const header = useRef<HTMLDivElement>(null);
  const templateButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const todayButton = useRef<HTMLButtonElement>(null);
  const monthStartButton = useRef<HTMLButtonElement>(null);
  const templateChoicesId = useId();
  const today = dateKey(new Date());
  const monthStart = dateKey(month);
  const viewingCurrentMonth = today.slice(0, 7) === monthStart.slice(0, 7);
  const weeks = useMemo(() => calendarWeeks(month, compact ? 1 : 0), [month, compact]);
  const noteIds = useMemo(() => new Set(notes.map(note => note.id)), [notes]);
  const activeNote = notes.find(note => note.id === activeId);
  const formats = useMemo(() => ({
    month: new Intl.DateTimeFormat(language, { year: "numeric", month: compact ? "short" : "long" }),
    weekday: new Intl.DateTimeFormat(language, { weekday: "short" }),
    fullDate: new Intl.DateTimeFormat(language, { dateStyle: "full" }),
  }), [language, compact]);

  usePopoverDismiss(header, templatesOpen, () => {
    if (header.current?.contains(document.activeElement)) templateButton.current?.focus();
    setTemplatesOpen(false);
  });

  useLayoutEffect(() => {
    if (!header.current) return;
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width <= 205));
    observer.observe(header.current);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const list = scroll.current;
    if (!list) return;
    const current = viewingCurrentMonth ? todayButton.current : monthStartButton.current;
    const top = compact && current
      ? list.scrollTop + current.getBoundingClientRect().top - list.getBoundingClientRect().top -
        (viewingCurrentMonth ? list.clientHeight / 3 : 0)
      : 0;
    list.scrollTop = top;
  }, [compact, month, today, viewingCurrentMonth]);

  function activate(event: JSX.TargetedMouseEvent<HTMLButtonElement>, open: () => Promise<string>) {
    if (event.type === "auxclick" && event.button !== 1) return;
    event.preventDefault();
    const newTab = event.button === 1 || event.ctrlKey || event.metaKey;
    void open().then(id => onOpen(id, { newTab })).catch(onError);
  }

  function periodicButton(kind: PeriodicKind, date: Date, className: string, label: string, children: JSX.Element | string) {
    const isDay = kind === "daily";
    const id = isDay ? dailyNoteId(date) : weeklyNoteId(date);
    const isToday = isDay && dateKey(date) === today;
    const isMonthStart = isDay && dateKey(date) === monthStart;
    const anchor = isToday && viewingCurrentMonth ? todayButton : isMonthStart ? monthStartButton : undefined;
    const open = (event: JSX.TargetedMouseEvent<HTMLButtonElement>) => {
      activate(event, () => openPeriodic(kind, date, { onChanged }));
    };
    return (
      <button type="button" class={className} key={id} ref={anchor}
        title={label} aria-label={label} aria-current={isToday ? "date" : activeId === id ? "page" : undefined}
        data-active={activeId === id} onClick={open} onAuxClick={open}>
        {children}
        {noteIds.has(id) && <span class="calendar-dot" aria-hidden="true" />}
      </button>
    );
  }

  function templateClick(event: JSX.TargetedMouseEvent<HTMLButtonElement>, kind: PeriodicKind) {
    activate(event, async () => {
      templateButton.current?.focus();
      setTemplatesOpen(false);
      const id = await openTemplate(kind);
      onChanged();
      return id;
    });
  }

  const monthLabel = formats.month.format(month);
  return (
    <div class="calendar-view" onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}>
      <div class="calendar-header" ref={header}>
        <button type="button" class="calendar-control" title={t("calendar.previousMonth")}
          aria-label={t("calendar.previousMonth")} onClick={() => setMonth(current => calendarMonth(current, -1))}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 5-6 7 6 7" />
          </svg>
        </button>
        <span class="calendar-month" title={monthLabel}>{monthLabel}</span>
        <button type="button" class="calendar-control" title={t("calendar.nextMonth")}
          aria-label={t("calendar.nextMonth")} onClick={() => setMonth(current => calendarMonth(current, 1))}>
          <Icon name="chevron-right" size={16} />
        </button>
        <button type="button" class="calendar-control" title={t("calendar.today")} aria-label={t("calendar.today")}
          onClick={() => setMonth(calendarMonth(new Date()))}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" />
            <path d="M5.5 2v3m5-3v3m-8 1.5h11" />
            <circle cx="8" cy="10" r="1" fill="currentColor" stroke="none" />
          </svg>
        </button>
        <button type="button" class="calendar-control" ref={templateButton} title={t("calendar.editTemplates")}
          aria-label={t("calendar.editTemplates")} aria-controls={templatesOpen ? templateChoicesId : undefined}
          aria-expanded={templatesOpen} data-active={activeNote ? isTemplateNote(activeNote, folders) : false}
          onClick={() => setTemplatesOpen(open => !open)}>
          <Icon name="note" size={16} />
        </button>
        {templatesOpen && (
          <div class="calendar-templates" id={templateChoicesId}>
            {(["daily", "weekly"] as const).map(kind => (
              <button type="button" key={kind} onClick={event => templateClick(event, kind)}
                onAuxClick={event => templateClick(event, kind)}>
                {t(kind === "daily" ? "calendar.dailyTemplate" : "calendar.weeklyTemplate")}
              </button>
            ))}
          </div>
        )}
      </div>
      <div class="calendar-scroll" ref={scroll}>
        {!compact && (
          <div class="calendar-grid" aria-hidden="true">
            <span />
            {weeks[0].days.map(day => <span class="calendar-weekday" key={dateKey(day)}>{formats.weekday.format(day)}</span>)}
          </div>
        )}
        {weeks.map(({ days, week }) => (
          <div key={weekKey(days[0])} class={compact ? "calendar-week-list" : "calendar-grid"}>
            {periodicButton("weekly", days[0], "calendar-week",
              weekKey(days[0]), compact ? weekKey(days[0]).slice(-3) : String(week))}
            {days.map(day => periodicButton("daily", day,
              day.getMonth() === month.getMonth() ? "calendar-day" : "calendar-day calendar-outside",
              formats.fullDate.format(day),
              <>
                <span>{day.getDate()}</span>
                {compact && <span class="calendar-weekday">{formats.weekday.format(day)}</span>}
              </>,
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
