//! Sud tizimi bot: a standalone server that reads the encrypted backup the app keeps in the operator's own Telegram channel, keeps the locator
//! (every case and bill number) in memory and answers in chat and in a Telegram Mini App. It never scrapes any site and never writes to the channel.
//!
//! Layers: `telegram` (the wire) → `backup` (open/fetch buckets) → `state` (shared state + sync) → `service` (typed answers) → `http` / `chat` (the
//! two front doors). Nothing in `http` or `chat` talks to Telegram's file API or decrypts anything itself.

mod auth;
mod backup;
mod chat;
mod config;
mod crypto;
mod derived;
mod domain;
mod format;
mod error;
mod export;
mod http;
mod index;
mod order_menu;
mod orders;
mod profile;
mod pacing;
mod link;
mod notices;
mod ratelimit;
mod service;
mod state;
mod sync;
mod telegram;
mod party;
mod access;
mod admin;
mod prefs;
mod remote;
mod translit;
mod date;
mod digest;
mod watchdog;
#[cfg(test)]
mod testkit;
#[cfg(test)]
mod membench;
#[cfg(test)]
#[global_allocator]
static COUNTING: membench::Counting = membench::Counting;
#[cfg(test)]
mod tests;

// two worker threads: the machine has a fraction of a CPU, and every extra thread brings its own stack and its own allocator arena
#[tokio::main(worker_threads = 2)]
async fn main() {
    let cfg = match config::Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[bot] sozlama xatosi: {e}");
            std::process::exit(2);
        }
    };
    let port = cfg.port;
    println!("[bot] admin: {} (ADMIN_ID); ALLOWED_USER_IDS: {} kishi", cfg.admin, cfg.allowed.len());
    let tg = telegram::Tg::new(&cfg.api_base, &cfg.token);
    let want_webhook = cfg.set_webhook;
    let digest = cfg.digest;
    let alerts = cfg.alerts && !cfg.alert_users.is_empty();
    let sh = state::Shared::new(cfg);

    // the port opens at once (the host's health check); the backup is read in the background
    tokio::spawn(sync::keep_synced(sh.clone()));
    if digest {
        tokio::spawn(digest::run(sh.clone()));
    }
    if alerts {
        tokio::spawn(watchdog::run(sh.clone()));
    }
    if want_webhook {
        tokio::spawn(sync::register_webhook(sh.clone(), tg));
    } else {
        tokio::spawn(sync::pause_webhook(tg));
    }

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.expect("port");
    println!("[bot] tinglanmoqda: 0.0.0.0:{port}");
    axum::serve(listener, http::router(sh)).await.expect("server");
}
