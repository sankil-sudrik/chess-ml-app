// A small window around the web folder. Everything, the model included, runs in the page.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use tauri::Manager;

/// Saves a game file in Documents/Chess Predictor and returns its path.
#[tauri::command]
fn save_text(app: tauri::AppHandle, name: String, text: String) -> Result<String, String> {
    let safe = (name.ends_with(".pgn") || name.ends_with(".json"))
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
        && !name.contains("..");
    if !safe {
        return Err("the file name is not allowed".into());
    }
    let folder = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|e| e.to_string())?
        .join("Chess Predictor");
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let file = folder.join(name);
    fs::write(&file, text).map_err(|e| e.to_string())?;
    Ok(file.display().to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![save_text])
        .run(tauri::generate_context!())
        .expect("the window could not be opened");
}
