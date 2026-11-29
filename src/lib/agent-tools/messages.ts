import { aiSettingsLocale } from "../aiSettingsMessages";

const messages = {
  en: {
    heading: "Agent tools", shared: "Pairing is shared with other tik-choco apps on the same site.",
    confirmation: "Write operations require confirmation every time.",
    unpaired: "Not paired", connecting: "Connecting…", connected: "Connected", error: "Error",
    code: "Pairing code", pair: "Pair", unpair: "Unpair", fingerprint: "Fingerprint",
    tools: "Available tools", read: "Read only", write: "Write",
    list: "List notes", get: "Get note", create: "Create note",
    unavailable: "Pairing is not available yet.", failed: "Operation failed.",
    confirm: "Confirm agent tool call", tool: "Tool", deny: "Deny", allow: "Allow",
    showFull: "Show full arguments",
  },
  ja: {
    heading: "Agent ツール", shared: "同じサイトの tik-choco アプリでペアリング済みなら共有されます",
    confirmation: "書き込みは毎回確認します",
    unpaired: "未ペアリング", connecting: "接続中…", connected: "接続済み", error: "エラー",
    code: "ペアリングコード", pair: "ペアリング", unpair: "ペアリング解除", fingerprint: "フィンガープリント",
    tools: "公開ツール", read: "読み取り専用", write: "書き込み",
    list: "ノート一覧", get: "ノート取得", create: "ノート作成",
    unavailable: "ペアリング機能はまだ利用できません。", failed: "操作に失敗しました。",
    confirm: "Agent ツールの実行確認", tool: "ツール", deny: "拒否", allow: "許可",
    showFull: "全文を表示",
  },
  "zh-CN": {
    heading: "Agent 工具", shared: "如果同一站点的 tik-choco 应用已配对，则会共享配对状态。",
    confirmation: "每次写入都需要确认。",
    unpaired: "未配对", connecting: "正在连接…", connected: "已连接", error: "错误",
    code: "配对码", pair: "配对", unpair: "解除配对", fingerprint: "指纹",
    tools: "可用工具", read: "只读", write: "写入",
    list: "笔记列表", get: "获取笔记", create: "创建笔记",
    unavailable: "配对功能尚不可用。", failed: "操作失败。",
    confirm: "确认 Agent 工具调用", tool: "工具", deny: "拒绝", allow: "允许",
    showFull: "显示完整参数",
  },
  "zh-TW": {
    heading: "Agent 工具", shared: "如果同一網站的 tik-choco 應用程式已配對，則會共用配對狀態。",
    confirmation: "每次寫入都需要確認。",
    unpaired: "未配對", connecting: "正在連線…", connected: "已連線", error: "錯誤",
    code: "配對碼", pair: "配對", unpair: "解除配對", fingerprint: "指紋",
    tools: "可用工具", read: "唯讀", write: "寫入",
    list: "筆記清單", get: "取得筆記", create: "建立筆記",
    unavailable: "配對功能尚未開放。", failed: "操作失敗。",
    confirm: "確認 Agent 工具呼叫", tool: "工具", deny: "拒絕", allow: "允許",
    showFull: "顯示完整參數",
  },
};

export function agentToolMessages(language: string) {
  return messages[aiSettingsLocale(language)];
}
