// Stops Windows from opening a console beside the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    papyrash_lib::run()
}
