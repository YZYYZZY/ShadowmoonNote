import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n, PreferenceControls } from "./lib/i18n";
import { isShell } from "./lib/format";

interface NoteMeta {
  name: string;
  title: string;
  modified: number;
  size: number;
  excerpt: string;
}

interface Toast {
  msg: string;
  bad?: boolean;
}

const isTauri = isShell();

/** 浏览器预览用的假数据 */
const DEMO_NOTES: NoteMeta[] = [
  { name: "周报", title: "这周做了什么", modified: Date.now() - 3600_000, size: 240, excerpt: "把契约弹窗铺到 15 个应用；Node 加了带宽测试" },
  { name: "想法", title: "关于 Note 的定位", modified: Date.now() - 86400_000, size: 180, excerpt: "一篇一个 .md 文件，不建数据库" },
  { name: "买菜", title: "买菜", modified: Date.now() - 172800_000, size: 60, excerpt: "番茄 鸡蛋 面条" },
];
const DEMO_CONTENT: Record<string, string> = {
  周报: "这周做了什么\n\n把契约弹窗铺到 15 个应用。\nNode 加了带宽测试。",
  想法: "关于 Note 的定位\n\n一篇一个 .md 文件，不建数据库。\n文件永远是你的。",
  买菜: "买菜\n\n番茄 鸡蛋 面条",
};

