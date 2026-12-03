use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tauri::{Manager, PhysicalPosition};
use std::time::{SystemTime, UNIX_EPOCH};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession,
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionMediaProperties,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Storage::Streams::{DataReader, InputStreamOptions};
use windows::Win32::Foundation::{BOOL, RECT};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use std::sync::atomic::{AtomicI32, Ordering as AtomicOrdering};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowRect, GetWindowTextW, IsIconic, IsWindowVisible,
};

#[derive(Serialize)]
struct MediaSessionInfo {
    title: String,
    artist: String,
    is_playing: bool,
    cover_url: Option<String>,
    position_sec: f64,
    duration_sec: f64,
}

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
        is_playing,
        cover_url,
        position_sec,
        duration_sec,
    }))
}

const WIN_EPOCH_OFFSET_TICKS: i64 = 116_444_736_000_000_000; // 1601 -> 1970, satuan 100ns
const TICKS_PER_SEC: f64 = 10_000_000.0;

/// Posisi (detik, sudah diekstrapolasi saat playing) dan durasi lagu.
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

#[tauri::command]
async fn media_control(action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || media_control_blocking(&action))
        .await
        .map_err(|e| e.to_string())?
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
) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "Main window not found".to_string())?;

    let cursor = app.cursor_position().map_err(|e| e.to_string())?;
    let win_pos = window.outer_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().unwrap_or(1.0);

    let win_x = win_pos.x as f64;
    let win_y = win_pos.y as f64;

    let box_left = win_x + (left * scale);
    let box_top = win_y + (top * scale);
    let box_right = win_x + (right * scale);
    let box_bottom = win_y + (bottom * scale);

    let inside = cursor.x >= box_left
        && cursor.x <= box_right
        && cursor.y >= box_top
        && cursor.y <= box_bottom;

    window
        .set_ignore_cursor_events(!inside)
        .map_err(|e| e.to_string())?;

    Ok(inside)
}

/// true  = ada aplikasi di depan yang menutupi area tengah-atas layar (tempat island)
/// false = tidak ada (desktop, taskbar, jendela di tempat lain, atau diminimize)
/// null  = jendela island sendiri yang aktif, jadi pakai status sebelumnya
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
static BRIGHTNESS: AtomicI32 = AtomicI32::new(-1);

#[derive(Serialize)]
struct Levels {
    volume: f64,
    muted: bool,
    brightness: Option<i32>,
}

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

fn toggle_mute_blocking() -> Result<(), String> {
    let ep = endpoint_volume()?;
    unsafe {
        let m = ep.GetMute().map_err(|e| e.to_string())?.as_bool();
        ep.SetMute(BOOL::from(!m), std::ptr::null())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn get_levels() -> Result<Levels, String> {
    tauri::async_runtime::spawn_blocking(get_levels_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn set_volume(level: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_volume_blocking(level))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn toggle_mute() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(toggle_mute_blocking)
        .await
        .map_err(|e| e.to_string())?
}

fn powershell() -> std::process::Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command"])
        .creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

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
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_media_session,
            media_control,
            fetch_lyrics,
            get_foreground_cover,
            get_on_desktop,
            sync_cursor_passthrough,
            get_levels,
            set_volume,
            toggle_mute,
            set_brightness
        ])
        .setup(|app| {
            start_brightness_watcher();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
                let _ = window.set_shadow(false);

                if let Ok(Some(monitor)) = window.primary_monitor() {
                    let screen_size = monitor.size();
                    let win_size = window.outer_size().unwrap_or_default();

                    let center_x = ((screen_size.width as i32) - (win_size.width as i32)) / 2;
                    let top_y = 0;

                    let _ = window.set_position(PhysicalPosition::new(center_x.max(0), top_y));
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}