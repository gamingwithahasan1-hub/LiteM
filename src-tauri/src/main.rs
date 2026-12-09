#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const FIREBASE_CONFIG_JSON: &str = include_str!("../../firebase-applet-config.json");
const CHROME_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

type AuthStore = Arc<Mutex<HashMap<String, String>>>;

fn open_in_system_browser(url: &str) {
    if !(url.starts_with("http://localhost:") || url.starts_with("https://")) {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let escaped = url.replace('\'', "''");
        let _ = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                &format!("Start-Process '{}'", escaped),
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

fn send_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn extract_query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key {
                return Some(v);
            }
        }
    }
    None
}

fn build_auth_bridge_html(session_id: &str) -> String {
    let safe_session = serde_json::to_string(session_id).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>LiteM — Google Sign-In</title>
  <style>
    * {{ box-sizing: border-box; margin: 0; padding: 0; }}
    body {{
      background: #0B0D10;
      color: #F4F5F7;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
    }}
    .card {{
      background: #14171D;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 1.25rem;
      max-width: 420px;
      width: 100%;
      padding: 2rem;
      text-align: center;
      box-shadow: 0 24px 48px rgba(0,0,0,0.55);
    }}
    .logo {{
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 52px;
      height: 52px;
      border-radius: 14px;
      background: linear-gradient(135deg, #F43F5E, #E11D48);
      color: #fff;
      margin-bottom: 1.1rem;
      font-weight: 800;
      font-size: 1.25rem;
    }}
    h1 {{ font-size: 1.35rem; font-weight: 700; margin-bottom: 0.45rem; }}
    p.sub {{ font-size: 0.9rem; color: #94A3B8; margin-bottom: 1.5rem; line-height: 1.45; }}
    .btn {{
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.75rem;
      width: 100%;
      padding: 0.85rem 1.2rem;
      background: #FFFFFF;
      color: #0F172A;
      font-size: 0.95rem;
      font-weight: 600;
      border-radius: 0.75rem;
      border: none;
      cursor: pointer;
    }}
    .btn:disabled {{ opacity: 0.65; cursor: not-allowed; }}
    .status {{ margin-top: 1.15rem; font-size: 0.875rem; color: #CBD5E1; min-height: 22px; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">L</div>
    <h1>Sign in to LiteM</h1>
    <p class="sub">Authorize with Google to connect your library, likes, and playlists directly back to the LiteM desktop app.</p>
    <button id="btn" class="btn">Continue with Google</button>
    <div id="status" class="status">Click the button above to choose your Google account.</div>
  </div>
  <script type="module">
    import {{ initializeApp }} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
    import {{ getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult }} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';

    const config = {firebase_config};
    const sessionId = {safe_session};
    const app = initializeApp(config);
    const auth = getAuth(app);
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({{ prompt: 'select_account' }});

    const btn = document.getElementById('btn');
    const statusEl = document.getElementById('status');

    async function sendResult(result) {{
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const idToken = credential?.idToken || null;
      const accessToken = credential?.accessToken || null;
      const user = result.user;
      statusEl.textContent = 'Syncing with LiteM desktop app...';
      await fetch('/__litem/auth-complete', {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify({{
          sessionId,
          idToken,
          accessToken,
          user: {{
            uid: user.uid,
            email: user.email,
            displayName: user.displayName,
            photoURL: user.photoURL
          }}
        }})
      }});
      statusEl.innerHTML = '<span style="color:#10B981;font-weight:600;">Signed in! You can close this browser tab and return to LiteM.</span>';
      setTimeout(() => {{ try {{ window.close(); }} catch {{}} }}, 1400);
    }}

    btn.addEventListener('click', async () => {{
      btn.disabled = true;
      statusEl.textContent = 'Opening Google account picker...';
      try {{
        const res = await signInWithPopup(auth, provider);
        await sendResult(res);
      }} catch (err) {{
        const code = err?.code || '';
        if (code === 'auth/popup-blocked') {{
          statusEl.textContent = 'Redirecting to Google...';
          await signInWithRedirect(auth, provider);
          return;
        }}
        if (code === 'auth/unauthorized-domain') {{
          const callbackUrl = encodeURIComponent(window.location.origin + '/__litem/auth-complete');
          const relayUrl = 'https://ais-dev-xyzguzisu4627ghqnwjxn6-829843555970.asia-southeast1.run.app/desktop-login?session=' + encodeURIComponent(sessionId) + '&callback=' + callbackUrl;
          btn.style.display = 'none';
          statusEl.innerHTML =
            '<div style="text-align:left;background:rgba(244,63,94,0.12);border:1px solid rgba(244,63,94,0.3);border-radius:10px;padding:12px;margin-top:8px;font-size:13px;line-height:1.5;">' +
            '<div style="color:#FDA4AF;font-weight:700;margin-bottom:6px;">localhost is not authorized in Firebase yet</div>' +
            '<a href="' + relayUrl + '" style="display:block;text-align:center;background:#F43F5E;color:#fff;font-weight:600;text-decoration:none;padding:10px 12px;border-radius:8px;margin-bottom:10px;">Continue via Authorized Sign-In Page</a>' +
            '<div style="color:#CBD5E1;">Or enable direct offline desktop login permanently: open <a href="https://console.firebase.google.com/project/kempt-grammar-x8gvj/authentication/settings" target="_blank" style="color:#38BDF8;">Firebase Auth Settings</a> &rarr; <b>Authorized domains</b> &rarr; Add <code>localhost</code>, then refresh this tab.</div>' +
            '</div>';
          return;
        }}
        btn.disabled = false;
        statusEl.innerHTML = '<span style="color:#F43F5E;">' + (err?.message || 'Sign-in failed') + '</span>';
      }}
    }});

    getRedirectResult(auth).then((res) => {{
      if (res) void sendResult(res);
    }}).catch(() => {{}});
  </script>
</body>
</html>"#,
        firebase_config = FIREBASE_CONFIG_JSON,
        safe_session = safe_session
    )
}

fn handle_client(mut stream: TcpStream, app: AppHandle, auth_store: AuthStore) {
    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
        return;
    }

    let parts: Vec<&str> = request_line.trim().split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let raw_target = parts[1];

    let mut content_length: usize = 0;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if let Some(val) = lower.strip_prefix("content-length:") {
            if let Ok(len) = val.trim().parse::<usize>() {
                content_length = len.min(262_144);
            }
        }
    }

    let mut body_buf = vec![0u8; content_length];
    if content_length > 0 && reader.read_exact(&mut body_buf).is_err() {
        return;
    }

    if method == "OPTIONS" {
        send_response(&mut stream, "204 No Content", "text/plain", b"");
        return;
    }

    let (path_part, query_part) = raw_target.split_once('?').unwrap_or((raw_target, ""));

    if path_part == "/__litem/ping" {
        send_response(
            &mut stream,
            "200 OK",
            "application/json",
            br#"{"ok":true,"desktop":true}"#,
        );
        return;
    }

    if path_part == "/__litem/auth-bridge" {
        let session = extract_query_param(query_part, "session").unwrap_or("default");
        let html = build_auth_bridge_html(session);
        send_response(
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            html.as_bytes(),
        );
        return;
    }

    if path_part == "/__litem/auth-complete" && method == "POST" {
        if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&body_buf) {
            if let Some(sid) = val.get("sessionId").and_then(|s| s.as_str()) {
                let payload = serde_json::json!({
                    "status": "completed",
                    "idToken": val.get("idToken").cloned().unwrap_or(serde_json::Value::Null),
                    "accessToken": val.get("accessToken").cloned().unwrap_or(serde_json::Value::Null),
                    "user": val.get("user").cloned().unwrap_or(serde_json::Value::Null),
                });
                if let Ok(mut map) = auth_store.lock() {
                    map.insert(sid.to_string(), payload.to_string());
                }
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
                send_response(&mut stream, "200 OK", "application/json", br#"{"ok":true}"#);
                return;
            }
        }
        send_response(
            &mut stream,
            "400 Bad Request",
            "application/json",
            br#"{"error":"invalid_payload"}"#,
        );
        return;
    }

    if path_part == "/__litem/auth-status" {
        let session = extract_query_param(query_part, "session").unwrap_or("");
        let stored = auth_store
            .lock()
            .ok()
            .and_then(|map| map.get(session).cloned());
        if let Some(json_str) = stored {
            send_response(&mut stream, "200 OK", "application/json", json_str.as_bytes());
        } else {
            send_response(
                &mut stream,
                "200 OK",
                "application/json",
                br#"{"status":"pending"}"#,
            );
        }
        return;
    }

    if path_part == "/__litem/open-external" && method == "POST" {
        if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&body_buf) {
            if let Some(url) = val.get("url").and_then(|s| s.as_str()) {
                open_in_system_browser(url);
                send_response(&mut stream, "200 OK", "application/json", br#"{"ok":true}"#);
                return;
            }
        }
        send_response(
            &mut stream,
            "400 Bad Request",
            "application/json",
            br#"{"error":"invalid_url"}"#,
        );
        return;
    }

    // Never return index.html for /api/* paths (prevents "Unexpected token '<'" JSON crashes)
    if path_part.starts_with("/api/") {
        send_response(
            &mut stream,
            "404 Not Found",
            "application/json",
            br#"{"error":"standalone_desktop_mode"}"#,
        );
        return;
    }

    // Serve compiled dist/ assets via Tauri AssetResolver
    let clean = path_part.trim_start_matches('/');
    let req_path = if clean.is_empty() {
        "index.html".to_string()
    } else {
        clean.to_string()
    };

    let resolver = app.asset_resolver();
    let asset = resolver
        .get(req_path.clone())
        .or_else(|| resolver.get(format!("/{}", req_path)))
        .or_else(|| {
            if !req_path.contains('.') {
                resolver.get("index.html".to_string())
            } else {
                None
            }
        });

    if let Some(asset) = asset {
        let mime = asset.mime_type();
        if mime.starts_with("text/html") {
            let html_str = String::from_utf8_lossy(asset.bytes());
            let injected = html_str.replacen(
                "</head>",
                "<script>window.__LITEM_DESKTOP__=true;</script></head>",
                1,
            );
            send_response(&mut stream, "200 OK", mime, injected.as_bytes());
        } else {
            send_response(&mut stream, "200 OK", mime, asset.bytes());
        }
    } else {
        send_response(&mut stream, "404 Not Found", "text/plain", b"Not Found");
    }
}

fn main() {
    let auth_store: AuthStore = Arc::new(Mutex::new(HashMap::new()));

    tauri::Builder::default()
        .setup(move |app| {
            let target_url: String = if cfg!(debug_assertions) {
                "http://localhost:3000".to_string()
            } else {
                let listener = TcpListener::bind("127.0.0.1:0")
                    .expect("failed to bind localhost desktop server");
                let port = listener.local_addr().unwrap().port();
                let app_handle = app.handle().clone();
                let store = auth_store.clone();

                thread::spawn(move || {
                    for stream in listener.incoming().flatten() {
                        let ah = app_handle.clone();
                        let st = store.clone();
                        thread::spawn(move || handle_client(stream, ah, st));
                    }
                });

                format!("http://localhost:{}/", port)
            };

            let parsed_url = target_url.parse().expect("invalid main URL");

            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
                .title("LiteM")
                .inner_size(1180.0, 760.0)
                .min_inner_size(820.0, 560.0)
                .center()
                .user_agent(CHROME_UA)
                .on_new_window(|_url, _features| NewWindowResponse::Allow)
                .build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LiteM");
}
