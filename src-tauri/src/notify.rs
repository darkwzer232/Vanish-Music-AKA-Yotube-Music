//! System notifications about friends: messages, requests (with Accept / Decline) and answers.
//! The page decides when to show one (src/social/alerts.ts); a click comes back to it as the
//! "social-action" event: { action: "open" | "accept" | "decline", who }.

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    /// The friend's user id.
    who: String,
    title: String,
    body: String,
    /// Button texts of a friend request; none for a message.
    accept: Option<String>,
    decline: Option<String>,
}

fn valid_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// "accept:<id>" from a button to (action, id).
pub fn parse_action(s: &str) -> Option<(&str, &str)> {
    let (action, who) = s.split_once(':')?;
    (matches!(action, "open" | "accept" | "decline") && valid_id(who)).then_some((action, who))
}

pub fn on_action(app: &AppHandle, raw: &str) {
    let Some((action, who)) = parse_action(raw) else { return };
    #[cfg(desktop)]
    if action == "open" {
        crate::desktop::show_main(app);
    }
    let _ = app.emit_to("main", "social-action", json!({ "action": action, "who": who }));
}

#[tauri::command]
pub fn social_notify(app: AppHandle, mut notice: Notice) -> Result<(), String> {
    if !valid_id(&notice.who) {
        return Err("bad id".into());
    }
    let clip = |s: &str, n: usize| s.chars().filter(|c| !c.is_control()).take(n).collect::<String>();
    notice.title = clip(&notice.title, 80);
    notice.body = clip(&notice.body, 300);
    show(&app, notice)
}

/// The theme's brightness, for the icons of Android's system bars. Windows has none.
#[tauri::command]
pub fn system_bars(app: AppHandle, light: bool) {
    #[cfg(mobile)]
    crate::ytm::host::bars(&app, light);
    #[cfg(not(mobile))]
    let _ = (app, light);
}

#[cfg(mobile)]
fn show(app: &AppHandle, n: Notice) -> Result<(), String> {
    crate::ytm::host::notice(
        app,
        json!({ "who": n.who, "title": n.title, "body": n.body, "accept": n.accept, "decline": n.decline }),
    );
    Ok(())
}

#[cfg(windows)]
fn show(app: &AppHandle, n: Notice) -> Result<(), String> {
    use tauri_winrt_notification::Toast;
    // The installer registers this id with the Start menu shortcut; a dev build has none.
    let id = if cfg!(debug_assertions) { Toast::POWERSHELL_APP_ID } else { app.config().identifier.as_str() };
    let mut toast = Toast::new(id).title(&n.title).text1(&n.body);
    for (text, action) in [(&n.accept, "accept"), (&n.decline, "decline")] {
        if let Some(text) = text {
            toast = toast.add_button(text, &format!("{action}:{}", n.who));
        }
    }
    let (handle, open) = (app.clone(), format!("open:{}", n.who));
    toast
        .on_activated(move |arg| {
            on_action(&handle, arg.as_deref().unwrap_or(&open));
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

#[cfg(not(any(windows, mobile)))]
fn show(_: &AppHandle, _: Notice) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn actions_from_buttons() {
        let id = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";
        assert_eq!(parse_action(&format!("accept:{id}")), Some(("accept", id)));
        assert_eq!(parse_action("open:x"), Some(("open", "x")));
        assert_eq!(parse_action("delete:x"), None);
        assert_eq!(parse_action("accept:a b"), None);
        assert_eq!(parse_action("accept"), None);
    }
}
