import type { ModuleDict } from "./types";

export const panesStrings = {
  "window.calendar": { ja: "カレンダー", en: "Calendar", zh: "日历", zhHant: "日曆", es: "Calendario", fr: "Calendrier", de: "Kalender", ko: "캘린더", pt: "Calendário" },
  "window.similar": { ja: "類似ノート", en: "Similar notes", zh: "相似笔记", zhHant: "相似筆記", es: "Notas similares", fr: "Notes similaires", de: "Ähnliche Notizen", ko: "비슷한 노트", pt: "Notas semelhantes" },
  "window.graph": { ja: "グラフ", en: "Graph", zh: "关系图", zhHant: "關係圖", es: "Grafo", fr: "Graphe", de: "Graph", ko: "그래프", pt: "Grafo" },
  "panes.merge": { ja: "タブにまとめる", en: "Combine as tabs", zh: "合并为标签页", zhHant: "合併為分頁", es: "Agrupar en pestañas", fr: "Regrouper en onglets", de: "Als Tabs zusammenfassen", ko: "탭으로 합치기", pt: "Agrupar em abas" },
  "panes.split": { ja: "分割して開く", en: "Split here", zh: "在此拆分", zhHant: "在此分割", es: "Dividir aquí", fr: "Diviser ici", de: "Hier teilen", ko: "여기에 분할", pt: "Dividir aqui" },
  "panes.tabs": { ja: "タブ", en: "Tabs", zh: "标签页", zhHant: "分頁", es: "Pestañas", fr: "Onglets", de: "Tabs", ko: "탭", pt: "Abas" },
  "panes.closeTab": { ja: "タブを閉じる", en: "Close tab", zh: "关闭标签页", zhHant: "關閉分頁", es: "Cerrar pestaña", fr: "Fermer l’onglet", de: "Tab schließen", ko: "탭 닫기", pt: "Fechar aba" },
  "panes.untitled": { ja: "無題", en: "Untitled", zh: "无标题", zhHant: "無標題", es: "Sin título", fr: "Sans titre", de: "Ohne Titel", ko: "제목 없음", pt: "Sem título" },
  "panes.dates": { ja: "更新日", en: "Edit dates", zh: "更新日期", zhHant: "更新日期", es: "Fechas de edición", fr: "Dates de modification", de: "Änderungsdaten", ko: "수정일", pt: "Datas de edição" },
  "panes.share": { ja: "共有", en: "Share", zh: "共享", zhHant: "共用", es: "Compartir", fr: "Partager", de: "Teilen", ko: "공유", pt: "Compartilhar" },
  "panes.memoTitle": { ja: (p) => `${p.title} メモ`, en: (p) => `${p.title} notes`, zh: (p) => `${p.title} 笔记`, zhHant: (p) => `${p.title} 筆記`, es: (p) => `Notas de ${p.title}`, fr: (p) => `Notes sur ${p.title}`, de: (p) => `Notizen zu ${p.title}`, ko: (p) => `${p.title} 메모`, pt: (p) => `Notas de ${p.title}` },
  "panes.saved": { ja: (p) => `「${p.title}」に保存しました`, en: (p) => `Saved to “${p.title}”`, zh: (p) => `已保存到“${p.title}”`, zhHant: (p) => `已儲存至「${p.title}」`, es: (p) => `Guardado en «${p.title}»`, fr: (p) => `Enregistré dans « ${p.title} »`, de: (p) => `In „${p.title}“ gespeichert`, ko: (p) => `“${p.title}”에 저장했습니다`, pt: (p) => `Salvo em “${p.title}”` },
  "panes.open": { ja: "開く", en: "Open", zh: "打开", zhHant: "開啟", es: "Abrir", fr: "Ouvrir", de: "Öffnen", ko: "열기", pt: "Abrir" },
  "panes.fileDeleted": { ja: (p) => `「${p.name}」を削除しました`, en: (p) => `Deleted “${p.name}”`, zh: (p) => `已删除“${p.name}”`, zhHant: (p) => `已刪除「${p.name}」`, es: (p) => `«${p.name}» eliminado`, fr: (p) => `« ${p.name} » supprimé`, de: (p) => `„${p.name}“ gelöscht`, ko: (p) => `“${p.name}”을(를) 삭제했습니다`, pt: (p) => `“${p.name}” excluído` },
  "panes.actionFailed": { ja: "完了できませんでした", en: "Could not finish", zh: "未能完成", zhHant: "未能完成", es: "No se pudo completar", fr: "Échec de l’opération", de: "Nicht abgeschlossen", ko: "완료하지 못했습니다", pt: "Não foi possível concluir" },
  "panes.understanding": { ja: "理解", en: "Understanding", zh: "理解", zhHant: "理解", es: "Comprensión", fr: "Compréhension", de: "Verständnis", ko: "이해", pt: "Compreensão" },
  "panes.markdown": { ja: "Markdown", en: "Markdown", zh: "Markdown", zhHant: "Markdown", es: "Markdown", fr: "Markdown", de: "Markdown", ko: "Markdown", pt: "Markdown" },
  "panes.links": { ja: "リンク", en: "Links", zh: "链接", zhHant: "連結", es: "Enlaces", fr: "Liens", de: "Links", ko: "링크", pt: "Links" },
} satisfies ModuleDict;
