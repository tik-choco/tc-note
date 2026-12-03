import { scopeInviteParam, type ScopeConfig } from "@tik-choco/mistvault";

export function inviteUrl(roomId: string, noteId: string | null, config?: ScopeConfig): string {
  const url = new URL(window.location.href);
  url.hash = "";
  if (noteId) url.searchParams.set("note", noteId);
  else url.searchParams.delete("note");
  url.searchParams.set("room", roomId);
  url.searchParams.set("mistl", scopeInviteParam(config ?? { mode: "auto", room: "" }));
  return url.toString();
}
