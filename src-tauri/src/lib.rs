#[cfg(windows)]
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
#[cfg(target_os = "macos")]
use objc2::MainThreadMarker;
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSFloatingWindowLevel, NSScreen, NSStatusWindowLevel, NSWindow};
#[cfg(target_os = "macos")]
use tauri::{
    ActivationPolicy,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
};
use tauri::Manager;
#[cfg(not(target_os = "macos"))]
use tauri::PhysicalPosition;
#[cfg(windows)]
use std::time::{SystemTime, UNIX_EPOCH};
#[cfg(windows)]
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession,
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionMediaProperties,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
#[cfg(windows)]
use windows::Storage::Streams::{DataReader, InputStreamOptions};
#[cfg(windows)]
use windows::Win32::Foundation::{BOOL, RECT};
#[cfg(windows)]
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
#[cfg(windows)]
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
#[cfg(windows)]
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
#[cfg(windows)]
use std::sync::atomic::{AtomicI32, Ordering as AtomicOrdering};
#[cfg(windows)]
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW, IsIconic, IsWindowVisible,
};

#[cfg(any(windows, target_os = "macos"))]
#[derive(Serialize)]
struct MediaSessionInfo {
    title: String,
    artist: String,
    album: String,
    is_playing: bool,
    cover_url: Option<String>,
    position_sec: f64,
    duration_sec: f64,
}

#[cfg(windows)]
fn read_thumbnail_base64(
    props: &GlobalSystemMediaTransportControlsSessionMediaProperties,
) -> Option<String> {
    let thumb_ref = props.Thumbnail().ok()?;
    let stream = thumb_ref.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()? as u32;
    if size == 0 || size > 4_000_000 {
        return None;
    }

    let input_stream = stream.GetInputStreamAt(0).ok()?;
    let reader = DataReader::CreateDataReader(&input_stream).ok()?;
    let _ = reader.SetInputStreamOptions(InputStreamOptions::None);
    let _ = reader.LoadAsync(size).ok()?.get().ok()?;

    let mut buffer = vec![0u8; size as usize];
    if reader.ReadBytes(&mut buffer).is_err() {
        return None;
    }

    let mime = if buffer.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if buffer.len() >= 12 && &buffer[0..4] == b"RIFF" && &buffer[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    };

    Some(format!("data:{};base64,{}", mime, STANDARD.encode(buffer)))
}

#[cfg(windows)]
fn session_is_playing(s: &GlobalSystemMediaTransportControlsSession) -> bool {
    s.GetPlaybackInfo()
        .ok()
        .and_then(|info| info.PlaybackStatus().ok())
        .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
        .unwrap_or(false)
}

/// Pilih sesi media yang SEDANG Playing (bisa dari tab / aplikasi mana pun). Kalau tidak ada yang
/// main, pakai sesi "current" Windows. Tanpa ini, sesi "current" yang sedang pause bisa menutupi
/// sesi lain yang sebenarnya sedang memutar lagu → wave tidak bergerak.
#[cfg(windows)]
fn pick_session(
    manager: &GlobalSystemMediaTransportControlsSessionManager,
) -> Option<GlobalSystemMediaTransportControlsSession> {
    let current = manager.GetCurrentSession().ok();
    if current.as_ref().is_some_and(session_is_playing) {
        return current;
    }
    if let Ok(list) = manager.GetSessions() {
        for s in list {
            if session_is_playing(&s) {
                return Some(s);
            }
        }
    }
    current
}

