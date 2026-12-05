//! Settings, all from the environment (Render: Environment tab). Secrets are never logged.

pub struct Config {
    pub token: String,
    /// the channels that hold the backup, the main one first, then its mirrors: `@name` or `-100…` (SUD_CHANNEL, comma separated). The backup is read
    /// from the first channel that works.
    pub channels: Vec<String>,
    pub pass: String,
    /// Telegram user ids allowed to use the bot and the Mini App (comma separated)
    pub allowed: Vec<i64>,
    /// the admin: can do everything and decides who else may use the bot (`ADMIN_ID`; 1668239329 when not set)
    pub admin: i64,
    pub webhook_secret: String,
    pub public_url: Option<String>,
    pub port: u16,
    pub api_base: String,
    pub refresh_secs: u64,
    pub set_webhook: bool,
    /// calls per person per minute (0 = no limit)
    pub rate_per_minute: usize,
    /// the morning message with the week's hearings (DIGEST=0 turns it off)
    pub digest: bool,
    /// who is told when something is wrong (`ALERT_USER_IDS`, comma separated; default: the admin); `ALERTS=0` turns the watchdog off
    pub alert_users: Vec<i64>,
    pub alerts: bool,
    /// the app is called silent after this many hours without asking for work (`ALERT_APP_SILENT_HOURS`, default 6)
    pub app_silent_hours: i64,
    /// the admin's password for remote control (`ADMIN_PASSWORD`; at least eight characters, else ignored). Without it only the phone's fingerprint / face works, and a phone enrols with fresh launch data alone.
    pub admin_password: Option<String>,
    /// change it (`ADMIN_EPOCH`) to revoke every phone that was enrolled for remote control at once
    pub admin_epoch: String,
}

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let need = |k: &str| env(k).ok_or_else(|| format!("{k} oʻrnatilmagan"));
        let allowed: Vec<i64> = env("ALLOWED_USER_IDS").map(|s| s.split(',').filter_map(|x| x.trim().parse().ok()).collect()).unwrap_or_default();
        let admin: i64 = env("ADMIN_ID").and_then(|v| v.parse().ok()).unwrap_or(crate::access::DEFAULT_ADMIN);
        // who is told when something is wrong: the admin unless the environment names others
        let alert_users: Vec<i64> = env("ALERT_USER_IDS").map(|s| s.split(',').filter_map(|x| x.trim().parse().ok()).collect()).unwrap_or_else(|| vec![admin]);
        Ok(Config {
            token: need("BOT_TOKEN")?,
            channels: need("SUD_CHANNEL")?.split(',').map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect(),
            pass: need("SUD_PASSPHRASE")?,
            allowed,
            admin,
            webhook_secret: need("WEBHOOK_SECRET")?,
            public_url: env("PUBLIC_URL").or_else(|| env("RENDER_EXTERNAL_URL")).map(|u| u.trim_end_matches('/').to_string()),
            port: env("PORT").and_then(|p| p.parse().ok()).unwrap_or(10000),
            api_base: env("TG_API_BASE").unwrap_or_else(|| "https://api.telegram.org".to_string()),
            refresh_secs: env("REFRESH_SECS").and_then(|p| p.parse().ok()).unwrap_or(300),
            set_webhook: env("WEBHOOK").map(|v| v != "0").unwrap_or(true),
            rate_per_minute: env("RATE_PER_MINUTE").and_then(|p| p.parse().ok()).unwrap_or(90),
            digest: env("DIGEST").map(|v| v != "0").unwrap_or(true),
            alert_users,
            alerts: env("ALERTS").map(|v| v != "0").unwrap_or(true),
            app_silent_hours: env("ALERT_APP_SILENT_HOURS").and_then(|p| p.parse().ok()).filter(|h| *h >= 1).unwrap_or(6),
            admin_password: env("ADMIN_PASSWORD").filter(|p| p.chars().count() >= 8),
            admin_epoch: env("ADMIN_EPOCH").unwrap_or_else(|| "1".to_string()),
        })
    }
}

impl Config {
    /// a fixed set of values for tests (never read from the environment)
    #[cfg(test)]
    pub fn for_tests() -> Config {
        Config {
            token: "123456789:AAFakeFakeFakeFakeFakeFakeFakeFake_x1Yz".into(),
            channels: vec!["-100123".into()],
            pass: "a fine long pass phrase".into(),
            allowed: vec![4242],
            admin: 4242,
            webhook_secret: "testsecrettestsecret".into(),
            public_url: Some("https://bot.example".into()),
            port: 0,
            api_base: "http://127.0.0.1:1".into(),
            refresh_secs: 300,
            set_webhook: false,
            rate_per_minute: 0,
            digest: false,
            alert_users: vec![4242],
            alerts: false,
            app_silent_hours: 6,
            admin_password: None,
            admin_epoch: "1".into(),
        }
    }
}
