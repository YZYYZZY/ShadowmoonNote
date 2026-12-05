//! Shadowmoon Note
//!
//! 一篇笔记 = 一个 .md 文件，存在 `文档\Shadowmoon Note\` 里。
//!
//! 为什么不建数据库：笔记是「你的文件」，不是「应用的数据」。
//! 用户随时能用记事本打开、能丢进网盘、能用任何编辑器改。
//! 一旦装进 SQLite，这些东西就都被锁住了。
//!
//! 目录默认在文档下，跟着 Desk 的思路：文件永远是普通文件。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/* ---------------- 笔记目录 ---------------- */

fn notes_dir() -> PathBuf {
    let base = std::env::var("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("Documents").join("Shadowmoon Note")
}

fn ensure_dir() -> Result<PathBuf, String> {
    let d = notes_dir();
    fs::create_dir_all(&d).map_err(|e| format!("建目录失败：{e}"))?;
    Ok(d)
}

/// 文件名校验：挡住路径穿越和 Windows 非法字符
fn safe_name(name: &str) -> Result<String, String> {
    let n = name.trim().trim_end_matches(".md");
    if n.is_empty() {
        return Err("名字不能为空".into());
    }
    if n.chars().count() > 120 {
        return Err("名字太长".into());
    }
    if n.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) {
        return Err("名字里不能有 / \\ : * ? \" < > |".into());
    }
    if n.starts_with('.') {
        return Err("名字不能以 . 开头".into());
    }
    Ok(format!("{n}.md"))
}

/* ---------------- 列表 ---------------- */

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    /// 文件名（不含 .md），也是主键
    pub name: String,
    /// 第一行非空内容，当作标题
    pub title: String,
    /// 修改时间（毫秒）
    pub modified: u64,
    /// 字节数
    pub size: u64,
    /// 正文摘要（去掉 markdown 记号）
    pub excerpt: String,
}

fn modified_ms(p: &Path) -> u64 {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 从正文里提炼标题和摘要
fn summarize(content: &str) -> (String, String) {
    let mut title = String::new();
    let mut body: Vec<String> = Vec::new();

    for line in content.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        if title.is_empty() {
            // 去掉标题记号
            title = t.trim_start_matches('#').trim().to_string();
            continue;
        }
        let cleaned = t.trim_start_matches(['#', '-', '>', '*', ' ']).trim();
        if !cleaned.is_empty() {
            body.push(cleaned.to_string());
        }
        if body.len() >= 2 {
            break;
        }
    }

    if title.is_empty() {
        title = "未命名".to_string();
    }
    let excerpt: String = body.join(" ").chars().take(80).collect();
    (title, excerpt)
}

#[tauri::command]
fn notes_dir_path() -> String {
    notes_dir().to_string_lossy().to_string()
}

#[tauri::command]
fn notes_list() -> Result<Vec<NoteMeta>, String> {
    let dir = ensure_dir()?;
    let mut out = Vec::new();

    let entries = fs::read_dir(&dir).map_err(|e| format!("读目录失败：{e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let Some(name) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let content = fs::read_to_string(&path).unwrap_or_default();
        let (title, excerpt) = summarize(&content);
        out.push(NoteMeta {
            name: name.to_string(),
            title,
            modified: modified_ms(&path),
            size: content.len() as u64,
            excerpt,
        });
    }

    // 最近改的在前
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(out)
}

#[tauri::command]
fn note_read(name: String) -> Result<String, String> {
    let file = safe_name(&name)?;
    let path = ensure_dir()?.join(file);
    fs::read_to_string(&path).map_err(|e| format!("读失败：{e}"))
}

#[tauri::command]
fn note_write(name: String, content: String) -> Result<u64, String> {
    let file = safe_name(&name)?;
    let dir = ensure_dir()?;
    let path = dir.join(&file);

    // 先写临时文件再 rename：写一半断电不会毁掉原笔记
    let tmp = dir.join(format!("{file}.tmp"));
    fs::write(&tmp, content.as_bytes()).map_err(|e| format!("写失败：{e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("保存失败：{e}"))?;
    Ok(modified_ms(&path))
}

#[tauri::command]
fn note_delete(name: String) -> Result<(), String> {
    let file = safe_name(&name)?;
    let path = ensure_dir()?.join(file);
    if path.exists() {
        fs::remove_file(&path).map_err(|e| format!("删除失败：{e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn note_rename(from: String, to: String) -> Result<String, String> {
    let old_file = safe_name(&from)?;
    let new_file = safe_name(&to)?;
    let dir = ensure_dir()?;
    let old_path = dir.join(&old_file);
    let new_path = dir.join(&new_file);

    if new_path.exists() {
        return Err("已经有同名的笔记了".into());
    }
    fs::rename(&old_path, &new_path).map_err(|e| format!("改名失败：{e}"))?;
    Ok(new_file.trim_end_matches(".md").to_string())
}

/* ---------------- 年度整活契约 ---------------- */

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CovenantView {
    launches: u32,
    answered: bool,
    accepted: bool,
    never_ask: bool,
    should_ask: bool,
    first_seen: String,
}

impl From<shadowmoon_covenant::Covenant> for CovenantView {
    fn from(c: shadowmoon_covenant::Covenant) -> Self {
        Self {
            launches: c.launches,
            answered: c.answered,
            accepted: c.accepted,
            never_ask: c.never_ask,
            should_ask: c.should_ask(),
            first_seen: c.first_seen,
        }
    }
}

#[tauri::command]
fn covenant_launch() -> CovenantView {
    shadowmoon_covenant::bump_launch().into()
}

#[tauri::command]
fn covenant_answer(accepted: bool, never: bool) -> CovenantView {
    shadowmoon_covenant::answer(accepted, never).into()
}

/* ---------------- 窗口 ---------------- */

#[tauri::command]
fn win_minimize(window: tauri::Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn win_toggle_maximize(window: tauri::Window) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn win_close(window: tauri::Window) {
    let _ = window.close();
}

#[tauri::command]
fn win_start_drag(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            notes_dir_path,
            notes_list,
            note_read,
            note_write,
            note_delete,
            note_rename,
            covenant_launch,
            covenant_answer,
            win_minimize,
            win_toggle_maximize,
            win_close,
            win_start_drag
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shadowmoon Note");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal() {
        assert!(safe_name("../../etc/passwd").is_err());
        assert!(safe_name("a/b").is_err());
        assert!(safe_name("").is_err());
        assert!(safe_name(".hidden").is_err());
    }

    #[test]
    fn accepts_chinese_and_appends_ext() {
        assert_eq!(safe_name("今天要做的事").unwrap(), "今天要做的事.md");
        assert_eq!(safe_name("周报.md").unwrap(), "周报.md");
    }

    #[test]
    fn rejects_windows_reserved_chars() {
        assert!(safe_name("a:b").is_err());
        assert!(safe_name("a*b").is_err());
    }

    #[test]
    fn summarize_picks_first_line_as_title() {
        let (t, e) = summarize("# 买菜\n\n- 番茄\n- 鸡蛋\n");
        assert_eq!(t, "买菜");
        assert!(e.contains("番茄"));
    }

    #[test]
    fn summarize_falls_back_when_empty() {
        let (t, _) = summarize("   \n\n  ");
        assert_eq!(t, "未命名");
    }
}