#[cfg(windows)]
fn fetch_media_session_blocking() -> Result<Option<MediaSessionInfo>, String> {
    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;

    let Some(session) = pick_session(&manager) else {
        return Ok(None);
    };

    let props = session
        .TryGetMediaPropertiesAsync()
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;

    let title = props.Title().map(|s| s.to_string()).unwrap_or_default();
    let artist = props.Artist().map(|s| s.to_string()).unwrap_or_default();
    let album = props.AlbumTitle().map(|s| s.to_string()).unwrap_or_default();
    let cover_url = read_thumbnail_base64(&props);

    let is_playing = session
        .GetPlaybackInfo()
        .ok()
        .and_then(|info| info.PlaybackStatus().ok())
        .map(|status| {
            status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing
        })
        .unwrap_or(false);

    // Debug: tampilkan sesi media yang dipilih di terminal `cargo tauri dev` tiap kali berubah
    #[cfg(debug_assertions)]
    {
        static LAST_MEDIA: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
        let app = session
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let key = format!("{app}|{is_playing}|{title}");
        if let Ok(mut last) = LAST_MEDIA.lock() {
            if *last != key {
                eprintln!("[media] app={app:?} playing={is_playing} title={title:?}");
                *last = key;
            }
        }
    }

    if title.trim().is_empty() && artist.trim().is_empty() {
        return Ok(None);
    }

    let (position_sec, duration_sec) = read_timeline(&session, is_playing);

    Ok(Some(MediaSessionInfo {
        title,
        artist,
        album,
        is_playing,
        cover_url,
        position_sec,
        duration_sec,
    }))
}

#[cfg(windows)]
const WIN_EPOCH_OFFSET_TICKS: i64 = 116_444_736_000_000_000; // 1601 -> 1970, satuan 100ns
#[cfg(windows)]
const TICKS_PER_SEC: f64 = 10_000_000.0;

/// Posisi (detik, sudah diekstrapolasi saat playing) dan durasi lagu.
#[cfg(windows)]
fn read_timeline(session: &GlobalSystemMediaTransportControlsSession, is_playing: bool) -> (f64, f64) {
    let Ok(tl) = session.GetTimelineProperties() else {
        return (0.0, 0.0);
    };
    let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
    let end = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
    let mut pos = tl.Position().map(|t| t.Duration).unwrap_or(0);

    if is_playing {
        if let (Ok(updated), Ok(now)) = (
            tl.LastUpdatedTime(),
            SystemTime::now().duration_since(UNIX_EPOCH),
        ) {
            let now_ticks = (now.as_nanos() / 100) as i64 + WIN_EPOCH_OFFSET_TICKS;
            let delta = now_ticks - updated.UniversalTime;
            if delta > 0 && delta < 6 * 3600 * 10_000_000 {
                pos += delta;
            }
        }
    }

    let dur = (end - start).max(0);
    let mut pos = (pos - start).max(0);
    if dur > 0 {
        pos = pos.min(dur);
    }
    (pos as f64 / TICKS_PER_SEC, dur as f64 / TICKS_PER_SEC)
}

#[cfg(windows)]
fn media_control_blocking(action: &str) -> Result<(), String> {
    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    let session = pick_session(&manager).ok_or_else(|| "tidak ada sesi media".to_string())?;

    let result = match action {
        "toggle" => session.TryTogglePlayPauseAsync(),
        "next" => session.TrySkipNextAsync(),
        "prev" => session.TrySkipPreviousAsync(),
        _ => return Err(format!("aksi tidak dikenal: {action}")),
    };
    result
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
async fn media_control(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || media_control_blocking(&action))
        .await
        .map_err(|e| e.to_string())?
}

