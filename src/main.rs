#![cfg_attr(windows, windows_subsystem = "windows")]

mod api;
mod backup;
mod crypto;
mod preview;
mod rates;
#[cfg(not(windows))]
mod devserver;
mod export;
mod store;
mod vault;
mod yadisk;
#[cfg(windows)]
mod win;
#[cfg(windows)]
mod winsys;

fn main() {
    #[cfg(windows)]
    win::run();
    #[cfg(not(windows))]
    devserver::run();
}
