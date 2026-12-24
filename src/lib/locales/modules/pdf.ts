import type { ModuleDict } from "./types";

export const pdfStrings = {
  "pdf.toolbar": {
    ja: "PDF ツールバー", en: "PDF toolbar", zh: "PDF 工具栏", zhHant: "PDF 工具列", es: "Barra de PDF",
    fr: "Barre d’outils PDF", de: "PDF-Werkzeugleiste", ko: "PDF 도구 모음", pt: "Barra de PDF",
  },
  "pdf.previous": {
    ja: "前のページ", en: "Previous page", zh: "上一页", zhHant: "上一頁", es: "Página anterior",
    fr: "Page précédente", de: "Vorherige Seite", ko: "이전 페이지", pt: "Página anterior",
  },
  "pdf.next": {
    ja: "次のページ", en: "Next page", zh: "下一页", zhHant: "下一頁", es: "Página siguiente",
    fr: "Page suivante", de: "Nächste Seite", ko: "다음 페이지", pt: "Próxima página",
  },
  "pdf.page": {
    ja: "ページ番号", en: "Page number", zh: "页码", zhHant: "頁碼", es: "Número de página",
    fr: "Numéro de page", de: "Seitennummer", ko: "페이지 번호", pt: "Número da página",
  },
  "pdf.zoomOut": {
    ja: "縮小", en: "Zoom out", zh: "缩小", zhHant: "縮小", es: "Alejar",
    fr: "Dézoomer", de: "Verkleinern", ko: "축소", pt: "Reduzir zoom",
  },
  "pdf.zoomIn": {
    ja: "拡大", en: "Zoom in", zh: "放大", zhHant: "放大", es: "Acercar",
    fr: "Zoomer", de: "Vergrößern", ko: "확대", pt: "Aumentar zoom",
  },
  "pdf.fitWidth": {
    ja: "幅に合わせる", en: "Fit width", zh: "适合宽度", zhHant: "符合寬度", es: "Ajustar al ancho",
    fr: "Ajuster à la largeur", de: "An Breite anpassen", ko: "너비에 맞추기", pt: "Ajustar à largura",
  },
  "pdf.actualSize": {
    ja: "等倍", en: "Actual size", zh: "实际大小", zhHant: "實際大小", es: "Tamaño real",
    fr: "Taille réelle", de: "Originalgröße", ko: "실제 크기", pt: "Tamanho real",
  },
  "pdf.readAloud": {
    ja: "読み上げ", en: "Read aloud", zh: "朗读", zhHant: "朗讀", es: "Leer en voz alta",
    fr: "Lire à voix haute", de: "Vorlesen", ko: "소리 내어 읽기", pt: "Ler em voz alta",
  },
  "pdf.pause": {
    ja: "一時停止", en: "Pause", zh: "暂停", zhHant: "暫停", es: "Pausar",
    fr: "Mettre en pause", de: "Pausieren", ko: "일시 정지", pt: "Pausar",
  },
  "pdf.resume": {
    ja: "読み上げを再開", en: "Resume reading", zh: "继续朗读", zhHant: "繼續朗讀", es: "Reanudar lectura",
    fr: "Reprendre la lecture", de: "Vorlesen fortsetzen", ko: "읽기 계속", pt: "Retomar leitura",
  },
  "pdf.stop": {
    ja: "読み上げを停止", en: "Stop reading", zh: "停止朗读", zhHant: "停止朗讀", es: "Detener lectura",
    fr: "Arrêter la lecture", de: "Vorlesen beenden", ko: "읽기 중지", pt: "Parar leitura",
  },
  "pdf.markdown": {
    ja: "Markdown 化", en: "Convert to Markdown", zh: "转换为 Markdown", zhHant: "轉換成 Markdown", es: "Convertir a Markdown",
    fr: "Convertir en Markdown", de: "In Markdown umwandeln", ko: "Markdown으로 변환", pt: "Converter para Markdown",
  },
  "pdf.understanding": {
    ja: "理解", en: "Understand", zh: "理解", zhHant: "理解", es: "Comprender",
    fr: "Comprendre", de: "Verstehen", ko: "이해", pt: "Entender",
  },
  "pdf.selection": {
    ja: "選択したテキスト", en: "Selected text", zh: "所选文本", zhHant: "選取的文字", es: "Texto seleccionado",
    fr: "Texte sélectionné", de: "Ausgewählter Text", ko: "선택한 텍스트", pt: "Texto selecionado",
  },
  "pdf.explain": {
    ja: "解説", en: "Explain", zh: "解释", zhHant: "解說", es: "Explicar",
    fr: "Expliquer", de: "Erklären", ko: "설명", pt: "Explicar",
  },
  "pdf.translate": {
    ja: "翻訳", en: "Translate", zh: "翻译", zhHant: "翻譯", es: "Traducir",
    fr: "Traduire", de: "Übersetzen", ko: "번역", pt: "Traduzir",
  },
  "pdf.ask": {
    ja: "質問", en: "Ask", zh: "提问", zhHant: "提問", es: "Preguntar",
    fr: "Poser une question", de: "Fragen", ko: "질문", pt: "Perguntar",
  },
  "pdf.quote": {
    ja: "引用", en: "Quote", zh: "引用", zhHant: "引用", es: "Citar",
    fr: "Citer", de: "Zitieren", ko: "인용", pt: "Citar",
  },
  "pdf.loading": {
    ja: "読み込み中…", en: "Loading…", zh: "正在加载…", zhHant: "載入中…", es: "Cargando…",
    fr: "Chargement…", de: "Wird geladen…", ko: "불러오는 중…", pt: "Carregando…",
  },
  "pdf.restoring": {
    ja: "ファイルの中身を mistvault から取得しています。", en: "Getting the file’s contents from mistvault.", zh: "正在从 mistvault 获取文件内容。", zhHant: "正在從 mistvault 取得檔案內容。", es: "Obteniendo el contenido del archivo desde mistvault.",
    fr: "Récupération du contenu du fichier depuis mistvault.", de: "Der Dateiinhalt wird aus mistvault abgerufen.", ko: "mistvault에서 파일 내용을 가져오는 중입니다.", pt: "Obtendo o conteúdo do arquivo do mistvault.",
  },
  "pdf.openError": {
    ja: "ファイルを開けませんでした。", en: "Could not open the file.", zh: "无法打开文件。", zhHant: "無法開啟檔案。", es: "No se pudo abrir el archivo.",
    fr: "Impossible d’ouvrir le fichier.", de: "Datei konnte nicht geöffnet werden.", ko: "파일을 열 수 없습니다.", pt: "Não foi possível abrir o arquivo.",
  },
  "pdf.unsupported": {
    ja: "このファイル形式は表示できません。", en: "This file format is unsupported.", zh: "不支持此文件格式。", zhHant: "不支援此檔案格式。", es: "Formato de archivo no compatible.",
    fr: "Format de fichier non pris en charge.", de: "Dieses Dateiformat wird nicht unterstützt.", ko: "지원되지 않는 파일 형식입니다.", pt: "Formato de arquivo incompatível.",
  },
  "pdf.aiUnavailable": {
    ja: "AI が利用できません。", en: "AI is unavailable.", zh: "AI 不可用。", zhHant: "AI 無法使用。", es: "La IA no está disponible.",
    fr: "L’IA est indisponible.", de: "KI ist nicht verfügbar.", ko: "AI를 사용할 수 없습니다.", pt: "A IA está indisponível.",
  },
  "pdf.aiError": {
    ja: "AI の応答を取得できませんでした。", en: "Could not get an AI response.", zh: "未能获取 AI 响应。", zhHant: "無法取得 AI 回覆。", es: "No se obtuvo respuesta de la IA.",
    fr: "Impossible d’obtenir une réponse de l’IA.", de: "Keine KI-Antwort erhalten.", ko: "AI 응답을 받지 못했습니다.", pt: "Não foi possível obter uma resposta da IA.",
  },
  "pdf.speechError": {
    ja: "読み上げできませんでした。", en: "Could not read this PDF aloud.", zh: "无法朗读此 PDF。", zhHant: "無法朗讀此 PDF。", es: "No se pudo leer este PDF en voz alta.",
    fr: "Impossible de lire ce PDF à voix haute.", de: "Dieses PDF konnte nicht vorgelesen werden.", ko: "이 PDF를 읽을 수 없습니다.", pt: "Não foi possível ler este PDF em voz alta.",
  },
  "pdf.markdownError": {
    ja: "Markdown 化できませんでした。", en: "Could not convert to Markdown.", zh: "无法转换为 Markdown。", zhHant: "無法轉換成 Markdown。", es: "No se pudo convertir a Markdown.",
    fr: "Impossible de convertir en Markdown.", de: "Umwandlung in Markdown fehlgeschlagen.", ko: "Markdown으로 변환하지 못했습니다.", pt: "Não foi possível converter para Markdown.",
  },
  "pdf.noText": {
    ja: "変換できる本文がありません。", en: "There is no text to convert.", zh: "没有可转换的文本。", zhHant: "沒有可轉換的文字。", es: "No hay texto para convertir.",
    fr: "Aucun texte à convertir.", de: "Kein Text zum Umwandeln vorhanden.", ko: "변환할 텍스트가 없습니다.", pt: "Não há texto para converter.",
  },
  "pdf.running": {
    ja: "処理中…", en: "Working…", zh: "正在处理…", zhHant: "處理中…", es: "Procesando…",
    fr: "Traitement…", de: "Wird verarbeitet…", ko: "처리 중…", pt: "Processando…",
  },
  "pdf.progress": {
    ja: p => `Markdown 化 ${p.done} / ${p.total}`, en: p => `Markdown ${p.done} / ${p.total}`,
    zh: p => `Markdown 转换 ${p.done} / ${p.total}`, zhHant: p => `Markdown 轉換 ${p.done} / ${p.total}`,
    es: p => `Markdown ${p.done} / ${p.total}`, fr: p => `Markdown ${p.done} / ${p.total}`,
    de: p => `Markdown ${p.done} / ${p.total}`, ko: p => `Markdown 변환 ${p.done} / ${p.total}`,
    pt: p => `Markdown ${p.done} / ${p.total}`,
  },
  "pdf.cancel": {
    ja: "取消", en: "Cancel", zh: "取消", zhHant: "取消", es: "Cancelar",
    fr: "Annuler", de: "Abbrechen", ko: "취소", pt: "Cancelar",
  },
  "pdf.cancelled": {
    ja: "取り消しました。", en: "Cancelled.", zh: "已取消。", zhHant: "已取消。", es: "Cancelado.",
    fr: "Annulé.", de: "Abgebrochen.", ko: "취소되었습니다.", pt: "Cancelado.",
  },
  "pdf.retry": {
    ja: "再試行", en: "Retry", zh: "重试", zhHant: "重試", es: "Reintentar",
    fr: "Réessayer", de: "Erneut versuchen", ko: "다시 시도", pt: "Tentar novamente",
  },
  "pdf.close": {
    ja: "閉じる", en: "Close", zh: "关闭", zhHant: "關閉", es: "Cerrar",
    fr: "Fermer", de: "Schließen", ko: "닫기", pt: "Fechar",
  },
  "pdf.emptyTable": {
    ja: "表が空です。", en: "The table is empty.", zh: "表格为空。", zhHant: "表格是空的。", es: "La tabla está vacía.",
    fr: "Le tableau est vide.", de: "Die Tabelle ist leer.", ko: "표가 비어 있습니다.", pt: "A tabela está vazia.",
  },
  "pdf.rows": {
    ja: p => `先頭 ${p.done} 行 / 全 ${p.total} 行`, en: p => `First ${p.done} of ${p.total} rows`,
    zh: p => `前 ${p.done} 行 / 共 ${p.total} 行`, zhHant: p => `前 ${p.done} 列 / 共 ${p.total} 列`,
    es: p => `Primeras ${p.done} de ${p.total} filas`, fr: p => `${p.done} premières lignes sur ${p.total}`,
    de: p => `Erste ${p.done} von ${p.total} Zeilen`, ko: p => `총 ${p.total}행 중 처음 ${p.done}행`,
    pt: p => `Primeiras ${p.done} de ${p.total} linhas`,
  },
} satisfies ModuleDict;