// ---------- Media macOS (Spotify via AppleScript) ----------
#[cfg(target_os = "macos")]
fn run_apple_script(script: &str) -> Result<String, String> {
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(error.trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Spotify's AppleScript dictionary is the only supported macOS source. The script checks
/// `running` first so it never launches Spotify just to poll it, and numbers are returned as
/// integer milliseconds so the output does not depend on the system decimal separator.
#[cfg(target_os = "macos")]
const SPOTIFY_STATE_SCRIPT: &str = r#"
if application "Spotify" is running then
  tell application "Spotify"
    try
      if player state is not stopped then
        set sep to (ASCII character 31)
        set stateText to player state as text
        set trackTitle to name of current track
        set trackArtist to artist of current track
        set trackAlbum to album of current track
        set durationMs to (duration of current track) as integer
        set positionMs to (player position * 1000) as integer
        set artworkText to ""
        try
          set artworkUrl to artwork url of current track
          if artworkUrl is not missing value then set artworkText to artworkUrl
        end try
        return stateText & sep & trackTitle & sep & trackArtist & sep & trackAlbum & sep & durationMs & sep & positionMs & sep & artworkText
      end if
    end try
  end tell
end if
return ""
"#;

#[cfg(target_os = "macos")]
fn fetch_media_session_blocking() -> Result<Option<MediaSessionInfo>, String> {
    let raw = run_apple_script(SPOTIFY_STATE_SCRIPT)?;
    if raw.is_empty() {
        return Ok(None);
    }

    let fields: Vec<&str> = raw.split('\u{1f}').collect();
    if fields.len() != 7 {
        return Ok(None);
    }
    let title = fields[1].trim().to_string();
    if title.is_empty() {
        return Ok(None);
    }

    let duration_ms = fields[4].trim().parse::<f64>().unwrap_or(0.0);
    let position_ms = fields[5].trim().parse::<f64>().unwrap_or(0.0);
    let artwork = fields[6].trim();

    Ok(Some(MediaSessionInfo {
        title,
        artist: fields[2].trim().to_string(),
        album: fields[3].trim().to_string(),
        is_playing: fields[0].trim() == "playing",
        cover_url: (!artwork.is_empty()).then(|| artwork.to_string()),
        position_sec: position_ms / 1000.0,
        duration_sec: duration_ms / 1000.0,
    }))
}

#[cfg(target_os = "macos")]
fn media_control_blocking(action: &str) -> Result<(), String> {
    let command = match action {
        "toggle" => "playpause",
        "next" => "next track",
        "prev" => "previous track",
        _ => return Err(format!("aksi tidak dikenal: {action}")),
    };
    let script = format!(
        "if application \"Spotify\" is running then tell application \"Spotify\" to {command}"
    );
    run_apple_script(&script).map(|_| ())
}

// ---------- Lirik (LRCLIB) ----------
#[derive(Serialize)]
struct LyricsInfo {
    synced: Option<String>,
    plain: Option<String>,
}

/// Buang isi (...) dan [...] serta " - Topic" supaya pencarian lebih akurat.
fn clean_text(s: &str) -> String {
    let mut out = String::new();
    let mut depth = 0u32;
    for c in s.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.replace(" - Topic", "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn lyrics_from_item(v: &serde_json::Value) -> LyricsInfo {
    let pick = |key: &str| {
        v.get(key)
            .and_then(|x| x.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(String::from)
    };
    LyricsInfo {
        synced: pick("syncedLyrics"),
        plain: pick("plainLyrics"),
    }
}

fn norm(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Seberapa cocok satu hasil LRCLIB dengan lagu yang diputar (makin kecil makin baik).
/// None = tidak layak dipakai (lirik versi lain: durasi jauh berbeda atau judul tidak mirip).
fn match_cost(
    v: &serde_json::Value,
    title: &str,
    artist: &str,
    duration: f64,
    max_diff: f64,
) -> Option<f64> {
    lyrics_from_item(v).synced.as_ref()?;

    let diff = if duration > 0.0 {
        let d = (v.get("duration").and_then(|d| d.as_f64()).unwrap_or(0.0) - duration).abs();
        if d > max_diff {
            return None;
        }
        d
    } else {
        0.0
    };

    let it = norm(v.get("trackName").and_then(|x| x.as_str()).unwrap_or(""));
    let ia = norm(v.get("artistName").and_then(|x| x.as_str()).unwrap_or(""));
    let (nt, na) = (norm(title), norm(artist));

    // judul harus saling mengandung (hindari lagu lain yang kebetulan durasinya mirip)
    let title_ok = !nt.is_empty() && !it.is_empty() && (it.contains(&nt) || nt.contains(&it));
    if !title_ok {
        return None;
    }
    let artist_ok = !na.is_empty() && !ia.is_empty() && (ia.contains(&na) || na.contains(&ia));

    // durasi paling menentukan; artis cocok = bonus, judul persis = bonus kecil
    Some(diff + if artist_ok { 0.0 } else { 3.0 } + if it == nt { 0.0 } else { 0.5 })
}

fn search_lyrics(
    client: &reqwest::blocking::Client,
    params: &[(&str, &str)],
    title: &str,
    artist: &str,
    duration: f64,
) -> Option<LyricsInfo> {
    let resp = client
        .get("https://lrclib.net/api/search")
        .query(params)
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let list: Vec<serde_json::Value> = resp.json().ok()?;

    // toleransi durasi diperlonggar bertahap; versi dengan durasi jauh berbeda = lirik tidak sinkron
    let steps: &[f64] = if duration > 0.0 { &[3.0, 6.0, 10.0] } else { &[f64::MAX] };
    for &max_diff in steps {
        let best = list
            .iter()
            .filter_map(|v| match_cost(v, title, artist, duration, max_diff).map(|c| (c, v)))
            .min_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        if let Some((_, v)) = best {
            return Some(lyrics_from_item(v));
        }
    }
    None
}

/// Pencarian tepat LRCLIB (judul + artis + durasi ±2 detik): hasil paling sinkron dengan lagunya.
fn get_lyrics_exact(
    client: &reqwest::blocking::Client,
    title: &str,
    artist: &str,
    duration: f64,
) -> Option<LyricsInfo> {
    if duration <= 0.0 || artist.is_empty() {
        return None;
    }
    let dur = format!("{}", duration.round() as i64);
    let resp = client
        .get("https://lrclib.net/api/get")
        .query(&[
            ("track_name", title),
            ("artist_name", artist),
            ("duration", dur.as_str()),
        ])
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let v: serde_json::Value = resp.json().ok()?;
    let info = lyrics_from_item(&v);
    info.synced.as_ref()?;
    Some(info)
}

fn fetch_lyrics_blocking(
    title: &str,
    artist: &str,
    duration: f64,
) -> Result<Option<LyricsInfo>, String> {
    let t = clean_text(title);
    // "Artis A, Artis B" / "Artis - Topic": artis pertama paling andal untuk dicari
    let a = clean_text(artist);
    let a1 = a
        .split([',', '&', '/'])
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if t.is_empty() {
        return Ok(None);
    }

    let client = reqwest::blocking::Client::builder()
        .user_agent("dynamic-island/0.1.0")
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;

    if let Some(info) = get_lyrics_exact(&client, &t, &a, duration) {
        return Ok(Some(info));
    }
    if a1 != a {
        if let Some(info) = get_lyrics_exact(&client, &t, &a1, duration) {
            return Ok(Some(info));
        }
    }

    let both = format!("{t} {a1}");
    let attempts: [Vec<(&str, &str)>; 3] = [
        vec![("track_name", t.as_str()), ("artist_name", a1.as_str())],
        vec![("q", both.as_str())],
        vec![("q", t.as_str())],
    ];

    for params in attempts.iter() {
        if let Some(info) = search_lyrics(&client, params, &t, &a1, duration) {
            return Ok(Some(info));
        }
    }
    Ok(None)
}

#[tauri::command]
async fn fetch_lyrics(
    title: String,
    artist: String,
    duration: f64,
) -> Result<Option<LyricsInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_lyrics_blocking(&title, &artist, duration))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(any(windows, target_os = "macos"))]
#[tauri::command]
async fn get_media_session() -> Result<Option<MediaSessionInfo>, String> {
    tauri::async_runtime::spawn_blocking(fetch_media_session_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn sync_cursor_passthrough(
    app: tauri::AppHandle,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    notch_header: Option<[f64; 4]>,
) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;

    #[cfg(target_os = "macos")]
    {
        let mtm = MainThreadMarker::new().ok_or("Cursor hit test must run on the main thread")?;
        with_ns_window(&window, mtm, |native| {
            let cursor = native.mouseLocationOutsideOfEventStream();
            // AppKit's borderless window and the webview use points, with opposite Y axes.
            let y = native.frame().size.height - cursor.y;
            let in_body = cursor.x >= left && cursor.x < right && y >= top && y < bottom;
            let in_header = notch_header.is_some_and(|[left, top, right, bottom]| {
                cursor.x >= left && cursor.x < right && y >= top && y < bottom
            });
            let inside = in_body || in_header;
            if native.ignoresMouseEvents() == inside {
                native.setIgnoresMouseEvents(!inside);
            }
            inside
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = notch_header;
        let cursor = app.cursor_position().map_err(|e| e.to_string())?;
        let win_pos = window.outer_position().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().unwrap_or(1.0);
        let win_x = f64::from(win_pos.x);
        let win_y = f64::from(win_pos.y);
        let inside = cursor.x >= win_x + left * scale
            && cursor.x <= win_x + right * scale
            && cursor.y >= win_y + top * scale
            && cursor.y <= win_y + bottom * scale;
        window
            .set_ignore_cursor_events(!inside)
            .map_err(|e| e.to_string())?;
        Ok(inside)
    }
}

#[cfg(target_os = "macos")]
fn with_ns_window<T>(
    window: &tauri::WebviewWindow,
    _mtm: MainThreadMarker,
    f: impl FnOnce(&NSWindow) -> T,
) -> Result<T, String> {
    let ptr = window.ns_window().map_err(|e| e.to_string())?;
    // Tauri owns the NSWindow; borrow it on the main thread for this call only.
    let native = unsafe { ptr.cast::<NSWindow>().as_ref() }.ok_or("NSWindow not found")?;
    Ok(f(native))
}

#[cfg(target_os = "macos")]
fn anchor_macos_window(window: &tauri::WebviewWindow, mtm: MainThreadMarker) -> Result<(), String> {
    let (notch_width, notch_height) = with_ns_window(window, mtm, |native| {
        let screen = native
            .screen()
            .or_else(|| NSScreen::screens(mtm).firstObject())
            .ok_or("No screen available")?;
        let screen_frame = screen.frame();
        let (center_x, top, notch_width, notch_height) = match notch_geometry(&screen) {
            Some((center, width, height)) => (center, screen_frame.max().y, width, height),
            None => (screen_frame.mid().x, screen.visibleFrame().max().y, 0.0, 0.0),
        };

        let previous_level = native.level();
        // Floating windows are constrained below the menu bar, which can be taller than the notch.
        let level = if notch_height > 0.0 {
            NSStatusWindowLevel
        } else {
            NSFloatingWindowLevel
        };
        if previous_level != level {
            native.setLevel(level);
        }

        let current = native.frame();
        let mut frame = current;
        if level == NSStatusWindowLevel || previous_level == NSStatusWindowLevel {
            let config = window
                .app_handle()
                .config()
                .app
                .windows
                .iter()
                .find(|config| config.label == window.label())
                .ok_or("Main window configuration not found")?;
            frame.size.height = config.height + notch_height;
        }

        // AppKit's frame origin is the bottom-left corner.
        frame.origin.x = center_x - frame.size.width / 2.0;
        frame.origin.y = top - frame.size.height;
        // AppKit snaps the origin to backing pixels. Avoid reacting to our own move event.
        let scale = screen.backingScaleFactor();
        frame.origin.x = (frame.origin.x * scale).round() / scale;
        frame.origin.y = (frame.origin.y * scale).round() / scale;
        if current.size != frame.size {
            native.setFrame_display(frame, true);
        } else if current.origin != frame.origin {
            native.setFrameOrigin(frame.origin);
        }
        Ok::<_, &str>((notch_width, notch_height))
    })??;
    window
        .eval(format!(
            "document.documentElement.style.setProperty('--notch-width', '{notch_width}px');\
             document.documentElement.style.setProperty('--notch-height', '{notch_height}px');\
             document.documentElement.toggleAttribute('data-notched-display', {});",
            notch_height > 0.0
        ))
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn notch_geometry(screen: &NSScreen) -> Option<(f64, f64, f64)> {
    if !objc2::available!(macos = 12.0) {
        return None;
    }
    let height = screen.safeAreaInsets().top;
    if height <= 0.0 {
        return None;
    }
    let left = screen.auxiliaryTopLeftArea();
    let right = screen.auxiliaryTopRightArea();
    let width = right.min().x - left.max().x;
    if left.is_empty() || right.is_empty() || width <= 0.0 {
        return None;
    }
    Some((left.max().x + width / 2.0, width, height))
}

#[cfg(target_os = "macos")]
fn refresh_macos_anchor(app: &tauri::AppHandle) {
    if let (Some(window), Some(mtm)) = (
        app.get_webview_window("main"),
        MainThreadMarker::new(),
    ) {
        if let Err(error) = anchor_macos_window(&window, mtm) {
            eprintln!("Could not position Dynamic Island: {error}");
        }
    }
}

/// true  = ada aplikasi di depan yang menutupi area tengah-atas layar (tempat island)
/// false = tidak ada (desktop, taskbar, jendela di tempat lain, atau diminimize)
/// null  = jendela island sendiri yang aktif, jadi pakai status sebelumnya
#[cfg(windows)]
#[tauri::command]
fn get_foreground_cover(app: tauri::AppHandle) -> Result<Option<bool>, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let pos = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let own = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);

    let center_x = pos.x + (size.width as i32) / 2;
    let top_limit = pos.y + (50.0 * scale) as i32;

    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return Ok(Some(false));
        }
        if fg.0 as isize == own {
            return Ok(None);
        }
        if IsIconic(fg).as_bool() || !IsWindowVisible(fg).as_bool() {
            return Ok(Some(false));
        }

        let mut buf = [0u16; 64];
        let len = (GetClassNameW(fg, &mut buf).max(0) as usize).min(buf.len());
        let class = String::from_utf16_lossy(&buf[..len]);

        // Debug: tampilkan jendela depan di terminal `cargo tauri dev` tiap kali berganti
        #[cfg(debug_assertions)]
        {
            use std::sync::atomic::{AtomicIsize, Ordering};
            static LAST_FG: AtomicIsize = AtomicIsize::new(0);
            if LAST_FG.swap(fg.0 as isize, Ordering::Relaxed) != fg.0 as isize {
                let mut tb = [0u16; 128];
                let tl = (GetWindowTextW(fg, &mut tb).max(0) as usize).min(tb.len());
                eprintln!(
                    "[foreground] class={:?} title={:?}",
                    class,
                    String::from_utf16_lossy(&tb[..tl])
                );
            }
        }

        // desktop, taskbar, Start/Search, tray overflow, task view = bukan "aplikasi"
        if matches!(
            class.as_str(),
            "Progman"
                | "WorkerW"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow"
                | "XamlExplorerHostIslandWindow"
                | "TopLevelWindowForOverflowXamlIsland"
                | "NotifyIconOverflowWindow"
                | "MultitaskingViewFrame"
                | "ForegroundStaging"
                | "TaskListThumbnailWnd"
        ) {
            return Ok(Some(false));
        }

        // jendela "hantu" (UWP / desktop virtual) yang visible tapi sebenarnya tersembunyi
        let mut cloaked: u32 = 0;
        let _ = DwmGetWindowAttribute(
            fg,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        );
        if cloaked != 0 {
            return Ok(Some(false));
        }

        let mut r = RECT::default();
        if GetWindowRect(fg, &mut r).is_err() {
            return Ok(Some(false));
        }
        // jendela kecil (menu klik-kanan, tooltip, popup) tidak dianggap menutupi island
        if r.right - r.left < 200 || r.bottom - r.top < 100 {
            return Ok(Some(false));
        }
        Ok(Some(
            r.left <= center_x && center_x <= r.right && r.top <= top_limit && r.bottom > pos.y,
        ))
    }
}



/// true  = fokus ada di desktop / taskbar, jadi user tidak sedang di dalam aplikasi
/// false = ada aplikasi yang aktif (jendela apa pun)
/// null  = belum bisa dipastikan (jendela island sendiri aktif, atau sedang pindah jendela),
///         jadi pakai status sebelumnya
#[cfg(windows)]
#[tauri::command]
fn get_on_desktop(app: tauri::AppHandle) -> Result<Option<bool>, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;
    let own = window.hwnd().map(|h| h.0 as isize).unwrap_or(0);

    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() || fg.0 as isize == own {
            return Ok(None);
        }

        let mut buf = [0u16; 64];
        let len = (GetClassNameW(fg, &mut buf).max(0) as usize).min(buf.len());
        let class = String::from_utf16_lossy(&buf[..len]);
        if matches!(
            class.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        ) {
            return Ok(Some(true));
        }

        if IsIconic(fg).as_bool() || !IsWindowVisible(fg).as_bool() {
            return Ok(None);
        }
        Ok(Some(false))
    }
}

// ---------- Volume & kecerahan layar ----------
// Volume: Windows Core Audio (IAudioEndpointVolume), langsung dari proses ini.
// Kecerahan: WMI (WmiMonitorBrightness) lewat satu proses PowerShell kecil yang dibaca terus-menerus;
// hanya ada di layar internal laptop. Kalau tidak tersedia, `brightness` bernilai null.
#[cfg(windows)]
static BRIGHTNESS: AtomicI32 = AtomicI32::new(-1);

#[cfg(windows)]
#[derive(Serialize)]
struct Levels {
    volume: f64,
    muted: bool,
    brightness: Option<i32>,
}

#[cfg(windows)]
fn endpoint_volume() -> Result<IAudioEndpointVolume, String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| e.to_string())?;
        device
            .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
            .map_err(|e| e.to_string())
    }
}

