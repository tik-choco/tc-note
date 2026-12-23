import type { JSX } from "preact";
import { Icon, type IconName } from "../Icon";

const paths = {
  home: "M3 11 12 3l9 8M6 9v12h12V9m-8 12v-6h4v6",
  back: "m15 6-6 6 6 6",
  download: "M12 4v11m-4-4 4 4 4-4M5 17v3h14v-3",
  tab: "M11 5H5v14h14v-6m-6-8h6v6m0-6-8 8",
  pdf: "M5 3h9l5 5v13H5zm9 0v5h5M8 17l3-6 3 6m-5-2h4",
  image: "M3 4h18v16H3zm0 12 5-5 3 3 4-5 6 7M8 8h.01",
  table: "M3 4h18v16H3zm0 5h18M3 14h18M9 9v11m6-11v11",
  file: "M6 3h8l4 4v14H6zm8 0v4h4",
} satisfies Record<string, string>;

export type FileTreeIconName = IconName | keyof typeof paths;

export function FileTreeIcon({ name }: { name: FileTreeIconName }): JSX.Element {
  if (!Object.hasOwn(paths, name)) return <Icon name={name as IconName} size={14} />;
  return (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name as keyof typeof paths]} />
    </svg>
  );
}