function ago(ts: number, t: (k: string, v?: Record<string, string | number>) => string): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return t("刚刚");
  if (mins < 60) return t("{n} 分钟前", { n: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t("{n} 小时前", { n: hrs });
  return t("{n} 天前", { n: Math.floor(hrs / 24) });
}

function countChars(s: string): number {
  return s.replace(/\s/g, "").length;
}

export default function App() {
  const { t, td } = useI18n();
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [active, setActive] = useState<string>("");
  const [content, setContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const saveTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const lastSaved = useRef<number>(0);
  /**
   * open() 要用 flush()，但 flush 定义在后面。
   * 直接引用会拿到创建那次渲染的旧闭包（切换笔记时可能拿旧 active 去保存），
   * 所以用 ref 持有最新版本。
   */
  const flushRef = useRef<() => Promise<void>>(async () => {});

  const notify = useCallback((msg: string, bad = false) => {
    setToast({ msg, bad });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  /* ---------- 读列表 ---------- */
  const loadList = useCallback(async () => {
    if (!isTauri) {
      setNotes(DEMO_NOTES);
      return;
    }
    try {
      const list = await invoke<NoteMeta[]>("notes_list");
      setNotes(list);
    } catch (e) {
      notify(String(e), true);
    }
  }, [notify]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  /* ---------- 打开一篇 ---------- */
  const open = useCallback(
    async (name: string) => {
      if (dirty) await flushRef.current();
      const meta = notes.find((n) => n.name === name);
      const stamp = meta?.modified ?? Date.now();
      if (!isTauri) {
        setActive(name);
        setContent(DEMO_CONTENT[name] ?? "");
        setDirty(false);
        lastSaved.current = stamp;
        return;
      }
      try {
        const text = await invoke<string>("note_read", { name });
        setActive(name);
        setContent(text);
        setDirty(false);
        lastSaved.current = stamp;
      } catch (e) {
        notify(String(e), true);
      }
    },
    [dirty, notes]
  );

  /* ---------- 保存 ---------- */
  const persist = useCallback(
    async (name: string, text: string) => {
      if (!isTauri) {
        DEMO_CONTENT[name] = text;
        lastSaved.current = Date.now();
        setDirty(false);
        setNotes((prev) =>
          prev.map((n) => (n.name === name ? { ...n, modified: Date.now(), size: text.length } : n))
        );
        return;
      }
      setSaving(true);
      try {
        const ts = await invoke<number>("note_write", { name, content: text });
        lastSaved.current = ts;
        setDirty(false);
        setNotes((prev) =>
          prev.map((n) => (n.name === name ? { ...n, modified: ts, size: text.length } : n))
        );
      } catch (e) {
        notify(String(e), true);
      } finally {
        setSaving(false);
      }
    },
    [notify]
  );

  const flush = useCallback(async () => {
    if (!active || !dirty) return;
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    await persist(active, content);
  }, [active, dirty, content, persist]);

  // 让 open() 始终拿到最新的 flush（见上面 flushRef 的说明）
  flushRef.current = flush;

  /* ---------- 编辑（自动保存 800ms） ---------- */
  const onChange = (v: string) => {
    setContent(v);
    setDirty(true);
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void persist(active, v);
    }, 800);
  };

  /* ---------- 新建 ---------- */
  const create = useCallback(async () => {
    const base = "未命名";
    let name = base;
    let i = 2;
    while (notes.some((n) => n.name === name)) {
      name = `${base} ${i++}`;
    }

    if (!isTauri) {
      const meta: NoteMeta = {
        name,
        title: t("未命名"),
        modified: Date.now(),
        size: 0,
        excerpt: "",
      };
      DEMO_CONTENT[name] = "";
      setNotes((prev) => [meta, ...prev]);
      setActive(name);
      setContent("");
      setDirty(false);
      return;
    }

    try {
      await invoke("note_write", { name, content: "" });
      await loadList();
      setActive(name);
      setContent("");
      setDirty(false);
    } catch (e) {
      notify(String(e), true);
    }
  }, [notes, loadList, notify, t]);

  /* ---------- 删除 ---------- */
  const remove = useCallback(
    async (name: string) => {
      if (!window.confirm(t("确认删除？"))) return;
      try {
        if (isTauri) await invoke("note_delete", { name });
        else delete DEMO_CONTENT[name];

        setNotes((prev) => prev.filter((n) => n.name !== name));
        if (active === name) {
          setActive("");
          setContent("");
        }
      } catch (e) {
        notify(String(e), true);
      }
    },
    [active, notify, t]
  );

  /* ---------- 改名 ---------- */
  const commitRename = useCallback(async () => {
    if (!renaming) return;
    const to = renameValue.trim();
    setRenaming(null);
    if (!to || to === renaming) return;

    try {
      if (isTauri) {
        const name = await invoke<string>("note_rename", { from: renaming, to });
        await loadList();
        if (active === renaming) setActive(name);
      } else {
        DEMO_CONTENT[to] = DEMO_CONTENT[renaming] ?? "";
        delete DEMO_CONTENT[renaming];
        setNotes((prev) => prev.map((n) => (n.name === renaming ? { ...n, name: to } : n)));
        if (active === renaming) setActive(to);
      }
    } catch (e) {
      notify(String(e), true);
    }
  }, [renaming, renameValue, loadList, active, notify]);

  /* ---------- 键盘 ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "n") {
        e.preventDefault();
        void create();
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flush();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [create, flush]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) => n.name.toLowerCase().includes(q) || n.title.toLowerCase().includes(q) || n.excerpt.toLowerCase().includes(q)
    );
  }, [notes, query]);

  const words = countChars(content);

  return (
    <div className="app">
      <header className="topbar" data-tauri-drag-region
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const el = e.target as HTMLElement;
          if (el.closest("button, input, a, select, .pref-group")) return;
          void import("@tauri-apps/api/core")
            .then(({ invoke }) => invoke("win_start_drag"))
            .catch(() => {});
        }}
        >
        <span className="brand">Shadowmoon <b>Note</b></span>
        <span className="spacer" data-tauri-drag-region />
        <button className="btn primary" onClick={() => void create()}>{t("新建")}</button>
        <PreferenceControls />
        <div className="win-controls">
          <button className="wc" aria-label={t("最小化")} onClick={() => isTauri && void invoke("win_minimize")}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 5h6" stroke="currentColor" strokeWidth="1.2" /></svg>
          </button>
          <button className="wc" aria-label={t("最大化")} onClick={() => isTauri && void invoke("win_toggle_maximize")}>
            <svg width="10" height="10" viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
          </button>
          <button className="wc close" aria-label={t("关闭")} onClick={() => isTauri && void invoke("win_close")}>
            <svg width="10" height="10" viewBox="0 0 10 10"><path d="m2 2 6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.2" /></svg>
          </button>
        </div>
      </header>

      <div className="body">
        <aside className="list">
          <div className="search">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("搜索")}
              spellCheck={false}
            />
          </div>

          <div className="items">
            {filtered.length === 0 ? (
              <div className="empty">
                <p>{notes.length ? t("没有笔记") : t("点右上角新建一篇")}</p>
              </div>
            ) : (
              filtered.map((n) => (
                <div
                  key={n.name}
                  className={`item${active === n.name ? " on" : ""}`}
                  onClick={() => void open(n.name)}
                  onDoubleClick={() => {
                    setRenaming(n.name);
                    setRenameValue(n.name);
                  }}
                >
                  <div className="t">{n.title || t("未命名")}</div>
                  {n.excerpt && <div className="x">{n.excerpt}</div>}
                  <div className="m mono">{ago(n.modified, t)}</div>
                </div>
              ))
            )}
          </div>

          <div className="list-foot">
            <span className="mono">{filtered.length} / {notes.length}</span>
          </div>
        </aside>

        <main className="editor-wrap">
          {active ? (
            <>
              <div className="editor-head">
                <span className="name">{active}</span>
                <span className="spacer" />
                <span className={`state mono${dirty ? " dirty" : ""}`}>
                  {saving ? t("保存中") : dirty ? t("未保存") : t("已保存")}
                </span>
                <button className="link" onClick={() => { setRenaming(active); setRenameValue(active); }}>{t("改名")}</button>
                <button className="link danger" onClick={() => void remove(active)}>{t("删除")}</button>
              </div>
              <textarea
                className="editor mono"
                value={content}
                onChange={(e) => onChange(e.target.value)}
                placeholder={t("开始写点什么")}
                spellCheck={false}
              />
              <div className="editor-foot">
                <span>{t("字数")} <b className="mono">{words}</b></span>
                <span className="dot">·</span>
                <span>{t("上次修改")} <span className="mono">{lastSaved.current ? ago(lastSaved.current, t) : "—"}</span></span>
              </div>
            </>
          ) : (
            <div className="empty big">
              <p>{notes.length ? t("选择左侧笔记") : t("点右上角新建一篇")}</p>
            </div>
          )}
        </main>
      </div>

      {renaming && (
        <div className="mask" onClick={() => setRenaming(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>{t("改名")}</h3>
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commitRename();
                if (e.key === "Escape") setRenaming(null);
              }}
              spellCheck={false}
            />
            <div className="actions">
              <button className="btn ghost" onClick={() => setRenaming(null)}>{t("取消")}</button>
              <button className="btn primary" onClick={() => void commitRename()}>{t("确定")}</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast${toast.bad ? " bad" : ""}`}>{td(toast.msg)}</div>}
    </div>
  );
}