#[cfg(windows)]
fn get_levels_blocking() -> Result<Levels, String> {
    let ep = endpoint_volume()?;
    let (volume, muted) = unsafe {
        let v = ep.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?;
        let m = ep.GetMute().map_err(|e| e.to_string())?.as_bool();
        (v as f64, m)
    };
    let b = BRIGHTNESS.load(AtomicOrdering::Relaxed);
    Ok(Levels {
        volume,
        muted,
        brightness: if b >= 0 { Some(b) } else { None },
    })
}

#[cfg(windows)]
fn set_volume_blocking(level: f64) -> Result<(), String> {
    let ep = endpoint_volume()?;
    let v = level.clamp(0.0, 1.0) as f32;
    unsafe {
        ep.SetMasterVolumeLevelScalar(v, std::ptr::null())
            .map_err(|e| e.to_string())?;
        if v > 0.0 {
            let _ = ep.SetMute(BOOL::from(false), std::ptr::null());
        }
    }
    Ok(())
}

#[cfg(windows)]
fn toggle_mute_blocking() -> Result<(), String> {
    let ep = endpoint_volume()?;
    unsafe {
        let m = ep.GetMute().map_err(|e| e.to_string())?.as_bool();
        ep.SetMute(BOOL::from(!m), std::ptr::null())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(windows)]
#[tauri::command]
async fn get_levels() -> Result<Levels, String> {
    tauri::async_runtime::spawn_blocking(get_levels_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
#[tauri::command]
async fn set_volume(level: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_volume_blocking(level))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
#[tauri::command]
async fn toggle_mute() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(toggle_mute_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn powershell() -> std::process::Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command"])
        .creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

#[cfg(windows)]
#[tauri::command]
async fn set_brightness(level: i32) -> Result<(), String> {
    let level = level.clamp(0, 100);
    BRIGHTNESS.store(level, AtomicOrdering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        let script = format!(
            "Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods | \
             Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{{Timeout=[uint32]0;Brightness=[byte]{level}}} | Out-Null"
        );
        powershell()
            .arg(script)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Satu proses PowerShell yang mencetak kecerahan saat ini tiap 0,5 detik (berhenti sendiri
/// kalau aplikasi ini ditutup, atau langsung keluar kalau layar tidak mendukung WMI brightness).
#[cfg(windows)]
fn start_brightness_watcher() {
    std::thread::spawn(|| {
        use std::io::{BufRead, BufReader};
        let script = format!(
            "$ErrorActionPreference='SilentlyContinue'; $p={pid}; \
             if(-not (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness)){{exit}}; \
             while(Get-Process -Id $p){{ \
               $b=(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness | Select-Object -First 1).CurrentBrightness; \
               if($null -ne $b){{[Console]::Out.WriteLine($b);[Console]::Out.Flush()}}; \
               Start-Sleep -Milliseconds 500 }}",
            pid = std::process::id()
        );
        let Ok(mut child) = powershell()
            .arg(script)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
        else {
            return;
        };
        if let Some(out) = child.stdout.take() {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Ok(v) = line.trim().parse::<i32>() {
                    BRIGHTNESS.store(v.clamp(0, 100), AtomicOrdering::Relaxed);
                }
            }
        }
        let _ = child.wait();
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished && webview.label() == "main" {
                refresh_macos_anchor(webview.app_handle());
            }
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
                )
            {
                refresh_macos_anchor(window.app_handle());
            }
        });

    builder
        .invoke_handler(tauri::generate_handler![
            #[cfg(any(windows, target_os = "macos"))]
            get_media_session,
            #[cfg(any(windows, target_os = "macos"))]
            media_control,
            fetch_lyrics,
            #[cfg(windows)]
            get_foreground_cover,
            #[cfg(windows)]
            get_on_desktop,
            sync_cursor_passthrough,
            #[cfg(windows)]
            get_levels,
            #[cfg(windows)]
            set_volume,
            #[cfg(windows)]
            toggle_mute,
            #[cfg(windows)]
            set_brightness
        ])
        .setup(|app| {
            #[cfg(windows)]
            start_brightness_watcher();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
                let _ = window.set_shadow(false);

                #[cfg(not(target_os = "macos"))]
                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let screen_size = monitor.size();
                    let win_size = window.outer_size().unwrap_or_default();

                    let center_x = ((screen_size.width as i32) - (win_size.width as i32)) / 2;
                    let top_y = 0;

                    let _ = window.set_position(PhysicalPosition::new(center_x.max(0), top_y));
                }
            }

            // macOS: run as a menu bar app, with a status item to show/hide/quit.
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(ActivationPolicy::Accessory);

                let show = MenuItem::with_id(
                    app,
                    "tray-show",
                    "Tampilkan Dynamic Island",
                    true,
                    None::<&str>,
                )?;
                let hide =
                    MenuItem::with_id(app, "tray-hide", "Sembunyikan", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "tray-quit", "Keluar", true, None::<&str>)?;
                let menu = Menu::with_items(
                    app,
                    &[
                        &show,
                        &hide,
                        &PredefinedMenuItem::separator(app)?,
                        &quit,
                    ],
                )?;

                TrayIconBuilder::with_id("island-tray")
                    .icon(tauri::image::Image::from_bytes(include_bytes!(
                        "../icons/tray-template.png"
                    ))?)
                    .icon_as_template(true)
                    .tooltip("Dynamic Island")
                    .menu(&menu)
                    .show_menu_on_left_click(true)
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "tray-show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                        "tray-hide" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.hide();
                            }
                        }
                        "tray-quit" => app.exit(0),
                        _ => {}
                    })
                    .build(app)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
