//! Remote Display: a Workbench serving its view to a browser on the LAN (an iPad or a phone).
//! The page is the desktop React app built by `vite.remote-display.config.js`; it mirrors this
//! Workbench's persisted state read-only and renders the frames this Workbench forwards.

// The server that uses the mirror lands in the next milestone step.
#[allow(dead_code)]
pub mod state;
